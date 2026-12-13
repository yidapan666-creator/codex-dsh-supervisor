// Project only validated Root receipts. The event log is authoritative and
// the Markdown view is disposable. No tools, commands or notes are executed.
const fields = ['status', 'decision', 'evidence', 'attempts', 'files', 'verification', 'unknowns', 'nextStep']

export function normalizeNote(input) {
  const note = {}
  for (const key of fields) {
    const value = input?.[key]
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
  for (const key of fields) lines.push('', '## ' + key, '', '    ' + entry[key])
  return lines.join('\n')
}

// Deliberately exclude raw prompts, grants, recovery capsules and the completion
// credential. Failure evidence and older revisions remain available on demand.
export function resumeSummary(events, sessionId, runId, boundary) {
  const { revision, conflicts, entries } = projectMemory(events, sessionId, runId, boundary)
  const latest = entries.at(-1)
  if (!latest) return undefined
  return {
    source: 'WORKER_REPORTED', revision, conflicts, seq: latest.seq,
    status: latest.status, evidence: latest.evidence, verification: latest.verification,
    unknowns: latest.unknowns, nextStep: latest.nextStep,
  }
}
