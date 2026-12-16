import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { previewIntent, taskIntentSchema } from '../src/task-intent.js'
import { createServer } from '../src/server.js'
import { parseTaskPacket } from '../src/fold.js'
import type { ExecutionBriefInput } from '../src/contracts.js'
import { FakeApi } from './host.fake.js'
import { managerWith } from './supervision.fixture.js'

const sessionId='guided-session'
const temps:string[]=[]
afterEach(async()=>{ for(const path of temps.splice(0)) await rm(path,{recursive:true,force:true}) })
async function temporary() { const path=await mkdtemp(join(tmpdir(),'dsh-intent-')); temps.push(path); return path }

function desktop() {
  return {
    sessionId,
    objective:'修桌面小组件，保持不置顶，不弹窗，不要启动真实任务。', writerMode:'writer' as const,
    allowedScope:['app/widget','tests/widget'],
    intent:taskIntentSchema.parse({
      requirements:[
        {id:'R1',kind:'constraint',quote:'保持不置顶',criterion:{workstreamId:'UI',doneWhenIndex:0}},
        {id:'R2',kind:'constraint',quote:'不弹窗',criterion:{workstreamId:'UI',doneWhenIndex:1}},
        {id:'R3',kind:'constraint',quote:'不要启动真实任务',criterion:{workstreamId:'PROBE',doneWhenIndex:1}},
      ],
      assumptions:[{statement:'The existing desktop-level window is reusable',impact:'routine',check:'Inspect the implementation before editing'}],
      delegated:[{choice:'Choose widget spacing',boundary:'Preserve window behavior and current preferences'}],
      references:[{kind:'repository',locator:'app/widget/Panel.swift'},{kind:'prior_decision',locator:'Approved desktop behavior note'}],
    }),
    executionBrief:{
      deliverable:'A desktop card displayed under normal windows, verified using a fake task',workstreams:[
        {id:'PROBE',dependsOn:['UI'],outcome:'Prove the window behavior without a real run',delegation:'root',doneWhen:['Native layer and focus verified'],
          units:[{name:'Isolated task fixture',purpose:'Verify idle and running states',inputs:'Pure fixture',outputs:'Widget status evidence',limits:'No model or remote dispatch',verify:'Tests assert a local fixture was used'}]},
        {id:'UI',outcome:'Keep the desktop-level window',delegation:'root',scopeHints:['app/widget'],
          doneWhen:['Ordinary window occludes card', 'No popup on launch or task update']},
      ],integration:['Root reviews the real layout and verifies no preference was changed'],
    } satisfies ExecutionBriefInput,
  }
}

type Manager=ReturnType<typeof managerWith>
async function stdio(manager:Manager) {
  const server=createServer(manager,{requirePlanReview:true})
  const input=new PassThrough()
  const output=new PassThrough()
  const waiting=new Map<number,(msg:any)=>void>()
  let serial=0, buffer=''
  output.setEncoding('utf8')
  output.on('data',c=>{
    buffer+=c
    for(let at=buffer.indexOf('\n');at>=0;at=buffer.indexOf('\n')){
      const value=JSON.parse(buffer.slice(0,at)); buffer=buffer.slice(at+1)
      const resolve=waiting.get(value.id)
      if(resolve){ waiting.delete(value.id); resolve(value) }
    }
  })
  await server.connect(new StdioServerTransport(input,output))
  const rpc=async (method:string,params:object={})=>{
    const id=++serial
    const got=Promise.withResolvers<any>()
    waiting.set(id,got.resolve)
    input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    const answer=await got.promise
    if(answer.error) throw new Error(JSON.stringify(answer.error))
    return answer.result
  }
  await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'intent fixture',version:'1'},capabilities:{}})
  input.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
  return {rpc, call: (name:string,args:object)=>rpc('tools/call',{name,arguments:args}), close:()=>server.close()}
}
function buildInput(draft:ReturnType<typeof desktop>, projectDigest:string) {
  const view=previewIntent(draft)
  if(view.status!=='READY')throw Error('Fixture should be ready')
  return {...draft,projectDigest,intentDigest:view.intentDigest,requestId:randomUUID(),supervisionMode:'reviewed' as const,
    authority:{maxDirectChildren:0},tokenBudget:{maxTokens:25_000}}
}


it('seals the previewed task before Work can reserve tokens or dispatch', async () => {
  const api = new FakeApi()
  api.addRow(sessionId, { cwd: await temporary() })
  const manager = managerWith(api)
  const work = await temporary()
  const { wireBudget } = await import('../../../scripts/work-link/guard.mjs')
  const { wireWork } = await import('../../../scripts/work-link/dispatch.mjs')
  const { readLedger } = await import('../../../scripts/work-link/budget.mjs')
  wireBudget(manager, work, 'host-1', vi.fn())
  wireWork(manager, work, 'host-1')
  const admit = vi.spyOn(manager, 'task')
  const s = await stdio(manager)
  try {
    const draft = desktop()
    const prepared = await s.call('dsh_prepare', { sessionId, objective: draft.objective, maxDirectChildren: 0 })
    const input = { ...buildInput(draft, prepared.structuredContent.projectDigest), context: '[work-task:new]' }
    expect((await s.call('dsh_task', input)).isError).toBe(true)
    const preview = await s.call('dsh_plan_review', { task: input })
    expect(preview.isError).not.toBe(true)
    expect(preview.structuredContent).toMatchObject({
      status: 'READY',
      reviewDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      review: { workerPrompt: expect.stringContaining('不要启动真实任务') },
    })
    const reviewDigest = preview.structuredContent.reviewDigest
    const sealed = { ...input, reviewDigest }
    for (const changed of [
      { ...sealed, allowedScope: ['app/widget'] },
      { ...sealed, tokenBudget: { maxTokens: 24_000 } },
      { ...sealed, authority: { maxDirectChildren: 1 } },
      { ...sealed, requestId: randomUUID() },
      { ...sealed, projectDigest: 'f'.repeat(64) },
    ]) expect((await s.call('dsh_task', changed)).isError).toBe(true)
    expect(admit).not.toHaveBeenCalled()
    expect(readLedger(work)).toHaveLength(0)
    expect(api.promptCalls).toBe(0)

    // A seal proves plan consistency, not a trusted human approval event.
    const admitted = await s.call('dsh_task', sealed)
    expect(admitted.isError).not.toBe(true)
    expect(admitted.structuredContent).toMatchObject({ accepted: true, writerMode: 'writer' })
    expect(admit).toHaveBeenCalledOnce()
    expect(admit.mock.calls[0]?.[0]).not.toHaveProperty('reviewDigest')
    expect(admit.mock.calls[0]?.[0]).not.toHaveProperty('reviewedExtensions')
    const packet = parseTaskPacket(api.rows.get(sessionId)!.events)
    expect(packet).toMatchObject({ writerMode: 'writer', allowedScope: draft.allowedScope })
    const retry = await s.call('dsh_task', sealed)
    expect(retry.structuredContent).toMatchObject({ reconciled: true, runId: admitted.structuredContent.runId })
    expect(readLedger(work)).toHaveLength(1)
    expect(api.promptCalls).toBe(1)
  } finally { await s.close() }
})

it('requires deliberate selection and binds the selected extension IDs to the reviewed task', async () => {
  const api = new FakeApi()
  api.addRow(sessionId, { cwd: await temporary() })
  const manager = managerWith(api)
  const admit = vi.spyOn(manager, 'task')
  const s = await stdio(manager)
  try {
    const draft = desktop()
    const { quote, ...rest } = draft.intent.requirements[0]!
    expect(quote).toBe('保持不置顶')
    draft.intent.requirements[0] = { ...rest,
      summary: { text: '桌面卡片应留在常规窗口后面', source: 'user_request', anchor: 'this request' },
    }
    const prepared = await s.call('dsh_prepare', { sessionId, objective: draft.objective, maxDirectChildren: 0 })
    const input = buildInput(draft, prepared.structuredContent.projectDigest)
    const extensions = [{ id: 'EXTRA', title: 'Summarize the test artifacts', tradeoff: 'One extra read-only review' }]
    const shortlist = await s.call('dsh_plan_review', { task: input, extensions })
    expect(shortlist.structuredContent).toMatchObject({
      status: 'READY', reviewAuthority: 'conversation_only', review: { selectedExtensions: [],
        extensions: [{ ...extensions[0], included: false }] },
    })
    expect(shortlist.structuredContent.review.workerPrompt).not.toContain(extensions[0]!.title)
    const blocker = await s.call('dsh_plan_review', { task: input, extensions,
      questions: [{ question: 'May this inspect the live host?', impact: 'authority' }],
    })
    expect(blocker.structuredContent).toMatchObject({
      status: 'NEEDS_CLARIFICATION', modelCallsUsed: 0, questions: ['May this inspect the live host?'],
    })
    expect((await s.call('dsh_task', { ...input, reviewDigest: shortlist.structuredContent.reviewDigest })).isError).toBe(true)
    expect((await s.call('dsh_plan_review', {
      task: input, extensions, selectedExtensions: ['UNKNOWN'],
    })).isError).toBe(true)
    const updatedDraft = { ...draft, executionBrief: { ...draft.executionBrief,
      integration: [...draft.executionBrief.integration!, 'Summarize the test artifacts from the fixture only'],
    } }
    const updated = { ...buildInput(updatedDraft, prepared.structuredContent.projectDigest), requestId: input.requestId }
    const result = await s.call('dsh_plan_review', { task: updated, extensions, selectedExtensions: ['EXTRA'] })
    expect(result.structuredContent).toMatchObject({
      status: 'READY', review: { selectedExtensions: ['EXTRA'],
        extensions: [{ ...extensions[0], included: true }],
        integration: expect.arrayContaining(['Summarize the test artifacts from the fixture only']) },
    })
    const reviewDigest = result.structuredContent.reviewDigest
    expect(reviewDigest).not.toBe(shortlist.structuredContent.reviewDigest)
    expect((await s.call('dsh_task', { ...updated, reviewDigest })).isError).toBe(true)
    expect((await s.call('dsh_task', { ...updated, reviewDigest, reviewedExtensions: ['UNKNOWN'] })).isError).toBe(true)
    expect(admit).not.toHaveBeenCalled()
    expect(api.promptCalls).toBe(0)
    const receipt = await s.call('dsh_task', { ...updated, reviewDigest, reviewedExtensions: ['EXTRA'] })
    expect(receipt.structuredContent).toMatchObject({ accepted: true })
    expect(admit.mock.calls[0]?.[0]).not.toHaveProperty('reviewedExtensions')
    const packet = parseTaskPacket(api.rows.get(sessionId)!.events)
    expect(packet).toMatchObject({ executionBrief: { integration: expect.arrayContaining(['Summarize the test artifacts from the fixture only']) } })
    expect(packet?.context).toContain('桌面卡片应留在常规窗口后面')
    expect(packet?.context).toContain('this request')
    expect(packet?.context).not.toContain('One extra read-only review')
  } finally { await s.close() }
})
