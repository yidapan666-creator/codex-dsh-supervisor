import { z } from 'zod'
import defaults from './reasoning-policy.json' with { type: 'json' }

const profile = z.enum(['economy','balanced','engineering','critical'])
const codex = z.enum(['low','medium','high','xhigh'])
const supervisor = z.object({ planning:codex, exception:codex, critical:codex, acceptance:codex }).strict()
const effort = z.enum(['off','low','high','max'])
const model = z.enum(['deepseek-flash','deepseek-v4-flash','deepseek-v4-pro'])
const route = z.object({model, effort}).strict()
const resolved = route.extend({requestedModel:model})
const children = z.number().int().min(0).max(64)
const reason = z.string().trim().min(1).max(160).regex(/^[^\r\n\x00-\x1f]+$/)
const preset = z.object({supervisor, root:route, worker:route, maxChildren:children}).strict()
const policy = z.object({version:z.literal(1),defaultProfile:profile,profiles:z.record(profile,preset)}).strict().parse(defaults)

export const reasoningInput = z.object({
  profile:profile.optional(), supervisor:supervisor.partial().optional(),
  root:route.partial().optional(), worker:route.partial().optional(),
  reason:reason.optional().describe('Short public rationale. Required for Pro. No secrets or user transcripts.'),
}).strict()
export type ReasoningInput = z.infer<typeof reasoningInput>
export const modelPlanSchema = z.object({
  version:z.literal(1), profile, provider:z.literal('deepseek-official'),
  supervisorAdvice:supervisor, root:resolved, worker:resolved.optional(), maxChildren:children, reason:reason.optional(),
}).strict()
export type ModelPlan = z.infer<typeof modelPlanSchema>
type Catalog = {groups:readonly {id:string; models:readonly {id:string; reasoning?:{efforts:readonly {id:string}[]} | undefined}[]}[]}

export function requestedPlan(input:ReasoningInput, limit?:number) {
  const options = reasoningInput.parse(input)
  const name = options.profile ?? policy.defaultProfile
  const base = policy.profiles[name]
  const maxChildren = children.parse(limit ?? base.maxChildren)
  if (maxChildren > base.maxChildren) throw new Error('Requested child count exceeds reasoning profile cap')
  if (!maxChildren && options.worker) throw new Error('Worker override requires enabled direct children')
  const root = route.parse({...base.root,...options.root})
  const worker = maxChildren ? route.parse({...base.worker,...options.worker}) : undefined
  if ((root.model === 'deepseek-v4-pro' || worker?.model === 'deepseek-v4-pro') && !options.reason) {
    throw new Error('Explicit reasoning.reason required for a Pro route')
  }
  return {
    version:policy.version, profile:name, provider:'deepseek-official' as const, maxChildren,
    supervisorAdvice:supervisor.parse({...base.supervisor,...options.supervisor}),
    root, worker, ...(options.reason ? {reason:options.reason} : {}),
  }
}

export function resolvePlan(plan:ReturnType<typeof requestedPlan>, catalog:Catalog): ModelPlan {
  const models = catalog.groups.find(g => g.id === plan.provider)?.models
  function match(request:z.infer<typeof route>) {
    const aliases = request.model === 'deepseek-v4-pro' ? [request.model] :
      [request.model, request.model === 'deepseek-flash' ? 'deepseek-v4-flash' : 'deepseek-flash']
    const candidate = aliases.map(id=>models?.find(m=>m.id===id)).find(Boolean)
    if (!candidate) throw new Error('Host catalog does not advertise '+request.model+' on '+plan.provider)
    if (!candidate.reasoning?.efforts.some(e => e.id === request.effort)) {
      throw new Error('Host cannot confirm '+candidate.id+' effort '+request.effort)
    }
    return {requestedModel:request.model,model:candidate.id,effort:request.effort}
  }
  const {root, worker, ...rest} = plan
  return modelPlanSchema.parse({...rest,root:match(root),...(worker ? {worker:match(worker)} : {})})
}

export function selection(plan:ModelPlan) {
  return { provider:plan.provider, model:plan.root.model, reasoningEffort:plan.root.effort }
}

export const reasoningReport = z.object({
  plan:modelPlanSchema,
  preparedRoot:z.object({headers:z.number().int().nonnegative(),status:z.enum(['matched','mismatch','unobserved'])}).strict(),
  backendVersion:z.literal('unknown'),
  budgetLevel:z.enum(['unknown','normal','warning','critical']),
  stage:z.enum(['routine','exception','critical','acceptance']),
  advisedEffort:codex.optional(),
}).strict()

// Advice only. The existing decision policy, terminal checks and Host
// permissions always win. A heartbeat should not request any GPT effort.
export function recommend(plan:ModelPlan, preparedRoot:z.infer<typeof reasoningReport>['preparedRoot'],
  state:{status:string; budget?:{observedTokens:number;limitTokens:number}|undefined;
    pendingRisks?:unknown; decision?:{timing:string;audience:string}|undefined}):z.infer<typeof reasoningReport> {
  const fraction = state.budget ? state.budget.observedTokens / state.budget.limitTokens : undefined
  const budgetLevel = fraction === undefined ? 'unknown' : fraction >= .9 ? 'critical' : fraction >= .7 ? 'warning' : 'normal'
  const stage = state.status === 'COMPLETED' ? 'acceptance'
    : state.pendingRisks || state.status === 'FAILED' || state.decision?.audience === 'human'
      || budgetLevel === 'critical' || preparedRoot.status === 'mismatch' ? 'critical'
    : state.decision?.timing === 'immediate' || budgetLevel === 'warning' ? 'exception' : 'routine'
  return {plan,preparedRoot,backendVersion:'unknown',budgetLevel,stage,
    ...(stage === 'routine' ? {} : {advisedEffort:plan.supervisorAdvice[stage]})}
}
