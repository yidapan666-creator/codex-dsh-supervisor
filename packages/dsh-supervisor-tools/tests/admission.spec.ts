import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { recoveryCapsuleSchema } from '../../mcp-server/src/contracts.js'
import {
  HostRecoveryCoordinator,
  RECOVERY_CAPSULE_PATH,
  registerRecoveryCapsuleRoute,
  registerTaskAdmissionRoute,
  TASK_ADMISSION_PATH,
  TaskAdmissionCoordinator,
  TaskAdmissionError,
  type TaskAdmissionRequest,
  type TaskAdmissionRuntime,
} from '../src/admission.js'

const requestId = '33333333-3333-4333-8333-333333333333'
const firstRunId = '11111111-1111-4111-8111-111111111111'
const secondRunId = '22222222-2222-4222-8222-222222222222'
const digest = 'a'.repeat(64)
const gitBaselines = {
  capture: async () => ({}) as never,
  verify: async () => ({ headBefore: 'a', headAfter: 'a', changedPaths: [], outOfScopePaths: [] }),
}

function request(runId = firstRunId, requestDigest = digest): TaskAdmissionRequest {
  const packet = {
    schemaVersion: 2,
    sessionId: 's1',
    runId,
    completionToken: '44444444-4444-4444-8444-444444444444',
    requestId,
    requestDigest,
    objective: 'atomic work',
    executionReviewContract: 'execution-lease-v1',
    writerMode: 'read_only',
  }
  return {
    schemaVersion: 1,
    sessionId: 's1',
    requestId,
    requestDigest,
    runId,
    prompt: `atomic work\n\n<dsh-supervised-task>\n${JSON.stringify(packet)}\n</dsh-supervised-task>`,
    modelSelection: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' },
  }
}

function harness(options: {
  cold?: boolean
  running?: boolean
  seed?: ReturnType<typeof inboxEvent>[]
  failDurablePrompts?: number
} = {}): {
  coordinator: TaskAdmissionCoordinator
  events: ReturnType<typeof inboxEvent>[]
  pending: Array<{ id: string; content: unknown[] }>
  calls: { models: number; prompt: number; flush: number; rearm: number; selectModel: number }
  modelSelections: Array<{ provider: string; model: string; reasoningEffort?: string }>
  timeline: string[]
  runtime: TaskAdmissionRuntime
} {
  const events = [...(options.seed ?? [])]
  const pending = events.flatMap(event => event.type === 'agent/inbox/spliced'
    ? ((event.data as { inserted?: Array<{ id: string; content: unknown[] }> }).inserted ?? [])
    : [])
  const calls = { models: 0, prompt: 0, flush: 0, rearm: 0, selectModel: 0 }
  const modelSelections: Array<{ provider: string; model: string; reasoningEffort?: string }> = []
  const timeline: string[] = []
  const agent: {
    status: 'idle' | 'running'
    session: { header: { id: string }; events: typeof events; append(type: string, data: unknown): ReturnType<typeof inboxEvent> }
    inbox: {
      nextTurn: typeof pending
      nextStep: typeof pending
      remove(id: string): boolean
    }
    wakePending(): void
  } = {
    status: options.running === true ? 'running' as const : 'idle' as const,
    session: {
      header: { id: 's1', cwd: '/worktree/recovered' },
      events,
      append(type, data) {
        const appended = { type, seq: (events.at(-1)?.seq ?? -1) + 1, time: Date.now(), data }
        events.push(appended)
        return appended
      },
    },
    inbox: {
      nextTurn: pending,
      nextStep: [],
      remove(id: string) {
        const index = pending.findIndex(message => message.id === id)
        if (index < 0) return false
        pending.splice(index, 1)
        events.push({
          type: 'agent/inbox/spliced', seq: (events.at(-1)?.seq ?? -1) + 1, time: Date.now(),
          data: { target: 'next-turn', start: index, removedCount: 1, inserted: [] },
        })
        return true
      },
    },
    wakePending() {
      calls.rearm++
      agent.status = 'running'
    },
  }
  const attached = options.cold === true ? [] : [agent]
  const runtime: TaskAdmissionRuntime = {
    agents: { list: () => attached },
    sessions: { flush: async () => { calls.flush++; return true } },
    sessionPersistence: persistenceFrom(() => [agent.session]),
    apiProxy: {
      sessions: {
        models: async () => {
          calls.models++
          if (!attached.includes(agent)) attached.push(agent)
          return { result: { ok: true as const, value: {
            current: { provider: 'provider-a', model: 'model-a', reasoningEffort: 'low' },
          } } }
        },
        selectModel: async (input) => {
          calls.selectModel++
          modelSelections.push({
            provider: input.payload.provider, model: input.payload.model,
            ...input.payload.reasoningEffort === undefined ? {} : { reasoningEffort: input.payload.reasoningEffort },
          })
          return { result: { ok: true as const, value: {} } }
        },
        prompt: async (input) => {
          calls.prompt++
          expect(input.payload.mode).toBe('queue-durable')
          const message = {
            id: `message-${calls.prompt}`,
            content: input.payload.content,
          }
          timeline.push('stage')
          pending.push(message)
          events.push(inboxEvent((events.at(-1)?.seq ?? -1) + 1, message))
          // queue-durable owns the persistence barrier before it wakes the agent.
          timeline.push('flush')
          calls.flush++
          if (calls.prompt <= (options.failDurablePrompts ?? 0)) {
            const index = pending.findIndex(candidate => candidate.id === message.id)
            pending.splice(index, 1)
            events.push({
              type: 'agent/inbox/spliced', seq: (events.at(-1)?.seq ?? -1) + 1, time: Date.now(),
              data: { target: 'next-turn', start: index, removedCount: 1, inserted: [], outcome: 'canceled' },
            })
            return { result: { ok: false as const, error: { code: 'internal', message: 'durability failed' } } }
          }
          timeline.push('wake')
          agent.status = 'running'
          return { result: { ok: true as const, value: { accepted: true as const } } }
        },
      },
    },
    policyDefaults: { sandboxMode: 'workspace-write', approvalPolicy: 'ask' },
  }
  return { coordinator: new TaskAdmissionCoordinator(runtime), events, pending, calls, modelSelections, timeline, runtime }
}

function inboxEvent(seq: number, message = {
  id: 'message-seed',
  content: [{ type: 'text', text: request().prompt }],
}) {
  return {
    type: 'agent/inbox/spliced',
    seq,
    time: Date.now(),
    data: { target: 'next-turn', start: 0, inserted: [message] },
  }
}

function nextRequest(sessionId = 's1'): TaskAdmissionRequest {
  const nextRequestId = '88888888-8888-4888-8888-888888888888'
  const nextRunId = '99999999-9999-4999-8999-999999999999'
  const nextDigest = 'c'.repeat(64)
  const packet = {
    schemaVersion: 2, sessionId, runId: nextRunId,
    completionToken: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    requestId: nextRequestId, requestDigest: nextDigest,
    objective: 'next task', writerMode: 'read_only', executionReviewContract: 'execution-lease-v1',
  }
  return {
    schemaVersion: 1, sessionId, requestId: nextRequestId, requestDigest: nextDigest, runId: nextRunId,
    prompt: `next task\n\n<dsh-supervised-task>\n${JSON.stringify(packet)}\n</dsh-supervised-task>`,
    modelSelection: { provider: 'provider-b', model: 'model-b' },
  }
}

describe('blocking review presentation admission', () => {
  const reviewed = () => ({ ...request(), prompt: request().prompt.replace('"writerMode":"read_only"', '"writerMode":"read_only","supervisionMode":"reviewed"') })

  it.each(['code-preset', 'presentation-override'])('rejects reviewed %s before queueing or selecting a model', async kind => {
    const test = harness()
    if (kind === 'code-preset') test.runtime.agents.list()[0]!.session.header.agentPreset = 'code'
    else test.runtime.supportsBlockingReview = () => false
    await expect(test.coordinator.admit(reviewed())).rejects.toThrow(/requires Standard/)
    expect(test.calls).toMatchObject({ prompt: 0, selectModel: 0, rearm: 0, flush: 0 })
    await expect(test.coordinator.admit(request())).resolves.toMatchObject({ reconciled: false })
  })

  it('does not rearm a previously admitted reviewed PTC task after restart', async () => {
    const input = reviewed()
    const test = harness({ seed: [inboxEvent(0, { id: 'message-seed', content: [{ type: 'text', text: input.prompt }] })] })
    test.runtime.supportsBlockingReview = () => false
    await expect(test.coordinator.admit(input)).rejects.toThrow(/requires Standard/)
    expect(test.calls).toMatchObject({ prompt: 0, selectModel: 0, rearm: 0 })
    expect(test.pending).toHaveLength(1)
  })

  it('keeps a non-pending historical receipt reconcilable without restarting its work', async () => {
    const input = reviewed()
    const test = harness({ seed: [inboxEvent(0, { id: 'message-seed', content: [{ type: 'text', text: input.prompt }] })] })
    test.runtime.supportsBlockingReview = () => false
    test.pending.splice(0)
    await expect(test.coordinator.admit(input)).resolves.toMatchObject({ reconciled: true })
    expect(test.calls).toMatchObject({ prompt: 0, selectModel: 0, rearm: 0 })
  })
})

function terminalHandoffEvents(
  startSeq: number,
  options: { resultTime?: number; turn?: number; status?: 'completed' | 'blocked' | 'failed' } = {},
): Array<{ type: string; seq: number; time: number; data: unknown }> {
  const turn = options.turn ?? 1
  const resultTime = options.resultTime ?? Date.now()
  const handoff = {
    sessionId: 's1', runId: firstRunId,
    completionToken: '44444444-4444-4444-8444-444444444444',
    status: options.status ?? 'completed', stage: 'done', summary: 'terminal', files: [], verification: [],
  }
  return [
    { type: 'turn/start', seq: startSeq, time: resultTime - 2, data: { turn } },
    { type: 'tool/call', seq: startSeq + 1, time: resultTime - 1, data: {
      turn, step: 1, callId: `handoff-${String(turn)}`, name: 'supervisor_handoff', arguments: JSON.stringify(handoff),
    } },
    { type: 'tool/result', seq: startSeq + 2, time: resultTime, data: {
      turn, step: 1, message: { source: { callId: `handoff-${String(turn)}` }, content: [{
        type: 'tool-result', isError: false,
        content: [{ type: 'text', text: JSON.stringify({ accepted: true, handoff, artifacts: [] }) }],
      }] },
    } },
    { type: 'turn/end', seq: startSeq + 3, time: resultTime + 1, data: { turn, reason: { kind: 'completed' } } },
  ]
}

function persistenceFrom(
  sessions: () => Array<{
    header: { id: string; cwd?: string; parentSession?: string; seedLength?: number; createdAt?: number }
    events: ReadonlyArray<{ type: string; seq: number; time?: number; data: unknown }>
  }>,
): TaskAdmissionRuntime['sessionPersistence'] {
  return {
    listSnapshots: async () => sessions().map(session => ({ header: session.header, revision: 'test' })),
    inspect: async (id) => {
      const session = sessions().find(candidate => candidate.header.id === id)
      if (session === undefined) throw new Error(`missing test session ${id}`)
      return { meta: session.header, events: session.events }
    },
  }
}

function continuationRequest(
  capsule: Awaited<ReturnType<HostRecoveryCoordinator['capsule']>>,
  options: { mutateCapsule?: boolean } = {},
): TaskAdmissionRequest {
  const nextRequestId = '88888888-8888-4888-8888-888888888888'
  const nextRunId = '99999999-9999-4999-8999-999999999999'
  const nextDigest = 'c'.repeat(64)
  const recoveryCapsule = options.mutateCapsule === true
    ? { ...capsule, objective: 'fabricated durable evidence' }
    : capsule
  if (options.mutateCapsule === true) {
    let byteLength = 0
    for (let attempt = 0; attempt < 4; attempt++) {
      const next = Buffer.byteLength(JSON.stringify({ ...recoveryCapsule, byteLength }), 'utf8')
      if (next === byteLength) break
      byteLength = next
    }
    recoveryCapsule.byteLength = byteLength
  }
  const packet = {
    schemaVersion: 2,
    sessionId: 's1',
    runId: nextRunId,
    completionToken: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    requestId: nextRequestId,
    requestDigest: nextDigest,
    objective: 'continue exactly',
    executionReviewContract: 'execution-lease-v1',
    writerMode: 'read_only',
    parentRunId: firstRunId,
    recoveryCapsule,
  }
  return {
    schemaVersion: 1,
    sessionId: 's1',
    requestId: nextRequestId,
    requestDigest: nextDigest,
    runId: nextRunId,
    parentRunId: firstRunId,
    recoveryCapsule,
    prompt: `continue exactly\n\n<dsh-supervised-task>\n${JSON.stringify(packet)}\n</dsh-supervised-task>`,
    modelSelection: { provider: 'provider-b', model: 'model-b' },
  }
}

describe('Host task admission', () => {
  it('rejects a new reviewed packet without the execution contract before provider setup', async () => {
    const h = harness()
    const r = request()
    r.prompt = r.prompt.replace('"writerMode":"read_only"', '"writerMode":"read_only","supervisionMode":"reviewed"')
      .replace('"executionReviewContract":"execution-lease-v1",', '')
    await expect(h.coordinator.admit(r)).rejects.toThrow('executionReviewContract')
    expect(h.calls.selectModel).toBe(0); expect(h.calls.prompt).toBe(0)
  })

  it('persists an independent review only at the exact completed boundary and rejects later stale acceptance', async () => {
    const h = harness()
    const now = Date.now()
    h.events.push({ type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: request().prompt }] } })
    h.events.push(...terminalHandoffEvents(1, { resultTime: now + 20 }))
    let records = 0
    await h.coordinator.recordTerminalReview('s1', firstRunId, 4, async () => { records++ })
    expect(records).toBe(1)
    await expect(h.coordinator.recordTerminalReview('s1', firstRunId, 3, async () => { records++ })).rejects.toThrow('settled')
    h.events.push({ type: 'turn/end', seq: 5, time: now + 30, data: { turn: 2, reason: { kind: 'failed' } } })
    await expect(h.coordinator.recordTerminalReview('s1', firstRunId, 5, async () => { records++ })).rejects.toThrow('settled')
    expect(records).toBe(1)
  })

  it('later tool activity invalidates Host completion for both independent review and next admission', async () => {
    const h = harness()
    const now = Date.now()
    h.events.push({ type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: request().prompt }] } })
    const final = terminalHandoffEvents(1, { resultTime: now + 20 })
    h.events.push(...final.slice(0, -1),
      { type: 'tool/call', seq: 4, time: now + 22, data: { name: 'supervisor_progress', callId: 'late', arguments: '{}' } },
      { ...final.at(-1)!, seq: 5, time: now + 23 })
    let records = 0
    await expect(h.coordinator.recordTerminalReview('s1', firstRunId, 5, async () => { records++ })).rejects.toThrow('settled')
    await expect(h.coordinator.admit(nextRequest())).rejects.toMatchObject({ code: 'SESSION_BUSY' })
    expect(records).toBe(0); expect(h.calls.prompt).toBe(0); expect(h.calls.selectModel).toBe(0)
    h.events.push(...terminalHandoffEvents(6, { turn: 2, resultTime: now + 30 }))
    await h.coordinator.recordTerminalReview('s1', firstRunId, 9, async () => { records++ })
    expect(records).toBe(1)
  })

  it.each(['copied-root', 'child-packet'])('Host recovery refuses incomplete child despite %s text', async kind => {
    const h = harness()
    const now = Date.now()
    h.events.push({ type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: request().prompt }] } },
      { type: 'turn/start', seq: 1, time: now + 1, data: { turn: 1 } },
      { type: 'turn/end', seq: 2, time: now + 20, data: { turn: 1, reason: { kind: 'interrupted' } } })
    const root = h.runtime.agents.list()[0]!.session
    const text = kind === 'copied-root' ? request().prompt : request(secondRunId).prompt.replaceAll('s1', 'child')
    const child = { header: { id: 'child', parentSession: 's1' }, events: [
      { type: 'user/message', seq: 0, time: now + 2, data: { content: [{ type: 'text', text }] } },
      { type: 'turn/start', seq: 1, time: now + 3, data: { turn: 1 } },
    ] }
    h.runtime.sessionPersistence = persistenceFrom(() => [root, child])
    const recovery = new HostRecoveryCoordinator(h.runtime)
    await expect(recovery.capsule('s1', firstRunId)).rejects.toMatchObject({ code: 'SESSION_BUSY' })
    child.events.push({ type: 'turn/end', seq: 2, time: now + 21, data: { turn: 1, reason: { kind: 'completed' } } } as never)
    expect((await recovery.capsule('s1', firstRunId)).runTree.sessions.map(s => s.sessionId)).toContain('child')
    expect(h.calls.prompt).toBe(0); expect(h.calls.selectModel).toBe(0)
  })

  it('records review only against a current settled completed boundary, never a bare turn end', async () => {
    const h = harness({ seed: [inboxEvent(0)] })
    let records = 0
    h.events.push({ type: 'turn/end', seq: 1, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } })
    await expect(h.coordinator.recordTerminalReview('s1', firstRunId, 1, async () => { records++ })).rejects.toThrow('settled')
    expect(records).toBe(0)
  })

  it('serializes concurrent callers and returns one stable durable run id', async () => {
    const test = harness()
    const [first, second] = await Promise.all([
      test.coordinator.admit(request(firstRunId)),
      test.coordinator.admit(request(secondRunId)),
    ])

    expect(first).toMatchObject({ runId: firstRunId, reconciled: false })
    expect(second).toMatchObject({ runId: firstRunId, reconciled: true })
    expect(test.calls).toMatchObject({ prompt: 1, flush: 1 })
    expect(test.calls.selectModel).toBe(1)
    expect(test.events).toHaveLength(3)
    expect(test.events[0]).toMatchObject({ type: 'sandbox/mode', data: { mode: 'read-only' } })
    expect(test.events[1]).toMatchObject({ type: 'approval/policy', data: { policy: 'never' } })
    expect(test.timeline).toEqual(['stage', 'flush', 'wake'])
  })

  it('does not reconcile a canceled non-durable insertion and safely retries the same request', async () => {
    const test = harness({ failDurablePrompts: 1 })

    await expect(test.coordinator.admit(request())).rejects.toMatchObject({ code: 'PROMPT_REJECTED' })
    expect(test.timeline).toEqual(['stage', 'flush'])
    expect(test.pending).toHaveLength(0)
    expect(test.events.findLast(event => event.type === 'sandbox/mode'))
      .toMatchObject({ data: { mode: 'workspace-write' } })
    expect(test.events.findLast(event => event.type === 'approval/policy'))
      .toMatchObject({ data: { policy: 'ask' } })
    expect(test.modelSelections.slice(0, 2)).toEqual([
      { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' },
      { provider: 'provider-a', model: 'model-a', reasoningEffort: 'low' },
    ])

    await expect(test.coordinator.admit(request())).resolves.toMatchObject({
      requestId,
      runId: firstRunId,
      reconciled: false,
    })
    expect(test.calls).toMatchObject({ models: 2, prompt: 2, flush: 3, selectModel: 3 })
    expect(test.timeline).toEqual(['stage', 'flush', 'stage', 'flush', 'wake'])
    expect(test.pending).toHaveLength(1)
  })

  it('does not treat a bare turn end as completed supervised work', async () => {
    const test = harness({ seed: [inboxEvent(0)] })
    test.pending.splice(0)
    test.events.push(
      { type: 'turn/start', seq: 1, time: Date.now(), data: { turn: 1 } },
      { type: 'turn/end', seq: 2, time: Date.now() + 1, data: { turn: 1, reason: { kind: 'completed' } } },
    )

    await expect(test.coordinator.admit(nextRequest()))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'SESSION_BUSY' })
    expect(test.calls.prompt).toBe(0)
  })

  it('requires a fresh Root handoff after an affiliated child settles', async () => {
    const test = harness({ seed: [inboxEvent(0)] })
    test.pending.splice(0)
    const boundaryTime = test.events[0]!.time
    test.events.push(...terminalHandoffEvents(1, { resultTime: boundaryTime + 10 }))
    const child = {
      header: { id: 'child-1', parentSession: 's1' },
      events: [
        { type: 'user/message', seq: 0, time: boundaryTime + 5, data: { content: [{ type: 'text', text: 'delegated work' }] } },
        { type: 'turn/start', seq: 1, time: boundaryTime + 15, data: { turn: 1 } },
        { type: 'turn/end', seq: 2, time: boundaryTime + 20, data: { turn: 1, reason: { kind: 'completed' } } },
      ],
    }
    const root = test.runtime.agents.list()[0]!.session
    test.runtime.sessionPersistence = persistenceFrom(() => [root, child])

    await expect(test.coordinator.admit(nextRequest()))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'SESSION_BUSY' })

    test.events.push(...terminalHandoffEvents(5, { turn: 2, resultTime: boundaryTime + 30 }))
    await expect(test.coordinator.admit(nextRequest())).resolves.toMatchObject({ reconciled: false })
  })

  it('serializes writer admission across sessions in one Host worktree domain', async () => {
    const first = request()
    const secondRequestId = '55555555-5555-4555-8555-555555555555'
    const secondRun = '66666666-6666-4666-8666-666666666666'
    const secondPacket = {
      schemaVersion: 2, sessionId: 's2', runId: secondRun,
      completionToken: '77777777-7777-4777-8777-777777777777',
      requestId: secondRequestId, requestDigest: 'b'.repeat(64), objective: 'other writer', writerMode: 'writer', executionReviewContract: 'execution-lease-v1',
    }
    const second: TaskAdmissionRequest = {
      schemaVersion: 1, sessionId: 's2', requestId: secondRequestId, requestDigest: 'b'.repeat(64), runId: secondRun,
      prompt: `other writer\n\n<dsh-supervised-task>\n${JSON.stringify(secondPacket)}\n</dsh-supervised-task>`,
      modelSelection: { provider: 'provider-b', model: 'model-b' },
    }
    first.prompt = first.prompt.replace('"writerMode":"read_only"', '"writerMode":"writer"')
    const agents = [
      { id: 's1', cwd: '/work/tree/a', request: first, events: [] as ReturnType<typeof inboxEvent>[], status: 'idle' as 'idle' | 'running' },
      { id: 's2', cwd: '/work/tree/b', request: second, events: [] as ReturnType<typeof inboxEvent>[], status: 'idle' as 'idle' | 'running' },
    ]
    let prompts = 0
    let selections = 0
    const runtime: TaskAdmissionRuntime = {
      agents: {
        list: () => agents.map(entry => ({
          status: entry.status,
          session: {
            header: { id: entry.id, cwd: entry.cwd }, events: entry.events,
            append(type: string, data: unknown) {
              const appended = { type, seq: (entry.events.at(-1)?.seq ?? -1) + 1, time: Date.now(), data }
              entry.events.push(appended)
              return appended
            },
          },
          inbox: { nextTurn: [], nextStep: [], remove: () => false },
          wakePending: () => undefined,
        })),
      },
      sessions: { flush: async () => true },
      sessionPersistence: persistenceFrom(() => agents.map(entry => ({
        header: { id: entry.id, cwd: entry.cwd }, events: entry.events,
      }))),
      apiProxy: {
        sessions: {
          models: async () => ({ result: { ok: true as const, value: {
            current: { provider: 'provider-a', model: 'model-a' },
          } } }),
          selectModel: async () => { selections++; return { result: { ok: true as const, value: {} } } },
          prompt: async (input) => {
            prompts++
            const entry = agents.find(candidate => candidate.id === input.payload.sessionId)
            if (entry === undefined) throw new Error('missing test agent')
            entry.events.push(inboxEvent((entry.events.at(-1)?.seq ?? -1) + 1, {
              id: `message-${entry.id}`, content: input.payload.content,
            }))
            entry.status = 'running'
            return { result: { ok: true as const, value: { accepted: true as const } } }
          },
        },
      },
      policyDefaults: { sandboxMode: 'workspace-write', approvalPolicy: 'ask' },
    }
    const coordinator = new TaskAdmissionCoordinator(runtime, async () => '/work/tree', undefined, gitBaselines)

    const results = await Promise.allSettled([coordinator.admit(first), coordinator.admit(second)])

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason).toMatchObject<TaskAdmissionError>({ code: 'WRITER_CONFLICT' })
    expect(prompts).toBe(1)
    expect(selections).toBe(1)
    expect(agents.flatMap(entry => entry.events).filter(event => event.type === 'sandbox/mode'))
      .toHaveLength(1)
    expect(agents.flatMap(entry => entry.events).find(event => event.type === 'sandbox/mode'))
      .toMatchObject({ data: { mode: 'workspace-write' } })
    expect(agents.flatMap(entry => entry.events).some(event => event.type === 'approval/policy')).toBe(false)
  })

  it('keeps the root writer lease while an affiliated descendant is still running', async () => {
    const first = request()
    first.prompt = first.prompt.replace('"writerMode":"read_only"', '"writerMode":"writer"')
    const secondRequestId = '55555555-5555-4555-8555-555555555555'
    const secondRun = '66666666-6666-4666-8666-666666666666'
    const secondPacket = {
      schemaVersion: 2, sessionId: 's2', runId: secondRun,
      completionToken: '77777777-7777-4777-8777-777777777777',
      requestId: secondRequestId, requestDigest: 'b'.repeat(64), objective: 'second writer', writerMode: 'writer', executionReviewContract: 'execution-lease-v1',
    }
    const second: TaskAdmissionRequest = {
      schemaVersion: 1, sessionId: 's2', requestId: secondRequestId, requestDigest: 'b'.repeat(64), runId: secondRun,
      prompt: `second writer\n\n<dsh-supervised-task>\n${JSON.stringify(secondPacket)}\n</dsh-supervised-task>`,
      modelSelection: { provider: 'provider-b', model: 'model-b' },
    }
    const rootEvents: Array<{ type: string; seq: number; data: unknown }> = []
    const agents = [
      { status: 'idle' as 'idle' | 'running', session: { header: { id: 's1', cwd: '/worktree/a' }, events: rootEvents } },
      { status: 'idle' as 'idle' | 'running', session: { header: { id: 'child', parentSession: 's1' }, events: [] as typeof rootEvents } },
      { status: 'idle' as 'idle' | 'running', session: { header: { id: 's2', cwd: '/worktree/b' }, events: [] as typeof rootEvents } },
    ]
    const runtime: TaskAdmissionRuntime = {
      agents: { list: () => agents.map(agent => ({
        ...agent,
        session: {
          ...agent.session,
          append(type: string, data: unknown) {
            const appended = { type, seq: (agent.session.events.at(-1)?.seq ?? -1) + 1, time: Date.now(), data }
            agent.session.events.push(appended)
            return appended
          },
        },
        inbox: { nextTurn: [], nextStep: [], remove: () => false },
        wakePending: () => undefined,
      })) },
      sessions: { flush: async () => true },
      sessionPersistence: persistenceFrom(() => agents.map(agent => agent.session)),
      apiProxy: { sessions: {
        models: async () => ({ result: { ok: true as const, value: {
          current: { provider: 'provider-a', model: 'model-a' },
        } } }),
        selectModel: async () => ({ result: { ok: true as const, value: {} } }),
        prompt: async (input) => {
          rootEvents.push(inboxEvent(1, { id: 'root-task', content: input.payload.content }))
          return { result: { ok: true as const, value: { accepted: true as const } } }
        },
      } },
      policyDefaults: { sandboxMode: 'workspace-write', approvalPolicy: 'ask' },
    }
    const coordinator = new TaskAdmissionCoordinator(runtime, async () => '/worktree', undefined, gitBaselines)
    await coordinator.admit(first)
    rootEvents.push({ type: 'turn/end', seq: 2, data: { turn: 1 } })
    agents[1]!.status = 'running'

    await expect(coordinator.admit(second)).rejects.toMatchObject({ code: 'WRITER_CONFLICT' })
  })

  it('rejects a new read-only run on a root whose previous descendant is still active', async () => {
    const first = request()
    first.prompt = first.prompt.replace('"writerMode":"read_only"', '"writerMode":"writer"')
    const nextRequestId = '88888888-8888-4888-8888-888888888888'
    const nextRun = '99999999-9999-4999-8999-999999999999'
    const nextPacket = {
      schemaVersion: 2, sessionId: 's1', runId: nextRun,
      completionToken: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      requestId: nextRequestId, requestDigest: 'c'.repeat(64), objective: 'overlapping read', writerMode: 'read_only',
    }
    const next: TaskAdmissionRequest = {
      schemaVersion: 1, sessionId: 's1', requestId: nextRequestId, requestDigest: 'c'.repeat(64), runId: nextRun,
      prompt: `overlapping read\n\n<dsh-supervised-task>\n${JSON.stringify(nextPacket)}\n</dsh-supervised-task>`,
      modelSelection: { provider: 'provider-b', model: 'model-b' },
    }
    const rootEvents: Array<{ type: string; seq: number; data: unknown }> = []
    const agents = [
      { status: 'idle' as 'idle' | 'running', session: { header: { id: 's1', cwd: '/worktree/a' }, events: rootEvents } },
      { status: 'idle' as 'idle' | 'running', session: { header: { id: 'child', parentSession: 's1' }, events: [] as typeof rootEvents } },
    ]
    let prompts = 0
    const runtime: TaskAdmissionRuntime = {
      agents: { list: () => agents.map(agent => ({
        ...agent,
        session: {
          ...agent.session,
          append(type: string, data: unknown) {
            const appended = { type, seq: (agent.session.events.at(-1)?.seq ?? -1) + 1, time: Date.now(), data }
            agent.session.events.push(appended)
            return appended
          },
        },
        inbox: { nextTurn: [], nextStep: [], remove: () => false },
        wakePending: () => undefined,
      })) },
      sessions: { flush: async () => true },
      sessionPersistence: persistenceFrom(() => agents.map(agent => agent.session)),
      apiProxy: { sessions: {
        models: async () => ({ result: { ok: true as const, value: {
          current: { provider: 'provider-a', model: 'model-a' },
        } } }),
        selectModel: async () => ({ result: { ok: true as const, value: {} } }),
        prompt: async (input) => {
          prompts++
          rootEvents.push(inboxEvent(rootEvents.length + 1, { id: `root-task-${prompts}`, content: input.payload.content }))
          return { result: { ok: true as const, value: { accepted: true as const } } }
        },
      } },
      policyDefaults: { sandboxMode: 'workspace-write', approvalPolicy: 'ask' },
    }
    const coordinator = new TaskAdmissionCoordinator(runtime, async () => '/worktree', undefined, gitBaselines)
    await coordinator.admit(first)
    rootEvents.push({ type: 'turn/end', seq: rootEvents.length + 1, data: { turn: 1 } })
    agents[1]!.status = 'running'

    await expect(coordinator.admit(next)).rejects.toMatchObject({ code: 'SESSION_BUSY' })
    expect(prompts).toBe(1)
  })

  it('rejects reuse of a durable request id with a different digest', async () => {
    const test = harness()
    await test.coordinator.admit(request())
    await expect(test.coordinator.admit(request(secondRunId, 'b'.repeat(64))))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'REQUEST_ID_CONFLICT' })
    expect(test.calls.prompt).toBe(1)
  })

  it('requires and atomically revalidates the exact Host recovery capsule', async () => {
    const test = harness({ seed: [inboxEvent(0)] })
    test.pending.splice(0)
    test.events.push(
      { type: 'turn/start', seq: 1, time: Date.now(), data: { turn: 1 } },
      { type: 'turn/end', seq: 2, time: Date.now(), data: { turn: 1, reason: { kind: 'interrupted' } } },
    )
    const recovery = new HostRecoveryCoordinator(test.runtime)
    const capsule = await recovery.capsule('s1', firstRunId)
    expect(recoveryCapsuleSchema.safeParse(capsule).success).toBe(true)
    let recoveryHandler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const disposeRecovery = registerRecoveryCapsuleRoute({
      register(route) { recoveryHandler = route.handler; return () => undefined },
    }, recovery)
    const recoveryReq = Readable.from([JSON.stringify({
      type: 'client-request', rpcId: 'recover-1', method: 'dsh-gate.recovery-capsule',
      payload: { schemaVersion: 1, sessionId: 's1', parentRunId: firstRunId },
    })]) as IncomingMessage
    recoveryReq.method = 'POST'
    let recoveryBody = ''
    const recoveryRes = {
      destroyed: false,
      writeHead() { return this },
      end(chunk?: string) { recoveryBody += chunk ?? ''; return this },
    } as unknown as ServerResponse
    await recoveryHandler?.(recoveryReq, recoveryRes)
    disposeRecovery()
    expect(RECOVERY_CAPSULE_PATH).toBe('/api/dsh-gate.recovery-capsule')
    expect(JSON.parse(recoveryBody)).toMatchObject({
      type: 'server-response', rpcId: 'recover-1',
      result: { ok: true, value: { parentRunId: firstRunId, runTree: { coverage: 'complete' } } },
    })
    const ordinaryPacket = {
      schemaVersion: 2, sessionId: 's1', runId: secondRunId,
      completionToken: '77777777-7777-4777-8777-777777777777',
      requestId: '55555555-5555-4555-8555-555555555555', requestDigest: 'b'.repeat(64),
      objective: 'skip recovery', writerMode: 'read_only',
    }
    const ordinary: TaskAdmissionRequest = {
      schemaVersion: 1, sessionId: 's1', runId: secondRunId,
      requestId: ordinaryPacket.requestId, requestDigest: ordinaryPacket.requestDigest,
      prompt: `skip recovery\n\n<dsh-supervised-task>\n${JSON.stringify(ordinaryPacket)}\n</dsh-supervised-task>`,
      modelSelection: { provider: 'provider-b', model: 'model-b' },
    }

    await expect(test.coordinator.admit(ordinary))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'BAD_REQUEST' })
    await expect(test.coordinator.admit(continuationRequest(capsule, { mutateCapsule: true })))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'BAD_REQUEST' })
    expect(test.calls.prompt).toBe(0)

    const receipt = await test.coordinator.admit(continuationRequest(capsule))
    expect(receipt).toMatchObject({ runId: '99999999-9999-4999-8999-999999999999', reconciled: false })
    expect(test.calls.prompt).toBe(1)
  })

  it('resumes a cold persisted Root before exact writer continuation admission', async () => {
    const test = harness({ cold: true, seed: [inboxEvent(0)] })
    test.pending.splice(0)
    test.events.push(
      { type: 'agent/inbox/spliced', seq: 1, time: Date.now(), data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { type: 'turn/start', seq: 2, time: Date.now(), data: { turn: 1 } },
      { type: 'turn/end', seq: 3, time: Date.now(), data: { turn: 1, reason: { kind: 'interrupted' } } },
    )
    const capsule = await new HostRecoveryCoordinator(test.runtime).capsule('s1', firstRunId)
    const continuation = continuationRequest(capsule)
    continuation.prompt = continuation.prompt.replace('"writerMode":"read_only"', '"writerMode":"writer"')
    const coordinator = new TaskAdmissionCoordinator(test.runtime, async cwd => cwd, undefined, gitBaselines)

    const receipt = await coordinator.admit(continuation)

    expect(receipt).toMatchObject({ runId: '99999999-9999-4999-8999-999999999999', reconciled: false })
    expect(test.calls).toMatchObject({ models: 2, prompt: 1, selectModel: 1 })
  })

  it('fails closed when the native cold-session resolver cannot resume the Root', async () => {
    const test = harness({ cold: true })
    test.runtime.apiProxy.sessions.models = async () => ({
      result: { ok: false as const, error: { code: 'internal', message: 'resume storage offline' } },
    })

    await expect(test.coordinator.admit(request()))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'DURABILITY_UNAVAILABLE' })
    expect(test.calls.prompt).toBe(0)
    expect(test.calls.selectModel).toBe(0)
  })

  it('blocks a writer owned by a cold persisted Root in the same worktree', async () => {
    const writer = request()
    writer.prompt = writer.prompt.replace('"writerMode":"read_only"', '"writerMode":"writer"')
    const targetEvents: Array<{ type: string; seq: number; time?: number; data: unknown }> = []
    const targetSession = {
      header: { id: 's1', cwd: '/worktree/target' },
      events: targetEvents,
      append(type: string, data: unknown) {
        const appended = { type, seq: (targetEvents.at(-1)?.seq ?? -1) + 1, time: Date.now(), data }
        targetEvents.push(appended)
        return appended
      },
    }
    const coldPacket = request()
    coldPacket.prompt = coldPacket.prompt.replace('"writerMode":"read_only"', '"writerMode":"writer"')
      .replaceAll('s1', 'cold-root')
    const coldEvents = [
      { type: 'user/message', seq: 0, time: 1, data: { content: [{ type: 'text', text: coldPacket.prompt }] } },
      { type: 'turn/start', seq: 1, time: 2, data: { turn: 1 } },
    ]
    const runtime: TaskAdmissionRuntime = {
      agents: { list: () => [{
        status: 'idle', session: targetSession,
        inbox: { nextTurn: [], nextStep: [], remove: () => false }, wakePending: () => undefined,
      }] },
      sessions: { flush: async () => true },
      sessionPersistence: {
        listSnapshots: async () => [
          { header: targetSession.header, revision: 'target' },
          { header: { id: 'cold-root', cwd: '/worktree/cold' }, revision: 'cold' },
        ],
        inspect: async (id) => id === 'cold-root'
          ? { meta: { id: 'cold-root', cwd: '/worktree/cold' }, events: coldEvents }
          : { meta: targetSession.header, events: targetEvents },
      },
      apiProxy: { sessions: {
        selectModel: async () => ({ result: { ok: true as const, value: {} } }),
        prompt: async () => ({ result: { ok: true as const, value: { accepted: true as const } } }),
      } },
    }
    const coordinator = new TaskAdmissionCoordinator(runtime, async () => '/same-worktree', undefined, gitBaselines)
    await expect(coordinator.admit(writer))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'WRITER_CONFLICT' })
  })

  it('fails closed when durable session enumeration is unavailable', async () => {
    const test = harness()
    test.runtime.sessionPersistence.listSnapshots = async () => { throw new Error('storage offline') }
    await expect(test.coordinator.admit(request()))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'DURABILITY_UNAVAILABLE' })
    expect(test.calls.prompt).toBe(0)
  })

  it('rejects an embedded task packet addressed to another session', async () => {
    const test = harness()
    const mismatched = request()
    mismatched.prompt = mismatched.prompt.replace('"sessionId":"s1"', '"sessionId":"s2"')

    await expect(test.coordinator.admit(mismatched))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'BAD_REQUEST' })
    expect(test.calls.prompt).toBe(0)
  })

  it('does not queue a new supervised task into a busy session', async () => {
    const test = harness({ running: true })
    await expect(test.coordinator.admit(request()))
      .rejects.toMatchObject<TaskAdmissionError>({ code: 'SESSION_BUSY' })
    expect(test.calls.prompt).toBe(0)
  })

  it('recovers the original receipt from a durable inbox after Host restart', async () => {
    const test = harness({ seed: [inboxEvent(0)] })
    const receipt = await test.coordinator.admit(request(secondRunId))

    expect(receipt).toMatchObject({ runId: firstRunId, reconciled: true })
    expect(test.calls).toMatchObject({ prompt: 0, rearm: 1, flush: 0 })
    expect(test.pending).toHaveLength(1)
    expect(test.pending[0]?.id).toBe('message-seed')
  })

  it('serves the standard DSH request envelope over the Host HTTP boundary', async () => {
    const test = harness()
    let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | undefined
    const dispose = registerTaskAdmissionRoute({
      register(route) {
        handler = route.handler
        return () => undefined
      },
    }, test.coordinator)
    const body = JSON.stringify({
      type: 'client-request',
      rpcId: requestId,
      method: 'dsh-gate.admit',
      payload: request(),
    })
    const req = Readable.from([body]) as IncomingMessage
    req.method = 'POST'
    let status = 0
    let responseBody = ''
    const res = {
      destroyed: false,
      writeHead(code: number) { status = code; return this },
      end(chunk?: string) { responseBody += chunk ?? ''; return this },
    } as unknown as ServerResponse

    await handler?.(req, res)
    dispose()

    expect(TASK_ADMISSION_PATH).toBe('/api/dsh-gate.admit')
    expect(status).toBe(200)
    expect(JSON.parse(responseBody)).toMatchObject({
      type: 'server-response',
      rpcId: requestId,
      result: { ok: true, value: { runId: firstRunId, reconciled: false } },
    })
    expect(test.calls).toMatchObject({ prompt: 1, flush: 1 })
  })
})

it.each(['later-bare-turn', 'failed-handoff-turn'])('Host refuses terminal evidence after %s', async kind => {
  const h = harness()
  const now = Date.now()
  h.events.push({ type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: request().prompt }] } })
  const terminal = terminalHandoffEvents(1, { resultTime: now + 20 })
  if (kind === 'failed-handoff-turn') terminal[3]!.data = { turn: 1, reason: { kind: 'error', error: { message: 'Synthetic worker error.', code: 'UNKNOWN' } } }
  h.events.push(...terminal)
  if (kind === 'later-bare-turn') h.events.push(
    { type: 'turn/start', seq: 5, time: now + 30, data: { turn: 2 } },
    { type: 'turn/end', seq: 6, time: now + 31, data: { turn: 2, reason: { kind: 'completed' } } })
  const { deriveObservation } = await import('../../mcp-server/src/fold.js')
  const observed = deriveObservation({ hostInstanceId: 'fixture', events: h.events, workerState: 'IDLE' } as never)
  expect(observed.status).toBe('FAILED')
  if (kind === 'failed-handoff-turn') {
    let accepted = false
    await expect(h.coordinator.recordTerminalReview('s1', firstRunId, 4, async () => { accepted = true })).rejects.toThrow('settled')
    expect(accepted).toBe(false)
  }
  await expect(h.coordinator.admit(nextRequest())).rejects.toMatchObject({ code: 'SESSION_BUSY' })
  expect(h.calls.prompt).toBe(0)
})

function controlHarness() {
  const h = harness()
  const now = Date.now()
  h.events.push({ type: 'user/message', seq: 0, time: now, data: { content: [{ type: 'text', text: request().prompt }] } }, ...terminalHandoffEvents(1, { resultTime: now + 20 }))
  const prompt = h.runtime.apiProxy.sessions.prompt
  const calls: string[] = []
  h.runtime.apiProxy.sessions.prompt = async input => {
    if (input.payload.mode === 'steer') { calls.push('steer'); return { result: { ok: true, value: { accepted: true } } } }
    return prompt(input)
  }
  h.runtime.apiProxy.sessions.cancel = async () => { calls.push('cancel'); return { result: { ok: true, value: { accepted: true } } } }
  return { ...h, controlCalls: calls }
}
const controlCommand = (action: 'steer' | 'cancel', runId = firstRunId) => ({ schemaVersion: 1 as const, sessionId: 's1', runId,
  ...action === 'steer' ? { action, message: 'Correct this run only.' } : { action } })
const barrier = () => { let release!: () => void; const promise = new Promise<void>(r => { release = r }); return { promise, release } }

it.each(['steer', 'cancel'] as const)('Host %s rejects an old run after admission and never calls the native operation', async action => {
  const h = controlHarness()
  await h.coordinator.admit(nextRequest())
  await expect(h.coordinator.controlRun(controlCommand(action))).rejects.toMatchObject({ code: 'STALE_RUN' })
  expect(h.controlCalls).toEqual([])
  expect(await h.coordinator.controlRun(controlCommand(action, nextRequest().runId))).toMatchObject({ accepted: true, action, runId: nextRequest().runId })
  expect(h.controlCalls).toEqual([action])
})

it.each(['steer', 'cancel'] as const)('Host %s keeps new admission outside its native async operation', async action => {
  const h = controlHarness(); const entered = barrier(); const release = barrier()
  const effect = async () => { entered.release(); await release.promise; h.controlCalls.push(action); return { result: { ok: true as const, value: { accepted: true as const } } } }
  if (action === 'steer') {
    const prompt = h.runtime.apiProxy.sessions.prompt
    h.runtime.apiProxy.sessions.prompt = input => input.payload.mode === 'steer' ? effect() : prompt(input)
  } else h.runtime.apiProxy.sessions.cancel = effect
  const control = h.coordinator.controlRun(controlCommand(action)); await entered.promise
  let admitted = false
  const admission = h.coordinator.admit(nextRequest()).then(value => { admitted = true; return value })
  try {
    await new Promise(r => setTimeout(r, 10))
    expect(admitted).toBe(false); expect(h.calls.selectModel).toBe(0)
  } finally { release.release() }
  expect(await control).toMatchObject({ accepted: true, runId: firstRunId })
  expect(await admission).toMatchObject({ runId: nextRequest().runId })
})

it.each(['steer', 'cancel'] as const)('Host %s queued behind admission checks identity after acquiring the lock', async action => {
  const h = controlHarness(); const entered = barrier(); const release = barrier()
  const prompt = h.runtime.apiProxy.sessions.prompt
  h.runtime.apiProxy.sessions.prompt = async input => {
    if (input.payload.mode === 'queue-durable') { entered.release(); await release.promise }
    return prompt(input)
  }
  const admission = h.coordinator.admit(nextRequest()); await entered.promise
  const control = h.coordinator.controlRun(controlCommand(action)).then(value => ({ value }), error => ({ error }))
  release.release(); await admission
  expect(await control).toMatchObject({ error: { code: 'STALE_RUN' } })
  expect(h.controlCalls).toEqual([])
})

it('run control rejects child ownership and unavailable native cancellation', async () => {
  const h = controlHarness()
  h.runtime.agents.list()[0]!.session.header.parentSession = 'owner'
  await expect(h.coordinator.controlRun(controlCommand('steer'))).rejects.toMatchObject({ code: 'STALE_RUN' })
  delete h.runtime.agents.list()[0]!.session.header.parentSession
  delete h.runtime.apiProxy.sessions.cancel
  await expect(h.coordinator.controlRun(controlCommand('cancel'))).rejects.toMatchObject({ code: 'CONTROL_REJECTED' })
  expect(h.controlCalls).toEqual([])
})

it('serializes reviewed plan corrections and rejects a pending or stale base revision', async () => {
  const h = harness({ running: true })
  const text = request().prompt.replace('"writerMode":"read_only"', '"writerMode":"read_only","supervisionMode":"reviewed"')
  h.events.push({ type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text }] } })
  h.runtime.apiProxy.sessions.prompt = async input => {
    h.pending.push({ id: 'plan', content: input.payload.content })
    return { result: { ok: true, value: { accepted: true } } }
  }
  const command = { schemaVersion: 1, sessionId: 's1', runId: firstRunId, action: 'steer', message: 'Check resume.',
    planUpdate: { baseRevision: 0, nextStep: 'Replay fixture.' } } as const
  const outcomes = await Promise.allSettled([h.coordinator.controlRun(command), h.coordinator.controlRun(command)])
  expect(outcomes.map(x => x.status)).toEqual(['fulfilled', 'rejected'])
  expect(h.pending).toHaveLength(1)
  h.events.push({ type: 'user/message', seq: 2, time: 2, data: h.pending.shift()! })
  await expect(h.coordinator.controlRun(command)).rejects.toMatchObject({ code: 'CONTROL_REJECTED' })
  await expect(h.coordinator.controlRun({ ...command, planUpdate: { ...command.planUpdate, baseRevision: 1 } })).resolves.toMatchObject({ accepted: true })
  await expect(h.coordinator.controlRun({ ...command, message: '<dsh-supervised-task>' })).rejects.toThrow()
})

it('refuses a different outer route or an inconsistent child cap before prompt or model selection', async()=>{
  const test=harness()
  const modelPlan={version:1,profile:'economy',maxChildren:0,provider:'deepseek-official',root:{model:'deepseek-v4-flash',effort:'low'}}
  const withPlan=(maxDirectChildren:number)=>({...request(),prompt:request().prompt.replace('{"schemaVersion":2',
    '{"schemaVersion":2,"supervisionMode":"reviewed","modelPlan":'+JSON.stringify(modelPlan)+',"authority":{"maxDirectChildren":'+maxDirectChildren+'}')})
  await expect(test.coordinator.admit(withPlan(0))).rejects.toThrow(/model plan/)
  const modelSelection={...request().modelSelection,reasoningEffort:'low'}
  await expect(test.coordinator.admit({...withPlan(2),modelSelection})).rejects.toThrow(/model plan/)
  expect(test.calls).toMatchObject({prompt:0,selectModel:0})
  await expect(test.coordinator.admit({...withPlan(0),modelSelection})).resolves.toMatchObject({reconciled:false})
})
