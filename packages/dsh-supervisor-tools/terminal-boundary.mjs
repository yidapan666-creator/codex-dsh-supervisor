/** Shared native terminal semantics for Host admission and MCP observations. */
export function currentTurnEnd(events, afterSeq = -1) {
  const end = events.findLast(event => event.type === 'turn/end' && event.seq > afterSeq)
  if (!end || events.some(event => event.type === 'turn/start' && event.seq > end.seq)) return undefined
  return end
}

export function terminalHandoffBoundaryError(events, end, result, executionContract) {
  if (currentTurnEnd(events)?.seq !== end.seq) return 'Handoff does not belong to the current terminal turn.'
  if (end.data?.reason?.kind !== 'completed') return 'Handoff turn did not end successfully.'
  const start = events.findLast(event => event.type === 'turn/start' && event.seq < end.seq)
  if (result.seq >= end.seq || (start && result.seq <= start.seq)) return 'Handoff result is outside the terminal turn.'
  if (executionContract === 'execution-lease-v1' && events.some(event => event.seq > result.seq && event.seq < end.seq
    && (event.type === 'tool/call' || event.type === 'tool/result'))) return 'Completed handoff predates later tool activity.'
  return undefined
}
