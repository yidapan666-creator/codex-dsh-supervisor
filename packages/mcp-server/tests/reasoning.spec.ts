import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { reasoningInput, recommend, requestedPlan, resolvePlan, selection } from '../src/reasoning.js'
import { observationSchema, taskAdmissionReceiptSchema } from '../src/contracts.js'
import { parseTaskPacket } from '../src/fold.js'
import { managerWith, event } from './supervision.fixture.js'
import { FakeApi } from './host.fake.js'

const catalog = (ids:string[], efforts=['off','low','high','max'])=>({groups:[{
  id:'deepseek-official',models:ids.map(id=>({id,reasoning:{efforts:efforts.map(id=>({id}))}})),
}]})
const all = catalog(['deepseek-flash','deepseek-v4-pro'])
const prepare = {sessionId:'root',objective:'Verify monthly totals'}
const profile = {profile:'engineering' as const,supervisor:{planning:'xhigh' as const},worker:{effort:'low' as const}}
function setup() {
  const api = new FakeApi()
  api.addRow('root',{cwd:process.cwd()})
  return {api,manager:managerWith(api)}
}

it.each([
  ['economy',0,'deepseek-flash','low'],['balanced',2,'deepseek-flash','high'],
  ['engineering',3,'deepseek-flash','high'],['critical',4,'deepseek-v4-pro','high'],
] as const)('resolves %s and limits direct children', (profile,maxChildren,model,effort)=>{
  const plan = resolvePlan(requestedPlan({profile,reason:'compare presets'}),all)
  expect(plan).toMatchObject({maxChildren,root:{model,effort}})
  expect(!!plan.worker).toBe(maxChildren>0)
  expect(()=>requestedPlan({profile,reason:'cap'},maxChildren+1)).toThrow(/cap/)
})

it('recognizes only the Flash compatibility alias and rejects missing or unsupported efforts',()=>{
  const proposal=requestedPlan({root:{model:'deepseek-v4-flash',effort:'off'}},0)
  expect(resolvePlan(proposal,all).root).toEqual({requestedModel:'deepseek-v4-flash',model:'deepseek-flash',effort:'off'})
  expect(()=>resolvePlan(proposal,catalog(['deepseek-v4-pro']))).toThrow(/advertise/)
  expect(()=>resolvePlan(proposal,catalog(['deepseek-flash'],['high']))).toThrow(/confirm/)
  expect(()=>resolvePlan(requestedPlan({profile:'critical',reason:'risk'}),catalog(['deepseek-flash']))).toThrow(/advertise/)
  expect(reasoningInput.safeParse({root:{effort:'xhigh'}}).success).toBe(false)
  expect(()=>requestedPlan({worker:{model:'deepseek-v4-pro'}})).toThrow(/reason/)
})

it('previews without issuing a prompt, pins the plan, reconciles offline and exposes measured headers', async()=>{
  const {api,manager}=setup()
  const reasoning={...profile,root:{model:'deepseek-v4-pro' as const,effort:'max' as const},reason:'Review incompatible dimensions'}
  const preview=await manager.prepare({...prepare,reasoning,maxDirectChildren:1})
  expect(preview.modelPlan).toMatchObject({profile:'engineering',maxChildren:1,supervisorAdvice:{planning:'xhigh'},
    root:{model:'deepseek-v4-pro',effort:'max'},worker:{model:'deepseek-v4-flash',effort:'low'}})
  expect(api.promptCalls).toBe(0)
  const task={...prepare,writerMode:'read_only' as const,requestId:randomUUID(),reasoning,authority:{maxDirectChildren:1}}
  const admitted=taskAdmissionReceiptSchema.parse(await manager.task(task))
  expect(admitted.modelPlan).toEqual(preview.modelPlan)
  expect(api.modelSelections).toEqual([{sessionId:'root',...selection(admitted.modelPlan!)}])
  const events=api.rows.get('root')!.events
  expect(parseTaskPacket(events)).toMatchObject({authority:{maxDirectChildren:1},modelPlan:preview.modelPlan})
  api.failModels=true
  expect(await manager.task(task)).toMatchObject({reconciled:true,runId:admitted.runId,modelPlan:admitted.modelPlan})
  await expect(manager.task({...task,reasoning:profile})).rejects.toThrow(/different task payload/)
  expect(api.promptCalls).toBe(1)
  const addr={sessionId:'root',runId:admitted.runId}
  expect((await manager.recover(addr)).reasoning?.preparedRoot.status).toBe('unobserved')
  events.push(event('request/header',events.at(-1)!.seq+1,{header:{system:'private header',config:selection(admitted.modelPlan!)}}))
  const report=observationSchema.parse(await manager.recover(addr)).reasoning
  expect(report).toMatchObject({preparedRoot:{status:'matched'},backendVersion:'unknown'})
  expect(JSON.stringify(report)).not.toContain('private header')
  expect((await manager.memory({...addr,view:'task'}))).toMatchObject({markdown:expect.stringContaining('Codex advice only')})
})

it('blocks ambiguous selection, missing Pro justification and unverified catalog before dispatch',async()=>{
  const {api,manager}=setup()
  await expect(manager.task({...prepare,reasoning:profile,model:'anything'})).rejects.toThrow(/mix/)
  await expect(manager.task({...prepare,reasoning:{profile:'critical'}})).rejects.toThrow(/reason/)
  await expect(manager.task({...prepare,reasoning:profile,supervisionMode:'delegated'})).rejects.toThrow(/reviewed/)
  api.failModels=true
  await expect(manager.task({...prepare,reasoning:profile})).rejects.toThrow(/catalog/)
  expect(api.promptCalls).toBe(0)
})

it('suggests effort only at material boundaries and preserves independent acceptance',()=>{
  const plan=resolvePlan(requestedPlan(profile),all)
  const seen={headers:1,status:'matched' as const}
  const budget=(n:number)=>({status:'WAITING',budget:{observedTokens:n,limitTokens:100}})
  expect(recommend(plan,seen,budget(69)).advisedEffort).toBeUndefined()
  expect(recommend(plan,seen,budget(70))).toMatchObject({stage:'exception',advisedEffort:'medium'})
  expect(recommend(plan,seen,budget(90))).toMatchObject({stage:'critical',advisedEffort:'high'})
  expect(recommend(plan,seen,{...budget(10),pendingRisks:{total:1}}).stage).toBe('critical')
  expect(recommend(plan,{...seen,status:'mismatch'},budget(10)).stage).toBe('critical')
  expect(recommend(plan,seen,{...budget(97),status:'COMPLETED'})).toMatchObject({stage:'acceptance',advisedEffort:'xhigh'})
})

it('preserves parent effort and child cap after interruption even without fresh discovery',async()=>{
  const {api,manager}=setup()
  const first=taskAdmissionReceiptSchema.parse(await manager.task({...prepare,writerMode:'read_only',reasoning:profile,authority:{maxDirectChildren:1}}))
  const row=api.rows.get('root')!
  const seq=row.events.at(-1)!.seq+1
  row.running=false
  row.events.push(event('turn/start',seq,{turn:1}),event('turn/end',seq+1,{turn:1,reason:{kind:'interrupted'}}))
  const recovered=await manager.recover({sessionId:'root',runId:first.runId})
  expect(recovered.recoveryCapsule).toBeDefined()
  const continuation={...prepare,requestId:randomUUID(),parentRunId:first.runId,recoveryCapsule:recovered.recoveryCapsule}
  api.failModels=true
  await expect(manager.task({...continuation,authority:{maxDirectChildren:2}})).rejects.toThrow(/child cap/)
  await expect(manager.task({...continuation,reasoning:{profile:'economy'}})).rejects.toThrow(/inherits/)
  expect(await manager.task(continuation)).toMatchObject({modelPlan:first.modelPlan,recoveryCapsuleAccepted:true})
  expect(api.modelSelections[1]).toEqual(api.modelSelections[0])
})

it('defaults a prepared structured task to balanced and leaves legacy simple tasks unprofiled',async()=>{
  const {manager}=setup()
  const {projectDigest}=await manager.prepare(prepare)
  const structured={...prepare,projectDigest,writerMode:'read_only' as const,rationale:'Compare independent results',
    constraints:['Do not edit'],acceptanceCriteria:['Both totals match'],verification:['Check with a second method'],
    escalationConditions:['Amounts conflict'],executionBrief:{deliverable:'Reconciled totals',
      workstreams:[{id:'A',outcome:'Two sums',delegation:'root' as const,doneWhen:['Sums match']}],integration:['Explain all differences']}}
  expect(await manager.task(structured)).toMatchObject({modelPlan:{profile:'balanced',maxChildren:2}})
  expect((await setup().manager.task({...prepare,writerMode:'read_only'})).modelPlan).toBeUndefined()
})
