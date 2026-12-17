import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dailyLimit, readLedger, reconcile, reserve, transact } from './budget.mjs'
import { gateAdmissions } from './admit.mjs'

const reserveOrder=(id,overrides={})=>({cwd:'/isolated-fixture', input:{
  sessionId:'session',requestId:id,objective:id,workPlanBudgetReviewed:true,
  tokenBudget:{maxTokens:25000},authority:{maxDirectChildren:0}, ...overrides,
}})
const occupy=reserveOrder('competing',{ reasoning:{profile:'critical'}, tokenBudget:{maxTokens:dailyLimit-2000} })
const expectedReplan={code:'REPLAN_BUDGET_CHANGED',minimumStartTokens:25000,availableStartTokens:2000}
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'review-budget-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  let sends=0
  const receipt={accepted:true,runId:'fake-run'}
  const connection={admitTask:async()=>{sends++;return receipt}}
  return {dir,connection,admit:gateAdmissions(connection,dir),sends:()=>sends,receipt}
}
const wire=(id)=>({sessionId:'session',requestId:id})

test('locked reserve checks the reviewed floor after an independent allocation; no row or Host dispatch on refusal',async t=>{
  const f=await setup(t)
  await assert.rejects(f.admit(reserveOrder('reviewed'),async quote=>{
    assert.equal(quote.limit,25000)
    transact(f.dir,rows=>reserve(rows,occupy))
    return f.connection.admitTask(wire('reviewed'))
  }),expectedReplan)
  assert.equal(f.sends(),0)
  assert.deepEqual(readLedger(f.dir).map(r=>r.request),['competing'])

  const updated=reserveOrder('reviewed',{tokenBudget:{maxTokens:25000,minimumStartTokens:2000}})
  for(let n=0;n<2;n++) {
    const result=await f.admit(updated,quote=>{
      assert.equal(quote.limit,2000)
      return f.connection.admitTask(wire('reviewed'))
    })
    assert.deepEqual(result,f.receipt)
  }
  assert.equal(readLedger(f.dir).filter(r=>r.request==='reviewed').length,1)
  await assert.rejects(f.admit({...updated,input:{...updated.input,tokenBudget:{maxTokens:25000,minimumStartTokens:1}}},
    ()=>f.connection.admitTask(wire('reviewed'))), /Request changed/)
  assert.equal(f.sends(),2)
})

test('legacy receipts and continuations keep their existing reservation semantics',()=>{
  const rows=[]
  const first=reserve(rows,reserveOrder('older',{workPlanBudgetReviewed:undefined}))
  assert.equal(reserve(rows,reserveOrder('older')),first)
  const b={observedTokens:23000,limitTokens:25000,enforcement:'DSH_HOST_RUNTIME',coverage:'run_tree',
    uncachedInputTokens:23000,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0,sessions:1}
  reconcile(rows,{sessionId:'session',requestId:'older',runId:'original',status:'COMPLETED',asOfSeq:7,budget:b})
  assert.equal(reserve(rows,reserveOrder('next',{parentRunId:'original'})).limit,2000)
  for(const min of [0,-1,25001,1.5,NaN]){
    assert.throws(()=>reserve(rows,reserveOrder('bad',{tokenBudget:{maxTokens:25000,minimumStartTokens:min}})),/minimumStartTokens/)
  }
  assert.deepEqual(rows.map(r=>r.request),['older','next'])
})


test('strict Work rejects missing or malformed original request UUID before any Host or ledger read',async t=>{
  const {wireBudget}=await import('./guard.mjs')
  const f=await setup(t)
  let calls=0
  const manager={connection:()=>({refreshSession:async()=>{calls++;throw Error('Fixture refresh should not happen')}}),
    task:async()=>{calls++},prepare:async()=>{},wait:async()=>{},execution:async()=>{}}
  wireBudget(manager,f.dir,'fake',()=>{},{requireCallerRequestId:true})
  for (const input of [{}, {requestId:'not-a-uuid'}, {parentRunId:'older'}, {parentRunId:'older',requestId:null}]) {
    await assert.rejects(manager.task({sessionId:'session',objective:'fixture',...input}),/WORK_REQUEST_ID_REQUIRED/)
  }
  assert.equal(calls,0)
  assert.deepEqual(readLedger(f.dir),[])
})
