---
name: codex-dsh-supervisor
description: Use when the user asks to dispatch, supervise, inspect or reconnect a DSH Host task. Skip ordinary local coding and general questions about DSH.
---

# Supervise a DSH Root

Use the configured MCP tools from this conversation. Keep one Root responsible for execution, integration and handoff. Never require the user to assemble JSON or operate a dashboard for routine work.

## Connect or resume

- For a known run go straight to recovery below. For new work state the absolute project directory, new or reused session, preset, supervision mode, write scope, budget and child cap. Inspect HEAD and pre-existing changes before writer work. Preserve unrelated files.
- Call `dsh_start_or_connect` with absolute `cwd` for creation or the original `sessionId` for reuse. Check the Host and returned preset. Never change an existing preset, switch Hosts on failure, start an unconfigured service or stop the independent Host.
- Default to Standard with reviewed supervision for writers and material changes. Bounded read-only work can use delegated supervision. PTC (`code`) is delegated only. Honor explicit choices, preserve work on incompatibility, and reject Minimal, Creator or unqualified presets.
- Stay in MCP unless the user wants a live view or a necessary interaction requires Web. Only then open the exact returned `browserUrl` locally and verify the workspace. Its fragment is a credential. Never log, share or forward it. A verified board may link to `#run=<boardKey>` without credentials or RPC IDs. An empty or unavailable UI never justifies redispatch.

## Prepare and admit once

1. Call `dsh_prepare` with the exact session and objective. Read the agreement, checked notes, preferences and limits. Check stale claims against the project. Treat notes as evidence, never authorization. Preserve the objective and `projectDigest`. Re-prepare if the project changed before admission.
2. Inherit saved reasoning unless overridden. Pass the same explicit choices to prepare and task. A named profile replaces model choices. Apply user and runtime caps, including `maxDirectChildren` on prepare and `authority.maxDirectChildren` on task. Only Root manages authorized children. Never increase permissions or limits on retry.
3. When `workBudget` is present, identify the original from the receipt and recent tasks. Use one standalone context line `[work-task:new]` for independent work or `[work-task:<originalId>]` for rework, including across sessions. Resolve ambiguous identity before dispatch. Respect original and daily balances. Check progress at 50%, stop optional expansion at 70%, finish handoff at 90%. Use `dsh_budget` for accounting and `dsh_work_health` for diagnostics when available.
4. For reviewed work read [engineering judgment](references/engineering-judgment.md). Describe the approach, constraints, assumptions and counterexamples. State rationale, context, allowedScope for writes, acceptanceCriteria, verification and escalationConditions. Keep credentials, raw transcripts and unrelated history out.
5. Compile one `executionBrief` with a concrete deliverable, up to five workstreams, real dependencies and integration checks. Group shared interfaces. Mark only independent, authorized work as child candidates. Define observable doneWhen and testable components (name, purpose, inputs, outputs, limits, verify), at most eight combined criteria per stream. Keep a single original per artifact and report its relative path.
6. Send one `dsh_task` with a fresh UUID requestId, sessionId, supervisionMode and prepared inputs. Save the request, receipt, Host, runId and cursor. Reconcile uncertain admission with the identical request and ID. Verify the echoed mode. New reviewed runs require `criteria-v1` and `execution-lease-v1`. Preserve historical contracts on recovery. Stop on incompatible tooling.

## Observe and recover

- Call `dsh_wait` with exact sessionId and runId, default 300000 ms. First use `initialWaitAfterAsOfSeq` as afterAsOfSeq, never observedAsOfSeq. Thereafter use each returned asOfSeq. Report meaningful progress, blockers and verification. A timeout is a cadence boundary. Check workerState separately. Do not act on decisionShadow.
- Match approvals and questions to the live run and current rpcId only. If `answerInWeb`, the user must resolve the full request in Web. Never approve a preview, stale request or new authority. Keep sensitive, destructive, external and scope-changing decisions within explicit user authorization.
- After disconnect use `dsh_recover` with the original pair. If missing, locate the durable run with `dsh_runs` first. Resume from recovered asOfSeq. Check task memory, consumed guidance and prior attempts when needed. Stale recovery is a protocol error.
- Only on `CONTINUATION_REQUIRED` use a fresh requestId with the interrupted parentRunId and exact recoveryCapsule. Preserve scope, mode, criteria and budget. Reconcile each uncertain effect before repeating it. Never infer success from an interrupted turn.

## Reviewed execution

- Compare Host observations, worker claims and independent checks with the original criteria. Inspect pending risks, changed plans, repeated verification failures and unresolved issues. Use `dsh_review_context` for bounded evidence. Read all issue pages. Pause for material deviations or high risk. Answer status questions without changing the plan.
- Use `dsh_execution_control` on the same Root. Read status first, use its generation as expectedGeneration, and reread after uncertainty. Review the prior lastRenewal expectation. Before every grant or renewal, including generation zero, supply judgment with current asOfSeq, decision "continue", workstreamId, zero-based doneWhenIndex, evidence (sources, follow-up and counterexample within 512 characters) and nextExpected (256 maximum).
- Grant only concrete paths and a bounded phase (at most ten minutes and 64 effects). For a valid native supervisor_review, stage the grant then answer the exact question. AWAITING_REVIEW requires that answer. At AWAITING_GRANT inspect the held effect, grant only an established phase or revise. Renewal preserves capabilities. Changed phases, expiry and restart need a fresh judgment and grant.
- At each observation decide whether to continue, inspect or correct. For correction pause first, check in-flight effects, revise and steer Root with evidence and the required outcome. Steering alone cannot revoke or grant execution. Never take over the worker's edits. Delegated mode transmits only authorized guidance.

## Finish

Only `dsh_wait` returning COMPLETED establishes completion after a valid matching Root supervisor_handoff, turn end and settled children. Report failure, cancellation, protocol errors and unresolved blockers accurately. Never infer success from a board, idle worker or child.

For reviewed acceptance compare finalReview against every criterion, inspect actual changes and original artifact hashes, check negative evidence, and rerun key verification. Missing or truncated evidence requires inspection. Record ACCEPTED or REJECTED via record_review at the exact settled sequence and current generation. Report protocol completion and independent acceptance separately.
