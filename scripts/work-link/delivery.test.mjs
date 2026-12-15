import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, realpath, rm, readFile, writeFile, readdir, symlink, stat, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { indexPath, record, readIndex } from './delivery.mjs'
import { digest } from './link.mjs'
import { wireWork } from './dispatch.mjs'

async function setup(t) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'work-delivery-')))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path='报告<1>& #.md'
  await writeFile(join(dir,path),'body123')
  const item={key:digest('one'),cwd:dir,artifacts:[{path,sha256:digest('body123'),bytes:7}]}
  return {dir,path,item,file:indexPath(dir)}
}
test('repeated waits, duplicate paths and parallel writers keep one index with local links',async t=>{
  const {dir,file,item}=await setup(t)
  item.artifacts.push(...item.artifacts)
  await Promise.all([item,item,{...item,key:digest('two')}].map(entry=>record(dir,entry)))
  const before=await readFile(file,'utf8')
  await record(dir,item)
  assert.equal(await readFile(file,'utf8'),before)
  assert.equal((await readIndex(dir)).length,2)
  assert.equal((before.match(/<a href="file:/g)??[]).length,2)
  assert.match(before,/&lt;1&gt;&amp;/)
  assert(!before.includes('body123'))
  assert.deepEqual(await readdir(join(dir,'Deliveries')),['index.html'])
  assert.equal((await stat(file)).mode&0o777,0o600)
})
test('modified files, truncated manifests and links are never promoted to verified files',async t=>{
  const {dir,item,path,file}=await setup(t)
  await record(dir,item)
  const original=join(dir,path)
  await writeFile(original,'changed')
  await record(dir,item)
  assert.equal((await readIndex(dir))[0].invalid,true)
  assert(!(await readFile(file,'utf8')).includes('<a href'))
  await writeFile(join(dir,'other'),'body123')
  await rm(original)
  await symlink(join(dir,'other'),original)
  await record(dir,item)
  assert.equal((await readIndex(dir))[0].invalid,true)
  await record(dir,{...item,artifacts:[],truncated:true})
  assert.equal((await readIndex(dir))[0].invalid,true)
})
test('retiring old entries preserves originals, foreign pages and directories',async t=>{
  const {dir,item,path,file}=await setup(t)
  for(let i=0;i<102;i++) await record(dir,{...item,key:digest(String(i))})
  assert.equal((await readIndex(dir)).length,100)
  assert((await stat(file)).size<=1048576)
  assert.equal(await readFile(join(dir,path),'utf8'),'body123')
  await writeFile(file,'mine')
  await assert.rejects(record(dir,item),/Unrecognized/)
  assert.equal(await readFile(file,'utf8'),'mine')
  const temp=await setup(t)
  await symlink(dir,join(temp.dir,'Deliveries'))
  await assert.rejects(record(temp.dir,temp.item),/Unsafe/)
})
test('work metadata carries no raw local notes, stale preparation fails before admission',async t=>{
  const {dir}=await setup(t)
  let count=0
  const manager=wireWork({connection:()=>({refreshSession:async()=>({cwd:dir,events:[]}),
    currentDescription:()=>({hostInstanceId:'host'})}),prepare:async()=>({projectDigest:digest('base')}),
    task:async input=>{count++;return input},wait:async()=>{}},dir,'host')
  const address={sessionId:'sid',objective:'test'}
  const view=await manager.prepare(address)
  const input={...address,projectDigest:view.projectDigest,context:'approved',allowedScope:['result.md']}
  const sent=await manager.task(input)
  assert.equal(sent.projectDigest,digest('base'))
  assert(sent.context.startsWith('approved\n[work-link-v1]'))
  assert.deepEqual(sent.allowedScope,input.allowedScope)
  await writeFile(join(dir,'WORKING_MEMORY.md'),'body123')
  await assert.rejects(manager.task(input),/evidence changed/)
  assert.equal(count,1)
})
test('wrong host, unfinished runs and index failures cannot turn a wait into a new task',async t=>{
  const {dir,file}=await setup(t)
  const address={sessionId:'sid',runId:'run'}
  const reply={...address,hostInstanceId:'foreign',status:'COMPLETED',artifacts:[]}
  let warnings=0
  const manager=wireWork({connection:()=>({refreshSession:async()=>({cwd:dir}),
    currentDescription:()=>({hostInstanceId:'host'})}),task:assert.fail,prepare:assert.fail,wait:async()=>reply},
    dir,'host',()=>warnings++)
  assert.equal(await manager.wait(address),reply)
  Object.assign(reply,{hostInstanceId:'host',status:'WAITING'})
  await manager.wait(address)
  assert.deepEqual(await readIndex(dir),[])
  await mkdir(join(dir,'Deliveries'))
  await writeFile(file,'keep')
  reply.status='COMPLETED'
  assert.equal(await manager.wait(address),reply)
  assert.equal(warnings,1)
  assert.equal(await readFile(file,'utf8'),'keep')
})
test('large manifests retire pointers before exceeding the byte budget',async t=>{
  const {dir,item,file}=await setup(t)
  const artifacts=[]
  for(let n=0;n<60;n++) {
    const path='测试文档'.repeat(16)+n
    await writeFile(join(dir,path),'body123')
    artifacts.push({...item.artifacts[0],path})
  }
  for(let n=0;n<20;n++) await record(dir,{...item,key:digest('large'+n),artifacts})
  const rows=await readIndex(dir)
  assert(rows.length>0 && rows.length<20)
  assert.equal(rows[0].files.length,60)
  assert((await stat(file)).size<=1048576)
  assert.equal(await readFile(join(dir,artifacts[0].path),'utf8'),'body123')
})
