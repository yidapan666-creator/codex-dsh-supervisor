import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { executionBriefInputSchema, observationSchema, taskAdmissionReceiptSchema } from '../src/contracts.js'
import { parseTaskPacket } from '../src/fold.js'
import { createServer } from '../src/server.js'
import { normalizeExecutionBrief } from '../src/task-prompt.js'
import { managerWith, event, initial, packet as fixture } from './supervision.fixture.js'
import { runMemory } from '../src/shared-memory.js'
import { FakeApi } from './host.fake.js'
import { guidanceText } from '../../dsh-supervisor-tools/run-control-protocol.mjs'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'
import { mirrorCheckpoint } from '../../dsh-supervisor-tools/src/index.js'
import { readProject } from '../../dsh-supervisor-tools/project-memory.mjs'

const brief = executionBriefInputSchema.parse(JSON.parse(readFileSync(new URL('../../../config/examples/analysis.brief.json', import.meta.url),'utf8')))
const task = { sessionId:'root', objective:'复核月度退货率', rationale:'判断近期增长是否来自口径变化',
  writerMode:'read_only' as const, executionBrief:brief, constraints:['仅使用匿名汇总数据'], acceptanceCriteria:['月度表能复算'],
  verification:['交叉检查分子分母'], escalationConditions:['遇到观察窗口径冲突先停下确认'], tokenBudget:{maxTokens:90000} }
const note = {baseRevision:0, status:'识别重复退货', decision:'按订单去重',evidence:'data/退货 明细.csv',
  attempts:'按行统计导致重复',files:'无',verification:'跨月未测',unknowns:'缺失订单号的比例',nextStep:'合并两个月的退货明细',
  lesson:'先按订单去重；见退货明细，重复记录测试，订单号口径变化时复核'}
const today = new Date().toISOString().slice(0,10)
const expiry = new Date(Date.now()+86400000*7).toISOString().slice(0,10)
const fact = (title:string, value:string) => [
  '## '+title, '核验日 '+today, '复核日 '+expiry,
  '结论 一笔订单可出现多次退货，统计时以订单去重。',
  '依据 本周数据中同一笔订单有两条已完成的售后记录。',
  '验证 按订单号分组并对比原始行数，复核其中的重复记录。',
  '失效条件 如果订单编号规则变更，重新核验跨表关联方式。',
  '- 证据 '+note.evidence+' '+createHash('sha256').update(value).digest('hex'),
].join('\n')
async function project(cwd:string, markdown:string) {
  await mkdir(join(cwd,'docs')); await mkdir(join(cwd,'data'))
  await writeFile(join(cwd,note.evidence),'sample')
  await writeFile(join(cwd,'docs/project-memory-zh.md'),markdown)
}

it('reads project evidence before dispatch and rejects a changed basis without replaying admitted work',async()=>{
  const h = await reviewRuntime()
  try {
    const cwd = h.root().header.cwd
    await project(cwd,fact('退货率计算和排除条件','sample'))
    const api = new FakeApi()
    api.addRow('root',{cwd})
    const manager = managerWith(api)
    const tools = (createServer(manager) as any)._registeredTools
    const prepared = (await tools.dsh_prepare.handler({sessionId:'root',objective:task.objective},{})).structuredContent
    expect(prepared).toMatchObject({state:'checked',modelCallsUsed:0,notes:[expect.stringContaining('订单去重')]})
    expect(api.promptCalls).toBe(0)
    await expect(manager.task(task)).rejects.toThrow(/dsh_prepare/)
    const input = {...task,requestId:randomUUID(),projectDigest:prepared.projectDigest}
    await expect(manager.task({...input,verification:[]})).rejects.toThrow(/verification/)
    await expect(manager.task({...input,objective:'changed'})).rejects.toThrow(/changed/)
    await writeFile(join(cwd,note.evidence),'updated')
    await expect(manager.task(input)).rejects.toThrow(/changed/)
    expect(api.promptCalls).toBe(0)
    await writeFile(join(cwd,note.evidence),'sample')
    const result = taskAdmissionReceiptSchema.parse(await manager.task(input))
    expect(result).toMatchObject({supervisionMode:'reviewed',executionBrief:{criterionCount:5},
      sharedContext:{projectDigest:prepared.projectDigest,notes:prepared.notes}})
    await writeFile(join(cwd,note.evidence),'updated')
    expect(await manager.task(input)).toMatchObject({reconciled:true,runId:result.runId})
    expect(api.promptCalls).toBe(1)
  } finally { await h.close() }
})

it('prioritizes a matching checked note even beyond the first sixteen and never reads evidence as instructions',async()=>{
  const h = await reviewRuntime()
  try {
    const cwd=h.root().header.cwd
    await project(cwd,[...Array.from({length:17},(_,i)=>fact('历史规范第'+i+'项','sample')),fact('月度退货率核验','sample')].join('\n'))
    const view=await readProject(cwd,task.objective)
    expect(view.notes[0]).toContain('月度退货率核验')
    expect(view.omitted).toBeGreaterThan(0)
    expect(JSON.stringify(view.notes)).not.toContain('sample')
    expect(Buffer.byteLength(JSON.stringify(view.notes))).toBeLessThanOrEqual(4096)
  } finally { await h.close() }
})

it('requires verifiable units and prevents ambiguous component/analysis indexes',()=>{
  const first=brief.workstreams[0]!
  const unit=first.units![0]!
  const simple={...brief,workstreams:[{...first,units:undefined}]}
  expect(executionBriefInputSchema.safeParse({...simple,integration:[' ']}).success).toBe(false)
  expect(executionBriefInputSchema.safeParse({...simple,workstreams:[{...first,units:undefined,outcome:' '}]}).success).toBe(false)
  const compiled=normalizeExecutionBrief(task.objective,brief)
  const checks=compiled.workstreams[0]!.doneWhen
  for(const val of Object.values(unit)) expect(checks[1]).toContain(val)
  expect(checks[0]).toBe(first.doneWhen[0])
  expect(JSON.stringify(compiled)).not.toContain('"units"')
  for(const key of Object.keys(unit)) {
    expect(executionBriefInputSchema.safeParse({...brief,workstreams:[{...first,units:[{...unit,[key]:' '}]}]}).success).toBe(false)
  }
  expect(executionBriefInputSchema.safeParse({...brief,deliverable:undefined}).success).toBe(false)
  expect(executionBriefInputSchema.safeParse({...brief,workstreams:[{...first,components:[
    {name:'same',purpose:'purpose',interfaces:'io',target:'target',verify:'test'}]}]}).success).toBe(false)
})

it('mirrors TASK.md and reconstructs it on both sides after changed guidance, restart and tampering',async()=>{
  const h=await reviewRuntime()
  try {
    const cwd=h.root().header.cwd
    const api=new FakeApi()
    api.addRow('root',{cwd})
    const manager=managerWith(api)
    const {projectDigest}=await manager.prepare(task)
    const receipt=taskAdmissionReceiptSchema.parse(await manager.task({...task,projectDigest}))
    const addr={sessionId:'root',runId:receipt.runId}
    Object.assign(h.address,addr)
    h.root().events[0]!.data=structuredClone(api.rows.get('root')!.events.at(-1)!.data)
    const packet=parseTaskPacket(h.root().events)
    expect(packet?.schemaVersion).toBe(2)
    const path=join(cwd,'dsh-gate','memory',addr.runId,'TASK.md')
    await mirrorCheckpoint(h.root(),h.root().events[0]!)
    expect(await readFile(path,'utf8')).toContain(brief.deliverable!)
    await h.call('supervisor_memory_update',{...addr,...note})
    const root=h.root()
    const text=guidanceText({runId:addr.runId,message:'Use a matched window',planUpdate:{baseRevision:0,nextStep:'Check the cutoff first'}})
    root.events.push(event('user/message',4,{content:[{type:'text',text}]}))
    await mirrorCheckpoint(root,root.events.at(-1)!)
    const md=await readFile(path,'utf8')
    for(const field of [note.lesson,task.rationale,task.constraints[0]!,task.escalationConditions[0]!,'90000','BASE/1','Check the cutoff first','New guidance']) expect(md).toContain(field)
    if(packet?.schemaVersion===2) expect(md).not.toContain(packet.completionToken)
    await writeFile(path,'tampered approval')
    await h.restart()
    const view={...addr,view:'task' as const}
    expect((await h.call('supervisor_memory_read',view)).memory).toMatchObject({markdown:md,checkpointBehindPlan:true})
    api.addRow('root',{cwd,running:true,events:h.root().events})
    api.executionControl=async input=>(await h.post(input))!
    const next=managerWith(api)
    expect(await next.memory(view)).toMatchObject({markdown:md,checkpointBehindPlan:true,revision:1,planRevision:1})
    const recovered=observationSchema.parse(await next.recover(addr))
    expect(recovered.resumeMemory).toMatchObject({checkpointBehindPlan:true})
    expect(recovered.resumeMemory?.nextStep).not.toBe(note.nextStep)
    await h.call('supervisor_memory_update',{...addr,...note,baseRevision:1,nextStep:'Check cutoff now'})
    expect((await h.call('supervisor_memory_read',view)).memory).toMatchObject({checkpointBehindPlan:false,revision:2})
    expect((await h.call('supervisor_memory_read',{...addr,revision:1})).memory).toMatchObject({historical:true,markdown:expect.stringContaining(note.nextStep)})
    await expect(h.call('supervisor_memory_read',{...addr,revision:7})).rejects.toThrow(/committed/)
    expect((await readProject(cwd)).notes).toEqual([])
    expect(api.promptCalls).toBe(1)
  } finally { await h.close() }
})

it('keeps whole constraints or flags omission and excludes credentials and raw messages',()=>{
  const events = initial({objective:'Analyze password=private '+fixture.completionToken,
    constraints:Array(6).fill('x'.repeat(3500)),budget:{maxTokens:90000}})
  events.push(event('assistant/message',2,{turn:1,step:1,content:'unrelated detail',
    usage:{inputTokens:20,outputTokens:4,cacheReadTokens:6}}))
  const view=runMemory(events,{sessionId:fixture.sessionId,runId:fixture.runId,view:'task'})
  if (!('omitted' in view)) throw new Error('expected task record')
  expect(view.omitted).toContain('Scope and constraints')
  expect(view.markdown).toContain('Root tokens observed 30 / tree limit 90000')
  for(const raw of ['xxxx',fixture.completionToken,'private','unrelated detail']) expect(view.markdown).not.toContain(raw)
  expect(Buffer.byteLength(view.markdown)).toBeLessThanOrEqual(16384)
})
