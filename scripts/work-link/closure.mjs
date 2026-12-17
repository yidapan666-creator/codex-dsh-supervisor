import { createRequire } from 'node:module'
import { digest } from './link.mjs'
import { withWorkDatabase } from './budget.mjs'

const hash=/^[0-9a-f]{64}$/
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const seq=n=>Number.isSafeInteger(n)&&n>=0
const phases=new Set(['admission','execution','verification','acceptance'])
const decisions=new Set(['ADMITTED','RUNNING','WAITING','COMPLETED','FAILED','BLOCKED','ESCALATION_REQUIRED','ACCEPTED','REJECTED','GRANTED','AWAITING_REVIEW','RENEWED','PAUSED','REVISED','UNKNOWN'])
const reasons={ADMITTED:'HOST_RECEIPT',COMPLETED:'HOST_COMPLETION_BOUNDARY',FAILED:'HOST_COMPLETION_NOT_VERIFIED',ACCEPTED:'INDEPENDENT_REVIEW_AND_DELIVERY',REJECTED:'INDEPENDENT_REVIEW',GRANTED:'HOST_CONTROL_RECEIPT',AWAITING_REVIEW:'HOST_CONTROL_RECEIPT',RENEWED:'HOST_CONTROL_RECEIPT',PAUSED:'HOST_CONTROL_RECEIPT',REVISED:'HOST_CONTROL_RECEIPT',UNKNOWN:'UNKNOWN'}
const choices=['keep','preview_cleanup','propose_bkm']
const keyFor=(hostId,sessionId,runId)=>digest(JSON.stringify(['work-closeout-v1',hostId,sessionId,runId]))
const stageKeys=new Set(['phase','decision','reason','asOfSeq','planDigest','deliveryKey','generation'])
function validStage(s){
  return s&&typeof s==='object'&&Object.keys(s).every(k=>stageKeys.has(k))&&
    phases.has(s.phase)&&decisions.has(s.decision)&&s.reason===(reasons[s.decision]??'UNKNOWN')&&
    (s.asOfSeq===undefined||seq(s.asOfSeq))&&(s.generation===undefined||seq(s.generation))&&
    (s.planDigest===undefined||(typeof s.planDigest==='string'&&hash.test(s.planDigest)))&&
    (s.deliveryKey===undefined||(typeof s.deliveryKey==='string'&&/^[0-9a-f]{20}$/.test(s.deliveryKey)))&&
    (s.phase==='acceptance'&&s.decision==='ACCEPTED'?seq(s.asOfSeq)&&s.deliveryKey!==undefined:true)
}
function load(db,id){
  if(!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='closeouts'").get())return null
  const result=db.prepare('SELECT CASE WHEN length(body)<=8192 THEN body END AS body FROM closeouts WHERE id=?').get(id)
  if(!result)return null
  if(typeof result.body!=='string')throw Error('Invalid closeout record')
  const row=JSON.parse(result.body)
  if(row.schemaVersion!==1||row.closeoutId!==id||typeof row.claimed!=='boolean'||!seq(row.omitted)||
     !Array.isArray(row.stages)||row.stages.length>12||!row.stages.every(validStage))
    throw Error('Invalid closeout record')
  return row
}
function transactCloseout(dir,id,operation){
  return withWorkDatabase(dir,true,db=>{
    // The DB releases this lock and rolls back an interrupted writer; no
    // sidecar directory lock can survive a Work process crash.
    db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS closeouts (id TEXT PRIMARY KEY, body TEXT NOT NULL)')
    const save=row=>db.prepare('INSERT OR REPLACE INTO closeouts VALUES (?,?)').run(id,JSON.stringify(row))
    const result=operation(load(db,id),save)
    db.exec('COMMIT')
    return result
  })
}
function accepted(row){return row?.stages.findLast(s=>s.phase==='acceptance')?.decision==='ACCEPTED'}
function publicView(row,shouldAsk=false) {
  const ready=accepted(row)
  return {status:!ready?'NOT_READY':row.claimed?'CLAIMED':'READY',
    ...(ready?{closeoutId:row.closeoutId,choices,defaultChoice:'keep'}:{}),
    shouldAsk,stages:row?.stages??[],...(row?.omitted?{omitted:row.omitted}:{})}
}
export async function recordCloseoutStage(dir,{hostId,sessionId,runId,phase,decision,asOfSeq,planDigest,deliveryKey,generation}){
  if(typeof hostId!=='string'||!hostId||typeof sessionId!=='string'||!sessionId||!uuid.test(runId)||!phases.has(phase)||!decisions.has(decision))return
  const id=keyFor(hostId,sessionId,runId)
  const stage={phase,decision,reason:reasons[decision]??'UNKNOWN',
    ...(seq(asOfSeq)?{asOfSeq}:{}),...(seq(generation)?{generation}:{}),
    ...(typeof planDigest==='string'&&hash.test(planDigest)?{planDigest}:{}),
    ...(typeof deliveryKey==='string'&&/^[0-9a-f]{20}$/.test(deliveryKey)?{deliveryKey}:{})}
  if(!validStage(stage))return
  transactCloseout(dir,id,(existing,save)=>{
    const row=existing??{schemaVersion:1,closeoutId:id,stages:[],claimed:false,omitted:0}
    if(row.stages.some(s=>JSON.stringify(s)===JSON.stringify(stage)))return
    if(row.stages.length>=12){
      // Keep admission/acceptance as anchors; progress retains only a bounded tail.
      const remove=row.stages.findIndex(s=>s.phase==='execution'||s.phase==='verification')
      if(remove===-1)return
      row.stages.splice(remove,1);row.omitted++
    }
    row.stages.push(stage)
    save(row)
  })
}
export async function closeout(dir,{hostId,sessionId,runId,action='status'}){
  if(typeof sessionId!=='string'||!sessionId||!uuid.test(runId)||!['status','claim'].includes(action))
    throw Error('Closeout needs the exact session and run')
  const id=keyFor(hostId,sessionId,runId)
  if(action==='status')return withWorkDatabase(dir,false,db=>publicView(load(db,id)))
  return transactCloseout(dir,id,(row,save)=>{
    if(!accepted(row)||row.claimed)return publicView(row)
    row.claimed=true
    save(row)
    return publicView(row,true)
  })
}
export function registerCloseout(server,dir,hostId) {
  const {z}=createRequire(new URL('../../packages/mcp-server/package.json',import.meta.url))('zod')
  server.registerTool('dsh_closeout',{
    description:'Read or claim the once-only closeout question after independently accepted Work delivery. Use status to recover without asking again. Nothing here authorizes, deletes or writes BKM. Default keep.',
    inputSchema:z.object({sessionId:z.string().min(1).max(512),runId:z.string().uuid(),action:z.enum(['status','claim']).default('status')}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true},
  },async input=>{
    try{
      const view=await closeout(dir,{...input,hostId})
      return {content:[{type:'text',text:JSON.stringify(view)}],structuredContent:view}
    }catch{return {isError:true,content:[{type:'text',text:'Closeout unavailable. Keep all files; do not repeat the question.'}]}}
  })
}
