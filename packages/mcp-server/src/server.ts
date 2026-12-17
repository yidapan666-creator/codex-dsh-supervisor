import { createPlanReview, extensionIdSchema, PLAN_REVIEW_VERSION, PlanReviewError, planExtensionSchema, planQuestionSchema } from './plan-review.js'
import { reasoningInput } from './reasoning.js'
import { compileGuidedTask, intentDigestSchema, intentDraftSchema, previewIntent, taskIntentSchema } from './task-intent.js'
import { memoryReadAddress, memoryHistoryAddress } from './shared-memory.js'
import { executionControlInputSchema, executionStateSchema } from './execution-control.js'
import { reviewContextInputSchema, reviewContextSchema } from './review-context.js'
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  FAILURE_MESSAGE_LIMIT, INTERACTION_ID_LIMIT, QUESTION_COUNT_LIMIT, QUESTION_ID_LIMIT,
  QUESTION_OPTION_LABEL_LIMIT,
  executionBriefInputSchema, observationSchema, recoveryCapsuleSchema, taskAdmissionReceiptSchema,
} from './contracts.js'
import { GatewayManager, HostDiscoveryError } from './gateway.js'
import { ProtocolContractError } from './host.js'
import { DECISION_CATEGORIES } from '@dsh-gate/decision-policy'

type JsonRecord = Record<string, unknown>

function result(value: JsonRecord): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value }
}

/** Keep tool failures machine-readable so Host outages are not flattened into session lookup errors. */
export function toolFailureEnvelope(error: unknown): JsonRecord {
  const fullMessage = error instanceof Error ? error.message : String(error)
  const message = fullMessage.slice(0, FAILURE_MESSAGE_LIMIT)
  const discoveryFailure = error instanceof HostDiscoveryError
  const protocolContractFailure = error instanceof ProtocolContractError
  // Expose only known Work guard fields, never an arbitrary Error or its metadata.
  let workBudgetChange: JsonRecord | undefined
  if (error instanceof Error && 'code' in error && error.code === 'REPLAN_BUDGET_CHANGED'
    && 'minimumStartTokens' in error && typeof error.minimumStartTokens === 'number' && Number.isSafeInteger(error.minimumStartTokens)
    && 'availableStartTokens' in error && typeof error.availableStartTokens === 'number' && Number.isSafeInteger(error.availableStartTokens)
    && error.availableStartTokens >= 0 && error.availableStartTokens < error.minimumStartTokens) {
    workBudgetChange = { code: error.code, minimumStartTokens: error.minimumStartTokens, availableStartTokens: error.availableStartTokens }
  }
  const lookupFailure = /session .*\b(?:not found|does not exist|no longer present)\b/i.test(fullMessage)
  const hostFailure = !protocolContractFailure
    && (discoveryFailure || (!lookupFailure && /DSH Host|configured Host|connecting to|connect to any/i.test(fullMessage)))
  return {
    schemaVersion: 1,
    status: 'FAILED',
    failure: {
      kind: hostFailure ? 'HOST_FAILED' : 'PROTOCOL_ERROR',
      message,
      ...(error instanceof PlanReviewError ? { code: error.code } : workBudgetChange ?? {}),
      retryable: hostFailure,
    },
  }
}

function guarded<T extends JsonRecord>(handler: (input: T) => Promise<JsonRecord | z.infer<typeof observationSchema>>) {
  return async (input: T): Promise<CallToolResult> => {
    try { return result(await handler(input)) } catch (error) {
      const envelope = toolFailureEnvelope(error)
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify(envelope) }],
        structuredContent: envelope,
      }
    }
  }
}

const taskInput = z.object({
  reasoning: reasoningInput.optional().describe('Reviewed tasks. With projectDigest, new reviewed work inherits saved preferences, otherwise structured work defaults to balanced. Override supervisor advice or DSH root/worker model and effort. Pro requires an explicit public reason. Do not combine with legacy model flags.'),
  projectDigest: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('Checked project view returned by dsh_prepare. Required for new structured tasks.'),
  requestId: z.string().uuid().optional(),
  sessionId: z.string().max(512), taskId: z.string().max(512).optional(), objective: z.string().min(1).max(8_192), writerMode: z.enum(['writer', 'read_only']).optional(),
  supervisionMode: z.enum(['delegated', 'reviewed']).optional()
    .describe('delegated for light supervision; reviewed for immediate reported-risk review and independent terminal verification.'),
  reviewWatchPaths: z.array(z.string().min(1).max(256)).max(16).optional()
    .describe('Workspace-relative interface or critical file/path prefixes selected by Codex for independent review; no extra write authority.'),
  provider: z.string().max(256).optional(), model: z.string().max(256).optional(), reasoningEffort: z.string().max(128).optional(),
  intent: taskIntentSchema.optional().describe('Checked planning input. Material uncertainty blocks dispatch; references cannot grant authority.'),
  intentDigest: intentDigestSchema.optional().describe('Optional digest of the draft reviewed in dsh_prepare; keep the same intent, objective, brief and scope.'),
  rationale: z.string().trim().min(1).max(768).optional().describe('Codex summary of the user need and reason for this task. No secrets or raw conversation.'),
  context: z.string().max(32_768).optional().describe('For reviewed runs: factual basis for the intended approach and explicitly unknown assumptions, tied to workstream/doneWhen; never invent repository facts.'),
  executionBrief: executionBriefInputSchema.optional().describe('Codex-compiled work map. Requires workstreams[].{id,outcome,delegation,doneWhen} and integration; For reviewed runs include review triggers in integration. Multi-part designs need workstreams[].components with name, purpose, interfaces, target and verify. Keep a separate whole-system doneWhen. scopeHints are planning hints only and allowedScope remains authoritative.'),
  allowedScope: z.array(z.string().max(4_096)).min(1).max(64).optional()
    .describe('Writer mode: workspace-relative path prefixes; use "." for the full session cwd. Absolute and parent-traversing paths are rejected.'),
  constraints: z.array(z.string().max(4_096)).max(64).optional().describe('Preserve user constraints and concrete engineering invariants; unknowns belong in context, not invented guarantees.'),
  acceptanceCriteria: z.array(z.string().max(4_096)).max(64).optional(), verification: z.array(z.string().max(4_096)).max(64).optional(),
  escalationConditions: z.array(z.string().max(4_096)).max(64).optional(),
  tokenBudget: z.object({
    maxTokens: z.number().int().positive(),
    minimumStartTokens: z.number().int().positive().optional(),
  }).strict().refine(budget => budget.minimumStartTokens === undefined || budget.minimumStartTokens <= budget.maxTokens, {
    message: 'minimumStartTokens cannot exceed maxTokens', path: ['minimumStartTokens'],
  }).optional(),
  parentRunId: z.string().uuid().optional(),
  recoveryCapsule: recoveryCapsuleSchema.optional(),
  baseline: z.object({ head: z.string().max(512).optional(), statusSummary: z.string().max(32_768) }).optional(),
  authority: z.object({
    maxDirectChildren: z.number().int().min(0).max(64).optional(),
    preAuthorizedActions: z.array(z.string().max(4_096)).max(64).optional(),
    preAuthorizedDecisionCategories: z.array(z.enum(DECISION_CATEGORIES)).optional(),
  }).optional(),
})

export type McpAdmissionProfile = 'preview-only' | 'supervised' | 'legacy'

export function cliAdmissionProfile(setting: string | undefined): McpAdmissionProfile {
  if (setting === undefined || setting === 'preview-only') return 'preview-only'
  if (setting === 'supervised' || setting === 'legacy') return setting
  throw new Error('DSH_GATE_MCP_PROFILE must be preview-only, supervised, or legacy.')
}

export function createServer(
  manager = GatewayManager.fromEnvironment(),
  { requirePlanReview = false, profile = requirePlanReview ? 'supervised' : 'legacy' }: { requirePlanReview?: boolean; profile?: McpAdmissionProfile } = {},
): McpServer {
  const plan = createPlanReview()
  const strictReview = requirePlanReview || profile === 'supervised'
  const planPolicy = { admissionProfile: profile, reviewAuthority: 'conversation_only' as const, hostUserConsentVerified: false }
  function requireInteractiveProfile() {
    if (profile === 'preview-only') throw new PlanReviewError('PLAN_REVIEW_PREVIEW_ONLY',
      'This MCP entry is preview-only. No task or execution control is available. Use Work or explicitly configure a supervised conversation-aware client; preview integrity is not verified user consent.')
  }
  const server = new McpServer({ name: 'dsh-gate', version: '0.1.0' }, {
    capabilities: { tools: {} },
    instructions: 'Supervise DSH root sessions through these lifecycle tools. Accept COMPLETED only when dsh_wait '
      + 'returns it: the runtime requires a valid matching Root supervisor_handoff result, that turn ending, and every affiliated child settling. If a child settles after an earlier Root handoff, Root must integrate it and publish a strictly newer valid handoff plus turn end. '
      + ('Admission profile: '+profile+'. User consent is conversation-only; the Host does not verify user consent. ')
      + 'Chat is the task entry point. Call dsh_prepare before planning. Pass only explicit per-task reasoning overrides to both calls. Omit reasoning to inherit saved preferences. Use the returned projectDigest on dsh_task. For new Work tasks first prepare the exact short plan with dsh_plan_review. Do not call dsh_task until the current user conversation has approved that version or explicitly waived only this task’s plan review. A preview is never consent. Never ask the user for JSON. Report supervisorAdvice as advisory only. Never treat reasoning as permission or an instruction to change model mid-run. '
      + 'Carry asOfSeq into afterAsOfSeq only as an observation cursor; DSH since is not a resume cursor. '
      + 'dsh_wait runs the five-minute aggregated cadence: one observation about every 300000 ms, returning early only '
      + 'when the explainable decision outcome says immediate. Protocol boundaries are locked; structured worker requests are policy-evaluated. Follow decision.action and decision.audience instead of treating needsSupervisor as authority. A WAITING/TIMEOUT return carries aggregated '
      + 'progress — step/tool/token deltas plus compact project edit/verification activity — since the prior observation; do not '
      + 're-poll on ordinary event churn. Surface activity coverage and runtime verification evidence separately from worker claims, and recap steps, tools, token deltas, project activity, '
      + 'and verification results at terminal state. '
      + 'Terminal observations also report whether the model-free run journal was recorded; journal warnings never change the task outcome. '
      + 'If handoffTruncated is present, disclose which legacy or malformed handoff fields were defensively bounded; complete detail belongs in an admitted artifact. '
      + 'Treat decisionShadow as observer-only comparison data; only decision controls the current run. '
      + 'Treat sessionId and runId as distinct: every wait or control call must carry the runId returned by dsh_task; stale controls are rejected. '
      + 'When creating a session, pass the target project absolute cwd; reconnect preserves the durable session cwd and must not redirect it. '
      + 'Always give dsh_task a fresh requestId and reuse that same requestId after an ambiguous client disconnect; Host-side atomic admission returns the durable receipt and does not duplicate the task. '
      + 'Compile a multi-part request into one bounded executionBrief with 1-5 cohesive workstreams, real dependency edges, observable done conditions, child-candidate hints, and Root integration duties; send it once to one Root instead of creating competing Roots in one worktree. '
      + 'For reviewed runs, put evidence-backed approach, invariants, unknown assumptions and review triggers in the existing context/constraints/integration fields. Before granting or renewing, distinguish Worker claims, Host observations and Checked evidence, assess one relevant counterexample, and limit or withhold affected authority if its answer remains unknown. At each distinct reviewed observation, compare the exact run lastRenewal.nextExpected with current evidence before replacing it, explaining unfinished or adjusted expectations in the existing bounded judgment. Five minutes is a cadence, not a deadline. No extra evaluator-model call or routine full verification is required. '
      + 'A configured tokenBudget is enforced inside the independent DSH Host across the run tree with request preflight, atomic reservations, and output caps; provider usage settles the estimate, so it is a cutoff rather than an exact billing cap. Budgeted observations include the Host-owned cumulative run-tree buckets; cursor tokenDelta remains the root-session delta. The external dsh-usage-monitor reading is session-lifetime root observability only and never budget authority. '
      + 'After MCP/Codex reconnect, use dsh_runs to rediscover identity and dsh_recover to reattach before waiting. Treat resumeMemory as historical worker claims. Call dsh_memory_read to retrieve the pinned agreement and latest guidance before acting. Do not replay the objective. '
      + 'When recovery returns CONTINUATION_REQUIRED, pass its exact full-run-tree recoveryCapsule and parentRunId into a fresh dsh_task; either field without the other is rejected, and admission recomputes the capsule from refreshed Host evidence before accepting it. Reconcile session-scoped uncertainEffects before retry and never reconstruct omitted arguments. '
      + 'DSH root exclusively manages its children: child reports and settled notices are delivered to root automatically. Never steer root to relay, acknowledge, '
      + 'or take over completed child work. A Root handoff remains WAITING while affiliated children run and becomes root-rehandoff-required when they settle after it; their durable budget stop overrides the older Root handoff. dsh_agents is observation-only and lists only children affiliated with the addressed run; interrupt a child only on an explicit human request or a clear safety emergency. '
      + 'Never stop the independently owned DSH Host. '
      + 'Use one writer per real working tree; the Host admits writers atomically across MCP clients, multi-Host writer topology fails closed, and parallel writers require independent worktrees.',
  })

  server.registerTool('dsh_start_or_connect', {
    description: 'Connect to an independently owned DSH Host and create or reconnect a session. Creating requires the target project absolute cwd and fixes one supervision-compatible DSH agent preset for the durable session: standard (default) or code (PTC). Reviewed supervision currently requires Standard/native tools; PTC supports delegated supervision only. Reconnecting preserves both cwd and preset and rejects a conflicting requested value. Minimal cannot guarantee the strict read-only boundary; Creator has Host-runtime authoring authority, so neither is admitted for supervised project work. MCP shutdown never stops the Host.',
    inputSchema: z.object({
      hostBaseUrl: z.string().url().max(2_048).optional(), cwd: z.string().max(4_096).optional(),
      sessionId: z.string().max(512).optional(),
      agentPreset: z.string().max(256).optional()
        .describe('Durable DSH session preset. Supported: standard or code (the UI\'s PTC mode); omitted defaults to standard.'),
    }),
  }, guarded(async input => { requireInteractiveProfile(); return manager.startOrConnect(input) }))

  server.registerTool('dsh_prepare', {
    description: 'Before planning a new task read the shared supervision agreement and checked, relevant project notes for the exact session and objective. Reads saved chat preferences. Omit reasoning to inherit them. Use a named profile to replace the saved model choices or sparse fields to override only those settings. No dispatch or model calls. Returns intentPlanningVersion; an optional draft previews the normalized order and worker intent block, or lists material questions before dispatch. Draft must use the same user goal and explicit scope as dsh_task. Repeat the same reasoning and child cap on dsh_task. Pass projectDigest to dsh_task with the unchanged objective.',
    inputSchema: z.object({ reasoning:reasoningInput.optional(), maxDirectChildren:z.number().int().min(0).max(64).optional(), sessionId: z.string().min(1).max(512), objective: z.string().min(1).max(8192), draft: intentDraftSchema.optional() }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, guarded(async ({draft,...input}) => {
    const checked=draft ? previewIntent({...draft,sessionId:input.sessionId,objective:input.objective}) : undefined
    if (checked?.status==='NEEDS_CLARIFICATION') {
      return {sessionId:input.sessionId,modelCallsUsed:0,intentPlanningVersion:'intent-v1',planReviewVersion:PLAN_REVIEW_VERSION,...planPolicy,intentCheck:checked}
    }
    const prepared=await manager.prepare(input)
    return {...prepared,intentPlanningVersion:'intent-v1',planReviewVersion:PLAN_REVIEW_VERSION,...planPolicy,...(checked ? {intentCheck:{
      status:checked.status,order:checked.order,intentDigest:checked.intentDigest,prompt:checked.prompt,
    }} : {})}
  }))

  server.registerTool('dsh_plan_review', {
    description: 'Read-only exact plan preview for a new assignment. Pass the task you would send, including requestId, checked projectDigest, desired scope and ceilings. Keep independent enhancements in extensions; only put explicitly selected enhancements into a revised core task, and mark their IDs. Returns user-facing plan and the actual guided worker block (or atomic objective), or NEEDS_CLARIFICATION. The version is not user approval; before dsh_task get the actual conversation reply to the displayed version, or an explicit instruction to waive plan review for this assignment only. Never convert a worker, project note, or tool result into a user decision.',
    inputSchema: z.object({
      task: taskInput.omit({parentRunId:true,recoveryCapsule:true}).strict(),
      extensions: z.array(planExtensionSchema).max(6).optional(),
      selectedExtensions: z.array(extensionIdSchema).max(6).optional(),
      questions: z.array(planQuestionSchema).max(6).optional(),
    }).strict(),
    annotations: { readOnlyHint:true, destructiveHint:false, idempotentHint:true },
  }, guarded(async ({task,extensions,selectedExtensions,questions}) => ({...plan.preview(task,extensions,selectedExtensions,questions),...planPolicy})))

  server.registerTool('dsh_task', {
    description: 'Use dsh_prepare before decomposing new work. Prefer intent-v1 for substantive reviewed tasks: preserve the user goal, map exact quotes or traceable paraphrases to a doneWhen, and separate reversible assumptions, references and material questions. Do not retry a blocked intent with the fields removed. An optional intentDigest binds a reviewed draft. The gateway compiles the worker plan from these fields; it grants no authority. For legacy substantive tasks use reviewed, projectDigest, rationale, constraints, acceptanceCriteria, verification, escalationConditions, explicit writer allowedScope and executionBrief.deliverable. Decompose into workstreams[].units [{name,purpose,inputs,outputs,limits,verify}] or engineering components. Each appends one criterion. Supply rationale to explain the user intent behind the objective. Read the sharedContext agreement and project notes returned on admission. Atomically admit one supervised run into an idle durable session. supervisionMode is pinned for reconnect and continuation: delegated uses bounded structured evidence, while reviewed requires active engineering decisions at material checkpoints, independent terminal review and immediate handling of reported high/critical risk. Reviewed currently requires Standard/native tools; new reviewed PTC admissions fail before model selection. Do not silently downgrade supervision or redispatch existing work. Writers default to reviewed; read-only runs default to delegated. For reviewed work, first establish the approach/basis and unknown assumptions in context, invariants in constraints, and review triggers in integration, tied to original doneWhen; missing evidence means investigation before affected implementation. Codex should compile one executionBrief with 1-5 workstreams. Every workstream object requires id matching /^[A-Z][A-Z0-9_-]{0,15}$/, outcome, delegation, and doneWhen; optional fields are scopeHints, evidenceToGather, dependsOn and components. For multi-part engineering use reviewed mode and specify components [{name,purpose,interfaces,target,verify}] per workstream plus a system-level doneWhen. Each component appends a separate criterion, maximum eight total per stream. Optional executionBrief.reviewEverySteps sets a 1-48 step reminder without changing risk or authority rules. executionBrief.integration is also required. Use exact uppercase short dependency ids and omit executionBrief only for an intentional single-stream fallback. This is one Root task, not multiple competing roots. Supply a fresh UUID requestId and reuse it after any ambiguous disconnect: the Host commits the task before execution and returns the original runId without duplicating it. A successful structured receipt includes accepted, requestId, runId, executionBrief source/ids, admissionBoundarySeq, initialWaitAfterAsOfSeq, and observedAsOfSeq. Start the first dsh_wait with afterAsOfSeq=initialWaitAfterAsOfSeq (the exact admission boundary); observedAsOfSeq is diagnostic only. A Host-restart continuation requires the exact dsh_recover capsule and parentRunId; missing, stale, cross-session, child-incomplete, or truncated evidence is rejected before a provider call. tokenBudget.maxTokens is enforced across the run tree with crash-durable per-request reservations. authority.maxDirectChildren is Host-enforced from durable child creations and concurrent reservations. Every later wait/control call carries sessionId + runId. Writer mode requires one Host and a Git worktree: the Host captures the actual baseline before execution, permits one writer per worktree, and rejects completed handoff if task-era changes escape workspace-relative allowedScope prefixes. Parallel writers require independent worktrees.',
    inputSchema: taskInput.extend({
      reviewDigest: intentDigestSchema.optional().describe('Latest plan preview version, not proof of user approval.'),
      reviewedExtensions: z.array(extensionIdSchema).max(6).optional(),
    }).strict(),
    outputSchema: taskAdmissionReceiptSchema,
  }, guarded(({reviewDigest,reviewedExtensions,...input}) => {
    // Work wraps manager.task with routing/budget logic. Reject an unresolved
    // draft at the public boundary before touching even those wrappers.
    requireInteractiveProfile()
    compileGuidedTask(input)
    if (input.parentRunId && (reviewDigest !== undefined || reviewedExtensions !== undefined)) {
      throw new Error('Recovery uses the exact prior contract, not a new plan review')
    }
    if (!input.parentRunId && (strictReview || reviewDigest !== undefined || reviewedExtensions !== undefined)) {
      const verifiedPlanVersion = plan.check(input,reviewDigest,reviewedExtensions)
      // Internal Work metadata for the existing journal. It proves only the
      // checked version, not the identity or decision of the current user.
      if (strictReview) return manager.task({ ...input, workPlanBudgetReviewed: true, workPlanReviewDigest: verifiedPlanVersion })
    }
    return manager.task(input)
  }))

  server.registerTool('dsh_memory_read', {
    description: 'Pass view=task to reconstruct TASK.md from admitted terms, work checks, checkpoint and consumed guidance. On reconnect read the admitted shared context, latest Root WORKING_MEMORY.md and consumed guidance for one run. Worker statements are unverified. This never resumes, approves or completes work.',
    inputSchema: memoryReadAddress,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, guarded(input => manager.memory(input)))

  server.registerTool('dsh_memory_history', {
    description: 'Page earlier Root checkpoints newest first using nextBeforeRevision as beforeRevision. Reobserve if asOfSeq changed. No raw transcript or grants.',
    inputSchema: memoryHistoryAddress,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, guarded(input => manager.memory(input, true)))

  server.registerTool('dsh_review_context', {
    description: 'Read one bounded review context including planCheck for the exact current reviewed run at asOfSeq from the latest observation. Includes consumed planGuidance.revision and recent reported attempts/negative evidence (historyBytes limits the entries array only, 512–8192, default 4096). Check omitted before assuming an approach was untried. Combines admitted criteria, prior supervisor expectation, Root activity since afterAsOfSeq (default: prior expectation or admission), worker claims, durable issues and current authority. Host validates the event boundary while reading authority; changed boundaries fail rather than mixing evidence. Read-only: no grant, dispatch, file inspection, model call, journal write or independent acceptance. Worker and supervisor statements remain declarations. Truncation and Root-only coverage are explicit; inspect material gaps. Use issueCursor for remaining issue pages and historyCursor for older actual supervision decisions (8 per page, 64 retained). History sources, legacy gaps, dropped counts and truncation are explicit; declarations and capability previews are not proof or replayable grants. New decisions invalidate history cursors even without new events. Keep dsh_wait cadence/cursor independently; use wait/recover for child convergence, failure and terminal validation.',
    inputSchema: reviewContextInputSchema,
    outputSchema: reviewContextSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, guarded(input => manager.reviewContext(input)))

  server.registerTool('dsh_runs', {
    description: 'Rediscover durable supervised run identities from configured DSH Hosts after MCP/Codex context loss. This is read-only, never replays a task, and applies the same strict child convergence/root-rehandoff completion validation as dsh_wait. A temporary budget projection failure is returned as budgetWarning without hiding the run identity.',
    inputSchema: z.object({}),
  }, guarded(() => manager.runs()))

  server.registerTool('dsh_recover', {
    description: 'Reattach to one existing durable run by exact sessionId + runId after MCP/Codex reconnect without replaying its objective. A stale run fails without claiming REATTACHED. If a Host crash interrupted the in-flight turn, reconstructs the complete affiliated run tree and returns CONTINUATION_REQUIRED plus a <=16 KiB recoveryCapsule derived without a model call. Recovery fails closed without a capsule if child history cannot be reconciled. Start a new bounded dsh_task with parentRunId and that exact capsule; reconcile its session-scoped uncertainEffects before retrying any unresolved tool call.',
    inputSchema: z.object({ sessionId: z.string().max(512), taskId: z.string().max(512).optional(), runId: z.string().uuid() }),
    outputSchema: observationSchema,
  }, guarded(input => manager.recover(input)))

  server.registerTool('dsh_wait', {
    description: 'Wait the five-minute aggregated progress cadence (default 300000 ms). Returns early when the attached explainable decision says timing=immediate; protocol boundaries are locked and structured worker requests are policy-evaluated. Follow decision.action/audience/reasonCode. In reviewed runs, compare planCheck.focus with worker claims. WORKER_PLAN_CHANGED and WORKER_CRITERION_REGRESSED require review. PLAN_EVIDENCE_DUE is an activity reminder, not a stall verdict. REPEATED_VERIFICATION_FAILURE asks the supervisor to inspect the plan before another attempt. It does not pause the Host. A WAITING/TIMEOUT return is the cadence observation: aggregate root-session progress since afterAsOfSeq, including step/tool/token deltas, compact project edit/verification activity, and the latest accepted bounded semantic milestone. Budgeted observations additionally report cumulative Host-owned run-tree token buckets and counted sessions. Surface the summary to the user; terminal reports must recap steps, tools, token deltas, and project activity. afterAsOfSeq is only an observation cursor, never DSH since.',
    inputSchema: z.object({
      sessionId: z.string().max(512), runId: z.string().uuid(), taskId: z.string().max(512).optional(),
      afterAsOfSeq: z.number().int().min(-1).optional(), timeoutMs: z.number().int().min(0).max(300_000).optional(),
    }),
    outputSchema: observationSchema,
  }, guarded(input => manager.wait(input)))

  server.registerTool('dsh_execution_control', {
    description: 'Host-owned reviewed execution control for exact Root sessionId + runId. Read status, then use expectedGeneration for mutations; after ambiguous results read status, never blindly replay. New reviewed tasks allow investigation but wait before first effect. grant requires a concrete phase, workspace-relative paths, and bounded leaseMs (max/default 600000) and maxEffects (max64/default32). Native question answers alone never grant. For supervisor_review: judge the proposal, issue only the justified bounded grant, then answer its native question. Before every grant/renew, including generation zero, assess one relevant counterexample and distinguish Worker/Host/Checked evidence in judgment.evidence. Cite source locators and the supported criterion; mark absent checks explicitly. A passed command does not prove coverage. An unresolved critical scenario requires revise or an actually narrower safe phase, not conditional Approve wording. If narrowing materially changes the proposal, request a revised proposal. Do not fabricate tests, independent checks or a new evaluator-model task. The staged grant stays AWAITING_REVIEW and cannot execute or renew until that exact proposal is approved; reconcile pending review identity instead of redispatching. renew and every grant after generation zero require judgment={asOfSeq,decision:"continue",workstreamId,doneWhenIndex,evidence,nextExpected}; reference a real current-run observation and original criterion, give a concrete basis (max512) and next expected result (max256). Repeated/older observations and observations preceding new issue changes are rejected. It preserves phase/capabilities. Before replacing lastRenewal, compare its nextExpected, asOfSeq and criterion with current evidence: met, progressing, justified adjustment, unclear or off-track. Put the brief comparison and basis in judgment.evidence before selecting a new concrete nextExpected. Unfinished work cannot silently disappear; counts alone do not prove delivery. On same-run reconnect read this durable baseline; if absent, establish an initial one. No continue grant solely for recording inspect/correct; use pause/revise and Root guidance. lastRenewal is the latest durable supervisor declaration, not a history, a five-minute deadline or proof of judgment quality. Use status with issueCursor=reviewIssues.nextCursor to inspect remaining issues; a stale cursor requires restarting from the first page. reviewIssues retains unresolved worker reports across omitted summaries/reconnect; explicit evidenced resolution is required. Do not bypass renewal rejection by regranting. pause durably closes new effects across Root/children; activeEffects is tracked calls only, not proof that spawned processes stopped. revise withdraws authority and lets a waiting effect return a denial so Root can investigate a correction. Opaque tools require full-cwd original scope and acknowledgeUnconfinedEffects=true: existing backend does not confine their indirect files/network/hooks. This acknowledgement does not expand user permissions. Never grant external or sensitive capabilities without existing user authority. After independently reviewing a validated completed result, record_review requires verdict ACCEPTED|REJECTED, exact asOfSeq and a compact evidence summary. It stores a supervisor declaration, never fabricated verification proof.',
    inputSchema: executionControlInputSchema,
    outputSchema: executionStateSchema,
  }, guarded(async input => { if (input.action !== 'status') requireInteractiveProfile(); return manager.executionControl(input) }))

  server.registerTool('dsh_steer', {
    description: 'For a reviewed plan correction, include planUpdate with current baseRevision from dsh_review_context, nextStep and a message up to 512 chars. Acceptance is not delivery. Reobserve guidance revision before relying on it. Send explicit user guidance, or an evidence-backed engineering correction authorized by reviewed supervision within the original objective, scope, acceptance and permissions, to the active DSH root. Scope expansion, material unresolved architecture/acceptance changes and sensitive or external effects require human direction. Never use this to relay child completion/results, acknowledge settled children, wake root to take over child work, or synthesize supervisor nudges; DSH Host delivers child reports to root automatically.',
    inputSchema: z.object({ sessionId: z.string().max(512), runId: z.string().uuid(), taskId: z.string().max(512).optional(), message: z.string().min(1).max(8_192),
      planUpdate: z.object({ baseRevision: z.number().int().nonnegative(), nextStep: z.string().trim().min(1).max(384) }).strict().optional() }),
  }, guarded(async input => { requireInteractiveProfile(); return manager.steer(input) }))

  server.registerTool('dsh_answer_question', {
    description: 'Answer the current bounded DSH question batch as one response. For a supervisor_review engineering checkpoint, Codex may approve a sound proposal within the existing task authority or return specific revision feedback; scope expansion, unresolved material architecture and sensitive/external effects retain the human decision boundary. A live review resumes the same run. Generic steer is not approval. rpcId must match the current pending interaction; stale replies are rejected. When the observation says answerInWeb=true, use DSH Web for the full oversized batch instead of answering its truncated preview here.',
    inputSchema: z.object({
      sessionId: z.string().max(512), runId: z.string().uuid(), taskId: z.string().max(512).optional(), rpcId: z.string().max(INTERACTION_ID_LIMIT),
      answers: z.array(z.object({
        id: z.string().max(QUESTION_ID_LIMIT),
        selected: z.array(z.string().max(QUESTION_OPTION_LABEL_LIMIT)).max(10),
        custom: z.string().max(2_048).optional(),
      })).max(QUESTION_COUNT_LIMIT),
    }),
  }, guarded(async input => { requireInteractiveProfile(); return manager.answerQuestion(input) }))

  server.registerTool('dsh_answer_approval', {
    description: 'Resolve the current bounded DSH approval request. rpcId must match the current pending interaction; stale replies are rejected. When the observation says answerInWeb=true, resolve the oversized interaction in DSH Web instead.',
    inputSchema: z.object({
      sessionId: z.string().max(512), runId: z.string().uuid(), taskId: z.string().max(512).optional(), rpcId: z.string().max(INTERACTION_ID_LIMIT),
      outcome: z.enum(['allowed-once', 'rejected']),
    }),
  }, guarded(async input => { requireInteractiveProfile(); return manager.answerApproval(input) }))

  server.registerTool('dsh_cancel', {
    description: 'Cancel the active DSH root turn without stopping the Host.',
    inputSchema: z.object({ sessionId: z.string().max(512), runId: z.string().uuid(), taskId: z.string().max(512).optional() }),
  }, guarded(async input => { requireInteractiveProfile(); return manager.cancel(input) }))

  server.registerTool('dsh_agents', {
    description: 'Read-only current-run direct-child observability with per-child telemetry. Historical children not affiliated with the addressed run are excluded. DSH root remains the manager and automatically receives child reports; listing a settled child never authorizes steering root.',
    inputSchema: z.object({ sessionId: z.string().max(512), runId: z.string().uuid(), taskId: z.string().max(512).optional() }),
  }, guarded(input => manager.agents(input)))

  server.registerTool('dsh_interrupt_agent', {
    description: 'Emergency interrupt for one continuable direct child affiliated with the addressed run. Historical, unrelated, and one-shot targets are rejected. Use only on explicit human request or a clear safety/resource emergency, never for routine completion or orchestration; DSH root owns child control.',
    inputSchema: z.object({
      sessionId: z.string().max(512), runId: z.string().uuid(), taskId: z.string().max(512).optional(), childSessionId: z.string().max(512),
    }),
  }, guarded(async input => { requireInteractiveProfile(); return manager.interruptAgent(input) }))

  server.server.onclose = () => { manager.stopClients() }

  return server
}
