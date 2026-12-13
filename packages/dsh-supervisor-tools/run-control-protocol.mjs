export const RUN_CONTROL_PATH = '/api/dsh-gate.run-control'

/** Shared strict wire validation; no unscoped legacy control fallback. */
export function parseRunControl(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || value.schemaVersion !== 1 || !['steer', 'cancel'].includes(value.action)
    || typeof value.sessionId !== 'string' || !value.sessionId.trim() || value.sessionId.length > 512
    || typeof value.runId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.runId)
    || Object.keys(value).some(key => !['schemaVersion', 'sessionId', 'runId', 'action', ...value.action === 'steer' ? ['message', 'planUpdate'] : []].includes(key))
    || (value.action === 'steer' && ((typeof value.message === 'string' && value.message.startsWith(prefix))
      || (value.planUpdate !== undefined && !validUpdate(value.planUpdate, value.message))))
    || (value.action === 'steer' && (typeof value.message !== 'string' || !value.message.trim() || value.message.length > 8192))) {
    throw new Error('Run control requires an exact sessionId + runId and a valid bounded command')
  }
  return value
}

const prefix = 'DSH plan guidance v1 (same scope, criteria and permissions). Apply only to the matching run and baseRevision.\n'
function validUpdate(update, message) {
  return update !== null && typeof update === 'object' && !Array.isArray(update)
    && Object.keys(update).every(key => ['baseRevision', 'nextStep'].includes(key))
    && Number.isSafeInteger(update.baseRevision) && update.baseRevision >= 0
    && typeof update.nextStep === 'string' && !!update.nextStep.trim() && update.nextStep.length <= 384
    && typeof message === 'string' && !!message.trim() && message.length <= 512
    && !/dsh-supervised-task/i.test(message + update.nextStep)
}

export function guidanceText({ runId, message, planUpdate }) {
  if (!planUpdate) return message
  if (!validUpdate(planUpdate, message)) throw new Error('Invalid plan update')
  return prefix + JSON.stringify({ runId, message, baseRevision: planUpdate.baseRevision, nextStep: planUpdate.nextStep })
}

export function pendingGuidance(message) {
  return Array.isArray(message?.content) && message.content.some(block =>
    block?.type === 'text' && typeof block.text === 'string' && block.text.startsWith(prefix))
}

// Only consumed messages advance the projection. Inbox insertions may be
// cancelled. Treat every statement as guidance, never as execution authority.
export function projectGuidance(events, runId, boundary) {
  let revision = 0
  let conflicts = 0
  let latest
  for (const event of events) {
    if (event.type !== 'user/message' || generatedContext(event) || !Number.isSafeInteger(event.seq) || event.seq <= boundary) continue
    const content = event.data?.content ?? event.data?.message?.content
    if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') continue
    const text = content[0].text
    if (typeof text !== 'string' || !text.startsWith(prefix) || text.length > 8192) continue
    try {
      const update = JSON.parse(text.slice(prefix.length))
      if (update.runId !== runId) continue
      const { baseRevision, message, nextStep } = update
      const planUpdate = { baseRevision, nextStep }
      if (!validUpdate(planUpdate, message) || guidanceText({ runId, message, planUpdate }) !== text) continue
      if (baseRevision !== revision) { conflicts++; continue }
      revision++
      latest = { seq: event.seq, message, nextStep }
    } catch { /* Malformed text cannot update shared state. */ }
  }
  return { revision, conflicts, ...(latest ? { latest } : {}) }
}

// Both DSH compaction and the dynamic runtime context use user/message as
// their carrier. A quoted task packet or steer in either is never user input.
export function generatedContext(event) {
  if (event?.type !== 'user/message') return false
  const source = event.data?.source ?? event.data?.message?.source
  return source?.kind === 'plugin' &&
    (source.plugin === 'compact' || source.plugin === '@deepseek-ai/dsh-system-prompt')
}
