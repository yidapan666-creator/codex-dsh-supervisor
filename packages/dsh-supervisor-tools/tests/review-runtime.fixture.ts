import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { expect, vi } from 'vitest'
import { apply } from '../src/index.js'
import type { TaskAdmissionRuntime } from '../src/admission.js'
import { executionStateSchema } from '../../mcp-server/src/execution-control.js'

export async function reviewRuntime(options: { ptc?: boolean } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'review-runtime-'))
  const address = { sessionId: 'root', runId: '11111111-1111-4111-8111-111111111111' }
  const credential = 'synthetic-review-runtime-credential-000'
  vi.stubEnv('DSH_HOME', cwd); vi.stubEnv('DSH_HOST_TOKEN', credential)
  const packet = { schemaVersion: 2, ...address, objective: 'Review fixture', completionToken: address.runId, writerMode: 'read_only', supervisionMode: 'reviewed', executionReviewContract: 'execution-lease-v1', allowedScope: ['.'], executionBrief: { schemaVersion: 1, source: 'CODEX_COMPILED', integration: ['Preserve the interface.'], workstreams: [{ id: 'API', outcome: 'Compatibility preserved.', delegation: 'root', doneWhen: ['Compatibility checked.'] }] } }
  let root = { header: { id: 'root', cwd }, events: [
    { type: 'user/message', seq: 0, time: 0, data: { content: [{ type: 'text', text: `<dsh-supervised-task>${JSON.stringify(packet)}</dsh-supervised-task>` }] } },
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
  ] as Array<{ type: string; seq: number; time: number; data: unknown }> }
  const definitions = new Map<string, { execute: (args: object, exec: object) => Promise<Record<string, unknown>> }>()
  type Response = { destroyed: boolean; writeHead: (status: number) => void; end: (body: string) => void }
  const routes = new Map<string, (req: Readable, res: Response) => Promise<void>>()
  const agents: ReturnType<TaskAdmissionRuntime['agents']['list']> = []
  const boot = () => apply({
    llm: { adapterStream: async function* () {}, prepareCall: async () => { throw new Error('No provider in fixture') } },
    tools: { get: (name: string) => options.ptc && name === 'run_code' ? {} : undefined, register: (t: { name: string; execute: (args: object, exec: object) => Promise<Record<string, unknown>> }) => definitions.set(t.name, t), guard: () => {} },
    systemPrompt: { section: () => {} }, sessions: { list: () => [root] }, agents: { list: () => agents },
    sessionPersistence: { listSnapshots: async () => [{ header: root.header, revision: String(root.events.length) }], inspect: async () => ({ meta: root.header, events: root.events }) }, apiProxy: { sessions: {} }, sandboxPolicy: { defaultMode: 'read-only' }, approval: { config: { policy: 'ask' } },
    on: () => {}, effect: (fn: () => unknown) => fn(), webServer: { register: (r: { path: string; handler: (req: Readable, res: Response) => Promise<void> }) => { routes.set(r.path, r.handler); return () => {} } },
    get: () => undefined,
  } as never)
  boot()
  const post = async (command: object, expected = 200) => {
    let status = 0; let body = ''
    const request = Object.assign(Readable.from([JSON.stringify({ ...address, ...command })]), { method: 'POST', headers: { authorization: `Bearer ${credential}` } })
    await routes.get('/api/dsh-gate.execution-control')!(request, { destroyed: false, writeHead: s => { status = s }, end: b => { body = b } })
    expect(status).toBe(expected)
    return expected === 200 ? executionStateSchema.parse(JSON.parse(body)) : undefined
  }
  const call = async (name: string, args: object) => {
    const seq = root.events.at(-1)!.seq + 1; const callId = `call-${seq}`
    root.events.push({ type: 'tool/call', seq, time: seq * 61_000, data: { name, callId, arguments: JSON.stringify(args) } })
    let value: Record<string, unknown>; let failure: unknown
    try { value = await definitions.get(name)!.execute(args, { agent: { session: root }, signal: new AbortController().signal, callId, concludeTurn: () => {} }) }
    catch (error) { failure = error; value = { error: String(error) } }
    root.events.push({ type: 'tool/result', seq: seq + 1, time: (seq + 1) * 61_000, data: { message: { source: { callId }, content: [{ type: 'tool-result', isError: failure !== undefined, content: [{ type: 'text', text: JSON.stringify(value) }] }] } } })
    if (failure !== undefined) throw failure
    return value
  }
  return { address, definitions, agents, root: () => root, call, post,
    progress: (reviewEvidence: object) => call('supervisor_progress', { ...address, phase: 'investigating', milestone: `M${root.events.length}`, nextAction: 'Check compatibility.', needsSupervisor: false, reviewEvidence }),
    restart: async () => { const path = join(cwd, 'session-fixture.json'); await writeFile(path, JSON.stringify(root)); root = JSON.parse(await readFile(path, 'utf8')); boot() },
    close: async () => { vi.unstubAllEnvs(); await rm(cwd, { recursive: true, force: true }) },
  }
}
