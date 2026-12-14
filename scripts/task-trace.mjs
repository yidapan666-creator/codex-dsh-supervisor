// Maintainer-side records. The Host is the only authority for task and approval state.
import { execFileSync } from 'node:child_process'
import { mkdir, realpath, writeFile, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest } from './work-link/link.mjs'

const git = (cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',timeout:15000}).trim()
async function folder(root,...parts) {
  for (const part of parts) {
    root = join(root,part)
    try { await mkdir(root,{mode:0o700}) } catch (e) { if (e.code!=='EEXIST') throw e }
    if (!(await lstat(root)).isDirectory() || await realpath(root)!==root) throw Error('Unsafe task path')
  }
  return root
}
export async function begin(cwd,id,source,mode='code') {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,55}$/.test(id) || !source?.trim() || source.length>256 ||
      /[\r\n`<>]|Bearer |token=|sk-/i.test(source)) throw Error('Use task ID and a short, non-secret source reference')
  if(mode==='--docs') {
    const path=await folder(await realpath(cwd),'deliverables',id)
    return {path,source,mode:'documents',checkout:false}
  }
  if(mode!=='code') throw Error('Expected --docs or code')
  const root = await realpath(git(cwd,'rev-parse','--show-toplevel'))
  const base = git(root,'rev-parse','HEAD')
  const dirty = git(root,'status','--porcelain','--untracked-files=all')
  const branch = 'task/'+id
  const path = join(await folder(root,'.dsh-state','tasks'),id)
  if (git(root,'ls-tree',base,'--','docs/tasks/'+id)) throw Error('Task already tracked')
  git(root,'worktree','add','-b',branch,path,base)
  if (git(path,'rev-parse','HEAD')!==base || git(path,'branch','--show-current')!==branch ||
      git(path,'status','--porcelain')) throw Error('Inspect worktree before proceeding')
  const dir = await folder(path,'docs','tasks',id)
  const docs = {
    TASK:['来源 '+source, '分支 '+branch,'基线 '+base,'原工作树状态 '+(dirty?'存在改动，未带入 '+digest(dirty):'干净'),
      '任务目标与限制','监管方和执行方','可写路径与权限','采用记忆及核验动作','验收项与反例','回执与前序引用'],
    PROGRESS:['记录 Host 观察序号、阶段、已验证事实、审批状态、下一步和未决问题。'],
    REVIEW:['候选提交与差异','验收项及独立验证','反例与未覆盖范围','记忆处置及理由','集成及回退点','结论 PENDING'],
  }
  for (const [name,lines] of Object.entries(docs))
    await writeFile(join(dir,name+'.md'),'# '+id+' · '+name+'\n\n'+lines.join('\n\n')+'\n',{flag:'wx'})
  return {path,base,branch}
}

// The reviewer supplies previously captured IDs, never mutable branch tips.
export function checkCandidate(cwd,base,head,scope) {
  const sha = value => typeof value==='string' && /^[a-f0-9]{40}$/.test(value)
  if (!sha(base) || !sha(head) || base===head) throw Error('Two distinct full commit IDs required')
  if (!Array.isArray(scope) || scope.length===0 || scope.some(p=>typeof p!=='string' ||
    p.split('/').some(part=>!part || part==='.' || part==='..' || part==='.git' || /[\\\x00-\x1f]/.test(part))))
    throw Error('Explicit relative scope required')
  const root=git(cwd,'rev-parse','--show-toplevel')
  const branch=git(root,'branch','--show-current')
  if (!branch || ['main','master'].includes(branch)) throw Error('Separate candidate branch required')
  const confirm=()=>{
    if (git(root,'rev-parse','HEAD')!==head || git(root,'branch','--show-current')!==branch)
      throw Error('Candidate changed')
    if (git(root,'status','--porcelain','--untracked-files=all','--ignore-submodules=none'))
      throw Error('Candidate is dirty')
  }
  confirm()
  git(root,'merge-base','--is-ancestor',base,head)
  // Preserve leading spaces and embedded newlines. A rename must cover both paths.
  const changed=execFileSync('git',['diff','--no-ext-diff','--no-renames','--name-only','-z',
    '--ignore-submodules=none',base,head,'--'],{cwd:root,timeout:15000})
  const paths=new TextDecoder('utf-8',{fatal:true}).decode(changed).split('\0').filter(Boolean)
  if (!paths.length || paths.some(f=>!scope.some(p=>f===p || f.startsWith(p+'/'))))
    throw Error('Empty or out-of-scope candidate')
  confirm()
  return {base,head,branch,paths,independentReview:'PENDING'}
}

const safe = value => typeof value==='string' && /^[\w.:/-]{1,150}$/.test(value) ? value : 'unknown'
export function trace(report, expected, observed, gitState) {
  if (report.authoritativeSource!=='DSH_HOST_SESSIONS'||report.unavailableHosts!==0||report.sessionErrors?.length!==0)
    throw Error('Partial Host discovery')
  const fields=['hostInstanceId','sessionId','requestId','runId']
  const rows=report.entries.filter(row=>fields.every(f=>expected[f]&&row[f]===expected[f]))
  if (rows.length!==1 || !['hostInstanceId','sessionId','runId'].every(f=>observed[f]===expected[f])
    || !Number.isSafeInteger(observed.asOfSeq) || observed.asOfSeq<rows[0].asOfSeq)
    throw Error('Missing, changed or stale task')
  const approval=observed.status==='APPROVAL_REQUIRED'?'pending':observed.status==='QUESTION_REQUIRED'?'question':'none observed'
  return ['## Host observation '+observed.asOfSeq, ...fields.map(f=>f+' '+safe(expected[f])),
    'Git at observation '+safe(gitState.branch)+' '+safe(gitState.commit)+' '+(gitState.dirty?'dirty':'clean'),
    'Stage '+safe(observed.stage)+' / '+safe(observed.status), 'Interaction '+approval,
    'Next '+safe(observed.decision?.action)+' / '+safe(observed.decision?.audience),
    'Independent review PENDING'].join('\n\n')
}

export async function inspect(manager,expected) {
  const report=await manager.runs(false)
  const {sessionId,runId}=expected
  if (!observedSession(manager,expected) ||
    !report.entries.some(row=>row.sessionId===sessionId && row.runId===runId && row.requestId===expected.requestId))
    throw Error('Unknown receipt')
  const snapshot=await manager.connection().refreshSession(sessionId)
  const observation=await manager.recover({sessionId,runId})
  const cwd=snapshot.cwd
  if (!cwd || !observedSession(manager, expected)) throw Error('Unconfirmed Host or checkout')
  return trace(report,expected,observation,{branch:git(cwd,'branch','--show-current'),
    commit:git(cwd,'rev-parse','HEAD'),dirty:!!git(cwd,'status','--porcelain')})
}
function observedSession(manager, expected) {
  return manager.connection().currentDescription()?.hostInstanceId===expected.hostInstanceId
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [action,...args]=process.argv.slice(2)
  if (action==='begin' && (args.length===2 || args.length===3 && args[2]==='--docs')) console.log(await begin(process.cwd(),...args))
  else if (action==='check') console.log(JSON.stringify(checkCandidate(process.cwd(),args[0],args[1],args.slice(2))))
  else if (action==='inspect' && args.length===4) {
    const [hostInstanceId,sessionId,requestId,runId]=args
    const { connect }=await import('./work-link/runtime.mjs')
    const timer=setTimeout(()=>{ console.error('Observation timed out. Do not redispatch.');process.exit(2) },18000)
    const {manager}=await connect(true)
    try { console.log(await inspect(manager,{hostInstanceId,sessionId,requestId,runId})) }
    finally {manager.stopClients();clearTimeout(timer)}
  } else throw Error('begin <taskId> <source> [--docs] | check <base-sha> <candidate-sha> <paths...> | inspect <hostId> <sessionId> <requestId> <runId>')
}
