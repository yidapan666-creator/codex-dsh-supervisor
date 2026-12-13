export type Note = Record<'status' | 'decision' | 'evidence' | 'attempts' | 'files' | 'verification' | 'unknowns' | 'nextStep', string>
export type Entry = Note & { revision: number; seq: number }
export function normalizeNote(input: unknown): Note
export function projectMemory(events: readonly { type: string; seq: number; data: unknown }[], sessionId: string, runId: string, boundary: number): {
  revision: number; conflicts: number; entries: Entry[]
}
export function renderMemory(runId: string, entry?: Entry): string
export type ResumeSummary = Pick<Entry, 'revision' | 'seq' | 'status' | 'evidence' | 'verification' | 'unknowns' | 'nextStep'> & {
  source: 'WORKER_REPORTED'; conflicts: number
}
export function resumeSummary(events: readonly { type: string; seq: number; data: unknown }[], sessionId: string, runId: string, boundary: number): ResumeSummary | undefined
