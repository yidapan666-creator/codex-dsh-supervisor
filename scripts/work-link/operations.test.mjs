import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp,rm,writeFile,realpath,symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { price,describe,checkDelivery,recommend } from './insights.mjs'
import { route } from './routing.mjs'
import { wireBudget } from './guard.mjs'
import { digest } from './link.mjs'
import { page } from './render-tokens.mjs'
import { summary } from './budget-report.mjs'
const sandbox=async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'work-integrity-')))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}

test('official price band cannot silently price mixed sessions or missing write rates',()=>{
  const b={uncachedInputTokens:1000000,outputTokens:1000000,cacheReadTokens:1000000,cacheWriteTokens:0}
  assert.deepEqual(price('flash',b,1),[5.02,10.04])
  assert.deepEqual(price('pro',b,1),[18.15,36.3])
  assert.equal(price('flash',b,2),null)
  assert.equal(price('flash',{...b,cacheWriteTokens:1},1),null)
  assert.equal(price('unknown',b,1),null)
})
test('small read-only work downgrades, explicit plans and saved preferences retain control',()=>{
  const q={objective:'只读核对回执',writerMode:'read_only'}
  assert.equal(route(q).reasoning.profile,'economy')
  assert.equal(route(q,{}),q)
  for(const x of [{reasoning:{profile:'balanced'}},{model:'deepseek-flash'},{writerMode:'writer'},
     {parentRunId:'old'},{authority:{maxDirectChildren:1}},{tokenBudget:{maxTokens:200000}}]){
    const input={...q,...x}
    assert.equal(route(input),input)
  }
  assert.equal(recommend('跨模块迁移').profile,'engineering')
})
test('stale originals and contradictory evidence block approval, never block rejection',async t=>{
  const cwd=await sandbox(t)
  const a={sessionId:'sid',runId:'run',asOfSeq:4}
  const o={...a,status:'COMPLETED',verification:[{outcome:'passed'}],finalReview:{criteria:[{status:'met'}]},
    artifacts:[{path:'result.md',bytes:3,sha256:digest('one')}]}
  await writeFile(join(cwd,'result.md'),'one')
  const good=await checkDelivery(o,cwd)
  assert.equal(good.blocked,false)
  assert.equal(good.coverage,100)
  assert((await checkDelivery({...o,verification:[{outcome:'failed'}]},cwd)).blocked)
  assert((await checkDelivery({...o,finalReview:{criteria:[],negativeEvidence:['fault']}},cwd)).blocked)
  const c={currentDescription:()=>({hostInstanceId:'host'}),refreshSession:async()=>({cwd})}
  const sent=[]
  const m=wireBudget({connection:()=>c,prepare:async()=>{},task:assert.fail,wait:assert.fail,recover:async()=>o,
    executionControl:async i=>{sent.push(i.verdict);return {independentReview:{verdict:i.verdict}}}},cwd,'host',()=>{})
  await writeFile(join(cwd,'result.md'),'two')
  const review={...a,action:'record_review',verdict:'ACCEPTED'}
  await assert.rejects(m.executionControl(review),/blocked/)
  await assert.rejects(m.executionControl({...review,asOfSeq:3}),/observation/)
  await m.executionControl({...review,verdict:'REJECTED'})
  assert.deepEqual(sent,['REJECTED'])
  await rm(join(cwd,'result.md'))
  await symlink(join(cwd,'work-tokens.html'),join(cwd,'result.md'))
  assert.equal((await checkDelivery(o,cwd)).filesValid,false)
})
test('operator panel distinguishes a lost monitor from an approval and an independent review',()=>{
  const now=Date.now()
  const r={group:'test',started:now-60000,actionAt:now,limit:5000,used:1000,run:'receipt',managed:true,status:'APPROVAL_REQUIRED',cap:5000}
  const s=describe(r,now)
  assert.equal(s.monitor,'心跳过期')
  assert.equal(s.blocker,'等待审批')
  assert.equal(s.minutesUntilLimit,4)
  assert.equal(describe({...r,monitorFailures:1},now).monitor,'失联重试中')
  const html=page(summary([{...r,status:'COMPLETED',closed:now,review:'ACCEPTED'}]))
  assert(html.includes('独立验收通过'))
  assert(!html.includes('http-equiv="refresh"'))
})

test('memory draft requires valid local evidence and never promotes itself',async t=>{
  const {draftLesson}=await import('./lessons.mjs')
  const {mkdir,readFile}=await import('node:fs/promises')
  const cwd=await sandbox(t)
  await mkdir(join(cwd,'src'))
  await writeFile(join(cwd,'src/sample.ts'),'export const accepted=true')
  const record={lesson:'After reconnect, check the original receipt.',evidence:'The second request resolved to the existing run.',
    verification:'Inspect the matching run and all budgets.'}
  assert.match(await draftLesson(cwd,record,['src/sample.ts'],'test123'),/证据 src\/sample.ts/)
  assert.equal(await draftLesson(cwd,record,['../other.ts'],'test123'),undefined)
  assert.equal(await draftLesson(cwd,{...record,lesson:'Bearer fake-not-a-secret'},['src/sample.ts'],'test123'),undefined)
  await assert.rejects(readFile(join(cwd,'WORKING_MEMORY.md')),/ENOENT/)
})
