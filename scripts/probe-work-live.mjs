// A real local DSH Web Host with scripted, loopback-only chat completions.
// No user credentials, live Host session store, paid model or repository writes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { JSDOM } from '../.dsh-state/dsh/node_modules/jsdom/lib/api.js'
import { GatewayManager } from '../packages/mcp-server/dist/gateway.js'
import { transact } from './work-link/budget.mjs'
import { readIndex } from './work-link/delivery.mjs'
import { linkedBoard } from './work-link/board.mjs'
import { serve, source } from './board/server.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = await realpath(await mkdtemp(join(tmpdir(), 'gate-reconnect-')))
const state = join(dir, '.dsh-state')
const home = join(state, 'work-home')
const token = randomUUID()
const env = { DSH_DEFAULT_TASK_TOKEN_BUDGET:'50000000', PATH: process.env.PATH, HOME: dir, DSH_RUN_JOURNAL_ENABLED:'false' }
const children = new Set()
const servers = []
let manager, window, sidebar
async function listen(server) {
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
function run(args, extra = {}) {
  const child = spawn(process.execPath, args, {cwd:dir, env:{...env,...extra},stdio:['pipe','pipe','inherit']})
  children.add(child)
  child.once('exit', () => children.delete(child))
  return child
}
async function client() {
  const proc = run(['scripts/work.mjs','mcp'])
  const lines = createInterface({input:proc.stdout})[Symbol.asyncIterator]()
  let next = 0
  const send = msg => proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n')
  async function rpc(method,params) {
    const id = ++next
    send({id,method,params})
    for (;;) {
      const line = await lines.next()
      assert(!line.done, 'Client closed during '+method)
      const response = JSON.parse(line.value)
      if (response.id !== id) continue
      if (response.error) throw Error(response.error.message)
      return response.result
    }
  }
  await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'live-check',version:'1'}})
  send({method:'notifications/initialized'})
  return {
    async close() {
      const exited = once(proc,'exit')
      proc.kill()
      await exited
    },
    async call(name,args={}) {
      const result = await rpc('tools/call',{name,arguments:args})
      if (result.isError) throw Error(name+' '+result.content[0].text.slice(0,360))
      return result.structuredContent ?? JSON.parse(result.content[0].text)
    },
  }
}

const advance = Promise.withResolvers()
const release = Promise.withResolvers()
const nextMilestone = 'Second test milestone'
let step = 0
const milestone = 'Offline test milestone'
const summary = 'Offline test handoff'
const emitted = new Map()
async function fixture(req,res) {
  assert.equal(req.method,'POST')
  assert(req.url.endsWith('/chat/completions'))
  let body = ''
  for await (const chunk of req) body += chunk
  const {messages,model} = JSON.parse(body)
  const prompt = messages.findLast(m=>m.role==='user' && typeof m.content==='string' && m.content.includes('<dsh-supervised-task>'))
  assert(prompt,'Missing task packet')
  const {sessionId,runId,completionToken,context} = JSON.parse(prompt.content.split('<dsh-supervised-task>')[1].split('</dsh-supervised-task>')[0])
  assert(context.includes('[work-link-v1]') && !context.includes('Reconcile first'))
  const i = ++step
  assert(i<=5,'Unexpected additional completion')
  if (i===2) await advance.promise
  if (i===3) await release.promise
  const name = i<=2 ? 'supervisor_progress' : 'supervisor_handoff'
  const args = i<=2 ? {sessionId,runId,phase:i===1?'investigating':'verifying',milestone:i===1?milestone:nextMilestone,nextAction:'Check reconnect',needsSupervisor:false}
    : {sessionId,runId,completionToken,status:'completed',stage:'offline-reconnect',summary,files:[],verification:[],artifacts:['result.md']}
  emitted.set(args.milestone ?? args.summary,Date.now())
  const delta = {tool_calls:[{index:0,id:'call_'+i,type:'function',function:{name,arguments:JSON.stringify(args)}}]}
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  for (const [part,finish_reason] of [[{role:'assistant'},null],[delta,null],[{},'tool_calls']]) {
    const frame = {id:'local-'+i,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model,
      choices:[{index:0,delta:part,finish_reason}]}
    res.write('data: '+JSON.stringify(frame)+'\n\n')
  }
  res.write('data: '+JSON.stringify({id:'local-'+i,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model,choices:[],
    usage:{prompt_tokens:1000,completion_tokens:100,total_tokens:1100,prompt_cache_hit_tokens:200,prompt_cache_miss_tokens:800}})+'\n\n')
  res.end('data: [DONE]\n\n')
}

async function check() {
  for (const sub of [home,join(state,'host'),join(dir,'scripts'),join(dir,'project')]) await mkdir(sub,{recursive:true})
  await symlink(join(root,'packages'),join(dir,'packages'))
  await copyFile(join(root,'scripts/work.mjs'),join(dir,'scripts/work.mjs'))
  await cp(join(root,'scripts/work-link'),join(dir,'scripts/work-link'),{recursive:true})
  await cp(join(root,'.dsh-state/work-home/profiles'),join(home,'profiles'),{recursive:true,verbatimSymlinks:true})
  await writeFile(join(state,'host/auth.token'),token,{mode:0o600})
  const modelPort = await listen(createServer((req,res)=>fixture(req,res).catch(e=>{res.writeHead(400).end();fail(e)})))
  const reservation = createServer()
  const hostPort = await listen(reservation)
  await new Promise(resolve=>reservation.close(resolve))
  const host = 'http://127.0.0.1:'+hostPort
  await writeFile(join(state,'host/http-127.0.0.1-'+hostPort+'.pid'),JSON.stringify({url:host,dshHome:home}))
  const web = run([join(root,'.dsh-state/dsh/apps/cli/lib/bin.js'),'web','--host','127.0.0.1','--port',String(hostPort),'--no-open'],
    {CHOKIDAR_USEPOLLING:'1',DSH_HOME:home,DSH_GATE_RUNTIME_STATE_DIR:state,DSH_HOST_TOKEN:token,
     DEEPSEEK_API_KEY:'local-test-only',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+modelPort})
  web.stdout.resume()
  for (let i=0;;i++) {
    if (web.exitCode!==null || i===80) throw Error('Test Host failed to start')
    try { await fetch(host,{signal:AbortSignal.timeout(500)}); break } catch { await sleep(100) }
  }
  manager = GatewayManager.fromEnvironment({...env,DSH_HOST_URL:host,DSH_HOST_TOKEN:token})
  const readHost = source(manager,'probe')
  const boardPort = await listen(linkedBoard(serve([readHost],join(dir,'preferences.json')),readHost,state))
  await writeFile(join(state,'work.json'),JSON.stringify({hostPort,boardPort}))
  const project = join(dir,'project')
  await mkdir(join(project,'src'))
  await writeFile(join(project,'result.md'),'single fixture document')
  const evidence = join(project,'src/receipt.js')
  const fact = 'export const reconcile = true'
  await writeFile(evidence,fact)
  const day = offset => new Date(Date.now()+offset*86400000).toISOString().slice(0,10)
  await writeFile(join(project,'WORKING_MEMORY.md'),[
    '## Offline reconnect verification', '核验日 '+day(0),'复核日 '+day(10),
    '结论 Reconcile first using the original admission receipt.',
    '依据 A retry after a lost response must preserve identity.',
    '验证 Check that both clients find one matching run.',
    '失效条件 Recheck if the admission protocol changes.',
    '- 证据 src/receipt.js '+createHash('sha256').update(fact).digest('hex'),
  ].join('\n'))
  const first = await client()
  const {sessionId} = await first.call('dsh_start_or_connect',{cwd:join(dir,'project')})
  const objective = 'Offline reconnect fixture'
  const {projectDigest,notes,work,workBudget} = await first.call('dsh_prepare',{sessionId,objective,maxDirectChildren:0})
  assert(notes.some(note=>note.includes('WORKING_MEMORY.md') && note.includes('Reconcile first')))
  assert.equal(work.source,'Codex Work')
  assert.equal(workBudget.defaultTokens,500000)
  assert.equal(workBudget.maxDirectChildren,0)
  await assert.rejects(first.call('dsh_task',{sessionId,requestId:randomUUID(),objective,projectDigest,
    reasoning:{profile:'balanced'},model:'deepseek-flash',authority:{maxDirectChildren:0}}),/Do not mix/)
  assert.equal((await first.call('dsh_budget')).daily.held,0)
  console.log('Rejected local validation left no reservation.')
  const requestId = randomUUID()
  const receipt = await first.call('dsh_task',{sessionId,requestId,objective,projectDigest,
    supervisionMode:'delegated',writerMode:'read_only',authority:{maxDirectChildren:0}})
  assert.equal(receipt.requestId,requestId)
  assert.equal(receipt.tokenBudget.maxTokens,500000)
  const address = {sessionId,runId:receipt.runId}
  await first.close()
  console.log('First client disconnected after one admission')
  const board = 'http://127.0.0.1:'+boardPort
  const page = await fetch(board)
  window = new JSDOM(await page.text(),{
    url:board+'/#run='+receipt.boardKey,runScripts:'outside-only',pretendToBeVisual:true,
  }).window
  window.AbortSignal = AbortSignal
  window.fetch = (path,options) => {
    const url = new URL(path,board)
    assert.equal(url.origin,board)
    return fetch(url,options)
  }
  window.eval(await (await fetch(board+'/board.js')).text())
  async function openSidebar(link) {
    sidebar?.close()
    sidebar = new JSDOM(await (await fetch(board+'/desktop')).text(), {
      url:link,runScripts:'outside-only',pretendToBeVisual:true,
    }).window
    sidebar.AbortController = AbortController
    sidebar.fetch = window.fetch
    sidebar.eval(await (await fetch(board+'/desktop.js')).text())
  }
  async function expectSidebar(text, count, state='执行中') {
    const doc = sidebar.document
    for (let i=0;i<95;i++) {
      if (doc.getElementById('state').textContent===state &&
          doc.querySelector('#events li p')?.textContent===text) {
        assert.equal(doc.querySelectorAll('#events li').length,count)
        assert(doc.getElementById('ids').textContent.includes(receipt.boardKey))
        const lag = Date.now()-emitted.get(text)
        console.log('Sidebar',state,text,'observed within',lag,'ms')
        assert(lag<10000)
        return
      }
      await sleep(100)
    }
    throw Error('Sidebar missed '+text+' · '+doc.getElementById('title').textContent)
  }
  await openSidebar(board+'/desktop')
  async function rendered(status,expected) {
    const {document} = window
    for (let i=0;i<80;i++) {
      if (document.querySelector('#summary .badge')?.textContent===status &&
          document.querySelector('#feed details:last-child .excerpt')?.textContent===expected) {
        assert.equal(document.querySelector('#list .picked')?.dataset.id,receipt.boardKey)
        assert.equal(document.querySelectorAll('#feed details').length,expected===milestone ? 2 : 4)
        console.log('Rendered:',status,expected)
        return
      }
      await sleep(100)
    }
    throw Error('Missing rendered state: '+status+' '+document.getElementById('live').textContent+' '+document.getElementById('summary').textContent.slice(0,90))
  }
  async function snapshot(expected) {
    for (let i=0;i<5;i++) {
      const response = await fetch(board+'/api/runs',{headers:{'X-DSH-Board':'1'},signal:AbortSignal.timeout(4200)})
      const [data] = await response.json()
      assert(data.online && !data.partial,'Board disconnected or partial')
      assert.equal(data.runs.length,1)
      const [row] = data.runs
      assert.equal(row.id,receipt.boardKey)
      assert(!JSON.stringify(row).includes(token))
      console.log('Board:',row.executing?'RUNNING':row.status,row.items.map(x=>x.title))
      if (row.items.at(-1).message===expected && (expected!==summary || row.status==='COMPLETED')) return row
      await sleep(2600)
    }
    throw Error('Board missed '+expected+' at fixture step '+step)
  }
  const live = await snapshot(milestone)
  assert.equal(live.executing,true)
  await rendered('执行中',milestone)
  await expectSidebar(milestone,2)
  sidebar.document.getElementById('pin').click()
  const pinned = sidebar.location.href
  assert(pinned.endsWith('.'+receipt.boardKey))
  await openSidebar(pinned)
  const second = await client()
  const report = await second.call('dsh_runs')
  assert.equal(report.entries.length,1)
  assert.equal(report.entries[0].requestId,requestId)
  const retry = await second.call('dsh_task',{sessionId,requestId,objective,projectDigest,
    supervisionMode:'delegated',writerMode:'read_only',authority:{maxDirectChildren:0}})
  assert.equal(retry.reconciled,true)
  assert.equal(retry.runId,receipt.runId)
  const during=await second.call('dsh_budget')
  assert.equal(during.tasks.length,1)
  assert.equal(during.daily.committed,500000)
  assert.equal(during.daily.used,1100)
  const recovered = await second.call('dsh_recover',address)
  assert.equal(recovered.recovery.kind,'REATTACHED')
  assert.equal(recovered.runId,address.runId)
  assert.equal(recovered.sessionId,sessionId)
  console.log('Reattached during execution at',recovered.asOfSeq)
  // The Host accepts ordinary progress at most once per minute. Keep both
  // updates ordinary, then time the UI from emission, excluding this gap.
  console.log('Waiting for the Host milestone interval before progress 2')
  // Interrupt only the disposable monitor's local discovery file. The independent
  // Host and admitted task continue. No external traffic or live configuration.
  await writeFile(join(state,'work.json'),'{}')
  for(let i=0;i<90&&!transact(state,rows=>rows[0].monitorFailures);i++)await sleep(200)
  assert(transact(state,rows=>rows[0].monitorFailures)>0,'Monitor did not report lost Host')
  await writeFile(join(state,'work.json'),JSON.stringify({hostPort,boardPort}))
  await sleep(Math.max(0,emitted.get(milestone)+61500-Date.now()))
  const watched=transact(state,rows=>rows[0])
  assert(watched.checked>watched.started+25000,'Independent budget monitor did not observe the live task')
  assert.equal(watched.used,1100)
  assert.equal(watched.monitorFailures,0)
  assert(watched.heartbeat>watched.started+25000)
  console.log('Monitor reported offline and reattached without replay.')
  console.log('Detached budget monitor checked the active Host after disconnect')
  advance.resolve()
  await expectSidebar(nextMilestone,3)
  release.resolve()
  // Measure first visibility concurrently. A wait response can take the full
  // observation window even when the sidebar already shows the terminal event.
  const [final] = await Promise.all([
    second.call('dsh_wait',{...address,afterAsOfSeq:recovered.asOfSeq,timeoutMs:10000}),
    expectSidebar(summary,4,'运行完成'),
  ])
  assert.equal(final.status,'COMPLETED',final.stage)
  assert(final.asOfSeq>recovered.asOfSeq)
  const rows=await readIndex(state)
  assert.equal(rows.length,1)
  assert.equal(rows[0].key,receipt.boardKey)
  assert.equal(rows[0].invalid,false)
  assert.deepEqual(rows[0].files.map(f=>f.path),['result.md'])
  const again=await second.call('dsh_wait',{...address,afterAsOfSeq:final.asOfSeq,timeoutMs:1000})
  assert.equal(again.status,'COMPLETED')
  assert.deepEqual(await readIndex(state),rows)
  console.log('Repeat wait kept one verified file pointer.')
  const bills=await second.call('dsh_budget')
  assert.equal(bills.tasks.length,1)
  assert.equal(bills.daily.used,3300)
  assert.equal(bills.daily.held,0)
  assert.equal(bills.tasks[0].quality.filesValid,true)
  assert.equal(bills.tasks[0].quality.artifacts,1)
  assert.equal(bills.tasks[0].blocker,'已交接')
  assert(sidebar.document.getElementById('owner').textContent.includes('交接'))
  console.log('Usage verified',bills.daily.buckets,'no duplicate debit')
  const done = await snapshot(summary)
  assert.equal(done.status,'COMPLETED')
  await rendered('运行完成',summary)
  assert.deepEqual(done.items.map(x=>x.message),[objective,milestone,nextMilestone,summary])
  const wrong = pinned.replace(/#[0-9a-f]{16}/,'#0000000000000000')
  await openSidebar(wrong)
  for (let i=0;i<30;i++) {
    if (sidebar.document.getElementById('title').textContent.includes('未关联')) break
    await sleep(100)
  }
  assert.match(sidebar.document.getElementById('title').textContent,/主机不匹配/)
  assert.equal(sidebar.document.querySelectorAll('li').length,0)
  const fresh = await second.call('dsh_start_or_connect',{cwd:project})
  assert.notEqual(fresh.sessionId,sessionId)
  const prepare = () => second.call('dsh_prepare',{sessionId:fresh.sessionId,objective,maxDirectChildren:0})
  const before = await prepare()
  assert(before.notes.some(n=>n.includes('Reconcile first')))
  await writeFile(evidence,'changed')
  const after = await prepare()
  assert.equal(after.excluded,1)
  assert.equal(after.notes.length,0)
  assert.notEqual(before.projectDigest,after.projectDigest)
  console.log('Fresh session recovered checked memory and rejected stale evidence.')
  assert.equal(step,3)
  const start=async(sid,objective,ref)=>{
    const pre=await second.call('dsh_prepare',{sessionId:sid,objective,maxDirectChildren:0})
    const r=await second.call('dsh_task',{sessionId:sid,objective,projectDigest:pre.projectDigest,
      requestId:randomUUID(),context:'[work-task:'+ref+']',authority:{maxDirectChildren:0},
      writerMode:'read_only',supervisionMode:'delegated'})
    let o
    for(let i=0;i<5;i++){
      o=await second.call('dsh_wait',{sessionId:sid,runId:r.runId,
        afterAsOfSeq:o?.asOfSeq??r.initialWaitAfterAsOfSeq,timeoutMs:2000})
      if(o.status!=='WAITING')break
    }
    assert.equal(o.status,'COMPLETED',o.stage)
    return r.tokenBudget.maxTokens
  }
  assert.equal(await start(sessionId,'只读核对第二份独立文档','new'),100000)
  assert.equal(await start(fresh.sessionId,'Rework with a changed description',bills.tasks[0].original),496700)
  const finalBills=await second.call('dsh_budget')
  assert.equal(finalBills.tasks.length,3)
  assert.equal(finalBills.daily.held,0)
  assert.equal(finalBills.daily.used,5500)
  assert.equal(new Set(finalBills.tasks.map(t=>t.original)).size,2)
  assert.equal(step,5)
  console.log('Independent goal in the same session and cross-session rework used separate correct budgets.')
  await second.close()
  console.log('Verified first run with four unique timeline entries plus two lineage checks. External model calls: 0.')
}

let fail
const failure = new Promise((_,reject)=>{fail=reject})
const timer = setTimeout(()=>fail(Error('Probe timeout at step '+step)),105000)
try { await Promise.race([check(),failure]) }
finally {
  clearTimeout(timer)
  release.resolve()
  advance.resolve()
  sidebar?.close()
  window?.close()
  manager?.stopClients()
  for (const server of servers) {server.close();server.closeAllConnections()}
  await Promise.all([...children].map(async proc=>{
    const exited = once(proc,'exit')
    proc.kill()
    const force = setTimeout(()=>proc.kill('SIGKILL'),1500)
    await exited
    clearTimeout(force)
  }))
  await rm(dir,{force:true,recursive:true,maxRetries:2})
}
