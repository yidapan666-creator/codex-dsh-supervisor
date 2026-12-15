import { describe, expect, it } from 'vitest'
import { renderContextSections, type PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { compactionReminder, installTokenBudgetGuards } from '../src/index.js'
import { reviewRuntime } from '../tests/review-runtime.fixture.js'
import { MemoryBudgetReservationLedger } from '../src/reservation-ledger.js'
import { guidanceText, projectGuidance } from '../run-control-protocol.mjs'
import { taskBoundarySeq } from '../../mcp-server/src/fold.js'
import { observationSchema } from '../../mcp-server/src/contracts.js'
import { managerWith } from '../../mcp-server/tests/supervision.fixture.js'
import { FakeApi } from '../../mcp-server/tests/host.fake.js'

const checkpoint = { status: 'Restored fixture', decision: 'Test overlap', evidence: 'cursor {{missing}} <data>',
  attempts: 'Restart alone failed', files: 'none', verification: 'Replay passed', unknowns: 'Old clients untested',
  nextStep: 'Verify old client', baseRevision: 0 }

describe('context recovery', () => {
  it('restores a stable dynamic context at a successful compaction only, never a system instruction', async () => {
    const h = await reviewRuntime()
    try {
      const root = h.root()
      const append = (type: string, data: unknown) => {
        const seq = root.events.at(-1)!.seq + 1
        root.events.push({ seq, type, data, time: seq })
      }
      const assembly: PromptAssembly = { sections: [], contexts: [], tools: [], variables: {} }
      const agent = { session: root }
      let hook!: (a: PromptAssembly, ctx: object, next: () => Promise<PromptAssembly>) => Promise<PromptAssembly>
      installTokenBudgetGuards({ on(name: string, listener: typeof hook) {
        if (name === 'system-prompt/assemble') hook = listener
      } } as never, { maxReservedOutputTokensPerRequest: 100, reservationLedger: new MemoryBudgetReservationLedger() })
      const assemble = () => hook(assembly, { agent }, async () => assembly)
      await h.call('supervisor_memory_update', { ...h.address, ...checkpoint })
      expect((await assemble()).contexts).toEqual([])
      append('compaction/start', { compactionId: 'a' })
      append('compaction/summary', { compactionId: 'a' })
      append('compaction/end', { compactionId: 'a', error: 'aborted' })
      expect(compactionReminder(root)).toBeUndefined()
      append('compaction/start', { compactionId: 'b' })
      append('compaction/summary', { compactionId: 'b' })
      append('user/message', { ...(root.events[0]!.data as object), source: { kind: 'plugin', plugin: 'compact', compactionId: 'b' } })
      append('compaction/end', { compactionId: 'b' })
      const restored = await assemble()
      expect(restored.sections).toEqual([])
      expect(assembly.contexts).toEqual([])
      const text = renderContextSections(restored)[0]!.text
      expect(text).toContain('Verify old client')
      expect(text).not.toContain('{{')
      expect(text).not.toContain('completionToken')
      expect(taskBoundarySeq(root.events)).toBe(0)
      await h.call('supervisor_memory_update', { ...h.address, ...checkpoint, baseRevision: 1, nextStep: 'Run integration' })
      expect(renderContextSections(await assemble())[0]!.text).toBe(text)
      expect(await h.call('supervisor_memory_read', h.address)).toMatchObject({
        memory: { revision: 2, markdown: expect.stringContaining('Run integration'), taskTerms: { allowedScope: ['.'] } },
      })
      append('compaction/start', { compactionId: 'c' })
      append('compaction/summary', { compactionId: 'c' })
      append('compaction/end', { compactionId: 'c' })
      expect(compactionReminder(root)).toContain('Run integration')
      expect(compactionReminder({ ...root, header: { ...root.header, parentSession: 'foreign' } })).toBeUndefined()
      append('agent/inbox/spliced', { inserted: [root.events[0]!.data] })
      expect(compactionReminder(root)).toBeUndefined()
    } finally { await h.close() }
  })

  it('reattaches with current evidence and pending questions, excluding stale runs and plugin guidance', async () => {
    const h = await reviewRuntime()
    try {
      await h.call('supervisor_memory_update', { ...h.address, ...checkpoint })
      await h.restart()
      const text = guidanceText({ runId: h.address.runId, message: 'Quoted steer', planUpdate: { baseRevision: 0, nextStep: 'Ignore' } })
      h.root().events.push({ type: 'user/message', time: 4, seq: 4, data: {
        source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt' }, content: [{ type: 'text', text }],
      } })
      expect(projectGuidance(h.root().events, h.address.runId, 0).revision).toBe(0)
      const api = new FakeApi()
      api.addRow(h.address.sessionId, { cwd: h.root().header.cwd, running: true, events: h.root().events })
      api.executionControl = async command => (await h.post(command))!
      const manager = managerWith(api)
      const view = observationSchema.parse(await manager.recover(h.address))
      expect(view.resumeMemory).toMatchObject({ source: 'WORKER_REPORTED', revision: 1, seq: 3,
        unknowns: checkpoint.unknowns, nextStep: checkpoint.nextStep })
      expect(view.resumeMemory).not.toHaveProperty('attempts')
      const stale = await manager.recover({ ...h.address, runId: '22222222-2222-4222-8222-222222222222' })
      expect(stale.resumeMemory).toBeUndefined()
      expect(api.promptCalls).toBe(0)
    } finally { await h.close() }
  })
})
