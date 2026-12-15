import { describe, expect, it } from 'vitest'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'
import { observationSchema, type DshEvent } from '../src/contracts.js'
import { REVIEW_STEP_INTERVAL } from '../src/plan-check.js'
import { FakeApi } from './host.fake.js'
import { event, managerWith, initial, packet, progress, risk, handoff } from './supervision.fixture.js'

const judgment = { asOfSeq: 1, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0,
  evidence: 'Supervisor-only assessment', nextExpected: 'Run the compatibility check against the previous client.' }
const evidence = (status?: 'unknown' | 'met' | 'unmet', changes: string[] = []) => ({
  criteria: status ? [{ workstreamId: 'API', doneWhenIndex: 0, status, evidence: 'claim ' + status }] : [],
  planChanges: changes, negativeEvidence: [], evidencePaths: [],
  omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 },
})
async function fixture() {
  const h = await reviewRuntime()
  const api = new FakeApi()
  api.executionControl = async input => (await h.post(input))!
  const manager = managerWith(api)
  const sync = () => api.addRow('root', { running: true, events: h.root().events })
  const grant = () => h.post({ action: 'grant', expectedGeneration: 0, phase: 'API', paths: [], judgment })
  const wait = async (afterAsOfSeq = 1, timeoutMs = 0) => {
    sync()
    return observationSchema.parse(await manager.wait({ ...h.address, afterAsOfSeq, timeoutMs }))
  }
  const steps = (count: number) => {
    for (let n = 0; n < count; n++) {
      const seq = h.root().events.at(-1)!.seq + 1
      h.root().events.push(event('step/end', seq, { turn: 1, step: seq }))
    }
  }
  return { h, api, manager, grant, wait, steps }
}

describe('same-run plan checks', () => {
  it('shares the active criterion with Root and Codex, withholds private assessment and drops inactive targets', async () => {
    const { h, manager, grant, wait } = await fixture()
    try {
      await grant()
      const output = await h.progress(evidence('unknown'))
      expect(output.supervisorTarget).toEqual({ generation: 1, asOfSeq: 1, workstreamId: 'API',
        doneWhenIndex: 0, nextExpected: judgment.nextExpected })
      expect(JSON.stringify(output)).not.toContain(judgment.evidence)
      const observed = await wait()
      expect(observed.status).toBe('WAITING')
      expect(observed.planCheck?.focus).toMatchObject({ nextExpected: judgment.nextExpected,
        doneWhen: 'Compatibility checked.', latestClaim: { status: 'unknown', seq: 3 } })
      expect((await manager.reviewContext({ ...h.address, asOfSeq: 3 })).planCheck).toEqual(observed.planCheck)
      await h.post({ action: 'renew', expectedGeneration: 1, judgment: { ...judgment, asOfSeq: 3, nextExpected: 'Check v2.' } })
      expect((await h.progress(evidence('met'))).supervisorTarget).toMatchObject({ generation: 2, nextExpected: 'Check v2.' })
      await h.post({ action: 'pause', expectedGeneration: 2 })
      expect(await h.progress(evidence())).not.toHaveProperty('supervisorTarget')
    } finally { await h.close() }
  })

  it.each(['unknown', 'unmet'] as const)('reconstructs met → %s across a renewal, unrelated progress, and MCP replacement', async status => {
    const { h, api, manager, grant, wait } = await fixture()
    try {
      await grant()
      await h.progress(evidence('met'))
      await h.post({ action: 'renew', expectedGeneration: 1, judgment: { ...judgment, asOfSeq: 3 } })
      await h.progress(evidence(status))
      await h.progress(evidence())
      const observed = await wait(7, 300_000)
      expect(observed).toMatchObject({ status: 'SUPERVISOR_REQUIRED', boundarySeq: 5,
        decision: { timing: 'immediate', audience: 'supervisor', reasonCode: 'WORKER_CRITERION_REGRESSED' },
        planCheck: { reportedRegression: { previous: { seq: 3, status: 'met' }, current: { seq: 5, status },
          doneWhen: 'Compatibility checked.' } } })
      manager.stopClients()
      const replacement = managerWith(api)
      expect((await replacement.recover(h.address)).planCheck).toEqual(observed.planCheck)
      await h.post({ action: 'renew', expectedGeneration: 2, judgment: { ...judgment, asOfSeq: 7 } })
      const resumed = await replacement.wait({ ...h.address, timeoutMs: 0 })
      expect(resumed.status).toBe('WAITING')
      expect(resumed.planCheck?.reportedRegression).toBeUndefined()
      expect(api.promptCalls).toBe(0)
    } finally { await h.close() }
  })

  it('surfaces a missed plan delta without requiring another worker message or inferring a scope change', async () => {
    const { h, grant, wait } = await fixture()
    try {
      await grant()
      await h.progress(evidence(undefined, ['Use a compatibility adapter.']))
      await h.progress(evidence())
      const before = await h.post({ action: 'status' })
      expect(await wait(5, 300_000)).toMatchObject({ status: 'SUPERVISOR_REQUIRED', boundarySeq: 3,
        decision: { reasonCode: 'WORKER_PLAN_CHANGED', audience: 'supervisor' },
        planCheck: { reportedChange: { seq: 3, planChanges: ['Use a compatibility adapter.'] } } })
      expect(await h.post({ action: 'status' })).toEqual(before)
      h.root().events.push(event('user/message', 6, { content: [{ type: 'text', text: 'Keep the current public API.' }] }))
      expect((await wait()).status).toBe('WAITING')
    } finally { await h.close() }
  })

  it('honors the same custom reminder in wait and read-only review context', async () => {
    const { h, grant, wait, steps, manager } = await fixture()
    try {
      const message = h.root().events[0]!.data as {content: Array<{text:string}>}
      message.content[0]!.text = message.content[0]!.text.replace('"workstreams":', '"reviewEverySteps":3,"workstreams":')
      await grant()
      steps(2)
      expect((await wait()).status).toBe('WAITING')
      steps(1)
      const observed = await wait()
      expect(observed.decision?.reasonCode).toBe('PLAN_EVIDENCE_DUE')
      expect((await manager.reviewContext({...h.address,asOfSeq:observed.asOfSeq})).planCheck).toEqual(observed.planCheck)
      expect((await wait(observed.asOfSeq)).status).toBe('WAITING')
    } finally { await h.close() }
  })

  it('counts completed steps, ignores stream volume, and suppresses a delivered reminder until a new interval', async () => {
    const { h, grant, wait, steps } = await fixture()
    try {
      await grant()
      for (let i = 2; i < 52; i++) h.root().events.push(event('assistant/chunk', i, {}))
      steps(REVIEW_STEP_INTERVAL - 1)
      expect((await wait()).status).toBe('WAITING')
      steps(1)
      const boundary = await wait(1, 300_000)
      expect(boundary.decision?.reasonCode).toBe('PLAN_EVIDENCE_DUE')
      expect(boundary.planCheck?.stepsSinceEvidence).toBe(REVIEW_STEP_INTERVAL)
      expect((await wait(boundary.asOfSeq)).status).toBe('WAITING')
      steps(REVIEW_STEP_INTERVAL)
      expect((await wait(boundary.asOfSeq)).decision?.reasonCode).toBe('PLAN_EVIDENCE_DUE')
      await h.progress(evidence('met'))
      expect(await wait()).toMatchObject({ status: 'WAITING', planCheck: { stepsSinceEvidence: 0 } })
      steps(REVIEW_STEP_INTERVAL - 1)
      await h.progress({ ...evidence('met'), criteria: [{ ...evidence('met').criteria[0], evidence: 'Reworded claim' }] })
      steps(1)
      expect((await wait()).decision?.reasonCode).toBe('PLAN_EVIDENCE_DUE')
    } finally { await h.close() }
  })

  it('does not restart review cadence on generated context or a compaction summary', async () => {
    const { h, grant, wait, steps } = await fixture()
    try {
      await grant()
      steps(REVIEW_STEP_INTERVAL - 1)
      for (const plugin of ['compact', '@deepseek-ai/dsh-system-prompt']) {
        const events = h.root().events
        events.push(event('user/message', events.at(-1)!.seq + 1, {
          source: { kind: 'plugin', plugin }, content: [{ type: 'text', text: 'Historical checkpoint' }],
        }))
      }
      steps(1)
      expect((await wait()).decision?.reasonCode).toBe('PLAN_EVIDENCE_DUE')
    } finally { await h.close() }
  })

  it('leaves closed authority, high risk, delegated and terminal outcomes in charge', async () => {
    const { h, api, manager, grant, wait } = await fixture()
    try {
      await grant()
      await h.progress(evidence(undefined, ['Reconsider adapter.']))
      await h.post({ action: 'pause', expectedGeneration: 1 })
      expect((await wait()).decision?.reasonCode).toBe('EXECUTION_AUTHORITY_REQUIRED')
      await h.call('supervisor_progress', { ...risk, ...h.address })
      expect((await wait()).decision?.reasonCode).toBe('REPORTED_HIGH_RISK')
      const change = progress(2, { ...risk, riskLevel: 'low', reviewEvidence: { ...evidence(undefined, ['Change']), criteria: [] } })
      const observe = (events: DshEvent[]) => {
        api.addRow(packet.sessionId, { running: true, events })
        return manager.wait({ sessionId: packet.sessionId, runId: packet.runId, timeoutMs: 0 })
      }
      expect((await observe([...initial({ supervisionMode: 'delegated' }), ...change])).status).toBe('WAITING')
      expect((await observe([...initial(), ...change, ...handoff()])).status).toBe('COMPLETED')
    } finally { await h.close() }
  })
})
