import { runFacts, route, recommend, checkDelivery } from './insights.mjs'
import { gateAdmissions } from './admit.mjs'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { taskPacketEntries } from '../../packages/mcp-server/dist/fold.js'
import { readPreferences } from '../../packages/mcp-server/dist/chat-preferences.js'
import { join } from 'node:path'
import { digest } from './link.mjs'
import { keyOf, selectTier, today, totals, identify, reconcile, readLedger, transact } from './budget.mjs'
import { publish } from './budget-report.mjs'
import { recordCloseoutStage } from './closure.mjs'

const prefs=dir=>readPreferences(join(dir,'chat-preferences.json')).saved
function identified(manager,hostId) {
  if(manager.connection().currentDescription()?.hostInstanceId!==hostId)throw Error('Host identity changed during budget observation')
}
export async function syncLedger(manager,dir,hostId) {
  const report=await manager.runs(false)
  if(report.authoritativeSource!=='DSH_HOST_SESSIONS'||report.unavailableHosts!==0||report.sessionErrors?.length!==0||
    report.entries.some(e=>e.hostInstanceId!==hostId))throw Error('Incomplete Host discovery. Do not dispatch.')
  const known=new Map(readLedger(dir).map(r=>[r.id,r]))
  const observations=[]
  for(const e of report.entries){
    const id=keyOf(e.sessionId,e.requestId)
    let meta={}
    const old=known.get(id)
    if(!old?.project||old.seq!==e.asOfSeq||!old.closed||old.review!==e.executionAuthority?.independentReview?.verdict){
      const s=await manager.connection().refreshSession(e.sessionId)
      const p=taskPacketEntries(s.events).find(({packet})=>packet.runId===e.runId&&packet.sessionId===e.sessionId&&packet.requestId===e.requestId)
      if(!p)throw Error('Unconfirmed historical budget identity')
      meta={cwd:s.cwd,started:s.events.find(x=>x.seq===p.seq)?.time,facts:runFacts(s,e)}
      if(!old?.closed&&e.budget?.sessions>1){
        try{
          const children=await manager.agents({sessionId:e.sessionId,runId:e.runId})
          meta.facts.childrenState=children.entries.slice(0,12).map(c=>c.observation?.workerState??'UNKNOWN')
        }catch{meta.facts.childrenState=null}
      }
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
      if(meta.facts&&e.asOfSeq===row.seq){
        row.project??=digest(meta.cwd)
        Object.assign(row,meta.facts,{worker:e.workerState})
      }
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
    r.monitorFailures=0
    return true
  })
  if(!needed)return
  const proc=spawn(process.execPath,[fileURLToPath(new URL('./budget-watch.mjs',import.meta.url)),id,ticket],
    {stdio:'ignore',detached:true,env:{HOME:process.env.HOME,PATH:process.env.PATH,DSH_RUN_JOURNAL_ENABLED:'false'}})
  proc.on('error',()=>{
    try{transact(dir,rows=>{
      const r=rows.find(x=>x.ticket===ticket)
      if(r){r.lease=0;r.monitorFailures=1}
    })}catch{}
    console.error('Work monitoring unavailable. Reconcile before dispatch.')
  })
  proc.unref()
}

export function wireBudget(manager,dir,hostId,launch=watch,{requireCallerRequestId=false}={}) {
  const admit=gateAdmissions(manager.connection(),dir)
  const stage=async fields=>{
    try{await recordCloseoutStage(dir,{hostId,...fields})}
    catch{console.error('Closeout stage unavailable; keep all original files.')}
  }
  const task=manager.task.bind(manager),prepare=manager.prepare.bind(manager)
  manager.prepare=async input=>{
    const saved=prefs(dir)
    input=route(input,saved)
    const tier=selectTier(input,saved)
    const maxDirectChildren=Math.min(input.maxDirectChildren??saved?.maxDirectChildren??tier.children,tier.children)
    const result=await prepare({...input,maxDirectChildren})
    await syncLedger(manager,dir,hostId)
    const {cwd}=await manager.connection().refreshSession(input.sessionId)
    const rows=readLedger(dir)
    const groups=Map.groupBy(rows,r=>r.group)
    const {exact,candidates}=identify(rows,cwd,input.objective,input.sessionId)
    const first=exact[0]
    const group=first&&totals(groups.get(first.group))
    const workBudget={recommendation:recommend(input.objective),tier:tier.name,runCeiling:tier.tokens,maxDirectChildren,minutes:tier.minutes,
      defaultTokens:Math.min(saved?.maxTokens??tier.tokens,tier.tokens),
      daily:today(rows),recentTasks:candidates.map(id=>{
        const list=groups.get(id)
        const last=list.at(-1)
        return {id,run:last.run?.slice(0,8),sameSession:last.sid===input.sessionId,status:last.status,
          remaining:Math.max(0,last.cap-totals(list).committed)}
      }),original:first&&{id:first.group,limit:first.cap,...group},
      report:join(dir,'work-tokens.html'),
      instructions:'Use a separate context line [work-task:new] for independent work or [work-task:originalId] for rework even across sessions. Choose from recentTasks using the original receipt. Never ask the user for JSON. Never increase budget on retry. At 50% check progress, 70% stop optional work, 90% finish handoff.'}
    return {...result,workBudget}
  }
  manager.task=async input=>{
    const {workPlanBudgetReviewed,workPlanReviewDigest,...workerInput}=input
    if((requireCallerRequestId||workPlanBudgetReviewed===true)&&
       (typeof input.requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId)))
      throw Error('WORK_REQUEST_ID_REQUIRED: provide the original caller requestId (UUID) before preparing or dispatching Work')
    const sessionId=input.sessionId??input.taskId
    const requestId=input.requestId??randomUUID()
    const id=keyOf(sessionId,requestId)
    const snapshot=await manager.connection().refreshSession(sessionId)
    identified(manager,hostId)
    const prior=taskPacketEntries(snapshot.events).find(({packet:p})=>p.sessionId===sessionId&&p.requestId===requestId)
    const previous=readLedger(dir).find(r=>r.id===id)
    if(prior&&!previous?.managed){
      const tokenBudget=workerInput.tokenBudget
      return task(tokenBudget?.minimumStartTokens===undefined?workerInput:
        {...workerInput,tokenBudget:{maxTokens:tokenBudget.maxTokens}})
    }
    if(!prior)await syncLedger(manager,dir,hostId)
    const saved=prefs(dir)
    const routed=route(input,saved,previous)
    const order={input:{...routed,sessionId,requestId},cwd:snapshot.cwd,prefs:saved,requireChoice:true,autoEconomy:routed!==input}
    let r,receipt
    try{
      receipt=await admit(order,quote=>{
        r=quote
        // The gateway reserves named model plans for reviewed work. A short
        // delegated read keeps its explicit supervision and uses the low-effort flag.
        const dispatch=r.autoEconomy&&(input.supervisionMode==='delegated'||
          (!input.supervisionMode&&input.writerMode==='read_only'&&!input.executionBrief))
          ? {...input,reasoning:undefined,reasoningEffort:'low'}:routed
        const {workPlanBudgetReviewed:_,workPlanReviewDigest:__,...dispatchInput}=dispatch
        return task({...dispatchInput,requestId,tokenBudget:{maxTokens:r.limit},
          authority:{...input.authority,maxDirectChildren:r.children}})
      })
    }catch(e){
      await publish(dir).catch(()=>{})
      throw e
    }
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
      await stage({sessionId,runId:receipt.runId,phase:'admission',decision:'ADMITTED',
        asOfSeq:receipt.admissionBoundarySeq,planDigest:workPlanReviewDigest})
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
        const quality=o.status==='COMPLETED'?await checkDelivery(o,(await manager.connection().refreshSession(o.sessionId)).cwd):undefined
        if(o.status==='COMPLETED'||o.status==='FAILED'||o.status==='BLOCKED'||o.status==='ESCALATION_REQUIRED'||o.status==='WAITING'){
          await stage({sessionId:o.sessionId,runId:o.runId,phase:o.status==='COMPLETED'?'verification':'execution',
            decision:o.status,asOfSeq:o.asOfSeq})
        }
        const id=transact(dir,rows=>{
          const r=rows.find(x=>x.run===o.runId&&x.sid===o.sessionId)
          if(!r)return
          if(quality)r.quality=quality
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
  if(manager.executionControl){
    const control=manager.executionControl.bind(manager)
    manager.executionControl=async command=>{
      if(command.action!=='record_review'){
        const outcome=await control(command)
        const decision=command.action==='grant'
          ? (outcome.status==='AWAITING_REVIEW'?'AWAITING_REVIEW':outcome.status==='GRANTED'?'GRANTED':undefined)
          : command.action==='renew'&&outcome.status==='GRANTED'?'RENEWED'
          : (command.action==='pause'||command.action==='revise')&&outcome.status==='PAUSED'
            ? (command.action==='pause'?'PAUSED':'REVISED'):undefined
        if(decision && outcome.sessionId===command.sessionId && outcome.runId===command.runId &&
           manager.connection().currentDescription()?.hostInstanceId===hostId){
          await stage({sessionId:command.sessionId,runId:command.runId,phase:'execution',
            decision,generation:outcome.generation,asOfSeq:outcome.lastRenewal?.asOfSeq})
        }
        return outcome
      }
      const {sessionId,runId}=command
      const o=await manager.recover({sessionId,runId})
      const snap=await manager.connection().refreshSession(sessionId)
      identified(manager,hostId)
      if(o.status!=='COMPLETED'||o.runId!==runId||o.sessionId!==sessionId||o.asOfSeq!==command.asOfSeq)
        throw Error('Review requires the current completed observation')
      const quality=await checkDelivery(o,snap.cwd)
      if(command.verdict==='ACCEPTED'&&quality.blocked)throw Error('Review blocked by stale artifacts, incomplete evidence or failed checks')
      const outcome=await control(command)
      const review=outcome.independentReview
      if(outcome.sessionId===sessionId && outcome.runId===runId &&
         manager.connection().currentDescription()?.hostInstanceId===hostId &&
         review?.asOfSeq===command.asOfSeq && review.verdict===command.verdict &&
         (review.verdict==='REJECTED'||!quality.blocked)){
        await stage({sessionId,runId,phase:'acceptance',decision:review.verdict,
          asOfSeq:review.asOfSeq,generation:outcome.generation,deliveryKey:digest(hostId+':'+runId).slice(0,20)})
      }
      try{
        transact(dir,rows=>{
          const row=rows.find(r=>r.sid===sessionId&&r.run===runId)
          if(row)Object.assign(row,{quality,review:outcome.independentReview?.verdict})
        })
        await publish(dir)
      }catch{console.error('Reconcile review receipt before any further action')}
      return outcome
    }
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
    const s=steps.get(key)??{tools:[],results:[],errors:[],text:[]}
    steps.set(key,s)
    if(e.type==='tool/call')s.tools.push([d.name,digest(JSON.stringify(d.arguments??null))])
    if(e.type==='assistant/message'&&d.message?.content)s.text.push(digest(JSON.stringify(d.message.content)))
    if(e.type==='assistant/chunk'&&d.chunk?.type==='text')s.text.push(digest(JSON.stringify(d.chunk)))
    if(e.type==='tool/result'){
      const value=d.message?.content??d.error??null
      s.results.push(digest(JSON.stringify(value)))
      if(d.error)s.errors.push(digest(JSON.stringify(value)))
    }
    if(e.type!=='step/end')continue
    if(!s.results.length&&!s.text.length){same=failed=0;previous=error=undefined;continue}
    const fingerprint=digest(JSON.stringify([s.tools,s.results,s.text]))
    same=previous===fingerprint?same+1:1
    previous=fingerprint
    const signature=s.errors.length&&s.errors.length===s.results.length?JSON.stringify([s.tools,s.errors]):null
    failed=signature?(signature===error?failed+1:1):0
    error=signature
  }
  return failed>=3?'REPEATED_ERROR':same>=5?'NO_PROGRESS':undefined
}
export async function protect(manager,hostId,r,entry,now=Date.now(),ownsLease=()=>true){
  if(!r.managed||r.closed||entry.runId!==r.run||entry.sessionId!==r.sid||entry.hostInstanceId!==hostId||
    entry.status!=='WAITING'||entry.workerState!=='RUNNING')return
  const address={sessionId:r.sid,runId:r.run}
  const s=await manager.connection().refreshSession(r.sid)
  const last=taskPacketEntries(s.events).at(-1)
  if(!last||last.packet.runId!==r.run||last.packet.sessionId!==r.sid||s.workerState!=='RUNNING')return
  identified(manager,hostId)
  const cause=now-r.started>=r.minutes*60000?'TIME':anomaly(s.events,Math.max(last.seq,r.guardedThrough??0))
  if(!cause||!ownsLease())return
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
  server.registerTool('dsh_work_health',{
    description:'Read local Work installation disk use, protected task worktrees, verified project memory, lesson candidates, independent acceptance metrics and matched benchmark results. Never delete files or launch a model.',
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true},
  },async()=>{
    try{
      const {health}=await import('./operations.mjs')
      await syncLedger(manager,dir,hostId)
      const details=await health()
      await publish(dir,details)
      return {content:[{type:'text',text:JSON.stringify(details)}],structuredContent:details}
    }catch{return {isError:true,content:[{type:'text',text:'Local Work status incomplete. Preserve all original files.'}]}}
  })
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
  for(const r of readLedger(dir))if(r.managed&&r.run&&!r.closed&&!(r.lease>Date.now()))watch(dir,r.id)
}
