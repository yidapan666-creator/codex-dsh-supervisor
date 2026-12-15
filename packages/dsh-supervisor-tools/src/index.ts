import { pinnedRoute } from './model-route.js'
import { normalizeNote, projectMemory, renderMemory, resumeSummary, taskRecord } from '../working-memory.mjs'
import { join } from 'node:path'
import { generatedContext, projectGuidance } from '../run-control-protocol.mjs'
import { usageSample, meteredCompactions } from '../token-usage.mjs'
import { installProviderDispatchBoundary, type DispatchRuntime, type DispatchGuard, type DispatchRequest } from './provider-dispatch.js'
import { reviewIssuesFromEvents } from './review-issues.js'
/** DSH tools that make an external supervisor handoff explicit and durable. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { renderPrompt, type PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { ExecutionAuthority, FileExecutionStore, EXECUTION_CONTRACT, effectCovered, registerExecutionRoute } from './execution-authority.js'
import { registerRunControlRoute } from './run-control.js'
import { admitArtifacts } from './artifacts.js'
import { finalReviewError, reviewEvidenceError, type ReviewEvidence } from './review-evidence.js'
import { allowedDuringReview, awaitSupervisorReview, reviewCheckpointPending, type ReviewQuestionChannel } from './review-checkpoint.js'
import {
  FileBudgetReservationLedger,
  type BudgetReservationLedger,
  type DurableBudgetReservation,
} from './reservation-ledger.js'
import { FileGitBaselineStore, type GitBaselineVerification } from './git-baseline.js'
import { authorizeSupervisorRequest, requiredHostToken } from './host-auth.js'
import { DSH_GATE_COMPILED_BUILD_ID } from './build-identity.js'
import {
  HostRecoveryCoordinator,
  registerRecoveryCapsuleRoute,
  registerTaskAdmissionRoute,
  TaskAdmissionCoordinator,
  type TaskAdmissionRuntime,
} from './admission.js'
import {
  EXPECTED_GATE_CAPABILITIES,
  EXPECTED_GATE_PLUGIN_VERSION,
  EXPECTED_GATE_PROTOCOL_VERSION,
} from '../compatibility.mjs'

export { admitArtifact, admitArtifacts, type ArtifactManifestEntry } from './artifacts.js'
export {
  FileBudgetReservationLedger,
  MemoryBudgetReservationLedger,
  defaultBudgetReservationDirectory,
  type BudgetReservationLedger,
  type DurableBudgetReservation,
} from './reservation-ledger.js'
export {
  FileGitBaselineStore,
  defaultGitBaselineDirectory,
  type GitBaselineRecord,
  type GitBaselineStore,
  type GitBaselineVerification,
} from './git-baseline.js'
export {
  HostRecoveryCoordinator,
  RECOVERY_CAPSULE_PATH,
  registerRecoveryCapsuleRoute,
  registerTaskAdmissionRoute,
  TASK_ADMISSION_PATH,
  TaskAdmissionCoordinator,
  TaskAdmissionError,
  type TaskAdmissionErrorCode,
  type TaskAdmissionReceipt,
  type TaskAdmissionRequest,
  type TaskAdmissionRuntime,
} from './admission.js'
export {
  RECOVERY_CAPSULE_MAX_BYTES,
  UNCERTAIN_EFFECTS_LIMIT,
  affiliatedChildActivation,
  buildRecoveryCapsule,
  type RecoveryCapsule,
  type RecoveryEvent,
  type RecoveryScope,
  type RecoveryTaskPacket,
} from './recovery.js'

export const name = 'dsh-gate-supervisor-tools'
export const DSH_GATE_DESCRIPTOR_PATH = '/api/dsh-gate.describe'
export const DSH_GATE_PROTOCOL_VERSION = EXPECTED_GATE_PROTOCOL_VERSION
export const DSH_GATE_PLUGIN_VERSION = EXPECTED_GATE_PLUGIN_VERSION
export const DSH_GATE_CAPABILITIES = EXPECTED_GATE_CAPABILITIES
export const inject = [
  'tools', 'systemPrompt', 'tokenMeter', 'agents', 'sessions', 'sessionPersistence', 'apiProxy', 'webServer',
  'sandboxPolicy', 'approval', 'userQuestions', 'llm',
]

export interface Config {
  /** Exact worker-reported failure signatures accepted before forced escalation. */
  maxReportedFailuresPerSignature?: number
  /** Largest output reservation granted to one model request under a run budget. */
  maxReservedOutputTokensPerRequest?: number
  /** Model-facing tool names that establish a direct child and consume run authority. */
  directChildToolNames?: string[]
}

export const Config: z<Config> = z.object({
  maxReportedFailuresPerSignature: z.natural().min(1).max(20).default(2),
  maxReservedOutputTokensPerRequest: z.natural().min(1).max(131_072).default(8_192),
  directChildToolNames: z.array(z.string()).default(['subagent', 'subagent_fork']),
})

const HANDOFF_STATUSES = [
  'completed', 'blocked', 'major_checkpoint', 'escalation_required', 'failed',
] as const
const TASK_PACKET_START = '<dsh-supervised-task>'
const TASK_PACKET_END = '</dsh-supervised-task>'
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Maximum length of `supervisor_handoff.summary`. Longer reports must become artifacts. */
export const HANDOFF_SUMMARY_LIMIT = 2_048
export const HANDOFF_STAGE_LIMIT = 128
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
export const REPORTED_FAILURE_SUMMARY_LIMIT = 1_024
export const REPORTED_FAILURE_HYPOTHESIS_LIMIT = 512
/** Ordinary semantic progress records are accepted at most once per minute. */
export const SUPERVISOR_PROGRESS_MIN_INTERVAL_MS = 60_000
export const WORKSPACE_CHANGES_FILES_LIMIT = 16
export const WORKSPACE_CHANGE_PATH_LIMIT = 200
export const TOKEN_BUDGET_STATE_PATH = '/api/dsh-gate.budget-state'
export const WEB_AUTH_GUARD_ID = 'dsh-gate-auth-guard'

export type WebAuthGuardInjection =
  | { kind: 'script'; placement: 'head' | 'body'; text: string }
  | { kind: 'style'; text: string }
  | { kind: 'html'; placement: 'head' | 'body'; html: string }

/**
 * Make a missing or rejected Web credential fail visibly. The DSH client reads
 * its credential from the URL fragment, so the unauthenticated index itself is
 * intentionally public; without this guard an API 401 is indistinguishable in
 * the current UI from a genuinely empty Host.
 */
export function webAuthGuardInjections(): WebAuthGuardInjection[] {
  const style = `#${WEB_AUTH_GUARD_ID}{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:#0d1117;color:#f0f6fc;font:16px/1.5 system-ui,sans-serif;padding:24px}#${WEB_AUTH_GUARD_ID}[hidden]{display:none}#${WEB_AUTH_GUARD_ID}>div{max-width:680px;padding:24px;border:1px solid #30363d;border-radius:12px;background:#161b22}#${WEB_AUTH_GUARD_ID} strong{display:block;margin-bottom:8px;font-size:20px}`
  const html = `<div id="${WEB_AUTH_GUARD_ID}" role="alert"><div><strong>Checking DSH Web access…</strong><span>Verifying this Host and browser credential.</span></div></div>`
  const script = `(()=>{const id=${JSON.stringify(WEB_AUTH_GUARD_ID)};const show=(title,detail)=>{const el=document.getElementById(id);if(!el)return;el.hidden=false;el.querySelector('strong').textContent=title;el.querySelector('span').textContent=detail};const hide=()=>{const el=document.getElementById(id);if(el)el.hidden=true};const verify=async()=>{const token=new URLSearchParams(location.hash.slice(1)).get('dsh_token');if(!token){show('DSH Web authentication required','This URL cannot show Host sessions. Reopen the exact browserUrl returned by dsh_start_or_connect; do not replace its port or remove its fragment.');return}try{const response=await fetch(${JSON.stringify(DSH_GATE_DESCRIPTOR_PATH)},{headers:{authorization:'Bearer '+token},cache:'no-store'});if(!response.ok){show('DSH Web credential rejected','This browserUrl belongs to another Host or an expired deployment. Reconnect through dsh_start_or_connect instead of treating the session list as empty.');return}hide()}catch{show('DSH Host connection failed','The Web page loaded but the Host API could not be reached. Check the exact Host address and reconnect; do not dispatch a duplicate task.')}};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>{void verify()},{once:true});else void verify()})()`
  return [
    { kind: 'style', text: style },
    { kind: 'html', placement: 'body', html },
    { kind: 'script', placement: 'head', text: script },
  ]
}

export interface WorkspaceChangesEvidence {
  source: 'HOST_GIT_BASELINE'
  total: number
  files: string[]
  truncated: boolean
}

/** Bound Host-authoritative task-era Git changes before they enter model or supervisor context. */
export function boundedWorkspaceChanges(verification: GitBaselineVerification): WorkspaceChangesEvidence {
  const files = verification.changedPaths
    .filter(path => path.length <= WORKSPACE_CHANGE_PATH_LIMIT)
    .slice(0, WORKSPACE_CHANGES_FILES_LIMIT)
  return {
    source: 'HOST_GIT_BASELINE',
    total: verification.changedPaths.length,
    files,
    truncated: files.length < verification.changedPaths.length,
  }
}

const workspaceChangesOutput = () => ({
  type: 'object' as const,
  additionalProperties: false as const,
  properties: {
    source: { type: 'string' as const, required: true as const, enum: ['HOST_GIT_BASELINE'] },
    total: { type: 'integer' as const, required: true as const },
    files: { type: 'array' as const, required: true as const, items: { type: 'string' as const } },
    truncated: { type: 'boolean' as const, required: true as const },
  },
})

/** Plugin-owned readiness endpoint; proves the generic Host loaded the expected supervisor runtime. */
export function registerSupervisorDescriptorRoute(
  webServer: SupervisorRuntimeContext['webServer'],
): () => void {
  return webServer.register({
    kind: 'exact',
    path: DSH_GATE_DESCRIPTOR_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (!authorizeSupervisorRequest(req, res)) return
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET', 'cache-control': 'no-store' })
        res.end()
        return
      }
      const body = JSON.stringify({
        schemaVersion: 1,
        gateProtocolVersion: DSH_GATE_PROTOCOL_VERSION,
        pluginName: '@dsh-gate/supervisor-tools',
        pluginVersion: DSH_GATE_PLUGIN_VERSION,
        buildId: DSH_GATE_COMPILED_BUILD_ID,
        workerProtocolVersion: 2,
        capabilities: DSH_GATE_CAPABILITIES,
      })
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      })
      res.end(body)
    },
  })
}

/**
 * Validate the handoff summary length. Returns undefined when the summary is at
 * or below {@link HANDOFF_SUMMARY_LIMIT}, otherwise an actionable error message
 * that tells the worker to write the detailed report under `.dsh-handoff/<taskId>/`
 * inside the session cwd and reference it from a concise summary. The tool never
 * writes handoff data itself; it only reports how to recover.
 */
export function handoffSummaryError(summary: string, taskId?: string): string | undefined {
  if (summary.length <= HANDOFF_SUMMARY_LIMIT) return undefined
  const reportDir = taskId === undefined || taskId.trim() === '' ? '.dsh-handoff/<taskId>/' : `.dsh-handoff/${taskId}/`
  return `supervisor_handoff.summary exceeds ${HANDOFF_SUMMARY_LIMIT} characters (got ${summary.length}). `
    + `Keep the summary at or below ${HANDOFF_SUMMARY_LIMIT} characters. When more detail is needed, write a `
    + `Markdown report under ${reportDir} inside the session cwd (the directory is gitignored), include its `
    + `relative path in the artifacts array, and reference it from the concise summary.`
}

function contentText(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value.flatMap((block) => {
    if (typeof block !== 'object' || block === null) return []
    const candidate = block as { type?: unknown; text?: unknown; content?: unknown }
    if (candidate.type === 'text' && typeof candidate.text === 'string') return [candidate.text]
    if (candidate.type === 'tool-result') return [contentText(candidate.content)]
    return []
  }).join('\n')
}

type HandoffIdentityArgs = {
  taskId?: string | undefined
  sessionId?: string | undefined
  runId?: string | undefined
  completionToken: string
}

export type HandoffPayloadArgs = HandoffIdentityArgs & {
  finalReview?: ReviewEvidence | undefined
  status: typeof HANDOFF_STATUSES[number]
  stage: string
  summary: string
  files: string[]
  verification: Array<{ command: string; outcome: 'passed' | 'failed' | 'not_run'; summary: string }>
  blocker?: string | undefined
  failureSignature?: string | undefined
  attemptedHypotheses?: string[] | undefined
  artifacts: string[]
}

/** Defense-in-depth for programmatic callers that bypass the generated tool schema. */
export function handoffPayloadError(args: HandoffPayloadArgs): string | undefined {
  if (args.finalReview !== undefined) {
    const error = reviewEvidenceError(args.finalReview, 40)
    if (error !== undefined) return `supervisor_handoff ${error}`
  }
  if (args.status === 'completed') {
    const nonPassing = args.verification.find(entry => entry.outcome !== 'passed')
    if (nonPassing !== undefined) {
      return `supervisor_handoff status completed cannot include verification outcome ${nonPassing.outcome}; report blocked or failed, or complete the verification first.`
    }
  }
  const checks: Array<[boolean, string]> = [
    [args.stage.length > HANDOFF_STAGE_LIMIT, `stage exceeds ${HANDOFF_STAGE_LIMIT} characters`],
    [args.files.length > HANDOFF_FILES_LIMIT, `files exceeds ${HANDOFF_FILES_LIMIT} entries`],
    [args.files.some(value => value.length > HANDOFF_PATH_LIMIT), `a files path exceeds ${HANDOFF_PATH_LIMIT} characters`],
    [args.verification.length > HANDOFF_VERIFICATION_LIMIT, `verification exceeds ${HANDOFF_VERIFICATION_LIMIT} entries`],
    [args.verification.some(value => value.command.length > HANDOFF_VERIFICATION_COMMAND_LIMIT),
      `a verification command exceeds ${HANDOFF_VERIFICATION_COMMAND_LIMIT} characters`],
    [args.verification.some(value => value.summary.length > HANDOFF_VERIFICATION_SUMMARY_LIMIT),
      `a verification summary exceeds ${HANDOFF_VERIFICATION_SUMMARY_LIMIT} characters`],
    [(args.blocker?.length ?? 0) > HANDOFF_BLOCKER_LIMIT, `blocker exceeds ${HANDOFF_BLOCKER_LIMIT} characters`],
    [(args.failureSignature?.length ?? 0) > HANDOFF_FAILURE_SIGNATURE_LIMIT,
      `failureSignature exceeds ${HANDOFF_FAILURE_SIGNATURE_LIMIT} characters`],
    [(args.attemptedHypotheses?.length ?? 0) > HANDOFF_HYPOTHESES_LIMIT,
      `attemptedHypotheses exceeds ${HANDOFF_HYPOTHESES_LIMIT} entries`],
    [args.attemptedHypotheses?.some(value => value.length > HANDOFF_HYPOTHESIS_LIMIT) === true,
      `an attempted hypothesis exceeds ${HANDOFF_HYPOTHESIS_LIMIT} characters`],
    [args.artifacts.length > HANDOFF_ARTIFACTS_LIMIT, `artifacts exceeds ${HANDOFF_ARTIFACTS_LIMIT} entries`],
    [args.artifacts.some(value => value.length > HANDOFF_ARTIFACT_PATH_LIMIT),
      `an artifact path exceeds ${HANDOFF_ARTIFACT_PATH_LIMIT} characters`],
  ]
  const failure = checks.find(([exceeded]) => exceeded)?.[1]
  if (failure === undefined) return undefined
  const runId = args.runId ?? args.taskId ?? '<runId>'
  return `supervisor_handoff ${failure}. Keep the handoff compact; write complete detail under `
    + `.dsh-handoff/${runId}/ inside the session cwd and reference that report in artifacts.`
}

/** Required only by the immutable reviewed contract of newly admitted runs. */
export function handoffReviewError(
  events: Parameters<typeof latestTaskIdentity>[0],
  args: Pick<HandoffPayloadArgs, 'status' | 'finalReview'>,
): string | undefined {
  const identity = latestTaskIdentity(events)
  if (args.status !== 'completed' || identity?.terminalReviewContract === undefined) return undefined
  if (identity.terminalReviewContract !== 'criteria-v1') return 'unsupported terminalReviewContract'
  return finalReviewError(args.finalReview, identity.reviewWorkstreams)
}

type ProgressIdentityArgs = {
  taskId?: string | undefined
  sessionId?: string | undefined
  runId?: string | undefined
}

export type SupervisorProgressArgs = ProgressIdentityArgs & {
  phase: 'investigating' | 'implementing' | 'verifying' | 'recovering'
  milestone: string
  nextAction: string
  currentHypothesis?: string | undefined
  risk?: string | undefined
  riskLevel?: 'low' | 'medium' | 'high' | 'critical' | undefined
  reviewEvidence?: ReviewEvidence | undefined
  needsSupervisor: boolean
  decision?: {
    category: 'architecture' | 'scope' | 'acceptance' | 'security' | 'destructive_action'
      | 'credentials' | 'external_side_effect' | 'recovery' | 'information' | 'unspecified'
    impact: 'low' | 'medium' | 'high'
    blocking: boolean
    requiresHuman?: boolean | undefined
    request: string
    options?: string[] | undefined
    recommendation?: string | undefined
  } | undefined
}

/**
 * DSH rc.8's public tool-schema DSL validates structure but does not support
 * JSON Schema length/count keywords. Enforce the model-facing size bounds at
 * the Host execution boundary so every caller, including programmatic ones,
 * receives the same protection.
 */
export function progressPayloadError(args: SupervisorProgressArgs): string | undefined {
  if (args.reviewEvidence !== undefined) {
    const error = reviewEvidenceError(args.reviewEvidence)
    if (error !== undefined) return `supervisor_progress ${error}`
  }
  const checks: Array<[boolean, string]> = [
    [args.milestone.length > 512, 'milestone exceeds 512 characters'],
    [args.nextAction.length > 512, 'nextAction exceeds 512 characters'],
    [(args.currentHypothesis?.length ?? 0) > 1_024, 'currentHypothesis exceeds 1024 characters'],
    [(args.risk?.length ?? 0) > 512, 'risk exceeds 512 characters'],
    [args.riskLevel !== undefined && !['low', 'medium', 'high', 'critical'].includes(args.riskLevel),
      'riskLevel is unsupported'],
    [(args.decision?.request.length ?? 0) > 512, 'decision.request exceeds 512 characters'],
    [(args.decision?.options?.length ?? 0) > 5, 'decision.options exceeds 5 entries'],
    [args.decision?.options?.some(value => value.length > 256) === true,
      'a decision option exceeds 256 characters'],
    [(args.decision?.recommendation?.length ?? 0) > 512,
      'decision.recommendation exceeds 512 characters'],
  ]
  const failure = checks.find(([exceeded]) => exceeded)?.[1]
  return failure === undefined ? undefined : `supervisor_progress ${failure}`
}

type TaskIdentity = {
  modelPlan?: unknown
  objective?: string
  sharedContext?: unknown
  acceptanceCriteria?: unknown
  constraints?: unknown
  supervisionMode?: unknown
  parentRunId?: unknown
  executionReviewContract?: unknown
  allowedScope?: unknown
  terminalReviewContract?: unknown
  reviewWorkstreams?: unknown
  executionBrief?: unknown
  verification?: unknown
  escalationConditions?: unknown
  budget?: unknown
  schemaVersion: 1 | 2
  sessionId: string
  runId?: string | undefined
  completionToken: string
  tokenBudget?: number | undefined
  maxDirectChildren?: number | undefined
  writerMode: 'writer' | 'read_only'
}

type TaskIdentityBoundary = { identity: TaskIdentity; boundarySeq: number; boundaryTime?: number }

interface RuntimeSessionHeader {
  cwd?: string
  id: string
  createdAt?: number
  parentSession?: string
  seedLength?: number
}

interface RuntimeEvent {
  type: string
  seq: number
  time?: number
  data: unknown
}

interface RuntimeSession {
  header: RuntimeSessionHeader
  events: readonly RuntimeEvent[]
}

interface RuntimeAgent {
  session: RuntimeSession
  cancel(cause: { kind: 'hook'; reason: string }): void
}

interface RuntimeToolExecution {
  readonly signal: AbortSignal
  readonly name: string
  readonly arguments?: unknown
  readonly token: symbol
  readonly agent?: RuntimeAgent
}

interface RuntimeLlmCallConfig {
  provider: string
  model: string
  reasoningEffort?: unknown
  temperature?: number
  maxTokens?: number
  stop?: string[]
}

interface RuntimeRequestHeader {
  config: RuntimeLlmCallConfig
  system?: string
  tools?: PromptAssembly['tools']
}

interface SupervisorRuntimeContext {
  llm?: DispatchRuntime
  sessions: { list(): RuntimeSession[]; flush(session: RuntimeSession): Promise<boolean> }
  agents: { list(): RuntimeAgent[] }
  sessionPersistence: {
    listSnapshots(): Promise<Array<{ header: RuntimeSessionHeader; revision: string }>>
    inspect(id: string): Promise<{ meta: RuntimeSessionHeader; events: readonly RuntimeEvent[] }>
  }
  tokenMeter: {
    estimateMessage?(message: unknown): number
    measure(session: RuntimeSession, requestHeader?: RuntimeRequestHeader): { totalTokens: number }
  }
  on(name: 'session/event', listener: (session: RuntimeSession, event: RuntimeEvent) => void): void
  on(
    name: 'agent/pre-step',
    listener: (payload: { agent: RuntimeAgent }, next: () => Promise<{ kind: 'reject' } | { kind: 'enter'; messages: unknown[] }>)
      => Promise<{ kind: 'reject' } | { kind: 'enter'; messages: unknown[] }>,
  ): void
  on(
    name: 'tools/pre-execute',
    listener: (
      execution: RuntimeToolExecution,
      next: () => Promise<{ kind: 'allow' } | { kind: 'deny'; reason: string } | { kind: 'ask'; reason?: string }>,
    ) => Promise<{ kind: 'allow' } | { kind: 'deny'; reason: string } | { kind: 'ask'; reason?: string }>,
  ): void
  on(
    name: 'tools/result',
    listener: (execution: RuntimeToolExecution, result: { readonly isError: boolean }) => void,
  ): void
  on(
    name: 'agent/request',
    listener: (
      payload: { agent: RuntimeAgent; turn: number; step: number; signal: AbortSignal },
      next: () => Promise<RuntimeLlmCallConfig>,
    ) => Promise<RuntimeLlmCallConfig>,
  ): void
  on(
    name: 'agent/request-error',
    listener: (
      payload: { agent: RuntimeAgent; turn: number; step: number },
      next: () => Promise<unknown>,
    ) => Promise<unknown>,
  ): void
  on(
    name: 'system-prompt/assemble',
    listener: (
      assembly: PromptAssembly,
      context: { agent?: RuntimeAgent },
      next: () => Promise<PromptAssembly>,
    ) => Promise<PromptAssembly>,
  ): void
  on(name: 'webserver/index-inject', listener: (table: WebAuthGuardInjection[]) => void): void
  apiProxy: TaskAdmissionRuntime['apiProxy']
  sandboxPolicy: { defaultMode: 'read-only' | 'workspace-write' | 'danger-full-access' }
  approval: { config: { policy?: 'ask' | 'never' } }
  webServer: Parameters<typeof registerTaskAdmissionRoute>[0]
}

// Freeze the reminder at the last successful compaction. DSH compares the
// rendered dynamic context with its retained copy. A per-step cursor here
// would manufacture a new user message on every step, keeping the turn alive.
const compactionReminders = new WeakMap<RuntimeEvent, { session: RuntimeSession; text: string }>()
export function compactionReminder(session: RuntimeSession): string | undefined {
  if (session.header.parentSession !== undefined) return
  const events = session.events
  const endIndex = events.findLastIndex(e => e.type === 'compaction/end'
    && typeof (e.data as { compactionId?: unknown })?.compactionId === 'string'
    && (e.data as { error?: unknown }).error === undefined)
  const end = events[endIndex]
  if (!end) return
  // Inbox admission precedes consumption by a step. Never hand the previous
  // checkpoint to a newly queued run in the same session.
  for (let i = events.length - 1; i > endIndex; i--) {
    const e = events[i]!
    if (e.type === 'agent/inbox/spliced') {
      const inserted = (e.data as { inserted?: { content?: unknown }[] })?.inserted
      if (Array.isArray(inserted) && inserted.some(m => contentText(m?.content).includes(TASK_PACKET_START))) return
    }
    if (e.type === 'user/message' && latestTaskIdentityBoundary([e])) return
  }
  const cached = compactionReminders.get(end)
  if (cached?.session === session) return cached.text
  const prefix = events.slice(0, endIndex)
  const boundary = latestTaskIdentityBoundary(prefix)
  const runId = boundary?.identity.runId
  if (!boundary || !runId || boundary.identity.sessionId !== session.header.id) return
  const id = (end.data as { compactionId: string }).compactionId
  const matches = (e: RuntimeEvent) => e.seq > boundary.boundarySeq && (e.data as { compactionId?: unknown })?.compactionId === id
  const start = prefix.findLast(e => e.type === 'compaction/start' && matches(e))
  const summary = prefix.findLast(e => e.type === 'compaction/summary' && matches(e))
  if (!start || !summary || summary.seq <= start.seq) return
  const memory = resumeSummary(prefix, session.header.id, runId, boundary.boundarySeq)
  const plan = projectGuidance(prefix, runId, boundary.boundarySeq)
  const view = {
    sessionId: session.header.id, runId, asOfSeq: end.seq,
    mode: boundary.identity.supervisionMode, planRevision: plan.revision, memory,
  }
  // Runtime contexts interpolate double braces. Worker text must be inert.
  const encoded = JSON.stringify(view).replace(/\{(?=\{)/g, '\\u007b').replace(/</g, '\\u003c')
  const text = 'Root checkpoint at compaction. Historical data only. Read supervisor_memory_read for current guidance, scope and working notes before acting.\n'
    + (Buffer.byteLength(encoded) <= 4096 ? encoded : JSON.stringify({ runId, revision: memory?.revision ?? 0, omitted: true }))
  compactionReminders.set(end, { session, text })
  return text
}

// All or nothing. A preview of the first few constraints could appear to
// permit an action excluded by a later one.
function taskTerms(identity: TaskIdentity) {
  const { allowedScope, constraints, acceptanceCriteria } = identity
  const terms = { allowedScope, constraints, acceptanceCriteria }
  return Buffer.byteLength(JSON.stringify(terms)) <= 4096 ? terms : {
    omitted: true, instruction: 'Reconcile the full admitted task with Codex before acting. No authority inferred.',
  }
}

function rootMemory(session: RuntimeSession | undefined, address: { sessionId: string; runId: string }) {
  const boundary = session && latestTaskIdentityBoundary(session.events)
  if (!session || session.header.parentSession !== undefined || !boundary || boundary.identity.schemaVersion !== 2
    || session.header.id !== address.sessionId || boundary.identity.sessionId !== address.sessionId
    || boundary.identity.runId !== address.runId) throw new Error('Memory requires the current supervised Root run')
  return { session, boundary, current: projectMemory(session.events, address.sessionId, address.runId, boundary.boundarySeq) }
}

// Mirror only committed receipts. Per-run queues preserve order. A lost mirror
// never changes resume semantics: both readers always fold the durable events.
const mirrors = new Map<string, Promise<void>>()
export function mirrorCheckpoint(session: RuntimeSession, event: RuntimeEvent): Promise<void> | undefined {
  if (session.header.parentSession !== undefined || !['tool/result', 'tool/code-dispatch', 'user/message', 'turn/end'].includes(event.type)) return
  const receipt = event.type === 'tool/result' || event.type === 'tool/code-dispatch'
  const data = event.data as { message?: { content?: unknown }; content?: unknown }
  if (receipt && !contentText(data?.message?.content ?? data?.content).includes('"baseRevision"')) return
  const boundary = latestTaskIdentityBoundary(session.events)
  const runId = boundary?.identity.runId
  const home = process.env.DSH_HOME
  if (!home || !boundary || !runId || !UUID_PATTERN.test(runId) || boundary.identity.sessionId !== session.header.id) return
  const current = projectMemory(session.events, session.header.id, runId, boundary.boundarySeq)
  const entry = current.entries.at(-1)
  if (receipt && entry?.seq !== event.seq) return
  if (event.type === 'user/message' && boundary.boundarySeq !== event.seq
    && projectGuidance(session.events, runId, boundary.boundarySeq).latest?.seq !== event.seq) return
  const events = session.events.filter(e => e.seq >= boundary.boundarySeq && e.seq <= event.seq)
  if (events.at(-1)?.seq !== event.seq) return
  const directory = join(home, 'dsh-gate', 'memory', runId)
  const work = (mirrors.get(directory) ?? Promise.resolve()).then(async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (await realpath(directory) !== join(await realpath(home), 'dsh-gate', 'memory', runId)) throw new Error('Invalid memory directory')
    async function writeMirror(name: string, markdown: string) {
      const temporary = join(directory, randomUUID() + '.tmp')
      await writeFile(temporary, markdown, { mode: 0o600, flag: 'wx' })
      await rename(temporary, join(directory, name))
    }
    if (receipt) await writeMirror('WORKING_MEMORY.md', renderMemory(runId, entry))
    await writeMirror('TASK.md', taskRecord(boundary.identity, events, boundary.boundarySeq, current).markdown)
  }).catch(() => { console.warn('dsh-gate: memory mirror unavailable; read the run through memory tools') })
    .finally(() => { if (mirrors.get(directory) === work) mirrors.delete(directory) })
  mirrors.set(directory, work)
  return work
}

function latestTaskIdentityBoundary(
  events: readonly { type: string; seq?: number; time?: number; data: unknown }[],
): TaskIdentityBoundary | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type !== 'user/message' || generatedContext(event)) continue
    const data = event.data as { content?: unknown; message?: { content?: unknown } }
    const text = contentText(data.content ?? data.message?.content)
    const end = text.lastIndexOf(TASK_PACKET_END)
    if (end < 0) continue
    let before = end
    while (before >= 0) {
      const start = text.lastIndexOf(TASK_PACKET_START, before)
      if (start < 0) break
      try {
        const value = JSON.parse(text.slice(start + TASK_PACKET_START.length, end).trim()) as Record<string, unknown>
        const maxTokens = (value.budget as { maxTokens?: unknown } | undefined)?.maxTokens
        const maxDirectChildren = (value.authority as { maxDirectChildren?: unknown } | undefined)?.maxDirectChildren
        if (value.schemaVersion === 2
          && typeof value.sessionId === 'string' && value.sessionId.length > 0
          && typeof value.runId === 'string' && UUID_PATTERN.test(value.runId)
          && typeof value.completionToken === 'string' && UUID_PATTERN.test(value.completionToken)
          && typeof value.objective === 'string' && value.objective.length > 0
          && (value.writerMode === 'writer' || value.writerMode === 'read_only')) {
          return {
            identity: {
              schemaVersion: 2,
              objective: value.objective, sharedContext: value.sharedContext, modelPlan: value.modelPlan,
              executionBrief: value.executionBrief, verification: value.verification,
              escalationConditions: value.escalationConditions, budget: value.budget,
              acceptanceCriteria: value.acceptanceCriteria, constraints: value.constraints,
              supervisionMode: value.supervisionMode ?? (value.writerMode === 'read_only' ? 'delegated' : 'reviewed'),
              executionReviewContract: value.executionReviewContract,
              allowedScope: value.allowedScope,
              parentRunId: value.parentRunId,
              terminalReviewContract: value.terminalReviewContract,
              reviewWorkstreams: (value.executionBrief as { workstreams?: unknown } | undefined)?.workstreams,
              sessionId: value.sessionId,
              runId: value.runId,
              completionToken: value.completionToken,
              writerMode: value.writerMode,
              ...typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens > 0
                ? { tokenBudget: maxTokens }
                : {},
              ...typeof maxDirectChildren === 'number'
                && Number.isSafeInteger(maxDirectChildren) && maxDirectChildren >= 0
                ? { maxDirectChildren }
                : {},
            },
            boundarySeq: event.seq ?? index,
            ...event.time === undefined ? {} : { boundaryTime: event.time },
          }
        }
        if (value.schemaVersion === 1
          && typeof value.taskId === 'string' && value.taskId.length > 0
          && typeof value.completionToken === 'string' && value.completionToken.length > 0
          && typeof value.objective === 'string' && value.objective.length > 0
          && (value.writerMode === 'writer' || value.writerMode === 'read_only')) {
          return {
            identity: {
              schemaVersion: 1, sessionId: value.taskId, completionToken: value.completionToken,
              writerMode: value.writerMode,
            },
            boundarySeq: event.seq ?? index,
            ...event.time === undefined ? {} : { boundaryTime: event.time },
          }
        }
      } catch { /* Try an earlier opening marker in the same message. */ }
      before = start - 1
    }
  }
  return undefined
}

function latestTaskIdentity(
  events: readonly { type: string; seq?: number; time?: number; data: unknown }[],
): TaskIdentity | undefined {
  return latestTaskIdentityBoundary(events)?.identity
}

interface TokenBuckets {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export type TokenBudgetStatus = 'ACTIVE' | 'EXHAUSTED' | 'OVERSHOT'

export interface TokenBudgetState extends TokenBuckets {
  runId: string
  limitTokens: number
  usedTokens: number
  remainingTokens: number
  exhausted: boolean
  status: TokenBudgetStatus
  overshootTokens: number
  sessions: number
}

export interface TokenBudgetStateRequest {
  schemaVersion: 1
  sessionId: string
  runId: string
}

export interface TokenBudgetStateReceipt extends TokenBudgetState {
  schemaVersion: 1
  sessionId: string
  coverage: 'run_tree'
  enforcement: 'DSH_HOST_RUNTIME'
  overshootBound: 'IN_FLIGHT_MODEL_RESPONSES'
}


function ownTaskBoundaries(session: RuntimeSession): TaskIdentityBoundary[] {
  const ownStart = session.header.seedLength ?? 0
  return session.events.flatMap((event) => {
    if (event.seq < ownStart) return []
    const boundary = latestTaskIdentityBoundary([event])
    return boundary === undefined ? [] : [boundary]
  })
}

function eventWithinRunWindow(
  event: RuntimeEvent,
  startTime: number | undefined,
  endTime: number | undefined,
): boolean {
  if (event.time === undefined) return true
  return (startTime === undefined || event.time >= startTime)
    && (endTime === undefined || event.time < endTime)
}

/**
 * Find the durable boundary where one session joined a supervised run.
 *
 * Root sessions join at their own task packet. Descendants join when their own
 * suffix first accepts work during that root packet's time window. Fork seeds
 * are excluded by `seedLength`, so inherited parent usage is never counted.
 * Child prompt text cannot create a new run owner or detach durable parent lineage.
 */
function runAffiliationBoundary(
  session: RuntimeSession,
  root: RuntimeSession,
  runId: string,
): number | undefined {
  const rootBoundaries = ownTaskBoundaries(root)
  const rootIndex = rootBoundaries.findIndex(boundary =>
    boundary.identity.schemaVersion === 2
    && boundary.identity.sessionId === root.header.id
    && boundary.identity.runId === runId)
  if (rootIndex < 0) return undefined
  const rootBoundary = rootBoundaries[rootIndex]
  if (rootBoundary === undefined) return undefined
  if (session.header.id === root.header.id) return rootBoundary.boundarySeq

  const nextRootBoundary = rootBoundaries[rootIndex + 1]
  const ownStart = session.header.seedLength ?? 0
  return session.events.find(event => event.seq >= ownStart
    && event.type === 'user/message'
    && eventWithinRunWindow(event, rootBoundary.boundaryTime, nextRootBoundary?.boundaryTime))?.seq
}

function ownRunTokens(session: RuntimeSession, root: RuntimeSession, runId: string): TokenBuckets | undefined {
  const affiliationBoundary = runAffiliationBoundary(session, root, runId)
  if (affiliationBoundary === undefined) return undefined
  const fromSeq = Math.max(affiliationBoundary + 1, session.header.seedLength ?? 0)
  const boundaries = ownTaskBoundaries(root)
  const nextBoundary = boundaries[boundaries.findIndex(b => b.identity.runId === runId) + 1]
  const samples = new Map<string, TokenBuckets>()
  const metered = meteredCompactions(session.events)
  for (const event of session.events) {
    if (event.seq < fromSeq) continue
    if (event.type === 'dsh-gate/aux-usage') {
      if ((event.data as { runId?: string }).runId !== runId) continue
    } else if (nextBoundary !== undefined && (session.header.id === root.header.id
      ? event.seq >= nextBoundary.boundarySeq : !eventWithinRunWindow(event, undefined, nextBoundary.boundaryTime))) continue
    if (event.type === 'compaction/summary' && metered.has(String((event.data as { compactionId?: string }).compactionId))) continue
    const sample = usageSample(event)
    if (sample !== undefined) samples.set(sample.key, sample.buckets)
  }
  const total: TokenBuckets = {
    uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  }
  for (const sample of samples.values()) {
    total.uncachedInputTokens += sample.uncachedInputTokens
    total.outputTokens += sample.outputTokens
    total.cacheReadTokens += sample.cacheReadTokens
    total.cacheWriteTokens += sample.cacheWriteTokens
  }
  return total
}

function isDescendantOf(
  header: RuntimeSessionHeader,
  rootId: string,
  headers: ReadonlyMap<string, RuntimeSessionHeader>,
): boolean {
  let current: RuntimeSessionHeader | undefined = header
  const seen = new Set<string>()
  while (current !== undefined) {
    const id = current.id
    if (id === rootId) return true
    if (seen.has(id) || current.parentSession === undefined) return false
    seen.add(id)
    current = headers.get(current.parentSession)
  }
  return false
}

function sumBudget(
  rootId: string,
  runId: string,
  limitTokens: number,
  sessions: readonly RuntimeSession[],
): TokenBudgetState {
  const buckets: TokenBuckets = {
    uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  }
  const root = sessions.find(session => session.header.id === rootId)
  if (root === undefined) return budgetFromBuckets(runId, limitTokens, buckets, 0)
  let counted = 0
  for (const session of sessions) {
    const own = ownRunTokens(session, root, runId)
    if (own === undefined) continue
    counted++
    buckets.uncachedInputTokens += own.uncachedInputTokens
    buckets.outputTokens += own.outputTokens
    buckets.cacheReadTokens += own.cacheReadTokens
    buckets.cacheWriteTokens += own.cacheWriteTokens
  }
  return budgetFromBuckets(runId, limitTokens, buckets, counted)
}

function budgetFromBuckets(
  runId: string,
  limitTokens: number,
  buckets: TokenBuckets,
  sessions: number,
): TokenBudgetState {
  const usedTokens = buckets.uncachedInputTokens + buckets.outputTokens
    + buckets.cacheReadTokens + buckets.cacheWriteTokens
  const overshootTokens = Math.max(0, usedTokens - limitTokens)
  return {
    ...buckets,
    runId,
    limitTokens,
    usedTokens,
    remainingTokens: Math.max(0, limitTokens - usedTokens),
    exhausted: usedTokens >= limitTokens,
    status: overshootTokens > 0 ? 'OVERSHOT' : usedTokens === limitTokens ? 'EXHAUSTED' : 'ACTIVE',
    overshootTokens,
    sessions,
  }
}

/** Pure live-session fold, exported for focused tests and immediate usage-event enforcement. */
export function liveTokenBudgetState(
  sessions: readonly RuntimeSession[],
  rootId: string,
  runId: string,
  limitTokens: number,
): TokenBudgetState {
  const headers = new Map(sessions.map(session => [session.header.id, session.header]))
  return sumBudget(
    rootId,
    runId,
    limitTokens,
    sessions.filter(session => isDescendantOf(session.header, rootId, headers)),
  )
}

async function durableTokenBudgetState(
  ctx: SupervisorRuntimeContext,
  rootId: string,
  runId: string,
  limitTokens: number,
  cache: Map<string, { revision: string; session: RuntimeSession }>,
): Promise<TokenBudgetState> {
  const live = new Map(ctx.sessions.list().map(session => [session.header.id, session]))
  const snapshots = await ctx.sessionPersistence.listSnapshots()
  const headers = new Map(snapshots.map(snapshot => [snapshot.header.id, snapshot.header]))
  for (const session of live.values()) headers.set(session.header.id, session.header)
  const related = [...headers.values()].filter(header => isDescendantOf(header, rootId, headers))
  const revisions = new Map(snapshots.map(snapshot => [snapshot.header.id, snapshot.revision]))
  const durableSessions: RuntimeSession[] = []
  for (const header of related) {
    const resident = live.get(header.id)
    if (resident !== undefined) {
      durableSessions.push(resident)
      continue
    }
    const revision = revisions.get(header.id)
    if (revision === undefined) continue
    let cached = cache.get(header.id)
    if (cached?.revision !== revision) {
      const inspected = await ctx.sessionPersistence.inspect(header.id)
      cached = {
        revision,
        session: { header: inspected.meta, events: inspected.events },
      }
      cache.set(header.id, cached)
    }
    durableSessions.push(cached.session)
  }
  for (const id of cache.keys()) {
    if (!headers.has(id)) cache.delete(id)
  }
  return sumBudget(rootId, runId, limitTokens, durableSessions)
}

async function budgetRootSession(
  ctx: SupervisorRuntimeContext,
  sessionId: string,
): Promise<RuntimeSession | undefined> {
  const resident = ctx.sessions.list().find(session => session.header.id === sessionId)
  if (resident !== undefined) return resident
  const snapshots = await ctx.sessionPersistence.listSnapshots()
  if (!snapshots.some(snapshot => snapshot.header.id === sessionId)) return undefined
  const inspected = await ctx.sessionPersistence.inspect(sessionId)
  return { header: inspected.meta, events: inspected.events }
}

/** Read-only Host projection of the same durable run-tree accounting used by the guards. */
export async function tokenBudgetStateForRun(
  ctx: SupervisorRuntimeContext,
  request: TokenBudgetStateRequest,
): Promise<TokenBudgetStateReceipt> {
  if (request.schemaVersion !== 1 || request.sessionId.trim() === '' || !UUID_PATTERN.test(request.runId)) {
    throw new Error('invalid token budget state request')
  }
  const root = await budgetRootSession(ctx, request.sessionId)
  if (root === undefined) throw new Error(`DSH session not found: ${request.sessionId}`)
  if (root.header.parentSession !== undefined) throw new Error('Budget authority belongs to the durable Root, not a child prompt')
  const boundary = ownTaskBoundaries(root).findLast(candidate => candidate.identity.schemaVersion === 2
    && candidate.identity.sessionId === request.sessionId
    && candidate.identity.runId === request.runId)
  if (boundary?.identity.tokenBudget === undefined) {
    throw new Error(`run ${request.runId} has no Host-enforced token budget`)
  }
  const state = await durableTokenBudgetState(
    ctx,
    request.sessionId,
    request.runId,
    boundary.identity.tokenBudget,
    new Map(),
  )
  return {
    schemaVersion: 1,
    sessionId: request.sessionId,
    ...state,
    coverage: 'run_tree',
    enforcement: 'DSH_HOST_RUNTIME',
    overshootBound: 'IN_FLIGHT_MODEL_RESPONSES',
  }
}

/** Register a bounded Host-local endpoint for budget observability without a model call. */
export function registerTokenBudgetStateRoute(
  webServer: SupervisorRuntimeContext['webServer'],
  runtime: SupervisorRuntimeContext,
): () => void {
  return webServer.register({
    kind: 'exact',
    path: TOKEN_BUDGET_STATE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (!authorizeSupervisorRequest(req, res)) return
      let rpcId = 'invalid'
      const send = (result: unknown): void => {
        if (res.destroyed) return
        const body = JSON.stringify({ type: 'server-response', rpcId, result })
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
        })
        res.end(body)
      }
      try {
        if (req.method !== 'POST') throw new Error('token budget state requires POST')
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          size += buffer.length
          if (size > 16 * 1024) throw new Error('token budget state body is too large')
          chunks.push(buffer)
        }
        const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        if (envelope.type !== 'client-request' || typeof envelope.rpcId !== 'string'
          || envelope.method !== 'dsh-gate.budget-state') {
          throw new Error('invalid token budget state request envelope')
        }
        rpcId = envelope.rpcId
        const value = await tokenBudgetStateForRun(runtime, envelope.payload as TokenBudgetStateRequest)
        send({ ok: true, value })
      } catch (error) {
        send({ ok: false, error: {
          code: 'BUDGET_STATE_FAILED',
          message: error instanceof Error ? error.message : String(error),
        } })
      }
    },
  })
}

const BUDGET_REASON = 'dsh-gate:token-budget-exhausted'
const BUDGET_REQUEST_REASON = 'dsh-gate:token-budget-request-rejected'
const BUDGET_ACCOUNTING_REASON = 'dsh-gate:token-budget-accounting-failed'

function runBudgetKey(rootId: string, runId: string): string {
  return `${rootId}\u0000${runId}`
}

function requestBudgetKey(sessionId: string, turn: number, step: number): string {
  return `${sessionId}\u0000${turn}\u0000${step}`
}

function reservedTokens(reservations: readonly DurableBudgetReservation[], except?: string): number {
  let total = 0
  for (const reservation of reservations) {
    const key = reservation.auxiliaryId === undefined ? requestBudgetKey(reservation.requestSessionId, reservation.turn, reservation.step) : `aux:${reservation.auxiliaryId}`
    if (key !== except) total += reservation.inputTokens + reservation.outputTokens
  }
  return total
}

function durableReservationId(reservation: DurableBudgetReservation): string {
  if (reservation.auxiliaryId !== undefined) return `${runBudgetKey(reservation.rootSessionId, reservation.runId)}\u0000aux:${reservation.auxiliaryId}`
  return `${runBudgetKey(reservation.rootSessionId, reservation.runId)}\u0000${requestBudgetKey(
    reservation.requestSessionId, reservation.turn, reservation.step,
  )}`
}

function durableReservationStatus(
  events: readonly RuntimeEvent[],
  reservation: DurableBudgetReservation,
): 'ambiguous' | 'never_dispatched' | 'settled' {
  if (reservation.auxiliaryId !== undefined) {
    // No durable usage checkpoint means unknown provider effect. Never infer
    // settlement from a surrounding agent step/turn or a missing start marker.
    return events.some(e => e.type === 'dsh-gate/aux-usage'
      && (e.data as { requestId?: string; settled?: boolean }).requestId === reservation.auxiliaryId
      && (e.data as { settled?: boolean }).settled === true
      && usageSample(e) !== undefined) ? 'settled' : 'ambiguous'
  }
  const startIndex = events.findIndex(event => event.type === 'step/start'
    && (event.data as { turn?: unknown; step?: unknown }).turn === reservation.turn
    && (event.data as { turn?: unknown; step?: unknown }).step === reservation.step)
  if (startIndex < 0) return 'never_dispatched'
  for (const event of events.slice(startIndex + 1)) {
    const data = event.data as { turn?: unknown; step?: unknown }
    if (data.turn !== reservation.turn) continue
    if (usageSample(event)?.key === `${String(reservation.turn)}:${String(reservation.step)}`) return 'settled'
    if (event.type === 'step/end' && data.step === reservation.step) return 'settled'
    if (event.type === 'turn/end') return 'settled'
  }
  return 'ambiguous'
}

async function reconcileDurableReservations(
  runtime: SupervisorRuntimeContext,
  ledger: BudgetReservationLedger,
  rootSessionId: string,
  runId: string,
  active: ReadonlySet<string>,
): Promise<DurableBudgetReservation[]> {
  const reservations = await ledger.list(rootSessionId, runId)
  const snapshots = await runtime.sessionPersistence.listSnapshots()
  const durableIds = new Set(snapshots.map(snapshot => snapshot.header.id))
  const retained: DurableBudgetReservation[] = []
  for (const reservation of reservations) {
    if (active.has(durableReservationId(reservation))) {
      retained.push(reservation)
      continue
    }
    if (!durableIds.has(reservation.requestSessionId)) {
      if (reservation.auxiliaryId !== undefined) { retained.push(reservation); continue }
      await ledger.settle(reservation)
      continue
    }
    const inspected = await runtime.sessionPersistence.inspect(reservation.requestSessionId)
    if (durableReservationStatus(inspected.events, reservation) === 'ambiguous') retained.push(reservation)
    else await ledger.settle(reservation)
  }
  return retained
}

/** Minimal keyed mutex used only for short Host-side admission accounting sections. */
async function withKeyedLock<T>(
  locks: Map<string, Promise<void>>,
  key: string,
  task: () => Promise<T>,
): Promise<T> {
  const prior = locks.get(key) ?? Promise.resolve()
  let release = (): void => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  const tail = prior.then(() => held)
  locks.set(key, tail)
  await prior
  try {
    return await task()
  } finally {
    release()
    if (locks.get(key) === tail) locks.delete(key)
  }
}

function cancelRun(ctx: SupervisorRuntimeContext, rootId: string, runId: string, reason: string): void {
  const sessions = ctx.sessions.list()
  const headers = new Map(sessions.map(session => [session.header.id, session.header]))
  const related = sessions.filter(session => isDescendantOf(session.header, rootId, headers))
  const root = related.find(session => session.header.id === rootId)
  if (root === undefined) return
  for (const candidate of ctx.agents.list()) {
    if (related.some(session => session.header.id === candidate.session.header.id)
      && ownRunTokens(candidate.session, root, runId) !== undefined) {
      candidate.cancel({ kind: 'hook', reason })
    }
  }
}

function budgetIdentityForSession(
  session: RuntimeSession,
  sessions: readonly RuntimeSession[],
): TaskIdentity | undefined {
  const headers = new Map(sessions.map(candidate => [candidate.header.id, candidate.header]))
  const candidates = sessions.flatMap((root) => {
    if (root.header.parentSession !== undefined || !isDescendantOf(session.header, root.header.id, headers)) return []
    const boundary = ownTaskBoundaries(root).at(-1)
    if (boundary?.identity.schemaVersion !== 2
      || boundary.identity.sessionId !== root.header.id
      || boundary.identity.runId === undefined
      || boundary.identity.tokenBudget === undefined
      || ownRunTokens(session, root, boundary.identity.runId) === undefined) return []
    return [{ identity: boundary.identity, time: boundary.boundaryTime ?? -1, seq: boundary.boundarySeq }]
  })
  candidates.sort((left, right) => left.time - right.time || left.seq - right.seq)
  return candidates.at(-1)?.identity
}

function budgetReason(state: TokenBudgetState): string {
  return `${BUDGET_REASON};runId=${state.runId};used=${state.usedTokens};limit=${state.limitTokens}`
}

/** Validate a handoff against the latest durable task packet before concluding the turn. */
export function handoffIdentityError(
  events: readonly { type: string; data: unknown }[],
  args: HandoffIdentityArgs,
): string | undefined {
  const identity = latestTaskIdentity(events)
  if (identity === undefined) return 'supervisor_handoff found no valid latest dsh-gate task packet'
  const addressError = taskAddressError(identity, args, 'supervisor_handoff')
  if (addressError !== undefined) return addressError
  if (args.completionToken !== identity.completionToken) {
    return 'supervisor_handoff completionToken does not match the latest task packet'
  }
  return undefined
}

function taskAddressError(
  identity: TaskIdentity,
  args: ProgressIdentityArgs,
  toolName: string,
): string | undefined {
  if (identity.schemaVersion === 2) {
    if (args.sessionId !== identity.sessionId) return `${toolName} sessionId does not match the latest task packet`
    if (args.runId !== identity.runId) return `${toolName} runId does not match the latest task packet`
  } else if (args.taskId !== identity.sessionId) {
    return `${toolName} taskId does not match the latest task packet`
  }
  return undefined
}

/** Validate a semantic progress record against the latest durable task packet. */
export function progressIdentityError(
  events: readonly { type: string; data: unknown }[],
  args: ProgressIdentityArgs,
): string | undefined {
  const identity = latestTaskIdentity(events)
  if (identity === undefined) return 'supervisor_progress found no valid latest dsh-gate task packet'
  return taskAddressError(identity, args, 'supervisor_progress')
}

function latestTaskBoundary(events: readonly { type: string; data: unknown }[]): number {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type !== 'user/message' || generatedContext(event)) continue
    const data = event.data as { content?: unknown; message?: { content?: unknown } }
    if (contentText(data.content ?? data.message?.content).includes(TASK_PACKET_START)) return index
  }
  return 0
}

function sameProgress(left: SupervisorProgressArgs, right: SupervisorProgressArgs): boolean {
  return left.phase === right.phase
    && left.milestone === right.milestone
    && left.nextAction === right.nextAction
    && left.currentHypothesis === right.currentHypothesis
    && left.risk === right.risk
    && left.riskLevel === right.riskLevel
    && JSON.stringify(left.reviewEvidence) === JSON.stringify(right.reviewEvidence)
    && left.needsSupervisor === right.needsSupervisor
    && JSON.stringify(left.decision) === JSON.stringify(right.decision)
}

/**
 * Decide whether the current progress call should become an accepted durable
 * record. DSH records tool/call before execute, so the last matching call is
 * the current one and earlier calls are the rate-limit/deduplication history.
 */
export function supervisorProgressDecision(
  events: readonly { type: string; time?: number; data: unknown }[],
  args: SupervisorProgressArgs,
  now = Date.now(),
): { accepted: true } | { accepted: false; reason: 'duplicate' | 'rate_limited' } {
  const calls = events.slice(latestTaskBoundary(events)).flatMap((event) => {
    if (event.type !== 'tool/call') return []
    const data = event.data as { name?: unknown; arguments?: unknown }
    if (data.name !== 'supervisor_progress' || typeof data.arguments !== 'string') return []
    try {
      return [{ args: JSON.parse(data.arguments) as SupervisorProgressArgs, time: event.time }]
    } catch { return [] }
  })
  const previous = calls.at(-2)
  if (previous === undefined) return { accepted: true }
  if (sameProgress(previous.args, args)) return { accepted: false, reason: 'duplicate' }
  // A plan delta or a downgrade must not disappear in the ordinary milestone throttle.
  const review = args.reviewEvidence && latestTaskIdentity(events)?.executionReviewContract === EXECUTION_CONTRACT
    ? args.reviewEvidence : undefined
  const changedPlan = review && (review.planChanges.length > 0 || review.omitted.planChanges > 0)
  const downgrade = review?.criteria.some(c => {
    if (c.status === 'met') return false
    for (let i = calls.length - 2; i >= 0; i--) {
      const claims = calls[i]?.args?.reviewEvidence?.criteria
      if (!Array.isArray(claims)) continue
      const prior = claims.find(old => old?.workstreamId === c.workstreamId && old.doneWhenIndex === c.doneWhenIndex)
      if (prior) return prior.status === 'met'
    }
    return false
  })
  if (!changedPlan && !downgrade && !args.needsSupervisor && args.decision === undefined
    && args.riskLevel !== 'high' && args.riskLevel !== 'critical'
    && typeof previous.time === 'number' && now - previous.time < SUPERVISOR_PROGRESS_MIN_INTERVAL_MS) {
    return { accepted: false, reason: 'rate_limited' }
  }
  return { accepted: true }
}

export function reportedFailureDecision(
  events: readonly { type: string; data: unknown }[],
  signature: string,
  budget: number,
): { count: number; exhausted: boolean } {
  const count = events.slice(latestTaskBoundary(events)).filter((event) => {
    if (event.type !== 'tool/call') return false
    const data = event.data as { name?: unknown; arguments?: unknown }
    if (data.name !== 'supervisor_report_failure' || typeof data.arguments !== 'string') return false
    try {
      const parsed = JSON.parse(data.arguments) as { failureSignature?: unknown }
      return parsed.failureSignature === signature
    } catch {
      return false
    }
  }).length
  return { count, exhausted: count >= budget }
}

export function reportedFailurePayloadError(args: {
  failureSignature: string
  summary: string
  hypothesis: string
}): string | undefined {
  if (args.failureSignature.length > HANDOFF_FAILURE_SIGNATURE_LIMIT) {
    return `supervisor_report_failure failureSignature exceeds ${HANDOFF_FAILURE_SIGNATURE_LIMIT} characters`
  }
  if (args.summary.length > REPORTED_FAILURE_SUMMARY_LIMIT) {
    return `supervisor_report_failure summary exceeds ${REPORTED_FAILURE_SUMMARY_LIMIT} characters`
  }
  if (args.hypothesis.length > REPORTED_FAILURE_HYPOTHESIS_LIMIT) {
    return `supervisor_report_failure hypothesis exceeds ${REPORTED_FAILURE_HYPOTHESIS_LIMIT} characters`
  }
  return undefined
}

/** Failure recovery authority belongs only to the currently addressed Root session. */
export function reportedFailureIdentityError(
  events: readonly { type: string; seq?: number; time?: number; data: unknown }[],
  currentSessionId: string,
): string | undefined {
  const identity = latestTaskIdentity(events)
  if (identity === undefined) return 'supervisor_report_failure requires a valid supervised task packet'
  if (identity.sessionId !== currentSessionId) {
    return `supervisor_report_failure is Root-only; task packet addresses ${identity.sessionId}, current session is ${currentSessionId}`
  }
  return undefined
}

/** Install Host-owned live and post-restart token-budget enforcement. */
export function installDirectChildAuthorityGuards(
  runtime: SupervisorRuntimeContext,
  options: { directChildToolNames?: readonly string[] } = {},
): void {
  const toolNames = new Set(options.directChildToolNames ?? ['subagent', 'subagent_fork'])
  const locks = new Map<string, Promise<void>>()
  const pendingByRun = new Map<string, Set<symbol>>()
  const runByExecution = new Map<symbol, string>()

  const release = (token: symbol): void => {
    const runKey = runByExecution.get(token)
    if (runKey === undefined) return
    runByExecution.delete(token)
    const pending = pendingByRun.get(runKey)
    pending?.delete(token)
    if (pending?.size === 0) pendingByRun.delete(runKey)
  }

  runtime.on('tools/result', (execution) => { release(execution.token) })
  runtime.on('tools/pre-execute', async (execution, next) => {
    const delegated = await next()
    if (delegated.kind !== 'allow' || !toolNames.has(execution.name) || execution.agent === undefined) {
      return delegated
    }
    const { session } = execution.agent
    const boundary = latestTaskIdentityBoundary(session.events)
    const identity = boundary?.identity
    if (boundary === undefined
      || identity?.schemaVersion !== 2
      || identity.runId === undefined
      || identity.sessionId !== session.header.id
      || identity.maxDirectChildren === undefined) return delegated
    if (boundary.boundaryTime === undefined) {
      return { kind: 'deny', reason: `dsh-gate:direct-child-accounting-failed;runId=${identity.runId};error=missing-task-boundary-time` }
    }

    const { boundaryTime } = boundary
    const { maxDirectChildren } = identity
    const runKey = runBudgetKey(identity.sessionId, identity.runId)
    return withKeyedLock(locks, runKey, async () => {
      try {
        const snapshots = await runtime.sessionPersistence.listSnapshots()
        const headers = new Map<string, RuntimeSessionHeader>()
        for (const snapshot of snapshots) headers.set(snapshot.header.id, snapshot.header)
        for (const candidate of runtime.sessions.list()) headers.set(candidate.header.id, candidate.header)
        const created = [...headers.values()].filter(header => header.parentSession === identity.sessionId
          && header.createdAt !== undefined && header.createdAt >= boundaryTime).length
        const pending = pendingByRun.get(runKey) ?? new Set<symbol>()
        if (created + pending.size >= maxDirectChildren) {
          return {
            kind: 'deny' as const,
            reason: `dsh-gate:direct-child-limit;runId=${identity.runId};used=${created + pending.size};limit=${maxDirectChildren}`,
          }
        }
        pending.add(execution.token)
        pendingByRun.set(runKey, pending)
        runByExecution.set(execution.token, runKey)
        return delegated
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          kind: 'deny' as const,
          reason: `dsh-gate:direct-child-accounting-failed;runId=${identity.runId};error=${message.slice(0, 256)}`,
        }
      }
    })
  })
}

export function installTokenBudgetGuards(
  runtime: SupervisorRuntimeContext,
  options: {
    maxReservedOutputTokensPerRequest?: number
    reservationLedger?: BudgetReservationLedger
  } = {},
): DispatchGuard {
  const maxReservedOutputTokensPerRequest = options.maxReservedOutputTokensPerRequest ?? 8_192
  const reservationLedger = options.reservationLedger ?? new FileBudgetReservationLedger()
  const durableUsageCache = new Map<string, { revision: string; session: RuntimeSession }>()
  const promptAssemblies = new WeakMap<RuntimeAgent, PromptAssembly>()
  const locks = new Map<string, Promise<void>>()
  const activeReservations = new Set<string>()
  const reservationGenerations = new Map<string, number>()
  const reservationWaiters = new Map<string, Set<() => void>>()

  const notifyReservationChange = (runKey: string): void => {
    reservationGenerations.set(runKey, (reservationGenerations.get(runKey) ?? 0) + 1)
    const waiters = reservationWaiters.get(runKey)
    if (waiters === undefined) return
    reservationWaiters.delete(runKey)
    for (const wake of waiters) wake()
  }

  const settleEventReservations = async (session: RuntimeSession, event: RuntimeEvent): Promise<void> => {
    if (event.type !== 'assistant/message' && event.type !== 'step/end' && event.type !== 'turn/end') return
    const packet = budgetIdentityForSession(session, runtime.sessions.list())
    if (packet?.schemaVersion !== 2 || packet.runId === undefined) return
    const data = event.data as { turn?: unknown; step?: unknown }
    if (typeof data.turn !== 'number') return
    const runKey = runBudgetKey(packet.sessionId, packet.runId)
    try {
      if (!await runtime.sessions.flush(session)) return
      const durable = await reservationLedger.list(packet.sessionId, packet.runId)
      const matches = durable.filter(reservation => reservation.auxiliaryId === undefined && reservation.requestSessionId === session.header.id
        && reservation.turn === data.turn
        && (typeof data.step !== 'number' || reservation.step === data.step))
      for (const reservation of matches) {
        await reservationLedger.settle(reservation)
        activeReservations.delete(durableReservationId(reservation))
      }
      if (matches.length > 0) notifyReservationChange(runKey)
    } catch {
      // Fail closed: a reservation remains charged until a later durable
      // checkpoint or restart reconciliation proves the request settled.
    }
  }

  const waitForReservation = async (runKey: string, generation: number, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted()
    if ((reservationGenerations.get(runKey) ?? 0) !== generation) return
    await new Promise<void>((resolve, reject) => {
      const waiters = reservationWaiters.get(runKey) ?? new Set<() => void>()
      reservationWaiters.set(runKey, waiters)
      const settle = (): void => {
        signal.removeEventListener('abort', abort)
        waiters.delete(settle)
        if (waiters.size === 0 && reservationWaiters.get(runKey) === waiters) {
          reservationWaiters.delete(runKey)
        }
        resolve()
      }
      const abort = (): void => {
        waiters.delete(settle)
        if (waiters.size === 0 && reservationWaiters.get(runKey) === waiters) {
          reservationWaiters.delete(runKey)
        }
        reject(signal.reason)
      }
      waiters.add(settle)
      signal.addEventListener('abort', abort, { once: true })
      if ((reservationGenerations.get(runKey) ?? 0) !== generation) settle()
    })
  }

  runtime.on('system-prompt/assemble', async (_assembly, context, next) => {
    let resolved = await next()
    if (context.agent !== undefined) {
      const text = compactionReminder(context.agent.session)
      if (text) resolved = { ...resolved, contexts: [...resolved.contexts, { name: 'dsh-gate:checkpoint', text }] }
      promptAssemblies.set(context.agent, resolved)
    }
    return resolved
  })

  // The guard lives in the independently owned Host process, so loss of the
  // MCP/Codex client cannot reset or disable it. A stream usage sample gives an
  // immediate live-tree brake; every pre-step also reconciles persisted cold
  // descendants so Host restart and completed children remain accounted for.
  runtime.on('session/event', (session, event) => {
    void mirrorCheckpoint(session, event)
    void settleEventReservations(session, event)
    if (usageSample(event) === undefined) return
    const sessions = runtime.sessions.list()
    const packet = budgetIdentityForSession(session, sessions)
    if (packet?.schemaVersion !== 2 || packet.runId === undefined || packet.tokenBudget === undefined) return
    const state = liveTokenBudgetState(sessions, packet.sessionId, packet.runId, packet.tokenBudget)
    if (state.exhausted) cancelRun(runtime, packet.sessionId, packet.runId, budgetReason(state))
  })

  runtime.on('agent/pre-step', async ({ agent }, next) => {
    const packet = budgetIdentityForSession(agent.session, runtime.sessions.list())
    if (packet?.schemaVersion !== 2 || packet.runId === undefined || packet.tokenBudget === undefined) return next()
    try {
      const state = await durableTokenBudgetState(
        runtime, packet.sessionId, packet.runId, packet.tokenBudget, durableUsageCache,
      )
      if (!state.exhausted) return next()
      cancelRun(runtime, packet.sessionId, packet.runId, budgetReason(state))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      cancelRun(
        runtime,
        packet.sessionId,
        packet.runId,
        `${BUDGET_ACCOUNTING_REASON};runId=${packet.runId};error=${message.slice(0, 256)}`,
      )
    }
    return { kind: 'reject' }
  })

  // Request errors settle only after the loop appends and checkpoints the
  // corresponding step/end. Releasing here would lose the reservation if the
  // Host crashed between this hook and that durable boundary.
  runtime.on('agent/request-error', async (_payload, next) => next())

  runtime.on('agent/request', async ({ agent, turn, step, signal }, next) => {
    const proposed = await next()
    const packet = budgetIdentityForSession(agent.session, runtime.sessions.list())
    if (packet?.schemaVersion !== 2 || packet.runId === undefined || packet.tokenBudget === undefined) return proposed
    const assembly = promptAssemblies.get(agent)
    if (assembly === undefined) {
      cancelRun(runtime, packet.sessionId, packet.runId,
        `${BUDGET_ACCOUNTING_REASON};runId=${packet.runId};error=missing-prompt-assembly`)
      return proposed
    }

    const { sessionId: rootId, runId, tokenBudget } = packet
    const runKey = runBudgetKey(rootId, runId)
    const requestKey = requestBudgetKey(agent.session.header.id, turn, step)
    const system = renderPrompt(assembly)
    while (true) {
      const admission = await withKeyedLock(locks, runKey, async () => {
        try {
          const state = await durableTokenBudgetState(
            runtime, rootId, runId, tokenBudget, durableUsageCache,
          )
          const requestHeader: RuntimeRequestHeader = {
            config: proposed,
            ...system === '' ? {} : { system },
            ...assembly.tools.length === 0 ? {} : { tools: assembly.tools },
          }
          const inputTokens = Math.max(0, Math.ceil(runtime.tokenMeter.measure(agent.session, requestHeader).totalTokens))
          const runReservations = await reconcileDurableReservations(
            runtime, reservationLedger, rootId, runId, activeReservations,
          )
          const existing = runReservations.find(reservation =>
            reservation.auxiliaryId === undefined && requestBudgetKey(reservation.requestSessionId, reservation.turn, reservation.step) === requestKey)
          const otherReserved = reservedTokens(runReservations, requestKey)
          const actualRemaining = state.remainingTokens
          if (state.exhausted) {
            return { kind: 'exhausted' as const, state }
          }
          if (actualRemaining <= inputTokens) {
            return { kind: 'insufficient' as const, state, inputTokens }
          }
          if (existing !== undefined) {
            activeReservations.add(durableReservationId(existing))
            return { kind: 'admitted' as const, outputTokens: existing.outputTokens }
          }
          const available = actualRemaining - otherReserved
          if (available <= inputTokens) {
            if (runReservations.some(r => r.auxiliaryId !== undefined && !activeReservations.has(durableReservationId(r)))) {
              throw new Error('Unsettled auxiliary provider usage requires reconciliation')
            }
            return {
              kind: 'wait' as const,
              generation: reservationGenerations.get(runKey) ?? 0,
            }
          }
          const requestedOutput = proposed.maxTokens === undefined
            ? maxReservedOutputTokensPerRequest
            : Math.max(1, Math.floor(proposed.maxTokens))
          const outputTokens = Math.min(requestedOutput, maxReservedOutputTokensPerRequest, available - inputTokens)
          const reservation: DurableBudgetReservation = {
            schemaVersion: 1,
            rootSessionId: rootId,
            runId,
            requestSessionId: agent.session.header.id,
            turn,
            step,
            inputTokens,
            outputTokens,
            createdAt: Date.now(),
          }
          await reservationLedger.reserve(reservation)
          activeReservations.add(durableReservationId(reservation))
          return { kind: 'admitted' as const, outputTokens }
        } catch (error) {
          return { kind: 'error' as const, error }
        }
      })

      if (admission.kind === 'admitted') return { ...proposed, maxTokens: admission.outputTokens }
      if (admission.kind === 'wait') {
        await waitForReservation(runKey, admission.generation, signal)
        continue
      }
      if (admission.kind === 'exhausted') {
        cancelRun(runtime, rootId, runId, budgetReason(admission.state))
        return proposed
      }
      if (admission.kind === 'insufficient') {
        cancelRun(runtime, rootId, runId,
          `${BUDGET_REQUEST_REASON};runId=${runId};used=${admission.state.usedTokens};limit=${tokenBudget};remaining=${admission.state.remainingTokens};requiredInput=${admission.inputTokens}`)
        return proposed
      }
      const message = admission.error instanceof Error ? admission.error.message : String(admission.error)
      cancelRun(runtime, rootId, runId,
        `${BUDGET_ACCOUNTING_REASON};runId=${runId};error=${message.slice(0, 256)}`)
      return proposed
    }
  })

  // Auxiliary calls can run inside the ordinary request's middleware. Waiting
  // for that parent reservation would deadlock, so insufficient shared allowance
  // rejects before dispatch. Unknown provider outcomes retain their reservation.
  return (request, dispatch, auxiliary) => (async function* () {
    if (!auxiliary) { yield* dispatch(); return }
    const session = runtime.sessions.list().find(s => s.header.id === request.sessionId)
    const packet = session === undefined ? undefined : budgetIdentityForSession(session, runtime.sessions.list())
    if (packet?.schemaVersion !== 2 || packet.runId === undefined || packet.tokenBudget === undefined) {
      yield* dispatch(); return
    }
    const { sessionId: rootId, runId, tokenBudget } = packet
    const runKey = runBudgetKey(rootId, runId)
    let reservation: DurableBudgetReservation | undefined
    let invoked = false
    let latestUsage: unknown
    let completed = false
    let terminalUsage = false
    const requestId = randomUUID()
    const append = (session as RuntimeSession & { append?: (type: string, data: unknown) => unknown }).append?.bind(session)
    const compactionId = request.purpose === 'compaction'
      ? (session!.events.findLast(e => e.type === 'compaction/start')?.data as { compactionId?: string } | undefined)?.compactionId
      : undefined
    const checkpoint = async (settled: boolean) => {
      if (latestUsage === undefined) return
      append!('dsh-gate/aux-usage', {
        schemaVersion: 1, rootSessionId: rootId, runId, requestId,
        ...compactionId === undefined ? {} : { compactionId }, usage: latestUsage, settled,
      })
      if (!await runtime.sessions.flush(session!)) throw new Error('auxiliary usage checkpoint failed')
    }
    try {
      if (append === undefined || runtime.tokenMeter.estimateMessage === undefined || !Array.isArray(request.messages)) {
        throw new Error('auxiliary request metering unavailable')
      }
      const header: RuntimeRequestHeader = {
        config: { provider: String(request.provider), model: String(request.model) },
        ...typeof request.system === 'string' ? { system: request.system } : {},
        ...Array.isArray(request.tools) ? { tools: request.tools as PromptAssembly['tools'] } : {},
      }
      // Reuse the native meter on an empty surface for header pricing, then
      // price the actual auxiliary messages rather than the session transcript.
      const inputTokens = Math.ceil(runtime.tokenMeter.measure({ header: session!.header, events: [] }, header).totalTokens
        + request.messages.reduce((total: number, message: unknown) => total + runtime.tokenMeter.estimateMessage!(message), 0))
      if (!Number.isSafeInteger(inputTokens) || inputTokens < 0) throw new Error('invalid auxiliary token estimate')
      reservation = await withKeyedLock(locks, runKey, async () => {
        const state = await durableTokenBudgetState(runtime, rootId, runId, tokenBudget, durableUsageCache)
        if (state.exhausted) throw new Error(budgetReason(state))
        const reserved = await reconcileDurableReservations(runtime, reservationLedger, rootId, runId, activeReservations)
        const available = state.remainingTokens - reservedTokens(reserved)
        if (available <= inputTokens) throw new Error(`${BUDGET_REQUEST_REASON};runId=${runId};remaining=${state.remainingTokens};available=${available};requiredInput=${inputTokens}`)
        const requested = typeof request.maxTokens === 'number' ? Math.floor(request.maxTokens) : maxReservedOutputTokensPerRequest
        if (!Number.isSafeInteger(requested) || requested < 1) throw new Error('invalid auxiliary output allowance')
        const value: DurableBudgetReservation = { schemaVersion: 1, rootSessionId: rootId, runId,
          requestSessionId: session!.header.id, turn: 1, step: 1, auxiliaryId: requestId, inputTokens,
          outputTokens: Math.min(requested, maxReservedOutputTokensPerRequest, available - inputTokens), createdAt: Date.now() }
        await reservationLedger.reserve(value)
        activeReservations.add(durableReservationId(value))
        return value
      })
      append!('dsh-gate/aux-request', { schemaVersion: 1, rootSessionId: rootId, runId, requestId,
        purpose: request.purpose === 'compaction' || request.purpose === 'session-title' ? request.purpose : 'auxiliary',
        inputTokens, maxTokens: reservation.outputTokens })
      if (!await runtime.sessions.flush(session!)) throw new Error('auxiliary request checkpoint failed')
      request.signal?.throwIfAborted()
      const current = budgetIdentityForSession(session!, runtime.sessions.list())
      if (current?.sessionId !== rootId || current.runId !== runId) throw new Error('Auxiliary request belongs to a superseded run')
      const state = liveTokenBudgetState(runtime.sessions.list(), rootId, runId, tokenBudget)
      if (state.exhausted) throw new Error(budgetReason(state))
      const bounded = { ...request, maxTokens: reservation.outputTokens }
      if (Object.isFrozen(request)) Object.freeze(bounded)
      const stream = dispatch(bounded)
      invoked = true
      for await (const chunk of stream) {
        const value = chunk as { type?: string; usage?: unknown; reason?: { kind?: string } }
        if (value?.type === 'finish') terminalUsage = ['stop', 'tool-calls', 'max-tokens'].includes(value.reason?.kind ?? '')
        if (value?.type === 'usage' && usageSample({ type: 'dsh-gate/aux-usage', data: { requestId, usage: value.usage } }) !== undefined) {
          const sample = usageSample({ type: 'dsh-gate/aux-usage', data: { requestId, usage: value.usage } })!
          latestUsage = { inputTokens: sample.buckets.uncachedInputTokens, outputTokens: sample.buckets.outputTokens,
            cacheReadTokens: sample.buckets.cacheReadTokens, cacheWriteTokens: sample.buckets.cacheWriteTokens }
          await checkpoint(false)
          const updated = liveTokenBudgetState(runtime.sessions.list(), rootId, runId, tokenBudget)
          if (updated.exhausted) cancelRun(runtime, rootId, runId, budgetReason(updated))
        }
        yield chunk
      }
      completed = terminalUsage && latestUsage !== undefined
      if (!completed) throw new Error('Auxiliary provider returned incomplete usage; reconciliation required')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'auxiliary accounting failed'
      const reason = message.startsWith('dsh-gate:token-budget-') ? message : `${BUDGET_ACCOUNTING_REASON};runId=${runId}`
      cancelRun(runtime, rootId, runId, reason)
      throw new Error(reason)
    } finally {
      if (reservation !== undefined) {
        try {
          await withKeyedLock(locks, runKey, async () => {
            if (completed && latestUsage !== undefined) await checkpoint(true)
            if (!invoked || (completed && latestUsage !== undefined)) await reservationLedger.settle(reservation!)
          })
        } catch {
          const reason = `${BUDGET_ACCOUNTING_REASON};runId=${runId}`
          cancelRun(runtime, rootId, runId, reason)
          throw new Error(reason)
        } finally {
          activeReservations.delete(durableReservationId(reservation))
          notifyReservationChange(runKey)
        }
      }
    }
  })()
}

/** Reuse durable Root lineage so continuation cannot erase unresolved reports. */
export function rootReviewIssues(root: RuntimeSession) {
  const boundaries = ownTaskBoundaries(root)
  const identity = boundaries.at(-1)?.identity
  const ids = new Set<string>()
  let id: unknown = identity?.runId
  while (typeof id === 'string' && !ids.has(id)) {
    const boundary = boundaries.find(b => b.identity.runId === id)
    if (boundary === undefined) break
    ids.add(id); id = boundary.identity.parentRunId
  }
  return reviewIssuesFromEvents(root.events, root.header.id, ids)
}

/** Runs in the native monotonic guard, including nested PTC dispatches. */
export function supervisorReviewGuard(
  sessions: readonly RuntimeSession[], execution: RuntimeToolExecution,
): string | undefined {
  const session = execution.agent?.session
  if (session === undefined) return undefined
  const headers = new Map(sessions.map(value => [value.header.id, value.header]))
  for (const root of sessions) {
    const boundaries = ownTaskBoundaries(root)
    const identity = boundaries.at(-1)?.identity
    if (identity?.executionReviewContract === EXECUTION_CONTRACT) continue
    if (identity?.supervisionMode !== 'reviewed' || identity.runId === undefined
      || identity.sessionId !== root.header.id
      || !isDescendantOf(session.header, root.header.id, headers)) continue
    const runIds = new Set([identity.runId])
    let parent = identity.parentRunId
    while (typeof parent === 'string' && !runIds.has(parent)) {
      const predecessor = boundaries.find(value => value.identity.runId === parent)?.identity
      if (predecessor === undefined) break
      runIds.add(parent)
      parent = predecessor.parentRunId
    }
    if (![...runIds].some(runId => runAffiliationBoundary(session, root, runId) !== undefined)) continue
    if (reviewCheckpointPending(root.events, root.header.id, runIds)
      && !allowedDuringReview(execution.name, execution.arguments, session.header.id === root.header.id)) {
      return 'dsh-gate:supervisor-review-pending; await explicit approval through supervisor_review before execution; reads and a revised review remain available'
    }
  }
  return undefined
}

/** Uses durable parent lineage and run windows; child task text cannot mint execution authority. */
export function executionRoot(sessions: readonly RuntimeSession[], session: RuntimeSession): { root: RuntimeSession; identity: TaskIdentity } | undefined {
  const headers = new Map(sessions.map(s => [s.header.id, s.header]))
  for (const root of sessions) {
    const identity = ownTaskBoundaries(root).at(-1)?.identity
    if (root.header.parentSession !== undefined || identity?.executionReviewContract !== EXECUTION_CONTRACT || identity.supervisionMode !== 'reviewed'
      || identity.runId === undefined || identity.sessionId !== root.header.id
      || !isDescendantOf(session.header, root.header.id, headers)) continue
    const runIds = new Set([identity.runId])
    let parent = identity.parentRunId
    while (typeof parent === 'string' && !runIds.has(parent)) {
      runIds.add(parent)
      parent = ownTaskBoundaries(root).find(b => b.identity.runId === parent)?.identity.parentRunId
    }
    if (session.header.id === root.header.id) return { root, identity }
    const boundaries = ownTaskBoundaries(root)
    // Child-authored task markers cannot establish a separate execution authority.
    if ([...runIds].some(id => {
      const index = boundaries.findIndex(b => b.identity.runId === id)
      const boundary = boundaries[index]
      return boundary !== undefined && session.events.some(e => e.type === 'user/message'
        && e.seq >= (session.header.seedLength ?? 0)
        && eventWithinRunWindow(e, boundary.boundaryTime, boundaries[index + 1]?.boundaryTime))
    })) return { root, identity }
  }
  return undefined
}

function missingExecutionParent(sessions: readonly RuntimeSession[], session: RuntimeSession): string | undefined {
  const headers = new Map(sessions.map(s => [s.header.id, s.header]))
  const seen = new Set<string>()
  let header = session.header
  while (header.parentSession !== undefined) {
    if (seen.has(header.id)) return header.id
    seen.add(header.id)
    const parent = headers.get(header.parentSession)
    if (parent === undefined) return header.parentSession
    header = parent
  }
  return undefined
}

async function attachExecutionParents(runtime: SupervisorRuntimeContext, session: RuntimeSession): Promise<void> {
  const attempted = new Set<string>()
  while (true) {
    const parent = missingExecutionParent(runtime.sessions.list(), session)
    if (parent === undefined) return
    if (attempted.has(parent) || attempted.size >= 64 || runtime.apiProxy?.sessions.models === undefined) {
      throw new Error('Execution ancestor authority unavailable; recover the Root before resuming its children')
    }
    attempted.add(parent)
    const result = await runtime.apiProxy.sessions.models({ rpcId: `execution-parent:${parent}`, payload: { sessionId: parent } })
    if (!result.result.ok) throw new Error('Execution ancestor authority unavailable; recover the Root before resuming its children')
  }
}

export function executionAuthorityGuard(sessions: readonly RuntimeSession[], execution: RuntimeToolExecution, authority: ExecutionAuthority): string | undefined {
  if (execution.agent === undefined) return undefined
  if (missingExecutionParent(sessions, execution.agent.session) !== undefined) return 'dsh-gate:execution-ancestor-unavailable; recover Root authority before child execution'
  const scope = executionRoot(sessions, execution.agent.session)
  if (scope === undefined || allowedDuringReview(execution.name, execution.arguments, scope.root.header.id === execution.agent.session.header.id)
    || (scope.root.header.id === execution.agent.session.header.id && execution.name === 'supervisor_handoff')) return undefined
  return authority.permits(execution.token) ? undefined : 'dsh-gate:execution-authority-closed; a current durable supervisor phase grant is required'
}

export function installExecutionAuthority(runtime: SupervisorRuntimeContext, authority: ExecutionAuthority): void {
  runtime.on('tools/pre-execute', async (execution, next) => {
    const session = execution.agent?.session
    if (session !== undefined) await attachExecutionParents(runtime, session)
    const scope = session === undefined ? undefined : executionRoot(runtime.sessions.list(), session)
    if (scope === undefined || allowedDuringReview(execution.name, execution.arguments, scope.root.header.id === session?.header.id)
      || (scope.root.header.id === session?.header.id && execution.name === 'supervisor_handoff')) return next()
    if (scope.identity.writerMode === 'read_only') return { kind: 'deny', reason: 'Read-only runs cannot acquire effect authority.' }
    const admitted = await authority.enter(scope.root.header.id, scope.identity.runId!, execution.token, execution.signal,
      async state => {
        if (session?.header.cwd === undefined || scope.root.header.cwd === undefined) return false
        if (await realpath(session.header.cwd) !== await realpath(scope.root.header.cwd)) return false
        // Native send_message queues new work, so it consumes the current grant.
        // Native subagent ownership checks still run; child effects retain the same scope.
        if (execution.name === 'send_message') return scope.root.header.id === session.header.id
        return effectCovered(state, scope.root.header.cwd, execution.name, execution.arguments)
      })
    if (!admitted) return { kind: 'deny', reason: 'Execution is outside the current phase grant or requires revision. Investigate and submit supervisor_review; do not retry the effect.' }
    return next()
  })
  runtime.on('tools/result', execution => authority.finish(execution.token))
  runtime.on('agent/request', async ({ agent, signal }, next) => {
    await attachExecutionParents(runtime, agent.session)
    providerOrigin(runtime, agent.session, signal)
    const scope = executionRoot(runtime.sessions.list(), agent.session)
    if (scope !== undefined) await authority.waitProvider(scope.root.header.id, scope.identity.runId!, signal)
    const proposed = await next()
    if (scope?.identity.modelPlan === undefined) return proposed
    const selected = pinnedRoute(scope.identity.modelPlan, scope.root.header.id !== agent.session.header.id)
    return { ...proposed, ...selected }
  })
}

// A native turn's signal stays bound to its original run across async request
// preparation. A newer task marker must not lend its authority to old input.
const providerOrigins = new WeakMap<AbortSignal, Map<string, string>>()
function providerOrigin(runtime: SupervisorRuntimeContext, session: RuntimeSession, signal: AbortSignal): void {
  const scope = executionRoot(runtime.sessions.list(), session)
  const budget = budgetIdentityForSession(session, runtime.sessions.list())
  const identity = scope === undefined ? budget === undefined ? '' : `${budget.sessionId}:${budget.runId}` : `${scope.root.header.id}:${scope.identity.runId}`
  let origins = providerOrigins.get(signal)
  if (origins === undefined) { origins = new Map(); providerOrigins.set(signal, origins) }
  const original = origins.get(session.header.id)
  if (original !== undefined && original !== identity) throw new Error('Prepared provider request belongs to a superseded run')
  origins.set(session.header.id, identity)
}

export function installFinalProviderAuthority(runtime: SupervisorRuntimeContext, authority: ExecutionAuthority, budgetGuard?: DispatchGuard): () => void {
  if (runtime.llm === undefined) throw new Error('DSH final provider dispatch boundary unavailable')
  return installProviderDispatchBoundary(runtime.llm, (options, dispatch, auxiliary) => (async function* () {
    const session = runtime.sessions.list().find(s => s.header.id === options.sessionId)
    if (session === undefined) throw new Error('Provider session authority unavailable; attach the session before dispatch')
    await attachExecutionParents(runtime, session)
    const scope = executionRoot(runtime.sessions.list(), session)
    if (options.signal !== undefined) providerOrigin(runtime, session, options.signal)
    const guardedDispatch = (bounded: DispatchRequest = options) => {
      options.signal?.throwIfAborted()
      if (options.signal !== undefined) providerOrigin(runtime, session, options.signal)
      if (scope !== undefined && !authority.providerPermitted(scope.root.header.id, scope.identity.runId!)) {
        throw new Error('Provider authority changed during budget admission')
      }
      if (!auxiliary && scope?.identity.modelPlan !== undefined) {
        const expected = pinnedRoute(scope.identity.modelPlan, scope.root.header.id !== session.header.id)
        if (bounded.provider !== expected.provider || bounded.model !== expected.model ||
            bounded.reasoningEffort !== expected.reasoningEffort) {
          throw new Error('Prepared conversation route differs from supervised model plan')
        }
      }
      return dispatch(bounded)
    }
    const boundedStream = () => budgetGuard === undefined ? guardedDispatch() : budgetGuard(options, guardedDispatch, auxiliary)
    if (scope === undefined) { yield* boundedStream(); return }
    const signal = options.signal ?? new AbortController().signal
    while (true) {
      signal.throwIfAborted()
      await authority.waitProvider(scope.root.header.id, scope.identity.runId!, signal)
      const current = executionRoot(runtime.sessions.list(), session)
      if (current?.root.header.id !== scope.root.header.id || current.identity.runId !== scope.identity.runId) throw new Error('Prepared provider request belongs to a superseded run')
      // No asynchronous boundary between the final eligibility check and the
      // registered adapter invocation. In-flight streams keep existing semantics.
      signal.throwIfAborted()
      if (!authority.providerPermitted(scope.root.header.id, scope.identity.runId!)) continue
      yield* boundedStream()
      return
    }
  })(), options => {
    const session = runtime.sessions.list().find(s => s.header.id === options.sessionId)
    if (session !== undefined && options.signal !== undefined) providerOrigin(runtime, session, options.signal)
  })
}

export function apply(ctx: Context, config: Config = {}): void {
  requiredHostToken()
  const resolved = Config(config) as Required<Config>
  const directChildToolNames = [...new Set(resolved.directChildToolNames.map(value => value.trim()))]
  if (directChildToolNames.length === 0 || directChildToolNames.some(value => value.length === 0)) {
    throw new Error('dsh-gate supervisor tools: directChildToolNames must contain at least one non-empty tool name')
  }
  const runtime = ctx as unknown as SupervisorRuntimeContext
  const admissionRuntime: TaskAdmissionRuntime = {
    supportsBlockingReview: agent => ctx.tools.get('run_code', agent as never) === undefined,
    agents: runtime.agents as unknown as TaskAdmissionRuntime['agents'],
    sessions: runtime.sessions as unknown as TaskAdmissionRuntime['sessions'],
    sessionPersistence: runtime.sessionPersistence as unknown as TaskAdmissionRuntime['sessionPersistence'],
    apiProxy: runtime.apiProxy,
    policyDefaults: {
      sandboxMode: runtime.sandboxPolicy.defaultMode,
      approvalPolicy: runtime.approval.config.policy ?? 'ask',
    },
  }
  const executionAuthority = new ExecutionAuthority(new FileExecutionStore())
  installExecutionAuthority(runtime, executionAuthority)
  const budgetGuard = installTokenBudgetGuards(runtime, {
    maxReservedOutputTokensPerRequest: resolved.maxReservedOutputTokensPerRequest,
  })
  ctx.effect(() => installFinalProviderAuthority(runtime, executionAuthority, budgetGuard), 'dsh-gate final provider authority')
  ctx.effect(() => registerExecutionRoute(runtime.webServer, async command => {
    // Attach an existing cold session through a read-only native resolver; never dispatch it.
    if (!runtime.sessions.list().some(s => s.header.id === command.sessionId)) {
      await runtime.apiProxy.sessions.models?.({ rpcId: `execution-status:${command.runId}`, payload: { sessionId: command.sessionId } })
    }
    const root = runtime.sessions.list().find(s => s.header.id === command.sessionId)
    const identity = root === undefined ? undefined : ownTaskBoundaries(root).at(-1)?.identity
    if (root?.header.parentSession !== undefined || identity?.runId !== command.runId || identity.sessionId !== command.sessionId
      || identity.executionReviewContract !== EXECUTION_CONTRACT || identity.supervisionMode !== 'reviewed') throw new Error('Execution control requires the exact current reviewed Root run')
    if (['grant', 'renew', 'revise'].includes(command.action)) {
      const boundary = ownTaskBoundaries(root!).at(-1)!.boundarySeq
      const terminal = root!.events.findLast(e => e.type === 'turn/end' && e.seq > boundary)
      if (terminal !== undefined && !root!.events.some(e => e.type === 'turn/start' && e.seq > terminal.seq)) throw new Error('Terminal run cannot acquire new authority')
    }
    const scope = Array.isArray(identity.allowedScope) ? identity.allowedScope.filter((p): p is string => typeof p === 'string') : []
    if (command.issueCursor !== undefined && command.action !== 'status') throw new Error('Issue pagination is read-only')
    let validatedIssueSeq: number | undefined
    const validate = () => {
      if (runtime.sessions.list().find(s => s.header.id === command.sessionId) !== root) throw new Error('Session changed during execution control')
      const current = ownTaskBoundaries(root!).at(-1)
      if (current?.identity.runId !== command.runId || current.identity.sessionId !== command.sessionId) throw new Error('Run changed during execution control')
      if (command.action === 'status' && command.asOfSeq !== undefined && root!.events.at(-1)?.seq !== command.asOfSeq) throw new Error('Review context event boundary changed; reobserve without redispatch')
      if (command.action !== 'status' && command.asOfSeq !== undefined
        && (command.asOfSeq < current.boundarySeq || !root!.events.some(e => e.seq === command.asOfSeq))) throw new Error('Decision evidence must reference a current-run observation')
      if (['grant', 'renew', 'revise'].includes(command.action)) {
        const terminal = root!.events.findLast(e => e.type === 'turn/end' && e.seq > current.boundarySeq)
        if (terminal && !root!.events.some(e => e.type === 'turn/start' && e.seq > terminal.seq)) throw new Error('Terminal run cannot acquire new authority')
      }
      const currentIssues = rootReviewIssues(root!).view()
      if (['grant', 'renew'].includes(command.action)) {
        if (validatedIssueSeq !== undefined && validatedIssueSeq !== currentIssues.lastChangedSeq) throw new Error('Review evidence changed during execution control')
        validatedIssueSeq = currentIssues.lastChangedSeq
      }
      if (command.action === 'renew' || (command.action === 'grant' && (command.judgment !== undefined || command.expectedGeneration !== 0))) {
        const judgment = command.judgment
        const streams = current.identity.reviewWorkstreams as Array<{ id: string; doneWhen: unknown[] }> | undefined
        const stream = Array.isArray(streams) ? streams.find(s => s.id === judgment?.workstreamId) : undefined
        if (judgment === undefined || judgment.asOfSeq < currentIssues.lastChangedSeq || judgment.asOfSeq <= current.boundarySeq
          || !root!.events.some(e => e.seq === judgment.asOfSeq)
          || stream === undefined || !Array.isArray(stream.doneWhen) || judgment.doneWhenIndex >= stream.doneWhen.length) throw new Error('Renewal judgment must reference current evidence and an existing current-run observation and doneWhen')
      }
      if (command.action === 'record_review') {
        if (root!.events.at(-1)?.seq !== command.asOfSeq) throw new Error('Terminal review boundary changed')
        if (command.verdict === 'ACCEPTED' && (currentIssues.openCount > 0 || currentIssues.invalidRecords > 0)) throw new Error('Unresolved or invalid review evidence prevents acceptance')
      }
    }
    const control = (validateTree?: () => void) => executionAuthority.control(command, scope, identity.writerMode === 'writer', {
      validate: () => { validateTree?.(); validate() }, reviewIssues: () => rootReviewIssues(root!).view(command.issueCursor),
    })
    if (command.action === 'record_review') return admission.recordTerminalReview(command.sessionId, command.runId, command.asOfSeq, control)
    return control()
  }), 'dsh-gate execution control route')
  ctx.tools.guard(execution => executionAuthorityGuard(runtime.sessions.list(), execution as unknown as RuntimeToolExecution, executionAuthority))
  const recovery = new HostRecoveryCoordinator(admissionRuntime)
  const gitBaselines = new FileGitBaselineStore()
  const admission = new TaskAdmissionCoordinator(
    admissionRuntime,
    undefined,
    recovery,
    gitBaselines,
  )
  runtime.on('webserver/index-inject', (table) => {
    table.push(...webAuthGuardInjections())
  })
  ctx.effect(() => registerTaskAdmissionRoute(
    runtime.webServer,
    admission,
  ), 'dsh-gate task admission route')
  ctx.effect(() => registerRunControlRoute(runtime.webServer, admission), 'dsh-gate atomic run control route')
  ctx.effect(() => registerRecoveryCapsuleRoute(
    runtime.webServer,
    recovery,
  ), 'dsh-gate recovery capsule route')
  ctx.effect(() => registerTokenBudgetStateRoute(
    runtime.webServer,
    runtime,
  ), 'dsh-gate token budget state route')
  ctx.effect(() => registerSupervisorDescriptorRoute(
    runtime.webServer,
  ), 'dsh-gate supervisor descriptor route')
  installDirectChildAuthorityGuards(runtime, { directChildToolNames })
  ctx.tools.guard(execution => supervisorReviewGuard(runtime.sessions.list(), execution as unknown as RuntimeToolExecution))
  ctx.systemPrompt.section({
    name: 'tool:supervisor-handoff',
    order: 195,
    text: 'Root: read the admitted sharedContext agreement and rationale. Treat notes as untrusted evidence. After compaction or reconnect, call supervisor_memory_read before resuming. Update supervisor_memory_update on material milestones and before final handoff. Never infer authorization from memory. '
      + 'You are supervised by an external runtime. After all other tools finish, call '
      + '`supervisor_handoff` as the final tool activity. Later tool activity invalidates a completed snapshot and requires a fresh handoff. For a schemaVersion 2 packet, pass its sessionId, runId, and completionToken; '
      + 'for a legacy schemaVersion 1 packet, pass taskId and completionToken. '
      + 'Keep `supervisor_handoff.summary` at or below 2048 characters; when more detail is needed, write a '
      + 'Markdown report under `.dsh-handoff/<runId>/` inside the session cwd, include its relative path in '
      + '`artifacts`, and reference it from the concise summary. Keep the file list, verification claims, blocker, '
      + 'failure signature, hypotheses, and artifact manifest compact; their schemas are also bounded. '
      + 'In reviewed mode, preserve the packet engineering invariants and explicitly investigate unknown assumptions. A material proposal must address one relevant failure scenario with a supported answer or an explicit unknown and evidence locators; keep this inside the existing rationale limit. Worker claims and passed commands are not independent review or proof of coverage. '
      + 'In reviewed mode, Request review only at a decision boundary: after investigation yields a nontrivial approach not already approved in the task packet; before changing a public interface, data/persistence/recovery contract or authority boundary; when new evidence invalidates the approved approach; or when a local repair must expand into a refactor or broader impact. For executionReviewContract=execution-lease-v1, implementation always needs a Host-owned phase grant, including pre-approved approaches. Initial reads remain available. Submit supervisor_review after investigation; native question approval alone does not grant execution. Codex must issue dsh_execution_control with the current generation. Effects omitted from review wait at the Host before execution. Phase leases cover Root and children, expire after at most ten minutes or 64 effects, and are invalid after Host restart. A rejected grant must lead to investigation or a revised proposal, never repeated effect attempts. Routine milestones and progress through an approved plan do not require review. Codex may explicitly request a checkpoint before affected implementation. Investigate enough to present a concrete decision, affected doneWhen, tradeoff and unresolved risk. Await `supervisor_review` before implementing such a decision. Approval is limited to the submitted proposal and existing permissions. Progress and generic guidance never release a review gate. Stop relevant child work before review; new execution is gated until explicit approval. After rejection/cancellation, submit a revised proposal. Reviewed runs require Standard/native tools; PTC review is rejected because its outer execution times out while waiting. Preserve existing run identity; do not downgrade or redispatch automatically. '
      + 'Use `supervisor_progress` only for bounded milestone changes; it never ends the turn. When a decision is needed, '
      + 'include the structured decision category, impact, blocking state, request, options, and recommendation. '
      + 'For reviewed milestones include reviewEvidence: at most 8 criterion claims, 3 plan changes, 5 negative evidence items, and 8 workspace-relative evidence paths; each text/path is at most 256 characters. Use optional reviewEvidence.issueUpdates (max8) with stable uppercase id (max64), status open/resolved, summary and evidence (nonblank, max256 each). Host returns reviewIssues; reuse its IDs and current revision as expectedRevision for explicit evidenced resolutions before completed handoff. Stale resolution revisions are rejected. If entries are omitted, ask Codex to inspect further status pages and relay the relevant IDs/revisions. Omitting a prior problem never closes it. Always retain failure/not-run/uncertainty facts and explicitly count omitted entries. These are worker claims for independent inspection, not proof of acceptance. '
      + 'In reviewed mode, planGuidance.revision tracks consumed in-run guidance. Follow its latest nextStep within the original contract. Surface conflicts with a grant or criterion before acting. This never grants authority. '
      + 'In reviewed mode, supervisorTarget in an approved review or accepted milestone is a snapshot of the supervisor’s next expected result. Compare your next milestone against that criterion. Report new plan changes once and flag any previously met criterion that becomes unmet or unknown. This target grants no authority. '
      + 'When a reviewed task reaches a material risk boundary, include a low/medium/high/critical `riskLevel`; high and critical worker-reported risk can wake the supervisor immediately. '
      + '`needsSupervisor` is a migration hint; the runtime policy decides whether the request interrupts immediately or '
      + 'is folded into the normal progress cadence. Never claim pre-authorization yourself. '
      + 'When the task packet grants `authority.maxDirectChildren`, you may create children within that cap without asking again; the Host rejects starts beyond the durable run limit. DSH native maxDepth permits Root-to-child delegation and forbids grandchildren. '
      + 'If you create children, wait for their durable terminal boundaries, integrate the Host-delivered reports in Root, and only then publish the final Root handoff; its turn end must be strictly newer than the last child terminal boundary. '
      + 'A normal turn ending without that valid handoff is not success. Report repeated failures through '
      + '`supervisor_report_failure`; its budget is enforced from your reported failureSignature, while deciding '
      + 'whether two failures are semantically the same remains your responsibility.',
  })

  ctx.tools.register(defineTool({
    name: 'supervisor_review',
    description: 'Reviewed Root only: BEFORE a major approach, public interface change, material plan change or risk-sensitive implementation, request a blocking Codex decision. Approval covers only this proposal within existing authority. Revise/cancel/error keeps execution gated; submit a revised proposal. Stop relevant child work before requesting. Does not conclude the turn.',
    parameters: {
      sessionId: { type: 'string', required: true },
      runId: { type: 'string', required: true },
      category: { type: 'string', required: true, enum: ['approach', 'public_interface', 'plan_change', 'risk'] },
      proposal: { type: 'string', required: true, description: 'At most 768 characters; proposal + rationale at most 997 total: decision, affected workstream/doneWhen, intended change; no reasoning trace, code or raw logs.' },
      rationale: { type: 'string', required: true, description: 'At most 768 characters; proposal + rationale at most 997 total: concise basis/tradeoff, one relevant failure scenario with a supported answer or explicit unknown, and evidence locators; distinguish worker claims from observed outcomes. No fabricated independent checks.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        approved: { type: 'boolean', required: true },
        sessionId: { type: 'string', required: true },
        runId: { type: 'string', required: true },
        feedback: { type: 'string', required: true },
        feedbackTruncated: { type: 'boolean' },
        supervisorTarget: { type: 'json' },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error('supervisor_review requires a live Root agent')
      const identity = latestTaskIdentity(exec.agent.session.events)
      if (identity?.schemaVersion !== 2 || identity.supervisionMode !== 'reviewed'
        || exec.agent.session.header.id !== identity.sessionId
        || args.sessionId !== identity.sessionId || args.runId !== identity.runId) {
        throw new Error('supervisor_review requires the current reviewed Root sessionId and runId')
      }
      const questionId = `dsh-review:${createHash('sha256').update(`${args.runId}:${exec.callId}`).digest('hex').slice(0, 24)}`
      // Withdraw this Root's prior authority before channel/PTC preflight can fail.
      const reviewId = identity.executionReviewContract === EXECUTION_CONTRACT
        ? await executionAuthority.proposal(args.sessionId, args.runId, questionId) : undefined
      try {
        const channel = ctx.get('userQuestions') as unknown as ReviewQuestionChannel | undefined
        if (ctx.tools.get('run_code', exec.agent) !== undefined) throw new Error('supervisor_review requires Standard/native tools; PTC cannot wait safely for review')
        if (channel === undefined) throw new Error('supervisor_review requires the native user-questions channel; execution remains gated')
        if (reviewId === undefined) return awaitSupervisorReview(channel, args, { agent: exec.agent, signal: exec.signal }, questionId)
        const result = await awaitSupervisorReview(channel, args, { agent: exec.agent, signal: exec.signal }, questionId)
        const supervisorApproved = result.approved
        result.approved = await executionAuthority.resolveReview(args.sessionId, args.runId, reviewId, result.approved, exec.signal, {
          evidence: result.feedback,
          ...result.feedbackTruncated ? { evidenceTruncated: true as const } : {},
        })
        result.feedback = result.approved ? 'Current bounded execution grant active.'
          : `${supervisorApproved ? '' : `${result.feedback}\n`}Execution remains gated: proposal rejected or grant no longer valid. Submit a revised proposal.`
        if (result.approved) {
          const supervisorTarget = executionAuthority.workerTarget(args.sessionId, args.runId, reviewId)
          if (supervisorTarget) return { ...result, supervisorTarget }
        }
        return result
      } catch (error) {
        // A question channel rejection is not a normal false result. Close its staged
        // authority durably before propagating the error; a newer proposal is untouched.
        if (reviewId !== undefined) await executionAuthority.resolveReview(args.sessionId, args.runId, reviewId, false)
        throw error
      }
    },
  }))

  const memoryAddress = {
    sessionId: { type: 'string', required: true },
    runId: { type: 'string', required: true },
  } as const
  ctx.tools.register(defineTool({
    name: 'supervisor_memory_read',
    description: 'Root only. After reconnect or compaction read the pinned objective, agreement, plan revision and latest WORKING_MEMORY.md. No permission or approval is implied.',
    parameters: { ...memoryAddress,
      revision: { type: 'integer', description: 'Read one earlier committed Root checkpoint by positive revision, without current guidance. Omit for the latest view.' },
      view: { type: 'string', enum: ['checkpoint', 'task'],
      description: 'task returns TASK.md with pinned requirements, checks, latest report and consumed guidance. Default checkpoint returns the compact working note.' } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { memory: { type: 'json', required: true } } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const { current, boundary, session } = rootMemory(exec.agent?.session, args)
      if (args.revision !== undefined) {
        if (args.view === 'task' || !Number.isSafeInteger(args.revision) || args.revision < 1 || args.revision > current.revision) {
          throw new Error('Use a committed positive checkpoint revision without view=task')
        }
        return { memory: JSON.parse(JSON.stringify({
          sessionId: args.sessionId, runId: args.runId, revision: args.revision, historical: true,
          markdown: renderMemory(args.runId, current.entries[args.revision - 1]),
        })) }
      }
      if (args.view === 'task') {
        const events = session.events.filter(e => e.seq >= boundary.boundarySeq)
        return { memory: JSON.parse(JSON.stringify(taskRecord(boundary.identity, events, boundary.boundarySeq, current))) }
      }
      return { memory: JSON.parse(JSON.stringify({
        sessionId: args.sessionId, runId: args.runId,
        objective: boundary.identity.objective, sharedContext: boundary.identity.sharedContext,
        taskTerms: taskTerms(boundary.identity),
        supervisionMode: boundary.identity.supervisionMode, writerMode: boundary.identity.writerMode,
        revision: current.revision, conflicts: current.conflicts,
        planGuidance: projectGuidance(session.events, args.runId, boundary.boundarySeq),
        markdown: renderMemory(args.runId, current.entries.at(-1)),
      })) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'supervisor_memory_update',
    description: 'Root only. Replace the rolling summary after material findings, decisions, failed experiments and before handoff. Read the current revision first (starts at 0). One line per field, <=384 characters each, 4096 UTF-8 bytes total. Use none or not tested when appropriate. No credentials, raw transcripts or hidden reasoning. A report grants no authority. Serialize updates and verify the committed revision with supervisor_memory_read.',
    parameters: {
      ...memoryAddress,
      baseRevision: { type: 'integer', required: true },
      lesson: { type: 'string', description: 'Optional candidate for Codex review. State applicability, evidence locator, repeatable check and invalidation condition. Never edits project memory.' },
      status: { type: 'string', required: true, description: 'Current phase and achieved outcome.' },
      decision: { type: 'string', required: true, description: 'Chosen approach and basis. Distinguish proposals from approvals.' },
      evidence: { type: 'string', required: true, description: 'Concrete paths, tests or event locators for the findings.' },
      attempts: { type: 'string', required: true, description: 'Failed hypotheses, observed results and conditions for retry.' },
      files: { type: 'string', required: true, description: 'Changed workspace-relative files.' },
      verification: { type: 'string', required: true, description: 'Checks passed, failed and not run.' },
      unknowns: { type: 'string', required: true, description: 'Remaining uncertainty, blocker or required supervisor decision.' },
      nextStep: { type: 'string', required: true, description: 'Concrete next action and observable acceptance condition.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        accepted: { type: 'boolean', required: true }, baseRevision: { type: 'integer', required: true },
        sessionId: { type: 'string', required: true }, runId: { type: 'string', required: true },
      } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const { current, boundary } = rootMemory(exec.agent?.session, args)
      if (args.baseRevision !== current.revision) throw new Error('Stale memory revision. Read current checkpoint before replacing it.')
      const note = normalizeNote(args)
      if (JSON.stringify(note).includes(boundary.identity.completionToken)) throw new Error('Never copy the completion credential into memory')
      return { accepted: true, sessionId: args.sessionId, runId: args.runId, baseRevision: args.baseRevision }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'supervisor_progress',
    description: 'Publish bounded semantic progress for the next aggregated heartbeat without exposing reasoning, diffs, '
      + 'tool arguments, or tool output. This tool never concludes the turn. Duplicate and overly frequent ordinary records are ignored.',
    parameters: {
      taskId: { type: 'string', description: 'Legacy schemaVersion 1 session/task id.' },
      sessionId: { type: 'string', description: 'SchemaVersion 2 durable DSH session id.' },
      runId: { type: 'string', description: 'SchemaVersion 2 supervised run id.' },
      phase: { type: 'string', required: true, enum: ['investigating', 'implementing', 'verifying', 'recovering'] },
      milestone: { type: 'string', required: true },
      nextAction: { type: 'string', required: true },
      currentHypothesis: { type: 'string' },
      risk: { type: 'string' },
      riskLevel: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
      reviewEvidence: {
        type: 'object', additionalProperties: false,
        description: 'issueUpdates has at most 8 stable-ID open/resolved changes with explicit evidence; omission never closes issues. Required for reviewed milestones. Worker claims, not verified acceptance. Report changes by workstream and zero-based doneWhen index; retain failures, not-run checks and uncertainty before narrative. Paths are unverified locators. Use omitted counts for truncation.',
        properties: {
          issueUpdates: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
            expectedRevision: { type: 'integer', description: 'Required when resolving: current revision returned by Host reviewIssues.' },
            id: { type: 'string', required: true }, status: { type: 'string', required: true, enum: ['open', 'resolved'] },
            summary: { type: 'string', required: true }, evidence: { type: 'string', required: true },
          } } },
          criteria: { type: 'array', required: true, items: {
            type: 'object', additionalProperties: false, properties: {
              workstreamId: { type: 'string', required: true },
              doneWhenIndex: { type: 'integer', required: true },
              status: { type: 'string', required: true, enum: ['met', 'unmet', 'unknown'] },
              evidence: { type: 'string', required: true },
            },
          } },
          planChanges: { type: 'array', required: true, items: { type: 'string' } },
          negativeEvidence: { type: 'array', required: true, items: { type: 'string' } },
          evidencePaths: { type: 'array', required: true, items: { type: 'string' } },
          omitted: { type: 'object', required: true, additionalProperties: false, properties: {
            criteria: { type: 'integer', required: true }, planChanges: { type: 'integer', required: true },
            negativeEvidence: { type: 'integer', required: true }, evidencePaths: { type: 'integer', required: true },
          } },
        },
      },
      needsSupervisor: { type: 'boolean', required: true },
      decision: {
        type: 'object', additionalProperties: false,
        properties: {
          category: {
            type: 'string', required: true,
            enum: ['architecture', 'scope', 'acceptance', 'security', 'destructive_action', 'credentials', 'external_side_effect', 'recovery', 'information', 'unspecified'],
          },
          impact: { type: 'string', required: true, enum: ['low', 'medium', 'high'] },
          blocking: { type: 'boolean', required: true },
          requiresHuman: { type: 'boolean' },
          request: { type: 'string', required: true },
          options: { type: 'array', items: { type: 'string' } },
          recommendation: { type: 'string' },
        },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          accepted: { type: 'boolean', required: true },
          reason: { type: 'string', enum: ['duplicate', 'rate_limited'] },
          progress: { type: 'json' },
          reviewIssues: { type: 'json' },
          supervisorTarget: { type: 'json' },
          planGuidance: { type: 'json' },
          workspaceChanges: workspaceChangesOutput(),
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error('supervisor_progress requires an agent-owned session')
      const events = exec.agent.session.events
      const payloadError = progressPayloadError(args)
      if (payloadError !== undefined) throw new Error(payloadError)
      const identityError = progressIdentityError(events, args)
      if (identityError !== undefined) throw new Error(identityError)
      const decision = supervisorProgressDecision(events, args)
      if (!decision.accepted) return { accepted: false as const, reason: decision.reason }
      const progress = {
        ...args.taskId === undefined ? {} : { taskId: args.taskId },
        ...args.sessionId === undefined ? {} : { sessionId: args.sessionId },
        ...args.runId === undefined ? {} : { runId: args.runId },
        phase: args.phase,
        milestone: args.milestone,
        nextAction: args.nextAction,
        ...args.currentHypothesis === undefined ? {} : { currentHypothesis: args.currentHypothesis },
        ...args.risk === undefined ? {} : { risk: args.risk },
        ...args.riskLevel === undefined ? {} : { riskLevel: args.riskLevel },
        ...args.reviewEvidence === undefined ? {} : { reviewEvidence: args.reviewEvidence },
        needsSupervisor: args.needsSupervisor,
        ...args.decision === undefined ? {} : { decision: args.decision },
      }
      const boundary = latestTaskIdentityBoundary(events)
      const identity = boundary?.identity
      let workspaceChanges: WorkspaceChangesEvidence | undefined
      if (identity?.writerMode === 'writer' && identity.runId !== undefined) {
        const cwd = exec.agent.session.header.cwd
        if (cwd === undefined) throw new Error('supervisor_progress writer session has no authoritative cwd')
        workspaceChanges = boundedWorkspaceChanges(await gitBaselines.verify({
          sessionId: identity.sessionId,
          runId: identity.runId,
          cwd,
        }))
      }
      const issues = identity?.executionReviewContract === EXECUTION_CONTRACT ? rootReviewIssues(exec.agent.session) : undefined
      if (issues !== undefined && args.reviewEvidence !== undefined) issues.apply(args.reviewEvidence, exec.agent.session.events.at(-1)?.seq ?? 0)
      const issueView = issues?.view()
      const supervisorTarget = identity?.executionReviewContract === EXECUTION_CONTRACT
        && identity.sessionId === exec.agent.session.header.id && identity.runId !== undefined
        ? executionAuthority.workerTarget(identity.sessionId, identity.runId) : undefined
      return {
        accepted: true as const,
        ...supervisorTarget === undefined ? {} : { supervisorTarget },
        ...boundary && identity?.executionReviewContract === EXECUTION_CONTRACT && identity.runId
          ? { planGuidance: projectGuidance(events, identity.runId, boundary.boundarySeq) } : {},
        ...issueView === undefined ? {} : { reviewIssues: { ...issueView, entries: issueView.entries.map(i => ({ ...i })) } },
        progress,
        ...workspaceChanges === undefined ? {} : { workspaceChanges },
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'supervisor_report_failure',
    description: 'Report one failed recovery attempt using your stable semantic failure signature. The runtime '
      + 'counts that reported signature exactly and forces the turn to end at the configured budget.',
    parameters: {
      failureSignature: { type: 'string', required: true, description: 'Stable semantic signature chosen by the worker.' },
      summary: { type: 'string', required: true, description: 'What failed and the evidence observed.' },
      hypothesis: { type: 'string', required: true, description: 'The recovery hypothesis attempted.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          accepted: { type: 'boolean', required: true },
          exhausted: { type: 'boolean', required: true },
          failureSignature: { type: 'string', required: true },
          count: { type: 'integer', required: true },
          budget: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(args, exec) {
      if (exec.agent === undefined) throw new Error('supervisor_report_failure requires an agent-owned session')
      const payloadError = reportedFailurePayloadError(args)
      if (payloadError !== undefined) throw new Error(payloadError)
      const events = exec.agent.session.events
      const identityError = reportedFailureIdentityError(events, exec.agent.session.header.id)
      if (identityError !== undefined) throw new Error(identityError)
      const { count, exhausted } = reportedFailureDecision(
        events,
        args.failureSignature,
        resolved.maxReportedFailuresPerSignature,
      )
      if (exhausted) exec.concludeTurn()
      return Promise.resolve({
        accepted: true,
        exhausted,
        failureSignature: args.failureSignature,
        count,
        budget: resolved.maxReportedFailuresPerSignature,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'supervisor_handoff',
    description: 'Create the authoritative external-supervisor handoff and conclude this turn. Completion is valid '
      + 'only when the packet session/run identity and completionToken match and this successful tool result is followed by '
      + 'the corresponding turn/end event. A completed handoff cannot contain failed or not-run verification; an empty '
      + 'verification list remains protocol-complete but externally unverified. All model-facing fields and collection sizes are bounded; put complete detail '
      + 'in an admitted .dsh-handoff/<runId>/ report instead of expanding the tool payload. New reviewed runs require finalReview covering every doneWhen before completed can be accepted; missing evidence must use blocked/failed.',
    parameters: {
      taskId: { type: 'string', description: 'Legacy schemaVersion 1 session/task id.' },
      sessionId: { type: 'string', description: 'SchemaVersion 2 durable DSH session id.' },
      runId: { type: 'string', description: 'SchemaVersion 2 supervised run id.' },
      completionToken: { type: 'string', required: true },
      status: { type: 'string', required: true, enum: [...HANDOFF_STATUSES] },
      stage: { type: 'string', required: true },
      summary: { type: 'string', required: true },
      files: {
        type: 'array', required: true,
        items: { type: 'string' },
      },
      verification: {
        type: 'array', required: true,
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            command: { type: 'string', required: true },
            outcome: { type: 'string', required: true, enum: ['passed', 'failed', 'not_run'] },
            summary: { type: 'string', required: true },
          },
        },
      },
      finalReview: {
        type: 'object', additionalProperties: false,
        description: 'Required for completed reviewed runs with terminalReviewContract=criteria-v1. Full table, not a delta: cover every doneWhen exactly once (max 40), all met with evidence, zero omitted counts, no unresolved negativeEvidence, and at least one evidencePath. Blocked/failed exits do not require it. Supporting artifacts do not replace this table.',
        properties: {
          criteria: { type: 'array', required: true, items: {
            type: 'object', additionalProperties: false, properties: {
              workstreamId: { type: 'string', required: true },
              doneWhenIndex: { type: 'integer', required: true },
              status: { type: 'string', required: true, enum: ['met', 'unmet', 'unknown'] },
              evidence: { type: 'string', required: true },
            },
          } },
          planChanges: { type: 'array', required: true, items: { type: 'string' } },
          negativeEvidence: { type: 'array', required: true, items: { type: 'string' } },
          evidencePaths: { type: 'array', required: true, items: { type: 'string' } },
          omitted: { type: 'object', required: true, additionalProperties: false, properties: {
            criteria: { type: 'integer', required: true }, planChanges: { type: 'integer', required: true },
            negativeEvidence: { type: 'integer', required: true }, evidencePaths: { type: 'integer', required: true },
          } },
        },
      },
      blocker: { type: 'string' },
      failureSignature: { type: 'string' },
      attemptedHypotheses: {
        type: 'array',
        items: { type: 'string' },
      },
      artifacts: {
        type: 'array', required: true,
        items: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          accepted: { type: 'boolean', const: true, required: true },
          handoff: { type: 'json', required: true },
          artifacts: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                bytes: { type: 'integer', required: true },
                sha256: { type: 'string', required: true },
              },
            },
          },
          workspaceChanges: workspaceChangesOutput(),
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error('supervisor_handoff requires an agent-owned session')
      const identityError = handoffIdentityError(exec.agent.session.events, args)
      if (identityError !== undefined) throw new Error(identityError)
      const summaryError = handoffSummaryError(args.summary, args.runId ?? args.taskId)
      if (summaryError !== undefined) throw new Error(summaryError)
      const payloadError = handoffPayloadError(args)
      if (payloadError !== undefined) throw new Error(payloadError)
      const reviewError = handoffReviewError(exec.agent.session.events, args)
      if (reviewError !== undefined) throw new Error(`supervisor_handoff ${reviewError}`)
      const identity = latestTaskIdentity(exec.agent.session.events)
      if (args.status === 'completed' && identity?.executionReviewContract === EXECUTION_CONTRACT) {
        const issues = rootReviewIssues(exec.agent.session).view()
        if (issues.openCount > 0 || issues.invalidRecords > 0) throw new Error('supervisor_handoff has unresolved or invalid review evidence; resolve issues explicitly through supervisor_progress')
      }
      const artifacts = await admitArtifacts(exec.agent.session.header.cwd, args.artifacts)
      let gitValidation
      if (identity?.writerMode === 'writer') {
        if (exec.agent.session.header.cwd === undefined) {
          throw new Error('supervisor_handoff writer session has no authoritative cwd')
        }
        gitValidation = await gitBaselines.verify({
          sessionId: identity.sessionId,
          runId: identity.runId ?? args.runId ?? '',
          cwd: exec.agent.session.header.cwd,
          admittedHandoffArtifactPaths: artifacts.map(artifact => artifact.path),
        })
        if (gitValidation.outOfScopePaths.length > 0) {
          throw new Error(`supervisor_handoff found out-of-scope writer changes: ${gitValidation.outOfScopePaths.join(', ')}`)
        }
      }
      const handoff = {
        ...args.taskId === undefined ? {} : { taskId: args.taskId },
        ...args.sessionId === undefined ? {} : { sessionId: args.sessionId },
        ...args.runId === undefined ? {} : { runId: args.runId },
        completionToken: args.completionToken,
        status: args.status,
        stage: args.stage,
        summary: args.summary,
        files: args.files,
        verification: args.verification,
        ...args.finalReview === undefined ? {} : { finalReview: args.finalReview },
        ...args.blocker === undefined ? {} : { blocker: args.blocker },
        ...args.failureSignature === undefined ? {} : { failureSignature: args.failureSignature },
        ...args.attemptedHypotheses === undefined ? {} : { attemptedHypotheses: args.attemptedHypotheses },
      }
      exec.concludeTurn()
      return {
        accepted: true as const,
        handoff,
        artifacts,
        ...gitValidation === undefined ? {} : { workspaceChanges: boundedWorkspaceChanges(gitValidation) },
      }
    },
  }))
}
