import { createHash } from 'node:crypto'
import type { ExecutionState, ExecutionView, RenewalJudgment } from './execution-authority.js'

export const DECISION_HISTORY_LIMIT = 64
export const DECISION_HISTORY_PAGE_SIZE = 8
export const DECISION_ACTIONS = ['grant', 'renew', 'pause', 'revise', 'record_review', 'review_requested', 'review_approved', 'review_rejected', 'authority_invalidated', 'effect_scope_rejected'] as const
export const DECISION_SOURCES = ['SUPERVISOR_DECLARATION', 'REVIEW_CHANNEL_DECLARATION', 'WORKER_REQUEST', 'HOST_ENFORCEMENT'] as const
export interface AuthoritySummary {
  status: ExecutionView['status']
  phase: string
  paths: { sample: string[]; total: number; truncated: boolean; digest: string }
  opaqueTools: string[]
  expiresAt: number
  remainingEffects: number
  review?: { id: string; status: 'pending' | 'approved' | 'rejected' }
}
export interface DecisionDetail {
  action: typeof DECISION_ACTIONS[number]
  source: typeof DECISION_SOURCES[number]
  asOfSeq?: number
  evidence?: string
  evidenceTruncated?: true
  judgment?: RenewalJudgment
  verdict?: 'ACCEPTED' | 'REJECTED'
}
export interface DecisionEntry extends DecisionDetail {
  generation: number
  previousGeneration: number
  recordedAt: number
  reason: string
  before: AuthoritySummary
  after: AuthoritySummary
}
export interface DecisionHistory {
  schemaVersion: 1
  startedAfterGeneration: number
  droppedCount: number
  entries: DecisionEntry[]
}
export interface DecisionHistoryPage extends Omit<DecisionHistory, 'entries'> {
  recording: 'RECORDED' | 'NOT_RECORDED'
  recordedCount: number
  remainingCount: number
  entries: DecisionEntry[]
  nextCursor?: string
}

function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
function summary(s: ExecutionState, status: ExecutionView['status']): AuthoritySummary {
  return { status, phase: s.phase, paths: { sample: s.paths.slice(0, 4).map(p => p.slice(0, 256)), total: s.paths.length,
    truncated: s.paths.length > 4 || s.paths.some(p => p.length > 256), digest: digest(s.paths) },
    opaqueTools: [...s.opaqueTools], expiresAt: s.expiresAt, remainingEffects: s.remainingEffects,
    ...s.review === undefined ? {} : { review: { ...s.review } } }
}

/** Stored with the authority transition, not in a second journal. Never mutates the prior state. */
export function appendDecision(previous: ExecutionState, next: ExecutionState, detail: DecisionDetail,
  recordedAt: number, beforeStatus: ExecutionView['status'], afterStatus: ExecutionView['status']): DecisionHistory {
  const history = previous.decisionHistory ?? { schemaVersion: 1 as const, startedAfterGeneration: previous.generation, droppedCount: 0, entries: [] }
  const entries = [...history.entries, structuredClone({ ...detail, generation: next.generation, previousGeneration: previous.generation,
    recordedAt, reason: next.reason, before: summary(previous, beforeStatus), after: summary(next, afterStatus) })]
  return { ...history, droppedCount: history.droppedCount + Math.max(0, entries.length - DECISION_HISTORY_LIMIT), entries: entries.slice(-DECISION_HISTORY_LIMIT) }
}

export function decisionHistoryPage(s: ExecutionState, cursor?: string): DecisionHistoryPage {
  const h = s.decisionHistory ?? { schemaVersion: 1 as const, startedAfterGeneration: s.generation, droppedCount: 0, entries: [] }
  const version = digest([s.sessionId, s.runId, h])
  let offset = 0
  if (cursor !== undefined) {
    if (!/^[a-f0-9]{64}:[0-9]{1,9}$/.test(cursor)) throw new Error('Invalid decision history cursor')
    const [expected, raw] = cursor.split(':'); offset = Number(raw)
    if (expected !== version || offset >= h.entries.length || offset % DECISION_HISTORY_PAGE_SIZE !== 0) throw new Error('Stale decision history cursor; restart from the first page')
  }
  const entries = structuredClone([...h.entries].reverse().slice(offset, offset + DECISION_HISTORY_PAGE_SIZE))
  const remainingCount = h.entries.length - offset - entries.length
  return { schemaVersion: 1, startedAfterGeneration: h.startedAfterGeneration, droppedCount: h.droppedCount,
    recording: s.decisionHistory === undefined ? 'NOT_RECORDED' : 'RECORDED', recordedCount: h.droppedCount + h.entries.length,
    remainingCount, entries, ...remainingCount === 0 ? {} : { nextCursor: `${version}:${offset + entries.length}` } }
}

const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const optionalText = (v: unknown, max: number): boolean => v === undefined || (text(v, max) && v.trim().length > 0)
const onlyKeys = (v: Record<string, unknown>, keys: string): boolean => Object.keys(v).every(k => keys.split(' ').includes(k))
function validSummary(v: unknown): boolean {
  if (!object(v) || !onlyKeys(v, 'status phase paths opaqueTools expiresAt remainingEffects review') || !['INVESTIGATING', 'GRANTED', 'PAUSED', 'EXPIRED', 'RESTARTED', 'AWAITING_GRANT', 'AWAITING_REVIEW'].includes(String(v.status))
    || !text(v.phase, 256) || !count(v.expiresAt) || !count(v.remainingEffects) || v.remainingEffects > 64
    || !object(v.paths) || !onlyKeys(v.paths, 'sample total truncated digest') || !Array.isArray(v.paths.sample) || v.paths.sample.length > 4 || !v.paths.sample.every(p => text(p, 256))
    || !count(v.paths.total) || v.paths.total > 64 || v.paths.sample.length !== Math.min(4, v.paths.total)
    || typeof v.paths.truncated !== 'boolean' || !text(v.paths.digest, 64) || !/^[a-f0-9]{64}$/.test(v.paths.digest)
    || !Array.isArray(v.opaqueTools) || v.opaqueTools.length > 16 || !v.opaqueTools.every(t => text(t, 64))) return false
  return v.review === undefined || (object(v.review) && onlyKeys(v.review, 'id status') && text(v.review.id, 128) && v.review.id.length > 0 && ['pending', 'approved', 'rejected'].includes(String(v.review.status)))
}

/** A corrupt optional history cannot silently masquerade as missing history. */
export function validDecisionHistory(value: unknown, generation: number, validJudgment: (v: unknown) => boolean): value is DecisionHistory {
  if (!object(value) || !onlyKeys(value, 'schemaVersion startedAfterGeneration droppedCount entries') || value.schemaVersion !== 1 || !count(value.startedAfterGeneration) || value.startedAfterGeneration > generation
    || !count(value.droppedCount) || !Array.isArray(value.entries) || value.entries.length === 0 || value.entries.length > DECISION_HISTORY_LIMIT
    || (value.droppedCount > 0 && value.entries.length !== DECISION_HISTORY_LIMIT)
    || value.startedAfterGeneration + value.droppedCount + value.entries.length !== generation) return false
  let previous = value.startedAfterGeneration + value.droppedCount
  for (const e of value.entries) {
    if (!object(e) || !onlyKeys(e, 'generation previousGeneration recordedAt action source asOfSeq evidence evidenceTruncated judgment verdict reason before after')
      || !count(e.generation) || e.previousGeneration !== previous || e.generation !== previous + 1
      || e.generation <= previous || e.generation > generation || !count(e.recordedAt)
      || !DECISION_ACTIONS.includes(e.action as DecisionDetail['action']) || !DECISION_SOURCES.includes(e.source as DecisionDetail['source'])
      || !text(e.reason, 1024) || !validSummary(e.before) || !validSummary(e.after)
      || (e.asOfSeq !== undefined && !count(e.asOfSeq)) || !optionalText(e.evidence, 1024)
      || (e.evidenceTruncated !== undefined && (e.evidenceTruncated !== true || !text(e.evidence, 1024) || e.evidence.length !== 1024))
      || (e.judgment !== undefined && !validJudgment(e.judgment))
      || (e.verdict !== undefined && !['ACCEPTED', 'REJECTED'].includes(String(e.verdict)))) return false
    previous = e.generation
  }
  return true
}
