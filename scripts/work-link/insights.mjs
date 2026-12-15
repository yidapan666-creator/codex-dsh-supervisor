import { taskPacketEntries } from '../../packages/mcp-server/dist/fold.js'
import { projectMemory } from '../../packages/dsh-supervisor-tools/working-memory.mjs'
import { digest } from './link.mjs'
import { admitArtifacts } from '../../packages/dsh-supervisor-tools/dist/artifacts.js'

// CNY per million tokens, off-peak and peak range, 2026-12-15.
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
const rates={flash:[1,0.02,4],pro:[4.5,0.15,13.5]}
export function price(model,b,sessions){
  if(!b||!rates[model]||b.cacheWriteTokens||sessions!==1)return null
  const [input,hit,out]=rates[model]
  const cost=(b.uncachedInputTokens*input+b.cacheReadTokens*hit+b.outputTokens*out)/1e6
  return [cost,2*cost]
}

export function recommend(objective){
  const complex=/跨模块|跨项目|重构|迁移|部署|多文件|refactor|migrat|multi.file/i.test(objective)
  const simple=!complex&&objective.length<150&&/只读|核对|校对|列出|摘要|read.only|summari[sz]e/i.test(objective)
  const profile=complex?'engineering':simple?'economy':'balanced'
  return {profile,model:'deepseek-flash',reason:complex?'多项依赖，分阶段验证':simple?'短任务，优先单个执行者':'常规工作，先用均衡档',
    advisoryOnly:true,proRequiresExplicitReason:true}
}
// Only downgrade an unconfigured, short inspection. Never promote a plan,
// change a saved choice or override an explicit child/model requirement.
export function route(input,saved,previous) {
  if(previous?.autoEconomy)return {...input,reasoning:{profile:'economy'}}
  if(previous||saved||input.reasoning||input.provider||input.model||input.reasoningEffort||
    input.parentRunId||input.authority?.maxDirectChildren||input.maxDirectChildren||
    input.executionBrief?.workstreams?.length>1||input.tokenBudget?.maxTokens>100000||
    input.writerMode==='writer')return input
  return recommend(input.objective).profile==='economy'?{...input,reasoning:{profile:'economy'}}:input
}

export function runFacts(s,e){
  const boundary=taskPacketEntries(s.events).find(({packet:p})=>p.sessionId===e.sessionId&&p.runId===e.runId&&p.requestId===e.requestId)
  if(!boundary)return
  const own=s.events.filter(x=>x.seq>boundary.seq&&x.seq<=e.asOfSeq)
  const headers=own.filter(x=>x.type==='request/header').map(x=>x.data?.header?.config)
  const models=new Set(headers.map(h=>h?.provider!=='deepseek-official'?null:
    ['deepseek-v4-flash','deepseek-flash'].includes(h.model)?'flash':h.model==='deepseek-v4-pro'?'pro':null))
  const actions={'step/end':'步骤结束','tool/call':'调用工具','tool/result':'工具返回','assistant/message':'模型输出','turn/end':'本轮结束','turn/start':'开始执行'}
  const event=own.findLast(x=>Object.hasOwn(actions,x.type))
  const memory=projectMemory(own,e.sessionId,e.runId,boundary.seq)
  const lesson=memory.entries.at(-1)?.lesson
  return {model:models.size===1?[...models][0]:null,lastAction:event&&actions[event.type],
    actionAt:event?.time,steps:own.filter(x=>x.type==='step/end').length,tools:own.filter(x=>x.type==='tool/call').length,
    mode:boundary.packet.supervisionMode,lesson:lesson?{revision:memory.revision,hash:digest(lesson).slice(0,16),conflicts:memory.conflicts}:undefined,
    review:e.executionAuthority?.independentReview?.verdict,paused:e.executionAuthority?.status==='PAUSED'}
}

export function describe(r,now=Date.now()){
  const delay=now-(r.heartbeat??r.started)
  const monitor=r.closed?'已结算':!r.run?'待核实准入':!r.managed?'历史任务':r.monitorFailures?'失联重试中':delay>50000?'心跳过期':'监控中'
  const state={
    APPROVAL_REQUIRED:['等待审批','核对请求的操作及权限范围'],QUESTION_REQUIRED:['等待答复','回答执行端的问题'],
    SUPERVISOR_REQUIRED:['等待监管','GPT 复核当前证据及授权'],ESCALATION_REQUIRED:['需要介入','查阅升级原因并核对现场'],
    DECLINED:['未启动','预留已释放，修正原因后用新请求编号'],
    UNCERTAIN:['准入结果未知','按原请求编号核对，禁止重复派发'],RESERVED:['准入待核对','查询原回执'],
    REQUEST_REJECTED:['预算不足','核对下次输入大小，缩短上下文'],FAILED:['运行失败','检查失败回执并核对已产生的改动'],
    COMPLETED:r.review==='ACCEPTED'?['独立验收通过','保留原件及回退点']:r.review==='REJECTED'?['验收未通过','按原任务编号返工']:['已交接','GPT 独立验收原件和反例']
  }
  const [blocker,next]=!r.closed&&r.monitorFailures?['监控失联','正在自动重连，保留预留']:!r.closed&&r.paused?
    ['已暂停新执行','核对现有影响后决定是否恢复']:state[r.status]??(r.worker==='IDLE'?['等待执行','核对关联子任务或授权']:['正在执行','等待下一项可验证进展'])
  const span=((r.actionAt??0)-r.started)/60000
  const speed=span>0&&r.used?Math.round(r.used/span):null
  return {monitor,blocker,next,tokensPerMinute:speed,minutesUntilLimit:!r.closed&&speed?Math.ceil((r.limit-r.used)/speed):null,
    cnyRange:price(r.model,r.buckets,r.sessions)}
}

export async function checkDelivery(o,cwd){
  const review=o.finalReview
  const checks=o.verification??[]
  const failed=checks.filter(x=>x.outcome==='failed').length
  const met=review?.criteria.filter(x=>x.status==='met').length??0
  const missing=review?.omitted?.criteria??0
  const total=(review?.criteria.length??0)+missing
  let valid=!o.handoffTruncated
  try{
    const files=await admitArtifacts(cwd,(o.artifacts??[]).map(f=>f.path))
    valid=valid&&files.every((f,i)=>f.bytes===o.artifacts[i].bytes&&f.sha256===o.artifacts[i].sha256)
  }catch{valid=false}
  return {met,total,coverage:total?Math.floor(100*met/total):null,claimsPassed:checks.filter(x=>x.outcome==='passed').length,
    failed,artifacts:o.artifacts?.length??0,filesValid:valid,
    blocked:!valid||!!failed||!!review?.negativeEvidence?.length||!!review?.omitted?.negativeEvidence||met!==total||o.acceptanceStatus==='FAILED'}
}
