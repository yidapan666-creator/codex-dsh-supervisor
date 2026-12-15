import { generatedContext } from '../../dsh-supervisor-tools/run-control-protocol.mjs'
import { evaluateDecision, type DecisionPolicy } from '@dsh-gate/decision-policy'
import type { Observation, PlanCheck, TaskPacketV2, TaskRuntimeState } from './contracts.js'
import type { ExecutionState } from './execution-control.js'
import { acceptedSupervisorProgressRecords, taskBoundarySeq } from './fold.js'

// A local review interval, independent of wall time and the execution lease.
export const REVIEW_STEP_INTERVAL = 12

/** Reconstruct the working agreement from a single run. A claim never grants authority. */
export function projectPlanCheck(
  snapshot: TaskRuntimeState, packet: TaskPacketV2, authority: ExecutionState, asOfSeq: number,
): PlanCheck | undefined {
  const boundary = taskBoundarySeq(snapshot.events)
  if (boundary === undefined || packet.supervisionMode !== 'reviewed' || packet.executionReviewContract !== 'execution-lease-v1'
    || packet.sessionId !== authority.sessionId || packet.runId !== authority.runId
    || !packet.executionBrief || (authority.lastRenewal?.asOfSeq ?? -1) > asOfSeq) return undefined
  const events = snapshot.events.filter(e => e.seq >= boundary && e.seq <= asOfSeq)
  const turn = events.findLast(e => e.type === 'turn/start' || e.type === 'turn/end')
  if (turn?.type !== 'turn/start') return undefined
  const target = authority.lastRenewal
  const sinceSeq = Math.max(turn.seq, target?.asOfSeq ?? -1, events.findLast(e => e.type === 'user/message' && !generatedContext(e))?.seq ?? -1)
  const streams = packet.executionBrief.workstreams
  const criterion = (id: string, index: number) => streams.find(w => w.id === id)?.doneWhen[index]
  const doneWhen = target && criterion(target.workstreamId, target.doneWhenIndex)
  const check: PlanCheck = { sinceSeq, stepsSinceEvidence: 0 }
  if (target && doneWhen !== undefined) {
    check.focus = { workstreamId: target.workstreamId, doneWhenIndex: target.doneWhenIndex,
      asOfSeq: target.asOfSeq, nextExpected: target.nextExpected, doneWhen }
  }
  type Claim = NonNullable<PlanCheck['reportedRegression']>['current']
  const prior = new Map<string, Claim>()
  let lastEvidence = sinceSeq
  for (const { progress, seq } of acceptedSupervisorProgressRecords(events, packet)) {
    const evidence = progress.reviewEvidence
    if (!evidence) continue
    if (seq > sinceSeq && (evidence.planChanges.length || evidence.omitted.planChanges)) {
      check.reportedChange = { seq, planChanges: evidence.planChanges, omitted: evidence.omitted.planChanges }
    }
    for (const claim of evidence.criteria) {
      const key = `${claim.workstreamId}/${claim.doneWhenIndex}`
      const previous = prior.get(key)
      const current = { ...claim, seq }
      prior.set(key, current)
      if (seq <= sinceSeq) continue
      const matches = check.focus?.workstreamId === claim.workstreamId && check.focus.doneWhenIndex === claim.doneWhenIndex
      if (matches && check.focus) check.focus.latestClaim = current
      // Rephrasing a milestone or unrelated work cannot defer a review indefinitely.
      if ((!check.focus || matches) && previous?.status !== claim.status) lastEvidence = seq
      if (previous?.status === 'met' && previous.seq < seq && current.status !== 'met') {
        const original = criterion(claim.workstreamId, claim.doneWhenIndex)
        if (original !== undefined) check.reportedRegression = { previous, current, doneWhen: original }
      }
    }
  }
  for (const event of events) {
    if (event.seq <= lastEvidence || event.type !== 'step/end') continue
    if (++check.stepsSinceEvidence % (packet.executionBrief.reviewEverySteps ?? REVIEW_STEP_INTERVAL) === 0) check.stepCheckpointSeq = event.seq
  }
  return check
}

export function routePlanCheck(
  observation: Observation, check: PlanCheck | undefined, policy: DecisionPolicy, afterAsOfSeq?: number,
): Observation {
  if (!check) return observation
  const current = { ...observation, planCheck: check }
  if (current.status !== 'WAITING' || current.decision?.timing === 'immediate') return current
  const trigger = check.reportedRegression
    ? { signal: 'CRITERION_REGRESSION' as const, seq: check.reportedRegression.current.seq,
        summary: 'Root downgraded a previously met criterion. Compare both claims with the original condition.' }
    : check.reportedChange
      ? { signal: 'PLAN_CHANGE' as const, seq: check.reportedChange.seq,
          summary: 'Root reported a plan change. Compare it with the agreed approach and current authority.' }
      : check.stepCheckpointSeq !== undefined && check.stepCheckpointSeq > (afterAsOfSeq ?? -1)
        ? { signal: 'STEP_REVIEW' as const, seq: check.stepCheckpointSeq,
            summary: 'Review progress against the current expectation. The step interval alone does not establish a stall.' }
        : undefined
  if (!trigger) return current
  const { wait: _wait, decisionShadow: _shadow, ...rest } = current
  return { ...rest, status: 'SUPERVISOR_REQUIRED', stage: 'plan-review', boundarySeq: trigger.seq,
    summary: trigger.summary, decision: evaluateDecision({ signal: trigger.signal }, policy) }
}
