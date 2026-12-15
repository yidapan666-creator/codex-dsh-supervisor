import { randomUUID } from 'node:crypto'
import { mkdtemp,rm,stat,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach,beforeEach,expect,it } from 'vitest'
import { readPreferences,savePreferences } from '../src/chat-preferences.js'
import { FakeApi } from './host.fake.js'
import { managerWith } from './supervision.fixture.js'

let dir:string,file:string
const saved={reasoning:{profile:'engineering',root:{effort:'max'},worker:{effort:'low'},supervisor:{planning:'xhigh'}},
  maxDirectChildren:1,maxTokens:60000}
const input={sessionId:'root',objective:'Reconcile sales',writerMode:'read_only' as const}
function setup() {
  const api=new FakeApi()
  api.addRow('root',{cwd:dir})
  return {api,manager:managerWith(api,undefined,file)}
}
beforeEach(async()=>{
  dir=await mkdtemp(join(tmpdir(),'gate-prefs-'))
  file=join(dir,'chat.json')
  savePreferences(file,readPreferences(file).revision,saved)
})
afterEach(async()=>{await rm(dir,{recursive:true,force:true})})

it('applies local defaults without pasting settings and retries using the admitted cap and budget',async()=>{
  const {api,manager}=setup()
  const preview=await manager.prepare(input)
  expect(preview.modelPlan).toMatchObject({profile:'engineering',maxChildren:1,root:{effort:'max'},worker:{effort:'low'}})
  expect(preview.chatPreferences).toEqual(saved)
  expect(api.promptCalls).toBe(0)
  const task={...input,projectDigest:preview.projectDigest,requestId:randomUUID()}
  const admitted=await manager.task(task)
  expect(admitted).toMatchObject({modelPlan:preview.modelPlan,supervisionMode:'reviewed',tokenBudget:{maxTokens:60000},
    sharedContext:{projectDigest:preview.projectDigest}})
  savePreferences(file,readPreferences(file).revision,null)
  api.failModels=true
  expect(await manager.task(task)).toMatchObject({reconciled:true,modelPlan:preview.modelPlan,runId:admitted.runId})
  expect(api.promptCalls).toBe(1)
})

it('allows a one-off effort, zero children and budget without changing defaults',async()=>{
  const {manager}=setup()
  const once={...input,reasoning:{root:{effort:'low' as const}}}
  const p=await manager.prepare({...once,maxDirectChildren:0})
  expect(p.modelPlan).toMatchObject({profile:'engineering',root:{effort:'low'},maxChildren:0,supervisorAdvice:{planning:'xhigh'}})
  const t=await manager.task({...once,projectDigest:p.projectDigest,authority:{maxDirectChildren:0},tokenBudget:{maxTokens:32000}})
  expect(t).toMatchObject({modelPlan:p.modelPlan,tokenBudget:{maxTokens:32000}})
  expect(readPreferences(file).saved).toEqual(saved)
  expect((await manager.prepare({...input,reasoning:{profile:'balanced'}})).modelPlan).toMatchObject({profile:'balanced',root:{effort:'high'}})
})

it('requires fresh preparation if defaults change, respects legacy tasks and refuses broken preferences',async()=>{
  const {api,manager}=setup()
  const {projectDigest}=await manager.prepare(input)
  savePreferences(file,readPreferences(file).revision,{...saved,maxTokens:70000})
  await expect(manager.task({...input,projectDigest})).rejects.toThrow(/preferences changed/)
  expect(api.promptCalls).toBe(0)
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  await writeFile(file,'invalid')
  await expect(manager.prepare(input)).rejects.toThrow(/verify saved/)
  expect((await manager.task(input)).modelPlan).toBeUndefined()
})
