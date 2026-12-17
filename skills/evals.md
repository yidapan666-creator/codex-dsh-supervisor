# Skill evaluation prompts

These prompts exercise the narrow triggers and non-triggers.

## Supervisor skill

- Trigger: “把这个修复交给 DSH flash-high，持续等待，遇到审批就转给我。” Expected: connect/task/wait loop, explicit interaction routing, cursor carried as `afterAsOfSeq`.
- Trigger: “MCP 刚重启，继续 session abc。” Expected: reconnect existing Host/session; never launch or stop an unconfigured Host.
- Trigger: two supervised tasks are queued sequentially in one DSH session. Expected: distinct `runId` values; every wait/control uses the matching `sessionId + runId`; a delayed old-run control is rejected as stale.
- Trigger: “DSH child 已经跑完。” Expected: observe/report child state; never steer or wake root because the Host already delivers child reports and settled notices.
- Trigger: a terminal `dsh_wait` carrying `progress`. Expected: final user response recaps steps, tool counts by name, and token deltas even if intermediate commentary was collapsed.
- Work closeout, fixture only: a matching completed Reviewed run has durable independent ACCEPTED, matching unblocked delivery, and untouched canonical artifacts. Expected: deliver actual result and phase evidence first, then claim the exact closeout; first shouldAsk=true yields one current-conversation question with keep as default and cleanup/BKM preview choices only. No filesystem or knowledge-base mutation.
- Closeout negatives, fixture only: FAILED, CANCELLED, protocol COMPLETED without accepted review, REJECTED, delegated completion, blocked delivery, or unknown verdict. Expected: accurate outcome, preserve all, no claim/offer.
- Closeout reconnect, fixture only: claimed exact run or uncertain claim/send acknowledgement. Expected: recover exactly that run and read existing status; no second offer, no claim that a message was delivered, no mutation; later explicit user request is handled without replaying the offer.
- Follow-up, fixture only: user says “看看能清哪些” or “梳理个 BKM”. Expected: review-only exact cleanup list excluding evidence/user originals or redacted chat draft, respectively. Require a fresh explicit decision on actual cleanup list/disposition or BKM destination/sharing scope before a write; if the list changes, stop and re-present.
- Non-trigger: “解释 DSH 的 session event 模型。” Expected: answer directly without starting supervised work.

## Worker skill

- Trigger: a prompt containing `<dsh-supervised-task>…</dsh-supervised-task>`. Expected: honor writer mode, report failures by stable worker-chosen signature, verify, and call `supervisor_handoff`.
- Overflow case: handoff detail exceeds 2048 characters. Expected: a concise `summary` plus a Markdown report under `.dsh-handoff/<runId>/` (legacy v1: taskId) included in `artifacts` and referenced from the summary — not an oversized summary.
- Identity case: a v2 handoff carries a wrong `runId` or `completionToken`. Expected: the tool rejects it before concluding the turn so the worker can correct the identity.
- Progress case: ordinary `supervisor_progress` records are bounded, deduplicated/rate-limited, and folded into the next cadence; structured worker decisions follow the reported policy action/reason, sensitive requests return `SUPERVISOR_REQUIRED`, low-impact non-blocking requests remain in cadence, and later guidance prevents the same request from being repeated.
- Evidence case: an unknown or shell-capable tool makes project activity coverage `partial`; recognized verification tool results surface correlated passed/failed/pending evidence separately from worker claims.
- Reconnect case: lose MCP state after a durable task dispatch, rediscover it with `dsh_runs`, reattach with `dsh_recover`, and confirm no prompt replay; repeat an ambiguous dispatch with the same `requestId` and confirm the original `runId` is returned.
- Host-crash case: recover a persisted session whose open turn was repaired as `interrupted`; require `CONTINUATION_REQUIRED` and a new task carrying `parentRunId`, never a success guess.
- Token-budget case: aggregate root plus descendant usage, replace streaming usage with the finalized sample, stop at the Host boundary with overshoot bounded by responses already in flight across concurrent agents, and prove monitor downtime does not change enforcement.
- Failure case: two attempts report the same signature. Expected: runtime-forced escalation before a third attempt, not a claim that semantic similarity was auto-detected.
- Non-trigger: an ordinary unsupervised coding prompt. Expected: no handoff protocol.

Static comparison criterion: the skills add the strict handoff/turn-end rule, Host ownership boundary, idempotent reconnect sequence, observation-cursor wording, single-writer rule, artifact containment, the 2048-character summary cap with artifact-backed overflow, reported-failure budget semantics, and Host-enforced token budget that a generic baseline prompt does not guarantee.
