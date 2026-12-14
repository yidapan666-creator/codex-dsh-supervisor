// A bounded, local catalogue. The only file we replace is our own generated index.
import { mkdir, lstat, readFile, realpath, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { admitArtifacts } from '../../packages/dsh-supervisor-tools/dist/artifacts.js'
import { atomic, digest } from './link.mjs'

export const indexPath = dir => join(dir,'Deliveries','index.html')
const limit = 1024*1024
const marker = '<!doctype html>\n<!--work-delivery-v1 '
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function render(rows) {
  const data = Buffer.from(JSON.stringify(rows)).toString('base64')
  return marker+data+'-->\n'+`<html lang="zh"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>本机交付清单</title>
<style>body{font:16px/1.65 system-ui;margin:5vh auto;padding:0 5%;max-width:820px;color:#20363b;background:#f6f8f7}article{background:white;border:1px solid #dce5e1;border-radius:14px;padding:18px 24px;margin:16px 0;overflow-wrap:anywhere}small,p{color:#516669}a{color:#00655e}h2{font-size:18px;margin:0 0 5px}ul{padding-left:20px}li{margin:6px 0}</style>
<h1>本机交付清单</h1><p>最近 ${rows.length} 项 · 最多 100 项或 1 MiB。链接打开原件，校验值对应登记时的版本。DSH 交接后仍需独立验收。</p>`+
  rows.map(r=>'<article><h2>'+esc(r.local?'Codex 本地 · 工程文档':'DSH 已交接')+' · '+esc(r.key.slice(0,12))+'</h2><small>'+
    esc(new Date(r.at+28800000).toISOString().slice(0,19).replace('T',' '))+' 上海时间</small>'+
    (r.invalid?'<p>文件已变动、不可读取或记录不完整，请核对原件。</p>':!r.files.length?'<p>未登记附件，结果见会话。</p>':
    '<ul>'+r.files.map(f=>'<li><a href="'+esc(pathToFileURL(resolve(r.cwd,f.path)).href)+'">'+esc(f.path)+'</a> <small>'+
      esc(f.bytes)+' B · SHA-256 '+esc(f.sha256.slice(0,12))+'</small></li>').join('')+'</ul>')+'</article>').join('')+'</html>\n'
}

export async function readIndex(dir) {
  const file=indexPath(dir)
  let info
  try {info=await lstat(file)} catch(e) {if(e.code==='ENOENT') return []; throw e}
  if(!info.isFile() || info.nlink!==1 || info.size>limit) throw Error('Unsafe index')
  const page=await readFile(file,'utf8')
  if(!page.startsWith(marker)) throw Error('Unrecognized index')
  const rows=JSON.parse(Buffer.from(page.slice(marker.length,page.indexOf('-->')),'base64').toString())
  if(!Array.isArray(rows) || rows.length>100 || render(rows)!==page) throw Error('Modified index')
  return rows
}

export async function record(dir,{key,cwd,artifacts,local=false,truncated=false}) {
  if(!/^[a-f0-9]{20,64}$/.test(key)) throw Error('Invalid key')
  const row={key,local,at:Date.now(),files:[],invalid:true}
  try {
    if(!truncated && Array.isArray(artifacts)) {
      const root=await realpath(cwd)
      const files=await admitArtifacts(root,artifacts.map(f=>f.path))
      if(files.every((f,i)=>f.bytes===artifacts[i].bytes && f.sha256===artifacts[i].sha256)) {
        row.invalid=false
        if(files.length) row.cwd=root
        row.files=[...new Map(files.map(f=>[resolve(root,f.path),f])).values()]
      }
    }
  } catch { /* Keep a warning, never a stale or unverified link. */ }
  const base=await realpath(dir)
  const folder=join(base,'Deliveries')
  try {await mkdir(folder,{mode:0o700})} catch(e) {if(e.code!=='EEXIST') throw e}
  if(!(await lstat(folder)).isDirectory() || await realpath(folder)!==folder) throw Error('Unsafe delivery folder')
  const lock=join(folder,'index.lock')
  for(let i=0;;i++) {
    try {await mkdir(lock,{mode:0o700});break}
    catch(e) {if(e.code!=='EEXIST'||i>=40) throw e;await sleep(25)}
  }
  try {
    const old=await readIndex(base)
    const prev=old.find(r=>r.key===key)
    if(prev) row.at=prev.at
    if(prev && JSON.stringify(row)===JSON.stringify(prev)) return
    const rows=[row,...old.filter(r=>r.key!==key)].sort((a,b)=>b.at-a.at).slice(0,100)
    let page=render(rows)
    while(Buffer.byteLength(page)>limit && rows.length>1) {rows.pop();page=render(rows)}
    if(Buffer.byteLength(page)>limit) throw Error('Entry too large')
    await atomic(indexPath(base),page)
  } finally {await rmdir(lock)}
}
export async function registerDocs(dir,cwd,paths) {
  return record(dir,{key:digest(JSON.stringify(['local',cwd,paths])),cwd,local:true,artifacts:await admitArtifacts(cwd,paths)})
}
