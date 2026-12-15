import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ExecutionAuthority, MemoryExecutionStore } from '../src/execution-authority.js'
import { installExecutionAuthority, installFinalProviderAuthority } from '../src/index.js'
import { installProviderDispatchBoundary } from '../src/provider-dispatch.js'

const native = process.env.DSH_NATIVE_CHECKOUT ?? resolve('.dsh-state/dsh')
const available = existsSync(join(native, 'packages/llm/llm/lib/index.js'))
const load = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(native, path)).href)
const address = { sessionId: 'root', runId: '11111111-1111-4111-8111-111111111111' }
const barrier = () => { let release!: () => void; const promise = new Promise<void>(r => { release = r }); return { promise, release } }
const tick = () => new Promise(r => setTimeout(r, 10))

async function setup(delay: 'prepare' | 'middleware', role?: 'root' | 'child') {
  const [{ Context }, { default: LlmRuntime, LlmAdapter }, { ReactLoopAgent }] = await Promise.all([
    load('vendor/cordis/lib/index.js'), load('packages/llm/llm/lib/index.js'), load('packages/core/agent-loop/lib/types/agent.js'),
  ])
  const ctx = new Context(); const plugin = await ctx.plugin(LlmRuntime)
  const entered = barrier(); const release = barrier(); let calls = 0; let preparations = 0; let middlewareCalls = 0; let now = 0
  let sent: unknown
  class Adapter extends LlmAdapter {
    async resolveModel(provider: string, model: string) {
      return {provider,id:model,name:model,reasoning:{efforts:['high','low'].map(id=>({id,name:id}))}}
    }
    async prepareCall(provider: string, model: string, signal?: AbortSignal) {
      preparations++
      if (delay === 'prepare') { entered.release(); await release.promise }
      return super.prepareCall(provider, model, signal)
    }
    stream(input:unknown) { sent=input; calls++; return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })() }
  }
  ctx.llm.registerAdapter(['synthetic','deepseek-official'], new Adapter())
  const modelPlan = role && {version:1,provider:'deepseek-official',profile:'engineering',reason:'Complex integration',
    root:{model:'deepseek-v4-pro',effort:'high'},worker:{model:'deepseek-v4-flash',effort:'low'}}
  const packet = { modelPlan, schemaVersion: 2, ...address, objective: 'Native request fixture', completionToken: address.runId, writerMode: 'writer', supervisionMode: 'reviewed', executionReviewContract: 'execution-lease-v1', allowedScope: ['.'] }
  const message = (runId: string) => ({ content: [{ type: 'text', text: `<dsh-supervised-task>${JSON.stringify({ ...packet, runId })}</dsh-supervised-task>` }] })
  const root = { id: 'root', header: { id: 'root', cwd: '/fixture' }, events: [{ type: 'user/message', seq: 0, time: 0, data: message(address.runId) }] as Array<{ type: string; seq: number; time: number; data: unknown }>,
    requestHeader: () => undefined, requestContext: () => undefined, deriveMessages: () => [],
    append(type: string, data: unknown) { const e = { type, data, seq: this.events.length, time: this.events.length }; this.events.push(e); return e },
  }
  const session = role === 'child' ? {...root,id:'child',header:{...root.header,id:'child',parentSession:'root',createdAt:1},
    events:[{type:'user/message',seq:0,time:2,data:{content:[{type:'text',text:'Only inspect inputs'}]}}]} : root
  const store = new MemoryExecutionStore(); const authority = new ExecutionAuthority(store, () => now)
  const listeners = new Map<string, (...args: any[]) => unknown>()
  const runtime = { llm: ctx.llm, sessions: { list: () => session === root ? [root] : [root,session] }, on: (name: string, fn: (...args: any[]) => unknown) => listeners.set(name, fn) }
  installExecutionAuthority(runtime as never, authority)
  let dispose = installFinalProviderAuthority(runtime as never, authority)
  ctx.on('llm/stream', async function* (_options: unknown, next: () => AsyncIterable<unknown>) {
    middlewareCalls++
    if (delay === 'middleware') { entered.release(); await release.promise }
    yield* next()
  })
  const abort = new AbortController()
  const agent = Object.assign(Object.create(ReactLoopAgent.prototype), {
    id: session.id, options: { provider: 'synthetic', model: 'fixture' }, session,
    phase: { kind: 'running', turn: 1, step: 1, abort }, loopCtx: { llm: ctx.llm },
    dispatch: { waterfall: (name: string, payload: object, next: () => unknown) => listeners.has(name) ? listeners.get(name)!({ ...payload, agent: { session } }, next) : next() },
  })
  return { sent:()=>sent, authority, entered, release, abort, calls: () => calls, preparations: () => preparations, middlewareCalls: () => middlewareCalls,
    step: () => agent.step({ tools: [], sections: [] }).catch((e: Error) => e.message),
    raw: async () => { const chunks = []; for await (const c of ctx.llm.stream({ provider: 'synthetic', model: 'fixture', messages: [], sessionId: 'root', signal: abort.signal })) chunks.push(c); return chunks },
    pause: async () => authority.control({ ...address, action: 'pause', expectedGeneration: (await authority.inspect('root', address.runId)).generation }, ['.'], true),
    grant: async () => { const s = await authority.inspect('root', address.runId); return authority.control({ ...address, action: 'grant', expectedGeneration: s.generation, phase: 'API', paths: ['.'], leaseMs: 1000,
      ...s.generation > 0 ? { judgment: { asOfSeq: s.generation, decision: 'continue' as const, workstreamId: 'API', doneWhenIndex: 0, evidence: 'Fresh fixture observation.', nextExpected: 'Complete phase.' } } : {} }, ['.'], true) },
    expire: () => { now = 1001 },
    supersede: () => { root.append('user/message', message('22222222-2222-4222-8222-222222222222')) },
    restart: () => { dispose(); dispose = installFinalProviderAuthority(runtime as never, new ExecutionAuthority(store, () => now)) },
    unload: () => dispose(), replace: () => { dispose = installFinalProviderAuthority(runtime as never, authority) },
    close: async () => { abort.abort(); release.release(); dispose(); await plugin.dispose() },
  }
}

describe.skipIf(!available)('pinned native agent + LLM dispatch + Host authority (synthetic adapter only)', () => {
  it.each(['root','child'] as const)('applies the pinned %s route in the native loop before provider dispatch', async role => {
    const h = await setup('prepare',role)
    try {
      await h.grant()
      h.release.release()
      expect(await h.step()).toEqual({kind:'completed'})
      expect(h.sent()).toMatchObject({sessionId:role,provider:'deepseek-official',
        model:role === 'root' ? 'deepseek-v4-pro' : 'deepseek-v4-flash',reasoningEffort:role === 'root' ? 'high' : 'low'})
    } finally { await h.close() }
  })
  it.each(['prepare', 'middleware'] as const)('pause during %s prevents dispatch until a fresh grant', async delay => {
    const h = await setup(delay)
    try {
      await h.grant(); const result = h.step(); await h.entered.promise
      await h.pause(); h.release.release(); await tick(); expect(h.calls()).toBe(0)
      await h.grant(); expect(await result).toEqual({ kind: 'completed' }); expect(h.calls()).toBe(1)
    } finally { await h.close() }
  })
  it.each(['expire', 'restart', 'cancel', 'supersede', 'unload'] as const)('%s during preparation never enters the adapter', async action => {
    const h = await setup('prepare')
    try {
      await h.grant(); const result = h.step(); await h.entered.promise
      if (action === 'cancel') h.abort.abort(); else h[action]()
      h.release.release(); await tick(); expect(h.calls()).toBe(0)
      h.abort.abort(); await result
    } finally { await h.close() }
  })
  it('raw session streams also gate after preparation and prepare only once', async () => {
    const h = await setup('prepare')
    try {
      const result = h.raw(); await h.entered.promise; await h.pause(); h.release.release(); await tick()
      expect(h.calls()).toBe(0); await h.grant(); expect(await result).toEqual([{ type: 'finish', reason: { kind: 'stop' } }])
      expect(h.calls()).toBe(1); expect(h.preparations()).toBe(1); expect(h.middlewareCalls()).toBe(1)
    } finally { await h.close() }
  })
  it('a replacement plugin installs a live boundary over the closed old guard', async () => {
    const h = await setup('prepare')
    try {
      h.unload(); h.replace(); const result = h.step(); await h.entered.promise; h.release.release()
      expect(await result).toEqual({ kind: 'completed' }); expect(h.calls()).toBe(1)
    } finally { await h.close() }
  })
})

it('rejects a runtime without the pinned final dispatch interface', () => {
  expect(() => installProviderDispatchBoundary({ prepareCall: async () => ({}) } as never, (_o, dispatch) => dispatch())).toThrow('unavailable')
})
