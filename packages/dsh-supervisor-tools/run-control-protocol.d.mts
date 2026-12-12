export const RUN_CONTROL_PATH: '/api/dsh-gate.run-control'
export type RunControlCommand = { schemaVersion: 1; sessionId: string; runId: string } & (
  { action: 'steer'; message: string } | { action: 'cancel' }
)
export interface RunControlReceipt { schemaVersion: 1; accepted: true; sessionId: string; runId: string; action: 'steer' | 'cancel' }
export function parseRunControl(value: unknown): RunControlCommand
