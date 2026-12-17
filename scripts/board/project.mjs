import { createHash } from 'node:crypto'
import { acceptedSupervisorProgressRecords, deriveObservation, parseTaskPacket, taskBoundarySeq } from '../../packages/mcp-server/dist/fold.js'
import { meteredCompactions, usageSample, observedRoute } from '../../packages/dsh-supervisor-tools/token-usage.mjs'
import { projectGuidance } from '../../packages/dsh-supervisor-tools/run-control-protocol.mjs'

const actions = {
  grant: '批准阶段执行', renew: '续期并确认目标', pause: '暂停执行', revise: '要求调整方案',
  record_review: '记录独立验收', review_requested: '提交方案审查', review_approved: '方案通过审查',
  review_rejected: '退回方案', authority_invalidated: '执行授权失效', effect_scope_rejected: '操作超出授权',
}
const owner = { SUPERVISOR_DECLARATION: 'codex', WORKER_REQUEST: 'root', HOST_ENFORCEMENT: 'gate', REVIEW_CHANNEL_DECLARATION: 'review' }
const target = { codex: 'root', root: 'codex', gate: 'both', review: 'root' }
const phases = { investigating: '调查进展', implementing: '实施进展', verifying: '验证进展', recovering: '恢复进展' }
const clip = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s
const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 20)

// This is an allowlist of public exchanges. Never serialize Host records,
// tool inputs/results, session headers, private assessments or request tokens.
export function projectRun(snapshot, row, history = row.executionAuthority?.decisionHistory) {
  const packet = parseTaskPacket(snapshot.events)
  const boundary = taskBoundarySeq(snapshot.events)
  if (packet?.schemaVersion !== 2 || packet.runId !== row.runId || packet.sessionId !== row.sessionId ||
      boundary === undefined || snapshot.events.at(-1)?.seq !== row.asOfSeq) return null
  const events = snapshot.events.filter(e => e.seq >= boundary)
  const times = new Map(events.map(e => [e.seq, e.time]))
  const clean = (value, n = 384) => {
    if (typeof value !== 'string') return ''
    const s = value.replaceAll(packet.completionToken, '〔已隐藏〕')
      .replace(/(?:https?:\/\/|file:\/\/|\/(?:Users|home|private|var|tmp)\/)[^\s]+/gi, '〔地址〕')
      .replace(/(?:Bearer\s+|(?:[\w.-]*(?:token|password|secret|credential|api[_-]?key|authorization))["']?\s*[:=]\s*["']?)[^\s,]+|(?:sk-|ghp_|github_pat_)[\w-]{6,}|[\w-]{36,}/gi, '〔已隐藏〕')
      .replace(/\s+/g, ' ').trim()
    return clip(s, n)
  }
  const items = []
  function emit(id, sender, title, seq, message, fields = [], time = times.get(seq), receiver = target[sender]) {
    const details = fields.map(([key, s]) => [key, clean(s)]).filter(([, v]) => v)
    items.push({ id, sender, receiver, title, seq, time: Number.isFinite(time) ? time : null, message: clean(message, 560), fields: details })
  }
  const plan = packet.modelPlan
  const routing = []
  if (plan) {
    const advice = plan.supervisorAdvice
    const route = r => (r.requestedModel === r.model ? r.model : r.requestedModel+' → '+r.model)+' · '+r.effort
    const observed = observedRoute(events,boundary,plan)
    routing.push(['策略',plan.profile+' · v'+plan.version+' · 直属子任务上限 '+plan.maxChildren],
      ['Root 路由',route(plan.root)], ['子任务路由',plan.worker ? route(plan.worker) : '关闭'],
      ['Root 请求配置', {matched:'与计划一致',mismatch:'发现不一致',unobserved:'暂无记录'}[observed.status]+' · 服务端实际版本未知'],
      ['GPT 建议档位','派发 '+advice.planning+' · 普通异常 '+advice.exception+' · 重大风险 '+advice.critical+' · 验收 '+advice.acceptance+'。实际档位由客户端控制。'],
      ['选择依据',plan.reason])
  }
  emit('task', 'codex', packet.sharedContext?.origin === 'RECOVERY_CONTINUATION' ? '恢复任务' : '下发任务', boundary, packet.objective,
    [['任务背景', packet.sharedContext?.rationale], ...routing, ['验收条件', packet.acceptanceCriteria?.slice(0, 3).join(' · ')]])
  const progress = acceptedSupervisorProgressRecords(events, packet)
  for (const { seq, progress: p } of progress) {
    emit('p'+seq, 'root', p.decision || p.needsSupervisor ? '请示下一步' : phases[p.phase] || '报告进度', seq,
      p.decision?.request ?? p.milestone, [['建议', p.decision?.recommendation], ['下一步', p.nextAction], ['风险', p.risk]])
  }

  const proposals = new Map()
  const calls = new Map()
  const samples = new Map()
  let rootUsageObservedAt = null
  const metered = meteredCompactions(events)
  const guidanceEvents = []
  for (const e of events) {
    const data = e.data
    if (e.type === 'tool/call' && data?.name === 'supervisor_review' && typeof data.callId === 'string') {
      let args
      try { args = JSON.parse(data.arguments) } catch { continue }
      if (args?.sessionId !== packet.sessionId || args.runId !== packet.runId || calls.has(data.callId)) continue
      const key = 'dsh-review:' + createHash('sha256').update(packet.runId + ':' + data.callId).digest('hex').slice(0, 24)
      const item = { proposal: args.proposal, seq: e.seq }
      proposals.set(key, item)
      calls.set(data.callId, item)
    }
    if (e.type === 'tool/result') {
      const call = calls.get(data?.message?.source?.callId)
      const part = data?.message?.content?.[0]
      if (call && !call.answer && part?.type === 'tool-result' && part.isError !== true) {
        let answer
        try { answer = JSON.parse(part.content?.[0]?.text) } catch { continue }
        if (answer?.sessionId === packet.sessionId && answer.runId === packet.runId && typeof answer.approved === 'boolean') {
          call.answer = { approved: answer.approved, feedback: answer.feedback, seq: e.seq }
        }
      }
    }
    const sample = usageSample(e)
    if (sample && !(e.type === 'compaction/summary' && metered.has(e.data.compactionId))) {
      samples.set(sample.key, sample.buckets)
      rootUsageObservedAt = Number.isFinite(e.time) ? e.time : null
    }
    if (e.type !== 'user/message' || e.seq <= boundary) continue
    const content = e.data?.content ?? e.data?.message?.content
    if (!Array.isArray(content) || !content[0]?.text?.startsWith?.('DSH plan guidance v1')) continue
    guidanceEvents.push(e)
    const view = projectGuidance(guidanceEvents, packet.runId, boundary)
    if (view.latest?.seq === e.seq) emit('g'+e.seq, 'codex', '修订计划 · v'+view.revision, e.seq, view.latest.message,
      [['下一步', view.latest.nextStep], ['送达状态', 'Root 已收到，尚需验证是否执行。']])
  }
  for (const decision of history?.entries ?? []) {
    const sender = owner[decision.source]
    if (!sender || !actions[decision.action]) continue
    const call = proposals.get(decision.after?.review?.id ?? decision.before?.review?.id)
    const proposal = decision.action === 'review_requested' && call?.proposal
    const feedback = decision.action === 'review_rejected' && call?.answer?.approved === false && call.answer.feedback
    const seq = decision.asOfSeq ?? decision.judgment?.asOfSeq
    const verdict = decision.verdict === 'ACCEPTED' ? '验收通过' : decision.verdict === 'REJECTED' ? '验收退回' : ''
    emit('d'+decision.generation, sender, actions[decision.action], seq,
      proposal || feedback || decision.judgment?.nextExpected || verdict || actions[decision.action],
      [['验收项', decision.judgment && decision.judgment.workstreamId + ' · ' + (decision.judgment.doneWhenIndex + 1)],
        ['决策版本', String(decision.generation)]], decision.recordedAt)
  }
  // Pre-lease sessions lack durable decisions. Require a matching response.
  if (!packet.executionReviewContract && !history?.entries?.length) {
    for (const call of calls.values()) {
      if (!call.answer) continue
      emit('q'+call.seq, 'root', actions.review_requested, call.seq, call.proposal)
      emit('a'+call.answer.seq, 'review', call.answer.approved ? actions.review_approved : actions.review_rejected,
        call.answer.seq, call.answer.feedback)
    }
  }
  const obs = deriveObservation(snapshot)
  if (obs.handoffSeq !== undefined) {
    emit('h'+obs.handoffSeq, 'root', '提交交接', obs.handoffSeq, obs.summary,
      [['验证记录', obs.verification?.length ? obs.verification.map(v => ({ passed: '通过', failed: '失败', not_run: '未运行' })[v.outcome]).join(' · ') : '未记录'],
       ['说明', '交接内容由 Root 报告，独立验收另行记录。']])
  }
  items.sort((a,b) => (a.time ?? 0) - (b.time ?? 0) ||
    (a.id.startsWith('d') && b.id.startsWith('d') ? Number(a.id.slice(1))-Number(b.id.slice(1)) : (a.seq ?? 0) - (b.seq ?? 0)))
  const claims = new Map()
  for (const report of [...progress.map(p => p.progress.reviewEvidence), obs.finalReview]) {
    for (const claim of report?.criteria ?? []) {
      claims.set(claim.workstreamId + '/' + claim.doneWhenIndex, claim.status)
    }
  }
  const criteria = (packet.executionBrief?.workstreams ?? []).flatMap(w => w.doneWhen.map((condition, i) => {
    const ref = w.id + '/' + i
    const label = {met:'已满足',unmet:'未满足',unknown:'待确认'}[claims.get(ref)] ?? '尚未报告'
    return {ref, text:clean(condition,512), claim:label}
  }))
  // WAITING is the supervisor's instruction. The Root can still be working.
  const status = row.status
  const executing = status === 'WAITING' && row.stage === 'running' && row.workerState === 'RUNNING'
    && !['AWAITING_GRANT','AWAITING_REVIEW','PAUSED','EXPIRED','RESTARTED'].includes(row.executionAuthority?.status)
  const total = [...samples.values()].reduce((s,v) => s + Object.values(v).reduce((a,b) => a+b, 0), 0)
  const reviews = items.filter(x => x.id.startsWith('d') && x.sender === 'codex').length
  const limited = (history?.droppedCount ?? 0) + (history?.remainingCount ?? 0) + (history?.startedAfterGeneration ?? 0)
  return {
    id: hash(row.hostInstanceId + ':' + row.runId), label: clean(packet.objective, 80),
    ...(plan ? {profile:plan.profile, rootRoute:plan.root.model+' · '+plan.root.effort} : {}),
    criteria, status, executing, mode: packet.supervisionMode ?? 'legacy', updated: Math.max(events.at(-1)?.time ?? 0, items.at(-1)?.time ?? 0),
    verdict: items.findLast(i => i.title === actions.record_review && i.sender === 'codex')?.message ?? null,
    // Use the event times from the accepted Host snapshot, never the poll clock.
    lastHostEventAt: Number.isFinite(events.at(-1)?.time) ? events.at(-1).time : null,
    rootUsageObservedAt,
    reviews: history?.recording === 'RECORDED' ? reviews : null, rootTokens: samples.size ? total : null,
    missing: limited + Math.max(0, items.length - 100), historyUnavailable: !!row.executionAuthorityWarning || history?.recording === 'NOT_RECORDED' || (!!packet.executionReviewContract && !history),
    count: items.length, items: items.length <= 100 ? items : [items[0], ...items.slice(-99)],
  }
}
