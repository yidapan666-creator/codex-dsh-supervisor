import { createHash } from 'node:crypto'
import { reviewEvidenceError, type ReviewEvidence, type ReviewIssueUpdate } from './review-evidence.js'

export interface ReviewIssue extends Omit<ReviewIssueUpdate, 'expectedRevision'> { revision: number; openedAtSeq: number; updatedAtSeq: number }
export interface ReviewIssueLedger {
  schemaVersion: 2
  source: 'HOST_DURABLE_PROGRESS'
  openCount: number
  entries: ReviewIssue[]
  omitted: number
  invalidRecords: number
  lastChangedSeq: number
  nextCursor?: string
}
/** Reconstructed from accepted native results; omission is never a close operation. */
export class ReviewIssues {
  readonly issues = new Map<string, ReviewIssue>()
  invalidRecords = 0
  lastChangedSeq = 0
  apply(evidence: ReviewEvidence, seq: number, legacy = false): void {
    const updates: ReviewIssueUpdate[] = [...evidence.issueUpdates ?? []]
    const explicit = new Set(updates.filter(i => i.status === 'open').map(i => i.summary))
    for (const summary of evidence.negativeEvidence) {
      if (explicit.has(summary)) continue
      const existing = [...this.issues.values()].find(i => i.summary === summary)
      updates.unshift({ id: existing?.id ?? `NEG-${createHash('sha256').update(summary).digest('hex').slice(0, 24).toUpperCase()}`, status: 'open', summary, evidence: summary })
    }
    for (const claim of evidence.criteria.filter(c => c.status !== 'met')) {
      updates.unshift({ id: `CRIT-${claim.workstreamId}-${claim.doneWhenIndex}`, status: 'open', summary: `${claim.workstreamId} doneWhen[${claim.doneWhenIndex}] ${claim.status}`, evidence: claim.evidence })
    }
    if (evidence.omitted.negativeEvidence > 0) updates.unshift({ id: 'OMITTED-NEGATIVE', status: 'open', summary: 'Negative evidence was omitted.', evidence: `${evidence.omitted.negativeEvidence} negative items omitted; reconcile explicitly.` })
    const next = new Map(this.issues)
    let changed = false
    for (const update of updates) {
      const previous = next.get(update.id)
      if (update.status === 'resolved' && previous === undefined) throw new Error(`Cannot resolve unknown review issue ${update.id}`)
      // A still-reported failure cannot be closed in the same update.
      if (update.status === 'resolved' && updates.some(other => other.id === update.id && other.status === 'open')) throw new Error(`Conflicting review issue ${update.id}`)
      if (update.status === 'resolved' && (update.expectedRevision !== previous!.revision || (!legacy && previous!.status !== 'open'))) throw new Error(`Stale review issue revision ${update.id}; inspect current evidence before resolving`)
      if (update.status === 'open' && update.expectedRevision !== undefined && update.expectedRevision !== previous?.revision) throw new Error(`Stale review issue revision ${update.id}`)
      // Identical repeated open reports are idempotent; new evidence or reopening advances the revision.
      if (previous?.status === update.status && previous.summary === update.summary && previous.evidence === update.evidence) continue
      const { expectedRevision: _expected, ...claim } = update
      next.set(update.id, { ...claim, revision: (previous?.revision ?? 0) + 1, openedAtSeq: previous?.openedAtSeq ?? seq, updatedAtSeq: seq })
      changed = true
    }
    if (changed) this.lastChangedSeq = Math.max(this.lastChangedSeq, seq)
    this.issues.clear(); for (const [id, item] of next) this.issues.set(id, item)
  }
  view(cursor?: string): ReviewIssueLedger {
    const open = [...this.issues.values()].filter(i => i.status === 'open').sort((a, b) => a.openedAtSeq - b.openedAtSeq || a.id.localeCompare(b.id))
    const version = createHash('sha256').update(JSON.stringify([this.lastChangedSeq, this.invalidRecords, [...this.issues]])).digest('hex')
    let offset = 0
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || !/^[a-f0-9]{64}:[0-9]{1,9}$/.test(cursor)) throw new Error('Invalid issue cursor')
      const [expected, raw] = cursor.split(':'); offset = Number(raw)
      if (expected !== version || offset >= open.length || offset % 16 !== 0) throw new Error('Stale issue cursor; read status from the first page')
    }
    const entries = open.slice(offset, offset + 16)
    const omitted = Math.max(0, open.length - offset - entries.length)
    return { schemaVersion: 2, source: 'HOST_DURABLE_PROGRESS', openCount: open.length, entries, omitted,
      invalidRecords: this.invalidRecords, lastChangedSeq: this.lastChangedSeq,
      ...omitted > 0 ? { nextCursor: `${version}:${offset + entries.length}` } : {} }
  }
}

interface Event { type: string; seq: number; data: unknown }
const object = (v: unknown): Record<string, unknown> => typeof v === 'object' && v !== null ? v as Record<string, unknown> : {}
const parse = (v: unknown): Record<string, unknown> => { try { return typeof v === 'string' ? object(JSON.parse(v)) : object(v) } catch { return {} } }
function text(v: unknown): string { return Array.isArray(v) ? v.map(b => object(b).type === 'text' ? object(b).text : '').join('') : '' }

/** Only exact-session/run, successful accepted progress counts; worker call arguments alone do not. */
export function reviewIssuesFromEvents(events: readonly Event[], sessionId: string, runIds: ReadonlySet<string>): ReviewIssues {
  const ledger = new ReviewIssues()
  let versioned = false
  const calls = new Map<string, { seq: number; runId: string }>()
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    const data = object(event.data)
    if (event.type === 'tool/call') {
      const args = parse(data.arguments)
      if (data.name === 'supervisor_progress' && typeof data.callId === 'string' && args.sessionId === sessionId
        && typeof args.runId === 'string' && runIds.has(args.runId)) calls.set(data.callId, { seq: event.seq, runId: args.runId })
      continue
    }
    if (event.type !== 'tool/result') continue
    const message = object(data.message); const callId = object(message.source).callId
    const call = typeof callId === 'string' ? calls.get(callId) : undefined
    if (!call || event.seq <= call.seq) continue
    calls.delete(callId as string)
    const block = Array.isArray(message.content) ? message.content.find(b => object(b).type === 'tool-result') : undefined
    if (data.error !== undefined || object(block).isError !== false) continue
    const output = parse(text(object(block).content)); const progress = object(output.progress)
    if (output.accepted !== true || progress.sessionId !== sessionId || progress.runId !== call.runId) continue
    if (progress.reviewEvidence === undefined) continue
    versioned ||= object(output.reviewIssues).schemaVersion === 2
    if (!versioned) {
      const legacy = object(progress.reviewEvidence)
      if (Array.isArray(legacy.issueUpdates)) progress.reviewEvidence = { ...legacy, issueUpdates: legacy.issueUpdates.map(value => {
        const update = object(value)
        return update.status === 'resolved' && update.expectedRevision === undefined
          ? { ...update, expectedRevision: ledger.issues.get(String(update.id))?.revision ?? 1 } : value
      }) }
    }
    if (reviewEvidenceError(progress.reviewEvidence) !== undefined) { ledger.invalidRecords++; ledger.lastChangedSeq = event.seq; continue }
    try { ledger.apply(progress.reviewEvidence as ReviewEvidence, event.seq, !versioned) } catch { ledger.invalidRecords++; ledger.lastChangedSeq = event.seq }
  }
  return ledger
}
