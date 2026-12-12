import { expect, it } from 'vitest'
import { reviewRuntime } from './review-runtime.fixture.js'
import type { ReviewIssueLedger } from '../src/review-issues.js'

const evidence = () => ({ criteria: [], planChanges: [], negativeEvidence: [], evidencePaths: [], omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 } })
it('production progress → durable session snapshot → replacement Host control preserves omitted issues and explicit closure', async () => {
  const h = await reviewRuntime()
  try {
    const first = await h.progress({ ...evidence(), negativeEvidence: ['Compatibility not checked.'] })
    const issue = (first.reviewIssues as ReviewIssueLedger).entries[0]!
    await h.progress(evidence())
    expect((await h.post({ action: 'status' }))?.reviewIssues).toMatchObject({ openCount: 1, entries: [{ id: issue.id }] })
    await h.restart()
    expect((await h.post({ action: 'status' }))?.reviewIssues).toMatchObject({ openCount: 1, invalidRecords: 0 })
    await expect(h.progress({ ...evidence(), issueUpdates: [{ id: 'WRONG-ID', status: 'resolved', expectedRevision: 1, summary: 'Unknown', evidence: 'Claimed solved.' }] })).rejects.toThrow('unknown')
    await expect(h.call('supervisor_handoff', { ...h.address, completionToken: h.address.runId, status: 'completed', stage: 'done', summary: 'Worker claims complete.', files: [], verification: [], artifacts: [] })).rejects.toThrow('unresolved')
    await h.progress({ ...evidence(), issueUpdates: [{ id: issue.id, status: 'resolved', expectedRevision: 1, summary: issue.summary, evidence: 'Compatibility test passed; tests/api.spec.ts.' }] })
    await h.restart()
    expect((await h.post({ action: 'status' }))?.reviewIssues).toMatchObject({ openCount: 0, invalidRecords: 0 })
  } finally { await h.close() }
})

it('production Host validates renewal observation and doneWhen before mutating durable authority', async () => {
  const h = await reviewRuntime()
  try {
    await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API: review compatibility', paths: [] })
    const judgment = { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0, evidence: 'Observed investigation is consistent with the existing interface.', nextExpected: 'Report the compatibility result.' }
    for (const bad of [undefined, { ...judgment, asOfSeq: 999 }, { ...judgment, asOfSeq: 0 }, { ...judgment, workstreamId: 'OTHER' }, { ...judgment, doneWhenIndex: -1 }, { ...judgment, doneWhenIndex: 1 }, { ...judgment, evidence: ' ' }]) {
      await h.post({ action: 'renew', expectedGeneration: 1, judgment: bad }, 409)
      expect((await h.post({ action: 'status' }))?.generation).toBe(1)
    }
    const renewed = await h.post({ action: 'renew', expectedGeneration: 1, judgment })
    expect(renewed?.lastRenewal).toMatchObject({ ...judgment, source: 'SUPERVISOR_DECLARATION' })
    await h.post({ action: 'renew', expectedGeneration: 2, judgment }, 409)
    await h.progress({ ...evidence(), negativeEvidence: ['New incompatibility found.'] })
    await h.post({ action: 'renew', expectedGeneration: 2, judgment: { ...judgment, asOfSeq: 2 } }, 409)
    await h.restart()
    expect((await h.post({ action: 'status' }))?.lastRenewal).toEqual(renewed?.lastRenewal)
  } finally { await h.close() }
})


it('preserves source-qualified initial judgment and bounded authority across durable reconnect', async () => {
  const h = await reviewRuntime()
  try {
    const judgment = { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0,
      evidence: 'Worker: no compatibility result. Host: turn started at seq 1. Checked: not inspected. Counterexample: old client compatibility remains unknown. Decision: investigation only; no write or opaque capability.',
      nextExpected: 'Locate the compatibility branch and report its evidence.' }
    const granted = await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API: inspect compatibility', paths: [], judgment })
    expect(granted).toMatchObject({ status: 'GRANTED', paths: [], opaqueTools: [], lastRenewal: { ...judgment, source: 'SUPERVISOR_DECLARATION' } })
    await h.restart()
    const restored = await h.post({ action: 'status' })
    expect(restored?.lastRenewal).toEqual(granted?.lastRenewal)
    expect(restored).toMatchObject({ status: 'RESTARTED', paths: [], opaqueTools: [] })
  } finally { await h.close() }
})

it('retains the prior expectation through pause/revise and rejected replacement, then checkpoints the compared next result', async () => {
  const h = await reviewRuntime()
  try {
    const first = { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0,
      evidence: 'Host: turn started. Checked: not inspected. Counterexample: older client compatibility unknown. Decision: investigation only.',
      nextExpected: 'Locate evidence of compatibility with the older client.' }
    const admitted = await h.post({ action: 'grant', expectedGeneration: 0, phase: 'API: inspect compatibility', paths: [], judgment: first })
    const paused = await h.post({ action: 'pause', expectedGeneration: 1 })
    expect(paused?.lastRenewal).toEqual(admitted?.lastRenewal)
    const revised = await h.post({ action: 'revise', expectedGeneration: 2 })
    expect(revised?.lastRenewal).toEqual(admitted?.lastRenewal)
    await h.progress(evidence())
    await h.post({ action: 'grant', expectedGeneration: 3, phase: 'API: inspect compatibility', paths: [],
      judgment: { ...first, nextExpected: 'Unjustified replacement using the old observation.' } }, 409)
    expect((await h.post({ action: 'status' }))?.lastRenewal).toEqual(admitted?.lastRenewal)
    const second = { ...first, asOfSeq: h.root().events.at(-1)!.seq,
      evidence: 'Follow-up@1 API[0]: unclear; compatibility evidence absent. Worker: investigating. Host: progress accepted. Checked: not inspected. Counterexample: older client still unknown. Decision: keep investigation only.' }
    const granted = await h.post({ action: 'grant', expectedGeneration: 3, phase: 'API: inspect compatibility', paths: [], judgment: second })
    expect(granted?.lastRenewal).toMatchObject(second)
    expect(granted?.lastRenewal?.nextExpected).toBe(first.nextExpected)
    await h.progress(evidence())
    const third = { ...second, asOfSeq: h.root().events.at(-1)!.seq,
      evidence: `Follow-up@${second.asOfSeq} API[0]: insufficient evidence. Worker: progress reported. Host: newer progress, no compatibility result. Checked: not inspected. Counterexample unresolved; continue only the investigation.`,
      nextExpected: 'Identify the precise missing compatibility check and its location.' }
    const renewed = await h.post({ action: 'renew', expectedGeneration: 4, judgment: third })
    expect(renewed).toMatchObject({ paths: [], opaqueTools: [], lastRenewal: third })
    await h.restart()
    const restored = await h.post({ action: 'status' })
    expect(restored).toMatchObject({ status: 'RESTARTED', lastRenewal: third })
    expect(restored?.lastRenewal).toEqual(renewed?.lastRenewal)
  } finally { await h.close() }
})
