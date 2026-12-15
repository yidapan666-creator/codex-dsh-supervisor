import { expect, it, vi } from 'vitest'
import { reviewRuntime } from './review-runtime.fixture.js'
import { ExecutionAuthority, MemoryExecutionStore, FileExecutionStore } from '../src/execution-authority.js'
const judgment = { asOfSeq: 1, decision: 'continue' as const, workstreamId: 'API', doneWhenIndex: 0, evidence: 'Earlier observation.', nextExpected: 'Report result.' }
const evidence = { criteria: [], planChanges: [], negativeEvidence: ['New compatibility failure.'], evidencePaths: [], omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 } }

it.each(['initial-grant', 'grant', 'renew'])('%s withdraws if negative progress supersedes evidence during persistence', async action => {
  const h = await reviewRuntime()
  try {
    if (action !== 'initial-grant') await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API', paths: [] })
    const expectedGeneration = action === 'initial-grant' ? 0 : 1
    const originalWrite = FileExecutionStore.prototype.write
    const write = vi.spyOn(FileExecutionStore.prototype, 'write').mockImplementation(async function (state) {
      if (state.generation === expectedGeneration + 1) await h.progress(evidence)
      await originalWrite.call(this, state)
    })
    let grant
    try { grant = await h.post({ action: action === 'renew' ? 'renew' : 'grant', expectedGeneration, phase: 'API', paths: [], ...(expectedGeneration ? { judgment } : {}) }, 409) }
    finally { write.mockRestore() }
    const current = await h.post({ action: 'status' })
    expect(grant).toBeUndefined()
    expect(current).toMatchObject({ status: 'PAUSED', remainingEffects: 0, reviewIssues: { openCount: 1 } })
    expect(current!.reviewIssues!.lastChangedSeq).toBeGreaterThan(judgment.asOfSeq)
    const resumed = await h.post({ action: 'grant', expectedGeneration: current!.generation, phase: 'API', paths: [], judgment: { ...judgment, asOfSeq: h.root().events.at(-1)!.seq } })
    expect(resumed).toMatchObject({ status: 'GRANTED', reviewIssues: { openCount: 1, lastChangedSeq: current!.reviewIssues!.lastChangedSeq } })
  } finally { await h.close() }
})

it('a failed withdrawal write never publishes cached authority and restart invalidates its disk grant', async () => {
  const store = new MemoryExecutionStore(); const a = new ExecutionAuthority(store)
  const original = store.write.bind(store); let invalid = false
  store.write = async state => {
    if (state.mode === 'paused') throw new Error('withdrawal disk failure')
    await original(state); invalid = true
  }
  const address = { sessionId: 'root', runId: '11111111-1111-4111-8111-111111111111' }
  await expect(a.control({ ...address, action: 'grant', expectedGeneration: 0, phase: 'API', paths: ['.'] }, ['.'], true, {
    validate: () => { if (invalid) throw new Error('evidence changed') }, reviewIssues: () => { throw new Error('must not publish') },
  })).rejects.toThrow('withdrawal disk failure')
  expect(a.providerPermitted(address.sessionId, address.runId)).toBe(false)
  await expect(a.inspect(address.sessionId, address.runId)).rejects.toThrow('persistence failed')
  const restart = new ExecutionAuthority(store)
  expect((await restart.inspect(address.sessionId, address.runId)).status).toBe('RESTARTED')
  expect(restart.providerPermitted(address.sessionId, address.runId)).toBe(false)
})

it.each(['root-event', 'new-child', 'unchanged'])('terminal review revalidates %s at publication', async change => {
  const h = await reviewRuntime()
  try {
    await h.call('supervisor_handoff', { ...h.address, completionToken: h.address.runId, status: 'completed', stage: 'done', summary: 'Fixture completed.', files: [], verification: [], artifacts: [] })
    const seq = h.root().events.at(-1)!.seq + 1
    h.root().events.push({ type: 'turn/end', seq, time: seq * 61000, data: { turn: 1, reason: { kind: 'completed' } } })
    const original = FileExecutionStore.prototype.write
    const spy = vi.spyOn(FileExecutionStore.prototype, 'write').mockImplementation(async function (state) {
      if (state.generation === 1) {
        if (change === 'root-event') h.root().events.push({ type: 'turn/start', seq: seq + 1, time: (seq + 1) * 61000, data: { turn: 2 } })
        if (change === 'new-child') h.agents.push({ status: 'running', inbox: { nextStep: [], nextTurn: [] }, session: {
          header: { id: 'child', parentSession: 'root', createdAt: 10 },
          events: [{ type: 'user/message', seq: 0, time: 10, data: { content: [{ type: 'text', text: 'Child fixture work.' }] } }, { type: 'turn/start', seq: 1, time: 11, data: { turn: 1 } }],
        } } as never)
      }
      await original.call(this, state)
    })
    try { await h.post({ action: 'record_review', expectedGeneration: 0, verdict: 'ACCEPTED', asOfSeq: seq, evidence: 'Synthetic independent check.' }, change === 'unchanged' ? 200 : 409) }
    finally { spy.mockRestore() }
    const state = await h.post({ action: 'status' })
    expect(state!.status).toBe('PAUSED')
    if (change === 'unchanged') expect(state!.independentReview?.verdict).toBe('ACCEPTED')
    else expect(state!.independentReview).toBeUndefined()
  } finally { await h.close() }
})

it('identical progress during renewal preserves the judged material evidence boundary', async () => {
  const h = await reviewRuntime()
  try {
    await h.progress(evidence)
    const boundary = h.root().events.at(-1)!.seq
    await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API', paths: [] })
    const original = FileExecutionStore.prototype.write
    const spy = vi.spyOn(FileExecutionStore.prototype, 'write').mockImplementation(async function (state) {
      if (state.generation === 2) expect(await h.progress(evidence)).not.toHaveProperty('supervisorTarget')
      await original.call(this, state)
    })
    try {
      const result = await h.post({ action: 'renew', expectedGeneration: 1, judgment: { ...judgment, asOfSeq: boundary } })
      expect(result).toMatchObject({ status: 'GRANTED', reviewIssues: { openCount: 1, lastChangedSeq: boundary } })
    } finally { spy.mockRestore() }
    await h.restart()
    expect(await h.post({ action: 'status' })).toMatchObject({ reviewIssues: { openCount: 1, lastChangedSeq: boundary } })
  } finally { await h.close() }
})
