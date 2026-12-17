import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { FakeApi } from './host.fake.js'
import { event, managerWith } from './supervision.fixture.js'

it('rejects unstamped managed starts and recoveries before reaching the Host', async () => {
  const manager = managerWith(new FakeApi())
  const locate = vi.spyOn(manager, 'locate')
  const command = { sessionId: 's1', objective: 'Inspect a synthetic revision', writerMode: 'read_only' as const }
  await expect(manager.task({ ...command, intentDigest: 'a'.repeat(64) })).rejects.toThrow(/caller-supplied requestId/)
  await expect(manager.task({ ...command, parentRunId: randomUUID() })).rejects.toThrow(/caller-supplied requestId/)
  await expect(manager.task({ ...command, requestId: 'not-a-uuid' })).rejects.toThrow(/requestId.*UUID/)
  expect(locate).not.toHaveBeenCalled()
})

it('reconciles a repeated continuation by its caller identity without prompting again', async () => {
  const api = new FakeApi()
  const sessionId = 's1'
  const objective = 'Inspect a synthetic revision'
  api.addRow(sessionId, { cwd: '/fixture' })
  const manager = managerWith(api)
  // An existing legacy run can predate the caller-ID requirement.
  const original = await manager.task({ sessionId, objective, writerMode: 'read_only' })
  const row = api.rows.get(sessionId)!
  const seq = row.events.at(-1)!.seq + 1
  row.running = false
  row.events.push(event('turn/start', seq, { turn: 1 }),
    event('turn/end', seq + 1, { turn: 1, reason: { kind: 'interrupted' } }))
  const parentRunId = String(original.runId)
  const recovered = await manager.recover({ sessionId, runId: parentRunId })
  expect(recovered.recoveryCapsule).toBeDefined()
  const command = { sessionId, objective, parentRunId, recoveryCapsule: recovered.recoveryCapsule }
  await expect(manager.task(command)).rejects.toThrow(/caller-supplied requestId/)
  expect(api.promptCalls).toBe(1)
  const continuation = { ...command, requestId: randomUUID() }
  const accepted = await manager.task(continuation)
  expect(accepted).toMatchObject({ accepted: true, recoveryCapsuleAccepted: true, requestId: continuation.requestId })
  expect(accepted.runId).not.toBe(parentRunId)
  expect(await manager.task(continuation)).toMatchObject({ reconciled: true, runId: accepted.runId })
  expect(api.promptCalls).toBe(2)
})
