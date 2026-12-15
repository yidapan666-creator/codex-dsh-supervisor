import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'
import { FakeApi } from './host.fake.js'
import { managerWith } from './supervision.fixture.js'
import { taskAdmissionReceiptSchema, observationSchema } from '../src/contracts.js'
import { createServer } from '../src/server.js'

// One packet across the Gateway, native Root tools and a replacement MCP client.
// Only transport and model output are synthetic. Never enqueue a paid request.
it('retains rationale, constraints and the Root checkpoint through a full memory round trip', async () => {
  const h = await reviewRuntime()
  try {
    const api = new FakeApi()
    const sessionId = h.address.sessionId
    const cwd = h.root().header.cwd
    api.addRow(sessionId, { cwd })
    const task = {
      sessionId, requestId: randomUUID(), objective: 'Check cursor persistence',
      rationale: 'The user observed duplicate notifications after reconnect.',
      supervisionMode: 'reviewed' as const, writerMode: 'read_only' as const,
      constraints: ['Do not change the persisted session format.'],
      acceptanceCriteria: ['Each id is delivered at most once.'],
    }
    const first = managerWith(api)
    const receipt = taskAdmissionReceiptSchema.parse(await first.task(task))
    const address = { sessionId, runId: receipt.runId }
    const admitted = api.rows.get(sessionId)!.events.at(-1)!
    expect(admitted.type).toBe('user/message')
    h.root().events[0]!.data = structuredClone(admitted.data)
    const initial = await h.call('supervisor_memory_read', address)
    expect(initial.memory).toMatchObject({
      revision: 0, sharedContext: receipt.sharedContext, objective: task.objective,
      taskTerms: { constraints: task.constraints, acceptanceCriteria: task.acceptanceCriteria },
    })
    expect(receipt.sharedContext?.rationale).toBe(task.rationale)
    await h.call('supervisor_memory_update', {
      ...address, baseRevision: 0, status: 'Reproduced', decision: 'Compare event ids',
      evidence: 'test/cursor.ts', attempts: 'Waiting longer did not help', files: 'None',
      verification: 'One duplicate reproduced', unknowns: 'Missing-page behavior',
      nextStep: 'Test a gap in page numbers',
    })
    first.stopClients()
    await h.restart()
    Object.assign(h.address, address)
    api.executionControl = async input => (await h.post(input))!
    api.addRow(sessionId, { cwd, running: true, events: h.root().events })
    const next = managerWith(api)
    const tools = (createServer(next) as unknown as {
      _registeredTools: Record<string, { handler: (input: object, extra: object) => Promise<{ structuredContent: unknown }> }>
    })._registeredTools
    const recover = observationSchema.parse((await tools.dsh_recover!.handler(address, {})).structuredContent)
    expect(recover.resumeMemory).toMatchObject({ revision: 1, nextStep: 'Test a gap in page numbers' })
    const read = (await tools.dsh_memory_read!.handler({ ...address, asOfSeq: recover.asOfSeq }, {})).structuredContent
    expect(read).toMatchObject({ sharedContext: receipt.sharedContext, revision: 1, markdown: expect.stringContaining('test/cursor.ts') })
    expect(JSON.stringify(read)).not.toContain('completionToken')
    expect(api.promptCalls).toBe(1)
    expect(await h.post({ action: 'status' })).toMatchObject({ generation: 0 })
  } finally { await h.close() }
})
