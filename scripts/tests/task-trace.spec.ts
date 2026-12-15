import { it, expect } from 'vitest'
import { mkdtemp, realpath, readFile, writeFile, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { corpus, readProject } from '../work-link/notes.mjs'
import { begin, trace, checkCandidate } from '../task-trace.mjs'
import { accept } from '../memory-review.mjs'
import { digest } from '../work-link/link.mjs'
import { journalWindow } from '../session-window.mjs'
import { compare } from '../benchmark.mjs'

async function repo() {
  const root=await realpath(await mkdtemp(join(tmpdir(),'task-trace-')))
  await mkdir(join(root,'src'))
  await writeFile(join(root,'src/test.ts'),'sample')
  return root
}
const day=(n:number)=>new Date(Date.now()+86400000*n).toISOString().slice(0,10)
const fact=(name:string)=>['## '+name, '核验日 '+day(0),'复核日 '+day(7),
  '结论 Reconcile duplicate events first.',
  '依据 The same identifier was observed twice.',
  '验证 Reproduce the duplicate with the fixture.',
  '失效条件 Recheck when the event format changes.',
  '- 证据 src/test.ts '+digest('sample')].join('\n')

it('pins project rules, selects only relevant notes and never carries state between repositories',async()=>{
  const root=await repo(), other=await repo()
  try {
    await writeFile(join(root,'PROJECT.md'),fact('Project invariant'))
    await writeFile(join(root,'WORKING_MEMORY.md'),fact('Cursor overlap'))
    const miss=await readProject(root,'photography')
    expect(miss.notes).toHaveLength(1)
    expect(miss.notes[0]).toContain('PROJECT.md')
    const match=await readProject(root,'cursor')
    expect(match.notes).toHaveLength(2)
    expect(match.notes[1]).toContain('WORKING_MEMORY.md')
    expect((await readProject(other,'cursor')).notes).toEqual([])
    await writeFile(join(root,'src/test.ts'),'changed')
    expect((await readProject(root,'cursor')).excluded).toBe(2)
    await writeFile(join(root,'src/test.ts'),'sample')
    await writeFile(join(root,'PROJECT.md'),fact('Cursor overlap'))
    expect((await corpus(root)).records).toEqual([])
    await symlink(join(root,'WORKING_MEMORY.md'),join(other,'PROJECT.md'))
    expect((await readProject(other,'cursor')).state).toBe('unavailable')
  } finally {for(const path of [root,other])await rm(path,{recursive:true,force:true})}
})

it('requires a matching memory revision and verified evidence, permits only one concurrent change',async()=>{
  const root=await repo()
  try {
    const a=fact('Cursor overlap')
    const rev=digest('')
    expect((await accept(root,a,rev)).changed).toBe(true)
    expect((await accept(root,a,rev)).changed).toBe(false)
    await expect(accept(root,fact('Unrelated title'),rev)).rejects.toThrow('Stale')
    const base=digest(await readFile(join(root,'WORKING_MEMORY.md'),'utf8'))
    const attempts=await Promise.allSettled(['Version A','Version B'].map(n=>accept(root,fact(n),base)))
    expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1)
    expect((await corpus(root)).records).toHaveLength(2)
    await expect(accept(root,a.replace(day(7),day(-1)),base)).rejects.toThrow('evidenced')
    await expect(accept(root,a.replace('src/test.ts','../test.ts'),base)).rejects.toThrow('evidenced')
  } finally {await rm(root,{recursive:true,force:true})}
})

it('creates two isolated branches without carrying or discarding dirty and untracked files',async()=>{
  const root=await repo()
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  try {
    git('init','-q');git('add','src')
    git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','test')
    await writeFile(join(root,'src/test.ts'),'unfinished')
    await writeFile(join(root,'personal'),'untracked')
    await expect(begin(root,'../bad','chat')).rejects.toThrow()
    const a=await begin(root,'T-01','chat')
    const b=await begin(root,'T-02','chat')
    expect(a.path).not.toBe(b.path)
    expect(a.base).toBe(b.base)
    expect(await readFile(join(a.path,'src/test.ts'),'utf8')).toBe('sample')
    expect(await readFile(join(root,'src/test.ts'),'utf8')).toBe('unfinished')
    expect(await readFile(join(root,'personal'),'utf8')).toBe('untracked')
    expect(await readFile(join(b.path,'docs/tasks/T-02/REVIEW.md'),'utf8')).toContain('PENDING')
  } finally {await rm(root,{recursive:true,force:true})}
})

it('rejects ambiguous and stale bindings, keeps approval and acceptance distinct',()=>{
  const ids={hostInstanceId:'host',requestId:'request',runId:'run',sessionId:'session'}
  const row={...ids,asOfSeq:3}
  const report={authoritativeSource:'DSH_HOST_SESSIONS',unavailableHosts:0,sessionErrors:[],entries:[row]}
  const state={branch:'task/xx',commit:'abc',dirty:false}
  const obs={...row,status:'APPROVAL_REQUIRED',approval:{secret:'private'}}
  const md=trace(report,ids,obs,state)
  expect(md).toContain('Interaction pending')
  expect(md).not.toContain('private')
  expect(trace(report,ids,{...obs,status:'COMPLETED'},state)).toContain('review PENDING')
  expect(()=>trace(report,ids,{...obs,asOfSeq:2},state)).toThrow()
  expect(()=>trace(report,{...ids,requestId:'other'},obs,state)).toThrow()
  expect(()=>trace({...report,entries:[row,row]},ids,obs,state)).toThrow()
})

it('invalidates the 0.3 window after conflicting overlap and never mixes sessions',()=>{
  const win=journalWindow('a',()=>{})
  const entry=(seq:number,data=0)=>({type:'event',event:{seq,data}})
  const base={type:'replace',page:{records:[entry(0)],hasMore:false}}
  win.apply('a',base)
  expect(()=>win.apply('b',base)).toThrow()
  expect(()=>win.apply('a',{type:'append',entry:entry(0,1)})).toThrow()
  expect(()=>win.history()).toThrow()
  win.apply('a',base)
  expect(()=>win.apply('a',{type:'append',entry:entry(3)})).toThrow()
  expect(()=>win.history()).toThrow()
})

it('uses complete paired trials and never substitutes estimated or missing bills',()=>{
  const rows=['A','B','C'].map(condition=>({task:'T1',trial:1,condition,commit:'a'.repeat(40),checks:'b'.repeat(64),
    seconds:10,usd:null,passed:true,terminal:'COMPLETED'}))
  expect(compare(rows).results.map((r:any)=>r.passed)).toEqual([1,1,0])
  expect(compare(rows).results[0].medianBilledUSD).toBeNull()
  expect(compare(rows.slice(1)).paired).toBe(0)
  expect(()=>compare([...rows,rows[0]])).toThrow()
  expect(()=>compare([{...rows[0],checks:'c'.repeat(64)},...rows.slice(1)])).toThrow()
})

it('does not certify a suffix or permit an append to skip the initial event',()=>{
  const win=journalWindow('rc',()=>{})
  const event=(seq:number)=>({type:'event',event:{seq}})
  win.apply('rc',{type:'replace',page:{records:[event(19)],hasMore:false}})
  expect(()=>win.history()).toThrow()
  win.apply('rc',{type:'replace',page:{records:[],hasMore:false}})
  expect(()=>win.apply('rc',{type:'append',entry:event(1)})).toThrow()
})

it('does not score an interaction or an unknown state as a terminal failure',()=>{
  const rows=['A','B','C'].map(condition=>({task:'receipt',trial:1,condition,commit:'a'.repeat(40),checks:'a'.repeat(64),
    seconds:1,passed:true,terminal:'COMPLETED',usd:null}))
  for(const state of ['APPROVAL_REQUIRED','QUESTION_REQUIRED','SUPERVISOR_REQUIRED','RUNNING','UNKNOWN']) {
    expect(compare([...rows.slice(0,2),{...rows[2],terminal:state}]).paired).toBe(0)
  }
})

it('binds the reviewed commit to a clean tree and checks both sides of renames',async()=>{
  const root=await repo()
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false',...args],{cwd:root,encoding:'utf8'}).trim()
  try {
    git('init','-q','-b','task/fixture')
    git('add','src');git('commit','-qm','base')
    const base=git('rev-parse','HEAD')
    git('mv','src/test.ts','moved.ts');git('commit','-qm','candidate')
    const candidate=git('rev-parse','HEAD')
    const check=()=>checkCandidate(root,base,candidate,['src','moved.ts'])
    expect(()=>checkCandidate(root,base,candidate,['moved.ts'])).toThrow('out-of-scope')
    expect(()=>checkCandidate(root,base,candidate,['src','moved'])).toThrow('out-of-scope')
    expect(check().paths.sort()).toEqual(['moved.ts','src/test.ts'])
    await writeFile(join(root,'new'),'pending')
    expect(check).toThrow('dirty')
    git('add','new')
    expect(check).toThrow('dirty')
    git('commit','-qm','different')
    expect(check).toThrow('changed')
  } finally { await rm(root,{recursive:true,force:true}) }
})

it('freezes six categories with twelve tasks, three arms and reproducible assignments',async()=>{
  const {plan}=await import('../benchmark-plan.mjs')
  const make=(seed:string)=>plan('c'.repeat(40),seed)
  const rows=make('dec')
  expect(rows).toHaveLength(108)
  expect(rows).toEqual(make('dec'))
  expect(rows).not.toEqual(make('new'))
  expect(new Set(rows.map((r:any)=>r.kind)).size).toBe(6)
  for(let i=0;i<rows.length;i+=3) {
    const group=rows.slice(i,i+3)
    expect(group.map((r:any)=>r.condition).sort()).toEqual(['A','B','C'])
    expect(new Set(group.map((r:any)=>r.checks)).size).toBe(1)
  }
})

it('reuses a single document folder without Git and rejects redirected paths',async()=>{
  const root=await repo()
  try {
    const doc=await begin(root,'D-01','chat','--docs')
    expect(doc.path).toBe(join(root,'deliverables','D-01'))
    await writeFile(join(doc.path,'result.md'),'keep')
    expect(await begin(root,'D-01','chat','--docs')).toEqual(doc)
    expect(await readFile(join(doc.path,'result.md'),'utf8')).toBe('keep')
    await symlink(join(root,'src'),join(root,'deliverables','D-02'))
    await expect(begin(root,'D-02','chat','--docs')).rejects.toThrow('Unsafe')
  } finally {await rm(root,{recursive:true,force:true})}
})
