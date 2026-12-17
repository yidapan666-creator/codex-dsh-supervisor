import { describe, expect, it, vi } from 'vitest'
import { cliAdmissionProfile, createServer, toolFailureEnvelope } from '../src/server.js'
import { createPlanReview } from '../src/plan-review.js'

const task = {
  requestId: '4c6cf768-39a3-492d-bbd9-afd14d554dc8',
  sessionId: 'review-fixture',
  projectDigest: 'a'.repeat(64),
  objective: 'Inspect the test fixture',
  writerMode: 'read_only' as const,
  supervisionMode: 'delegated' as const,
  authority: { maxDirectChildren: 0 },
  tokenBudget: { maxTokens: 1000, minimumStartTokens: 500 },
}

function ready(result: ReturnType<ReturnType<typeof createPlanReview>['preview']>) {
  if (result.status !== 'READY') throw new Error('Expected ready preview')
  return result
}

describe('plan lifecycle', () => {
  it('refreshes an identical request and keeps both digests stable', () => {
    let now = 10
    const plan = createPlanReview(() => now)
    expect(() => plan.check(task, undefined)).toThrow(expect.objectContaining({ code: 'PLAN_REVIEW_MISSING' }))
    const base = ready(plan.preview(task))
    expect(base).toMatchObject({ reviewAuthority: 'conversation_only', modelCallsUsed: 0,
      review: { scopeAndLimits: { minimumStartTokens: 500, maxTokens: 1000 } } })
    now = Date.parse(base.expiresAt)
    expect(() => plan.check(task, base.reviewDigest)).toThrow(expect.objectContaining({ code: 'PLAN_REVIEW_EXPIRED' }))
    const refreshed = ready(plan.preview(task))
    expect(refreshed.reviewDigest).toBe(base.reviewDigest)
    expect(refreshed.executionDigest).toBe(base.executionDigest)
    expect(Date.parse(refreshed.expiresAt)).toBeGreaterThan(now)
    expect(() => plan.check(task, refreshed.reviewDigest)).not.toThrow()
  })

  it('binds displayed wording and budget separately', () => {
    const plan = createPlanReview()
    const options = [{ id: 'EXTRA', title: 'Summarize expected results', tradeoff: 'Extra work' }]
    const first = ready(plan.preview(task, options))
    const changedCopy = ready(plan.preview(task, [{ ...options[0]!, title: 'Summarize uncertainty' }]))
    expect(changedCopy.reviewDigest).not.toBe(first.reviewDigest)
    expect(changedCopy.executionDigest).toBe(first.executionDigest)
    expect(changedCopy.review).toMatchObject({ replacesVersion: first.reviewDigest, executionChanged: false, changedSections: ['options'] })
    expect(() => plan.check(task, first.reviewDigest)).toThrow(expect.objectContaining({ code: 'PLAN_REVIEW_CHANGED' }))
    const changed = { ...task, tokenBudget: { maxTokens: 1000, minimumStartTokens: 750 } }
    const revised = ready(plan.preview(changed))
    expect(revised.executionDigest).not.toBe(changedCopy.executionDigest)
    expect(revised.review.changedScopeOrLimits?.after.minimumStartTokens).toBe(750)
    expect(() => plan.check(task, revised.reviewDigest)).toThrow(expect.objectContaining({ code: 'PLAN_REVIEW_CHANGED' }))
    expect(() => plan.check(changed, revised.reviewDigest)).not.toThrow()
  })

  it('identifies a newly changed deliverable and acceptance without exposing the old contents', () => {
    const plan = createPlanReview()
    const brief = { deliverable:'Initial fixture report',workstreams:[{id:'A',outcome:'Read facts',delegation:'root' as const,doneWhen:['Report two facts']}],integration:['Review evidence'] }
    const first = ready(plan.preview({...task,executionBrief:brief}))
    const next = {...task,executionBrief:{...brief,deliverable:'Revised report'},acceptanceCriteria:['Confirm the source basename']}
    const updated = ready(plan.preview(next))
    expect(updated.review).toMatchObject({changedSections:['deliverable','acceptance'],executionChanged:true,replacesVersion:first.reviewDigest})
    expect(JSON.stringify(updated.review)).not.toContain('Initial fixture report')
    expect(() => plan.check(next,first.reviewDigest)).toThrow(expect.objectContaining({code:'PLAN_REVIEW_CHANGED'}))
  })

  it('forwards only the version verified by the server to internal Work metadata', async () => {
    const dispatch=vi.fn(async () => ({ ok:true }))
    const server=createServer({task:dispatch} as never,{profile:'supervised'})
    type Reply={ isError?:boolean, structuredContent?:Record<string,unknown> }
    type Handler={ handler:(input:object,extra:object)=>Promise<Reply> }
    const tools=(server as unknown as {_registeredTools:Record<string,Handler>})._registeredTools
    const draft=await tools.dsh_plan_review!.handler({task},{})
    const shown=draft.structuredContent?.reviewDigest
    expect(typeof shown).toBe('string')
    expect((await tools.dsh_task!.handler({...task,reviewDigest:'0'.repeat(64)},{})).isError).toBe(true)
    expect(dispatch).not.toHaveBeenCalled()
    expect((await tools.dsh_task!.handler({...task,reviewDigest:shown},{})).isError).toBeUndefined()
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({...task,workPlanBudgetReviewed:true,workPlanReviewDigest:shown})
  })

  it('keeps an approved budget floor failure machine-readable without copying arbitrary error facts', () => {
    const issue=Object.assign(new Error('Inspect a lower budget'),{code:'REPLAN_BUDGET_CHANGED',minimumStartTokens:12000,availableStartTokens:2000,debug:'internal'})
    const answer=toolFailureEnvelope(issue)
    expect(answer).toMatchObject({failure:{kind:'PROTOCOL_ERROR',code:'REPLAN_BUDGET_CHANGED',minimumStartTokens:12000,availableStartTokens:2000,retryable:false}})
    expect(JSON.stringify(answer)).not.toContain('internal')
  })

  it('rejects an invalid floor and defaults the public CLI to preview-only', () => {
    expect(() => createPlanReview().preview({ ...task, tokenBudget: { maxTokens: 10, minimumStartTokens: 11 } }))
      .toThrow('minimumStartTokens')
    expect(cliAdmissionProfile(undefined)).toBe('preview-only')
    expect(cliAdmissionProfile('supervised')).toBe('supervised')
    expect(cliAdmissionProfile('legacy')).toBe('legacy')
    expect(() => cliAdmissionProfile('unexpected')).toThrow('DSH_GATE_MCP_PROFILE')
  })
})
