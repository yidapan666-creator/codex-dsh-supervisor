import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve, relative } from 'node:path'
import { lstat,readFile,realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { root,dir } from './runtime.mjs'
import { readIndex } from './delivery.mjs'
import { corpus } from './notes.mjs'
import { transact } from './budget.mjs'
import { digest } from './link.mjs'
const run=promisify(execFile)
const command=async(file,args,cwd)=>(await run(file,args,{cwd,timeout:6000,maxBuffer:1024*1024})).stdout.trimEnd()
async function kib(path) {
  try{
    const s=await lstat(path)
    if(s.isSymbolicLink())return null
    return Number((await command('du',['-sk',path],root)).split(/\s/)[0])
  }catch(e){return e.code==='ENOENT'?0:null}
}
async function listTrees(base,state,active) {
  const text=await command('git',['worktree','list','--porcelain','-z'],base)
  const trees=text.split('\0\0').map(x=>x.split('\0')[0].slice(9)).filter(x=>x.startsWith(join(state,'tasks')+'/'))
  const pointers=(await readIndex(state)).flatMap(e=>e.files.map(f=>resolve(e.cwd,f.path)))
  return Promise.all(trees.map(async path=>{
    const id=digest(path).slice(0,10)
    const keep=reason=>({id,reason,eligible:false})
    try{
      if(await realpath(path)!==path||!path.startsWith(join(state,'tasks')+'/'))return keep('路径异常')
      const size=await kib(path)
      if(active)return {...keep('存在未结任务'),size}
      if(pointers.some(f=>!relative(path,f).startsWith('..')))return {...keep('仍有交付物引用'),size}
      if(await command('git',['status','--porcelain','--untracked-files=all','--ignored'],path))return {...keep('有未提交或忽略文件'),size}
      const head=await command('git',['rev-parse','HEAD'],path)
      await command('git',['merge-base','--is-ancestor',head,'HEAD'],base)
      return {id,size,reason:'已合入且无改动，移除前复核',eligible:true}
    }catch{return keep('未合入或状态未确认')}
  }))
}

export async function health(base=root,state=dir) {
  const rows=transact(state,rs=>rs)
  const active=rows.some(r=>!r.closed)
  const memory=await corpus(base)
  const areas=['work-home/sessions','work-home/storages','tasks','logs','Deliveries','work-budget.sqlite']
  const storage=Object.fromEntries(await Promise.all(areas.map(async area=>[area,await kib(join(state,area))])))
  const trees=await listTrees(base,state,active)
  const score=rows.filter(r=>r.managed&&r.closed&&r.run)
  const accepted=score.filter(r=>r.review==='ACCEPTED')
  const pending=score.filter(r=>r.status==='COMPLETED'&&!r.review)
  const groups=new Set(score.map(r=>r.group))
  const result={storageKiB:storage,trees,lowDisk:false,active,
    memory:{current:memory.records.length,excluded:memory.rejected.length,candidates:rows.filter(r=>r.lesson).map(r=>({task:r.group,...r.lesson})).slice(-20)},
    results:{runs:score.length,originalTasks:groups.size,followUps:score.length-groups.size,accepted:accepted.length,
      waitingReview:pending.length,rejected:score.filter(r=>r.review==='REJECTED').length,
      tokensPerAcceptedTask:accepted.length?Math.round(score.reduce((n,r)=>n+r.used,0)/new Set(accepted.map(r=>r.group)).size):null}}
  const {statfs}=await import('node:fs/promises')
  const fs=await statfs(base)
  result.availableGiB=Math.floor(fs.bavail*fs.bsize/1073741824*10)/10
  result.lowDisk=result.availableGiB<10
  result.storageReview=Object.entries(storage).filter(([,n])=>n===null||n>1024*1024).map(([area])=>area)
  const sample=join(state,'benchmark-results.jsonl')
  try{
    const info=await lstat(sample)
    if(!info.isFile()||info.size>1048576||await realpath(sample)!==sample)throw Error('Invalid benchmark file')
    const {compare}=await import('../benchmark.mjs')
    result.comparison=compare((await readFile(sample,'utf8')).trim().split(/\r?\n/).map(x=>JSON.parse(x)))
  }catch(e){result.comparison=e.code==='ENOENT'?'缺少同题配对样本':'样本校验失败'}
  const projects=new Map()
  for(const row of rows){
    if(!row.project)continue
    const key=row.project.slice(0,10)
    const p=projects.get(key)??{id:key,runs:0,used:0,held:0,open:0}
    p.runs+=row.run?1:0
    p.used+=row.used
    if(!row.closed){p.held+=Math.max(0,row.limit-row.used);p.open++}
    projects.set(key,p)
  }
  result.projects=[...projects.values()].slice(-30)
  return result
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(JSON.stringify(await health(),null,2))
