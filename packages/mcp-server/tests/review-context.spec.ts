import { describe, expect, it, vi } from 'vitest'
import { reviewRuntime } from '../../dsh-supervisor-tools/tests/review-runtime.fixture.js'
import { ExecutionAuthority, MemoryExecutionStore } from '../../dsh-supervisor-tools/src/execution-authority.js'
import { buildReviewContext, reviewContextSchema } from '../src/review-context.js'
import { FakeApi } from './host.fake.js'
import { managerWith, event, result, state } from './supervision.fixture.js'
import { createServer } from '../src/server.js'
import { postExecutionControl } from '../src/execution-control.js'

const evidence = {
  criteria: [{ workstreamId: 'API', doneWhenIndex: 0, status: 'met', evidence: 'Worker claims compatibility checked.' }],
  planChanges: [], negativeEvidence: [], evidencePaths: ['src/api.ts'],
  omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 },
}

async function fixture() {
  const h = await reviewRuntime()
  const api = new FakeApi()
  api.executionControl = async input => (await h.post(input))!
  const sync = () => api.addRow(h.address.sessionId, { cwd: '/fixture', running: true, events: h.root().events })
  sync()
  const input = () => ({ ...h.address, asOfSeq: h.root().events.at(-1)!.seq })
  return { h, api, sync, input, manager: managerWith(api) }
}

describe('read-only review context across Gateway, HostConnection and production Host control', () => {
  it('exposes a structured read-only MCP tool and passes its exact input to the working projection', async () => {
    const f = await fixture()
    try {
      const server = createServer(f.manager)
      const tool = (server as unknown as { _registeredTools: Record<string, {
        annotations: { readOnlyHint: boolean }; handler: (input: object, extra: object) => Promise<{ structuredContent: unknown }>
      }> })._registeredTools.dsh_review_context!
      expect(tool.annotations.readOnlyHint).toBe(true)
      const response = await tool.handler(f.input(), {})
      expect(reviewContextSchema.parse(response.structuredContent)).toMatchObject({ ...f.input(), modelCallsUsed: 0 })
      expect(f.api.promptCalls).toBe(0)
    } finally { await f.h.close() }
  })

  it('retains omitted issues, criteria and prior expectation across MCP replacement and Host restart', async () => {
    const f = await fixture()
    try {
      await f.h.progress({ ...evidence, negativeEvidence: ['Lost receipt scenario not checked.'] })
      const priorSeq = f.input().asOfSeq
      const judgment = { asOfSeq: priorSeq, decision: 'continue', workstreamId: 'API', doneWhenIndex: 0,
        evidence: 'Checked: not inspected. Investigate receipt handling.', nextExpected: 'Locate evidence for lost receipts.' }
      await f.h.post({ action: 'grant', expectedGeneration: 0, phase: 'API: investigate', paths: [], judgment })
      await f.h.progress(evidence)
      f.sync()
      const controls = vi.spyOn(f.api, 'executionControl')
      const before = await f.h.post({ action: 'status' })
      const first = reviewContextSchema.parse(await f.manager.reviewContext(f.input()))
      expect(first).toMatchObject({
        ...f.input(), modelCallsUsed: 0,
        baseline: { source: 'ADMITTED_TASK', executionBrief: { workstreams: [{ id: 'API', doneWhen: ['Compatibility checked.'] }] } },
        worker: { source: 'WORKER_DECLARATION', progress: { reviewEvidence: { negativeEvidence: [] } } },
        host: { issues: { openCount: 1 }, activity: { fromAsOfSeq: priorSeq }, scope: 'ROOT_ONLY' },
        authority: { generation: before!.generation },
        supervisor: { previousExpectation: judgment, inspectionPerformedByThisTool: false },
      })
      expect(first.host.issues.entries[0]?.summary).toContain('Lost receipt')
      expect(controls.mock.calls.every(([c]) => c.action === 'status' && c.asOfSeq === first.asOfSeq)).toBe(true)
      expect(await f.h.post({ action: 'status' })).toEqual(before)
      f.manager.stopClients()
      expect(await managerWith(f.api).reviewContext(f.input())).toEqual(first)
      await f.h.restart(); f.sync()
      const restarted = await managerWith(f.api).reviewContext(f.input())
      expect(restarted.supervisor.previousExpectation).toEqual(first.supervisor.previousExpectation)
      expect(restarted.decisionHistory).toEqual(first.decisionHistory)
      expect(restarted.decisionHistory.entries[0]).toMatchObject({ action: 'grant', judgment })
      expect(restarted.host.issues).toEqual(first.host.issues)
      expect(restarted.authority.status).toBe('RESTARTED')
      expect(f.api.promptCalls).toBe(0)
    } finally { await f.h.close() }
  })

  it('rejects stale/foreign observations and cursors without granting or redispatching', async () => {
    const f = await fixture()
    try {
      await f.h.progress(evidence); f.sync()
      await expect(f.manager.reviewContext({ ...f.input(), asOfSeq: 1 })).rejects.toThrow('observation')
      await expect(f.manager.reviewContext({ ...f.input(), runId: '33333333-3333-4333-8333-333333333333' })).rejects.toThrow('run')
      await expect(f.manager.reviewContext({ ...f.input(), afterAsOfSeq: f.input().asOfSeq + 1 })).rejects.toThrow('cursor')
      await expect(f.manager.reviewContext({ ...f.input(), afterAsOfSeq: -1 })).rejects.toThrow()
      expect(f.api.promptCalls).toBe(0)
      expect(await f.h.post({ action: 'status' })).toMatchObject({ generation: 0 })
    } finally { await f.h.close() }
  })

  it('Host rejects an event advance between snapshot and status instead of returning a mixed view', async () => {
    const f = await fixture()
    try {
      const input = f.input()
      f.api.executionControl = async command => {
        await f.h.progress(evidence)
        await f.h.post(command, 409)
        throw new Error('Review boundary changed')
      }
      await expect(f.manager.reviewContext(input)).rejects.toThrow('boundary changed')
      expect(f.api.promptCalls).toBe(0)
    } finally { await f.h.close() }
  })

  it('pages actual decisions through the Gateway at one event boundary; a new decision invalidates the cursor without an event', async () => {
    const f = await fixture()
    try {
      for (let expectedGeneration = 0; expectedGeneration < 10; expectedGeneration++) await f.h.post({
        action: 'pause', expectedGeneration, asOfSeq: f.input().asOfSeq, evidence: `Check compatibility before resuming (${expectedGeneration}).`,
      })
      const first = await f.manager.reviewContext(f.input())
      expect(first.decisionHistory).toMatchObject({ recordedCount: 10, remainingCount: 2 })
      const page = await f.manager.reviewContext({ ...f.input(), historyCursor: first.decisionHistory.nextCursor })
      expect(page.decisionHistory.entries.map(e => e.generation)).toEqual([2, 1])
      expect(page.authority.generation).toBe(10)
      await f.h.restart(); f.sync()
      expect((await managerWith(f.api).reviewContext({ ...f.input(), historyCursor: first.decisionHistory.nextCursor })).decisionHistory).toEqual(page.decisionHistory)
      await f.h.post({ action: 'revise', expectedGeneration: 10, asOfSeq: -1, evidence: 'Wrong boundary.' }, 409)
      await f.h.post({ action: 'revise', expectedGeneration: 10, asOfSeq: 999, evidence: 'Future boundary.' }, 409)
      await f.h.post({ action: 'revise', expectedGeneration: 10, asOfSeq: f.input().asOfSeq, evidence: 'Investigate the compatibility branch.' })
      await expect(f.manager.reviewContext({ ...f.input(), historyCursor: first.decisionHistory.nextCursor })).rejects.toThrow()
      expect((await f.manager.reviewContext(f.input())).decisionHistory.entries[0]?.action).toBe('revise')
      expect(f.api.promptCalls).toBe(0)
    } finally { await f.h.close() }
  })

  it('fails closed when a Host omits its boundary proof or returns another run', async () => {
    const f = await fixture()
    try {
      const authority = (await f.h.post({ action: 'status' }))!
      f.api.executionControl = async () => authority
      await expect(f.manager.reviewContext(f.input())).rejects.toThrow('Host-validated')
      f.api.executionControl = async () => ({ ...authority, evidenceAsOfSeq: f.input().asOfSeq, decisionHistory: undefined })
      await expect(f.manager.reviewContext(f.input())).rejects.toThrow('Host-validated')
      f.api.executionControl = async () => ({ ...authority, evidenceAsOfSeq: f.input().asOfSeq, runId: '33333333-3333-4333-8333-333333333333' })
      await expect(f.manager.reviewContext(f.input())).rejects.toThrow('Host-validated')
    } finally { await f.h.close() }
  })

  it('keeps issue overflow explicit and pages at the same event boundary', async () => {
    const f = await fixture()
    try {
      for (let batch = 0; batch < 3; batch++) await f.h.progress({ ...evidence,
        issueUpdates: Array.from({ length: 6 }, (_, i) => ({ id: `I${batch * 6 + i}`, status: 'open', summary: `Unknown ${batch * 6 + i}`, evidence: 'Not checked.' })) })
      f.sync()
      const first = await f.manager.reviewContext(f.input())
      expect(first.host.issues).toMatchObject({ openCount: 18, omitted: 2 })
      const cursor = first.host.issues.nextCursor!
      const page = await f.manager.reviewContext({ ...f.input(), issueCursor: cursor })
      expect(page.host.issues.entries).toHaveLength(2)
      expect(page.authority.generation).toBe(first.authority.generation)
      await f.h.progress({ ...evidence, issueUpdates: [{ id: 'NEW', status: 'open', summary: 'New unknown', evidence: 'Not checked.' }] }); f.sync()
      await f.h.post({ action: 'status', asOfSeq: f.input().asOfSeq, issueCursor: cursor }, 409)
      expect(f.api.promptCalls).toBe(0)
    } finally { await f.h.close() }
  })

  it('excludes raw arguments, outputs, reasoning and task secrets while preserving runtime outcomes', async () => {
    const f = await fixture()
    try {
      f.h.root().events.push(
        event('tool/call', 2, { name: 'bash', callId: 'test', arguments: JSON.stringify({ command: 'pnpm test --filter=PRIVATE_ARGUMENT' }) }),
        result(3, 'test', { stdout: 'PRIVATE_OUTPUT', exitCode: 1 }),
        event('model/message', 4, { content: [{ type: 'reasoning', text: 'PRIVATE_REASONING' }] }),
      )
      f.sync()
      const context = await f.manager.reviewContext(f.input())
      const serialized = JSON.stringify(context)
      for (const marker of ['PRIVATE_ARGUMENT', 'PRIVATE_OUTPUT', 'PRIVATE_REASONING', 'completionToken', 'synthetic-review-runtime-credential']) expect(serialized).not.toContain(marker)
      expect(context.host.activity.tools.deltaCalls).toBe(1)
      expect(context.supervisor.inspectionPerformedByThisTool).toBe(false)
      expect(context.limitations.completionValidation).toBe('USE_WAIT_OR_RECOVER')
    } finally { await f.h.close() }
  })

  it('reports baseline truncation without truncating original doneWhen, and never inspects worker locators', async () => {
    const f = await fixture()
    try {
      const message = f.h.root().events[0]!.data as { content: Array<{ text: string }> }
      const packet = JSON.parse(message.content[0]!.text.replace('<dsh-supervised-task>', '').replace('</dsh-supervised-task>', ''))
      packet.context = 'x'.repeat(3000)
      packet.constraints = Array.from({ length: 20 }, () => 'c'.repeat(300))
      message.content[0]!.text = `<dsh-supervised-task>${JSON.stringify(packet)}</dsh-supervised-task>`
      await f.h.progress(evidence); f.sync()
      const view = await f.manager.reviewContext(f.input())
      expect(view.baseline).toMatchObject({ truncated: true, context: { omittedChars: 952 }, constraints: { omittedItems: 4 } })
      expect(view.baseline.executionBrief?.workstreams[0]?.doneWhen).toEqual(['Compatibility checked.'])
      expect(view.worker.progress?.reviewEvidence?.evidencePaths).toEqual(['src/api.ts'])
      expect(view.limitations.artifactValidation).toBe('NOT_PERFORMED')
    } finally { await f.h.close() }
  })

  it('rejects delegated packets and future supervisor evidence', async () => {
    const f = await fixture()
    try {
      const authority = (await f.h.post({ action: 'status', asOfSeq: 1 }))!
      expect(() => buildReviewContext(state(f.h.root().events), { ...authority, independentReview: {
        verdict: 'ACCEPTED', asOfSeq: 9, evidence: 'Future', recordedAt: 1, source: 'SUPERVISOR_DECLARATION',
      } }, f.input())).toThrow('newer')
      const events = structuredClone(f.h.root().events)
      const message = events[0]!.data as { content: Array<{ text: string }> }
      message.content[0]!.text = message.content[0]!.text.replace('"reviewed"', '"delegated"')
      expect(() => buildReviewContext(state(events), authority, f.input())).toThrow('reviewed')
    } finally { await f.h.close() }
  })
})

describe('anchored authority read serialization', () => {
  it('the HTTP client rejects an older Host that silently ignores the boundary input', async () => {
    const address = { sessionId: 'root', runId: '11111111-1111-4111-8111-111111111111' }
    const a = new ExecutionAuthority(new MemoryExecutionStore())
    const unanchored = await a.inspect(address.sessionId, address.runId)
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(unanchored)))
    try {
      await expect(postExecutionControl('http://fixture', { ...address, action: 'status', asOfSeq: 1 }, 'synthetic-credential')).rejects.toThrow('did not validate')
    } finally { fetch.mockRestore() }
  })

  it('validates after asynchronous store load, never writes, and does not manufacture an anchor without a validator', async () => {
    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    const store = new MemoryExecutionStore()
    vi.spyOn(store, 'read').mockImplementation(async () => { await barrier; return undefined })
    const write = vi.spyOn(store, 'write')
    const a = new ExecutionAuthority(store)
    let currentSeq = 1
    const pending = a.control({ sessionId: 'root', runId: '11111111-1111-4111-8111-111111111111', action: 'status', asOfSeq: 1 }, [], false, {
      validate: () => { if (currentSeq !== 1) throw new Error('changed') },
      reviewIssues: () => { throw new Error('Must not project stale issues') },
    })
    const rejected = expect(pending).rejects.toThrow('changed')
    currentSeq = 2; release(); await rejected
    expect(write).not.toHaveBeenCalled()
    await expect(a.control({ sessionId: 'root', runId: '11111111-1111-4111-8111-111111111111', action: 'status', asOfSeq: 1 }, [], false)).rejects.toThrow('validator')
  })
})

import { guidanceText, projectGuidance } from '../../dsh-supervisor-tools/run-control-protocol.mjs'

it('shares only consumed in-run guidance and keeps accepted attempts within the UTF-8 budget', async () => {
  const f = await fixture()
  try {
    const runId = f.input().runId
    const text = guidanceText({ runId, message: '检查重连', planUpdate: { baseRevision: 0, nextStep: '验证游标' } })
    const message = { content: [{ type: 'text', text }] }
    const call = (seq: number, callId: string, summary: string) => event('tool/call', seq, {
      name: 'supervisor_report_failure', callId, arguments: JSON.stringify({
        failureSignature: 'resume', summary, hypothesis: 'Cursor gap', ignored: 'PRIVATE_ARGUMENT',
      }),
    })
    const receipt = { accepted: true, failureSignature: 'resume', count: 1, budget: 3, exhausted: false }
    const events = f.h.root().events
    events.push(event('agent/inbox/spliced', 2, { inserted: [message] }))
    expect(projectGuidance(events, runId, 0).revision).toBe(0)
    events.push(event('user/message', 3, message), event('user/message', 4, message),
      call(5, 'wrong', 'PRIVATE_BAD'), result(6, 'wrong', { ...receipt, failureSignature: 'other' }),
      call(7, 'large', '重'.repeat(155)), call(8, 'small', 'Duplicate event'), result(9, 'small', receipt),
      result(10, 'large', receipt), call(11, 'pending', 'PRIVATE_PENDING'))
    expect(projectGuidance(events, 'other', 0).revision).toBe(0)
    expect(projectGuidance(events, runId, 4).revision).toBe(0)
    f.sync()
    const view = await f.manager.reviewContext({ ...f.input(), historyBytes: 512 })
    expect(view.planGuidance).toEqual({ revision: 1, conflicts: 1, latest: { seq: 3, message: '检查重连', nextStep: '验证游标' } })
    expect(view.workingHistory).toMatchObject({ omitted: 1, entries: [{ seq: 9, hypothesis: 'Cursor gap' }] })
    expect(view.workingHistory.usedBytes).toBe(Buffer.byteLength(JSON.stringify(view.workingHistory.entries)))
    expect(JSON.stringify(view)).not.toContain('PRIVATE_')
    const full = await f.manager.reviewContext(f.input())
    expect(full.workingHistory.entries.map(e => e.seq)).toEqual([10, 9])
    expect(full.authority.generation).toBe(0)
  } finally { await f.h.close() }
})

it('retains worker negative evidence across later milestones with explicit omissions', async () => {
  const f = await fixture()
  try {
    await f.h.progress({ ...evidence, negativeEvidence: ['Restart reproduced the failure.'],
      omitted: { ...evidence.omitted, negativeEvidence: 2 } })
    await f.h.progress(evidence)
    f.sync()
    expect((await f.manager.reviewContext(f.input())).workingHistory).toMatchObject({
      source: 'WORKER_DECLARATION', omitted: 2, entries: [{ kind: 'negativeEvidence', summary: 'Restart reproduced the failure.' }],
    })
  } finally { await f.h.close() }
})
