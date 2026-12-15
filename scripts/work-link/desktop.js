const el = id => document.getElementById(id)
const messages = {
  offline:'连接中断，记录可能已过期', empty:'尚未收到派发回执', mismatch:'主机不匹配，未关联任务',
  missing:'本次运行不在看板快照中', ambiguous:'任务标识重复，已停止显示', partial:'主机数据不完整',
  invalid:'任务链接无效，请核对回执',
}
const labels = {WAITING:'等待中',COMPLETED:'运行完成',FAILED:'运行失败',QUESTION_REQUIRED:'待答复',
  APPROVAL_REQUIRED:'待批准',ESCALATION_REQUIRED:'需升级处理',SUPERVISOR_REQUIRED:'待监督'}
let active, shown, timer
const timestamp = ms => new Date(ms).toLocaleTimeString('zh-CN',{hour12:false})
function reset(reason) {
  shown = null
  el('live').hidden=true
  el('state').textContent = '未同步'
  el('title').textContent = messages[reason] || messages.offline
  el('hint').textContent = '不会按标题切换到其他任务，也不会重新派发。'
  el('ids').textContent = ''
  el('review').textContent = ''
  el('events').replaceChildren()
  el('details').hidden = true
  el('pin').disabled = true
}
function show({run,pin},detail) {
  const handoff=run.verdict==='ACCEPTED'
  const reasons={
    WAITING:['执行端','等待进展或子任务收敛'],
    APPROVAL_REQUIRED:['等待授权','核对操作范围和审批请求'],
    QUESTION_REQUIRED:['等待答复','查看执行端的问题'],
    SUPERVISOR_REQUIRED:['等待 GPT 复核','核对阶段成果及执行权限'],
    ESCALATION_REQUIRED:['需要监管介入','检查预算、失败回执和待决事项'],
    FAILED:['执行中止','检查最后一条回执和已产生的改动'],
    COMPLETED:handoff?['已独立验收','核对交付原件']:['已交接','核对独立验收结论及交付原件']
  }
  const [owner,next]=reasons[run.status]??['正在观察','等待 Host 确认']
  el('live').hidden=false
  el('owner').textContent=owner
  el('next').textContent=next
  const last=run.items.at(-1)
  const seconds=last?.time?Math.max(0,Math.round((Date.now()-last.time)/1000)):null
  el('fresh').textContent=seconds===null?'':(seconds<60?seconds+' 秒前':seconds<3600?Math.floor(seconds/60)+' 分钟前':new Date(last.time).toLocaleString('zh-CN'))
  el('meter').textContent=[last?.title,Number.isFinite(detail?.rootTokens)?'Root '+detail.rootTokens.toLocaleString()+' tokens（含缓存）':'',detail?.mode==='reviewed'?'监管模式':detail?.mode==='delegated'?'委派模式':''].filter(Boolean).join(' · ')

  shown = pin
  el('state').textContent = run.executing ? '执行中' : labels[run.status] ?? run.status
  el('title').textContent = run.label
  el('ids').textContent = 'Host '+pin.instance+' · Run '+pin.key
  el('hint').textContent = run.missing ? '另有 '+run.missing+' 条记录未展示。' : ''
  el('review').textContent = run.verdict || '尚无独立验收结论'
  el('details').href = '/#run='+pin.key
  el('details').hidden = false
  el('pin').disabled = Boolean(location.hash)
  const rows = [...run.items].reverse().map(item=>{
    const row = document.createElement('li')
    const when = document.createElement('time')
    when.textContent = item.time ? timestamp(item.time) : ''
    const title = document.createElement('strong')
    title.textContent = item.title
    const text = document.createElement('p')
    text.textContent = item.message
    row.append(when,title,text)
    return row
  })
  el('events').replaceChildren(...rows)
}
async function refresh() {
  if(!globalThis.document)return
  clearTimeout(timer)
  active?.abort()
  const request = active = new AbortController()
  const hash = location.hash
  const pin = /^#([a-f0-9]{16})\.([a-f0-9]{20})$/.exec(hash)
  el('follow').disabled = !hash
  if (hash && !pin) return reset('invalid')
  const endpoint = '/api/desktop'+(pin ? '?host='+pin[1]+'&run='+pin[2] : '')
  const deadline = setTimeout(()=>request.abort(),14000)
  try {
    const response = await fetch(endpoint,{headers:{'X-DSH-Board':'1'},signal:request.signal})
    if (!response.ok) throw Error()
    const data = await response.json()
    if (!globalThis.document || request!==active || hash!==location.hash) return
    if (data.state!=='linked') reset(data.state)
    else if (data.pin.instance!==data.instance || (pin && (data.pin.instance!==pin[1] || data.pin.key!==pin[2]))) reset('mismatch')
    else {
      show(data)
      // Existing boards serve static assets live. Use their read-only projection
      // and match both the Host fingerprint and exact board key.
      try {
        const response=await fetch('/api/runs',{headers:{'X-DSH-Board':'1'},signal:request.signal})
        const list=await response.json()
        const h=list.find(h=>h.online&&!h.partial&&h.instance===data.pin.instance)
        const row=h?.runs?.find(r=>r.id===data.pin.key)
        if(globalThis.document&&row&&request===active&&hash===location.hash&&row.status===data.run.status)show(data,row)
      }catch{}
    }
    if(!globalThis.document||request!==active)return
    el('clock').textContent = timestamp(Date.now())
  } catch {
    if (globalThis.document&&request===active) reset('offline')
  } finally {
    clearTimeout(deadline)
    if (globalThis.document&&request===active) timer = setTimeout(refresh,2500)
  }
}
el('follow').onclick = ()=>{ location.hash='' }
el('pin').onclick = ()=>{ if(shown) location.hash=shown.instance+'.'+shown.key }
window.addEventListener('hashchange',()=>{reset('empty');refresh()})
document.addEventListener('visibilitychange',()=>{if(!document.hidden) refresh()})
refresh()
