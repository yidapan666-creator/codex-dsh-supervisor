// Work admission guard. Host remains authoritative for each run's actual usage.
import { DatabaseSync } from 'node:sqlite'
import { closeSync, openSync, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from './link.mjs'

export const dailyLimit=5_000_000
export const tiers={
  economy:{name:'S',tokens:100_000,children:0,minutes:20},
  balanced:{name:'M',tokens:500_000,children:1,minutes:45},
  engineering:{name:'L',tokens:2_000_000,children:2,minutes:120},
  critical:{name:'XL',tokens:5_000_000,children:3,minutes:240}
}
export const day=at=>new Date(at+28800000).toISOString().slice(0,10)
export const keyOf=(sid,req)=>digest(JSON.stringify([sid,req]))
const goalOf=(cwd,objective)=>digest(JSON.stringify([cwd,objective.trim().replace(/\s+/gu,' ').toLowerCase()]))
const whole=n=>Number.isSafeInteger(n)&&n>=0
export const fields=['uncachedInputTokens','outputTokens','cacheReadTokens','cacheWriteTokens']
export function verified(b) {
  if(!b || b.enforcement!=='DSH_HOST_RUNTIME'||b.coverage!=='run_tree'||
     !whole(b.limitTokens)||!b.limitTokens||!whole(b.observedTokens)||
     !fields.every(k=>whole(b[k]))||fields.reduce((n,k)=>n+b[k],0)!==b.observedTokens)
    throw Error('Missing or inconsistent Host accounting. Admission blocked.')
  return Object.fromEntries(fields.map(k=>[k,b[k]]))
}

// Transactions only span local synchronous operations. Never hold a lock across Host I/O.
export const readLedger=dir=>transact(dir)
export function withWorkDatabase(dir,write,consumer) {
  const path=join(realpathSync(dir),'work-budget.sqlite')
  if(write){
    try{closeSync(openSync(path,'wx',0o600))}catch(e){if(e.code!=='EEXIST')throw e}
  }
  const st=lstatSync(path,{throwIfNoEntry:false})
  if(!st&&!write)return consumer(null)
  if(!st?.isFile()||st.nlink!==1||(typeof process.getuid==='function'&&st.uid!==process.getuid())||(st.mode&0o077))throw Error('Unsafe Work budget file')
  const db=new DatabaseSync(path,{readOnly:!write})
  try {
    db.exec('PRAGMA busy_timeout=4000')
    return consumer(db)
  } finally { db.close() }
}
export function transact(dir,fn) {
  return withWorkDatabase(dir,typeof fn==='function',db=>{
    if(!db)return []
    // A reader may see the new file before its first writer creates the table.
    if(!fn){
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").get())return []
      return db.prepare('SELECT body FROM runs').all().map(row=>JSON.parse(row.body))
    }
    db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, body TEXT NOT NULL)')
    const before=new Map(db.prepare('SELECT id,body FROM runs').all().map(x=>[x.id,x.body]))
    const rows=[...before.values()].map(x=>JSON.parse(x))
    const result=fn(rows)
    if(result?.then)throw Error('Asynchronous budget transaction')
    const save=db.prepare('INSERT OR REPLACE INTO runs VALUES (?,?)')
    for(const r of rows){
      const body=JSON.stringify(r)
      if(before.get(r.id)!==body)save.run(r.id,body)
      before.delete(r.id)
    }
    if(before.size)throw Error('Budget history cannot be removed')
    db.exec('COMMIT')
    return result
  })
}

export function totals(rows) {
  const used=rows.reduce((n,r)=>n+r.used,0)
  const held=rows.reduce((n,r)=>n+(r.closed?0:Math.max(0,r.limit-r.used)),0)
  return {used,held,committed:used+held}
}
export function today(rows,now=Date.now()){
  // Active reservations roll forward. A run crossing midnight is conservatively
  // charged in full on settlement day, rather than dropping its pending debit.
  const date=day(now)
  const list=rows.filter(r=>!r.closed||day(r.closed)===date)
  const n=totals(list)
  return {date,limit:dailyLimit,...n,available:Math.max(0,dailyLimit-n.committed),
    buckets:Object.fromEntries(fields.map(k=>[k,list.reduce((sum,r)=>sum+(r.buckets?.[k]??0),0)]))}
}
export function selectTier(input,prefs) {
  const profile=input.reasoning?.profile??prefs?.reasoning?.profile??'balanced'
  if(!Object.hasOwn(tiers,profile))throw Error('Unknown budget profile')
  return tiers[profile]
}

export function identify(rows,cwd,objective,sid) {
  const project=digest(cwd)
  const goal=goalOf(cwd,objective)
  const available=rows.filter(r=>r.status!=='DECLINED'&&(r.project===project||r.goal===goal||(!r.project&&r.sid===sid)))
  const exact=available.filter(r=>r.goal===goal)
  const candidates=[...new Set(available.map(x=>x.group))].reverse().slice(0,12)
  return {project,goal,exact,candidates}
}
export function reserve(rows,{input,cwd,prefs,now=Date.now(),requireChoice=false,autoEconomy=false}) {
  const {sessionId:sid,requestId:req,objective,parentRunId}=input
  if(!sid||!req||!objective?.trim())throw Error('Missing Work task identity')
  const id=keyOf(sid,req)
  const {project,goal,exact,candidates}=identify(rows,cwd,objective,sid)
  if(rows.some(r=>r.request===req&&r.sid!==sid))throw Error('Request ID belongs to a different session')
  const maxTokens=input.tokenBudget?.maxTokens
  const explicitMinimum=input.tokenBudget?.minimumStartTokens
  if(explicitMinimum!==undefined&&(!whole(explicitMinimum)||explicitMinimum===0||!whole(maxTokens)||explicitMinimum>maxTokens))
    throw Error('minimumStartTokens must be a positive integer no larger than maxTokens')
  // Keep historical signatures for all requests without a supplied floor.
  const identity=[goal,parentRunId,maxTokens,input.authority?.maxDirectChildren,input.reasoning?.profile,input.context]
  if(explicitMinimum!==undefined)identity.push(explicitMinimum)
  const signature=digest(JSON.stringify(identity))
  const prior=rows.find(r=>r.id===id)
  if(prior){
    if(prior.status==='DECLINED')throw Error('Declined request. Correct it and use a fresh request ID.')
    if(prior.signature!==signature)throw Error('Request changed. Reconcile the original Work receipt.')
    return prior
  }
  const parent=parentRunId&&rows.find(r=>r.sid===sid&&r.run===parentRunId)
  if(parentRunId&&!parent)throw Error('Unknown parent budget. Reconcile before continuing.')
  const tags=(input.context??'').split('\n').filter(x=>x.trim().startsWith('[work-task:'))
  const ref=tags[0]?.trim().match(/^\[work-task:(new|[a-f0-9]{20})\]$/)?.[1]
  if(tags.length>1||(tags.length&&!ref))throw Error('Invalid or duplicate Work task identity')
  const linked=ref&&ref!=='new'&&rows.find(r=>r.group===ref&&r.status!=='DECLINED')
  if(ref&&ref!=='new'&&!linked)throw Error('Unknown original task budget')
  if(parent&&ref&&ref!==parent.group)throw Error('Conflicting continuation identity')
  if(linked&&linked.project&&linked.project!==project)throw Error('Wrong project for original task')
  if(!parent&&!linked&&new Set(exact.map(x=>x.group)).size>1)throw Error('Select an exact original task ID')
  if(!parent&&!ref&&!exact.length&&requireChoice&&candidates.length)
    throw Error('Choose task identity in context. For independent work use [work-task:new]. For rework use [work-task:<originalId>] from dsh_prepare. Do not redispatch an existing task.')
  const first=parent||linked||exact[0]
  if(first&&rows.filter(r=>r.group===first.group&&r.status!=='DECLINED'&&r.managed).length>=4&&!parent)
    throw Error('Three rework attempts reached. Stop for independent review.')
  const tier=selectTier(input,prefs)
  const requested=input.tokenBudget?.maxTokens??prefs?.maxTokens
  if(requested!==undefined&&(!whole(requested)||!requested||requested>tier.tokens))
    throw Error('Requested budget exceeds '+tier.name+' ceiling '+tier.tokens+'. Do not auto-expand.')
  const group=first?.group??id.slice(0,20)
  const cap=first?.cap??requested??tier.tokens
  const allocated=totals(rows.filter(r=>r.group===group))
  const remaining=cap-allocated.committed
  const available=today(rows,now).available
  const limit=Math.max(0,Math.min(requested??tier.tokens,remaining,available))
  // Run inside the same locked reserve that creates the row, never only at preview time.
  // A continuation draws from its surviving allocation; don't apply a new-plan floor.
  const minimum=parentRunId?undefined:explicitMinimum??(input.workPlanBudgetReviewed===true?maxTokens:undefined)
  if(minimum!==undefined&&limit<minimum){
    const message='REPLAN_BUDGET_CHANGED: approved minimum '+minimum+' tokens, available '+limit+' tokens. Review a smaller plan or wait for budget.'
    throw Object.assign(Error(message),{code:'REPLAN_BUDGET_CHANGED',minimumStartTokens:minimum,availableStartTokens:limit})
  }
  if(remaining<=0)throw Error('Original task budget exhausted or reserved. Reconcile before continuing.')
  if(available<=0)throw Error('Shanghai daily budget exhausted or reserved')
  const maxChildren=first?Math.min(first.children,tier.children):tier.children
  const wanted=input.authority?.maxDirectChildren??prefs?.maxDirectChildren??maxChildren
  const children=parent?parent.children:Math.min(wanted,maxChildren)
  if(input.authority?.maxDirectChildren!==undefined && input.authority.maxDirectChildren!==children)
    throw Error('Direct child count exceeds the assigned task limit '+children)
  const r={id,sid,request:req,project,goal,group,signature,autoEconomy,cap,limit,children,tier:tier.name,minutes:tier.minutes,
    started:now,used:0,status:'RESERVED',managed:true}
  rows.push(r)
  return r
}

export function reconcile(rows,entry,{cwd,started,settled=false,now=Date.now()}={}){
  const {sessionId:sid,runId:run,requestId:req,budget:b}=entry
  if(!sid||!run||!req||entry.budgetWarning)throw Error('Unconfirmed Work budget')
  const buckets=verified(b)
  const id=keyOf(sid,req)
  let r=rows.find(r=>r.id===id)
  if(!r){
    if(!cwd||!whole(started))throw Error('Missing historical task identity')
    const goal=goalOf(cwd,entry.objective)
    const original=rows.find(x=>x.goal===goal&&x.status!=='DECLINED')
    r={id,sid,request:req,project:digest(cwd),goal,group:original?.group??id.slice(0,20),cap:original?.cap??b.limitTokens,
      limit:b.limitTokens,children:0,started,used:0,managed:false,tier:'旧'}
    rows.push(r)
  }
  if((r.run&&r.run!==run)||r.limit!==b.limitTokens)throw Error('Host budget identity mismatch')
  if((r.seq??-1)>entry.asOfSeq)return r
  if(r.closed&&entry.asOfSeq===r.seq&&entry.status==='WAITING')return r
  if(r.used>b.observedTokens)throw Error('Host usage regressed. Reconcile before continuing.')
  Object.assign(r,{run,seq:entry.asOfSeq,buckets,used:b.observedTokens,sessions:b.sessions,
    status:b.status==='REQUEST_REJECTED'?'REQUEST_REJECTED':entry.status})
  const done=entry.status==='COMPLETED'||(entry.workerState==='IDLE'&&(b.sessions===1||settled)&&
    (entry.status==='FAILED'||b.status==='REQUEST_REJECTED'||b.exhausted))
  if(done)r.closed??=r.managed?now:started
  else if(r.closed)delete r.closed
  return r
}
