import { createHash } from 'node:crypto'
import { z } from 'zod'
import { compileGuidedTask } from './task-intent.js'
import { normalizeExecutionBrief } from './task-prompt.js'

export const PLAN_REVIEW_VERSION = 'plan-review-v1'
export const extensionIdSchema = z.string().regex(/^[A-Z][A-Z0-9_-]{0,15}$/)
export const planExtensionSchema = z.object({
  id: extensionIdSchema,
  title: z.string().trim().min(1).max(160),
  tradeoff: z.string().trim().min(1).max(280),
}).strict()
export const planQuestionSchema = z.object({
  question: z.string().trim().min(1).max(240),
  impact: z.enum(['routine', 'scope', 'authority', 'acceptance', 'irreversible']),
}).strict()

type TaskForReview = Parameters<typeof compileGuidedTask>[0] & {
  requestId?: string | undefined
  supervisionMode?: 'reviewed' | 'delegated' | undefined
  rationale?: string | undefined
  context?: string | undefined
  constraints?: string[] | undefined
  acceptanceCriteria?: string[] | undefined
  verification?: string[] | undefined
  escalationConditions?: string[] | undefined
  tokenBudget?: { maxTokens: number; minimumStartTokens?: number | undefined } | undefined
  authority?: {
    maxDirectChildren?: number | undefined
    preAuthorizedActions?: string[] | undefined
    preAuthorizedDecisionCategories?: string[] | undefined
  } | undefined
}
type Extension = z.infer<typeof planExtensionSchema>
type Question = z.infer<typeof planQuestionSchema>

function normalizedJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(normalizedJson).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value).filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, entry]) => JSON.stringify(key) + ':' + normalizedJson(entry)).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

function version(task: TaskForReview, selected: string[]) {
  return createHash('sha256').update(normalizedJson([PLAN_REVIEW_VERSION, task, [...selected].sort()])).digest('hex')
}

function bounds(task: TaskForReview) {
  return {
    writerMode: task.writerMode,
    allowedScope: task.allowedScope ?? [],
    maxTokens: task.tokenBudget?.maxTokens,
    minimumStartTokens: task.tokenBudget?.minimumStartTokens ?? task.tokenBudget?.maxTokens,
    maxDirectChildren: task.authority?.maxDirectChildren,
    supervisionMode: task.supervisionMode,
    preAuthorizedActions: task.authority?.preAuthorizedActions ?? [],
    preAuthorizedDecisionCategories: task.authority?.preAuthorizedDecisionCategories ?? [],
  }
}

const MAX_PREVIEWS = 64
const TTL_MS = 60 * 60 * 1_000
type PlanReviewCode = 'PLAN_REVIEW_MISSING' | 'PLAN_REVIEW_EXPIRED' | 'PLAN_REVIEW_CHANGED' | 'PLAN_REVIEW_PREVIEW_ONLY'
export class PlanReviewError extends Error {
  constructor(readonly code: PlanReviewCode, message: string) { super(message) }
}
type Stored = {
  digest: string
  executionDigest: string
  bounds: ReturnType<typeof bounds>
  sectionDigests: Record<string, string>
  expires: number
}

/**
 * The latest fresh preview per request, before budget/admission. No durable approval
 * store or user identity assertion: only the caller's trusted conversation can supply
 * the plan decision. Restart may require the exact same preview again, never a new request.
 */
export function createPlanReview(nowMs = Date.now) {
  const pending = new Map<string, Stored>()
  return {
    preview(task: TaskForReview, extensions: Extension[] = [], selected: string[] = [], questions: Question[] = []) {
      const id = task.requestId
      if (!id || !task.sessionId || !task.projectDigest || !task.writerMode || !task.supervisionMode || !task.tokenBudget
          || task.authority?.maxDirectChildren === undefined) {
        throw new Error('Preview needs requestId, sessionId, checked projectDigest, explicit writer and supervision modes, budget and child cap')
      }
      if (task.parentRunId) throw new Error('Do not replan a recovery continuation')
      if (task.tokenBudget.minimumStartTokens !== undefined && (!Number.isSafeInteger(task.tokenBudget.minimumStartTokens) || task.tokenBudget.minimumStartTokens <= 0 || task.tokenBudget.minimumStartTokens > task.tokenBudget.maxTokens)) {
        throw new Error('minimumStartTokens must be positive and no greater than maxTokens')
      }
      if (!task.objective.trim()) throw new Error('Preview needs a clear user objective')
      if (task.writerMode === 'writer' && !task.allowedScope?.every(path => path.trim().length && path === path.trim())) {
        throw new Error('Preview needs explicit writer scope')
      }
      if (task.writerMode === 'read_only' && task.allowedScope !== undefined) {
        throw new Error('Read-only plans cannot add writer scope')
      }
      const key = task.sessionId + ':' + id
      const prev = pending.get(key)
      pending.delete(key)
      const extensionIds = new Set(extensions.map(x => x.id))
      if (extensionIds.size !== extensions.length || new Set(selected).size !== selected.length
          || selected.some(x => !extensionIds.has(x))) throw new Error('Each selected extension must match a distinct displayed option')
      const blocking = [
        ...questions.filter(q => q.impact !== 'routine').map(q => q.question),
        ...(task.intent?.questions ?? []).filter(q => q.impact !== 'routine').map(q => q.question),
        ...(task.intent?.assumptions ?? []).filter(q => q.impact === 'material').map(q => q.check),
      ]
      if (blocking.length) return {
        status: 'NEEDS_CLARIFICATION' as const, questions: [...new Set(blocking)], modelCallsUsed: 0,
        reviewAuthority: 'conversation_only' as const,
      }
      const guided = compileGuidedTask(task)
      if (guided && task.supervisionMode !== 'reviewed') {
        throw new Error('Guided decomposition requires reviewed supervision. A delegated atomic plan may omit the guided brief.')
      }
      const brief = guided?.executionBrief ?? normalizeExecutionBrief(task.objective, task.executionBrief)
      const bound = bounds(task)
      const executionDigest = version(task, selected)
      // Bind user-visible wording separately from the exact executable payload.
      const digest = createHash('sha256').update(normalizedJson([executionDigest, extensions, questions])).digest('hex')
      const updatedBounds = prev && normalizedJson(prev.bounds) !== normalizedJson(bound)
        ? { before: prev.bounds, after: bound } : undefined
      const previewWorkerPrompt = guided?.prompt ?? task.objective
      const deliverable = brief.deliverable ?? task.objective
      const order = guided?.order ?? brief.workstreams.map(s => s.id)
      const acceptance = [...(task.acceptanceCriteria ?? []), ...(guided?.acceptanceCriteria ?? [])]
      const verification = [...(task.verification ?? []), ...(guided?.verification ?? [])]
      const sectionDigests = Object.fromEntries(Object.entries({
        objective: [task.objective, task.rationale],
        deliverable,
        workOrder: [order, brief.workstreams.map(s => [s.id, s.dependsOn, s.outcome])],
        acceptance: [acceptance, verification, brief.integration, brief.workstreams.map(s => [s.id, s.doneWhen])],
        scopeAndLimits: bound,
        options: [extensions, [...selected].sort()],
        questions: [questions, task.intent?.questions],
      }).map(([name, value]) => [name, createHash('sha256').update(normalizedJson(value)).digest('hex')]))
      const changedSections = prev
        ? Object.keys(sectionDigests).filter(name => prev.sectionDigests[name] !== sectionDigests[name])
        : []
      // Count only unexpired entries, with a hard cap on unique pending requests.
      const now = nowMs()
      for (const [id, value] of pending) if (value.expires <= now) pending.delete(id)
      if (pending.size >= MAX_PREVIEWS) pending.delete(pending.keys().next().value!)
      const expires = now + TTL_MS
      pending.set(key, { digest, executionDigest, bounds: bound, sectionDigests, expires })
      return {
        status: 'READY' as const, reviewDigest: digest, executionDigest, expiresAt: new Date(expires).toISOString(), modelCallsUsed: 0,
        reviewAuthority: 'conversation_only' as const,
        review: {
          objective: task.objective,
          ...task.rationale === undefined ? {} : { rationale: task.rationale },
          ...task.context === undefined ? {} : { workerContext: task.context },
          workerPrompt: previewWorkerPrompt,
          support: brief.source,
          deliverable,
          order,
          workstreams: brief.workstreams,
          integration: brief.integration,
          requirements: task.intent?.requirements ?? [],
          reversibleAssumptions: task.intent?.assumptions ?? [],
          delegatedChoices: task.intent?.delegated ?? [],
          questions: [...questions, ...(task.intent?.questions ?? [])],
          scopeAndLimits: bound,
          ...updatedBounds === undefined ? {} : { changedScopeOrLimits: updatedBounds },
          ...prev && prev.digest !== digest ? { replacesVersion: prev.digest, changedSections, executionChanged: prev.executionDigest !== executionDigest } : {},
          constraints: [...(task.constraints ?? []), ...(guided?.constraints ?? [])],
          acceptance,
          verification,
          escalation: [...(task.escalationConditions ?? []), ...(guided?.escalationConditions ?? [])],
          extensions: extensions.map(option => ({ ...option, included: selected.includes(option.id) })),
          selectedExtensions: [...selected],
        },
      }
    },
    check(task: TaskForReview, digest: string | undefined, selected: string[] = []) {
      const key = task.sessionId + ':' + task.requestId
      const latest = pending.get(key)
      if (!digest || !latest) throw new PlanReviewError('PLAN_REVIEW_MISSING', 'Show and review the current prepared plan before dispatch. No matching preview is available; regenerate it using the same request ID.')
      if (latest.expires <= nowMs()) throw new PlanReviewError('PLAN_REVIEW_EXPIRED', 'The prepared plan preview expired. Refresh the same request and compare the displayed version before dispatch.')
      if (latest.digest !== digest || version(task, selected) !== latest.executionDigest) {
        throw new PlanReviewError('PLAN_REVIEW_CHANGED', 'The current plan differs from its reviewed version. Show the new preview and ask for a current decision before dispatch.')
      }
      return latest.digest
    },
  }
}
