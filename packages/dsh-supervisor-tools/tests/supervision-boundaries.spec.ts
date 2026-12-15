import { describe, expect, it } from 'vitest'
import { reviewRuntime } from './review-runtime.fixture.js'
import { executionRoot, liveTokenBudgetState } from '../src/index.js'
import { affiliatedChildActivation } from '../src/recovery.js'
import { ExecutionAuthority, MemoryExecutionStore } from '../src/execution-authority.js'
import { ReviewIssues } from '../src/review-issues.js'

const addr = { sessionId: 'root', runId: '11111111-1111-4111-8111-111111111111' }
const packet = { schemaVersion: 2, ...addr, completionToken: addr.runId, objective: 'Audit fixture', writerMode: 'writer', supervisionMode: 'reviewed', executionReviewContract: 'execution-lease-v1', budget: { maxTokens: 100 } }
const user = (time: number, value: unknown) => ({ type: 'user/message', seq: 0, time, data: { content: [{ type: 'text', text: `<dsh-supervised-task>${JSON.stringify(value)}</dsh-supervised-task>` }] } })
const empty = () => ({ criteria: [], negativeEvidence: [], planChanges: [], evidencePaths: [], omitted: { criteria: 0, negativeEvidence: 0, planChanges: 0, evidencePaths: 0 } })

describe('supervision boundary regressions', () => {
  it.each(['copied-root', 'child-packet'])('budget and recovery retain execution ownership for %s in child prompt', kind => {
    const root = { header: { id: 'root' }, events: [user(100, packet)] }
    const nested = kind === 'copied-root' ? packet : { ...packet, sessionId: 'child', runId: '22222222-2222-4222-8222-222222222222' }
    const child = { header: { id: 'child', parentSession: 'root', createdAt: 110 }, events: [user(111, nested), { type: 'assistant/message', seq: 1, time: 120, data: { turn: 1, step: 1, usage: { inputTokens: 200, outputTokens: 100 } } }] }
    expect(executionRoot([root, child] as never, child as never)?.root.header.id).toBe('root')
    expect(liveTokenBudgetState([root, child] as never, 'root', addr.runId, 100)).toMatchObject({ usedTokens: 300, sessions: 2, exhausted: true })
    expect(affiliatedChildActivation(child.events, 'child', 100, addr.runId)?.seq).toBe(0)
  })
  it('regrant cannot replenish the same phase without fresh judgment', async () => {
    const h = await reviewRuntime()
    try {
      const a = await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API: investigate', paths: [], maxEffects: 1 })
      await h.post({ action: 'renew', expectedGeneration: a!.generation }, 409)
      await h.post({ action: 'grant', expectedGeneration: a!.generation, phase: 'API: investigate', paths: [], maxEffects: 64 }, 409)
      expect(await h.post({ action: 'status' })).toMatchObject({ remainingEffects: 1, generation: a!.generation })
    } finally { await h.close() }
  })
  it('valid regrant persists a judgment and cannot reuse it after phase rename, pause or restart', async () => {
    const h = await reviewRuntime()
    try {
      await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API', paths: [] })
      const judgment = { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0, evidence: 'Current fixture review supports bounded work.', nextExpected: 'Report the result.' }
      for (const bad of [{ ...judgment, asOfSeq: 999 }, { ...judgment, workstreamId: 'OTHER' }]) {
        await h.post({ action: 'grant', expectedGeneration: 1, phase: 'Renamed', paths: [], judgment: bad }, 409)
      }
      const granted = await h.post({ action: 'grant', expectedGeneration: 1, phase: 'API', paths: [], judgment })
      expect(granted?.lastRenewal).toMatchObject(judgment)
      await h.post({ action: 'grant', expectedGeneration: 2, phase: 'Renamed', paths: [], judgment }, 409)
      await h.post({ action: 'pause', expectedGeneration: 2 })
      await h.post({ action: 'grant', expectedGeneration: 3, phase: 'API', paths: [], judgment }, 409)
      await h.restart()
      await h.post({ action: 'grant', expectedGeneration: 3, phase: 'API', paths: [] }, 409)
      await h.progress(empty())
      const current = h.root().events.at(-1)!.seq
      expect(await h.post({ action: 'grant', expectedGeneration: 3, phase: 'API', paths: [], judgment: { ...judgment, asOfSeq: current } })).toMatchObject({ status: 'GRANTED' })
    } finally { await h.close() }
  })
  it.each([false, true])('review preflight failure withdraws previous grant (PTC=%s)', async ptc => {
    const h = await reviewRuntime({ ptc })
    try {
      await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API: investigate', paths: [] })
      await expect(h.call('supervisor_review', { ...addr, category: 'approach', proposal: 'New plan requiring review.', rationale: 'Material change.' })).rejects.toThrow(ptc ? 'PTC' : 'native user-questions')
      expect(await h.post({ action: 'status' })).toMatchObject({ status: 'INVESTIGATING', review: { status: 'rejected' } })
    } finally { await h.close() }
  })
  it('cancellation during durable approval write leaves no executable grant', async () => {
    const store = new MemoryExecutionStore(); const a = new ExecutionAuthority(store); const abort = new AbortController()
    const id = await a.proposal(addr.sessionId, addr.runId)
    await a.control({ ...addr, action: 'grant', expectedGeneration: 1, judgment: { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0, evidence: 'Fresh fixture observation supports this phase.', nextExpected: 'Complete the phase.' }, phase: 'API', paths: ['.'] }, ['.'], true)
    const childSignal = new AbortController(); const token = Symbol('child-effect')
    const child = a.enter(addr.sessionId, addr.runId, token, childSignal.signal, async () => true)
    await new Promise(resolve => setTimeout(resolve, 5))
    const write = store.write.bind(store)
    store.write = async state => { if (state.review?.status === 'approved') abort.abort(); await write(state) }
    expect(await a.resolveReview(addr.sessionId, addr.runId, id, true, abort.signal)).toBe(false)
    expect(abort.signal.aborted).toBe(true)
    expect(await child).toBe(false)
    expect(a.permits(token)).toBe(false)
    childSignal.abort(); a.finish(token)
    expect((await a.inspect(addr.sessionId, addr.runId)).status).not.toBe('GRANTED')
  })
  it('stale issue resolution cannot erase newer evidence', () => {
    const l = new ReviewIssues()
    l.apply({ ...empty(), issueUpdates: [{ id: 'API-1', status: 'open', summary: 'Initial failure', evidence: 'Old test failed.' }] }, 2)
    const oldResolution = { id: 'API-1', status: 'resolved' as const, expectedRevision: 1, summary: 'Initial failure', evidence: 'Old case now passes.' }
    l.apply({ ...empty(), issueUpdates: [{ id: 'API-1', status: 'open', summary: 'Failure recurred in new case', evidence: 'New test failed.' }] }, 4)
    expect(() => l.apply({ ...empty(), issueUpdates: [oldResolution] }, 5)).toThrow('revision')
    expect(l.view().openCount).toBe(1)
  })
})

it('production progress rejects replayed resolution after the same issue reopens', async () => {
  const h = await reviewRuntime()
  try {
    const open = { id: 'API-1', status: 'open', summary: 'Compatibility failure', evidence: 'First case fails.' }
    const resolved = { ...open, status: 'resolved', expectedRevision: 1, evidence: 'First case passes now.' }
    await h.progress({ ...empty(), issueUpdates: [open] })
    await h.progress({ ...empty(), issueUpdates: [resolved] })
    await h.progress({ ...empty(), issueUpdates: [{ ...open, evidence: 'Different compatibility case fails now.' }] })
    expect((await h.post({ action: 'status' }))?.reviewIssues?.openCount).toBe(1)
    await expect(h.progress({ ...empty(), issueUpdates: [resolved] })).rejects.toThrow('revision')
    expect((await h.post({ action: 'status' }))?.reviewIssues?.openCount).toBe(1)
  } finally { await h.close() }
})

it('status paginates all open issues without mutating the ledger', async () => {
  const h = await reviewRuntime()
  try {
    for (let batch = 0; batch < 3; batch++) await h.progress({ ...empty(), issueUpdates: Array.from({ length: 6 }, (_, n) => ({ id: `ISSUE-${batch * 6 + n}`, status: 'open', summary: `Issue ${batch * 6 + n}`, evidence: 'Synthetic unresolved evidence.' })) })
    const first = await h.post({ action: 'status' })
    const attemptedPage = await h.post({ action: 'status', issueCursor: first?.reviewIssues?.nextCursor })
    expect(first?.reviewIssues).toMatchObject({ openCount: 18, omitted: 2 })
    expect(attemptedPage?.reviewIssues?.entries).toHaveLength(2)
    expect(attemptedPage?.reviewIssues?.entries.map(i => i.id)).toContain('ISSUE-17')
    expect(first?.reviewIssues?.entries.map(i => i.id)).not.toContain('ISSUE-17')
    expect(attemptedPage?.generation).toBe(first?.generation)
    await h.post({ action: 'grant', expectedGeneration: first?.generation, phase: 'API', issueCursor: first?.reviewIssues?.nextCursor }, 409)
    await h.restart()
    expect((await h.post({ action: 'status', issueCursor: first?.reviewIssues?.nextCursor }))?.reviewIssues?.entries).toEqual(attemptedPage?.reviewIssues?.entries)
    await h.progress({ ...empty(), negativeEvidence: ['New evidence invalidates the old cursor.'] })
    await h.post({ action: 'status', issueCursor: first?.reviewIssues?.nextCursor }, 409)
    expect((await h.post({ action: 'status' }))?.reviewIssues?.openCount).toBe(19)

  } finally { await h.close() }
})

it('failed cancellation persistence keeps final effect guard closed and restart invalidates durable approval', async () => {
  const store = new MemoryExecutionStore()
  const authority = new ExecutionAuthority(store)
  const signal = new AbortController()
  const id = await authority.proposal(addr.sessionId, addr.runId)
  await authority.control({ ...addr, action: 'grant', expectedGeneration: 1, phase: 'API', paths: ['.'],
    judgment: { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0, evidence: 'Fixture review.', nextExpected: 'Finish bounded work.' },
  }, ['.'], true)
  const write = store.write.bind(store)
  store.write = async state => {
    if (state.review?.status === 'approved') { await write(state); signal.abort() }
    else throw new Error('Synthetic withdrawal disk failure')
  }
  await expect(authority.resolveReview(addr.sessionId, addr.runId, id, true, signal.signal)).rejects.toThrow('disk failure')
  expect(authority.permits(Symbol('child'))).toBe(false)
  await expect(authority.inspect(addr.sessionId, addr.runId)).rejects.toThrow('persistence failed')
  expect((await new ExecutionAuthority(store).inspect(addr.sessionId, addr.runId)).status).toBe('RESTARTED')
})

it('fork seed cannot activate an otherwise idle child for recovery', () => {
  const seed = user(100, packet)
  expect(affiliatedChildActivation([seed], 'child', 100, addr.runId, 1)).toBeUndefined()
  const own = { ...user(110, packet), seq: 2 }
  expect(affiliatedChildActivation([seed, own], 'child', 100, addr.runId, 1)?.seq).toBe(2)
})


it('initial optional judgment is validated and persisted, preventing its reuse on regrant', async () => {
  const h = await reviewRuntime()
  try {
    const judgment = { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0, evidence: 'Initial concrete review.', nextExpected: 'Finish the phase.' }
    await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API', paths: [], judgment: { ...judgment, workstreamId: 'OTHER' } }, 409)
    expect(await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API', paths: [], judgment })).toMatchObject({ lastRenewal: judgment })
    await h.post({ action: 'grant', expectedGeneration: 1, phase: 'Renamed', paths: [], judgment }, 409)
  } finally { await h.close() }
})
