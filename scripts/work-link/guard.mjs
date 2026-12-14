import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { taskPacketEntries } from '../../packages/mcp-server/dist/fold.js'
import { readPreferences } from '../../packages/mcp-server/dist/chat-preferences.js'
import { join } from 'node:path'
import { digest } from './link.mjs'
import { keyOf, selectTier, today, totals, reserve, reconcile, transact } from './budget.mjs'
import { publish } from './budget-report.mjs'

const prefs=dir=>readPreferences(join(dir,'chat-preferences.json')).saved
function identified(manager,hostId) {
  if(manager.connection().currentDescription()?.hostInstanceId!==hostId)throw Error('Host identity changed during budget observation')
}
export async function syncLedger(manager,dir,hostId) {
  const report=await manager.runs(false)
  if(report.authoritativeSource!=='DSH_HOST_SESSIONS'||report.unavailableHosts!==0||report.sessionErrors?.length!==0||
    report.entries.some(e=>e.hostInstanceId!==hostId))throw Error('Incomplete Host discovery. Do not dispatch.')
  const known=transact(dir,rows=>new Set(rows.map(r=>r.id)))
  const observations=[]
  for(const e of report.entries){
    const id=keyOf(e.sessionId,e.requestId)
    let meta={}
    if(!known.has(id)){
      const s=await manager.connection().refreshSession(e.sessionId)
      const p=taskPacketEntries(s.events).find(({packet})=>packet.runId===e.runId&&packet.sessionId===e.sessionId&&packet.requestId===e.requestId)
      if(!p)throw Error('Unconfirmed historical budget identity')
      meta={cwd:s.cwd,started:s.events.find(x=>x.seq===p.seq)?.time}
    }
    if(e.status!=='COMPLETED'&&e.workerState==='IDLE'&&e.budget?.sessions>1){
      const c=manager.connection()
      const snap=await c.refreshSession(e.sessionId)
      const last=taskPacketEntries(snap.events).at(-1)
      if(last?.packet.runId!==e.runId)throw Error('Changed task during budget settlement')
      const tree=await manager.inspectRunTree(c,snap,e.sessionId,e.runId)
      meta.settled=!tree.activeSessionIds.length&&!tree.unsettledSessionIds.length
    }
    observations.push([e,meta])
  }
  identified(manager,hostId)
  transact(dir,rows=>{
    for(const [e,meta] of observations) {
      const row=reconcile(rows,e,meta)
      if(!row.closed||!row.checked||row.checked<row.closed)row.checked=Date.now()
    }
  })
  return report
}
export function watch(dir,id) {
  const ticket=randomUUID()
  const needed=transact(dir,rows=>{
    const r=rows.find(x=>x.id===id)
    if(!r?.managed||r.closed||!r.run||r.lease>Date.now())return false
    r.lease=Date.now()+45000
    r.ticket=ticket
    return true
  })
  if(!needed)return
  const proc=spawn(process.execPath,[fileURLToPath(new URL('./budget-watch.mjs',import.meta.url)),id,ticket],
    {stdio:'ignore',detached:true,env:{HOME:process.env.HOME,PATH:process.env.PATH,DSH_RUN_JOURNAL_ENABLED:'false'}})
  proc.on('error',()=>console.error('Work monitoring unavailable. Reconcile before dispatch.'))
  proc.unref()
}

export function wireBudget(manager,dir,hostId,launch=watch) {
  const task=manager.task.bind(manager),prepare=manager.prepare.bind(manager)
  manager.prepare=async input=>{
    const saved=prefs(dir)
    const tier=selectTier(input,saved)
    const maxDirectChildren=Math.min(input.maxDirectChildren??saved?.maxDirectChildren??tier.children,tier.children)
    const result=await prepare({...input,maxDirectChildren})
    await syncLedger(manager,dir,hostId)
    const limits=transact(dir,rows=>{
      const first=rows.find(r=>r.sid===input.sessionId)
      const group=first&&totals(rows.filter(r=>r.group===first.group))
      return {tier:tier.name,runCeiling:tier.tokens,maxDirectChildren,minutes:tier.minutes,
        defaultTokens:Math.min(saved?.maxTokens??tier.tokens,tier.tokens),
        daily:today(rows),original:first&&{id:first.group,limit:first.cap,...group},
        report:join(dir,'work-tokens.html'),
        instructions:'Keep the same session for rework. Across sessions with changed objectives include [work-task:originalId] in context. Never increase budget on retry. At 50% check progress, 70% stop optional work, 90% finish handoff.'}
    })
    return {...result,workBudget:limits}
  }
  manager.task=async input=>{
    const sessionId=input.sessionId??input.taskId
    const requestId=input.requestId??randomUUID()
    const id=keyOf(sessionId,requestId)
    const snapshot=await manager.connection().refreshSession(sessionId)
    identified(manager,hostId)
    const prior=taskPacketEntries(snapshot.events).find(({packet:p})=>p.sessionId===sessionId&&p.requestId===requestId)
    if(prior&&!transact(dir,rows=>rows.find(r=>r.id===id)?.managed))return task(input)
    if(!prior)await syncLedger(manager,dir,hostId)
    const r=transact(dir,rows=>reserve(rows,{input:{...input,sessionId,requestId},cwd:snapshot.cwd,prefs:prefs(dir)}))
    const receipt=await task({...input,requestId,tokenBudget:{maxTokens:r.limit},
      authority:{...input.authority,maxDirectChildren:r.children}})
    // An exception after admission must never turn into an automatic second task.
    try {
      if(!receipt.accepted||receipt.sessionId!==sessionId||receipt.requestId!==requestId||
        receipt.hostInstanceId!==hostId||!receipt.runId||receipt.tokenBudget?.maxTokens!==r.limit)
        throw Error('Unexpected admission')
      transact(dir,rows=>{
        const row=rows.find(x=>x.id===id)
        if(row.run&&row.run!==receipt.runId)throw Error('Identity conflict')
        row.run=receipt.runId
        if(!row.closed)row.status='RUNNING'
      })
      launch(dir,id)
      await publish(dir)
    }catch{console.error('Work budget reservation retained. Reconcile the original receipt.')}
    return receipt
  }
  const wait=manager.wait.bind(manager)
  manager.wait=async input=>{
    const o=await wait(input)
    try{
      if(o.hostInstanceId===hostId&&o.sessionId===(input.sessionId??input.taskId)&&o.runId===input.runId&&!o.failure?.stale){
        const id=transact(dir,rows=>{
          const r=rows.find(x=>x.run===o.runId&&x.sid===o.sessionId)
          if(!r)return
          if(o.budget?.coverage==='run_tree'){
            const e={...o,requestId:r.request}
            if(r.request)reconcile(rows,e).checked=Date.now()
          }
          return r.id
        })
        if(id)launch(dir,id)
        await publish(dir)
      }
    }catch{console.error('Budget status uncertain. Retain reservation until Host reconciliation.')}
    return o
  }
  return manager
}

// Hash tool outputs only in memory. Changing successful results are positive progress.
// Ignore timestamps and call IDs. Never count repeated polling as completed steps.
export function anomaly(events,boundary) {
  const steps=new Map()
  let same=0,failed=0,previous,error
  for(const e of events){
    if(e.seq<=boundary)continue
    const d=e.data??{}, key=d.turn+':'+d.step
    if(!Number.isInteger(d.step)||!Number.isInteger(d.turn))continue
    const s=steps.get(key)??{tools:[],results:[],errors:[]}
    steps.set(key,s)
    if(e.type==='tool/call')s.tools.push(d.name)
    if(e.type==='tool/result'){
      const value=d.message?.content??d.error??null
      s.results.push(digest(JSON.stringify(value)))
      if(d.error)s.errors.push(digest(JSON.stringify(value)))
    }
    if(e.type!=='step/end')continue
    const fingerprint=digest(JSON.stringify([s.tools,s.results]))
    same=previous===fingerprint?same+1:1
    previous=fingerprint
    const signature=s.errors.length&&s.errors.length===s.results.length?JSON.stringify([s.tools,s.errors]):null
    failed=signature?(signature===error?failed+1:1):0
    error=signature
  }
  return failed>=3?'REPEATED_ERROR':same>=5?'NO_PROGRESS':undefined
}
export async function protect(manager,hostId,r,entry,now=Date.now()){
  if(!r.managed||r.closed||entry.runId!==r.run||entry.sessionId!==r.sid||entry.hostInstanceId!==hostId||
    entry.status!=='WAITING'||entry.workerState!=='RUNNING')return
  const address={sessionId:r.sid,runId:r.run}
  const s=await manager.connection().refreshSession(r.sid)
  const last=taskPacketEntries(s.events).at(-1)
  if(!last||last.packet.runId!==r.run||last.packet.sessionId!==r.sid||s.workerState!=='RUNNING')return
  identified(manager,hostId)
  const cause=now-r.started>=r.minutes*60000?'TIME':anomaly(s.events,Math.max(last.seq,r.guardedThrough??0))
  if(!cause)return
  if(r.control==='CANCELLED')return
  return applyGuard(manager,address,entry,last.packet.executionReviewContract,cause,s.events.at(-1).seq)
}
export async function applyGuard(manager,address,entry,contract,cause,guardedThrough){
  const action={cause,guardedThrough}
  if(cause!=='TIME'&&contract==='execution-lease-v1'){
    if(!entry.executionAuthority)throw Error('Cannot verify execution authority')
    if(entry.executionAuthority.status==='PAUSED')return
    const result=await manager.executionControl({...address,action:'pause',expectedGeneration:entry.executionAuthority.generation})
    if(result.status!=='PAUSED')throw Error('Execution pause unconfirmed')
    return {...action,control:'PAUSED'}
  }
  const reply=await manager.cancel(address)
  if(reply.accepted!==true)throw Error('Stop unconfirmed')
  return {...action,control:'CANCELLED'}
}

export function registerBudget(server,manager,dir,hostId){
  server.registerTool('dsh_budget',{
    description:'Read Work token accounting without running a model. Shanghai daily committed and available tokens, original task limits, tree usage including cache, level and guard actions. Recovery and completion still require dsh_wait.',
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true},
  },async()=>{
    try{
      await syncLedger(manager,dir,hostId)
      const report=await publish(dir)
      const compact={daily:report.daily,asOf:report.asOf,tasks:report.tasks.slice(0,10)}
      return {content:[{type:'text',text:JSON.stringify(compact)}],structuredContent:compact}
    }catch{
      return {isError:true,content:[{type:'text',text:'Work accounting unavailable. Keep existing reservations and reconcile before dispatch.'}]}
    }
  })
}

export function resumeWatchers(dir){
  for(const id of transact(dir,rows=>rows.filter(r=>r.managed&&r.run&&!r.closed).map(r=>r.id)))watch(dir,id)
}
