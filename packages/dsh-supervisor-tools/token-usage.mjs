/** Shared provider usage semantics for Host enforcement, recovery and MCP observation. */
function tokenNumber(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

export function usageSample(event) {
  const data = event.data
  if (typeof data !== 'object' || data === null) return undefined
  const auxiliaryKey = event.type === 'compaction/summary' && typeof data.compactionId === 'string'
    ? `compaction:${data.compactionId}`
    : event.type === 'dsh-gate/aux-usage' && typeof data.requestId === 'string'
      ? `aux:${data.requestId}`
      : undefined
  if (auxiliaryKey === undefined && (typeof data.turn !== 'number' || typeof data.step !== 'number')) return undefined
  const usage = auxiliaryKey !== undefined ? data.usage : event.type === 'assistant/chunk'
    && typeof data.chunk === 'object' && data.chunk !== null
    && data.chunk.type === 'usage'
    ? data.chunk.usage
    : event.type === 'assistant/message' ? data.usage : undefined
  if (typeof usage !== 'object' || usage === null) return undefined
  const value = usage
  const uncachedInputTokens = tokenNumber(value.inputTokens)
  const outputTokens = tokenNumber(value.outputTokens)
  if (uncachedInputTokens === undefined || outputTokens === undefined) return undefined
  return {
    key: auxiliaryKey ?? `${String(data.turn)}:${String(data.step)}`,
    buckets: {
      uncachedInputTokens,
      outputTokens,
      cacheReadTokens: tokenNumber(value.cacheReadTokens) ?? 0,
      cacheWriteTokens: tokenNumber(value.cacheWriteTokens) ?? 0,
    },
  }
}

/** Ignore native compaction copies only when Host metering exists at this cursor. */
export function meteredCompactions(events, asOfSeq = Infinity) {
  return new Set(events.filter(e => e.seq <= asOfSeq && e.type === 'dsh-gate/aux-usage' && usageSample(e) !== undefined)
    .map(e => e.data?.compactionId).filter(id => typeof id === 'string'))
}

// DSH logs a prepared conversation header only when it changes. Look
// strictly inside this run. Never expose system text, tools or provider data.
export function observedRoute(events, boundary, plan) {
  let count = 0, mismatch = false
  for (const e of events) {
    if (e.seq <= boundary || e.type !== 'request/header') continue
    const c = e.data?.header?.config
    if (!c) continue
    count++
    if (c.provider !== plan.provider || c.model !== plan.root.model || c.reasoningEffort !== plan.root.effort) mismatch = true
  }
  return {headers:count, status:mismatch ? 'mismatch' : count ? 'matched' : 'unobserved'}
}
