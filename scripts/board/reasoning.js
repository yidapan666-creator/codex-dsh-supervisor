'use strict'
const $ = id=>document.getElementById(id)
const stageNames = {planning:'需求与派发',exception:'普通异常',critical:'关键决策',acceptance:'独立验收'}
const names = {economy:'节约',balanced:'均衡',engineering:'工程',critical:'关键任务'}
const roles = {root:'Root',worker:'子任务'}
function select(parent,id,label,values) {
  const line=document.createElement('label')
  const field=document.createElement('select')
  field.id=id
  for(const value of values) field.add(new Option(value,value))
  line.append(label,field)
  $(parent).append(line)
}
for(const [key,title] of Object.entries(stageNames)) select('stages',key,title,['low','medium','high','xhigh'])
for(const [role,title] of Object.entries(roles)) {
  select('routes',role+'Model',title+' 模型',['deepseek-flash','deepseek-v4-pro'])
  select('routes',role+'Effort',title+' 推理',['off','low','high','max'])
}
let profile, policy, revision, busy=false
const headers={'X-DSH-Board':'1'}
function render(message) {
  if (!profile) return
  const hasWorkers=Number($('limit').value)>0
  $('workerEffort').disabled=$('workerModel').disabled=!hasWorkers
  const pro=$('rootModel').value==='deepseek-v4-pro' || (hasWorkers && $('workerModel').value==='deepseek-v4-pro')
  const invalidBudget=!$('budget').validity.valid ||
    ($('budget').value && !Number.isSafeInteger($('budget').valueAsNumber))
  const error=invalidBudget ? '请输入正整数 token 上限，或留空。'
    : pro && !$('reason').value.trim() ? '请填写使用 Pro 的原因。' : ''
  $('save').disabled=busy || !!error
  $('reset').disabled=busy
  $('status').textContent=message || error || '偏好已修改，尚未保存。'
}
function collect() {
  const maxDirectChildren=Number($('limit').value)
  const reasoning={profile,supervisor:Object.fromEntries(Object.keys(stageNames).map(k=>[k,$(k).value]))}
  for(const key of Object.keys(roles)) {
    if (key==='worker' && !maxDirectChildren) continue
    reasoning[key]={model:$(key+'Model').value,effort:$(key+'Effort').value}
  }
  const reason=$('reason').value.trim()
  if(reason) reasoning.reason=reason
  const maxTokens=$('budget').valueAsNumber
  return {reasoning,maxDirectChildren,...(maxTokens ? {maxTokens} : {})}
}
function activate(name,saved) {
  profile=name
  const p=policy.profiles[name]
  const overrides=saved?.reasoning
  for(const button of $('profiles').children) button.setAttribute('aria-pressed',String(button.value===name))
  for(const key of Object.keys(stageNames)) $(key).value=overrides?.supervisor?.[key] ?? p.supervisor[key]
  for(const key of Object.keys(roles)) {
    $(key+'Model').value=(overrides?.[key]?.model ?? p[key].model).replace('deepseek-v4-flash','deepseek-flash')
    $(key+'Effort').value=overrides?.[key]?.effort ?? p[key].effort
  }
  $('limit').replaceChildren()
  for(let i=0;i<=p.maxChildren;i++) $('limit').add(new Option(String(i),String(i)))
  $('limit').value=String(saved?.maxDirectChildren ?? p.maxChildren)
  $('reason').value=overrides?.reason ?? ''
  render()
}
function load(data,message) {
  revision=data.revision
  $('budget').value=data.saved?.maxTokens ?? ''
  activate(data.saved?.reasoning.profile ?? policy.defaultProfile,data.saved)
  render(message ?? (data.saved ? '已读取保存的偏好。' : '当前使用系统默认设置。'))
}
async function save(value) {
  if (!revision || busy) return
  busy=true
  render('正在保存…')
  const main=document.querySelector('main')
  main.inert=true
  try {
    const res=await fetch('/api/preferences',{method:'PUT',headers:{...headers,'Content-Type':'application/json','If-Match':revision},
      body:JSON.stringify(value)})
    if (res.status===409) throw Error('另一个页面已修改偏好。请刷新后再编辑。')
    if (res.status===400) throw Error('保存失败，请检查档位、预算及选择依据是否包含敏感信息。')
    if (!res.ok) throw Error()
    const data=await res.json()
    busy=false
    load(data,value ? '偏好已保存。回到 ChatGPT 对话即可派发新任务。' : '已恢复默认设置。')
  } catch (e) {
    busy=false
    render(e.message || '未能确认偏好已保存，请刷新页面核对。')
  } finally { main.inert=false }
}
document.querySelector('main').addEventListener('input',()=>render())
$('save').onclick=()=>save(collect())
$('reset').onclick=()=>save(null)
Promise.all(['/policy.json','/api/preferences'].map(url=>fetch(url,{headers}).then(r=>{
  if (!r.ok) throw Error()
  return r.json()
}))).then(([p,data])=>{
  policy=p
  for(const [name,preset] of Object.entries(policy.profiles)) {
    const button=document.createElement('button')
    const detail=document.createElement('small')
    button.value=name
    detail.textContent=(preset.root.model.endsWith('pro')?'Pro':'Flash')+' · '+preset.root.effort+' · '+preset.maxChildren+' 子任务'
    button.append(names[name],detail)
    button.onclick=()=>activate(name)
    $('profiles').append(button)
  }
  load(data)
}).catch(()=>{ $('status').textContent='偏好加载失败。请核对看板版本和本机连接。' })
