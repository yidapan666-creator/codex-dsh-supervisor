import { it, expect } from 'vitest'
import { TaskAdmissionCoordinator } from '../../dsh-supervisor-tools/src/admission.js'
import { parseRunControl } from '../../dsh-supervisor-tools/run-control-protocol.mjs'
import { FakeApi } from './host.fake.js'
import { managerWith, initial, packet, handoff } from './supervision.fixture.js'

it.each(['steer', 'cancel'] as const)('%s arriving after a new run is rejected by the production Host coordinator', async action => {
  const api = new FakeApi(); api.addRow('s1', { running: false, events: [...initial(), ...handoff()] })
  const effects: string[] = []
  const agent = { session: { header: { id: 's1' }, get events() { return api.rows.get('s1')!.events } } }
  const host = new TaskAdmissionCoordinator({
    agents: { list: () => [agent] }, apiProxy: { sessions: {
      prompt: async () => { effects.push('steer'); return { result: { ok: true, value: { accepted: true } } } },
      cancel: async () => { effects.push('cancel'); return { result: { ok: true, value: { accepted: true } } } },
    } },
  } as never)
  const nextRun = '33333333-3333-4333-8333-333333333333'
  const received: unknown[] = []
  const m = managerWith(api, command => {
    received.push(command)
    // Independent admission occurred after MCP's read but before Host receipt.
    api.rows.get('s1')!.events = initial({ runId: nextRun })
    return host.controlRun(command)
  })
  const send = (runId: string) => action === 'steer'
    ? m.steer({ sessionId: 's1', runId, message: 'Correction for this run only.' })
    : m.cancel({ sessionId: 's1', runId })
  await expect(send(packet.runId)).rejects.toThrow('exact current Root run')
  expect(received[0]).toMatchObject({ sessionId: 's1', runId: packet.runId, action })
  expect(effects).toEqual([])
  expect(await send(nextRun)).toMatchObject({ accepted: true, sessionId: 's1', runId: nextRun, action })
  expect(effects).toEqual([action])
})

it.each(['steer', 'cancel'] as const)('%s never falls back to native session-only control', async action => {
  const api = new FakeApi(); api.addRow('s1', { events: initial() })
  let nativeCalls = 0
  api.api.sessions.prompt = (async () => { nativeCalls++; throw new Error('unsafe fallback') }) as never
  api.api.sessions.cancel = (async () => { nativeCalls++; throw new Error('unsafe fallback') }) as never
  const m = managerWith(api, async () => { throw new Error('run-control unavailable') })
  await expect(action === 'steer' ? m.steer({ sessionId: 's1', runId: packet.runId, message: 'Correction.' }) : m.cancel({ sessionId: 's1', runId: packet.runId })).rejects.toThrow('unavailable')
  expect(nativeCalls).toBe(0)
})

it('run control rejects missing identity, oversized guidance and unsupported fields', () => {
  const good = { schemaVersion: 1, sessionId: 's1', runId: packet.runId, action: 'steer', message: 'Correction.' }
  expect(parseRunControl(good)).toEqual(good)
  for (const command of [{ ...good, runId: undefined }, { ...good, message: 'x'.repeat(8193) }, { ...good, message: ' ' }, { ...good, extra: true }, { ...good, action: 'cancel' }]) {
    expect(() => parseRunControl(command)).toThrow('exact sessionId + runId')
  }
})
