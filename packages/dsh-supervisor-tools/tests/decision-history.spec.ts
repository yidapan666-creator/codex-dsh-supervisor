import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExecutionAuthority, FileExecutionStore, MemoryExecutionStore, type ExecutionCommand } from '../src/execution-authority.js'
import { executionStateSchema } from '../../mcp-server/src/execution-control.js'

const address = { sessionId: 'root', runId: '11111111-1111-4111-8111-111111111111' }
const judgment = (asOfSeq: number) => ({ asOfSeq, decision: 'continue' as const, workstreamId: 'API', doneWhenIndex: 0,
  evidence: 'Checked compatibility case; older client remains unknown.', nextExpected: 'Locate the older client case.' })
const command = (a: ExecutionAuthority, c: Omit<ExecutionCommand, 'sessionId' | 'runId'>) => a.control({ ...address, ...c }, ['src'], true)
const grant = (a: ExecutionAuthority, generation = 0) => command(a, { action: 'grant', expectedGeneration: generation,
  phase: 'API: compatibility', paths: ['src'], judgment: judgment(generation + 1) })
const inspect = (a: ExecutionAuthority) => a.inspect(address.sessionId, address.runId)

describe('durable supervision decisions, separate from worker policy routing', () => {
  it('records real decisions and authority changes, without duplicating reads, consumption or rejected retries', async () => {
    const store = new MemoryExecutionStore(); const a = new ExecutionAuthority(store)
    const first = await grant(a)
    expect(first.decisionHistory.entries[0]).toMatchObject({ action: 'grant', generation: 1, previousGeneration: 0,
      source: 'SUPERVISOR_DECLARATION', asOfSeq: 1, judgment: judgment(1), before: { status: 'INVESTIGATING' }, after: { status: 'GRANTED' } })
    const token = Symbol()
    await a.enter(address.sessionId, address.runId, token, new AbortController().signal, async () => true)
    a.finish(token)
    await expect(grant(a)).rejects.toThrow('stale')
    expect((await command(a, { action: 'status' })).decisionHistory).toEqual(first.decisionHistory)
    await command(a, { action: 'renew', expectedGeneration: 1, judgment: judgment(2) })
    await command(a, { action: 'pause', expectedGeneration: 2, asOfSeq: 3, evidence: 'Older client regression; src/api.ts.' })
    await command(a, { action: 'revise', expectedGeneration: 3, asOfSeq: 3, evidence: 'Restore the original compatibility contract.' })
    await grant(a, 4)
    const final = await command(a, { action: 'record_review', expectedGeneration: 5, asOfSeq: 6,
      verdict: 'REJECTED', evidence: 'Independent case still fails; tests/api.spec.ts.' })
    expect(final.decisionHistory.entries.map(e => e.action)).toEqual(['record_review', 'grant', 'revise', 'pause', 'renew', 'grant'])
    expect(final.decisionHistory.entries[0]).toMatchObject({ verdict: 'REJECTED', evidence: 'Independent case still fails; tests/api.spec.ts.' })
    expect(final.decisionHistory.entries[3]).toMatchObject({ evidence: 'Older client regression; src/api.ts.', before: { status: 'GRANTED' }, after: { status: 'PAUSED', remainingEffects: 0, paths: { total: 0 } } })
    expect(executionStateSchema.parse(final).decisionHistory).toEqual(final.decisionHistory)
    expect((await inspect(new ExecutionAuthority(store))).decisionHistory).toEqual(final.decisionHistory)
  })

  it('durably restores history across boots and explicitly starts after missing legacy history', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'decision-history-'))
    try {
      const store = new FileExecutionStore(directory); const a = new ExecutionAuthority(store)
      const initial = await inspect(a)
      expect(initial.decisionHistory).toMatchObject({ recording: 'NOT_RECORDED', recordedCount: 0, entries: [] })
      await grant(a)
      const before = await inspect(a)
      expect((await inspect(new ExecutionAuthority(store))).decisionHistory).toEqual(before.decisionHistory)
      const legacy = (await store.read(address.sessionId, address.runId))!
      delete legacy.decisionHistory; await store.write(legacy)
      const b = new ExecutionAuthority(store)
      expect((await inspect(b)).decisionHistory).toMatchObject({ recording: 'NOT_RECORDED', startedAfterGeneration: 1, entries: [] })
      const paused = await command(b, { action: 'pause', expectedGeneration: 1 })
      expect(paused.decisionHistory).toMatchObject({ recording: 'RECORDED', startedAfterGeneration: 1, recordedCount: 1 })
      expect(paused.decisionHistory.entries[0]?.before.status).toBe('RESTARTED')
      expect(paused.decisionHistory.entries[0]?.evidence).toBeUndefined()
      expect((await b.inspect('other-root', address.runId)).decisionHistory.recordedCount).toBe(0)
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('bounds retention, pages newest first, rejects changed/cross-run cursors and never grants through pagination', async () => {
    const a = new ExecutionAuthority(new MemoryExecutionStore())
    for (let generation = 0; generation < 67; generation++) await command(a, { action: 'pause', expectedGeneration: generation })
    const first = await inspect(a)
    expect(first.decisionHistory).toMatchObject({ droppedCount: 3, recordedCount: 67, remainingCount: 56 })
    const generations = first.decisionHistory.entries.map(e => e.generation)
    let cursor = first.decisionHistory.nextCursor
    while (cursor) {
      const page = await command(a, { action: 'status', historyCursor: cursor })
      expect(page.generation).toBe(67)
      generations.push(...page.decisionHistory.entries.map(e => e.generation)); cursor = page.decisionHistory.nextCursor
    }
    expect(generations).toEqual(Array.from({ length: 64 }, (_, n) => 67 - n))
    await expect(a.control({ ...address, sessionId: 'other-root', action: 'status', historyCursor: first.decisionHistory.nextCursor }, [], false)).rejects.toThrow('Stale')
    await expect(command(a, { action: 'pause', expectedGeneration: 67, historyCursor: first.decisionHistory.nextCursor })).rejects.toThrow('read-only')
    await command(a, { action: 'revise', expectedGeneration: 67 })
    await expect(command(a, { action: 'status', historyCursor: first.decisionHistory.nextCursor })).rejects.toThrow('Stale')
  })

  it('records only the winning concurrent command and rejects malformed evidence before writing', async () => {
    const store = new MemoryExecutionStore(); const a = new ExecutionAuthority(store)
    const write = vi.spyOn(store, 'write')
    for (const c of [{ action: 'pause', evidence: ' ' }, { action: 'pause', judgment: judgment(1) },
      { action: 'grant', phase: 'API', judgment: judgment(1), asOfSeq: 2 }]) {
      await expect(command(a, { ...c, expectedGeneration: 0 } as never)).rejects.toThrow()
    }
    expect(write).not.toHaveBeenCalled()
    const results = await Promise.allSettled([grant(a), grant(a)])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((await inspect(a)).decisionHistory.recordedCount).toBe(1)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('a failed authority write cannot persist a separate successful decision', async () => {
    const store = new MemoryExecutionStore(); const a = new ExecutionAuthority(store)
    store.write = async () => { throw new Error('disk failure') }
    await expect(grant(a)).rejects.toThrow('disk failure')
    await expect(inspect(a)).rejects.toThrow('persistence failed')
    expect((await inspect(new ExecutionAuthority(store))).decisionHistory.recordedCount).toBe(0)
  })

  it('records post-write invalidation after the provisional grant and leaves authority paused', async () => {
    const store = new MemoryExecutionStore(); const a = new ExecutionAuthority(store)
    let validates = 0
    await expect(a.control({ ...address, action: 'grant', expectedGeneration: 0, phase: 'API', paths: ['src'] }, ['src'], true, {
      validate: () => { if (++validates > 1) throw new Error('evidence changed') }, reviewIssues: () => { throw new Error('unreachable') },
    })).rejects.toThrow('evidence changed')
    const s = await inspect(a)
    expect(s.status).toBe('PAUSED')
    expect(s.decisionHistory.entries.map(e => e.action)).toEqual(['authority_invalidated', 'grant'])
    expect(s.decisionHistory.entries[0]?.source).toBe('HOST_ENFORCEMENT')
    expect((await inspect(new ExecutionAuthority(store))).decisionHistory).toEqual(s.decisionHistory)
  })

  it.each([true, false])('preserves native proposal feedback with an honest channel source (approve=%s)', async approved => {
    const a = new ExecutionAuthority(new MemoryExecutionStore())
    const id = await a.proposal(address.sessionId, address.runId)
    await grant(a, 1)
    await a.resolveReview(address.sessionId, address.runId, id, approved, undefined, { evidence: 'Keep the original public interface.' })
    const h = (await inspect(a)).decisionHistory
    expect(h.entries.map(e => e.action)).toEqual([approved ? 'review_approved' : 'review_rejected', 'grant', 'review_requested'])
    expect(h.entries[0]).toMatchObject({ evidence: 'Keep the original public interface.', source: 'REVIEW_CHANNEL_DECLARATION' })
    expect(h.entries[0]?.asOfSeq).toBeUndefined()
    expect(h.entries[2]?.source).toBe('WORKER_REQUEST')
    await a.resolveReview(address.sessionId, address.runId, id, !approved)
    expect((await inspect(a)).decisionHistory).toEqual(h)
  })

  it('marks long native feedback as truncated without leaking its omitted suffix', async () => {
    const a = new ExecutionAuthority(new MemoryExecutionStore())
    const id = await a.proposal(address.sessionId, address.runId)
    await a.resolveReview(address.sessionId, address.runId, id, false, undefined, { evidence: 'x'.repeat(1024) + 'OMITTED' })
    const s = await inspect(a)
    expect(s.decisionHistory.entries[0]).toMatchObject({ evidenceTruncated: true, evidence: 'x'.repeat(1024) })
    expect(JSON.stringify(executionStateSchema.parse(s))).not.toContain('OMITTED')
  })

  it('retains approval then cancellation in order while withholding executable authority', async () => {
    const store = new MemoryExecutionStore(); const a = new ExecutionAuthority(store); const abort = new AbortController()
    const id = await a.proposal(address.sessionId, address.runId); await grant(a, 1)
    const write = store.write.bind(store)
    store.write = async s => { await write(s); if (s.review?.status === 'approved') abort.abort() }
    expect(await a.resolveReview(address.sessionId, address.runId, id, true, abort.signal, { evidence: 'Approve this phase.' })).toBe(false)
    const s = await inspect(a)
    expect(s.status).not.toBe('GRANTED')
    expect(s.decisionHistory.entries.slice(0, 2).map(e => [e.action, e.source])).toEqual([
      ['authority_invalidated', 'HOST_ENFORCEMENT'], ['review_approved', 'REVIEW_CHANNEL_DECLARATION'],
    ])
    expect((await inspect(new ExecutionAuthority(store))).decisionHistory).toEqual(s.decisionHistory)
  })

  it.each(['generation gap', 'extra field', 'invalid summary', 'missing final entry'])('fails closed on corrupt persisted history: %s', async kind => {
    const directory = await mkdtemp(join(tmpdir(), 'decision-corruption-'))
    try {
      const store = new FileExecutionStore(directory); const a = new ExecutionAuthority(store); await grant(a)
      const s = (await store.read(address.sessionId, address.runId))!
      const entry = s.decisionHistory!.entries[0]!
      if (kind === 'generation gap') entry.previousGeneration = 20
      if (kind === 'extra field') Object.assign(entry, { rawOutput: 'must not escape' })
      if (kind === 'invalid summary') entry.after.paths.total = 60
      if (kind === 'missing final entry') s.generation++
      await store.write(s)
      await expect(inspect(new ExecutionAuthority(store))).rejects.toThrow('corrupt supervision decision history')
    } finally { await rm(directory, { recursive: true, force: true }) }
  })
})
