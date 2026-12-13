import { readFile } from 'node:fs/promises'
import { executionBriefInputSchema } from '../../packages/mcp-server/dist/contracts.js'
import { normalizeExecutionBrief } from '../../packages/mcp-server/dist/task-prompt.js'

const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')

// Fixed example only. No session lookup, arbitrary paths or user-supplied briefs.
export async function preview() {
  const source = await readFile(new URL('../../config/examples/x65.brief.json',import.meta.url),'utf8')
  const input = executionBriefInputSchema.parse(JSON.parse(source))
  const brief = normalizeExecutionBrief('X65',input)
  const count = brief.workstreams.reduce((n,w)=>n+w.doneWhen.length,0)
  const groups = input.workstreams.map((w,i)=>{
    const checks = brief.workstreams[i].doneWhen
    const parts = w.components.map((c,j)=>{
      const idx = w.doneWhen.length+j
      const fields = [['连接部件',c.interfaces],['达到目标',c.target],['验证方法',c.verify]]
      return '<details'+(j===0?' open':'')+'><summary><span class="route"><b>'+esc(w.id)+'/'+idx+'</b></span><b>'+esc(c.name)+'</b>　'+esc(c.purpose)+'</summary><div class="body">'+
        fields.map(([k,v])=>'<div class="line"><span>'+k+'</span><div>'+esc(v)+'</div></div>').join('')+'</div></details>'
    }).join('')
    return '<article class="panel box"><div class="meta"><b class="badge">'+esc(w.id)+'</b>'+checks.length+' 项验收'+
      (w.dependsOn?'　依赖 '+esc(w.dependsOn.join(' / ')):'')+'</div><h2>'+esc(w.outcome)+'</h2>'+
      w.doneWhen.map((t,k)=>'<p>'+esc(w.id)+'/'+k+'　'+esc(t)+'</p>').join('')+'<hr>'+parts+'</article>'
  }).join('')
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>X65 · 任务规格预览</title><link rel="stylesheet" href="/board.css"><header><div class="wrap bar"><strong><i>G</i>DSH Gate</strong><a href="/">返回协作时间线</a></div></header>'+
    '<main class="wrap spec"><div class="demo">离线样例 · 尚未执行，不代表已通过验收</div><h1>X65　手制宽幅相机</h1>'+
    '<p>'+groups.length+' 个工作组　·　'+count+' 项验收　·　连续 '+brief.reviewEverySteps+' 步无相关证据变化时提醒</p>'+
    groups+'<article class="panel box"><h2>整合与复核条件</h2>'+brief.integration.map(t=>'<p>'+esc(t)+'</p>').join('')+'</article>'+
    '<footer>编号对应 Root 交接时使用的工作组与验收下标，从 0 开始。</footer></main></html>'
}
