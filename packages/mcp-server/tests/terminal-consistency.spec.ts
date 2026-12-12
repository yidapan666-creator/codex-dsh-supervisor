import { it, expect } from 'vitest'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'
import { FakeApi } from './host.fake.js'
import { managerWith } from './supervision.fixture.js'

it('Host and Gateway both reject review of a failed turn', async () => {
  const h = await reviewRuntime()
  try {
    await h.call('supervisor_handoff', { ...h.address, completionToken: h.address.runId, status: 'completed', stage: 'done', summary: 'Fixture completed handoff.', files: [], verification: [], artifacts: [] })
    const seq = h.root().events.at(-1)!.seq + 1
    h.root().events.push({ type: 'turn/end', seq, time: seq * 61000, data: { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'Synthetic subsequent worker error.' } } } })
    const api = new FakeApi(); api.addRow('root', { cwd: '/fixture', running: false, events: h.root().events })
    api.executionControl = async input => (await h.post(input))!
    const m = managerWith(api)
    expect(await m.recover(h.address)).toMatchObject({ status: 'FAILED', failure: { kind: 'WORKER_FAILED' } })
    const declaration = { ...h.address, action: 'record_review' as const, expectedGeneration: 0, verdict: 'ACCEPTED' as const, asOfSeq: seq, evidence: 'Synthetic supervisor declaration.' }
    await expect(m.executionControl(declaration)).rejects.toThrow('completion')
    await h.post(declaration, 409)
  } finally { await h.close() }
})
