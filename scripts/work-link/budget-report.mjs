import { join } from 'node:path'
import { atomic } from './link.mjs'
import { totals, today, fields, transact } from './budget.mjs'

const fmt=n=>n.toLocaleString('zh-CN')
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const causes={REPEATED_ERROR:'连续三轮相同错误',NO_PROGRESS:'连续五轮无新增结果',TIME:'超过时间上限',
  REQUEST_REJECTED:'下一次输入超出余额',COMPLETED:'任务已交接',FAILED:'运行失败',RESERVED:'等待准入核对',
  WAITING:'执行或等待中',RUNNING:'执行中',PAUSED:'暂停新执行',CANCELLED:'已请求停止',
  STOP_FAILED:'停止未确认',ESCALATION_REQUIRED:'需复核',APPROVAL_REQUIRED:'等待批准',QUESTION_REQUIRED:'等待答复'}
export function level(r){
  const ratio=r.used/r.limit
  return ratio>=1?'已耗尽':ratio>=0.9?'立即收尾':ratio>=0.7?'暂停扩展':ratio>=0.5?'复核进度':'正常'
}
export function summary(rows,now=Date.now()){
  const daily=today(rows,now)
  const tasks=[...rows].sort((a,b)=>b.started-a.started).slice(0,100).map(r=>{
    const group=totals(rows.filter(q=>q.group===r.group))
    return {original:r.group,run:r.run?.slice(0,8),tier:r.tier,limit:r.limit,used:r.used,
      remaining:Math.max(0,r.limit-r.used),held:r.closed?0:Math.max(0,r.limit-r.used),
      originalLimit:r.cap,originalUsed:group.used,originalAvailable:Math.max(0,r.cap-group.committed),
      started:r.started,buckets:r.buckets,sessions:r.sessions,status:r.status,level:level(r),
      cause:r.cause,control:r.control,closed:!!r.closed,checked:r.checked}
  })
  return {daily,tasks,asOf:now}
}
export function page(report){
  const {daily:d,tasks,asOf}=report
  const label=code=>esc(causes[code]??code??'')
  const stamp=ms=>new Date(ms+28800000).toISOString().slice(0,19).replace('T',' ')
  const buckets=b=>b?fields.map(f=>fmt(b[f])).join(' / '):'等待 Host 核对'
  const rows=tasks.map(r=>'<tr><td><b>'+esc(r.tier)+' · '+esc(r.run??'待确认')+'</b><br>'+esc(r.original)+'<br>'+stamp(r.started)+'</td>'+
    '<td>'+fmt(r.used)+' / '+fmt(r.limit)+'<br>预留 '+fmt(r.held)+' · '+r.level+'<br>'+label(r.status)+'</td>'+
    '<td>'+fmt(r.originalUsed)+' / '+fmt(r.originalLimit)+'<br>可分配 '+fmt(r.originalAvailable)+'</td>'+
    '<td>'+buckets(r.buckets)+'<br>统计会话 '+(r.sessions??'—')+'</td>'+
    '<td>'+label(r.cause)+' '+label(r.control)+'<br>'+(r.checked?stamp(r.checked):'待核对')+'</td></tr>').join('')
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none'">
<title>DSH 用量</title><style>body{font:15px/1.6 system-ui;max-width:1160px;margin:4vh auto;padding:0 4%;background:#f6f8fa;color:#183039}
h1{font-size:25px}p{color:#45616e}section{border-radius:14px;background:#124c48;color:white;padding:20px 26px}
strong{font-size:30px}article{overflow:auto}table{background:white;border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
td,th{text-align:left;padding:14px;border-bottom:1px solid #e0e8ea;white-space:nowrap}th{color:#356666}progress{width:100%;accent-color:#98dfcf}</style>
<h1>DSH · Work 用量</h1><p>上海时间 ${stamp(asOf)} 的本机快照 · 运行中刷新页面查看最新记录</p>
<section>今日已计入 <strong>${fmt(d.used)}</strong> / ${fmt(d.limit)} tokens
<progress value="${Math.min(d.limit,d.committed)}" max="${d.limit}"></progress>
未用预留 ${fmt(d.held)}　可新分配 ${fmt(d.available)}　进度条含预留</section>
<p>今日未缓存输入 / 输出 / 缓存读 / 缓存写　${buckets(d.buckets)}</p>
<article><table><thead><tr><th>运行 / 原任务 / 开始时间</th><th>运行用量 / 上限</th><th>原任务用量 / 上限</th><th>输入 / 输出 / 缓存读 / 缓存写</th><th>保护动作 / 核对时间</th></tr></thead><tbody>${rows}</tbody></table></article>
<p>最近 100 次运行。今日含未结束任务及今天结算的整次用量，跨日按整次保守计入。预留在终态核对后释放。数字只覆盖该 Work 安装记录的 DSH 任务树，含缓存，不含 GPT 额度，不能直接换算账单。</p></html>`
}
export async function publish(dir){
  const report=transact(dir,rows=>summary(rows))
  await atomic(join(dir,'work-tokens.html'),page(report))
  return report
}
