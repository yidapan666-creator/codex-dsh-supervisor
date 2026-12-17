const $ = id => document.getElementById(id)
const esc = s => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const names = {codex:'Codex',root:'DSH Root',gate:'Gate',review:'审查通道',both:'双方'}
const statusText = {COMPLETED:'运行完成',FAILED:'运行失败',ESCALATION_REQUIRED:'需升级处理',WAITING:'等待中',APPROVAL_REQUIRED:'待批准',SUPERVISOR_REQUIRED:'待监督',RUNNING:'执行中',QUESTION_REQUIRED:'待答复'}
const state = r => r.executing ? statusText.RUNNING : statusText[r.status] ?? r.status
const clock = ms => ms ? new Date(ms).toLocaleTimeString('zh-CN',{hour12:false}) : '时间未记录'
const date = ms => ms ? new Date(ms).toLocaleDateString('zh-CN') : ''
const steps = [
  ['codex','下发任务','修复任务列表翻页时出现的重复记录。',['验收条件','同一时间戳的 3 个任务分两页读取，无重复、无遗漏。']],
  ['root','提交方案审查','按更新时间排序，在界面合并重复的任务。'],
  ['review','退回方案','相同时间戳仍会漏掉任务。请修复翻页边界，并保留原有过滤条件。'],
  ['root','提交修订方案','改用更新时间和任务 ID 组成游标，增加边界回归测试。'],
  ['codex','批准阶段执行','只修改翻页逻辑和对应测试。',['下一步','先复现旧版本漏项，再用相同数据验证修复。']],
  ['root','提交交接','已复现旧版漏项。新版本按两页返回 3 个不同任务。',['验证记录','分页、空列表、过滤条件回归均通过。']],
  ['codex','记录独立验收','验收通过',['验收项','独立重跑边界用例，并核对两页合并后的任务 ID。']],
]
const demo = {id:'demo',label:'修复任务列表的分页重复问题',status:'COMPLETED',source:'示例',verdict:'验收通过',mode:'reviewed',count:steps.length,
  items:steps.map(([sender,title,message,field],i)=>({id:'step'+i,sender,receiver:sender==='root'?'codex':'root',title,message,fields:field?[field]:[]}))}
fetch('/api/preferences',{headers:{'X-DSH-Board':'1'}}).then(r=>r.json()).then(({saved})=>{
  const labels={economy:'节约',balanced:'均衡',engineering:'工程',critical:'关键任务'}
  $('defaults').textContent='默认 · '+labels[saved?.reasoning.profile ?? 'balanced']+
    (saved?.maxTokens ? ' · '+saved.maxTokens.toLocaleString('en-US')+' tokens' : '')+'　修改'
}).catch(()=>{ $('defaults').textContent='查看派发偏好' })
let runs = [], selected, preview = location.hash === '#demo', paused = false, refreshing = false
let rendered, previousId, pinned = false
function readFragment() {
  const key = /^#run=([a-f0-9]{20})$/.exec(location.hash)?.[1]
  pinned = Boolean(key)
  selected = key
  preview = location.hash === '#demo'
  $('search').value = ''
}
readFragment()
window.addEventListener('hashchange', () => { readFragment(); draw() })
function draw() {
  const query = $('search').value.trim().toLowerCase()
  const visible = runs.filter(r => r.label.toLowerCase().includes(query))
  if (!pinned) selected = visible[0]?.id
  const r = preview ? demo : visible.find(r => r.id === selected)
  $('count').textContent = visible.length
  $('demo').textContent = preview ? '返回实况' : '示例回放'
  const list = visible.map(x => '<button class="task '+(x.id===r?.id?'picked':'')+'" data-id="'+esc(x.id)+'"><b>'+esc(x.label)+'</b><small><span>'+esc(state(x))+' · '+x.count+' 条</span>'+date(x.updated)+'</small></button>').join('') || '<p>暂无匹配任务</p>'
  if ($('list').innerHTML !== list) $('list').innerHTML = list
  const key = JSON.stringify(r) ?? 'empty'
  if (key === rendered) return
  const same = previousId === r?.id
  const open = new Set([...$('feed').querySelectorAll('details[open]')].map(el=>el.id))
  rendered = key
  previousId = r?.id
  if (!r) {
    $('summary').textContent = pinned ? '当前未找到指定任务，正在等待同步。也可在左侧切换任务。' : '暂无可显示的任务。可以点「示例回放」查看完整协作过程。'
    $('feed').replaceChildren()
    return
  }
  const accepted = r.verdict
  const badge = r.status === 'COMPLETED'?'ok':r.status==='WAITING'?'':'warn'
  const info = [r.source, (r.missing?'可读 ':'')+r.items.length+' 条交互', accepted || '未见独立验收记录']
  if (r.profile) info.push(r.profile+' · Root '+r.rootRoute)
  if (r.criteria?.length) info.push(r.criteria.length+' 项验收条件')
  if (r.reviews != null) info.push(r.reviews+' 次监督决策')
  const eventStamp = value => Number.isFinite(value) && value > 0 && value <= Date.now()
    ? date(value)+' '+clock(value)+(Date.now()-value>=300000?'（观察偏旧）':'') : '时间未知'
  if (!preview) {
    info.push('Host 最后任务事件：'+eventStamp(r.lastHostEventAt))
    info.push(Number.isSafeInteger(r.rootTokens) && r.rootTokens >= 0
      ? 'DSH Root '+r.rootTokens.toLocaleString('en-US')+' tokens（含缓存） · 最新用量观察：'+eventStamp(r.rootUsageObservedAt)
      : 'Root 用量未知（不等于 0）')
  }
  const showChecks = same && $('summary').querySelector('#criteria[open]')
  $('summary').innerHTML = (preview ? '<div class="demo">示例回放 · 以下为虚构对话，不计入实际任务和用量。</div>':'')+
    '<div class="meta"><span class="badge '+badge+'">'+esc(state(r))+'</span>'+info.map(t=>'<span>'+esc(t)+'</span>').join('')+'</div><h1>'+esc(r.label)+'</h1>'+
    '<p class="note">'+(r.mode==='legacy'?'旧版历史，可能只有下发和交接。':'')+(r.historyUnavailable?'监督决策历史不完整。':'')+
    (r.missing?'另有 '+r.missing+' 条记录未展示。':'')+'点击消息查看摘要与验收条件。长文本已截取。</p>'
  if (r.criteria?.length) {
    $('summary').innerHTML += '<details class="checks" id="criteria"'+(showChecks?' open':'')+'><summary>查看任务规范 · 点击展开</summary><div class="body">'+
      r.criteria.map(c => '<div class="line"><span>'+esc(c.ref)+'</span><div>'+esc(c.text)+'<p class="note">Root 自报 · '+esc(c.claim)+'</p></div></div>').join('')+'</div></details>'
  }
  $('feed').innerHTML = r.items.map((x,i) => {
    const expanded = same ? open.has(x.id) : i === r.items.length-1
    return '<details id="'+esc(x.id)+'"'+(expanded?' open':'')+'><summary><span class="role '+esc(x.sender)+'">'+names[x.sender][0]+'</span>'+
      '<span class="route"><b class="from'+esc(x.sender)+'">'+names[x.sender]+' → '+names[x.receiver]+'</b><time>'+
      (preview?'第 '+(i+1)+' 步':date(x.time)+' '+clock(x.time))+'</time></span><b>'+esc(x.title)+'</b><span class="excerpt">'+esc(x.message)+'</span></summary>'+
      '<div class="body"><p>'+esc(x.message || '未提供公开摘要')+'</p>'+x.fields.map(([k,v])=>'<div class="line"><span>'+esc(k)+'</span><div>'+esc(v)+'</div></div>').join('')+'</div></details>'
  }).join('')
}
function notice(msg) {
  $('alert').hidden = !msg
  $('alert').textContent = msg
}
async function refresh() {
  if (refreshing || paused || document.hidden) return
  refreshing = true
  try {
    const response = await fetch('/api/runs',{headers:{'X-DSH-Board':'1'},signal:AbortSignal.timeout(20000)})
    if (!response.ok) throw Error()
    const data = await response.json()
    if (paused) return
    const primary = data[0]?.instance
    $('live').title = primary ? '主机标识 ' + primary : '此看板未提供主机标识，请核对项目入口'
    const issues = data.filter(s=>!s.online || s.partial)
    notice(issues.map(s=>s.name+(s.online?' · 部分任务暂时不可用':' · 已断开，已有记录可能过期')).join('　'))
    $('live').className = issues.length?'':'good'
    $('live').textContent = (issues.length?'同步异常 ':!primary?'未核对主机 ':'看板连接检查（不等于任务进展） ')+clock(Date.now())
    runs = data.flatMap(s=>s.runs).sort((a,b)=>b.updated-a.updated)
    draw()
  } catch {
    if (paused) return
    $('live').className = ''
    $('live').textContent = '连接异常'
    notice('面板连接中断，当前记录可能过期。正在重试。')
  } finally { refreshing = false }
}
$('list').onclick = e => {
  const button = e.target.closest('button')
  if (!button) return
  pinned = true
  selected = button.dataset.id
  history.replaceState(null,'','#run='+selected)
  preview = false
  draw()
}
$('search').oninput = () => { history.replaceState(null,'',location.pathname); pinned=false; preview=false; draw() }
$('demo').onclick = () => { preview=!preview; draw() }
$('pause').onclick = () => {
  paused = !paused
  $('pause').textContent = paused?'恢复刷新':'暂停刷新'
  $('live').className = ''
  $('live').textContent = paused?'已暂停':'同步中'
  if (!paused) refresh()
}
function tab(cost) {
  $('work').hidden = cost
  $('compare').hidden = !cost
  $('timeline').setAttribute('aria-pressed',String(!cost))
  $('cost').setAttribute('aria-pressed',String(cost))
}
$('timeline').onclick=()=>tab(false)
$('cost').onclick=()=>tab(true)

const inputs = ['solo','plan','review','final','redo','n','a','b']
const fmt = value => Number(value.toFixed(2)).toLocaleString('zh-CN',{maximumFractionDigits:2})
const saving = ratio => ratio===1?'持平':(ratio>1?'多耗 ':'节省 ')+fmt(Math.abs(1-ratio)*100)+'%'
function calculate() {
  const [solo,plan,review,final,redo,n,a,b] = inputs.map(id=>$(id).valueAsNumber)
  const split = $('split').checked
  $('parts').hidden = !split
  $('whole').hidden = split
  const total = split ? plan+review+final+redo : $('overall').valueAsNumber
  const out = $('out')
  if (!(solo>0) || !Number.isFinite(total) || total < 0 || (split && Math.min(plan,review,final,redo)<0)) {
    out.textContent='请填写 A、B 的全部 GPT 消耗，无消耗的项目填 0。'
    return
  }
  out.innerHTML='<b>'+saving(total/solo)+'</b><p>B 合计 '+fmt(total)+'，A 合计 '+fmt(solo)+'。</p>'
  if (split) out.innerHTML+='<p>其他成本固定时，过程审查'+
    (solo-plan-final-redo>0?'低于 '+fmt(solo-plan-final-redo)+' 才节省额度。':'即使为零也无法节省额度。')+'</p>'
  if (![n,a,b].every(Number.isSafeInteger) || n<=0 || a<0 || b<0 || a>n || b>n) {
    out.innerHTML+='<p>填写有效的任务数和通过数后，可比较验收通过率。</p>'
    return
  }
  out.innerHTML+='<h3>验收通过率</h3><p>A '+fmt(a/n*100)+'%　B '+fmt(b/n*100)+'%　差值 '+(b>a?'+':'')+fmt((b-a)/n*100)+' 个百分点</p>'+
    '<h3>每个通过任务的 GPT 成本</h3><p>'+(a && b?'A '+fmt(solo/a)+'　B '+fmt(total/b)+'　'+saving((total/b)/(solo/a)):'有组通过数为零，无法比较。')+'</p>'
}
function fill(values) {
  $('split').checked = values.length>0
  $('overall').value = ''
  inputs.forEach((id,i)=>$(id).value=values[i]??'')
  $('kind').textContent = values.length?'假设示例 · 非实测':'手动录入 · 仅本页可见'
  calculate()
}
$('sample').onclick=()=>fill([100,12,40,18,20,10,10,9])
$('clear').onclick=()=>fill([])
$('compare').oninput=()=>{ $('kind').textContent='手动或修改后的数据 · 非自动计量';calculate() }
calculate()
if (preview) draw()
refresh()
setInterval(refresh,3000)
document.addEventListener('visibilitychange',refresh)
