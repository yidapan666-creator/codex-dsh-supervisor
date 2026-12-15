import { z } from 'zod'
import { projectMemory, renderMemory, taskRecord } from '../../dsh-supervisor-tools/working-memory.mjs'
import { projectGuidance } from '../../dsh-supervisor-tools/run-control-protocol.mjs'
import { taskPacketEntries } from './fold.js'
import type { DshEvent } from './contracts.js'

export const memoryAddress = z.object({ sessionId: z.string().min(1).max(512), runId: z.string().uuid(),
  asOfSeq: z.number().int().nonnegative().optional() }).strict()
export const memoryReadAddress = memoryAddress.extend({ view: z.enum(['checkpoint','task']).optional() })
export const memoryHistoryAddress = memoryAddress.extend({
  beforeRevision: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(5).optional(),
})

export function runMemory(events: readonly DshEvent[], input: z.infer<typeof memoryHistoryAddress> & { view?: 'task' | 'checkpoint' | undefined }, history = false) {
  const { sessionId, runId } = input
  const packets = taskPacketEntries(events)
  const match = packets.findLast(({ packet }) => packet.schemaVersion === 2 && packet.sessionId === sessionId && packet.runId === runId)
  if (!match || match.packet.schemaVersion !== 2) throw new Error('Memory requires an existing exact sessionId and runId')
  const next = packets.find(entry => entry.seq > match.seq)
  const scoped = events.filter(e => e.seq >= match.seq && (!next || e.seq < next.seq))
  const asOfSeq = scoped.at(-1)!.seq
  if (input.asOfSeq !== undefined && input.asOfSeq !== asOfSeq) throw new Error('Memory boundary changed. Reobserve this run.')
  const { revision, conflicts, entries } = projectMemory(scoped, sessionId, runId, match.seq)
  const base = { sessionId, runId, asOfSeq, revision, conflicts, source: 'WORKER_REPORTED' as const }
  if (history) {
    const end = Math.min(revision, (input.beforeRevision ?? revision + 1) - 1)
    const start = Math.max(0, end - (input.limit ?? 3))
    return { ...base, entries: entries.slice(start, end).reverse(), ...(start ? { nextBeforeRevision: start + 1 } : {}) }
  }
  if (input.view === 'task') return { ...base, ...taskRecord(match.packet, scoped, match.seq, {revision, conflicts, entries}) }
  const { objective, parentRunId, supervisionMode, writerMode, sharedContext } = match.packet
  return { ...base, objective, parentRunId, supervisionMode, writerMode, sharedContext,
    planGuidance: projectGuidance(scoped, runId, match.seq),
    markdown: renderMemory(runId, entries.at(-1)) }
}
