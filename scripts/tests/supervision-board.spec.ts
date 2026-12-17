import { requestedPlan, resolvePlan } from '../../packages/mcp-server/src/reasoning.js'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { event, initial, handoff, packet, progress, result, state } from '../../packages/mcp-server/tests/supervision.fixture.js'
import { guidanceText } from '../../packages/dsh-supervisor-tools/run-control-protocol.mjs'
import { projectRun } from '../board/project.mjs'
import { serve, source } from '../board/server.mjs'

const row = { hostInstanceId: 'fake', sessionId: packet.sessionId, runId: packet.runId, status:'WAITING', asOfSeq: 1 }
describe('local collaboration board', () => {
  it('distinguishes a running Root from idle, paused, pending approval and child settlement', () => {
    const snapshot = state(initial())
    const project = (patch = {}) => projectRun(snapshot, {...row,stage:'running',workerState:'RUNNING',...patch})
    expect(project()).toMatchObject({status:'WAITING',executing:true})
    for (const patch of [{workerState:'IDLE'}, {workerState:'UNKNOWN'}, {stage:'children-running'},
      {status:'APPROVAL_REQUIRED'}, {executionAuthority:{status:'PAUSED'}}, {status:'COMPLETED'}]) {
      expect(project(patch).executing).toBe(false)
    }
  })
  it('shows prepared routes and recommendations without exposing private headers or claiming backend identity',()=>{
    const modelPlan = resolvePlan(requestedPlan({reason:'Compare estimates'}),{groups:[{id:'deepseek-official',
      models:[{id:'deepseek-v4-flash',reasoning:{efforts:[{id:'high'}]}}]}]})
    const config = {provider:modelPlan.provider, model:modelPlan.root.model, reasoningEffort:'high'}
    const run = projectRun(state([...initial({modelPlan}), event('request/header',2,{header:{config,system:'never show me'}})]),{...row,asOfSeq:2})
    expect(run.profile).toBe('balanced')
    const details=JSON.stringify(run.items[0].fields)
    for(const field of ['deepseek-flash → deepseek-v4-flash','与计划一致','服务端实际版本未知','GPT 建议档位','Compare estimates']) expect(details).toContain(field)
    expect(JSON.stringify(run)).not.toContain('never show me')
  })
  it('keeps accepted exchanges only and never presents handoff as independent review', () => {
    const events = [...initial({objective:'Fix /Users/test/proj password=private '+packet.completionToken}),
      ...progress(2), event('assistant/message',4,{content:'private',step:0,turn:1,usage:{inputTokens:1,outputTokens:2,cacheReadTokens:3}}),
      event('assistant/chunk',5,{step:0,turn:1,chunk:{type:'usage',usage:{inputTokens:1,outputTokens:2,cacheReadTokens:3}}}),...handoff()]
    const run = projectRun(state(events),{...row,asOfSeq:8,status:'COMPLETED'})
    expect(run.items.map(x=>x.id)).toEqual(['task','p3','h7'])
    expect(run.reviews).toBeNull()
    expect(run.rootTokens).toBe(6)
    expect(run.lastHostEventAt).toBe(events.at(-1)?.time)
    expect(run.rootUsageObservedAt).toBe(events.find(e=>e.seq===5)?.time)
    expect(projectRun(state(initial()),row).rootUsageObservedAt).toBeNull()
    expect(JSON.stringify(run)).not.toMatch(/private|22222222|Users|11111111/)
    expect(projectRun(state(events),row)).toBeNull()
    expect(projectRun(state(initial()),{...row,runId:'foreign'})).toBeNull()
  })
  it('correlates review ids, omits private assessments and skips stale guidance', () => {
    const request = { sessionId:row.sessionId,runId:row.runId,proposal:'Change cursor',rationale:'private' }
    const key = 'dsh-review:'+createHash('sha256').update(row.runId+':q1').digest('hex').slice(0,24)
    const guide = (message:string) => ({content:[{type:'text',text:guidanceText({runId:row.runId,message,planUpdate:{baseRevision:0,nextStep:'test edges'}})}]})
    const events = [...initial(),event('tool/call',2,{name:'supervisor_review',callId:'q1',turn:1,arguments:JSON.stringify(request)}),
      result(3,'q1',{...request,approved:false,feedback:'Keep pagination'}),
      event('user/message',4,guide('revise')),event('user/message',5,guide('private')),
      event('user/message',6,{content:[{type:'text',text:'private'}]})]
    const detail = {after:{review:{id:key}},reason:'private',evidence:'private'}
    const history = {recording:'RECORDED',entries:[
      {...detail,generation:2,source:'REVIEW_CHANNEL_DECLARATION',action:'review_rejected',recordedAt:150000},
      {...detail,generation:1,source:'WORKER_REQUEST',action:'review_requested',recordedAt:125000},
    ]}
    const run = projectRun(state(events),{...row,asOfSeq:6},history)
    expect(run.items.map(x=>x.message)).toEqual([packet.objective,'Change cursor','Keep pagination','revise'])
    expect(JSON.stringify(run)).not.toContain('private')
    expect(run.reviews).toBe(0)
  })
  it('displays public criterion text and self-reported status without private evidence', () => {
    const brief = {schemaVersion:1,source:'CODEX_COMPILED',integration:['test'],workstreams:[
      {id:'CAM',outcome:'Make',delegation:'root',doneWhen:['film gate','transport']}]}
    const run = projectRun(state(initial({executionBrief:brief})),row)
    expect(run.criteria).toEqual([{ref:'CAM/0',text:'film gate',claim:'尚未报告'},{ref:'CAM/1',text:'transport',claim:'尚未报告'}])
  })
  it('keeps active runs visible when more frames arrive between listing and projection', async () => {
    const connection = {ensureConnected:vi.fn(),ensureGateReady:vi.fn(),listSessions:()=>[],cachedSession:()=>state([...initial(),...progress(2)])}
    const read = source({connection:()=>connection,runs:()=>({entries:[row],sessionErrors:[]})},'fixture')
    const result = await read()
    expect(result.partial).toBe(false)
    expect(result.runs[0].items.map(i=>i.id)).toEqual(['task'])
  })
  it('shares in-flight reads, follows status cursors and never starts a host',async()=>{
    const control = vi.fn().mockResolvedValueOnce({decisionHistory:{entries:[],nextCursor:'older'}})
      .mockResolvedValueOnce({decisionHistory:{recording:'RECORDED',entries:[{generation:1,source:'SUPERVISOR_DECLARATION',action:'record_review',recordedAt:80000,verdict:'ACCEPTED'}]}})
    const connection = {ensureConnected:vi.fn(),ensureGateReady:vi.fn(),listSessions:()=>[],cachedSession:()=>state(initial()),executionControl:control}
    const runs = vi.fn(()=>({entries:[{...row,executionAuthority:{}}],sessionErrors:[]}))
    const read = source({connection:()=>connection,runs},'fixture')
    const [first,second] = await Promise.all([read(),read()])
    expect(first).toBe(second)
    expect(runs).toHaveBeenCalledExactlyOnceWith(false)
    expect(control.mock.calls.map(([c])=>[c.action,c.historyCursor])).toEqual([['status',undefined],['status','older']])
    expect(first.runs[0].items.at(-1).message).toBe('验收通过')
  })
  it('rejects writes, cross-origin reads, non-board API requests and unknown paths',async()=>{
    const read = vi.fn(()=>({online:true,runs:[]}))
    const server = serve([read]).listen(0,'127.0.0.1')
    await once(server,'listening')
    try {
      const url = 'http://127.0.0.1:'+server.address().port+'/api/runs'
      const headers = {'x-dsh-board':'1'}
      expect((await fetch(url)).status).toBe(404)
      expect((await fetch(url,{method:'POST',headers})).status).toBe(403)
      expect((await fetch(url,{headers:{...headers,origin:'https://example.org'}})).status).toBe(403)
      expect((await fetch(url+'/secrets',{headers})).status).toBe(404)
      const policy = await (await fetch(new URL('/policy.json',url))).json()
      expect(Object.keys(policy.profiles)).toEqual(['economy','balanced','engineering','critical'])
      expect(await (await fetch(new URL('/reasoning',url))).text()).toContain('聊天派发偏好')
      const example = await (await fetch(new URL('/x65',url))).text()
      expect(example).toContain('18 项验收')
      expect(example).toContain('WIND/2')
      expect(example).toContain('尚未执行')
      const res = await fetch(url,{headers})
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(read).toHaveBeenCalledTimes(1)
    } finally { server.close() }
  })
})

it('persists only local preferences, rejects stale edits and has no task submission API',async()=>{
  const {mkdtemp,rm}=await import('node:fs/promises')
  const dir=await mkdtemp((await import('node:os')).tmpdir()+'/gate-board-')
  const server=serve([],dir+'/settings.json').listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    const origin='http://127.0.0.1:'+server.address().port
    const url=origin+'/api/preferences'
    const read=async()=> (await fetch(url,{headers:{'x-dsh-board':'1'}})).json()
    const before=await read()
    const update=(data:unknown,headers={})=>fetch(url,{method:'PUT',body:JSON.stringify(data),
      headers:{origin,'content-type':'application/json','x-dsh-board':'1','if-match':before.revision,...headers}})
    const draft={reasoning:{profile:'engineering'},maxDirectChildren:1,maxTokens:32000}
    expect((await update(draft,{origin:'https://example.org'})).status).toBe(403)
    expect((await update(draft,{'x-dsh-board':'0'})).status).toBe(403)
    expect((await update({...draft,objective:'start work'})).status).toBe(400)
    expect((await update({...draft,maxDirectChildren:5})).status).toBe(400)
    expect((await update({...draft,maxTokens:-5})).status).toBe(400)
    expect((await update({...draft,reasoning:{profile:'critical'}})).status).toBe(400)
    expect((await update(draft)).status).toBe(200)
    expect((await update(null)).status).toBe(409)
    expect((await read()).saved).toEqual(draft)
    expect((await update(null,{'if-match':(await read()).revision})).status).toBe(200)
    expect(await read()).toEqual(before)
  } finally { server.close();await rm(dir,{recursive:true,force:true}) }
})
