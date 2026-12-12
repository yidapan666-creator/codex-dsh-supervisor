import { z } from 'zod'

export const renewalJudgmentSchema = z.object({
  asOfSeq: z.number().int().nonnegative(), decision: z.literal('continue'),
  workstreamId: z.string().regex(/^[A-Z][A-Z0-9_-]{0,15}$/), doneWhenIndex: z.number().int().nonnegative(),
  evidence: z.string().trim().min(1).max(512).describe('Compact reviewed decision basis: compare prior lastRenewal.nextExpected using its asOfSeq/criterion and current evidence before replacing it; Worker claims; Host observations; Checked evidence or not inspected; one Counterexample and its supported answer/unknown; resulting grant boundary. Labels remain supervisor declarations, not verified facts. No raw logs or reasoning trace.'), nextExpected: z.string().trim().min(1).max(256).describe('Worker-visible. Write one concrete observable result within the agreed phase/criterion for the next review. Keep private assessment in evidence. A forecast, not a five-minute deadline or extra permission. First reconcile the prior lastRenewal.nextExpected in evidence; retain or explain unfinished work.'),
}).strict()
export const reviewIssueUpdateSchema = z.object({
  id: z.string().regex(/^[A-Z][A-Z0-9_-]{0,63}$/), status: z.enum(['open', 'resolved']),
  summary: z.string().trim().min(1).max(256), evidence: z.string().trim().min(1).max(256),
  expectedRevision: z.number().int().positive().optional(),
}).strict().refine(value => value.status !== 'resolved' || value.expectedRevision !== undefined, 'Resolution requires expectedRevision')
export const reviewIssueLedgerSchema = z.object({
  schemaVersion: z.literal(2), nextCursor: z.string().regex(/^[a-f0-9]{64}:[0-9]{1,9}$/).optional(),
  source: z.literal('HOST_DURABLE_PROGRESS'), openCount: z.number().int().nonnegative(),
  entries: z.array(z.object({ id: z.string().regex(/^[A-Z][A-Z0-9_-]{0,63}$/), status: z.enum(['open', 'resolved']),
    summary: z.string().trim().min(1).max(256), evidence: z.string().trim().min(1).max(256),
    revision: z.number().int().positive(), openedAtSeq: z.number().int().nonnegative(), updatedAtSeq: z.number().int().nonnegative(),
  }).strict()).max(16),
  lastChangedSeq: z.number().int().nonnegative(),
  omitted: z.number().int().nonnegative(), invalidRecords: z.number().int().nonnegative(),
}).strict()

const authoritySummarySchema = z.object({
  status: z.enum(['INVESTIGATING', 'GRANTED', 'PAUSED', 'EXPIRED', 'RESTARTED', 'AWAITING_GRANT', 'AWAITING_REVIEW']),
  phase: z.string().max(256),
  paths: z.object({ sample: z.array(z.string().max(256)).max(4), total: z.number().int().min(0).max(64),
    truncated: z.boolean(), digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  opaqueTools: z.array(z.string().max(64)).max(16), expiresAt: z.number().int().nonnegative(), remainingEffects: z.number().int().min(0).max(64),
  review: z.object({ id: z.string().min(1).max(128), status: z.enum(['pending', 'approved', 'rejected']) }).strict().optional(),
}).strict()
export const decisionHistoryEntrySchema = z.object({
  generation: z.number().int().positive(), previousGeneration: z.number().int().nonnegative(), recordedAt: z.number().int().nonnegative(),
  action: z.enum(['grant', 'renew', 'pause', 'revise', 'record_review', 'review_requested', 'review_approved', 'review_rejected', 'authority_invalidated', 'effect_scope_rejected']),
  source: z.enum(['SUPERVISOR_DECLARATION', 'REVIEW_CHANNEL_DECLARATION', 'WORKER_REQUEST', 'HOST_ENFORCEMENT']),
  asOfSeq: z.number().int().nonnegative().optional(), evidence: z.string().trim().min(1).max(1024).optional(),
  evidenceTruncated: z.literal(true).optional(),
  judgment: renewalJudgmentSchema.optional(), verdict: z.enum(['ACCEPTED', 'REJECTED']).optional(),
  reason: z.string().max(1024), before: authoritySummarySchema, after: authoritySummarySchema,
}).strict()
export const decisionHistorySchema = z.object({
  schemaVersion: z.literal(1), recording: z.enum(['RECORDED', 'NOT_RECORDED']),
  startedAfterGeneration: z.number().int().nonnegative(), droppedCount: z.number().int().nonnegative(),
  recordedCount: z.number().int().nonnegative(), remainingCount: z.number().int().min(0).max(64),
  entries: z.array(decisionHistoryEntrySchema).max(8),
  nextCursor: z.string().regex(/^[a-f0-9]{64}:[0-9]{1,9}$/).optional(),
}).strict()

export const executionControlInputSchema = z.object({
  sessionId: z.string().min(1).max(512), runId: z.string().uuid(),
  action: z.enum(['status', 'grant', 'renew', 'pause', 'revise', 'record_review']),
  judgment: renewalJudgmentSchema.optional(),
  issueCursor: z.string().regex(/^[a-f0-9]{64}:[0-9]{1,9}$/).optional(),
  historyCursor: z.string().regex(/^[a-f0-9]{64}:[0-9]{1,9}$/).optional().describe('Read-only, snapshot-bound cursor for older supervision decisions, newest first.'),
  verdict: z.enum(['ACCEPTED', 'REJECTED']).optional(),
  asOfSeq: z.number().int().nonnegative().optional(),
  evidence: z.string().trim().min(1).max(1024).optional().describe('Compact basis for pause/revise or the final verdict; cite concrete evidence or an explicit uncertainty. Retained in decision history, not a reasoning trace. Use judgment.evidence for grant/renew.'),
  expectedGeneration: z.number().int().nonnegative().optional(),
  phase: z.string().min(1).max(256).optional(),
  paths: z.array(z.string().min(1).max(4096)).max(64).optional(),
  opaqueTools: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).max(16).optional(),
  acknowledgeUnconfinedEffects: z.boolean().optional(),
  leaseMs: z.number().int().min(1000).max(600_000).optional(),
  maxEffects: z.number().int().min(1).max(64).optional(),
}).strict()
export const executionStateSchema = z.object({
  decisionHistory: decisionHistorySchema.optional(),
  evidenceAsOfSeq: z.number().int().nonnegative().optional().describe('Host-validated event boundary for an anchored read-only status; not a resume cursor or durable authority field.'),
  reviewIssues: reviewIssueLedgerSchema.optional(),
  lastRenewal: renewalJudgmentSchema.extend({ recordedAt: z.number().int().nonnegative(), source: z.literal('SUPERVISOR_DECLARATION') }).optional().describe('Latest durable grant/renewal judgment for this exact run; read its nextExpected before replacing it. Survives same-run reconnect, but is not full history or proof of progress.'),
  review: z.object({ id: z.string().min(1).max(128), status: z.enum(['pending', 'approved', 'rejected']) }).strict().optional(),
  independentReview: z.object({ verdict: z.enum(['ACCEPTED', 'REJECTED']), asOfSeq: z.number().int().nonnegative(), evidence: z.string().min(1).max(1024), recordedAt: z.number().int().nonnegative(), source: z.literal('SUPERVISOR_DECLARATION') }).strict().optional(),
  contract: z.literal('execution-lease-v1'), sessionId: z.string(), runId: z.string().uuid(),
  generation: z.number().int().nonnegative(), mode: z.enum(['investigating', 'granted', 'paused']),
  bootId: z.string(), phase: z.string().max(256), expiresAt: z.number().int().nonnegative(),
  remainingEffects: z.number().int().min(0).max(64), paths: z.array(z.string()).max(64), opaqueTools: z.array(z.string()).max(16), reason: z.string().max(1024),
  status: z.enum(['INVESTIGATING', 'GRANTED', 'PAUSED', 'EXPIRED', 'RESTARTED', 'AWAITING_GRANT', 'AWAITING_REVIEW']),
  waitingEffects: z.number().int().nonnegative(), activeEffects: z.number().int().nonnegative(),
  quiescence: z.enum(['NO_TRACKED_EFFECTS', 'EFFECTS_IN_FLIGHT']), externalEffectConfinement: z.literal('NOT_PROVIDED'),
}).strict()
export type ExecutionControlInput = z.infer<typeof executionControlInputSchema>
export type ExecutionState = z.infer<typeof executionStateSchema>

export async function postExecutionControl(baseUrl: string, command: ExecutionControlInput, token?: string): Promise<ExecutionState> {
  const response = await fetch(new URL('/api/dsh-gate.execution-control', baseUrl), {
    method: 'POST', headers: { 'content-type': 'application/json', ...token === undefined ? {} : { authorization: `Bearer ${token}` } },
    body: JSON.stringify(executionControlInputSchema.parse(command)), signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error('Host execution control unavailable/rejected. Read current status and reconsider; never replay a grant or task blindly.')
  const state = executionStateSchema.parse(await response.json())
  if (state.sessionId !== command.sessionId || state.runId !== command.runId) throw new Error('Execution control identity mismatch')
  if (command.action === 'status' && command.asOfSeq !== undefined && state.evidenceAsOfSeq !== command.asOfSeq) throw new Error('Host did not validate the requested review context boundary')
  return state
}
