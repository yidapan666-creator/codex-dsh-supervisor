import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, observeAdmissions, pinFor, readPin, selectSnapshot } from './link.mjs'
import { linkedBoard } from './board.mjs'
import { migrated } from './config.mjs'
import { validateChanges, expectedMemory } from './freeze.mjs'
import { parseProfile, environment } from './runtime.mjs'

const host='host-a', sessionId='session-a', requestId='request-a', runId='run-a'
const input = {sessionId,requestId}
const receipt = {...input,hostInstanceId:host,runId,accepted:true,boardKey:digest(host+':'+runId).slice(0,20)}
const pin=pinFor(receipt,input,host)
const run={id:pin.key,label:'sample',status:'WAITING',executing:true,items:[],secret:'not-public'}
const good={instance:pin.instance,online:true,runs:[run]}
const p = {hostPort:18093,boardPort:18094}
async function tmp(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(),'work-link-')))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}

test('scope to one explicit local installation',()=>{
  for(const hostPort of [0,18094,'18080',65536]) assert.throws(()=>parseProfile({...p,hostPort}))
  const env=environment({DSH_HOST_URLS:'old',DSH_HOST_TOKEN:'bad',DSH_HOST_LAUNCH:'stale',DSH_DEFAULT_TASK_TOKEN_BUDGET:'50000'},18093,'/tmp/state')
  assert.deepEqual(env,{DSH_HOST_URL:'http://127.0.0.1:18093',DSH_HOST_TOKEN_FILE:'/tmp/state/host/auth.token',DSH_DEFAULT_TASK_TOKEN_BUDGET:'50000'})
})

test('verified fresh admission writes only opaque IDs, no replay on receipt reconciliation',async t=>{
  const dir=await tmp(t)
  let calls=0
  const manager=observeAdmissions({task:async args=>{calls++;assert.equal(args,input);return receipt}},dir,host)
  assert.equal(await readPin(dir),null)
  assert.equal(await manager.task(input),receipt)
  assert.equal(calls,1)
  assert.deepEqual(await readPin(dir),pin)
  const file=join(dir,'desktop-receipt.json')
  assert.equal(await readFile(file,'utf8'),JSON.stringify(pin))
  await writeFile(file,JSON.stringify({...pin,key:'1'.repeat(20)}))
  await observeAdmissions({task:async()=>({...receipt,reconciled:true})},dir,host).task(input)
  assert.equal((await readPin(dir)).key,'1'.repeat(20))
})

test('post-admission IO failure preserves exact receipt and never retries',async t=>{
  let calls=0,warnings=0
  const manager=observeAdmissions({task:async()=>{calls++;return receipt}},join(await tmp(t),'absent'),host,()=>warnings++)
  assert.equal(await manager.task(input),receipt)
  assert.equal(calls,1)
  assert.equal(warnings,1)
})
test('uncertain admission propagates once and leaves no false receipt',async t=>{
  let calls=0
  const dir=await tmp(t)
  const manager=observeAdmissions({task:async()=>{calls++;throw Error('disconnected')}},dir,host)
  await assert.rejects(manager.task(input),/disconnected/)
  assert.equal(calls,1)
  assert.equal(await readPin(dir),null)
})
test('rejects mismatched task, Host or session',()=>{
  for(const patch of [{sessionId:'x'},{requestId:'x'},{hostInstanceId:'x'},{accepted:false},{boardKey:'x'},{runId:'x'}])
    assert.throws(()=>pinFor({...receipt,...patch},input,host))
})
test('wrong Host, partial, duplicates and same-name runs cannot bind',()=>{
  for (const [patch,state] of [[{online:false},'offline'],[{instance:'wrong'},'mismatch'],[{partial:true},'partial'],
    [{runs:[run,run]},'ambiguous'],[{runs:[{...run,id:'other'}]},'missing']]) {
    assert.deepEqual(selectSnapshot({...good,...patch},pin),{state})
  }
  assert.equal(selectSnapshot(good,null).state,'empty')
  assert(!JSON.stringify(selectSnapshot(good,pin)).includes('not-public'))
})

test('only rewrites the selected Gate registration and preserves manual approval',async ()=>{
  const sample = await readFile(new URL('../../config/codex-mcp.example.toml',import.meta.url),'utf8')
  const original = sample.replaceAll('<workspace-root>','/old')+'\n[other]\nargs = ["untouched"]\n'
  const after=migrated(original,'/my gate',p)
  assert.match(after,/args = \["\/my gate\/scripts\/work-link\/entry.mjs"\]/)
  assert.match(after,/DSH_HOST_URL = "http:\/\/127.0.0.1:18093"/)
  assert.match(after,/approval_mode = "prompt"/)
  assert.match(after,/\[other\]\nargs = \["untouched"\]/)
  assert.equal(migrated(after,'/my gate',p),after)
  for (const change of [original.replace('"prompt"','"approve"'),original.replace('360','100'),
    original.replace('args = [','args = ["unknown", '),original+'\n[mcp_servers.dsh_gate]\n']) {
    assert.throws(()=>migrated(change,'/test',p))
  }
})
test('snapshot guard refuses staged, missing or unrelated work',()=>{
  const files=['a','scripts/probe-work-live.mjs']
  const valid=' M a\0?? scripts/probe-work-live.mjs\0'
  validateChanges(valid,files)
  for (const value of ['',valid+' M extra\0',valid.replace(' M ','M  ')]) assert.throws(()=>validateChanges(value,files))
  assert.match(expectedMemory('old\n'),/## 看板实时进度/)
})
test('HTTP endpoint is read-only, redacted, same origin and exact-pin only',async t=>{
  const dir=await tmp(t)
  const original=createServer((req,res)=>res.end('original board'))
  const app=linkedBoard(original,async()=>good,dir)
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{app.close();app.closeAllConnections()})
  const origin='http://127.0.0.1:'+app.address().port
  const url=origin+'/api/desktop'
  const headers={'X-DSH-Board':'1'}
  assert.equal(await (await fetch(origin)).text(),'original board')
  assert.equal((await fetch(url)).status,403)
  assert.equal((await fetch(url,{headers,method:'POST'})).status,403)
  assert.equal((await fetch(url,{headers:{...headers,origin:'https://example.org'}})).status,403)
  assert.equal((await fetch(url+'?run=x',{headers})).status,400)
  assert.equal((await (await fetch(url,{headers})).json()).state,'empty')
  const linked=await (await fetch(url+'?host='+pin.instance+'&run='+pin.key,{headers})).json()
  assert.equal(linked.state,'linked')
  assert.equal(linked.run.secret,undefined)
  assert.equal((await fetch(origin+'/desktop')).headers.get('cache-control'),'no-store')
})

test('activation, idempotence, rollback and stale rollback use only a temporary config',async t=>{
  const {cp,mkdir}=await import('node:fs/promises')
  const {execFile}=await import('node:child_process')
  const {promisify}=await import('node:util')
  const run=promisify(execFile)
  const dir=await tmp(t)
  const app=createServer((req,res)=>res.end(JSON.stringify({instance:pin.instance,state:'empty',version:1})))
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(()=>{app.close();app.closeAllConnections()})
  const boardPort=app.address().port
  const cfg=join(dir,'config.toml')
  const old=(await readFile(new URL('../../config/codex-mcp.example.toml',import.meta.url),'utf8'))
    .replaceAll('<workspace-root>','/previous').replace(/^DSH_HOST_TOKEN_FILE.*$/m,'')
  await writeFile(cfg,old)
  await mkdir(join(dir,'.dsh-state'))
  await writeFile(join(dir,'.dsh-state/work.json'),JSON.stringify({hostPort:18093,boardPort}))
  await cp(new URL('./',import.meta.url),join(dir,'scripts/work-link'),{recursive:true})
  const status={instance:pin.instance,host:'http://127.0.0.1:18093',board:'http://127.0.0.1:'+boardPort}
  await writeFile(join(dir,'scripts/work.mjs'),'console.log('+JSON.stringify(JSON.stringify(status))+')')
  const config=mode=>run(process.execPath,['scripts/work-link/config.mjs',mode],{cwd:dir,env:{CODEX_HOME:dir},timeout:8000})
  await config('check')
  assert.equal(await readFile(cfg,'utf8'),old)
  await config('activate')
  const active=await readFile(cfg,'utf8')
  assert.match(active,/scripts\/work-link\/entry.mjs/)
  assert.match(active,/DSH_HOST_TOKEN_FILE/)
  await config('activate')
  await writeFile(cfg,active+'\n# user change')
  await assert.rejects(config('rollback'))
  await writeFile(cfg,active)
  await config('rollback')
  assert.equal(await readFile(cfg,'utf8'),old)
})

test('one admission, two intermediate milestones, disconnect, Host swap and final observation',async t=>{
  const dir=await tmp(t)
  let calls=0
  const manager=observeAdmissions({task:async()=>{calls++;return receipt}},dir,host)
  await manager.task(input)
  const selected=await readPin(dir)
  const current={...run,items:[]}
  const data={...good,runs:[{...run,id:'0'.repeat(20)},current]}
  const get=()=>selectSnapshot(data,selected)
  for (const id of ['first','second']) {
    current.items.push({id,title:'progress',message:id,time:Date.now()})
    assert.equal(get().run.items.at(-1).message,id)
  }
  data.online=false
  assert.equal(get().state,'offline')
  data.online=true
  data.instance='0'.repeat(16)
  assert.deepEqual(get(),{state:'mismatch'})
  data.instance=selected.instance
  current.executing=false
  current.status='COMPLETED'
  current.items.push({id:'handoff',title:'提交交接',message:'done'})
  assert.equal(get().run.status,'COMPLETED')
  assert.deepEqual(get().run.items.map(x=>x.id),['first','second','handoff'])
  assert.equal(calls,1)
})

test('isolated MCP entry routes one receipt and refuses a foreign Host home',async t=>{
  const {cp,mkdir}=await import('node:fs/promises')
  const {execFile}=await import('node:child_process')
  const {promisify}=await import('node:util')
  const run=promisify(execFile)
  const repo=await tmp(t), state=join(repo,'.dsh-state')
  const pkg=join(repo,'packages/mcp-server')
  const sdk=join(pkg,'node_modules/@modelcontextprotocol/server')
  for (const path of ['host','work-home','other-home']) await mkdir(join(state,path),{recursive:true})
  await mkdir(join(pkg,'dist'),{recursive:true})
  await mkdir(sdk,{recursive:true})
  await writeFile(join(pkg,'package.json'),'{"type":"module"}')
  await writeFile(join(sdk,'package.json'),'{"type":"module","exports":{"./stdio":{"import":"./stdio.js"}}}')
  await writeFile(join(sdk,'stdio.js'),'export async function serveStdio(start){console.log(JSON.stringify(await start().task('+JSON.stringify(input)+')))}')
  await writeFile(join(pkg,'dist/server.js'),'export const createServer = manager => manager')
  await writeFile(join(pkg,'dist/gateway.js'),`
    const desc={hostInstanceId:'host-a',cwd:process.cwd()}
    export const GatewayManager={fromEnvironment(env){
      if (env.DSH_HOST_URL!=='http://127.0.0.1:18093' || env.DSH_HOST_LAUNCH) throw Error('wrong route')
      return {connection:()=>({ensureConnected:()=>desc,ensureGateReady:()=>{},currentDescription:()=>desc}),
        stopClients(){},task:async()=>(${JSON.stringify(receipt)})}
    }}`)
  await cp(new URL('../../packages/mcp-server/work-stdio.mjs',import.meta.url),join(pkg,'work-stdio.mjs'))
  await cp(new URL('./',import.meta.url),join(repo,'scripts/work-link'),{recursive:true})
  await writeFile(join(state,'work.json'),JSON.stringify(p))
  const record=join(state,'host/http-127.0.0.1-18093.pid')
  const home=name=>writeFile(record,JSON.stringify({url:'http://127.0.0.1:18093',dshHome:join(state,name)}))
  const launch=()=>run(process.execPath,['scripts/work-link/entry.mjs'],{cwd:repo,env:{DSH_HOST_LAUNCH:'stale'},timeout:4000})
  await home('other-home')
  await assert.rejects(launch(),/Unexpected Work Host home/)
  assert.equal(await readPin(state),null)
  await home('work-home')
  assert.deepEqual(JSON.parse((await launch()).stdout),receipt)
  assert.deepEqual(await readPin(state),pin)
})

test('bounded discovery frees a stalled read without closing the control connection',async ()=>{
  const {boundedDiscovery}=await import('./link.mjs')
  const late=Promise.withResolvers()
  let opened=0,closed=0
  const report={entries:[{hostInstanceId:host}]}
  const open=async ()=>{
    const i=++opened
    return {hostId:host,manager:{
      runs:launch=>{assert.equal(launch,false);return i===1?late.promise:report},
      connection:()=>({currentDescription:()=>({hostInstanceId:host})}),
      stopClients:()=>closed++,
    }}
  }
  const read=boundedDiscovery(open,host,30)
  const first=read()
  assert.equal(first,read())
  await assert.rejects(first,/timed out/)
  assert.equal(closed,1)
  assert.equal(await read(),report)
  late.resolve(report)
  assert.equal(opened,2)
  assert.equal(closed,2)
  await assert.rejects(boundedDiscovery(open,'other')(),/changed/)
  assert.equal(closed,3)
})
