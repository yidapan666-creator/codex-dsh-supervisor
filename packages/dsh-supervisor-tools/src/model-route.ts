// The Host is separately packaged. Only the bounded official DeepSeek routes
// are valid in a profile. Never forward arbitrary packet fields as LLM options.
export function pinnedRoute(value: unknown, child: boolean) {
  const plan = value as Record<string,unknown> | undefined
  const route = plan?.[child ? 'worker' : 'root'] as Record<string,unknown> | undefined
  if (plan?.version !== 1 || plan.provider !== 'deepseek-official'
    || typeof route?.model !== 'string' || !['deepseek-flash','deepseek-v4-flash','deepseek-v4-pro'].includes(route.model)
    || typeof route.effort !== 'string' || !['off','low','high','max'].includes(route.effort)
    || (route.model === 'deepseek-v4-pro' && (typeof plan.reason !== 'string' || !plan.reason.trim()))) {
    throw new Error('Invalid or disabled supervised model route')
  }
  return {provider:plan.provider, model:route.model, reasoningEffort:route.effort}
}
