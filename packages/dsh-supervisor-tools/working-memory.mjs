import { projectGuidance } from './run-control-protocol.mjs'
import { usageSample, meteredCompactions, observedRoute } from './token-usage.mjs'

// Project only validated Root receipts. The event log is authoritative and
// the Markdown view is disposable. No tools, commands or notes are executed.
const fields = ['status', 'decision', 'evidence', 'attempts', 'files', 'verification', 'unknowns', 'nextStep', 'lesson']

export function normalizeNote(input) {
  const note = {}
  for (const key of fields) {
    const value = input?.[key]
    if (key === 'lesson' && value === undefined) continue
    if (typeof value !== 'string' || !value.trim() || value.length > 384 ||
        /[\u0000-\u001f\u007f]|dsh-supervised-task|completionToken|-----BEGIN .*PRIVATE KEY|Bearer\s+\S+|(?:password|api[_-]?key|token)\s*[:=]/i.test(value)) {
      throw new Error('Invalid memory field ' + key + ': use one concise line without credentials')
    }
    note[key] = value.trim()
  }
  if (Buffer.byteLength(JSON.stringify(note)) > 4096) throw new Error('Working summary exceeds 4096 bytes')
  return note
}

export function projectMemory(events, sessionId, runId, boundary) {
  const pending = new Map()
  const entries = []
  let conflicts = 0
  for (const event of events) {
    if (!Number.isSafeInteger(event.seq) || event.seq <= boundary) continue
    const data = event.data
    if (event.type === 'turn/end' || event.type === 'turn/start') pending.clear()
    if (event.type === 'tool/call' || event.type === 'tool/code-dispatch-start') {
      const native = event.type === 'tool/call'
      const id = native ? data?.callId : data?.subCallId
      if (typeof id !== 'string') continue
      pending.delete(id)
      if (data.name !== 'supervisor_memory_update') continue
      try {
        const args = native ? JSON.parse(data.arguments) : data.arguments
        if (args.sessionId === sessionId && args.runId === runId && Number.isSafeInteger(args.baseRevision)) {
          pending.set(id, { seq: event.seq, baseRevision: args.baseRevision, note: normalizeNote(args), native })
        }
      } catch { /* malformed calls never contribute */ }
      continue
    }
    const native = event.type === 'tool/result'
    if (!native && event.type !== 'tool/code-dispatch') continue
    const id = native ? data?.message?.source?.callId : data?.subCallId
    const call = pending.get(id)
    pending.delete(id)
    if (!call || call.native !== native || call.seq >= event.seq || data.error !== undefined) continue
    try {
      const block = native ? data.message.content.find(b => b.type === 'tool-result') : data
      if (block.isError !== false) continue
      const receipt = JSON.parse(block.content.find(b => b.type === 'text').text)
      if (receipt.accepted !== true || receipt.sessionId !== sessionId || receipt.runId !== runId
        || receipt.baseRevision !== call.baseRevision) continue
      if (call.baseRevision !== entries.length) { conflicts++; continue }
      entries.push({ revision: entries.length + 1, seq: event.seq, ...call.note })
    } catch { /* incomplete or failed result */ }
  }
  return { revision: entries.length, conflicts, entries }
}

export function renderMemory(runId, entry) {
  const lines = ['# WORKING_MEMORY', '', 'Run ' + runId, 'Source WORKER_REPORTED · no authority']
  if (!entry) return [...lines, '', 'No committed Root checkpoint.'].join('\n')
  lines.push('Revision ' + entry.revision + ' · event ' + entry.seq)
  for (const key of fields) if (entry[key] !== undefined) lines.push('', '## ' + key, '', '    ' + entry[key])
  return lines.join('\n')
}

// Deliberately exclude raw prompts, grants, recovery capsules and the completion
// credential. Failure evidence and older revisions remain available on demand.
export function resumeSummary(events, sessionId, runId, boundary) {
  const { revision, conflicts, entries } = projectMemory(events, sessionId, runId, boundary)
  const latest = entries.at(-1)
  if (!latest) return undefined
  const plan = projectGuidance(events, runId, boundary)
  const stale = plan.latest && plan.latest.seq > latest.seq
  return {
    source: 'WORKER_REPORTED', revision, conflicts, seq: latest.seq,
    status: latest.status, evidence: latest.evidence, verification: latest.verification,
    unknowns: latest.unknowns,
    ...(stale ? { checkpointBehindPlan: true, nextStep: 'Reconcile newer Codex guidance in view=task before resuming.' }
      : { nextStep: latest.nextStep }),
  }
}

// A bounded derivative of one admitted run. Expose only selected public
// fields; the raw packet also contains credentials and recovery internals.
export function taskRecord(packet, events, boundary, current) {
  const {sessionId, runId, sharedContext: shared, executionBrief: brief} = packet
  const plan = projectGuidance(events, runId, boundary)
  const entry = current.entries.at(-1)
  const checkpointBehindPlan = !!plan.latest && plan.latest.seq > (entry?.seq ?? boundary)
  const metered = meteredCompactions(events)
  const usage = new Map()
  for (const e of events) {
    if (e.seq <= boundary || (e.type === 'compaction/summary' && metered.has(e.data?.compactionId))) continue
    const sample = usageSample(e)
    if (sample) usage.set(sample.key, sample.buckets)
  }
  const tokens = usage.size ? [...usage.values()].reduce((n, v) => n + Object.values(v).reduce((sum,t) => sum+t,0),0) : undefined
  const clean = value => {
    const raw = String(value).replace(/[\x00-\x1f\x7f]/g,' ')
    const safe = packet.completionToken ? raw.replaceAll(packet.completionToken, '[redacted]') : raw
    return safe.replace(/(?:Bearer\s+|(?:[\w.-]*(?:token|password|secret|credential|api[_-]?key|authorization))["']?\s*[:=]\s*["']?)[^\s,]+|(?:sk-|ghp_|github_pat_)[\w-]{6,}|-----BEGIN .*PRIVATE KEY.*/gi,'[redacted]')
  }
  const lines = ['# TASK', '', 'Snapshot only. Codex supervises and accepts. DSH Root executes and reports. No authority.',
    '', '    Run ' + clean(runId) + ' / ' + clean(sessionId),
    '    Origin ' + clean(shared?.origin ?? 'legacy') + ' / ' + clean(packet.supervisionMode ?? 'unspecified') + ' / ' + clean(packet.writerMode),
    '    Root checkpoint ' + current.revision + ' / consumed plan ' + plan.revision,
    '    Root tokens observed ' + (tokens ?? 'unknown') + ' / tree limit ' + (packet.budget?.maxTokens ?? 'unspecified')]
  const p = packet.modelPlan
  if (p?.root && p.supervisorAdvice) {
    const a = p.supervisorAdvice
    const route = r => clean(r.requestedModel) + ' -> ' + clean(r.model) + ' / ' + clean(r.effort)
    lines.push('    Profile ' + clean(p.profile) + ' v' + clean(p.version) + ' / direct child cap ' + clean(p.maxChildren),
      '    Root ' + route(p.root) + ' / prepared headers ' + observedRoute(events,boundary,p).status + ' / backend version unknown',
      '    Worker ' + (p.worker ? route(p.worker) : 'disabled'),
      '    Codex advice only — planning ' + clean(a.planning) + ', exception ' + clean(a.exception)
        + ', critical ' + clean(a.critical) + ', acceptance ' + clean(a.acceptance))
    if (p.reason) lines.push('    Selection rationale ' + clean(p.reason))
  }
  if (checkpointBehindPlan) lines.push('', '**New guidance since the last checkpoint. Reconcile before following any previous next step.**')
  if (plan.conflicts || current.conflicts) lines.push('', '**Conflicting revisions. Check history before continuing.**')
  const omitted = []
  // Omit whole sections. Never shorten constraints into an apparent permission.
  function section(name, values) {
    if (!Array.isArray(values) || !values.length) return
    const block = '\n## ' + name + '\n\n' + values.map(v => '    ' + clean(v)).join('\n')
    if (Buffer.byteLength(lines.join('\n') + '\n' + block) > 15700) omitted.push(name)
    else lines.push(block)
  }
  if (plan.latest) section('Latest consumed Codex guidance', [plan.latest.message, plan.latest.nextStep])
  section('Latest Root report', entry
    ? fields.filter(k => entry[k] !== undefined).map(k => k + ' — ' + entry[k]) : ['No committed checkpoint.'])
  section('User need and deliverable', [shared?.rationale,packet.objective,brief?.deliverable].filter(Boolean))
  section('Scope and constraints', [...(packet.allowedScope ?? []), ...(packet.constraints ?? [])])
  section('Acceptance', packet.acceptanceCriteria)
  section('Verification', packet.verification)
  section('Escalate when', packet.escalationConditions)
  section('Integration', brief?.integration)
  if (Array.isArray(brief?.workstreams)) section('Work and checks', brief.workstreams.flatMap(w =>
    [w.id + ' — ' + w.outcome + (w.dependsOn?.length ? ' (after ' + w.dependsOn.join(', ') + ')' : ''),
      ...w.doneWhen.map((s,i) => w.id + '/' + i + ' ' + s)]))
  if (omitted.length) lines.push('', '**Omitted sections: ' + omitted.join(', ') + '. Reconcile the original contract before acting.**')
  return { sessionId, runId, revision: current.revision, conflicts: current.conflicts, planRevision: plan.revision,
    checkpointBehindPlan, omitted, markdown: lines.join('\n') }
}
