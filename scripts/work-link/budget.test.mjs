import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,rm,stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readLedger, transact, reserve, today, reconcile, dailyLimit, tiers, verified } from './budget.mjs'
import { summary, level, page } from './budget-report.mjs'
import { anomaly, wireBudget, applyGuard } from './guard.mjs'

const input={sessionId:'sid',requestId:'req',objective:'private report'}
const order=(overrides={},now=Date.now())=>({input:{...input,...overrides},cwd:'/project',now})
const entry=(used=42000,changes={})=>({status:'COMPLETED',workerState:'IDLE',asOfSeq:21,sessionId:'sid',requestId:'req',runId:'run',budget:{
  observedTokens:used,limitTokens:500000,enforcement:'DSH_HOST_RUNTIME',coverage:'run_tree',
  uncachedInputTokens:used-1400,outputTokens:400,cacheReadTokens:900,cacheWriteTokens:100,sessions:2},...changes})
async function temp(t){
  const dir=await mkdtemp(join(tmpdir(),'gate-ledger-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}
test('four bounded profiles, smaller explicit budget preserved and no escalation',()=>{
  for(const [profile,t] of Object.entries(tiers)){
    const r=reserve([],order({reasoning:{profile}}))
    assert.equal(r.limit,t.tokens)
    assert.equal(r.children,t.children)
    assert.equal(r.minutes,t.minutes)
  }
  assert.equal(reserve([],order({tokenBudget:{maxTokens:40000}})).cap,40000)
  assert.throws(()=>reserve([],order({tokenBudget:{maxTokens:50000000}})),/ceiling/)
  assert.throws(()=>reserve([],order({authority:{maxDirectChildren:8}})),/child/)
})
test('reconnect, continuation, changed session and explicit original ref cannot renew allowance',()=>{
  const rows=[]
  const first=reserve(rows,order())
  assert.equal(reserve(rows,order()),first)
  assert.throws(()=>reserve(rows,order({objective:'changed'})),/Request changed/)
  assert.throws(()=>reserve(rows,order({requestId:'concurrent'})),/reserved/)
  reconcile(rows,entry())
  reconcile(rows,entry())
  assert.equal(today(rows).used,42000)
  assert.equal(today(rows).held,0)
  for(const attempt of [{parentRunId:'run',objective:'continue'},{sessionId:'other'},
     {sessionId:'new',objective:'different',context:'[work-task:'+first.group+']'}]){
    const copy=structuredClone(rows)
    const r=reserve(copy,order({...attempt,requestId:'retry',reasoning:{profile:'critical'}}))
    assert.equal(r.limit,458000)
    assert.equal(r.children,1)
    assert.equal(today(copy).committed,500000)
  }
  assert.throws(()=>reserve(rows,order({requestId:'x',parentRunId:'other'})),/Unknown parent/)
  assert.throws(()=>reserve(rows,order({requestId:'x',context:'[work-task:00000000000000000000]'})),/Unknown original/)
})
test('counter verification rejects incomplete, regressing and root-only totals',()=>{
  const b=entry().budget
  for(const patch of [{cacheReadTokens:undefined},{observedTokens:3},{coverage:'root'}, {enforcement:'unknown'}])
    assert.throws(()=>verified({...b,...patch}))
  const rows=[]
  reserve(rows,order())
  reconcile(rows,entry())
  assert.throws(()=>reconcile(rows,entry(40000)),/regressed/)
  assert.throws(()=>reconcile(rows,entry(42000,{budgetWarning:'incomplete'})))
  assert.throws(()=>reconcile(rows,entry(42000,{runId:'wrong'})))
})
test('Shanghai day change retains live reservations, releases only confirmed unused amounts and counts overshoot',()=>{
  const before=Date.parse('2026-12-14T15:59:59Z'),after=before+2000
  const rows=[]
  reserve(rows,order({},before))
  reconcile(rows,entry(65000,{status:'WAITING',workerState:'RUNNING'}),{now:before})
  assert.equal(today(rows,after).held,435000)
  assert.equal(today(rows,after).date,'2026-12-15')
  reconcile(rows,entry(507000),{now:after})
  assert.equal(today(rows,after).used,507000)
  assert.equal(today(rows,after).held,0)
  assert.equal(today(rows,after+86400000).available,dailyLimit)
  assert.throws(()=>reserve(rows,order({requestId:'retry'},after+86400000)),/exhausted/)
})
test('SQLite transactions across independent clients reserve no more than one daily allowance',async t=>{
  const dir=await temp(t)
  const code="import {reserve,transact} from '"+new URL('./budget.mjs',import.meta.url).href+"';const id=process.argv[2];try{console.log(transact(process.argv[1],rows=>reserve(rows,{cwd:'/project',input:{requestId:id,sessionId:id,objective:id,reasoning:{profile:'engineering'}}})).limit)}catch(e){if(!/daily budget/.test(e.message))throw e;console.log(0)}"
  const results=await Promise.all([1,2,3,4].map(n=>promisify(execFile)(process.execPath,['--input-type=module','-e',code,dir,String(n)])))
  assert.deepEqual(results.map(r=>Number(r.stdout)).sort((a,b)=>a-b),[0,1000000,2000000,2000000])
  assert.equal(transact(dir,rows=>today(rows).available),0)
  assert.equal((await stat(join(dir,'work-budget.sqlite'))).mode&0o777,0o600)
})
test('three failures and five stale steps detect loops without counting polls or changing successful results',()=>{
  function steps(n,error,change=false){
    const events=[]
    for(let step=1;step<=n;step++){
      const data={turn:1,step}
      events.push({type:'tool/call',seq:step*3,data:{...data,name:'read'}},
        {type:'tool/result',seq:step*3+1,data:{...data,error,message:{content:change?step:'same'}}},
        {type:'step/end',seq:step*3+2,data})
    }
    return events
  }
  assert.equal(anomaly(steps(3,true),0),'REPEATED_ERROR')
  assert.equal(anomaly(steps(3,true),5),undefined)
  assert.equal(anomaly(steps(5,false),0),'NO_PROGRESS')
  assert.equal(anomaly(steps(8,false,true),0),undefined)
})
test('usage page omits prompts and identifiers and warns at three watermarks',()=>{
  const rows=[]
  reserve(rows,order())
  reconcile(rows,entry())
  const text=page(summary(rows))
  assert(!text.includes(input.objective))
  assert(!text.includes('sid'))
  assert(text.includes('40,600 / 400 / 900 / 100'))
  assert.deepEqual([50,70,90,100].map(used=>level({used,limit:100})),['复核进度','暂停扩展','立即收尾','已耗尽'])
})
test('uncertain disconnect holds reservation and permits identical request replay only once',async t=>{
  const dir=await temp(t)
  let n=0
  const m=wireBudget({
    connection:()=>({currentDescription:()=>({hostInstanceId:'host'}),refreshSession:async()=>({events:[],cwd:'/project'})}),
    runs:async()=>({authoritativeSource:'DSH_HOST_SESSIONS',unavailableHosts:0,entries:[],sessionErrors:[]}),
    task:async i=>{if(++n===1)throw Error('timeout')
      return {...i,hostInstanceId:'host',runId:'run',accepted:true}},
    prepare:async()=>({}),wait:async()=>({...entry(),hostInstanceId:'host'})
  },dir,'host',()=>{})
  await assert.rejects(m.task(input),/timeout/)
  await assert.rejects(m.task({...input,requestId:'other'}),/reserved/)
  assert.equal((await m.task(input)).tokenBudget.maxTokens,500000)
  assert.equal(transact(dir,rows=>rows.length),1)
  await m.wait({sessionId:'sid',runId:'run'})
  assert.equal(transact(dir,rows=>today(rows).committed),42000)
})
test('a failed Root retains unused allowance until all children have settled',()=>{
  const rows=[]
  reserve(rows,order())
  reconcile(rows,entry(20000,{status:'FAILED'}))
  assert.equal(today(rows).held,480000)
  reconcile(rows,entry(30000,{status:'FAILED'}),{settled:true})
  assert.equal(today(rows).held,0)
  assert.equal(today(rows).used,30000)
})
test('reviewed work pauses by generation, timeout targets only the exact Root and never grants authority',async()=>{
  const calls=[]
  const m={executionControl:async i=>{calls.push(i);return {status:'PAUSED'}},
    cancel:async i=>{calls.push(i);return {accepted:true}}}
  const a={sessionId:'s',runId:'r'}
  const e={executionAuthority:{generation:7,status:'GRANTED'}}
  assert.equal((await applyGuard(m,a,e,'execution-lease-v1','NO_PROGRESS',14)).control,'PAUSED')
  assert.deepEqual(calls[0],{...a,action:'pause',expectedGeneration:7})
  await assert.rejects(applyGuard(m,a,{},'execution-lease-v1','REPEATED_ERROR',15))
  assert.equal((await applyGuard(m,a,e,'execution-lease-v1','TIME',16)).control,'CANCELLED')
  assert.deepEqual(calls[1],a)
  assert.equal(calls.length,2)
})

test('local failure and a definitive Host refusal release all allowance, uncertain transport stays held',async t=>{
  const dir=await temp(t)
  const c={currentDescription:()=>({hostInstanceId:'h'}),refreshSession:async()=>({events:[],cwd:dir}),
    admitTask:async i=>{throw Error(i.requestId==='busy'?'SESSION_BUSY: occupied':'timeout')}}
  const m=wireBudget({connection:()=>c,runs:async()=>({authoritativeSource:'DSH_HOST_SESSIONS',unavailableHosts:0,entries:[],sessionErrors:[]}),
    prepare:async()=>({}),wait:async()=>{},task:async i=>{if(i.requestId==='a')throw Error('local validation rejected before dispatch');return c.admitTask(i)}},dir,'h',()=>{})
  for(const requestId of ['a','busy','timeout']){
    await assert.rejects(m.task({...input,requestId}),requestId==='a'?/validation/:requestId==='busy'?/SESSION_BUSY/:/timeout/)
    const held=transact(dir,r=>today(r,Date.now()+86400000).held)
    assert.equal(held,requestId==='timeout'?500000:0)
  }
})
test('explicit lineage separates new assignments, links changed goals and prevents conflicting declarations',()=>{
  const rows=[]
  const a=reserve(rows,order())
  reconcile(rows,entry(490000))
  const fresh=order({requestId:'new',objective:'new document',context:'[work-task:new]'})
  const n=reserve(rows,{...fresh,requireChoice:true})
  assert.notEqual(n.group,a.group)
  assert.equal(n.limit,500000)
  const retry=order({requestId:'redo',sessionId:'other',objective:'rewrite'})
  assert.throws(()=>reserve(rows,{...retry,requireChoice:true}),/Choose task identity/)
  retry.input.context='[work-task:'+a.group+']'
  assert.equal(reserve(rows,retry).limit,10000)
  assert.throws(()=>reserve(rows,order({requestId:'another',parentRunId:'run',context:'[work-task:new]'})),/Conflicting/)
  assert.throws(()=>reserve(rows,order({requestId:'x',context:'[work-task:new]\n[work-task:new]'})),/duplicate/)
})
test('changing text, empty steps, and different tool arguments never count as a stuck loop',()=>{
  const events=kind=>Array.from({length:5},(_,step)=>{
    const data={turn:1,step}
    return [...(kind==='text'?[{type:'assistant/message',seq:3*step+1,data:{...data,message:{content:'progress '+step}}}]:
      kind==='tool'?[{type:'tool/call',seq:3*step+1,data:{...data,name:'check',arguments:{file:step}}},
      {type:'tool/result',seq:3*step+2,data:{...data,message:{content:'passed'}}}]:[]),
    {type:'step/end',seq:3*step+3,data}]
  }).flat()
  for(const k of ['text','empty','tool'])assert.equal(anomaly(events(k),0),undefined)
})

test('readers see committed balances during a reservation without taking a writer lock',async t=>{
  const dir=await temp(t)
  assert.deepEqual(readLedger(dir),[])
  await assert.rejects(stat(join(dir,'work-budget.sqlite')),{code:'ENOENT'})
  transact(dir,rows=>reserve(rows,order()))
  transact(dir,rows=>{
    rows[0].used=42
    assert.equal(readLedger(dir)[0].used,0)
  })
  assert.equal(readLedger(dir)[0].used,42)
})
test('reports include off-screen retries in original totals and isolate unrelated groups',()=>{
  const rows=[]
  reserve(rows,order())
  const first={...rows[0],started:1,closed:2,used:950}
  const other=Array.from({length:100},(_,i)=>({...first,started:3+i,group:'other',used:12}))
  const last={...rows[0],started:105,used:50,limit:100}
  const {tasks}=summary([first,...other,last])
  assert.equal(tasks.length,100)
  assert.equal(tasks[0].originalUsed,1000)
  assert.equal(tasks[0].originalAvailable,last.cap-1050)
  assert.equal(tasks[1].originalUsed,1200)
})
