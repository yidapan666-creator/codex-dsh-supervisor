import { describe, expect, it } from 'vitest'
import { ReviewIssues, reviewIssuesFromEvents } from '../src/review-issues.js'
import { rootReviewIssues } from '../src/index.js'
import { reviewEvidenceError, type ReviewEvidence } from '../src/review-evidence.js'
import { reviewEvidenceSchema } from '../../mcp-server/src/contracts.js'

const evidence = (extra: Partial<ReviewEvidence> = {}): ReviewEvidence => ({ criteria: [], planChanges: [], negativeEvidence: [], evidencePaths: [], omitted: { criteria: 0, planChanges: 0, negativeEvidence: 0, evidencePaths: 0 }, ...extra })
const runId = '11111111-1111-4111-8111-111111111111'
const secondRunId = '22222222-2222-4222-8222-222222222222'
const packet = (seq: number, id = runId, parentRunId?: string) => ({ type: 'user/message', seq, data: { content: [{ type: 'text', text: `<dsh-supervised-task>${JSON.stringify({ schemaVersion: 2, sessionId: 'root', runId: id, parentRunId, completionToken: id, objective: 'Fixture', writerMode: 'writer', supervisionMode: 'reviewed' })}</dsh-supervised-task>` }] } })
const record = (seq: number, reviewEvidence: ReviewEvidence, run = runId, accepted = true) => {
  const progress = { sessionId: 'root', runId: run, reviewEvidence }
  return [
    { type: 'tool/call', seq, data: { name: 'supervisor_progress', callId: `p${seq}`, arguments: JSON.stringify(progress) } },
    { type: 'tool/result', seq: seq + 1, data: { message: { source: { callId: `p${seq}` }, content: [{ type: 'tool-result', isError: false, content: [{ type: 'text', text: JSON.stringify({ accepted, progress }) }] }] } } },
  ]
}

describe('durable review issue ledger', () => {
  it('preserves an omitted failure until its stable ID has an explicit evidenced resolution', () => {
    const events = record(1, evidence({ negativeEvidence: ['Compatibility not checked.'] }))
    events.push(...record(3, evidence()))
    const reopened = reviewIssuesFromEvents(events, 'root', new Set([runId]))
    expect(reopened.view()).toMatchObject({ openCount: 1, invalidRecords: 0 })
    const issue = reopened.view().entries[0]!
    expect(reviewIssuesFromEvents(events, 'root', new Set([runId])).view().entries[0]?.id).toBe(issue.id)
    events.push(...record(5, evidence({ issueUpdates: [{ ...issue, extra: true } as never] })))
    expect(reviewIssuesFromEvents(events, 'root', new Set([runId])).view()).toMatchObject({ openCount: 1, invalidRecords: 1 })
    const valid = record(5, evidence({ issueUpdates: [{ id: issue.id, status: 'resolved', expectedRevision: 1, summary: issue.summary, evidence: 'Compatibility check passed; see tests/api.spec.ts.' }] }))
    expect(reviewIssuesFromEvents([...events.slice(0, 4), ...valid], 'root', new Set([runId])).view().openCount).toBe(0)
  })
  it('retains unmet criteria and omitted negative evidence when later prose claims success', () => {
    const a = new ReviewIssues()
    a.apply(evidence({ criteria: [{ workstreamId: 'API', doneWhenIndex: 0, status: 'unmet', evidence: 'Test not run.' }], omitted: { criteria: 0, planChanges: 0, negativeEvidence: 2, evidencePaths: 0 } }), 1)
    a.apply(evidence({ criteria: [{ workstreamId: 'API', doneWhenIndex: 0, status: 'met', evidence: 'Worker says complete.' }] }), 2)
    expect(a.view().entries.map(i => i.id)).toEqual(['CRIT-API-0', 'OMITTED-NEGATIVE'])
  })
  it('rejects unknown/conflicting resolutions atomically and keeps bounded previews lossless', () => {
    const a = new ReviewIssues()
    for (let i = 0; i < 20; i++) a.apply(evidence({ issueUpdates: [{ id: `ISSUE-${i}`, status: 'open', summary: `Failure ${i}`, evidence: 'Observed failure.' }] }), i)
    expect(a.view()).toMatchObject({ openCount: 20, omitted: 4 })
    expect(a.view().entries).toHaveLength(16)
    expect(() => a.apply(evidence({ issueUpdates: [
      { id: 'ISSUE-0', status: 'resolved', expectedRevision: 1, summary: 'Failure 0', evidence: 'Fixed.' },
      { id: 'UNKNOWN', status: 'resolved', expectedRevision: 1, summary: 'Unknown', evidence: 'Claimed fixed.' },
    ] }), 22)).toThrow('unknown')
    expect(a.view().openCount).toBe(20)
    expect(() => a.apply(evidence({ negativeEvidence: ['Failure 0'], issueUpdates: [{ id: 'ISSUE-0', status: 'resolved', expectedRevision: 1, summary: 'Failure 0', evidence: 'Contradictory resolution.' }] }), 23)).toThrow('Conflicting')
  })
  it('accepts only paired successful exact-run records and inherits only linked predecessor runs', () => {
    const events = [packet(0), ...record(1, evidence({ negativeEvidence: ['Unresolved predecessor issue.'] })), packet(3, secondRunId, runId), ...record(4, evidence(), secondRunId)]
    expect(rootReviewIssues({ header: { id: 'root' }, events } as never).view().openCount).toBe(1)
    events[3] = packet(3, secondRunId)
    expect(rootReviewIssues({ header: { id: 'root' }, events } as never).view().openCount).toBe(0)
    const rejected = record(6, evidence({ negativeEvidence: ['Rejected report.'] }), secondRunId, false)
    expect(reviewIssuesFromEvents([...events, ...rejected], 'root', new Set([secondRunId])).view().openCount).toBe(0)
    expect(reviewIssuesFromEvents(events, 'other-session', new Set([runId])).view().openCount).toBe(0)
    expect(reviewIssuesFromEvents(record(6, evidence({ negativeEvidence: ['Call only.'] })).slice(0, 1), 'root', new Set([runId])).view().openCount).toBe(0)
  })
  it('keeps Host and MCP issue-update validation aligned', () => {
    const good = { id: 'API-1', status: 'resolved', expectedRevision: 1, summary: 'Compatibility', evidence: 'Focused check passed.' }
    for (const update of [{ ...good, evidence: '' }, { ...good, id: '../other' }, { ...good, extra: true }, { ...good, summary: ' '.repeat(10) }]) {
      expect(reviewEvidenceError(evidence({ issueUpdates: [update as never] }))).toBeDefined()
      expect(reviewEvidenceSchema.safeParse(evidence({ issueUpdates: [update as never] })).success).toBe(false)
    }
    expect(reviewEvidenceError(evidence({ issueUpdates: [good as never] }))).toBeUndefined()
    expect(reviewEvidenceSchema.safeParse(evidence({ issueUpdates: [good as never] })).success).toBe(true)
  })
})

it('migrates accepted legacy closures but rejects unversioned closure after versioned progress', () => {
  const open = { id: 'API-LEGACY', status: 'open' as const, summary: 'Legacy failure', evidence: 'Legacy evidence.' }
  const closed = { ...open, status: 'resolved' as const, evidence: 'Legacy fix verified.' }
  const events = [...record(1, evidence({ issueUpdates: [open] })), ...record(3, evidence({ issueUpdates: [closed] }))]
  // Repeated legacy closure was valid before versioning; it must remain replayable.
  events.push(...record(5, evidence({ issueUpdates: [closed] })))
  expect(reviewIssuesFromEvents(events, 'root', new Set([runId])).view()).toMatchObject({ openCount: 0, invalidRecords: 0 })
  const versioned = record(7, evidence({ issueUpdates: [{ ...open, evidence: 'New case fails.' }] }))
  const data = versioned[1]!.data as { message: { content: Array<{ content: Array<{ text: string }> }> } }
  const block = data.message.content[0]!.content[0]!
  block.text = JSON.stringify({ ...JSON.parse(block.text), reviewIssues: { schemaVersion: 2 } })
  events.push(...versioned, ...record(9, evidence({ issueUpdates: [closed] })))
  expect(reviewIssuesFromEvents(events, 'root', new Set([runId])).view()).toMatchObject({ openCount: 1, invalidRecords: 1 })
})

it('Host and MCP reject missing, fractional and stale-shape resolution revisions', () => {
  const base = { id: 'API-1', status: 'resolved', summary: 'Compatibility', evidence: 'Check passed.' }
  for (const expectedRevision of [undefined, 0, -1, 1.5, '1']) {
    const value = evidence({ issueUpdates: [{ ...base, ...expectedRevision === undefined ? {} : { expectedRevision } } as never] })
    expect(reviewEvidenceError(value)).toBeDefined()
    expect(reviewEvidenceSchema.safeParse(value).success).toBe(false)
  }
})

it('issue revision survives repeated open reports and advances for new evidence and reopening', () => {
  const ledger = new ReviewIssues()
  const open = { id: 'API-1', status: 'open' as const, summary: 'Compatibility', evidence: 'Case fails.' }
  ledger.apply(evidence({ issueUpdates: [open] }), 1)
  ledger.apply(evidence({ issueUpdates: [open] }), 2)
  expect(ledger.view().entries[0]?.revision).toBe(1)
  ledger.apply(evidence({ issueUpdates: [{ ...open, evidence: 'A different case fails.' }] }), 3)
  expect(ledger.view().entries[0]?.revision).toBe(2)
  ledger.apply(evidence({ issueUpdates: [{ ...open, status: 'resolved', expectedRevision: 2, evidence: 'Both cases now pass.' }] }), 4)
  ledger.apply(evidence({ issueUpdates: [open] }), 5)
  expect(ledger.view().entries[0]?.revision).toBe(4)
})

it('identical open evidence preserves pagination and the material evidence boundary', () => {
  const ledger = new ReviewIssues()
  for (let i = 0; i < 18; i++) ledger.apply(evidence({ issueUpdates: [{ id: `ISSUE-${i}`, status: 'open', summary: `Issue ${i}`, evidence: 'Same evidence.' }] }), i + 1)
  const first = ledger.view(); const cursor = first.nextCursor!
  const before = JSON.stringify([...ledger.issues])
  ledger.apply(evidence({ issueUpdates: [{ id: 'ISSUE-0', status: 'open', summary: 'Issue 0', evidence: 'Same evidence.' }] }), 30)
  expect(JSON.stringify([...ledger.issues])).toBe(before)
  expect(ledger.view()).toEqual(first)
  expect(ledger.view(cursor).entries.map(i => i.id)).toEqual(['ISSUE-16', 'ISSUE-17'])
  ledger.apply(evidence({ issueUpdates: [{ id: 'ISSUE-0', status: 'open', summary: 'Issue 0', evidence: 'New counterexample.' }] }), 31)
  expect(ledger.view().lastChangedSeq).toBe(31)
  expect(() => ledger.view(cursor)).toThrow('Stale issue cursor')
})
