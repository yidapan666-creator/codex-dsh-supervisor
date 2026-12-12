import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { installTokenBudgetGuards, installFinalProviderAuthority, liveTokenBudgetState, tokenBudgetStateForRun,
  MemoryBudgetReservationLedger, FileBudgetReservationLedger } from '../src/index.js'
import { ExecutionAuthority, MemoryExecutionStore } from '../src/execution-authority.js'
import type { DispatchRequest } from '../src/provider-dispatch.js'

const runId = '11111111-1111-4111-8111-111111111111'
const nextRun = '22222222-2222-4222-8222-222222222222'
const packet = (id = runId, reviewed = false) => ({ content: [{ type: 'text', text: `<dsh-supervised-task>${JSON.stringify({
  schemaVersion: 2, sessionId: 'root', runId: id, completionToken: runId, objective: 'budget fixture', writerMode: 'writer', budget: { maxTokens: 150 },
  ...reviewed ? { supervisionMode: 'reviewed', executionReviewContract: 'execution-lease-v1', allowedScope: ['.'] } : {},
})}</dsh-supervised-task>` }] })
const barrier = () => { let release!: () => void; const promise = new Promise<void>(r => { release = r }); return { promise, release } }
const collect = async (stream: AsyncIterable<unknown>) => { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return chunks }
const usageChunk = (inputTokens = 10, outputTokens = 20) => ({ type: 'usage', usage: { inputTokens, outputTokens } })
function* completeUsage(inputTokens = 10, outputTokens = 20) { yield usageChunk(inputTokens, outputTokens); yield { type: 'finish', reason: { kind: 'stop' } } }
const request = (purpose = 'compaction'): DispatchRequest => ({ provider: 'synthetic', model: 'fixture', sessionId: 'root', purpose, messages: [], maxTokens: 200 })

function fixture(reviewed = false, ledger = new MemoryBudgetReservationLedger()) {
  const hooks = new Map<string, (...args: any[]) => any>()
  const root = { header: { id: 'root' }, events: [] as Array<{ type: string; seq: number; time: number; data: any }>,
    append(type: string, data: unknown) { this.events.push({ type, data, seq: this.events.length, time: this.events.length }) },
  }
  root.append('user/message', packet(runId, reviewed))
  const cancelled: string[] = []
  const agent = { session: root, cancel: ({ reason }: { reason: string }) => { cancelled.push(reason) } }
  const runtime = { sessions: { list: () => [root], flush: async () => true }, agents: { list: () => [agent] },
    tokenMeter: { measure: () => ({ totalTokens: 10 }), estimateMessage: () => 5 },
    sessionPersistence: { listSnapshots: async () => [{ header: root.header, revision: String(root.events.length) }], inspect: async () => ({ meta: root.header, events: root.events }) },
    on(name: string, fn: (...args: any[]) => any) { hooks.set(name, fn) },
  }
  const guard = installTokenBudgetGuards(runtime as never, { reservationLedger: ledger })
  return { runtime, root, agent, hooks, guard, ledger, cancelled,
    state: () => liveTokenBudgetState([root], 'root', runId, 150),
    run: (stream: (options?: DispatchRequest) => AsyncIterable<unknown>, req = request()) => collect(guard(req, stream, true)),
  }
}

describe('auxiliary calls share the durable run-tree budget', () => {
  it('counts historical native compaction usage in both live and durable projections', async () => {
    const h = fixture()
    h.root.append('assistant/message', { turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 10 } })
    h.root.append('compaction/summary', { compactionId: 'c1', usage: { inputTokens: 1000, outputTokens: 100 } })
    expect(h.state()).toMatchObject({ usedTokens: 1120, status: 'OVERSHOT' })
    expect(await tokenBudgetStateForRun(h.runtime as never, { schemaVersion: 1, sessionId: 'root', runId })).toMatchObject({ usedTokens: 1120, status: 'OVERSHOT' })
  })
  it('persists allowance before provider entry, caps output, and deduplicates native summary usage', async () => {
    const h = fixture(); h.root.append('compaction/start', { compactionId: 'c1', turn: 1 })
    await h.run(async function* (options) {
      expect((await h.ledger.list('root', runId))[0]).toMatchObject({ inputTokens: 10, outputTokens: 140 })
      expect(h.root.events.at(-1)?.type).toBe('dsh-gate/aux-request')
      expect(options?.maxTokens).toBe(140)
      yield* completeUsage()
    }, Object.freeze(request()))
    h.root.append('compaction/summary', { compactionId: 'c1', usage: { inputTokens: 10, outputTokens: 20 } })
    expect(h.state().usedTokens).toBe(30)
    expect(await h.ledger.list('root', runId)).toEqual([])
    expect(h.root.events.find(e => e.type === 'dsh-gate/aux-request')?.data).not.toHaveProperty('messages')
  })
  it('prevents concurrent auxiliary calls from spending the same allowance', async () => {
    const h = fixture(); const entered = barrier(); const release = barrier(); let calls = 0
    const first = h.run(async function* () { calls++; entered.release(); await release.promise; yield* completeUsage() })
    await entered.promise
    await expect(h.run(async function* () { calls++; yield* completeUsage() }, request('session-title'))).rejects.toThrow('token-budget-request-rejected')
    expect(calls).toBe(1); release.release(); await first
  })
  it('rejects nested compaction rather than waiting on its parent agent request', async () => {
    const h = fixture(); const assembly = { sections: [], tools: [], contexts: [], variables: {} }
    await h.hooks.get('system-prompt/assemble')!(assembly, { agent: h.agent }, async () => assembly)
    await h.hooks.get('agent/request')!({ agent: h.agent, turn: 1, step: 1, signal: new AbortController().signal }, async () => ({ provider: 'synthetic', model: 'fixture' }))
    let calls = 0
    await expect(h.run(async function* () { calls++; yield* completeUsage() })).rejects.toThrow('token-budget-request-rejected')
    expect(calls).toBe(0)
  })
  it.each(['missing', 'interrupted'] as const)('retains %s usage reservations across restart and ordinary turn end', async kind => {
    const h = fixture()
    const result = h.run(async function* () { if (kind === 'interrupted') { yield* completeUsage(); throw new Error('transport') } })
    await expect(result).rejects.toThrow('accounting-failed')
    h.root.append('turn/end', { turn: 1 })
    h.hooks.get('session/event')!(h.root, h.root.events.at(-1))
    await new Promise(r => setTimeout(r, 0))
    const restarted = installTokenBudgetGuards(h.runtime as never, { reservationLedger: h.ledger })
    await expect(collect(restarted(request(), async function* () { throw new Error('must not dispatch') }, true))).rejects.toThrow('token-budget-request-rejected')
    expect(await h.ledger.list('root', runId)).toHaveLength(1)
  })
  it.each(['missing-finish', 'error-finish'])('retains partial usage on %s rather than settling an incomplete stream', async kind => {
    const h = fixture()
    await expect(h.run(async function* () {
      yield usageChunk()
      if (kind === 'error-finish') yield { type: 'finish', reason: { kind: 'error' } }
    })).rejects.toThrow('accounting-failed')
    expect(await h.ledger.list('root', runId)).toHaveLength(1)
    expect(h.root.events.findLast(e => e.type === 'dsh-gate/aux-usage')?.data.settled).toBe(false)
  })
  it('fails closed on failed pre-dispatch persistence and releases the unused reservation', async () => {
    const h = fixture(); h.runtime.sessions.flush = async () => false; let calls = 0
    await expect(h.run(async function* () { calls++ })).rejects.toThrow('accounting-failed')
    expect(calls).toBe(0); expect(await h.ledger.list('root', runId)).toEqual([])
  })
  it('retains the charge if the final usage checkpoint cannot persist', async () => {
    const h = fixture(); let flushes = 0; h.runtime.sessions.flush = async () => ++flushes < 3
    await expect(h.run(async function* () { yield* completeUsage() })).rejects.toThrow('accounting-failed')
    expect(h.cancelled.at(-1)).toContain('accounting-failed')
    expect(await h.ledger.list('root', runId)).toHaveLength(1)
  })
  it('distinguishes next-input rejection from a later provider overshoot', async () => {
    const h = fixture(); h.runtime.tokenMeter.measure = () => ({ totalTokens: 150 }); let calls = 0
    await expect(h.run(async function* () { calls++ })).rejects.toThrow('request-rejected')
    expect(calls).toBe(0); expect(h.state().status).toBe('ACTIVE')
    h.runtime.tokenMeter.measure = () => ({ totalTokens: 10 })
    await h.run(async function* () { yield* completeUsage(180, 20) })
    expect(h.state()).toMatchObject({ status: 'OVERSHOT', usedTokens: 200 })
    await expect(h.run(async function* () { calls++ })).rejects.toThrow('budget-exhausted')
    expect(calls).toBe(0)
  })
  it('keeps late title usage out of a successor run', async () => {
    const h = fixture()
    await h.run(async function* () { h.root.append('user/message', packet(nextRun)); yield* completeUsage() }, request('session-title'))
    expect(liveTokenBudgetState([h.root], 'root', nextRun, 150).usedTokens).toBe(0)
  })
  it('shares the same allowance with an affiliated child', async () => {
    const h = fixture(); const entered = barrier(); const release = barrier()
    const child = { header: { id: 'child', parentSession: 'root' }, events: [{ type: 'user/message', seq: 0, time: 1, data: { content: [{ type: 'text', text: 'child task' }] } }], append() {} }
    const runtime = { ...h.runtime, sessions: { ...h.runtime.sessions, list: () => [h.root, child] } }
    const guard = installTokenBudgetGuards(runtime as never, { reservationLedger: h.ledger })
    const pending = collect(guard(request(), async function* () { entered.release(); await release.promise; yield* completeUsage() }, true))
    await entered.promise
    await expect(collect(guard({ ...request(), sessionId: 'child' }, async function* () { throw new Error('must not dispatch') }, true))).rejects.toThrow('request-rejected')
    release.release(); await pending
  })
  it('keeps distinct retries under one compaction separate, while ignoring its summary copy', async () => {
    const h = fixture(); h.root.append('compaction/start', { compactionId: 'c1', turn: 1 })
    await h.run(async function* () { yield* completeUsage() })
    await h.run(async function* () { yield* completeUsage() })
    h.root.append('compaction/summary', { compactionId: 'c1', usage: { inputTokens: 10, outputTokens: 20 } })
    expect(h.state().usedTokens).toBe(60)
  })
  it('bounds historical run usage while keeping explicitly attributed late auxiliary usage', async () => {
    const h = fixture()
    h.root.append('assistant/message', { turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 10 } })
    h.root.append('user/message', packet(nextRun))
    h.root.append('assistant/message', { turn: 2, step: 1, usage: { inputTokens: 20, outputTokens: 20 } })
    h.root.append('dsh-gate/aux-usage', { runId, requestId: 'late', usage: { inputTokens: 10, outputTokens: 20 } })
    expect(h.state().usedTokens).toBe(50)
    expect(liveTokenBudgetState([h.root], 'root', nextRun, 150).usedTokens).toBe(40)
  })
  it('does not wait forever on an orphan auxiliary reservation when an agent resumes', async () => {
    const h = fixture()
    await expect(h.run(async function* () {})).rejects.toThrow('accounting-failed')
    const assembly = { sections: [], tools: [], contexts: [], variables: {} }
    installTokenBudgetGuards(h.runtime as never, { reservationLedger: h.ledger })
    await h.hooks.get('system-prompt/assemble')!(assembly, { agent: h.agent }, async () => assembly)
    await h.hooks.get('agent/request')!({ agent: h.agent, turn: 2, step: 1, signal: new AbortController().signal }, async () => ({ provider: 'synthetic', model: 'fixture' }))
    expect(h.cancelled.at(-1)).toContain('Unsettled auxiliary provider usage requires reconciliation')
    expect(await h.ledger.list('root', runId)).toHaveLength(1)
  })
  it('round-trips auxiliary identity through the file ledger without colliding with agent turn/step', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-aux-ledger-'))
    try {
      const ledger = new FileBudgetReservationLedger(dir)
      const entry = { schemaVersion: 1 as const, rootSessionId: 'root', runId, requestSessionId: 'root', turn: 1, step: 1, inputTokens: 10, outputTokens: 20, createdAt: 1 }
      await ledger.reserve(entry); await ledger.reserve({ ...entry, auxiliaryId: runId })
      expect(await new FileBudgetReservationLedger(dir).list('root', runId)).toHaveLength(2)
      await ledger.settle({ ...entry, auxiliaryId: runId }); expect(await ledger.list('root', runId)).toEqual([entry])
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

const native = process.env.DSH_NATIVE_CHECKOUT ?? resolve('.dsh-state/dsh')
const available = existsSync(join(native, 'packages/llm/llm/lib/index.js'))
const load = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(native, path)).href)

describe.skipIf(!available)('native LLM + Host authority + auxiliary budget (synthetic adapter)', () => {
  it.each(['compaction', 'session-title'])('%s respects pause, durable allowance and native prepared dispatch', async purpose => {
    const [{ Context }, { default: LlmRuntime, LlmAdapter }] = await Promise.all([load('vendor/cordis/lib/index.js'), load('packages/llm/llm/lib/index.js')])
    const ctx = new Context(); const plugin = await ctx.plugin(LlmRuntime)
    const h = fixture(true); const authority = new ExecutionAuthority(new MemoryExecutionStore()); let calls = 0
    const entered = barrier(); const release = barrier()
    class Adapter extends LlmAdapter {
      async prepareCall(provider: string, model: string, signal?: AbortSignal) { entered.release(); await release.promise; return super.prepareCall(provider, model, signal) }
      stream(options: DispatchRequest) { calls++; expect(options.maxTokens).toBe(140); return (async function* () { yield* completeUsage() })() }
    }
    ctx.llm.registerAdapter(['synthetic'], new Adapter())
    const dispose = installFinalProviderAuthority({ ...h.runtime, llm: ctx.llm } as never, authority, h.guard)
    const controller = new AbortController()
    try {
      const result = collect(ctx.llm.stream(Object.freeze({ ...request(purpose), signal: controller.signal })))
      await entered.promise
      const paused = await authority.control({ sessionId: 'root', runId, action: 'pause', expectedGeneration: 0 }, ['.'], true)
      release.release(); await new Promise(r => setTimeout(r, 10)); expect(calls).toBe(0)
      await authority.control({ sessionId: 'root', runId, action: 'grant', expectedGeneration: paused.generation, phase: 'API', paths: ['.'], leaseMs: 1000,
        judgment: { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0, evidence: 'Fixture evidence', nextExpected: 'Complete fixture' } }, ['.'], true)
      await result; expect(calls).toBe(1); expect(h.state().usedTokens).toBe(30); expect(await h.ledger.list('root', runId)).toEqual([])
    } finally { controller.abort(); release.release(); dispose(); await plugin.dispose() }
  })
  it('a pause during asynchronous budget persistence still prevents adapter entry', async () => {
    const [{ Context }, { default: LlmRuntime, LlmAdapter }] = await Promise.all([load('vendor/cordis/lib/index.js'), load('packages/llm/llm/lib/index.js')])
    const ctx = new Context(); const plugin = await ctx.plugin(LlmRuntime)
    const h = fixture(true); const authority = new ExecutionAuthority(new MemoryExecutionStore()); let calls = 0
    class Adapter extends LlmAdapter { stream() { calls++; return (async function* () { yield* completeUsage() })() } }
    ctx.llm.registerAdapter(['synthetic'], new Adapter())
    h.runtime.sessions.flush = async () => { await authority.control({ sessionId: 'root', runId, action: 'pause', expectedGeneration: 0 }, ['.'], true); return true }
    const dispose = installFinalProviderAuthority({ ...h.runtime, llm: ctx.llm } as never, authority, h.guard)
    try {
      await collect(ctx.llm.stream(request()))
      expect(calls).toBe(0); expect(await h.ledger.list('root', runId)).toEqual([])
    } finally { dispose(); await plugin.dispose() }
  })
  it('native session and meter accept compact accounting events and price actual auxiliary input', async () => {
    const [{ Context }, { Session }, { default: TokenMeter }, { createUserMessage }] = await Promise.all([load('vendor/cordis/lib/index.js'), load('packages/core/session/lib/index.js'), load('packages/llm/token-meter/lib/index.js'), load('packages/llm/llm/lib/index.js')])
    const ctx = new Context(); const plugin = await ctx.plugin(TokenMeter)
    try {
      const h = fixture(); const session = Session.create('root')
      session.append('user/message', createUserMessage({ ...packet(), source: { kind: 'user' } }), { surfaceOp: 'append' })
      const runtime = { ...h.runtime, sessions: { list: () => [session], flush: async () => true }, tokenMeter: ctx.tokenMeter }
      const guard = installTokenBudgetGuards(runtime as never, { reservationLedger: h.ledger })
      await collect(guard({ ...request('session-title'), messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }], source: { kind: 'user' } }] }, async function* () { yield* completeUsage() }, true))
      const reservation = session.events.find((e: any) => e.type === 'dsh-gate/aux-request')
      expect(reservation.data.inputTokens).toBe(10)
      expect(Session.create('root', session.events).events.findLast((e: any) => e.type === 'dsh-gate/aux-usage').data.settled).toBe(true)
    } finally { await plugin.dispose() }
  })
})
