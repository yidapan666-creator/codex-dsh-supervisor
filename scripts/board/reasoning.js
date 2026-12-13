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
let profile
function render() {
  if (!profile) return
  const count=Number($('limit').value)
  const reason=$('reason').value.trim()
  const supervisor=Object.fromEntries(Object.keys(stageNames).map(k=>[k,$(k).value]))
  const reasoning={profile,supervisor}
  let pro=false
  for(const key of Object.keys(roles)) {
    const disabled=key==='worker' && !count
    const model=$(key+'Model'), effort=$(key+'Effort')
    model.disabled=effort.disabled=disabled
    if(disabled) continue
    if(model.value==='deepseek-v4-pro') pro=true
    reasoning[key]={model:model.value,effort:effort.value}
  }
  if(reason) reasoning.reason=reason
  $('copy').disabled=pro && !reason
  $('status').textContent=$('copy').disabled ? '请先填写使用 Pro 的原因。' : '已生成参数，尚未调用模型。'
  $('payload').textContent=$('copy').disabled ? '' :
    JSON.stringify({supervisionMode:'reviewed',reasoning,authority:{maxDirectChildren:count}},null,2)
}
function activate(name,p) {
  profile=name
  for(const button of $('profiles').children) button.setAttribute('aria-pressed',String(button.value===name))
  for(const key of Object.keys(stageNames)) $(key).value=p.supervisor[key]
  for(const key of Object.keys(roles)) {
    $(key+'Model').value=p[key].model
    $(key+'Effort').value=p[key].effort
  }
  $('limit').replaceChildren()
  for(let i=0;i<=p.maxChildren;i++) $('limit').add(new Option(String(i),String(i)))
  $('limit').value=String(p.maxChildren)
  $('reason').value=''
  render()
}
document.querySelector('main').addEventListener('input',render)
$('copy').onclick=async()=>{
  try {
    await navigator.clipboard.writeText($('payload').textContent)
    $('status').textContent='已复制。可粘贴到任务说明中。'
  } catch { $('status').textContent='浏览器无法复制，请选中下方参数手动复制。' }
}
fetch('/policy.json').then(r=>r.json()).then(policy=>{
  for(const [name,p] of Object.entries(policy.profiles)) {
    const button=document.createElement('button')
    const detail=document.createElement('small')
    button.value=name
    detail.textContent=(p.root.model.endsWith('pro')?'Pro':'Flash')+' · '+p.root.effort+' · '+p.maxChildren+' 子任务'
    button.append(names[name],detail)
    button.onclick=()=>activate(name,p)
    $('profiles').append(button)
  }
  activate(policy.defaultProfile,policy.profiles[policy.defaultProfile])
}).catch(()=>{ $('status').textContent='预设加载失败，请检查本地构建。' })
