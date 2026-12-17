import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeout, recordCloseoutStage } from './closure.mjs'

const id={hostId:'fake-host',sessionId:'s1',runId:'11111111-1111-4111-8111-111111111111'}
test('stores bounded allowlisted stage metadata and asks at most once per independently accepted run',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'dsh-closeout-'))
  try{
    assert.equal((await closeout(dir,{...id,action:'claim'})).shouldAsk,false)
    await recordCloseoutStage(dir,{...id,phase:'admission',decision:'ADMITTED',asOfSeq:2,planDigest:'a'.repeat(64),objective:'Do not persist'})
    for(let i=0;i<20;i++)await recordCloseoutStage(dir,{...id,phase:'execution',decision:'WAITING',asOfSeq:3+i,evidence:'Do not persist'})
    await recordCloseoutStage(dir,{...id,phase:'verification',decision:'COMPLETED',asOfSeq:23,summary:'Do not persist'})
    assert.equal((await closeout(dir,id)).status,'NOT_READY')
    await recordCloseoutStage(dir,{...id,phase:'acceptance',decision:'REJECTED',asOfSeq:23})
    assert.equal((await closeout(dir,id)).status,'NOT_READY')
    await recordCloseoutStage(dir,{...id,phase:'acceptance',decision:'ACCEPTED',asOfSeq:24})
    assert.equal((await closeout(dir,id)).status,'NOT_READY','no original delivery reference')
    await recordCloseoutStage(dir,{...id,phase:'acceptance',decision:'ACCEPTED',asOfSeq:24,
      generation:2,deliveryKey:'a'.repeat(20)})
    const view=await closeout(dir,id)
    assert.equal(view.status,'READY')
    assert.equal(view.defaultChoice,'keep')
    assert.ok(view.omitted>0)
    assert.equal(view.stages[0].planDigest,'a'.repeat(64))
    const claims=await Promise.all(Array.from({length:5},()=>closeout(dir,{...id,action:'claim'})))
    assert.equal(claims.filter(r=>r.shouldAsk).length,1)
    assert.ok(claims.every(r=>r.closeoutId===view.closeoutId))
    assert.equal((await closeout(dir,id)).shouldAsk,false)
    assert.equal((await closeout(dir,{...id,hostId:'different',action:'claim'})).status,'NOT_READY')
    const db=new DatabaseSync(join(dir,'work-budget.sqlite'))
    try {
      const stored=db.prepare('SELECT body FROM closeouts').get().body
      assert.ok(!stored.includes('Do not persist'))
      const invalid=JSON.parse(stored)
      invalid.stages[0].untrustedField='Do not expose this text'
      db.prepare('UPDATE closeouts SET body=?').run(JSON.stringify(invalid))
      await assert.rejects(closeout(dir,id),/Invalid closeout record/)
    } finally {db.close()}
  }finally{await rm(dir,{recursive:true,force:true})}
})

test('an interrupted uncommitted claim releases its lock; a committed claim is not replayed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dsh-closeout-crash-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await recordCloseoutStage(dir,{...id,phase:'acceptance',decision:'ACCEPTED',asOfSeq:20,deliveryKey:'b'.repeat(20)})
  const crash=spawn(process.execPath,['--input-type=module','--eval',`
    import { DatabaseSync } from 'node:sqlite'
    const db=new DatabaseSync(process.argv[1])
    db.exec("BEGIN IMMEDIATE; UPDATE closeouts SET body = json_set(body, '$.claimed', json('true'))")
    console.log('uncommitted claim ready')
    setInterval(()=>{},1000)
  `,join(dir,'work-budget.sqlite')],{env:{},stdio:['ignore','pipe','pipe']})
  t.after(()=>crash.kill())
  assert.match(String((await once(crash.stdout,'data'))[0]),/uncommitted claim ready/)
  const exited=once(crash,'exit')
  crash.kill()
  await exited
  assert.equal((await closeout(dir,id)).status,'READY')
  assert.equal((await closeout(dir,{...id,action:'claim'})).shouldAsk,true)
  assert.equal((await closeout(dir,{...id,action:'claim'})).shouldAsk,false)
})

test('connected Work records a pending grant separately and only enables closeout after the exact accepted receipt',async t=>{
  const { wireBudget }=await import('./guard.mjs')
  const dir=await mkdtemp(join(tmpdir(),'dsh-closeout-guard-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const { hostId,sessionId,runId }=id
  let observation={hostInstanceId:hostId,sessionId,runId,asOfSeq:9,status:'WAITING'}
  let acceptedSeq=9, controlCalls=0
  const manager={
    connection:()=>({currentDescription:()=>({hostInstanceId:hostId}),refreshSession:async()=>({cwd:dir})}),
    prepare:async()=>({}),task:async()=>({}),wait:async()=>observation,recover:async()=>observation,
    executionControl:async input=>{
      controlCalls++
      return input.action==='grant'?{sessionId,runId,generation:1,status:'AWAITING_REVIEW'}:
        {sessionId,runId,generation:2,independentReview:{asOfSeq:acceptedSeq,verdict:input.verdict}}
    },
  }
  wireBudget(manager,dir,hostId,()=>{})
  await manager.executionControl({sessionId,runId,action:'grant'})
  assert.deepEqual((await closeout(dir,id)).stages.map(s=>s.decision),['AWAITING_REVIEW'])
  const review={sessionId,runId,action:'record_review',verdict:'ACCEPTED',asOfSeq:9}
  await assert.rejects(manager.executionControl(review),/current completed observation/)
  observation={...observation,status:'COMPLETED',acceptanceStatus:'FAILED'}
  await assert.rejects(manager.executionControl(review),/Review blocked/)
  assert.equal(controlCalls,1)
  observation={...observation,acceptanceStatus:'PASSED'}
  await manager.wait(id)
  assert.equal((await closeout(dir,id)).status,'NOT_READY')
  acceptedSeq=8
  await manager.executionControl(review)
  assert.equal((await closeout(dir,id)).status,'NOT_READY')
  acceptedSeq=9
  await manager.executionControl(review)
  const view=await closeout(dir,id)
  assert.equal(view.status,'READY')
  assert.deepEqual(view.stages.map(s=>s.decision),['AWAITING_REVIEW','COMPLETED','ACCEPTED'])
  assert.equal(view.stages.at(-1).generation,2)
})
