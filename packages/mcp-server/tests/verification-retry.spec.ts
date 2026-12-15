import { describe, expect, it } from 'vitest'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'
import { buildRecoveryCapsule } from '../../dsh-supervisor-tools/src/recovery.js'
import { observationSchema, type DshEvent } from '../src/contracts.js'
import { deriveObservation, progressObservation, projectActivityIn } from '../src/fold.js'
import { FakeApi } from './host.fake.js'
import { event, initial, managerWith, packet, progress, result, state, end, handoff } from './supervision.fixture.js'

const command = 'pnpm test private-fixture.spec.ts'
const check = (seq: number, text = 'diagnostic\n[exit code: 1]', args: object = {}): DshEvent[] => [
  event('tool/call', seq, { turn: 1, callId: 'b' + seq, name: 'bash', arguments: JSON.stringify({ command, ...args }) }),
  event('tool/result', seq + 1, { turn: 1, message: { source: { callId: 'b' + seq },
    content: [{ type: 'tool-result', isError: false, content: [{ type: 'text', text }] }] } }),
]
const observe = (...events: DshEvent[]) => deriveObservation(state([...initial(), ...events]))

describe('native verification evidence', () => {
  it.each([
    ['failed test\n[exit code: 1]', 'failed'],
    ['[killed by signal: SIGTERM]', 'failed'],
    ['[timed out after 30000ms]', 'failed'],
    ['[exit code: 1]\nexample only', 'passed'],
    ['passed', 'passed'],
  ])('keeps Host recovery, activity and review aligned for %s', (text, outcome) => {
    const events = [...initial(), ...check(2, text)]
    const s = state(events)
    const observed = progressObservation(deriveObservation(s), s, 2)
    expect(observed.status).toBe('WAITING')
    expect(observed.reviewSignals?.reasons.includes('NEGATIVE_VERIFICATION')).toBe(outcome === 'failed')
    const evidence = [{ command: 'pnpm test', outcome }]
    expect(projectActivityIn(events, 0, 3).verification.evidence).toEqual(evidence)
    const recovery = buildRecoveryCapsule({ ...packet, schemaVersion: 2 }, [
      { sessionId: packet.sessionId, events, activationSeq: 0, terminalSeq: 3 },
    ], 3)
    expect(recovery.workspace.activity.verification.evidence).toEqual(evidence)
  })

  it('treats background dispatch as pending and excludes it from retries', () => {
    const events = [...check(2), ...check(4, 'started background job 1', { run_in_background: true })]
    expect(observe(...events).status).toBe('WAITING')
    expect(projectActivityIn(events, 4, 5).verification.evidence[0]?.outcome).toBe('pending')
  })
})

describe('reviewed verification retry boundary', () => {
  it('interrupts a long wait across cursors and survives reconnect without exposing arguments or replaying work', async () => {
    const api = new FakeApi()
    const address = { sessionId: packet.sessionId, runId: packet.runId }
    api.addRow(packet.sessionId, { running: true, events: [...initial(), ...check(2), ...check(4)] })
    const first = managerWith(api)
    const observed = await first.wait({ ...address, afterAsOfSeq: 3, timeoutMs: 300000 })
    expect(observationSchema.parse(observed)).toMatchObject({
      status: 'SUPERVISOR_REQUIRED', boundarySeq: 5,
      decision: { timing: 'immediate', audience: 'supervisor', reasonCode: 'REPEATED_VERIFICATION_FAILURE', protocolInvariant: true },
      verificationRetry: { source: 'ROOT_BASH_RESULT', command: 'pnpm test', firstResultSeq: 3, secondResultSeq: 5 },
    })
    expect(JSON.stringify(observed)).not.toMatch(/private-fixture|diagnostic|retryKey/)
    first.stopClients()
    expect((await managerWith(api).recover(address)).verificationRetry).toEqual(observed.verificationRetry)
    expect(api.promptCalls).toBe(0)
    expect(api.interruptCalls).toBe(0)
  })

  it('projects the same retry at the Host-validated review boundary without mutating authority', async () => {
    const h = await reviewRuntime()
    try {
      h.root().events.push(...check(2), ...check(4))
      const api = new FakeApi()
      api.addRow(h.address.sessionId, { running: true, events: h.root().events })
      api.executionControl = async input => (await h.post(input))!
      const manager = managerWith(api)
      const before = await h.post({ action: 'status' })
      const observed = await manager.wait({ ...h.address, afterAsOfSeq: 5, timeoutMs: 0 })
      const context = await manager.reviewContext({ ...h.address, asOfSeq: 5, afterAsOfSeq: 5 })
      expect(observed.verificationRetry?.secondResultSeq).toBe(5)
      expect(context.host.verificationRetry).toEqual(observed.verificationRetry)
      expect(context.modelCallsUsed).toBe(0)
      expect(await h.post({ action: 'status' })).toEqual(before)
    } finally { await h.close() }
  })

  it('does not merge different arguments, directories, parallel calls, replay, incomplete checks or unrelated commands', () => {
    for (const args of [{ command: 'pnpm test other.spec.ts' }, { workdir: 'web' }]) {
      expect(observe(...check(2), ...check(4, undefined, args)).status).toBe('WAITING')
    }
    for (const cmd of ['pnpm install', 'pnpm run deploy', 'pnpm test && pnpm lint', 'pnpm test | cat', 'test -f report']) {
      expect(observe(...check(2, undefined, { command: cmd }), ...check(4, undefined, { command: cmd })).status).toBe('WAITING')
    }
    const [a, b] = check(2)
    const [c, d] = check(4)
    expect(observe(a!, { ...c!, seq: 3 }, { ...b!, seq: 4 }, d!).status).toBe('WAITING')
    expect(observe(a!, b!, { ...b!, seq: 4 }).status).toBe('WAITING')
    expect(observe(a!, b!, c!).status).toBe('WAITING')
    expect(observe(...check(2), ...check(4, 'passed'), ...check(6)).status).toBe('WAITING')
    expect(observe(...check(2), ...check(4), ...check(6, 'passed')).status).toBe('WAITING')
  })

  it('resets after durable guidance, matching approved review or a fresh turn and leaves delegated mode alone', () => {
    const pair = [...check(2), ...check(4)]
    expect(observe(...pair, event('user/message', 6, { content: [] }), ...check(7)).status).toBe('WAITING')
    const review = event('tool/call', 6, { callId: 'r', name: 'supervisor_review', arguments: '{}' })
    const answer = { sessionId: packet.sessionId, runId: packet.runId, approved: true }
    expect(observe(...pair, review, result(7, 'r', answer), ...check(8)).status).toBe('WAITING')
    expect(observe(...pair, review, result(7, 'r', { ...answer, runId: 'other' })).status).toBe('SUPERVISOR_REQUIRED')
    expect(observe(...pair, end(6), event('turn/start', 7, { turn: 2 })).status).toBe('WAITING')
    expect(deriveObservation(state([...initial({ supervisionMode: 'delegated' }), ...pair])).status).toBe('WAITING')
  })

  it('preserves protocol precedence including risk, native interaction and terminal review', () => {
    const pair = [...check(2), ...check(4)]
    expect(observe(...pair, ...progress(6)).decision?.reasonCode).toBe('REPORTED_HIGH_RISK')
    expect(deriveObservation(state([...initial(), ...pair], { hostError: 'lost' })).status).toBe('FAILED')
    expect(deriveObservation(state([...initial(), ...pair], { pendingQuestion: { rpcId: 'q', questions: [] } })).status).toBe('QUESTION_REQUIRED')
    expect(observe(...pair, ...handoff()).decision?.action).toBe('REVIEW_TERMINAL')
    expect(observe(...pair, end(6, 'interrupted')).status).toBe('FAILED')
  })
})
