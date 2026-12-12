import { z } from 'zod'
import {
  executionBriefSchema, finalReviewSchema, observationSchema, progressHeartbeatSchema,
  supervisorProgressSchema, uncertainEffectLedgerSchema, type TaskRuntimeState,
} from './contracts.js'
import { executionStateSchema, type ExecutionState } from './execution-control.js'
import { projectPlanCheck } from './plan-check.js'
import { deriveObservation, parseTaskPacket, progressObservation, taskBoundarySeq, uncertainEffectsIn } from './fold.js'

export const REVIEW_CONTEXT_MAX_BYTES = 131_072
export const reviewContextInputSchema = z.object({
  sessionId: z.string().min(1).max(512), runId: z.string().uuid(),
  asOfSeq: z.number().int().nonnegative(),
  afterAsOfSeq: z.number().int().nonnegative().optional(),
  issueCursor: z.string().regex(/^[a-f0-9]{64}:[0-9]{1,9}$/).optional(),
  historyCursor: z.string().regex(/^[a-f0-9]{64}:[0-9]{1,9}$/).optional(),
}).strict()
export type ReviewContextInput = z.infer<typeof reviewContextInputSchema>

const textPreviewSchema = z.object({ text: z.string().max(2048), omittedChars: z.number().int().nonnegative() }).strict()
const listPreviewSchema = z.object({ entries: z.array(textPreviewSchema).max(16), omittedItems: z.number().int().nonnegative() }).strict()
const count = z.number().int().nonnegative()
export const reviewContextSchema = z.object({
  schemaVersion: z.literal(1), modelCallsUsed: z.literal(0),
  sessionId: z.string().min(1).max(512), runId: z.string().uuid(), asOfSeq: count,
  admissionBoundarySeq: count,
  planCheck: observationSchema.shape.planCheck,
  baseline: z.object({
    source: z.literal('ADMITTED_TASK'), objective: textPreviewSchema, context: textPreviewSchema,
    constraints: listPreviewSchema, acceptanceCriteria: listPreviewSchema, verification: listPreviewSchema,
    allowedScope: listPreviewSchema, escalationConditions: listPreviewSchema,
    executionBrief: executionBriefSchema.optional(), truncated: z.boolean(),
  }).strict(),
  worker: z.object({
    source: z.literal('WORKER_DECLARATION'),
    progress: supervisorProgressSchema.optional(),
    finalReview: finalReviewSchema.optional(),
    pendingRisks: observationSchema.shape.pendingRisks,
    handoff: z.object({ seq: count, summary: textPreviewSchema, files: listPreviewSchema,
      verification: z.array(z.object({ outcome: z.enum(['passed', 'failed', 'not_run']), summary: textPreviewSchema }).strict()).max(8),
      omittedVerification: count,
    }).strict().optional(),
  }).strict(),
  host: z.object({
    source: z.literal('HOST_EVENT_FOLD'), scope: z.literal('ROOT_ONLY'),
    activity: progressHeartbeatSchema,
    signals: observationSchema.shape.reviewSignals,
    verificationRetry: observationSchema.shape.verificationRetry,
    uncertainEffects: uncertainEffectLedgerSchema,
    artifacts: observationSchema.shape.artifacts,
    artifactSemantics: z.literal('ACCEPTED_HANDOFF_MANIFEST_NOT_CONTENT_VERIFICATION'),
    issues: executionStateSchema.shape.reviewIssues.unwrap(),
    issueSemantics: z.literal('DURABLE_WORKER_REPORTS_NOT_INDEPENDENT_FINDINGS'),
  }).strict(),
  authority: z.object({
    source: z.literal('HOST_RUNTIME'), generation: count, evidenceAsOfSeq: count,
    status: executionStateSchema.shape.status, phase: textPreviewSchema,
    expiresAt: count, remainingEffects: count, paths: listPreviewSchema, opaqueTools: listPreviewSchema,
    reason: textPreviewSchema, waitingEffects: count, activeEffects: count,
    externalEffectConfinement: z.literal('NOT_PROVIDED'),
    review: executionStateSchema.shape.review,
  }).strict(),
  supervisor: z.object({
    source: z.literal('SUPERVISOR_DECLARATION'),
    previousExpectation: executionStateSchema.shape.lastRenewal,
    independentReview: executionStateSchema.shape.independentReview,
    independentReviewMatchesBoundary: z.boolean(),
    inspectionPerformedByThisTool: z.literal(false),
  }).strict(),
  decisionHistory: executionStateSchema.shape.decisionHistory.unwrap(),
  limitations: z.object({
    completionValidation: z.literal('USE_WAIT_OR_RECOVER'),
    childEvidence: z.literal('USE_DSH_AGENTS'),
    artifactValidation: z.literal('NOT_PERFORMED'),
    replacesRecoveryCapsule: z.literal(false),
  }).strict(),
}).strict().superRefine((value, context) => {
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > REVIEW_CONTEXT_MAX_BYTES) context.addIssue({ code: 'custom', message: 'Review context exceeds its byte limit; do not rely on a partial projection' })
})
export type ReviewContext = z.infer<typeof reviewContextSchema>

function preview(text = '', limit = 2048): z.infer<typeof textPreviewSchema> {
  return { text: text.slice(0, limit), omittedChars: Math.max(0, text.length - limit) }
}
function list(values: readonly string[] = []): z.infer<typeof listPreviewSchema> {
  return { entries: values.slice(0, 16).map(value => preview(value, 256)), omittedItems: Math.max(0, values.length - 16) }
}

/** Pure projection: no filesystem reads, state writes, model calls or completion decisions. */
export function buildReviewContext(snapshot: TaskRuntimeState, authority: ExecutionState, input: ReviewContextInput): ReviewContext {
  const packet = parseTaskPacket(snapshot.events)
  const boundary = taskBoundarySeq(snapshot.events)
  const asOfSeq = snapshot.events.reduce((max, event) => Math.max(max, event.seq), -1)
  if (packet?.schemaVersion !== 2 || packet.sessionId !== input.sessionId || packet.runId !== input.runId
    || packet.supervisionMode !== 'reviewed' || packet.executionReviewContract !== 'execution-lease-v1'
    || boundary === undefined || asOfSeq !== input.asOfSeq
    || authority.sessionId !== input.sessionId || authority.runId !== input.runId
    || authority.evidenceAsOfSeq !== input.asOfSeq || authority.reviewIssues === undefined || authority.decisionHistory === undefined) {
    throw new Error('Review context requires one exact current reviewed run and Host-validated event boundary; reobserve without redispatch')
  }
  for (const seq of [authority.lastRenewal?.asOfSeq, authority.independentReview?.asOfSeq, authority.reviewIssues.lastChangedSeq]) {
    if (seq !== undefined && seq > asOfSeq) throw new Error('Review context contains evidence newer than its boundary')
  }
  if (authority.decisionHistory.entries.some(e => e.generation > authority.generation || (e.asOfSeq !== undefined && e.asOfSeq > asOfSeq))) throw new Error('Decision history is newer than the review context boundary')
  const from = input.afterAsOfSeq ?? authority.lastRenewal?.asOfSeq ?? boundary
  if (from < boundary || from > asOfSeq || !snapshot.events.some(event => event.seq === from)) throw new Error('Review activity cursor must belong to the current run observation range')
  const observation = progressObservation({ ...deriveObservation(snapshot), executionAuthority: authority }, snapshot, from)
  const baseline = {
    source: 'ADMITTED_TASK' as const, objective: preview(packet.objective), context: preview(packet.context),
    constraints: list(packet.constraints), acceptanceCriteria: list(packet.acceptanceCriteria), verification: list(packet.verification),
    allowedScope: list(packet.allowedScope), escalationConditions: list(packet.escalationConditions),
    ...packet.executionBrief === undefined ? {} : { executionBrief: packet.executionBrief },
  }
  const truncated = [baseline.objective, baseline.context].some(p => p.omittedChars > 0)
    || [baseline.constraints, baseline.acceptanceCriteria, baseline.verification, baseline.allowedScope, baseline.escalationConditions]
      .some(p => p.omittedItems > 0 || p.entries.some(e => e.omittedChars > 0))
  return reviewContextSchema.parse({
    schemaVersion: 1, modelCallsUsed: 0, sessionId: input.sessionId, runId: input.runId, asOfSeq,
    planCheck: projectPlanCheck(snapshot, packet, authority, asOfSeq),
    admissionBoundarySeq: boundary, baseline: { ...baseline, truncated },
    worker: {
      source: 'WORKER_DECLARATION', progress: observation.supervisorProgress, finalReview: observation.finalReview,
      pendingRisks: observation.pendingRisks,
      ...observation.handoffSeq === undefined ? {} : { handoff: {
        seq: observation.handoffSeq, summary: preview(observation.summary), files: list(observation.files),
        verification: observation.verification.slice(0, 8).map(v => ({ outcome: v.outcome, summary: preview(v.summary, 512) })),
        omittedVerification: Math.max(0, observation.verification.length - 8),
      } },
    },
    host: { source: 'HOST_EVENT_FOLD', scope: 'ROOT_ONLY', activity: observation.progress,
      signals: observation.reviewSignals, verificationRetry: observation.verificationRetry,
      uncertainEffects: uncertainEffectsIn(snapshot.events, boundary + 1, asOfSeq),
      artifacts: observation.artifacts, artifactSemantics: 'ACCEPTED_HANDOFF_MANIFEST_NOT_CONTENT_VERIFICATION',
      issues: authority.reviewIssues, issueSemantics: 'DURABLE_WORKER_REPORTS_NOT_INDEPENDENT_FINDINGS',
    },
    authority: { source: 'HOST_RUNTIME', generation: authority.generation, evidenceAsOfSeq: authority.evidenceAsOfSeq,
      status: authority.status, phase: preview(authority.phase), expiresAt: authority.expiresAt,
      remainingEffects: authority.remainingEffects, paths: list(authority.paths), opaqueTools: list(authority.opaqueTools),
      reason: preview(authority.reason), waitingEffects: authority.waitingEffects, activeEffects: authority.activeEffects,
      externalEffectConfinement: 'NOT_PROVIDED', review: authority.review,
    },
    supervisor: { source: 'SUPERVISOR_DECLARATION', previousExpectation: authority.lastRenewal,
      independentReview: authority.independentReview,
      independentReviewMatchesBoundary: authority.independentReview?.asOfSeq === asOfSeq,
      inspectionPerformedByThisTool: false,
    },
    decisionHistory: authority.decisionHistory,
    limitations: { completionValidation: 'USE_WAIT_OR_RECOVER', childEvidence: 'USE_DSH_AGENTS',
      artifactValidation: 'NOT_PERFORMED', replacesRecoveryCapsule: false },
  })
}
