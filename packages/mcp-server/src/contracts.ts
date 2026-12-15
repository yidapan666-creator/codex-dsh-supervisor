import { modelPlanSchema, reasoningReport } from './reasoning.js'
import { executionStateSchema, reviewIssueUpdateSchema } from './execution-control.js'
import { z } from 'zod'
import { DECISION_CATEGORIES, DECISION_IMPACTS } from '@dsh-gate/decision-policy'

export const failureKindSchema = z.enum([
  'WORKER_FAILED', 'HOST_FAILED', 'MISSING_HANDOFF', 'PROTOCOL_ERROR',
])
export type FailureKind = z.infer<typeof failureKindSchema>

export const workerStateSchema = z.enum(['RUNNING', 'IDLE', 'UNKNOWN'])
export type WorkerState = z.infer<typeof workerStateSchema>

export const SUPERVISION_MODES = ['delegated', 'reviewed'] as const
export const supervisionModeSchema = z.enum(SUPERVISION_MODES)
export type SupervisionMode = z.infer<typeof supervisionModeSchema>

export const HANDOFF_STAGE_LIMIT = 128
export const HANDOFF_SUMMARY_LIMIT = 2_048
export const HANDOFF_FILES_LIMIT = 64
export const HANDOFF_PATH_LIMIT = 256
export const HANDOFF_VERIFICATION_LIMIT = 32
export const HANDOFF_VERIFICATION_COMMAND_LIMIT = 256
export const HANDOFF_VERIFICATION_SUMMARY_LIMIT = 512
export const HANDOFF_BLOCKER_LIMIT = 1_024
export const HANDOFF_FAILURE_SIGNATURE_LIMIT = 256
export const HANDOFF_HYPOTHESES_LIMIT = 16
export const HANDOFF_HYPOTHESIS_LIMIT = 512
export const HANDOFF_ARTIFACTS_LIMIT = 16
export const HANDOFF_ARTIFACT_PATH_LIMIT = 512
export const FAILURE_MESSAGE_LIMIT = 2_048
export const INTERACTION_ID_LIMIT = 512
export const APPROVAL_TOOL_NAME_LIMIT = 256
export const APPROVAL_REASON_LIMIT = 1_024
export const QUESTION_COUNT_LIMIT = 5
export const QUESTION_ID_LIMIT = 256
export const QUESTION_TEXT_LIMIT = 1_024
export const QUESTION_DETAIL_LIMIT = 1_024
export const QUESTION_HEADER_LIMIT = 256
export const QUESTION_OPTIONS_LIMIT = 10
export const QUESTION_OPTION_LABEL_LIMIT = 256
export const QUESTION_OPTION_DESCRIPTION_LIMIT = 256
export const RECOVERY_CAPSULE_MAX_BYTES = 16_384
export const UNCERTAIN_EFFECTS_LIMIT = 16

export const verificationSchema = z.object({
  command: z.string().max(HANDOFF_VERIFICATION_COMMAND_LIMIT),
  outcome: z.enum(['passed', 'failed', 'not_run']),
  summary: z.string().max(HANDOFF_VERIFICATION_SUMMARY_LIMIT),
})

export const artifactSchema = z.object({
  path: z.string().max(HANDOFF_ARTIFACT_PATH_LIMIT),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})

const tokenDeltaSchema = z.object({
  uncachedInputTokens: z.number().int(),
  outputTokens: z.number().int(),
  cacheReadTokens: z.number().int(),
  cacheWriteTokens: z.number().int(),
})

export const telemetryTokenUsageSchema = z.object({
  uncachedInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
}).strict()

export const telemetrySessionStatsSchema = z.object({
  turns: z.number().int().nonnegative(),
  steps: z.number().int().nonnegative(),
  llmMs: z.number().nonnegative(),
  toolMs: z.number().nonnegative(),
  ttftMs: z.number().nonnegative(),
  ttftSteps: z.number().int().nonnegative(),
  decodeMs: z.number().nonnegative(),
  decodeTokens: z.number().nonnegative(),
}).strict()

export const telemetrySubagentSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('one-shot'), label: z.string().max(256).optional(), seq: z.number().int().nonnegative() }).strict(),
  z.object({ mode: z.literal('continuable'), label: z.string().max(256), seq: z.number().int().nonnegative() }).strict(),
]).nullable()

/** Bounded summary of edit/write and targeted verification activity since the prior observation. */
export const editWriteActivitySchema = z.object({
  /** Complete only when every observed tool is classifiable for project mutation coverage. */
  coverage: z.enum(['complete', 'partial']),
  edits: z.object({
    /** Distinct project files touched by successful mutating tool calls. */
    total: z.number().int().nonnegative(),
    /** Bounded sample of those file paths, project-focused and sanitized. */
    files: z.array(z.string().max(200)).max(10),
  }),
  verification: z.object({
    /** Distinct targeted verification commands attempted (for example `pnpm verify`). */
    total: z.number().int().nonnegative(),
    /** Bounded sample of compact command labels. */
    commands: z.array(z.string().max(60)).max(5),
    /** Runtime-correlated tool outcomes, distinct from worker handoff claims. */
    evidence: z.array(z.object({
      command: z.string().max(60),
      outcome: z.enum(['passed', 'failed', 'pending']),
    })).max(5),
  }),
})
export type EditWriteActivity = z.infer<typeof editWriteActivitySchema>

/** Task-scope project activity attached to terminal observations. */
export const projectActivitySchema = editWriteActivitySchema.extend({
  steps: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  toolCallsByName: z.record(z.string().max(64), z.number().int().nonnegative())
    .refine(value => Object.keys(value).length <= 32),
  tokenUsage: tokenDeltaSchema,
})
export type ProjectActivity = z.infer<typeof projectActivitySchema>

export const progressHeartbeatSchema = z.object({
  fromAsOfSeq: z.number().int().min(-1),
  toAsOfSeq: z.number().int().min(-1),
  observedEvents: z.number().int().nonnegative(),
  steps: z.object({
    completed: z.number().int().nonnegative(),
    delta: z.number().int().nonnegative(),
  }),
  tools: z.object({
    totalCalls: z.number().int().nonnegative(),
    deltaCalls: z.number().int().nonnegative(),
    deltaByName: z.record(z.string().max(64), z.number().int().nonnegative())
      .refine(value => Object.keys(value).length <= 32),
  }),
  tokenDelta: tokenDeltaSchema,
  lastActivity: z.object({
    seq: z.number().int().min(-1),
    time: z.number(),
    kind: z.enum(['turn', 'step', 'model_stream', 'model_message', 'tool_call', 'tool_result']),
    step: z.number().int().nonnegative().optional(),
    toolName: z.string().max(64).optional(),
  }).optional(),
  projectActivity: editWriteActivitySchema,
})
export type ProgressHeartbeat = z.infer<typeof progressHeartbeatSchema>

export const workerDecisionRequestSchema = z.object({
  category: z.enum(DECISION_CATEGORIES),
  impact: z.enum(DECISION_IMPACTS),
  blocking: z.boolean(),
  requiresHuman: z.boolean().optional(),
  request: z.string().min(1).max(512),
  options: z.array(z.string().min(1).max(256)).max(5).optional(),
  recommendation: z.string().min(1).max(512).optional(),
}).strict()

export const decisionOutcomeSchema = z.object({
  timing: z.enum(['cadence', 'immediate']),
  audience: z.enum(['none', 'supervisor', 'human']),
  action: z.enum([
    'CONTINUE_WAIT', 'SURFACE_PROGRESS', 'RESOLVE_INTERACTION', 'REVIEW_WORKER_REQUEST',
    'ASK_HUMAN', 'ACCEPT_TERMINAL', 'REVIEW_TERMINAL', 'REVIEW_FAILURE', 'QUEUE_CONTINUATION',
  ]),
  reasonCode: z.string().max(128),
  policyVersion: z.string().max(128),
  matchedRuleId: z.string().max(128),
  protocolInvariant: z.boolean(),
}).strict()

/** Locators only: these paths confer no write authority or artifact exemption. */
export const reviewPathSchema = z.string().min(1).max(256).refine(value =>
  !value.startsWith('/') && !value.includes('\\') && !/^[A-Za-z]:/.test(value)
  && !/[\x00-\x1f\x7f]/.test(value) && value.split('/').every(part => part !== '' && part !== '..' && part !== '.'),
'expected a concrete workspace-relative path')
export const reviewWatchPathsSchema = z.array(reviewPathSchema).max(16)
export const reviewEvidenceSchema = z.object({
  issueUpdates: z.array(reviewIssueUpdateSchema).max(8).refine(items => new Set(items.map(i => i.id)).size === items.length, "duplicate issue ID").optional(),
  criteria: z.array(z.object({
    workstreamId: z.string().regex(/^[A-Z][A-Z0-9_-]{0,15}$/),
    doneWhenIndex: z.number().int().nonnegative(),
    status: z.enum(['met', 'unmet', 'unknown']),
    evidence: z.string().min(1).max(256),
  }).strict()).max(8),
  planChanges: z.array(z.string().min(1).max(256)).max(3),
  negativeEvidence: z.array(z.string().min(1).max(256)).max(5),
  evidencePaths: z.array(reviewPathSchema).max(8),
  omitted: z.object({
    criteria: z.number().int().nonnegative(), planChanges: z.number().int().nonnegative(),
    negativeEvidence: z.number().int().nonnegative(), evidencePaths: z.number().int().nonnegative(),
  }).strict(),
}).strict()

export const finalReviewSchema = reviewEvidenceSchema.extend({
  criteria: z.array(reviewEvidenceSchema.shape.criteria.element).max(40),
})

/** Bounded worker-supplied semantic context; quantitative fields stay runtime-derived. */
export const supervisorProgressSchema = z.object({
  sessionId: z.string().min(1).max(512),
  runId: z.string().min(1).max(512),
  phase: z.enum(['investigating', 'implementing', 'verifying', 'recovering']),
  milestone: z.string().min(1).max(512),
  nextAction: z.string().min(1).max(512),
  currentHypothesis: z.string().max(1_024).optional(),
  risk: z.string().max(512).optional(),
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  reviewEvidence: reviewEvidenceSchema.optional(),
  reviewEvidenceInvalid: z.literal(true).optional(),
  needsSupervisor: z.boolean(),
  decision: workerDecisionRequestSchema.optional(),
}).strict()
export type SupervisorProgress = z.infer<typeof supervisorProgressSchema>

export const uncertainEffectLedgerSchema = z.object({
  source: z.literal('DURABLE_EVENT_FOLD'),
  total: z.number().int().nonnegative(),
  entries: z.array(z.object({
    sessionId: z.string().min(1).max(512).optional(),
    callId: z.string().min(1).max(128),
    toolName: z.string().min(1).max(64),
    category: z.enum(['FILESYSTEM_MUTATION', 'COMMAND_OR_EXTERNAL_EFFECT', 'UNKNOWN_TOOL_EFFECT']),
    callSeq: z.number().int().min(-1),
    step: z.number().int().nonnegative().optional(),
    reason: z.literal('NO_DURABLE_TOOL_RESULT'),
    replayGuidance: z.literal('RECONCILE_BEFORE_RETRY'),
  }).strict()).max(UNCERTAIN_EFFECTS_LIMIT),
  truncated: z.boolean(),
}).strict()
export type UncertainEffectLedger = z.infer<typeof uncertainEffectLedgerSchema>

const recoveryActivitySchema = z.object({
  coverage: z.enum(['complete', 'partial']),
  edits: z.object({
    total: z.number().int().nonnegative(),
    files: z.array(z.string().max(160)).max(8),
  }).strict(),
  verification: z.object({
    total: z.number().int().nonnegative(),
    evidence: z.array(z.object({
      command: z.string().max(60),
      outcome: z.enum(['passed', 'failed', 'pending']),
    }).strict()).max(4),
  }).strict(),
  steps: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  toolCallsByName: z.record(z.string().max(64), z.number().int().nonnegative())
    .refine(value => Object.keys(value).length <= 12),
  tokenUsage: tokenDeltaSchema,
}).strict()

export const recoveryCapsuleSchema = z.object({
  schemaVersion: z.literal(1),
  source: z.literal('DURABLE_EVENT_FOLD'),
  modelCallsUsed: z.literal(0),
  maxBytes: z.literal(RECOVERY_CAPSULE_MAX_BYTES),
  byteLength: z.number().int().nonnegative().max(RECOVERY_CAPSULE_MAX_BYTES),
  parentRunId: z.string().uuid(),
  objective: z.string().max(1_024),
  objectiveTruncated: z.boolean(),
  interruption: z.object({
    kind: z.literal('HOST_RESTART_INTERRUPTED'),
    boundarySeq: z.number().int().min(-1),
    asOfSeq: z.number().int().min(-1),
  }).strict(),
  runTree: z.object({
    coverage: z.literal('complete'),
    totalSessions: z.number().int().positive().max(65),
    sessions: z.array(z.object({
      sessionId: z.string().min(1).max(512),
      activationSeq: z.number().int().min(-1),
      terminalSeq: z.number().int().min(-1),
    }).strict()).min(1).max(65),
  }).strict().superRefine((value, context) => {
    if (value.totalSessions !== value.sessions.length) {
      context.addIssue({ code: 'custom', path: ['totalSessions'], message: 'totalSessions must match sessions length' })
    }
    if (new Set(value.sessions.map(entry => entry.sessionId)).size !== value.sessions.length) {
      context.addIssue({ code: 'custom', path: ['sessions'], message: 'run-tree session ids must be unique' })
    }
  }),
  lastAcceptedProgress: z.object({
    phase: z.enum(['investigating', 'implementing', 'verifying', 'recovering']),
    milestone: z.string().max(512),
    nextAction: z.string().max(512),
    currentHypothesis: z.string().max(512).optional(),
    risk: z.string().max(256).optional(),
  }).strict().optional(),
  workspace: z.object({
    baseline: z.object({
      head: z.string().max(128).optional(),
      statusSummary: z.string().max(1_024),
      truncated: z.boolean(),
    }).strict().optional(),
    activity: recoveryActivitySchema,
  }).strict(),
  budget: z.object({
    limitTokens: z.number().int().positive(),
    observedTokens: z.number().int().nonnegative(),
    remainingTokens: z.number().int().nonnegative(),
    exhausted: z.boolean(),
  }).strict().optional(),
  uncertainEffects: uncertainEffectLedgerSchema,
  continuation: z.object({
    action: z.enum(['CONTINUE_FROM_DURABLE_EVIDENCE', 'RECONCILE_UNCERTAIN_EFFECTS_THEN_CONTINUE']),
    replayPolicy: z.literal('DO_NOT_BLINDLY_REPLAY'),
    evidenceOnly: z.literal(true),
  }).strict(),
}).strict().superRefine((value, context) => {
  const actualBytes = Buffer.byteLength(JSON.stringify(value), 'utf8')
  if (actualBytes > RECOVERY_CAPSULE_MAX_BYTES) {
    context.addIssue({ code: 'custom', message: `recovery capsule exceeds ${String(RECOVERY_CAPSULE_MAX_BYTES)} bytes` })
  }
  if (actualBytes !== value.byteLength) {
    context.addIssue({ code: 'custom', path: ['byteLength'], message: `expected serialized byte length ${String(actualBytes)}` })
  }
})
export type RecoveryCapsule = z.infer<typeof recoveryCapsuleSchema>

const criterionRefSchema = reviewEvidenceSchema.shape.criteria.element.pick({ workstreamId: true, doneWhenIndex: true })
const claimSchema = reviewEvidenceSchema.shape.criteria.element.extend({ seq: z.number().int().nonnegative() })
export const planCheckSchema = z.object({
  sinceSeq: z.number().int().nonnegative(),
  stepsSinceEvidence: z.number().int().nonnegative(),
  stepCheckpointSeq: z.number().int().nonnegative().optional(),
  focus: criterionRefSchema.extend({
    asOfSeq: z.number().int().nonnegative(), nextExpected: z.string().max(256),
    doneWhen: z.string().max(512), latestClaim: claimSchema.optional(),
  }).optional(),
  reportedChange: z.object({
    seq: z.number().int().nonnegative(), planChanges: reviewEvidenceSchema.shape.planChanges,
    omitted: z.number().int().nonnegative(),
  }).strict().optional(),
  reportedRegression: z.object({
    previous: claimSchema, current: claimSchema, doneWhen: z.string().max(512),
  }).strict().optional(),
}).strict()
export type PlanCheck = z.infer<typeof planCheckSchema>

export const observationSchema = z.object({
  reasoning: reasoningReport.optional(),
  schemaVersion: z.literal(1),
  hostInstanceId: z.string().max(512),
  taskId: z.string().max(512),
  objective: z.string().max(8_192),
  status: z.enum([
    'COMPLETED', 'BLOCKED', 'APPROVAL_REQUIRED', 'QUESTION_REQUIRED',
    'SUPERVISOR_REQUIRED', 'MAJOR_CHECKPOINT', 'FAILED', 'ESCALATION_REQUIRED', 'WAITING',
  ]),
  workerState: workerStateSchema,
  stage: z.string().max(HANDOFF_STAGE_LIMIT),
  summary: z.string().max(2_048),
  files: z.array(z.string().max(HANDOFF_PATH_LIMIT)).max(HANDOFF_FILES_LIMIT),
  verification: z.array(verificationSchema).max(HANDOFF_VERIFICATION_LIMIT),
  /** Worker-supplied verification claims, never proof of Codex independent acceptance. */
  finalReview: finalReviewSchema.optional(),
  acceptanceStatus: z.enum(['UNVERIFIED', 'PASSED', 'FAILED']).optional(),
  executionAuthority: executionStateSchema.optional(),
  supervision: z.object({
    mode: supervisionModeSchema,
    terminalReview: z.enum(['STRUCTURED_EVIDENCE', 'INDEPENDENT_REQUIRED']),
    executionReviewContract: z.literal('execution-lease-v1').optional(),
    terminalReviewContract: z.literal('criteria-v1').optional(),
  }).strict().optional(),
  blocker: z.string().max(HANDOFF_BLOCKER_LIMIT).optional(),
  failure: z.object({
    kind: failureKindSchema,
    message: z.string().max(FAILURE_MESSAGE_LIMIT),
    retryable: z.boolean(),
    stale: z.boolean().optional(),
  }).optional(),
  wait: z.discriminatedUnion('reason', [
    z.object({ reason: z.literal('TIMEOUT'), timeoutMs: z.number().int().nonnegative() }),
    z.object({ reason: z.literal('PROGRESS') }),
  ]).optional(),
  approval: z.object({
    rpcId: z.string().max(INTERACTION_ID_LIMIT),
    approvalId: z.string().max(INTERACTION_ID_LIMIT),
    toolName: z.string().max(APPROVAL_TOOL_NAME_LIMIT),
    callId: z.string().max(INTERACTION_ID_LIMIT).optional(),
    reason: z.string().max(APPROVAL_REASON_LIMIT).optional(),
    truncated: z.literal(true).optional(),
    answerInWeb: z.literal(true).optional(),
  }).optional(),
  question: z.object({
    rpcId: z.string().max(INTERACTION_ID_LIMIT),
    questions: z.array(z.object({
      id: z.string().max(QUESTION_ID_LIMIT),
      question: z.string().max(QUESTION_TEXT_LIMIT),
      detail: z.string().max(QUESTION_DETAIL_LIMIT).optional(),
      header: z.string().max(QUESTION_HEADER_LIMIT).optional(),
      options: z.array(z.object({
        label: z.string().max(QUESTION_OPTION_LABEL_LIMIT),
        description: z.string().max(QUESTION_OPTION_DESCRIPTION_LIMIT).optional(),
      }).strict()).max(QUESTION_OPTIONS_LIMIT).optional(),
      multiSelect: z.boolean().optional(),
      intent: z.object({ kind: z.literal('plan-review'), approve: z.string().max(QUESTION_OPTION_LABEL_LIMIT) }).strict().optional(),
    }).strict()).max(QUESTION_COUNT_LIMIT),
    truncated: z.literal(true).optional(),
    answerInWeb: z.literal(true).optional(),
  }).strict().optional(),
  failureSignature: z.string().max(HANDOFF_FAILURE_SIGNATURE_LIMIT).optional(),
  reportedFailureBudget: z.object({
    exhausted: z.literal(true),
    count: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().optional(),
  }).strict().optional(),
  attemptedHypotheses: z.array(z.string().max(HANDOFF_HYPOTHESIS_LIMIT)).max(HANDOFF_HYPOTHESES_LIMIT).optional(),
  artifacts: z.array(artifactSchema).max(HANDOFF_ARTIFACTS_LIMIT),
  handoffTruncated: z.object({
    fields: z.array(z.enum([
      'stage', 'summary', 'files', 'verification', 'blocker', 'failureSignature', 'attemptedHypotheses', 'artifacts',
    ])).max(8),
  }).strict().optional(),
  telemetry: z.object({
    asOfSeq: z.number().int().min(-1),
    tokenUsage: telemetryTokenUsageSchema.optional(),
    sessionStats: telemetrySessionStatsSchema.optional(),
    subagent: telemetrySubagentSchema.optional(),
  }).optional(),
  budget: z.object({
    limitTokens: z.number().int().positive(),
    observedTokens: z.number().int().nonnegative(),
    remainingTokens: z.number().int().nonnegative(),
    exhausted: z.boolean(),
    status: z.enum(['ACTIVE', 'EXHAUSTED', 'REQUEST_REJECTED', 'OVERSHOT']),
    overshootTokens: z.number().int().nonnegative(),
    coverage: z.enum(['root_session', 'run_tree']),
    enforcement: z.literal('DSH_HOST_RUNTIME'),
    overshootBound: z.literal('IN_FLIGHT_MODEL_RESPONSES'),
    sessions: z.number().int().nonnegative().optional(),
    uncachedInputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    cacheReadTokens: z.number().int().nonnegative().optional(),
    cacheWriteTokens: z.number().int().nonnegative().optional(),
  }).strict().optional(),
  usageMonitor: z.object({
    source: z.literal('dsh-usage-monitor'),
    authoritativeForBudget: z.literal(false),
    available: z.boolean(),
    found: z.boolean(),
    scope: z.literal('session_lifetime'),
    includesDescendants: z.literal(false),
    sessionRawTokens: z.number().int().nonnegative().optional(),
    requestCount: z.number().int().nonnegative().optional(),
    warning: z.string().max(256).optional(),
  }).strict().optional(),
  recovery: z.object({
    kind: z.enum(['REATTACHED', 'CONTINUATION_REQUIRED']),
    reason: z.string().max(256),
    parentRunId: z.string().uuid().optional(),
  }).strict().optional(),
  resumeMemory: z.object({
    checkpointBehindPlan: z.boolean().optional(),
    source: z.literal('WORKER_REPORTED'), revision: z.number().int().positive(),
    seq: z.number().int().nonnegative(), conflicts: z.number().int().nonnegative(),
    status: z.string().max(384), evidence: z.string().max(384), verification: z.string().max(384),
    unknowns: z.string().max(384), nextStep: z.string().max(384),
  }).strict().optional(),
  recoveryCapsule: recoveryCapsuleSchema.optional(),
  projectActivity: projectActivitySchema.optional(),
  progress: progressHeartbeatSchema.optional(),
  planCheck: planCheckSchema.optional(),
  verificationRetry: z.object({
    source: z.literal('ROOT_BASH_RESULT'),
    command: z.string().min(1).max(60),
    firstResultSeq: z.number().int().nonnegative(),
    secondResultSeq: z.number().int().nonnegative(),
  }).strict().optional(),
  reviewSignals: z.object({
    source: z.literal('HOST_EVENT_FOLD'),
    reasons: z.array(z.enum(['WATCHED_PATH_CHANGED', 'NEGATIVE_VERIFICATION', 'WORKER_MILESTONE',
      'SUMMARY_MISSING', 'SUMMARY_INCOMPLETE', 'SUMMARY_INVALID', 'ACTIVITY_COVERAGE_GAP', 'UNRESOLVED_REVIEW_ISSUES'])).max(8),
    watchedFiles: z.array(z.string().max(256)).max(16),
    summaryCoverage: z.enum(['MISSING', 'INCOMPLETE', 'INVALID', 'PROVIDED']),
    activityCoverage: z.enum(['complete', 'partial']),
  }).strict().optional(),
  supervisorProgress: supervisorProgressSchema.optional(),
  pendingRisks: z.object({
    total: z.number().int().positive(),
    entries: z.array(z.object({
      boundarySeq: z.number().int().nonnegative(),
      riskLevel: z.enum(['high', 'critical']),
      milestone: z.string().max(512),
      risk: z.string().max(512).optional(),
      nextAction: z.string().max(512),
    }).strict()).max(4),
    truncated: z.boolean(),
  }).strict().optional(),
  decision: decisionOutcomeSchema.optional(),
  decisionShadow: decisionOutcomeSchema.extend({ differs: z.boolean() }).optional(),
  journal: z.object({
    recorded: z.boolean(),
    recordId: z.string().max(512),
    created: z.boolean().optional(),
    warning: z.string().max(512).optional(),
  }).strict().optional(),
  asOfSeq: z.number().int().min(-1),
  boundarySeq: z.number().int().min(-1),
  /** Durable accepted supervisor_handoff tool-result boundary, when terminal state came from a handoff. */
  handoffSeq: z.number().int().min(-1).optional(),
  handoffTime: z.number().nonnegative().optional(),
  sessionId: z.string().max(512),
  runId: z.string().max(512),
})
export type Observation = z.infer<typeof observationSchema>

const packetTextSchema = z.string().max(32_768)
const packetListSchema = z.array(z.string().max(4_096)).max(64)

export const EXECUTION_BRIEF_MAX_BYTES = 16_384
export const EXECUTION_BRIEF_MAX_WORKSTREAMS = 5

const workstreamSchema = z.object({
  id: z.string().regex(/^[A-Z][A-Z0-9_-]{0,15}$/)
    .describe('Uppercase short id: 1-16 characters matching /^[A-Z][A-Z0-9_-]{0,15}$/. Example: AUTH.'),
  outcome: z.string().min(1).max(512).describe('Observable outcome owned by this workstream.'),
  scopeHints: z.array(z.string().min(1).max(256)).max(12).optional(),
  evidenceToGather: z.array(z.string().min(1).max(512)).max(8).optional(),
  dependsOn: z.array(z.string().regex(/^[A-Z][A-Z0-9_-]{0,15}$/)).max(4).optional(),
  delegation: z.enum(['root', 'child_candidate'])
    .describe('Planning hint only; Root owns the decision to delegate.'),
  doneWhen: z.array(z.string().min(1).max(512)).min(1).max(8)
    .describe('One to eight observable completion conditions.'),
}).strict()

interface ExecutionBriefFields {
  workstreams: Array<z.infer<typeof workstreamSchema>>
  integration: string[]
}

function validateExecutionBrief(value: ExecutionBriefFields, context: z.RefinementCtx): void {
  const byId = new Map<string, z.infer<typeof workstreamSchema>>()
  for (const [index, stream] of value.workstreams.entries()) {
    if (byId.has(stream.id)) {
      context.addIssue({ code: 'custom', path: ['workstreams', index, 'id'], message: `duplicate workstream id ${stream.id}` })
    }
    byId.set(stream.id, stream)
  }
  for (const [index, stream] of value.workstreams.entries()) {
    for (const dependency of stream.dependsOn ?? []) {
      if (dependency === stream.id) {
        context.addIssue({ code: 'custom', path: ['workstreams', index, 'dependsOn'], message: 'workstream cannot depend on itself' })
      } else if (!byId.has(dependency)) {
        context.addIssue({ code: 'custom', path: ['workstreams', index, 'dependsOn'], message: `unknown dependency ${dependency}` })
      }
    }
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false
    if (visited.has(id)) return true
    visiting.add(id)
    const stream = byId.get(id)
    if (stream !== undefined && (stream.dependsOn ?? []).some(dependency => !visit(dependency))) return false
    visiting.delete(id)
    visited.add(id)
    return true
  }
  if ([...byId.keys()].some(id => !visit(id))) {
    context.addIssue({ code: 'custom', path: ['workstreams'], message: 'workstream dependencies must be acyclic' })
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > EXECUTION_BRIEF_MAX_BYTES) {
    context.addIssue({ code: 'custom', message: `execution brief exceeds ${String(EXECUTION_BRIEF_MAX_BYTES)} bytes` })
  }
}

// Input-only. Each component becomes one independently addressable doneWhen.
const partText = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n]+$/)
const componentSchema = z.object({
  name: partText(48).regex(/^[^\[\]]+$/),
  purpose: partText(80),
  interfaces: partText(100),
  target: partText(120),
  verify: partText(104),
}).strict()
// General work units use the same criterion indices as component specs.
const unitSchema = z.object({
  name: partText(40).regex(/^[^\[\]]+$/),
  purpose: partText(64), inputs: partText(76), outputs: partText(76),
  limits: partText(84), verify: partText(96),
}).strict()
const componentStream = workstreamSchema.extend({
  units: z.array(unitSchema).min(1).max(7).optional()
    .describe('General tasks. Independent outcomes with purpose, inputs, outputs, limits and a reproducible check. Use units or components per stream.'),
  components: z.array(componentSchema).min(1).max(7).optional()
    .describe('Reviewed tasks. One per independently verifiable part. Existing doneWhen items plus components must fit eight slots.'),
}).superRefine((stream, ctx) => {
  if (stream.units && stream.components) {
    ctx.addIssue({ code: 'custom', path: ['units'], message: 'choose either units or components in one stream' })
  }
  const items = stream.units ?? stream.components
  if (!items) return
  const field = stream.units ? 'units' : 'components'
  if (stream.doneWhen.length + items.length > 8) {
    ctx.addIssue({ code: 'custom', path: [field], message: 'doneWhen plus checks exceeds 8; split this workstream' })
  }
  const seen = new Set<string>()
  for (const [i, component] of items.entries()) {
    const key = component.name.normalize('NFKC').toLowerCase()
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [field, i, 'name'], message: 'duplicate name in workstream' })
    seen.add(key)
  }
  if (!stream.outcome.trim() || stream.doneWhen.some(item => !item.trim())) {
    ctx.addIssue({ code: 'custom', message: 'component work needs a nonblank outcome and system checks' })
  }
})

const executionBriefFields = {
  deliverable: partText(384).optional().describe('Whole result the user can use, including form and completion boundary.'),
  reviewEverySteps: z.number().int().min(1).max(48).optional()
    .describe('Reviewed only. Completed steps without fresh progress evidence before a reminder. Default 12. Does not affect risk triggers or permissions.'),
  workstreams: z.array(workstreamSchema).min(1).max(EXECUTION_BRIEF_MAX_WORKSTREAMS),
  integration: z.array(z.string().min(1).max(512)).min(1).max(12),
}

/** Codex-authored semantic decomposition accepted by dsh_task. */
export const executionBriefInputSchema = z.object({
  ...executionBriefFields,
  workstreams: z.array(componentStream).min(1).max(EXECUTION_BRIEF_MAX_WORKSTREAMS),
}).strict().superRefine((value, context) => {
  validateExecutionBrief(value, context)
  if (value.workstreams.some(s => s.units) && !value.deliverable) {
    context.addIssue({ code: 'custom', path: ['deliverable'], message: 'units require an explicit final deliverable' })
  }
  if (value.deliverable) {
    value.workstreams.forEach((s,i) => {
      if (!s.units && !s.components && (!s.outcome.trim() || s.doneWhen.some(item => !item.trim()))) {
        context.addIssue({ code: 'custom', path: ['workstreams', i], message: 'supply a nonblank outcome and checks' })
      }
    })
  }
  if ((value.deliverable || value.workstreams.some(s => s.components)) && value.integration.some(item => !item.trim())) {
    context.addIssue({ code: 'custom', path: ['integration'], message: 'structured work needs nonblank integration checks' })
  }
})

/** Durable form, including whether Codex supplied a decomposition or the gateway used one-stream fallback. */
export const executionBriefSchema = z.object({
  schemaVersion: z.literal(1),
  source: z.enum(['CODEX_COMPILED', 'SINGLE_STREAM_FALLBACK']),
  ...executionBriefFields,
}).strict().superRefine(validateExecutionBrief)
export type ExecutionBriefInput = z.infer<typeof executionBriefInputSchema>
export type ExecutionBrief = z.infer<typeof executionBriefSchema>

/** Public success receipt returned after Host-side atomic task admission. */
const sharedContextSchema = z.object({
  projectDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  origin: z.enum(['CODEX_TASK', 'RECOVERY_CONTINUATION']),
  rationale: z.string().max(768).optional(),
  agreement: z.string().max(3000),
  state: z.enum(['checked', 'absent', 'unavailable']),
  notes: z.array(z.string().max(4096)).max(16),
  excluded: z.number().int().nonnegative(), omitted: z.number().int().nonnegative(),
  parentCheckpoint: z.string().max(6000).optional(),
}).strict()

export const taskAdmissionReceiptSchema = z.object({
  modelPlan: modelPlanSchema.optional(),
  boardKey: z.string().regex(/^[0-9a-f]{20}$/).optional().describe('Local board fragment #run=<boardKey>. No Host credential or control authority.'),
  sharedContext: sharedContextSchema.optional(),
  schemaVersion: z.literal(1),
  hostInstanceId: z.string().min(1).max(512),
  sessionId: z.string().min(1).max(512),
  /** Temporary compatibility alias; equal to sessionId. */
  taskId: z.string().min(1).max(512),
  requestId: z.string().uuid(),
  runId: z.string().uuid(),
  objective: z.string().min(1).max(8_192),
  writerMode: z.enum(['writer', 'read_only']),
  supervisionMode: supervisionModeSchema,
  executionReviewContract: z.literal('execution-lease-v1').optional(),
  terminalReviewContract: z.literal('criteria-v1').optional(),
  reviewWatchPaths: reviewWatchPathsSchema.optional(),
  agentPreset: z.enum(['standard', 'code']),
  instructionProfile: z.literal('engineering-v1'),
  executionBrief: z.object({
    source: z.enum(['CODEX_COMPILED', 'SINGLE_STREAM_FALLBACK']),
    reviewEverySteps: executionBriefFields.reviewEverySteps,
    criterionCount: z.number().int().min(1).max(40).optional(),
    workstreamCount: z.number().int().min(1).max(EXECUTION_BRIEF_MAX_WORKSTREAMS),
    workstreamIds: z.array(z.string().regex(/^[A-Z][A-Z0-9_-]{0,15}$/))
      .min(1).max(EXECUTION_BRIEF_MAX_WORKSTREAMS),
  }).strict(),
  accepted: z.literal(true),
  /** True when requestId idempotency returned the pre-existing durable admission. */
  reconciled: z.boolean(),
  admissionBoundarySeq: z.number().int().min(-1),
  /** Exact lower-bound cursor for the first dsh_wait call. */
  initialWaitAfterAsOfSeq: z.number().int().min(-1),
  /** Diagnostic latest event observed while producing this receipt. */
  observedAsOfSeq: z.number().int().min(-1),
  /** @deprecated Use initialWaitAfterAsOfSeq for first wait and observedAsOfSeq for diagnostics. */
  asOfSeq: z.number().int().min(-1),
  tokenBudget: z.object({ maxTokens: z.number().int().positive() }).strict().optional(),
  recoveryCapsuleAccepted: z.literal(true).optional(),
  disconnectBehavior: z.literal('HOST_CONTINUES'),
}).strict()
export type TaskAdmissionReceipt = z.infer<typeof taskAdmissionReceiptSchema>

export const taskPacketV1Schema = z.object({
  schemaVersion: z.literal(1),
  taskId: z.string().min(1).max(512),
  completionToken: z.string().min(1).max(512),
  objective: z.string().min(1).max(8_192),
  writerMode: z.enum(['writer', 'read_only']),
  context: packetTextSchema.optional(),
  allowedScope: packetListSchema.optional(),
  constraints: packetListSchema.optional(),
  acceptanceCriteria: packetListSchema.optional(),
  verification: packetListSchema.optional(),
  escalationConditions: packetListSchema.optional(),
}).strict()

export const taskPacketV2Schema = z.object({
  modelPlan: modelPlanSchema.optional(),
  sharedContext: sharedContextSchema.optional(),
  schemaVersion: z.literal(2),
  /** Deterministic supervisor instruction profile pinned when this run was admitted. */
  instructionProfile: z.literal('engineering-v1').optional(),
  sessionId: z.string().min(1).max(512),
  runId: z.string().uuid(),
  completionToken: z.string().uuid(),
  objective: z.string().min(1).max(8_192),
  writerMode: z.enum(['writer', 'read_only']),
  /** Durable supervision strength. Optional only for packets admitted before this field existed. */
  supervisionMode: supervisionModeSchema.optional(),
  executionReviewContract: z.literal('execution-lease-v1').optional(),
  terminalReviewContract: z.literal('criteria-v1').optional(),
  reviewWatchPaths: reviewWatchPathsSchema.optional(),
  executionBrief: executionBriefSchema.optional(),
  requestId: z.string().uuid().optional(),
  requestDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  budget: z.object({
    /** Provider-reported uncached input + cache read/write + output across the run tree. */
    maxTokens: z.number().int().positive(),
  }).strict().optional(),
  parentRunId: z.string().uuid().optional(),
  recoveryCapsule: recoveryCapsuleSchema.optional(),
  baseline: z.object({
    head: z.string().max(256).optional(),
    statusSummary: z.string().max(4_096),
  }).strict().optional(),
  context: packetTextSchema.optional(),
  allowedScope: packetListSchema.optional(),
  constraints: packetListSchema.optional(),
  acceptanceCriteria: packetListSchema.optional(),
  verification: packetListSchema.optional(),
  escalationConditions: packetListSchema.optional(),
  authority: z.object({
    maxDirectChildren: z.number().int().min(0).max(64).optional(),
    preAuthorizedActions: packetListSchema.optional(),
    preAuthorizedDecisionCategories: z.array(z.enum(DECISION_CATEGORIES)).max(10).optional(),
  }).strict().optional(),
  decisionPolicy: z.object({
    activeVersion: z.string().min(1).max(128),
    activeDigest: z.string().regex(/^[0-9a-f]{64}$/),
    shadowVersion: z.string().min(1).max(128).optional(),
    shadowDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  }).strict().optional(),
  /** Migration-only alias for workers that still read the v1 taskId field. */
  taskId: z.string().min(1).max(512).optional(),
}).strict().superRefine((value, context) => {
  if (value.parentRunId !== undefined && value.recoveryCapsule === undefined) {
    context.addIssue({ code: 'custom', path: ['recoveryCapsule'], message: 'parentRunId requires recoveryCapsule' })
  } else if (value.recoveryCapsule !== undefined && value.parentRunId === undefined) {
    context.addIssue({ code: 'custom', path: ['parentRunId'], message: 'recoveryCapsule requires parentRunId' })
  } else if (value.recoveryCapsule !== undefined && value.recoveryCapsule.parentRunId !== value.parentRunId) {
    context.addIssue({ code: 'custom', path: ['recoveryCapsule', 'parentRunId'], message: 'recoveryCapsule parentRunId must match task parentRunId' })
  }
})

export const taskPacketSchema = z.discriminatedUnion('schemaVersion', [taskPacketV1Schema, taskPacketV2Schema])
export type TaskPacketV1 = z.infer<typeof taskPacketV1Schema>
export type TaskPacketV2 = z.infer<typeof taskPacketV2Schema>
export type TaskPacket = z.infer<typeof taskPacketSchema>

export interface PendingApproval {
  rpcId: string
  approvalId: string
  toolName: string
  callId?: string
  reason?: string
  truncated?: true
  answerInWeb?: true
}

export interface PendingQuestion {
  rpcId: string
  questions: Array<{
    id: string
    question: string
    detail?: string
    header?: string
    options?: Array<{ label: string; description?: string }>
    multiSelect?: boolean
    intent?: { kind: 'plan-review'; approve: string }
  }>
  truncated?: true
  answerInWeb?: true
}

export interface TaskRuntimeState {
  hostInstanceId: string
  /** Authoritative session cwd, used only to make project-activity paths relative and contained. */
  cwd?: string
  /** Durable DSH agent preset that defines this session's tools, prompt, and capabilities. */
  agentPreset?: string
  events: readonly DshEvent[]
  workerState: WorkerState
  pendingApproval?: PendingApproval
  pendingQuestion?: PendingQuestion
  hostError?: string
  telemetry?: {
    asOfSeq: number
    tokenUsage?: z.infer<typeof telemetryTokenUsageSchema>
    sessionStats?: z.infer<typeof telemetrySessionStatsSchema>
    subagent?: z.infer<typeof telemetrySubagentSchema>
  }
}

export interface DshEvent {
  type: string
  seq: number
  time: number
  data: unknown
}

export const TASK_PACKET_START = '<dsh-supervised-task>'
export const TASK_PACKET_END = '</dsh-supervised-task>'
