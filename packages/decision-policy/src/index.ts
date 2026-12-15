import { createHash } from 'node:crypto'

export const DECISION_CATEGORIES = [
  'architecture', 'scope', 'acceptance', 'security', 'destructive_action',
  'credentials', 'external_side_effect', 'recovery', 'information', 'unspecified',
] as const
export type DecisionCategory = typeof DECISION_CATEGORIES[number]

export const DECISION_IMPACTS = ['low', 'medium', 'high'] as const
export type DecisionImpact = typeof DECISION_IMPACTS[number]

export const DECISION_SIGNALS = [
  'WAIT', 'PROGRESS', 'APPROVAL', 'QUESTION', 'WORKER_DECISION',
  'RISK', 'VERIFICATION_RETRY', 'PLAN_CHANGE', 'CRITERION_REGRESSION', 'STEP_REVIEW', 'CHECKPOINT', 'TERMINAL_SUCCESS', 'TERMINAL_REVIEW', 'TERMINAL_FAILURE',
] as const
export type DecisionSignal = typeof DECISION_SIGNALS[number]

export type DecisionTiming = 'cadence' | 'immediate'
export type DecisionAudience = 'none' | 'supervisor' | 'human'
export type DecisionAction =
  | 'CONTINUE_WAIT'
  | 'SURFACE_PROGRESS'
  | 'RESOLVE_INTERACTION'
  | 'REVIEW_WORKER_REQUEST'
  | 'ASK_HUMAN'
  | 'ACCEPT_TERMINAL'
  | 'REVIEW_TERMINAL'
  | 'REVIEW_FAILURE'
  | 'QUEUE_CONTINUATION'

export interface DecisionFacts {
  signal: DecisionSignal
  category?: DecisionCategory
  impact?: DecisionImpact
  blocking?: boolean
  requiresHuman?: boolean
  explicitlyPreAuthorized?: boolean
}

export interface DecisionEffect {
  timing: DecisionTiming
  audience: DecisionAudience
  action: DecisionAction
  reasonCode: string
}

export interface DecisionRule {
  id: string
  priority: number
  when: {
    categories?: DecisionCategory[]
    impacts?: DecisionImpact[]
    blocking?: boolean
    requiresHuman?: boolean
    explicitlyPreAuthorized?: boolean
  }
  effect: DecisionEffect
}

export interface DecisionPolicy {
  version: string
  workerRules: DecisionRule[]
  workerFallback: DecisionEffect
}

export interface DecisionOutcome extends DecisionEffect {
  policyVersion: string
  matchedRuleId: string
  protocolInvariant: boolean
}

export interface DecisionComparison {
  active: DecisionOutcome
  shadow?: DecisionOutcome
  differs: boolean
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function decisionPolicyDigest(policy: DecisionPolicy): string {
  return createHash('sha256').update(canonical(policy)).digest('hex')
}

export function parseDecisionFacts(value: unknown): DecisionFacts {
  if (typeof value !== 'object' || value === null) throw new Error('decision facts must be an object')
  const facts = value as Record<string, unknown>
  if (typeof facts.signal !== 'string' || !(DECISION_SIGNALS as readonly string[]).includes(facts.signal)) {
    throw new Error('decision facts signal is unsupported')
  }
  if (facts.category !== undefined && (typeof facts.category !== 'string' || !(DECISION_CATEGORIES as readonly string[]).includes(facts.category))) {
    throw new Error('decision facts category is unsupported')
  }
  if (facts.impact !== undefined && (typeof facts.impact !== 'string' || !(DECISION_IMPACTS as readonly string[]).includes(facts.impact))) {
    throw new Error('decision facts impact is unsupported')
  }
  for (const key of ['blocking', 'requiresHuman', 'explicitlyPreAuthorized']) {
    if (facts[key] !== undefined && typeof facts[key] !== 'boolean') throw new Error(`decision facts ${key} must be boolean`)
  }
  return {
    signal: facts.signal as DecisionSignal,
    ...facts.category === undefined ? {} : { category: facts.category as DecisionCategory },
    ...facts.impact === undefined ? {} : { impact: facts.impact as DecisionImpact },
    ...facts.blocking === undefined ? {} : { blocking: facts.blocking as boolean },
    ...facts.requiresHuman === undefined ? {} : { requiresHuman: facts.requiresHuman as boolean },
    ...facts.explicitlyPreAuthorized === undefined ? {} : { explicitlyPreAuthorized: facts.explicitlyPreAuthorized as boolean },
  }
}

const effect = (
  timing: DecisionTiming,
  audience: DecisionAudience,
  action: DecisionAction,
  reasonCode: string,
): DecisionEffect => ({ timing, audience, action, reasonCode })

/**
 * Safe default worker-decision policy. Protocol invariants (terminal and
 * interaction delivery) are intentionally not user-overridable.
 */
export const DEFAULT_DECISION_POLICY: DecisionPolicy = {
  version: '2026-08-26.v1',
  workerRules: [
    {
      id: 'worker.explicit_human', priority: 130,
      when: { requiresHuman: true },
      effect: effect('immediate', 'human', 'ASK_HUMAN', 'WORKER_REQUIRES_HUMAN'),
    },
    {
      id: 'worker.sensitive', priority: 120,
      when: { categories: ['security', 'destructive_action', 'credentials', 'external_side_effect', 'scope', 'acceptance'] },
      effect: effect('immediate', 'human', 'ASK_HUMAN', 'SENSITIVE_OR_SCOPE_DECISION'),
    },
    {
      id: 'worker.pre_authorized', priority: 100,
      when: { explicitlyPreAuthorized: true },
      effect: effect('cadence', 'none', 'CONTINUE_WAIT', 'PRE_AUTHORIZED'),
    },
    {
      id: 'worker.high_impact', priority: 90,
      when: { impacts: ['high'] },
      effect: effect('immediate', 'human', 'ASK_HUMAN', 'HIGH_IMPACT_DECISION'),
    },
    {
      id: 'worker.blocking', priority: 80,
      when: { blocking: true },
      effect: effect('immediate', 'supervisor', 'REVIEW_WORKER_REQUEST', 'BLOCKING_WORKER_DECISION'),
    },
  ],
  workerFallback: effect('cadence', 'supervisor', 'SURFACE_PROGRESS', 'NON_BLOCKING_WORKER_DECISION'),
}

const PROTOCOL_EFFECTS: Record<Exclude<DecisionSignal, 'WORKER_DECISION'>, DecisionEffect> = {
  WAIT: effect('cadence', 'none', 'CONTINUE_WAIT', 'ORDINARY_WAIT'),
  PROGRESS: effect('cadence', 'supervisor', 'SURFACE_PROGRESS', 'ORDINARY_PROGRESS'),
  APPROVAL: effect('immediate', 'supervisor', 'RESOLVE_INTERACTION', 'APPROVAL_PENDING'),
  QUESTION: effect('immediate', 'supervisor', 'RESOLVE_INTERACTION', 'QUESTION_PENDING'),
  RISK: effect('immediate', 'supervisor', 'REVIEW_WORKER_REQUEST', 'REPORTED_HIGH_RISK'),
  VERIFICATION_RETRY: effect('immediate', 'supervisor', 'REVIEW_WORKER_REQUEST', 'REPEATED_VERIFICATION_FAILURE'),
  PLAN_CHANGE: effect('immediate', 'supervisor', 'REVIEW_WORKER_REQUEST', 'WORKER_PLAN_CHANGED'),
  CRITERION_REGRESSION: effect('immediate', 'supervisor', 'REVIEW_WORKER_REQUEST', 'WORKER_CRITERION_REGRESSED'),
  STEP_REVIEW: effect('immediate', 'supervisor', 'REVIEW_WORKER_REQUEST', 'PLAN_EVIDENCE_DUE'),
  CHECKPOINT: effect('immediate', 'supervisor', 'QUEUE_CONTINUATION', 'CHECKPOINT_REACHED'),
  TERMINAL_SUCCESS: effect('immediate', 'supervisor', 'ACCEPT_TERMINAL', 'TERMINAL_SUCCESS'),
  TERMINAL_REVIEW: effect('immediate', 'supervisor', 'REVIEW_TERMINAL', 'INDEPENDENT_TERMINAL_REVIEW'),
  TERMINAL_FAILURE: effect('immediate', 'supervisor', 'REVIEW_FAILURE', 'TERMINAL_FAILURE'),
}

function matches(rule: DecisionRule, facts: DecisionFacts): boolean {
  const when = rule.when
  return (when.categories === undefined || (facts.category !== undefined && when.categories.includes(facts.category)))
    && (when.impacts === undefined || (facts.impact !== undefined && when.impacts.includes(facts.impact)))
    && (when.blocking === undefined || facts.blocking === when.blocking)
    && (when.requiresHuman === undefined || facts.requiresHuman === when.requiresHuman)
    && (when.explicitlyPreAuthorized === undefined || facts.explicitlyPreAuthorized === when.explicitlyPreAuthorized)
}

export function evaluateDecision(
  facts: DecisionFacts,
  policy: DecisionPolicy = DEFAULT_DECISION_POLICY,
): DecisionOutcome {
  if (facts.signal !== 'WORKER_DECISION') {
    return {
      ...PROTOCOL_EFFECTS[facts.signal],
      policyVersion: policy.version,
      matchedRuleId: `protocol.${facts.signal.toLowerCase()}`,
      protocolInvariant: true,
    }
  }
  const matched = [...policy.workerRules]
    .sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id))
    .find(rule => matches(rule, facts))
  return {
    ...(matched?.effect ?? policy.workerFallback),
    policyVersion: policy.version,
    matchedRuleId: matched?.id ?? 'worker.fallback',
    protocolInvariant: false,
  }
}

export function compareDecision(
  facts: DecisionFacts,
  activePolicy: DecisionPolicy = DEFAULT_DECISION_POLICY,
  shadowPolicy?: DecisionPolicy,
): DecisionComparison {
  const active = evaluateDecision(facts, activePolicy)
  if (shadowPolicy === undefined) return { active, differs: false }
  const shadow = evaluateDecision(facts, shadowPolicy)
  return {
    active,
    shadow,
    differs: active.timing !== shadow.timing || active.audience !== shadow.audience
      || active.action !== shadow.action,
  }
}

const stringArray = (value: unknown, allowed: readonly string[], label: string): string[] | undefined => {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && allowed.includes(item))) {
    throw new Error(`${label} must be an array of supported values`)
  }
  return value
}

function parseEffect(value: unknown, label: string): DecisionEffect {
  if (typeof value !== 'object' || value === null) throw new Error(`${label} must be an object`)
  const candidate = value as Record<string, unknown>
  if ((candidate.timing !== 'cadence' && candidate.timing !== 'immediate')
    || (candidate.audience !== 'none' && candidate.audience !== 'supervisor' && candidate.audience !== 'human')
    || !['CONTINUE_WAIT', 'SURFACE_PROGRESS', 'RESOLVE_INTERACTION', 'REVIEW_WORKER_REQUEST', 'ASK_HUMAN', 'ACCEPT_TERMINAL', 'REVIEW_TERMINAL', 'REVIEW_FAILURE', 'QUEUE_CONTINUATION'].includes(String(candidate.action))
    || typeof candidate.reasonCode !== 'string' || candidate.reasonCode.trim() === '') {
    throw new Error(`${label} has an unsupported effect`)
  }
  return {
    timing: candidate.timing,
    audience: candidate.audience,
    action: candidate.action,
    reasonCode: candidate.reasonCode.trim(),
  } as DecisionEffect
}

/** Parse a JSON-compatible worker policy while leaving protocol invariants locked. */
export function parseDecisionPolicy(value: unknown): DecisionPolicy {
  if (typeof value !== 'object' || value === null) throw new Error('decision policy must be an object')
  const candidate = value as Record<string, unknown>
  if (typeof candidate.version !== 'string' || candidate.version.trim() === '') throw new Error('decision policy version is required')
  if (!Array.isArray(candidate.workerRules)) throw new Error('decision policy workerRules must be an array')
  const ids = new Set<string>()
  const workerRules = candidate.workerRules.map((raw, index): DecisionRule => {
    if (typeof raw !== 'object' || raw === null) throw new Error(`workerRules[${index}] must be an object`)
    const rule = raw as Record<string, unknown>
    if (typeof rule.id !== 'string' || rule.id.trim() === '' || ids.has(rule.id)) throw new Error(`workerRules[${index}] needs a unique id`)
    ids.add(rule.id)
    if (typeof rule.priority !== 'number' || !Number.isSafeInteger(rule.priority) || rule.priority < -10_000 || rule.priority > 10_000) {
      throw new Error(`workerRules[${index}].priority must be an integer between -10000 and 10000`)
    }
    if (typeof rule.when !== 'object' || rule.when === null) throw new Error(`workerRules[${index}].when must be an object`)
    const when = rule.when as Record<string, unknown>
    for (const key of ['blocking', 'requiresHuman', 'explicitlyPreAuthorized']) {
      if (when[key] !== undefined && typeof when[key] !== 'boolean') throw new Error(`workerRules[${index}].when.${key} must be boolean`)
    }
    return {
      id: rule.id,
      priority: rule.priority,
      when: {
        ...when.categories === undefined ? {} : { categories: stringArray(when.categories, DECISION_CATEGORIES, `workerRules[${index}].when.categories`) as DecisionCategory[] },
        ...when.impacts === undefined ? {} : { impacts: stringArray(when.impacts, DECISION_IMPACTS, `workerRules[${index}].when.impacts`) as DecisionImpact[] },
        ...when.blocking === undefined ? {} : { blocking: when.blocking as boolean },
        ...when.requiresHuman === undefined ? {} : { requiresHuman: when.requiresHuman as boolean },
        ...when.explicitlyPreAuthorized === undefined ? {} : { explicitlyPreAuthorized: when.explicitlyPreAuthorized as boolean },
      },
      effect: parseEffect(rule.effect, `workerRules[${index}].effect`),
    }
  })
  return {
    version: candidate.version,
    workerRules,
    workerFallback: parseEffect(candidate.workerFallback, 'workerFallback'),
  }
}
