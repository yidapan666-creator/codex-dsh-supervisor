export const RUN_CONTROL_PATH: '/api/dsh-gate.run-control'
export type RunControlCommand = { schemaVersion: 1; sessionId: string; runId: string } & (
  { action: 'steer'; message: string; planUpdate?: PlanUpdate } | { action: 'cancel' }
)
export interface RunControlReceipt { schemaVersion: 1; accepted: true; sessionId: string; runId: string; action: 'steer' | 'cancel' }
export function parseRunControl(value: unknown): RunControlCommand

export type PlanUpdate = { baseRevision: number; nextStep: string }
export function guidanceText(command: { runId: string; message: string; planUpdate?: PlanUpdate }): string
export function pendingGuidance(message: { content?: unknown }): boolean
export function projectGuidance(events: readonly { type: string; seq?: number; data: unknown }[], runId: string, boundary: number): {
  revision: number; conflicts: number; latest?: { seq: number; message: string; nextStep: string }
}
export function generatedContext(event: { type: string; data: unknown }): boolean
