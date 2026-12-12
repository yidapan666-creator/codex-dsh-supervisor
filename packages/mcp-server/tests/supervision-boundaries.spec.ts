import { expect, it } from 'vitest'
import { managerWith, packet, initial, handoff, event } from './supervision.fixture.js'
import { FakeApi } from './host.fake.js'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'

it.each(['plain', 'copied-root', 'child-packet'])('Gateway completion and child observation under %s prompt', async kind => {
  const api = new FakeApi()
  const current = { ...packet, executionReviewContract: 'execution-lease-v1' }
  api.addRow('s1', { cwd: '/fixture', running: false, events: [...initial({ executionReviewContract: 'execution-lease-v1' }), ...handoff()] })
  const childPacket = kind === 'copied-root' ? current : { ...current, sessionId: 'child', runId: '22222222-2222-4222-8222-222222222222' }
  api.addChild('s1', 'child', { running: true, events: [
    { ...event('user/message', 0, { content: [{ type: 'text', text: kind === 'plain' ? 'Implement the assigned work.' : `<dsh-supervised-task>${JSON.stringify(childPacket)}</dsh-supervised-task>` }] }), time: 120_000 },
    { ...event('turn/start', 1, { turn: 1 }), time: 120_001 },
  ] })
  const m = managerWith(api)
  const observed = await m.recover({ sessionId: 's1', runId: packet.runId })
  const catalog = await m.agents({ sessionId: 's1', runId: packet.runId })
  expect(observed.status).toBe('WAITING'); expect(catalog.entries).toHaveLength(1)
  expect(api.promptCalls).toBe(0)
})

it('late progress invalidates completed handoff at the final boundary', async () => {
  const h = await reviewRuntime()
  try {
    const api = new FakeApi()
    const final = handoff().map(e => {
      const text = JSON.stringify(e).replaceAll('s1', 'root').replaceAll(packet.completionToken, h.address.runId)
      return JSON.parse(text)
    })
    // Host's durable history reports an accepted handoff before a later progress result.
    h.root().events.push(...final.slice(0, 2))
    await h.progress({ criteria: [], planChanges: [], negativeEvidence: ['Late compatibility failure.'], evidencePaths: [], omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 } })
    h.root().events.push({ type: 'turn/end', seq: 10, time: 700_000, data: { turn: 1, reason: { kind: 'completed' } } })
    api.addRow('root', { cwd: '/fixture', running: false, events: h.root().events })
    api.executionControl = async input => (await h.post(input))!
    const observation = await managerWith(api).recover(h.address)
    expect(observation.status).toBe('FAILED')
    expect(observation.executionAuthority?.reviewIssues?.openCount).toBe(1)
  } finally { await h.close() }
})

it('replacement Gateway retrieves later issue pages through production Host control without redispatch', async () => {
  const h = await reviewRuntime()
  try {
    for (let batch = 0; batch < 3; batch++) await h.progress({ criteria: [], planChanges: [], negativeEvidence: [], evidencePaths: [], omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 },
      issueUpdates: Array.from({ length: 6 }, (_, n) => ({ id: `ISSUE-${batch * 6 + n}`, status: 'open', summary: `Issue ${batch * 6 + n}`, evidence: 'Synthetic evidence.' })) })
    const api = new FakeApi(); api.addRow('root', { cwd: '/fixture', running: true, events: h.root().events })
    api.executionControl = async input => (await h.post(input))!
    const first = await managerWith(api).executionControl({ ...h.address, action: 'status' })
    await h.restart()
    const page = await managerWith(api).executionControl({ ...h.address, action: 'status', issueCursor: first.reviewIssues!.nextCursor! })
    expect(page.reviewIssues).toMatchObject({ openCount: 18, omitted: 0 })
    expect(page.reviewIssues?.entries).toHaveLength(2)
    expect(page.generation).toBe(first.generation)
    expect(api.promptCalls).toBe(0)
  } finally { await h.close() }
})

it('replacement observation exposes the outstanding expectation alongside newer worker progress without redispatch', async () => {
  const h = await reviewRuntime()
  try {
    const api = new FakeApi()
    api.executionControl = async input => (await h.post(input))!
    api.addRow('root', { cwd: '/fixture', running: true, events: h.root().events })
    const first = managerWith(api)
    const judgment = { asOfSeq: 1, decision: 'continue' as const, workstreamId: 'API', doneWhenIndex: 0,
      evidence: 'Host: turn started. Checked: not inspected. Counterexample: older client compatibility unknown; investigation only.',
      nextExpected: 'Report compatibility evidence for the older client.' }
    const granted = await first.executionControl({ ...h.address, action: 'grant', expectedGeneration: 0, phase: 'API: investigate', paths: [], judgment })
    await h.progress({ criteria: [], planChanges: [], negativeEvidence: [], evidencePaths: [], omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 } })
    first.stopClients()
    await h.restart()
    api.addRow('root', { cwd: '/fixture', running: true, events: h.root().events })
    const observed = await managerWith(api).recover(h.address)
    expect(observed.asOfSeq).toBeGreaterThan(judgment.asOfSeq)
    expect(observed.supervisorProgress?.nextAction).toBe('Check compatibility.')
    expect(observed.executionAuthority).toMatchObject({ status: 'RESTARTED', lastRenewal: judgment })
    expect(observed.executionAuthority?.lastRenewal).toEqual(granted.lastRenewal)
    expect(api.promptCalls).toBe(0)
  } finally { await h.close() }
})
