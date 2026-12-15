import { describe } from './insights.mjs'
import { join } from 'node:path'
import { atomic } from './link.mjs'
import { totals, today, day, readLedger } from './budget.mjs'

export function level(r){
  const ratio=r.used/r.limit
  return ratio>=1?'已耗尽':ratio>=0.9?'立即收尾':ratio>=0.7?'暂停扩展':ratio>=0.5?'复核进度':'正常'
}
export function summary(rows,now=Date.now()){
  const daily=today(rows,now)
  const groups=Map.groupBy(rows,r=>r.group)
  const byGroup=new Map([...groups].map(([id,list])=>[id,totals(list)]))
  const tasks=[...rows].sort((a,b)=>Number(!!a.closed)-Number(!!b.closed)||b.started-a.started).slice(0,100).map(r=>{
    const group=byGroup.get(r.group)
    return {...describe(r,now),review:r.review,quality:r.quality,children:r.childrenState,model:r.model,
      lessonCandidate:r.lesson,steps:r.steps,tools:r.tools,lastAction:r.lastAction,actionAt:r.actionAt,
      project:r.project?.slice(0,10),original:r.group,run:r.run?.slice(0,8),tier:r.tier,limit:r.limit,used:r.used,
      remaining:Math.max(0,r.limit-r.used),held:r.closed?0:Math.max(0,r.limit-r.used),
      originalLimit:r.cap,originalUsed:group.used,originalAvailable:Math.max(0,r.cap-group.committed),
      started:r.started,buckets:r.buckets,sessions:r.sessions,status:r.status,level:level(r),
      cause:r.cause,control:r.control,closed:!!r.closed,checked:r.checked}
  })
  const costs=rows.filter(r=>!r.closed||day(r.closed)===daily.date).filter(r=>r.used).map(r=>describe(r,now).cnyRange)
  daily.cnyRange=costs.includes(null)?null:[0,1].map(i=>costs.reduce((sum,c)=>sum+c[i],0))
  return {daily,tasks,asOf:now}
}
export async function publish(dir,health){
  const report=summary(readLedger(dir))
  if(health)report.health=health
  await atomic(join(dir,'work-tokens.html'),page(report))
  return report
}

const fmt=n=>n.toLocaleString('zh-CN')
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const money=r=>!r?'待核算':!r[1]?'¥0':'¥'+r.map(n=>n.toFixed(4)).join(' – ')
const stamp=ms=>ms?new Date(ms+28800000).toISOString().slice(0,19).replace('T',' '):'待核对'
const bucket=b=>b?[b.uncachedInputTokens,b.outputTokens,b.cacheReadTokens,b.cacheWriteTokens].map(fmt).join(' / '):'尚无用量'
const actions={PAUSED:'已暂停',CANCELLED:'已请求停止',STOP_FAILED:'停止未确认',TIME:'超过时长',NO_PROGRESS:'五轮无变化',REPEATED_ERROR:'重复失败'}
const child=s=>s==='RUNNING'?'执行中':s==='IDLE'?'空闲':'待确认'
const meter=(n,max)=>'<progress value="'+Math.min(n,max)+'" max="'+max+'"></progress>'
const stats=(key,value)=>'<div><small>'+key+'</small><strong>'+value+'</strong></div>'
function card(r){
  const q=r.quality
  return `<article><header><div><b>${esc(r.blocker)}</b>　${esc(r.tier)} · ${esc(r.run??'等待回执')}</div><span>${esc(r.monitor)}</span></header>
  <p>${esc(r.next)}　${esc(actions[r.cause])} ${esc(actions[r.control])}</p>
  <section>${stats('本次使用 / 上限',fmt(r.used)+' / '+fmt(r.limit))}${stats('原任务可分配',fmt(r.originalAvailable))}${stats('估算人民币',money(r.cnyRange))}</section>
  ${meter(r.used,r.limit)}
  <small>${r.closed?'已结算':esc(r.level)} · 预留 ${fmt(r.held)} · 原任务累计 ${fmt(r.originalUsed)} / ${fmt(r.originalLimit)}</small>
  <p>${esc(r.lastAction??'等待事件')}　${stamp(r.actionAt)}　·　${r.steps??0} 步　${r.tools??0} 次工具调用</p>
  ${r.children?.length?'<p>'+r.children.map((s,i)=>'子任务 '+(i+1)+' '+child(s)).join('　')+'</p>':''}
  ${!r.closed&&r.tokensPerMinute?'<p>平均 '+fmt(r.tokensPerMinute)+' tokens / 分钟 · 按当前均速约 '+r.minutesUntilLimit+' 分钟耗尽额度</p>':''}
  ${q?'<p>已核对附件 '+(q.filesValid?q.artifacts:'异常')+' · 执行方报告通过 '+q.claimsPassed+' 项 · 失败 '+q.failed+' 项 · 条件覆盖 '+(q.total?q.coverage+'%':'无评分')+(q.blocked?' · 暂缓验收':'')+'</p>':''}
  ${r.lessonCandidate?'<p>有待复核经验 · 版本 '+r.lessonCandidate.revision+'</p>':''}
  <small>未缓存输入 / 输出 / 缓存读 / 缓存写　${bucket(r.buckets)}<br>项目 ${esc(r.project)} · 原任务 ${esc(r.original)} · 核对于 ${stamp(r.checked)}</small></article>`
}
function audit(h){
  if(!h)return ''
  return '<h2>项目与磁盘</h2><article><section>'+stats('本机可用',h.availableGiB+' GiB')+
    stats('独立工作树',(h.storageKiB.tasks/1024).toFixed(1)+' MiB')+stats('有效记忆',h.memory.current+' 条')+
    stats('待独立验收',h.results.waitingReview+' 项')+'</section>'+
    h.trees.map(t=>'<p>工作树 '+esc(t.id)+' · '+esc(t.reason)+'</p>').join('')+
    '<small>不自动删除工作树或原件。'+(h.lowDisk?'可用空间不足 10 GiB。':'')+
    '对照评测 · '+(typeof h.comparison==='string'?esc(h.comparison):h.comparison.paired+' 组可比样本')+'</small></article>'
}
export function page({daily:d,tasks,asOf,health}){
  const active=tasks.filter(r=>!r.closed)
  return `<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
  ${active.length?'<meta http-equiv="refresh" content="15">':''}<title>DSH · 运行与用量</title>
  <style>*{box-sizing:border-box}body{font:15px/1.6 system-ui;margin:32px auto;padding:0 5%;max-width:1010px;color:#173536;background:#f2f6f5;font-variant-numeric:tabular-nums}header,section{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}h1{font-size:24px;margin-bottom:3px}h2{font-size:18px;margin-top:32px}main,article{background:white;border-radius:16px;padding:22px 26px;margin:16px 0;overflow-wrap:anywhere}main{background:#12453e;color:white}main small{color:#c1e7dd}article{border:1px solid #d8e4e2}small,footer{color:#516867;font-size:13px}strong{display:block;font-size:18px}main strong{font-size:24px}progress{width:100%;height:12px;accent-color:#349b84;margin:12px 0}span,b{color:#00665c}a{color:inherit}p{margin:12px 0}</style>
  <h1>DSH · 运行与用量</h1><small>上海时间 ${stamp(asOf)}　·　${active.length} 项未结算</small>
  <main><section>${stats('今日计入',fmt(d.used))}${stats('预留未使用',fmt(d.held))}${stats('可分配',fmt(d.available))}</section>
  ${meter(d.committed,d.limit)}<small>每日上限 ${fmt(d.limit)} tokens · 进度含预留 · 估算 ${money(d.cnyRange)}</small></main>
  ${active.length?'<h2>待处理与执行中</h2>'+active.map(card).join(''):''}
  <h2>最近结算</h2>${tasks.filter(r=>r.closed).map(card).join('')||'<p>暂无记录</p>'}
  ${audit(health)}<footer>最多展示最近 100 项。跨日任务在结算日整次计入。只统计本机 Work 入口的 DSH 用量，不含 GPT。费用按 <a href="https://api-docs.deepseek.com/zh-cn/quick_start/pricing/" rel="noreferrer">DeepSeek 2026-12-15 标价</a> 显示低峰至高峰区间。混合模型、子任务或缓存写入缺少分项时待核算。以实际账单为准。</footer></html>`
}
