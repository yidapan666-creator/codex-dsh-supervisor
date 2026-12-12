export const RUN_CONTROL_PATH = '/api/dsh-gate.run-control'

/** Shared strict wire validation; no unscoped legacy control fallback. */
export function parseRunControl(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || value.schemaVersion !== 1 || !['steer', 'cancel'].includes(value.action)
    || typeof value.sessionId !== 'string' || !value.sessionId.trim() || value.sessionId.length > 512
    || typeof value.runId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.runId)
    || Object.keys(value).some(key => !['schemaVersion', 'sessionId', 'runId', 'action', ...value.action === 'steer' ? ['message'] : []].includes(key))
    || (value.action === 'steer' && (typeof value.message !== 'string' || !value.message.trim() || value.message.length > 8192))) {
    throw new Error('Run control requires an exact sessionId + runId and a valid bounded command')
  }
  return value
}
