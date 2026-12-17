import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createOfflineReviewWorkspace } from './review-trial.mjs'

test('isolated trial generation writes only the selected new workspace',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'dsh-workspace-trial-'))
  t.after(()=>rm(parent,{recursive:true,force:true}))
  const folder=join(parent,'test folder')
  assert.equal(await createOfflineReviewWorkspace(folder),await realpath(folder))
  const file=join(folder,'.codex','config.toml')
  const initial=await readFile(file,'utf8')
  assert.match(initial,/\[mcp_servers\.dsh_gate\]\nenabled = false/)
  assert.match(initial,/args = \["--eval", "process\.exit\(1\)"\]/)
  assert.match(initial,/\[mcp_servers\.dsh_gate_trial\]/)
  assert.match(initial,/DSH_GATE_WORK_PROFILE = "offline-preview"/)
  assert.doesNotMatch(initial,/(TOKEN|HOST_URL|HOST_LAUNCH)/)
  assert.deepEqual((await readdir(folder)).sort(),['.agents','.codex','README.md'])
  assert.match(await readFile(join(folder,'.agents','skills','dsh-plan-review-trial','SKILL.md'),'utf8'),/Never fall back/)
  await assert.rejects(createOfflineReviewWorkspace(folder),{code:'EEXIST'})
  assert.equal(await readFile(file,'utf8'),initial)
})

test('the real Work stdio entry exposes an offline profile and forbids dispatch',{timeout:9000},async t=>{
  const script=fileURLToPath(new URL('./entry.mjs',import.meta.url))
  const child=spawn(process.execPath,[script],{
    env:{DSH_GATE_WORK_PROFILE:'offline-preview'},
    stdio:['pipe','pipe','pipe'],
  })
  let err=''
  child.stderr.on('data',b=>{err+=b.toString()})
  t.after(()=>{child.stdin.end();child.kill()})
  const it=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let id=0
  async function rpc(method,params){
    const n=++id
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n')
    for(;;){
      const line=await it.next()
      assert.equal(line.done,false,'MCP exited: '+err)
      const response=JSON.parse(line.value)
      if(response.id===n){assert.equal(response.error,undefined);return response.result}
    }
  }
  const call=(name,args={})=>rpc('tools/call',{name,arguments:args})
  await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'Offline Work fixture',version:'1'},capabilities:{}})
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
  const catalogue=await rpc('tools/list',{})
  assert.equal(catalogue.tools.some(tool=>tool.name==='dsh_closeout'),false,
    'offline project cannot create closeout or budget records')
  const before=(await call('dsh_trial_status')).structuredContent
  assert.equal(before.mode,'offline-preview')
  assert.equal(before.admissionProfile,'preview-only')
  assert.equal(before.hostUserConsentVerified,false)
  assert.equal(before.hostConnected,false)
  assert.equal(before.hostBuildId,null)
  assert.match(before.gateBuildId,/^sha256:[a-f0-9]{64}$/)
  assert.match(before.skillRevision,/^sha256:[a-f0-9]{64}$/)
  const spec={sessionId:before.fixtureSessionId,objective:'Review two risks in the synthetic README'}
  const prepare=(await call('dsh_prepare',spec)).structuredContent
  assert.equal(prepare.fixture,true)
  const task={...spec,requestId:randomUUID(),projectDigest:prepare.projectDigest,
    writerMode:'read_only',supervisionMode:'delegated',tokenBudget:{maxTokens:12000,minimumStartTokens:8000},authority:{maxDirectChildren:0}}
  const plan=(await call('dsh_plan_review',{task})).structuredContent
  assert.equal(plan.status,'READY')
  assert.equal(plan.modelCallsUsed,0)
  assert.equal(plan.reviewAuthority,'conversation_only')
  assert.equal(plan.review.scopeAndLimits.minimumStartTokens,8000)
  const rejected=await call('dsh_task',{...task,reviewDigest:plan.reviewDigest})
  assert.equal(rejected.isError,true)
  assert.equal(rejected.structuredContent.failure.code,'PLAN_REVIEW_PREVIEW_ONLY')
  const after=(await call('dsh_trial_status')).structuredContent
  assert.equal(after.runDelta,0)
  assert.equal(after.reservationDelta,0)
  assert.equal(after.modelCallsUsed,0)
})
