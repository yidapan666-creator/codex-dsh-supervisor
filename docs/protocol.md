# Codex MCP Harness protocol

## Unified read-only review context

`dsh_review_context({sessionId, runId, asOfSeq, afterAsOfSeq?, issueCursor?, historyCursor?})` serves current reviewed runs pinned to `execution-lease-v1`. It projects admitted task/criteria, the prior renewal expectation, bounded worker claims, Root activity, durable issue pages, current authority and existing supervisor review declarations. It never dispatches, grants, reads project files, writes a journal, invokes a model or decides completion. The response is schema-versioned and capped at 128 KiB; original executionBrief/doneWhen are retained, while larger text/list previews explicitly count omissions.

The gateway freezes one refreshed snapshot before requesting Host execution `status` with the same `asOfSeq`. Under the authority read lock, after any store load, the Host validates the current Root/run and exact last event sequence, then returns `evidenceAsOfSeq` alongside authority and issues without another asynchronous boundary. Missing anchor support, stale run/event boundaries and invalid issue cursors fail closed; the caller reobserves without redispatch. This establishes one historical event/authority read boundary, not a lease guaranteeing nothing changes after the response. Generation checks still govern subsequent control. No new store, route or model stage is introduced.

`afterAsOfSeq` must name an existing current-run event; its default is the last renewal's observation or the admission boundary. It affects Root activity deltas only. The view does not consume the five-minute wait cursor, validate child convergence, replace a Host recovery capsule, or establish independent acceptance. Worker summaries and supervisor inspection notes retain declaration provenance; root-only evidence, unverified locators, truncation and missing records must not be promoted to verified facts. Use normal wait/recover and child observation for their existing purposes. Issue pagination uses the existing snapshot-bound cursor plus the same `asOfSeq`.

Codex MCP Harness is a stateless MCP-facing supervisor over an independently owned DSH Host. The Host owns agents, sessions, persistence, and its process lifetime. MCP owns only network connections and in-memory observations; exiting MCP calls `ConnectionController.stop()` and never signals or kills the Host. Existing `dsh-gate` wire and package identifiers remain stable compatibility surfaces.

Creating a session requires an absolute target-project `cwd`. MCP resolves it
to a real path, verifies that it exists and is a directory, and passes that
canonical path to the Host. A reconnect uses the session's durable cwd; if the
caller supplies a different cwd, the request fails instead of silently moving
the session. This keeps the DSH Web workspace and artifact boundary attached to
the project the user selected.

## Completion boundary

Every new schema-v2 run pins `supervisionMode`. `delegated` uses bounded structured terminal evidence. `reviewed` requires Codex to inspect the actual scoped changes and independently rerun relevant verification before presenting the result as accepted. Writer runs default to `reviewed`, read-only runs default to `delegated`, and callers may explicitly override either default. Recovery continuations preserve the parent mode.

The worker receives a durable task packet containing the durable `sessionId`, a unique per-execution `runId`, and a random completion token. Legacy schema-version-1 packets remain readable, but new runs emit schema version 2. `COMPLETED` requires all of these facts in one turn:

1. a `supervisor_handoff` call whose session id, run id, and token match the latest task packet;
2. a successful correlated `tool/result` whose output was accepted;
3. the corresponding `turn/end` after that result.
4. every descendant session affiliated with that run has settled.

A completed `turn/end` without the handoff facts is `FAILED` with `MISSING_HANDOFF`. A valid Root handoff with an affiliated child still running remains `WAITING/children-running`; an inactive child without a durable terminal boundary remains `WAITING/child-settlement-unverified`. Once children settle, their latest terminal time is a completion watermark: the Root must integrate the reports and publish a newer valid handoff plus corresponding `turn/end`, otherwise the run remains `WAITING/root-rehandoff-required`. A child's durable token-budget stop takes precedence over an older Root handoff. Other failures use `WORKER_FAILED`, `HOST_FAILED`, or `PROTOCOL_ERROR`. Every wait, recover, and control call for a v2 run carries `sessionId + runId`; a stale run is rejected before it can observe or mutate the newer execution and never carries a contradictory `REATTACHED` marker.

Schema v2 may pin a caller `requestId`, its task-payload digest, and a
`budget.maxTokens`; new packets also pin the deterministic
`instructionProfile=engineering-v1`. Before admission, the gateway fills only
missing routine engineering defaults (writer scope, preservation/safety,
acceptance, focused-then-full verification, material-only escalation, and at
most five direct children). Explicit caller values—including zero—win, and the
compiler consumes no model tokens. Admission is a Host-owned operation: the supervisor plugin
serializes requests per session, checks every durable inbox/message packet
carrying the request id, queues the prompt through the Host API, and flushes the
inbox insertion before returning its stable run receipt. A same-id, same-digest
retry returns the original run id; a different digest is rejected. New
admission to a running session is rejected rather than parked in an unconfirmed
next-turn queue. The budget is enforced by the DSH Host plugin rather than MCP,
so client disconnect does not reset it. Before each model call, the Host uses
DSH's public prompt/request hooks and token meter to reserve the estimated full
input plus a bounded output allowance atomically across the run tree. A request
temporarily blocked by another live reservation waits for settlement; it does
not oversell or cancel that request.

A multi-part request carries one `executionBrief` in the same durable packet:
1–5 cohesive workstreams, unique ids, an acyclic dependency graph, bounded
scope/evidence hints, Root/child-candidate labels, observable per-stream done
conditions, and Root integration duties. The complete structure is capped at
16 KiB and included in the idempotency digest. Codex creates it in its existing
reasoning turn rather than invoking another planner. DSH Root decides actual
fanout and integrates every result; workstream hints never broaden
`allowedScope`. Atomic tasks record `SINGLE_STREAM_FALLBACK`.

## Observation cursor

Every valid run observation echoes the pinned supervision mode. In `reviewed` mode, an accepted worker-reported `high` or `critical` `riskLevel` is an immediate supervisor boundary even without a separate decision request. The runtime does not infer semantic risk. A reviewed `COMPLETED` observation carries `decision.action=REVIEW_TERMINAL`; protocol completion remains valid, but supervisor acceptance is still pending independent review. Worker verification `acceptanceStatus` is not a Codex review receipt.

Risk and decision facts are evaluated independently: a cadence or pre-authorized decision cannot downgrade reported high/critical risk, and a risk cannot downgrade a human-directed decision. Unhandled reviewed risks are folded from all accepted progress in the current run after the latest durable `user/message` guidance; ordinary milestones and observation cursors do not consume them. `pendingRisks` preserves their count and up to four bounded previews with original boundary sequences, marking additional entries as truncated. This is a notification ledger, not proof that guidance resolved the underlying risk. Host failures, interactions, budget stops, interrupted recovery and completed handoffs keep their protocol decisions and carry the pending risk context alongside them; a risk never replaces the lifecycle boundary.

`asOfSeq` is the highest DSH session event sequence observed while producing a response. `boundarySeq` is the event sequence that established the returned state. `afterAsOfSeq` only states the caller's prior observation and is never passed to DSH `events.mux({ since })`, because DSH v1 does not implement a usable server resume cursor. Reconnect always refreshes authoritative history.

The `dsh_task` receipt separates admission from observation: `admissionBoundarySeq` (also returned as the convenience field `initialWaitAfterAsOfSeq`) is the exact durable task-packet/inbox boundary, while `observedAsOfSeq` is the latest event seen before the receipt returned. Early worker events may already be included in `observedAsOfSeq`, so the first `dsh_wait` must use `afterAsOfSeq=initialWaitAfterAsOfSeq`. Later waits carry the preceding observation's `asOfSeq` normally.

Before creating, reconnecting, locating, or resuming a session, MCP validates the plugin-owned `GET /api/dsh-gate.describe` endpoint in addition to DSH's generic `host.describe`. The descriptor pins the gate protocol, plugin/build identity, worker protocol, and required capability set. A generic Host with a missing, stale, or partially loaded supervisor plugin fails closed before task admission. `doctor --live` and managed Host startup apply the same readiness gate.

Every generic HTTP/RPC/WebSocket carrier and each plugin-owned endpoint requires
the same Host bearer credential. Bootstrap creates a non-symlink regular token
file with owner-only permissions, and MCP refuses an unsafe token file. Plain
HTTP is valid only on loopback; remote endpoints require HTTPS. The Web client
accepts the local token through a URL fragment, then sends it as a header or
WebSocket query credential without putting it in the initial HTTP request.

`dsh_wait` runs a five-minute aggregated progress cadence: with the default timeout (300000 ms) it returns about one observation per window and returns early when the attached decision outcome says `timing=immediate`. Terminal state, approval/question, checkpoint, blocker, escalation, and Host/protocol failure are locked protocol boundaries; structured worker requests are evaluated by the versioned worker policy. Ordinary event churn does not produce rapid repeated wait calls. The `WAITING` return at the window boundary is `wait.reason=TIMEOUT` with the aggregate `progress` since the caller's observation cursor; `workerState` independently says whether the worker was `RUNNING`, `IDLE`, or `UNKNOWN` at the observation. The `PROGRESS` wait reason remains in the schema for compatibility but is not emitted by the current cadence.

New runs pin the active decision-policy version and canonical SHA-256 digest in
their durable packet. An optional shadow policy is pinned beside it. On MCP
restart the catalog must still contain byte-semantically identical parsed policy
content for those identities; a missing or changed pin fails closed. Shadow
evaluation uses the same facts and engine, but only the active `decision` may
control return timing or action. `decisionShadow` is comparison evidence.

Codex must surface aggregated progress during long runs and repeat root step/tool/token figures and verification results in its terminal response. MCP output entering model context is not itself a user-visible report.

Bootstrap installs the versioned `dsh-supervised-worker` skill into the isolated
DSH Home. Each queued Root prompt contains DSH's native
`/dsh-supervised-worker` gesture, so the skill body is injected before task
execution. A missing or stale installed copy is a deployment failure rather
than an implicit fallback to prose-only instructions.

## Safety boundaries

- One nonterminal writer task is allowed per real working tree: the writer domain is the nearest ancestor carrying a `.git` worktree marker, so different subdirectories of one worktree share a domain and linked worktrees remain distinct; a non-Git directory falls back to its exact `realpath`. Read-only roots may coexist, but a Root cannot accept a new run of either mode while its previous supervised run has an unfinished Root turn, pending follow-up, or active/pending descendant. Parallel writers require distinct existing Git worktrees; there is no workspace lock manager. One Host-local critical section serializes writer check-and-admit across every MCP client, and its ownership scan includes attached agents plus cold persisted sessions. A writer dispatch fails closed unless exactly one Host URL is configured, because separate Hosts have no shared atomic admission authority; read-only discovery and work remain multi-Host capable.
- Writer execution additionally requires a Git worktree. Inside the same Host admission critical section, the runtime fsyncs an authoritative HEAD and fingerprints every pre-existing dirty path before the provider can run. Caller baseline prose is not an authority. Writer `allowedScope` entries are workspace-relative path prefixes; absent scope means the complete session cwd, while absolute/traversing scope is rejected. A `completed` handoff is rejected if the recomputed task-era committed or uncommitted path set escapes those prefixes. Rename detection is disabled for path enumeration so both the deleted source and added destination are checked, and regular-file fingerprints include permission bits. Git-ignored files are observed independently with ctime-backed metadata fingerprints; ignore rules never grant write permission. The only ignored-scan exceptions are the explicitly configured Host runtime-state tree and `.dsh-handoff`, whose contents use their own bounded, symlink-rejecting scanner. Unchanged pre-existing dirty files are not attributed to the worker; further edits or reverts of those files are.
- A writer lease belongs to the queued/active run. Its root `turn/end` is necessary but does not release the lease while a descendant agent is still running or the root has queued follow-up work; an `interrupted` turn also retains ownership until the same Root supplies an exact Host-validated continuation. Other terminal reasons release once the tree is quiet. This prevents both an early root handoff and a crash boundary with uncertain effects from overlapping another writer.
- `read_only` is an execution boundary, not prompt advice. Host admission appends DSH's native `sandbox/mode=read-only` and `approval/policy=never` before queueing the packet. DSH filesystem and bash sandbox consumers resolve that durable policy for each call, one-shot elevation is rejected, and child agents inherit it. Writer admission applies `workspace-write` but never broadens an existing approval policy; changing `never` back to `ask` remains an explicit user/deployment action.
- Artifact admission starts from the authoritative `session.list` cwd, requires path containment, rejects absolute paths, traversal, symlinks, hardlinks, and non-regular files, and hashes through a validated open file handle (so the file fstat'ed is the file hashed) with per-artifact and total byte limits; admission is sequential and never loads an artifact wholly into memory.
- Handoff output is bounded before it can enter supervisor context: summary 2048 characters, stage 128, file list 64 × 256, verification 32 entries with 256-character commands and 512-character summaries, blocker 1024, failure signature 256, attempted hypotheses 16 × 512, and artifact paths 16 × 512. Reported recovery failures separately cap signature at 256, summary at 1024, and hypothesis at 512, and only the currently addressed Root may consume that recovery budget. DSH rc.8's public tool-schema DSL validates the structure but does not support JSON Schema length/count keywords, so the authoritative bounds are enforced at the Host tool execution boundary with the `.dsh-handoff/<runId>/` recovery convention. Artifact admission runs before Git scope verification; after realpath/handle confinement, only exact manifest entries in the current run's directory are exempt from ordinary writer `allowedScope`. The exemption is never a directory-wide bypass: unlisted files, another run's files, and arbitrary artifact paths still fail the normal scope check. The MCP fold repeats the bounds for malformed or legacy durable results and exposes the affected fields in `handoffTruncated` instead of silently returning an unbounded payload. Host errors, MCP failures, approvals, and question previews are also bounded; an oversized approval or question batch is marked `answerInWeb=true` so Codex does not decide from a partial/truncated interaction. The tool never auto-writes handoff data, and `.dsh-handoff` is gitignored.
- A reported `host/agent-error` is surfaced as `FAILED/HOST_FAILED` but is not sticky: it is cleared when the Host reports the agent running again, when `session.list` shows the row running, or when the session is removed. The in-memory event cache is pruned to the latest supervised task packet boundary on every refresh, bounding retained history across supervised tasks.
- The anti-stuck mechanism counts exact worker-reported `failureSignature` values since the latest durable task packet and concludes the turn when the configured recovery budget is exhausted (two reports by default). Semantic equivalence remains the worker's judgment. If a Host interruption follows an exhausted report, the interruption remains authoritative: wait/recover return `FAILED` plus `CONTINUATION_REQUIRED` and a Host-derived capsule, while `reportedFailureBudget.exhausted` is attached as a fact instead of replacing recovery with an escalation-only state.
- When `authority.maxDirectChildren` is present, the Host gates configured direct-child creation tools before execution. It atomically combines persisted direct-child session headers created inside the current run window with in-flight start reservations, so parallel calls cannot exceed the cap. Failed starts release their reservation. The bundled guarded tools are `subagent` and `subagent_fork`; deployments with renamed or additional child tools must list them in `directChildToolNames`. The profile also sets DSH's native absolute `maxDepth: 1` on both tools, allowing Root-to-child delegation while forbidding grandchildren. Codex remains observation-only and does not duplicate either control.

- `dsh_agents` and `dsh_interrupt_agent` are scoped to the addressed run. A child must have a post-Root-boundary accepted-work event and must not be a nested different supervised run. Historical children remain visible in DSH Web but cannot be mistaken for or interrupted as current-run work through MCP.

## Telemetry

When a task packet carries a token budget, the Host folds provider-reported
usage with DSH's streaming/final replacement semantics, excludes inherited
child seed usage, and aggregates the root plus durable descendants. Run
affiliation is derived without an extra model call from durable lineage, the
root task-packet window, and each descendant's accepted-work boundary. This
covers spawn, fork, nested descendants, and a continuable child that accepts
new work in a later run while excluding its earlier work. Reaching
the limit cancels the run tree with a durable hook reason and yields
`ESCALATION_REQUIRED/token-budget-exhausted`. Request reservations prevent
concurrent agents from claiming the same remaining allowance, and each request's
`maxTokens` is capped before dispatch. Reservations are fsynced as independent
Host-private records before request admission and are removed only after the
corresponding usage or step terminal boundary is durably flushed. After a Host
restart, an open durable step without usage remains charged pessimistically;
an ordinary agent record that never reached DSH's durable provider checkpoint is
reclaimed. Auxiliary reservations use independent request IDs and are never
settled by an enclosing agent step/turn. Compaction, session-title and raw
session auxiliary calls share the same run-tree lock and allowance before
provider dispatch. The native meter prices their actual messages and header;
no estimation model call is made. Host-owned auxiliary request/usage events
contain identifiers and token counts, never request content or model output.
Historical native compaction usage remains counted; a matching Host-metered
call is counted once, while separate retries remain separate charges.
Host recovery capsules and MCP heartbeat deltas include auxiliary usage through
the same shared usage parser. Historical ordinary usage stops
at the next run boundary; late attributed auxiliary usage remains with its
original run.

Auxiliary admission rejects rather than waiting on a possibly enclosing
request's reservation, avoiding nested-compaction deadlock. A failed pre-dispatch
checkpoint releases the unused reservation. Missing/partial usage, a failed
final checkpoint or a crash after reservation retains the unresolved charge;
ordinary turn end and restart cannot infer that it was free. Accounting
failure stops the run for reconciliation; a resumed agent cannot wait forever
on an orphan auxiliary reservation. Reservations retained without complete
usage are conservative holds, not exact billed totals. If the next complete input cannot fit,
no provider call is made and the terminal hook is
`token-budget-request-rejected` with used, remaining, and required-input
figures; this is distinct from `token-budget-exhausted`. Because provider usage is authoritative
only after a response, the final total can still cross the cutoff by input-token
estimation or provider-reporting variance; the field is not an exact billing cap.
Every budgeted wait/recovery and `dsh_runs` entry refreshes a read-only Host
projection built by the same durable fold as enforcement, so `budget` reports
`coverage=run_tree`, counted session count, and cumulative uncached-input,
cache-read, cache-write, and output buckets without a model call. It also
reports an explicit state: `ACTIVE` while below the limit, `EXHAUSTED` when the
authoritative total equals the limit, `OVERSHOT` with `overshootTokens` when a
settled provider response crosses it, or `REQUEST_REJECTED` when the next input
was refused before a provider call. The
cursor-scoped heartbeat token delta remains the root session's event delta; the
run-tree budget is cumulative so descendants are never guessed from a root
cursor. An optional read-only `dsh-usage-monitor` bridge exposes only
session-lifetime root totals (`scope=session_lifetime`,
`includesDescendants=false`, `authoritativeForBudget=false`); its cost fields
are neither read nor used, and a missing row is distinct from monitor downtime.

When the Host mounts the native projection units, each observation carries compact `tokenUsage`, `sessionStats`, and `subagent` snapshots plus their projection `asOfSeq`. A `dsh_wait` response also carries a cursor-scoped `progress` heartbeat: observed event count, completed-step total/delta, tool-call total/delta grouped by tool name, token bucket deltas, the last activity category, and a bounded `projectActivity` summary. `projectActivity` reports distinct project file paths touched by *successful recognized* mutating tool calls (`edit`, `write`, `str_replace_editor` create/str_replace/insert) and distinct targeted verification commands attempted, with counts and capped samples. Successful `supervisor_progress` and `supervisor_handoff` results also carry a bounded projection of the Host's existing authoritative Git-baseline verification. That reconciles task-era files created through shell or other unclassified tools without parsing arbitrary command side effects or adding another state store; accepted milestones expose the latest snapshot and terminal handoff exposes the final snapshot. Shell verification recognition inspects only success-dependent `&&`/newline segments and emits allowlisted labels such as `test -s`, `git diff --check`, and `pnpm verify`, never raw commands. Activity labels instrumentation coverage `complete` or `partial`; zero edits under partial coverage never means the working tree is unchanged. Event-correlated verification evidence (`passed`, `failed`, or `pending`) is separate from the worker's handoff verification claims. Paths and command labels are sanitized and bounded, and no file contents, tool outputs, or full arguments are copied. The worker may attach bounded semantic context through `supervisor_progress` (`phase`, `milestone`, `nextAction`, optional hypothesis/risk, the legacy `needsSupervisor` hint, and a structured decision request). The DSH tool validates run identity, deduplicates identical records, rate-limits ordinary updates to one per minute, and never concludes the turn. The runtime evaluates worker-request facts and attaches its timing/audience/action/reason outcome; only an immediate outcome creates `SUPERVISOR_REQUIRED`. Later supervisor guidance consumes that boundary so it is not repeatedly returned. Terminal observations attach the task-scope `projectActivity` totals (distinct files, verification commands, completed steps, tool calls by name, and token usage) so the final report can recap meaningful project change and verification activity without equating every tool call with a project change. Token deltas reuse DSH's per-turn/per-step usage replacement semantics so streaming and finalized usage samples are not double-counted. Raw reasoning, tool arguments, tool results, assistant chunks, and transcripts are never copied into the supervisor context. Codex/Sol usage remains owned by Codex's own telemetry; DSH projections cover worker tokens, cache buckets, turns, timing, and child state without creating a second persistent metrics store.

Mux frames update the in-memory fold immediately. HTTP list/history reconciliation is periodic during ordinary work, then mandatory before cadence, material, and terminal returns. Reconnect without an explicit Host URL scans configured Hosts, binds the discovered session to that Host, and preserves connection failures as structured `HOST_FAILED` tool envelopes. Approval/question controls must echo the pending stable `rpcId`; stale interaction replies are rejected before responding to the Host.

`dsh_runs` reconstructs compact root-run identities from Host sessions and
`dsh_recover` reattaches without replay. MCP/network loss leaves the Host turn
running. While the MCP process remains alive, `ConnectionController` reconnects
its DSH HTTP/WebSocket client automatically. If the stdio MCP process itself
exits, that parent-owned stdio transport is permanently closed; Codex (or the
calling MCP client) must start a fresh MCP process, which then uses `dsh_runs`
and `dsh_recover` to reattach. A server cannot resurrect a closed transport in
its already-dead process, and this boundary must not be presented as same-turn
transparent restart. A Host-process crash is different: DSH persistence closes the orphaned
turn as `interrupted`, which folds to retryable `HOST_FAILED` plus
`CONTINUATION_REQUIRED`. The same durable fold emits a maximum-16-KiB
`recoveryCapsule` with the last accepted Root semantic progress plus bounded
baseline, project activity, token usage, and `uncertainEffects` folded across
the complete affiliated run tree. Its `runTree` member identifies every folded
session and its activation/terminal boundaries; every uncertain-effect entry
identifies its owning session. A
ledger entry exists when a potentially side-effecting `tool/call` has no durable
correlated `tool/result`; known read-only and supervisor-reporting tools are
excluded, while unknown tools fail conservatively into `UNKNOWN_TOOL_EFFECT`.
Entries contain only bounded call/tool metadata—never arguments, results,
transcripts, source, or command text. Only a new task carrying the exact
`parentRunId` and capsule may continue it. Supplying either without the other is
rejected. The Host recovery route reads attached and cold persisted sessions,
proves the parent is the current interrupted run for that session, reconstructs
the complete affiliated tree, and returns the capsule. The same Host admission
critical section recomputes it and requires a byte-semantically exact capsule
match. Missing, fabricated, stale, and cross-session capsules fail before a
provider call. Recovery fails closed without a capsule when an affiliated child
is active, lacks a durable terminal boundary, or cannot be reconciled. The
worker must reconcile uncertain effects before any retry.

Durable terminal observations create one structured run-journal record assembled
only from already-folded runtime facts, with `modelCallsUsed: 0`. The stable
run identity makes repeated terminal waits idempotent. Pending interactions,
ordinary waits, stale requests, and temporary Host/protocol failures are
excluded. Persistence fails open: a bounded `journal.warning` never changes the
task status.

DSH root exclusively manages its child tree. The Host automatically relays child reports and settled notices to that root; observing a child through `dsh_agents` never transfers ownership to Codex and never authorizes `dsh_steer`. `dsh_agents` enriches each direct child with existing session projection telemetry for read-only visibility. `dsh_interrupt_agent` is an explicit-human or safety-emergency control, not a routine orchestration action.

## Dynamic plan review

For active reviewed v2 runs with an execution brief and `execution-lease-v1`, the Gateway derives a bounded `planCheck` from accepted Root progress and Host authority. The active wait, recovery and exact-boundary review context can surface this comparison. The last judgment identifies the focus by workstream and zero-based criterion index. The field `focus.latestClaim` holds the latest matching worker claim after the current checkpoint. A missing claim leaves the result unknown. Use the anchored review context before acting on a changing snapshot.

In an approved review response or accepted milestone response, Root may receive `supervisorTarget` with the live grant generation, judgment event sequence, criterion reference and `nextExpected`. Treat that field as worker-visible. The target excludes judgment evidence and capabilities. The Host reads only published state synchronously. It omits targets when no live judgment is available, including during authority writes. A renewal alone does not inject a message into a running model call.

The checkpoint starts at the latest turn start, durable user message or grant/renewal observation. `WORKER_PLAN_CHANGED` includes explicit changes and positive omitted counts. `WORKER_CRITERION_REGRESSED` compares an earlier met claim with a later unmet or unknown claim for the same criterion. Earlier claims can predate the checkpoint. Only the latest report of each kind is previewed, so inspect the issue ledger as well. These notices persist across observation cursors. The worker's declarations do not establish independent facts.

`PLAN_EVIDENCE_DUE` is a local reminder at multiples of executionBrief.reviewEverySteps (default 12, integer 1–48) completed Root steps since the checkpoint or the most recent first report or status change for the focus. With no focus, a change on any criterion qualifies. The last delivered sequence suppresses duplicate step reminders. A step is a durable `step/end` event. Stream fragments and rewritten summaries do not count. This interval is a tuning choice and does not alter the ordinary five-minute wall-clock cadence. None of these signals can pause, renew, widen authority, override a higher-priority interaction or change a terminal outcome.

## Verification retry boundary

For explicit v2 reviewed runs, two sequential failures of the same recognized Root foreground Bash check in the current turn return `SUPERVISOR_REQUIRED` with `decision.reasonCode=REPEATED_VERIFICATION_FAILURE`. The protocol routes this immediately to the supervisor after higher-priority interactions, terminal outcomes, risks and immediate worker decisions. `verificationRetry` carries an allowlisted command label and two result sequences, also available under `dsh_review_context.host` when applicable. The latter tool still requires an exact Host boundary.

The match uses the full trimmed command and supplied workdir, never the preview label. The second call must begin after the first result. A pass for that check, a durable user message, a matching approved review or a new turn resets the streak. The same unresolved notice can recur across cursors and reconnects. Background launches, child sessions, compound commands and arbitrary scripts are outside this trigger. Ordinary activity still uses broader labels.

Native Bash may report a nonzero exit, timeout or signal as a trailing text marker even with a successful tool invocation. MCP activity and Host recovery share this interpretation. Background starts are pending. A marker can be printed by a program, and tool-level failures can be environmental. Treat the signal as a request to inspect the plan. It changes no authority, acceptance, child convergence or reported-failure budget. Root is instructed to seek a blocking plan review before a third attempt. Only the existing Host controls enforce pauses or proposal gates.

## Blocking engineering review

In reviewed mode, Codex records technical direction and decision boundaries in the existing task context, constraints and executionBrief.integration. Root requests `supervisor_review` after investigation yields a nontrivial unapproved approach, before changing a public/data/persistence/recovery/authority contract, when evidence invalidates an approved plan, or when a repair must expand into broader refactoring. A packet-approved approach with confirmed assumptions needs no repeat approval; routine milestones do not trigger review. Codex may request a checkpoint before affected implementation. The tool accepts exact sessionId/runId, category (approach/public_interface/plan_change/risk), proposal and rationale (each 1–768 characters, nonblank, combined at most 997). The Web plan-review detail contains both proposal and rationale within the 1024-character MCP envelope; the question text alone is not visibly rendered by that card. The category is a worker claim; the Host does not infer semantic change boundaries. Delegated runs do not require engineering checkpoints.

The Host awaits the native userQuestions channel with a stable `dsh-review:` question ID derived from runId/callId. The existing MCP question path immediately exposes it as QUESTION_REQUIRED with its native rpcId; dsh_answer_question answers the live question within the same run. Only a single exact Approve answer without custom conditions returns approved=true. Revise, custom feedback, cancellation, stale identities, channel failure or abort never approve. Codex decides in-scope engineering corrections; scope/acceptance changes, unresolved material architectural choices and sensitive/external effects retain the human boundary.

New reviewed admissions require `executionReviewContract=execution-lease-v1`. Host-private durable state owns execution authority; worker call/result messages and native question answers cannot create grants. Initial known reads are allowed, but the first effect waits in the native pre-execute pipeline until Codex issues `dsh_execution_control`. An omitted review therefore cannot silently begin implementation. Read-only tasks cannot acquire effect authority. An attempted operation outside a live grant closes the grant and waits for revision instead of repeatedly invoking a provider.

`status` returns exact session/run identity, monotonic generation, phase, paths, opaqueTools, expiry, remaining effects, waiting/active call counts and any independent review declaration. Mutations require `expectedGeneration`; ambiguous responses must be reconciled with status, not replayed. `grant` names a phase and bounded capabilities, for at most ten minutes and 64 effects (defaults ten minutes / 32). Every grant after generation zero requires a fresh judgment; an optional judgment on the initial grant is validated and persisted too. `renew` preserves the live phase/capabilities and requires `judgment={asOfSeq,decision:"continue",workstreamId,doneWhenIndex,evidence,nextExpected}`. Host validates an existing current-run observation, an original criterion, a nonblank basis (max512) and next expected result (max256); it rejects reused/older renewal boundaries and boundaries preceding the latest issue change. The latest judgment is fsynced as `lastRenewal` with Host timestamp and `source=SUPERVISOR_DECLARATION` before allowance is renewed. Expired or restarted leases require a new grant. These checks enforce references and durable declarations, not the truth or quality of the supervisor's reasoning. `pause` revokes new effects, including calls delayed inside native approval; `revise` closes authority and returns held effects once with a denial so Root can investigate the correction. The final monotonic native guard rechecks the reserved generation after asynchronous policy/approval. Allowances are persisted before an effect is admitted, conservatively consumed on cancellation/crash, and shared across Root and its children. Child task markers cannot detach a child from its Host parent authority; effectful children must retain the canonical Root cwd. Child `report` and Root `interrupt_agent` remain available while gated; native live-sender and parent ownership checks still apply. Root `send_message` queues new child work and consumes a live grant allowance; resulting child effects must independently pass the same grant. An accepted stop request does not prove child convergence.

Submitting `supervisor_review` withdraws the previous phase grant before asking the native question. Codex reads the proposal, reads current generation, grants the bounded phase, then answers the exact native question. While the exact proposal is pending, a grant is staged as `AWAITING_REVIEW`: effects and new provider requests remain held, and renewal is rejected. Only a live staged grant and the exact Approve activate execution and produce approved=true. Proposal identity is persisted independently of grant generation: rejection, cancellation and channel failure revoke its staged authority even after regrant; late replies cannot change a newer proposal or undo a pause. Rejection preserves the supervisor's concrete correction feedback. Native Web approval alone cannot grant execution. Paused/expired/restarted runs wait before the next provider request without polling a model. An in-flight model request or effect is not undone. `activeEffects=0` means no tracked calls, not that background processes or external effects are quiescent.

Known file tools receive relative-path, scope, symlink, hardlink and file-type preflight checks; the native workspace sandbox remains the backend boundary. This preflight is not a race-free narrow filesystem sandbox. Only explicitly audited opaque tool names can be granted, and only with original full-cwd scope plus an acknowledgement of unconfined indirect effects. The backend does not exclude network/hooks; neither the acknowledgement nor a phase grant expands user permissions. Narrow-scope shell execution is unsupported and must not be worked around by widening scope silently.

`dsh_wait`, recovery and durable run discovery expose Host execution state independently of worker summaries. Closed authority is a supervisor boundary checked at most every 30 seconds during an active wait. Ordinary activity retains the five-minute cadence. Codex performs an evidence-based continue/inspect/correct judgment before renewal; no automatic Codex relaunch or proof of its reasoning is claimed. After independently checking completed work, Codex uses `record_review` with verdict, compact evidence and exact asOfSeq. Host requires the current settled completed run tree at that boundary and records `SUPERVISOR_DECLARATION` separately from worker acceptance claims.

New reviewed tasks require Standard/native presentation. PTC remains rejected before provider setup because its outer code runtime cannot wait indefinitely. Historical receipts and old call/result review gates retain their original interpretation; a continuation receives fresh execution authority, not a restored grant. The `execution-lease-v1` capability and build identity reject mismatched installations. The build identity covers Host, MCP and packaged skill sources, but cannot prove which skill a running Codex turn already loaded. No additional model call estimates or renews authority.

### Execution publication and final provider dispatch

`dsh_steer` and `dsh_cancel` carry the exact Root `sessionId + runId` to the authenticated `/api/dsh-gate.run-control` endpoint. The Host shares the admission coordinator's per-session exclusion for identity validation and the complete native operation, including asynchronous prompt preparation. A command queued behind a newer admission is rejected; an admission queued behind control waits until that control returns. MCP's earlier observation is only a preliminary check. Missing identity, child targets or an unavailable endpoint fail closed, with no native session-only fallback. Receipts echo the operation and exact identity. A transport timeout may be ambiguous: inspect current state and reconsider rather than automatically replaying guidance or cancellation.

Grant/renew validation runs inside the authority queue and again after its asynchronous durable write, before publishing cached authority. A changed current run, terminal state or issue-evidence boundary invalidates the command, including the initial grant. The Host persists a paused successor generation before rejecting; failed withdrawal persistence leaves cached authority closed, and restart invalidates the old boot's disk grant. A successful response carries the issue snapshot at that same publication boundary. Terminal review similarly rechecks the current Root and live descendants after persistence; new child work or a changed terminal boundary prevents acceptance. Callers must reobserve after rejection, not reuse an old judgment or assume an ambiguous write failed without effect.

The early `agent/request` hook is only a preliminary gate. The final gate wraps the pinned DSH LlmRuntime adapter dispatch, after asynchronous preparation and downstream `llm/stream` middleware. A native request's cancellation signal binds its original session/run; new task markers cannot lend authority to old prepared input. Eligibility is rechecked synchronously immediately before the adapter entrypoint. Raw session calls (including compaction) prepare once and traverse middleware once; cancellation and request configuration are preserved. Unloading the supervisor leaves a closed dispatch boundary until replacement. This is a compatibility shim over the pinned runtime's private `adapterStream` and `streamWithRegistration` methods, not a public DSH extension API. Missing method/dispatch shapes fail closed; native composition tests must be rerun before changing the DSH pin. It gates new adapter invocation, not transport retries or work already inside an adapter.

Host admission/review and MCP observation share the current terminal-turn rule: an earlier handoff cannot rescue a later bare or failed turn; completion requires the current successful turn and its matching accepted handoff. For execution-lease-v1, later tool work invalidates that handoff snapshot. Valid normal and legacy completion paths retain their existing contract.

## Reviewed evidence and independent sampling

Issue pagination and renewal validation use `lastChangedSeq` as a material evidence boundary. An identical repeated open report preserves that boundary and existing pagination cursors; changes to issue content, state or revision still invalidate them. The ordinary observation cursor continues to reflect newly received progress events. Durable replay uses the same rule, so reconnect does not turn a duplicate into a new material change.

A reviewed run may pin up to 16 `reviewWatchPaths` (workspace-relative file/directory prefixes) in its packet and receipt. They participate in request idempotency and are inherited by recovery continuations; they grant no write authority.

Worker progress may carry bounded `reviewEvidence`: up to 8 criterion claims (`workstreamId`, zero-based `doneWhenIndex`, `status=met|unmet|unknown`, evidence text), 3 plan changes, 5 negative evidence items, and 8 evidence paths. Text/path entries are capped at 256 characters. All lists and per-list `omitted` counts are required when this object is supplied. Old progress remains readable. The Host rejects malformed/oversized objects; MCP defensively marks malformed or unknown criterion references without discarding an otherwise valid risk signal. Evidence paths are unverified locators, not artifacts or scope exemptions. Compression retains unresolved failures and uncertainty before positive narrative.

For `execution-lease-v1`, optional `reviewEvidence.issueUpdates` supplies at most 8 unique `{id,status:open|resolved,summary,evidence,expectedRevision?}` deltas. IDs match `[A-Z][A-Z0-9_-]{0,63}`; summary and evidence are nonblank and at most 256 characters. Host reconstructs `reviewIssues` from paired, successful, accepted native progress results in the exact Root run and linked predecessor runs. It does not trust call arguments or a worker-supplied cumulative snapshot. Ordinary negative strings receive deterministic `NEG-` IDs; unmet/unknown criteria use `CRIT-<workstream>-<index>`; omitted negative evidence opens `OMITTED-NEGATIVE`. A later empty list, zero omission count or met claim never implicitly resolves an issue. Unknown or contradictory resolutions are rejected. Each resolution requires its existing ID, current expectedRevision and evidence in accepted progress before completed handoff; unresolved/invalid records prevent completion and independent acceptance. Resolutions remain worker claims, not Host-verified results.

`dsh_execution_control` status and observations expose the reconstructed ledger: openCount, up to 16 oldest open entries, omitted count, invalidRecords and lastChangedSeq. Display truncation never deletes underlying issues. Replacement MCP and Host reconstruction use existing durable session events; new unrelated runs are isolated while linked continuations retain issues. Ordinary issue updates stay on the existing cadence, and the heartbeat adds `UNRESOLVED_REVIEW_ISSUES`. No extra model call, secondary database or complete-log transfer is required. Legacy runs keep their old contract; the new ledger applies where execution authority is supported.

Reviewed waits expose `reviewSignals` from the existing root-session Host event fold: watched-path changes, negative/pending verification, worker milestones, and missing/incomplete/invalid summary or partial activity coverage. Path matching happens before normal activity preview truncation; unknown shell effects and truncated Host snapshots remain coverage gaps. These are bounded review hints at the normal cadence, not new early-wakeup signals or a semantic success detector. `summaryCoverage=PROVIDED` means supplied claims, never verified truth.

The Codex skill independently samples actual critical files at material milestones, watched changes or evidence gaps. It compares distinct cadence windows for two observations lacking independently checkable progress; that semantic comparison lives in Codex context and is not a Host timeout/failure counter. Reconnect without that context triggers a fresh check. Codex may direct corrections inside the original task authority while Root owns implementation; scope/acceptance changes and sensitive or external effects remain human decisions. Final independent review is still required, and no extra model is called for compression, planning or evidence folding.

### Reviewed completion evidence gate

New reviewed admissions pin `terminalReviewContract=criteria-v1` in the durable packet and echo the admitted value in the receipt. Delegated runs do not set it. Retries return the original admitted contract, and recovery continuations inherit the parent value; historical runs without the field retain their previous completion rules. An upgrade never retrospectively invalidates a historical handoff.

For this contract, a completed `supervisor_handoff` must supply `finalReview` using the reviewEvidence shape with a larger bound of 40 criterion entries (5 workstreams × 8 doneWhen). Every doneWhen must appear exactly once, with a matching workstream/index, status met and nonblank evidence. A final table needs at least one workspace-relative evidence locator, zero omitted counts and no unresolved negativeEvidence. Plan-change, negative-evidence, locator and text bounds remain the same as progress evidence. Supporting admitted artifacts can hold detail but do not replace the table. Resolved failure history belongs in verification summaries or admitted reports rather than disappearing from the evidence trail.

The Host validates before artifact admission and before concluding the turn. An incomplete/invalid table rejects that tool call; blocked and failed exits remain available without a complete table. MCP independently rejects a malformed accepted completed result as FAILED/PROTOCOL_ERROR at terminal-review-evidence. A valid final table is returned as bounded worker evidence alongside REVIEW_TERMINAL; it cannot attest that Codex inspected files or independently reran verification. Existing identity, artifact confinement, Git scope, turn-end and child-convergence checks still apply.


### Supervision boundary corrections

- Durable parent lineage and own post-admission activation determine child affiliation. Copied Root packets or purported child run IDs cannot detach budget, recovery, completion or observation ownership. Fork seeds and historical inactive children remain excluded. Only a durable Root can own a budget reservation.
- For execution-lease-v1, a completed handoff is a snapshot. Any subsequent tool call or result before the terminal turn end invalidates it: MCP reports FAILED/PROTOCOL_ERROR and Host admission/independent review reject it. Root must integrate the new result and hand off again. Blocked/failed reporting stays available.
- The initial generation-zero grant may omit judgment. Every later grant (including staging a proposal and restoring an expired, paused or restarted lease) and every renewal requires a fresh context-bound judgment, with a strictly newer observation than the last recorded grant/renewal judgment. Renaming a phase cannot bypass this check.
- A validated Root review request withdraws prior authority before channel/PTC preflight. Cancellation during approval persistence cannot publish executable authority; failure while persisting the withdrawal remains closed until restart/reconciliation.
- reviewIssues schemaVersion 2 includes per-issue revision. New evidence and reopen advance it; identical open reports are idempotent. Resolution requires the current revision and an open issue. Legacy accepted records are replayed deterministically until the first versioned progress result; new calls and later downgraded records cannot omit the revision.
- Status returns at most 16 open issues and nextCursor when more exist. Pass it as issueCursor on another status call. The cursor is bound to the ledger snapshot; changed ledgers reject it and require restarting pagination. Pagination is read-only and never alters grants. Worker claims and explicit resolutions still require supervisor judgment; versioning does not prove their truth.


## Reviewed engineering judgment workflow

Reviewed supervision establishes an evidence-based baseline before dispatch: approach and explicit unknowns in `context`, preserved invariants in `constraints`, and material review triggers in `executionBrief.integration`, linked to existing workstreams/doneWhen. Insufficient context leads to bounded investigation before affected implementation. These fields preserve the original user scope and permissions; they do not create a new authority channel.

At each review Codex distinguishes Worker claims, Host observations and Checked evidence, with concise locators and the criterion each supports. Missing inspection stays explicit. A runtime-correlated successful command is an execution result, not proof of test coverage; artifact confinement is not independent verification of artifact claims. Conflicting evidence requires a targeted check, not acceptance based on labels.

Before every grant/renew, including generation zero in this workflow, Codex considers one phase-relevant counterexample and records its answer or uncertainty and actual authorization boundary in the existing `judgment.evidence` (512 characters). A critical unanswered case keeps affected execution closed or permits only a genuinely smaller safe phase. Material changes to the proposal require a revised proposal, not conditions attached to Approve. Existing `asOfSeq`, original criterion references and Host capability checks still apply. Generation-zero omission remains wire-compatible for historical clients; the updated reviewed skill supplies the judgment. Evidence labels and counterexample quality are supervisor declarations, not mechanically proven properties.

The detailed examples live in `skills/codex-dsh-supervisor/references/engineering-judgment.md` and ship with the skill. The task compiler and native review tool also prompt Root for a failure scenario, answer/unknown and evidence locators within the existing bounds. Delegated mode gains no new checkpoints. This change adds no model calls, automatic repeated full verification, schema version, continuation requirement or additional progress-history mechanism.

### Follow through on the previous expected result

At each distinct reviewed observation and before grant/renewal, Codex reads the exact run's `executionAuthority.lastRenewal` (or read-only status) and compares its nextExpected, criterion and asOfSeq with current evidence. It distinguishes met, still progressing, justified adjustment, insufficient evidence and off-track. These are supervisor assessments, not new wire enums or an automatic failure detector. The compact comparison and reason belong in the existing 512-character judgment.evidence; the nextExpected remains one concrete in-scope observable result capped at 256 characters. Account for unfinished work before replacing it. Five minutes is the observation cadence, not a completion deadline; aggregate tool/test counts alone cannot satisfy a specific expectation.

lastRenewal is the latest durable grant/renewal judgment, not an append-only expectation history. Pause/revise preserve it and record their actual authority change plus supplied evidence/asOfSeq in decisionHistory. Inspection-only notes remain in Codex context; never manufacture continue authority for bookkeeping. Same-run reconnect recovers the baseline without redispatch. An absent prior judgment establishes an initial baseline; a new continuation run uses recovery evidence for its new baseline. Repeated same-cursor polls do not count as multiple stalled periods. A supervisor forecast does not silently add a new worker obligation or expand task scope. Native questions, failures, recovery and terminal acceptance retain precedence.

Root accounts for its previously reported nextAction at meaningful milestones through existing criteria/planChanges/negativeEvidence, with no extra routine updates. Comparisons remain semantic Codex judgments: Host validates freshness, identity and capability bounds but cannot prove that an expectation was fulfilled. No new model call, periodic test run, schema version, database or control action is introduced.


## Durable supervision decision history

The execution-authority state atomically includes `decisionHistory` for actual grant, renew, pause, revise, independent verdict, proposal request/resolution and Host-enforced invalidation/scope rejection. It uses the existing fsynced authority file, not a second journal. Rejected stale commands, ordinary status reads and effect-allowance consumption add no entry. Post-write evidence invalidation and approval cancellation append a Host enforcement entry when their compensating state is saved; persistence failure keeps authority closed. After a crash, current authority is `RESTARTED`, regardless of an older recorded approval. History is not a replay instruction or proof that an effect executed.

Each entry includes generation/previousGeneration, timestamp, action/source, bounded reason, optional submitted observation/evidence/judgment/verdict, and before/after authority summaries. Path previews contain up to 4 paths of 256 characters plus total/truncation and a digest of the complete path list; they cannot reconstruct a grant. Sources are `SUPERVISOR_DECLARATION`, `REVIEW_CHANNEL_DECLARATION` (Codex or a human through the native question channel), `WORKER_REQUEST`, and `HOST_ENFORCEMENT`. Native feedback is retained up to 1024 characters with `evidenceTruncated` when needed; its event boundary is absent because the answer protocol supplies no assessed observation. No raw reasoning, tool arguments/results, diffs or model-generated compression is introduced. Evidence strings remain caller declarations, not mechanically proven facts.

`pause`/`revise` accept a compact `evidence` and current-run `asOfSeq`; the reviewed skill supplies them when available. Emergency pause remains compatible without them and the history does not invent a basis. Grant/renew records the existing fresh criterion-linked judgment; `record_review` records the existing independently declared final verdict. Neither history nor a past accepted verdict overrides current completion, recovery or authorization checks. Free-form steering delivery and every inspection-only judgment are outside this history.

The latest 64 entries are retained, newest-first pages of 8 in execution status and `dsh_review_context.decisionHistory`. `recordedCount` counts all recorded transitions, `droppedCount` identifies evicted entries, `remainingCount` counts retained entries after this page, and `startedAfterGeneration` identifies the unrecorded legacy prefix. `NOT_RECORDED` explicitly represents an untouched/legacy state; first mutation starts recording without fabricating prior decisions. Corrupt present history fails closed rather than being treated as absent. This is bounded operational history, not a complete or tamper-evident audit log.

Pass `nextCursor` as read-only `historyCursor` with the same session/run and review event boundary. The cursor binds the persisted history snapshot and identity; another decision invalidates it even if no session event arrived. Reread the first page on conflict. Paging does not mutate authority, reset cadence, redispatch, or invoke a model. New build identity checks prevent a silently mixed installed stack; review context also rejects a Host response lacking history support.

### Reviewed plan revisions and failure history

Read `dsh_review_context` at the latest observation. A new run starts at
`planGuidance.revision = 0`. To correct the approach, call `dsh_steer` with
the exact session and run, a self-contained `message` (512 characters max)
and `planUpdate: {baseRevision: 0, nextStep: "Reproduce resume across two processes"}`.
The Host checks the current revision under the admission lock and rejects a
second pending update. Plain steer remains unversioned. A receipt only confirms
submission. Reobserve until the matching consumed `user/message` appears in
`planGuidance.latest` with a higher revision. A cancelled inbox entry has no
effect. A replay with an old base increments conflicts. Reconcile conflicting
directions against the original objective before proceeding. Root sees this
projection on accepted progress. Neither projection proves compliance or
modifies scope, criteria, leases or completion rules.

`workingHistory.entries` combines accepted Root failure reports and milestone
negative evidence, newest receipt first. The worker owns the hypothesis.
Verify it against the referenced event before ruling out a cause. The default
4096-byte UTF-8 JSON array budget can be changed with `historyBytes`
(512–8192). Up to 24 whole entries fit. Inspect `omitted` for both upstream
and local omissions. Increase the budget or inspect the source events when
needed. This limit does not trim the baseline, issues or authority.
