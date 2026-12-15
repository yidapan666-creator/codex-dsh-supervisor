// Exercise the pinned SDK against an in-process model double. This is never a Gate transport.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {readdir,mkdtemp,readFile,realpath,rm} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {journalWindow} from './session-window.mjs'

const packages=resolve(process.argv[2] ?? '.dsh-state/lab03/runtime','node_modules/@deepseek-ai')
for (const name of ['dsh','dsh-sdk-client','dsh-api-session-controller']) {
  const info=JSON.parse(await readFile(join(packages,name,'package.json'),'utf8'))
  assert.equal(info.version,'0.3.0-rc.1')
}
const load=path=>import(pathToFileURL(join(packages,path)).href)
const {HarnessClient,validatedSessionEvent}=await load('dsh-sdk-client/lib/index.js')
const {assertSessionWireEvent}=await load('dsh-api-session-controller/lib/types/client/session-wire-event.js')
const home=await realpath(await mkdtemp(join(tmpdir(),'dsh-rc-stream-')))
const id=randomUUID()
const first='fixture-'+randomUUID()
const observations=[]
let requests=0, remembered=false
async function respond(req,res) {
  assert.equal(req.method,'POST')
  assert(req.url.includes('/messages'))
  let body=''
  for await(const part of req) body+=part
  const {model,messages}=JSON.parse(body)
  const index=++requests
  assert(index<=2)
  if (index===2) remembered=messages.some(m=>m.role==='assistant'&&JSON.stringify(m.content).includes(first))
  res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
  const send=(type,fields={})=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n')
  send('message_start',{message:{id:'msg_'+index,type:'message',role:'assistant',model,content:[],
    stop_reason:null,stop_sequence:null,usage:{input_tokens:16,output_tokens:0}}})
  send('content_block_start',{index:0,content_block:{type:'text',text:''}})
  send('content_block_delta',{index:0,delta:{type:'text_delta',text:index===1?first:'acknowledged'}})
  send('content_block_stop',{index:0})
  send('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}})
  send('message_stop')
  res.end()
}
let fault
const server=createServer((req,res)=>respond(req,res).catch(e=>{fault=e;res.writeHead(400).end()}))
server.listen(0,'127.0.0.1')
await once(server,'listening')
const origin='http://127.0.0.1:'+server.address().port
const env={HOME:home,PATH:process.env.PATH,CHOKIDAR_USEPOLLING:'1',DSH_TELEMETRY_DISABLED:'1',
  DEEPSEEK_BASE_URL:origin,DEEPSEEK_API_KEY:'invalid-local-fixture-key'}
try {
  for (const resume of [false,true]) {
    const client=new HarnessClient({processCwd:home,dshHome:join(home,'state'),initializeTimeoutMs:15000,env})
    let timer,subscription
    try {
      await client.initialize({cwd:home,provider:'deepseek-official',model:'deepseek-v4-flash',reasoningEffort:'high'})
      if (resume) await client.resumeSession(id)
      else await client.setWorkingDirectory(id,home)
      subscription=client.subscribeSessionTree(id)
      const events=[]
      const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(fault??Error('Fixture timeout at request '+requests)),18000)})
      await Promise.race([deadline,client.prompt(id,[{type:'text',text:resume?'Confirm receipt.':'Return a fixture value.'}])])
      for (;;) {
        const n=await Promise.race([deadline,subscription.next()])
        if (n.method!=='session.event'||n.params.sessionId!==id) continue
        const e=validatedSessionEvent(n.params.event)
        events.push(e)
        if (e.type==='turn/end') break
      }
      if (fault) throw fault
      console.log('SDK',resume?'resumed':'fresh',events.length,'events',events[0].seq,events.at(-1).seq,events.at(-1).data.reason.kind)
      assert(events.some(e=>e.type==='assistant/message'))
      const view=journalWindow(id,assertSessionWireEvent)
      const entries=events.map(event=>({type:'event',event}))
      view.apply(id,{type:'replace',page:{records:entries.slice(0,1),hasMore:false}})
      for (const entry of entries.slice(1)) view.apply(id,{type:'append',entry})
      assert.equal(events.at(-1).data.reason.kind,'completed')
      assert.throws(()=>view.history(),/Incomplete/)
      observations.push(events)
    } finally {clearTimeout(timer);subscription?.close();await client.close()}
  }
  const log=(await readdir(join(home,'state'),{recursive:true})).find(s=>s.endsWith('/'+id+'/session.v4.jsonl.zstd'))
  const {zstdDecompressSync}=await import('node:zlib')
  const raw=await readFile(join(home,'state',log))
  // Only decode the temporary fixture's concatenated Zstd frames after both clients stop.
  let offset=0, blocks=[]
  while(offset<raw.length){
    const {buffer,engine}=zstdDecompressSync(raw.subarray(offset),{info:true})
    assert(engine.bytesWritten>0)
    offset+=engine.bytesWritten
    blocks.push(buffer)
  }
  const rows=Buffer.concat(blocks).toString('utf8').trim().split('\n').map(JSON.parse)
  const header=rows.shift()
  assert.equal(header.id,id)
  const view=journalWindow(id,assertSessionWireEvent)
  const entries=rows.map(event=>({type:'event',event}))
  const [initial,resumed]=observations
  const cut=initial.at(-1).seq+1
  const start=resumed[0].seq
  assert(start>cut && rows.slice(cut,start).some(e=>e.type==='session/end-seed'))
  view.apply(id,{type:'replace',page:{records:entries.slice(0,cut),hasMore:false}})
  assert.throws(()=>view.apply(id,{type:'append',entry:entries[start]}),/gap/)
  assert.throws(()=>view.history(),/Incomplete/)
  view.apply(id,{type:'replace',page:{records:entries.slice(start),hasMore:true}})
  view.apply(id,{type:'prepend',page:{records:entries.slice(0,start+1),hasMore:false}})
  const complete=view.history()
  assert.deepEqual(complete,rows)
  for (const e of observations.flat()) assert.equal(complete[e.seq].type,e.type)
  assert.equal(complete.filter(e=>e.type==='turn/end').length,2)
  console.log('Verified durable journal:',complete.length,'events. Missing live sequence:',cut)
  assert.equal(requests,2)
  assert(remembered,'Resumed request omitted prior assistant reply')
  console.log('Prior response verified across SDK processes. External calls: 0.')
} finally {
  server.closeAllConnections()
  server.close()
  await rm(home,{recursive:true,force:true})
}
