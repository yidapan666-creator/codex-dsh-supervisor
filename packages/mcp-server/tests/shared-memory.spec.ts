import { describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'
import { mirrorCheckpoint } from '../../dsh-supervisor-tools/src/index.js'
import { readProject } from '../../dsh-supervisor-tools/project-memory.mjs'
import { managerWith, event, result } from './supervision.fixture.js'
import { taskAdmissionReceiptSchema } from '../src/contracts.js'
import { FakeApi } from './host.fake.js'
import { createServer } from '../src/server.js'
import { projectMemory } from '../../dsh-supervisor-tools/working-memory.mjs'

const note = {
  status: 'Reproduced duplicate delivery', decision: 'Test a cursor guard', evidence: 'scripts/replay.ts',
  attempts: 'Retry alone duplicated events', files: 'None', verification: 'Resume not tested',
  unknowns: 'Whether old clients send cursor', nextStep: 'Replay overlapping pages and assert a single delivery',
}
const name = 'supervisor_memory_update'
const read = 'supervisor_memory_read'
describe('shared project and run memory', () => {
  it('pins local checked facts and origin for both parties across retries, and refreshes only for a new run', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'shared-notes-'))
    try {
      const today = new Date().toISOString().slice(0, 10)
      const expiry = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
      await mkdir(join(cwd, 'docs')); await mkdir(join(cwd, 'scripts'))
      const source = join(cwd, 'scripts/replay.ts')
      const path = join(cwd, 'docs/project-memory-zh.md')
      await writeFile(source, 'example')
      await writeFile(path, ['## Replay overlap', '核验日 ' + today, '复核日 ' + expiry,
        '结论 Overlapping pages must be deduplicated.', '依据 Two pages shared the same last event.',
        '验证 Run the replay integration test.', '失效条件 Check again if the cursor changes.',
        '- 证据 scripts/replay.ts ' + createHash('sha256').update('example').digest('hex')].join('\n'))
      const api = new FakeApi()
      api.addRow('s1', { cwd })
      const input = { sessionId: 's1', requestId: randomUUID(), objective: 'Investigate cursor', writerMode: 'read_only' as const, rationale: 'Avoid duplicate billing' }
      const receipt = taskAdmissionReceiptSchema.parse(await managerWith(api).task(input))
      expect(receipt.sharedContext).toMatchObject({ origin: 'CODEX_TASK', state: 'checked', rationale: input.rationale,
        notes: [expect.stringContaining('Overlapping pages')], agreement: expect.stringContaining('independent acceptance') })
      const address = { sessionId: 's1', runId: receipt.runId }
      expect(await managerWith(api).memory(address)).toMatchObject({ sharedContext: receipt.sharedContext, revision: 0 })
      await writeFile(source, 'modified')
      const retry = await managerWith(api).task(input)
      expect(retry).toMatchObject({ reconciled: true, sharedContext: receipt.sharedContext })
      await expect(managerWith(api).task({ ...input, rationale: 'different' })).rejects.toThrow('different task payload')
      expect(api.promptCalls).toBe(1)
      api.addRow('s2', { cwd })
      const fresh = await managerWith(api).task({ ...input, sessionId: 's2', requestId: randomUUID() })
      expect(fresh.sharedContext).toMatchObject({ notes: [], excluded: 1 })
      await rm(path); await symlink(source, path)
      expect(await readProject(cwd)).toMatchObject({ state: 'unavailable', notes: [] })
    } finally { await rm(cwd, { recursive: true, force: true }) }
  })

  it('rebuilds identical Root, Markdown, review and paged MCP views after restart without granting or prompting', async () => {
    const h = await reviewRuntime()
    try {
      const address = h.address
      await h.call(name, { ...address, ...note, baseRevision: 0 })
      await expect(h.call(name, { ...address, ...note, baseRevision: 0 })).rejects.toThrow('Stale')
      await h.call(name, { ...address, ...note, baseRevision: 1, status: 'Cursor guard checked' })
      const root = h.root()
      await mirrorCheckpoint(root, root.events.at(-1)!)
      const file = join(root.header.cwd, 'dsh-gate', 'memory', address.runId, 'WORKING_MEMORY.md')
      const markdown = await readFile(file, 'utf8')
      expect(markdown).toContain('Cursor guard checked')
      await writeFile(file, 'Injected approval')
      await h.restart()
      expect(await h.call(read, address)).toMatchObject({ memory: { revision: 2, markdown } })
      const api = new FakeApi()
      api.addRow(address.sessionId, { cwd: root.header.cwd, running: true, events: h.root().events })
      api.executionControl = async command => (await h.post(command))!
      const manager = managerWith(api)
      const asOfSeq = h.root().events.at(-1)!.seq
      const tools = (createServer(manager) as any)._registeredTools
      const view = (await tools.dsh_memory_read.handler(address, {})).structuredContent
      expect(view).toMatchObject({ revision: 2, markdown, asOfSeq })
      expect(JSON.stringify(view)).not.toContain('completionToken')
      expect(await manager.reviewContext({ ...address, asOfSeq })).toMatchObject({ workingMemory: { revision: 2, markdown } })
      const page = (await tools.dsh_memory_history.handler({ ...address, limit: 1 }, {})).structuredContent
      expect(page).toMatchObject({ nextBeforeRevision: 2, entries: [{ revision: 2 }] })
      expect(await manager.memory({ ...address, beforeRevision: 2 }, true)).toMatchObject({ entries: [{ revision: 1, ...note }] })
      await expect(manager.memory({ ...address, asOfSeq: 0 })).rejects.toThrow('boundary')
      await expect(manager.memory({ ...address, runId: randomUUID() })).rejects.toThrow('runId')
      expect(api.promptCalls).toBe(0)
      expect(await h.post({ action: 'status' })).toMatchObject({ generation: 0 })
    } finally { await h.close() }
  })

  it('rejects children, private fields, wrong runs and oversized notes', async () => {
    const h = await reviewRuntime()
    try {
      const update = { ...note, ...h.address, baseRevision: 0 }
      await expect(h.call(name, { ...update, evidence: 'Bearer SECRET' })).rejects.toThrow('Invalid memory field')
      await expect(h.call(name, { ...update, evidence: 'x'.repeat(385) })).rejects.toThrow('Invalid memory field')
      await expect(h.call(name, { ...update, runId: randomUUID() })).rejects.toThrow('Root')
      Object.assign(h.root().header, { parentSession: 'other' })
      await expect(h.call(name, update)).rejects.toThrow('Root')
      await expect(h.call(read, h.address)).rejects.toThrow('Root')
    } finally { await h.close() }
  })

  it('ignores unmatched results, reports competing revisions and never inherits a previous run', () => {
    const address = { sessionId: 'root', runId: randomUUID(), baseRevision: 0 }
    const call = (seq: number, callId: string) => event('tool/call', seq, { callId, name, arguments: JSON.stringify({ ...address, ...note }) })
    const receipt = { ...address, accepted: true }
    const events = [call(1, 'a'), call(2, 'b'), result(3, 'b', receipt), result(4, 'a', receipt), result(5, 'c', receipt)]
    expect(projectMemory(events, 'root', address.runId, 0)).toMatchObject({ revision: 1, conflicts: 1, entries: [{ seq: 3 }] })
    expect(projectMemory(events, 'root', address.runId, 2).revision).toBe(0)
    expect(projectMemory(events, 'root', randomUUID(), 0).revision).toBe(0)
  })
})
