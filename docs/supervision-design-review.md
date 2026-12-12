# Supervision execution control review

## Unified review context — 2026-09-22

Added `dsh_review_context` for current reviewed runs. It combines admitted criteria, prior expectations, worker evidence, Root event activity, durable issue pages, accepted artifact manifests and authority using existing storage. The gateway freezes the event snapshot; an anchored Host status validates the same run and event boundary after the authority store read. Missing/stale anchors fail closed. There is no new model, execution grant, independent inspection, journal write or acceptance decision.

Fresh temporary-copy verification: **43 files, 518/518 tests passed**, including **11 new review-context cases**, the authenticated loopback transport and existing pinned-native composition tests; no tests skipped. All package build/type/syntax checks, source build identity, Git whitespace and skill frontmatter checks passed. The new cases exercise the public MCP handler, production Host control, omission retention, same-run MCP replacement, fixture Host restart, stale/foreign boundaries, issue pagination, raw-payload exclusion, truncated baseline, and delayed authority-store reads. The first targeted run identified two fixture expectations that omitted automatically tracked criterion issues; the fixture now explicitly represents a worker claiming success alongside an unresolved negative report.

The evidence fold covers Root events; child convergence and terminal validation remain in wait/recover. Worker locators are not automatically read, supervisor declarations are not independently verified by the projection, and large previews explicitly report omissions. The initial sandbox denied a loopback listener; the authorized temporary-copy full suite subsequently passed with a random local port and synthetic credentials. No real provider task, live Host/Codex restart, deployment, commit, push or release was performed. These are local composition results, not a live supervision effectiveness evaluation.

Status: implemented locally for new reviewed runs using `execution-lease-v1`; deployment and provider smoke tests are not performed in this change. Existing historical runs retain their original contracts. This is not a full-system certification.

| ID | Structural issue | Current correction / remaining boundary |
| --- | --- | --- |
| S1 | Worker can omit its first review. | Host holds the first effect before execution. Codex sees AWAITING_GRANT and grants an already-established phase or returns Root to investigation. |
| S2 | Boolean approval has unlimited scope/lifetime. | Durable phase grants have tool/path capabilities, a ten-minute maximum lease, at most 64 effects and a monotonic generation. Semantic correctness inside an approved phase still requires Codex judgment. |
| S3 | Steer does not actually pause. | Explicit pause revokes new Root/child effects; the final native guard rejects stale reservations even after permissive middleware. In-flight effects cannot be undone. |
| S4 | allowedScope is not a preventive sandbox for arbitrary scripts. | Known file tools get path/link/type preflight checks. Narrow-scope scripts are denied. Residual: path preflight is not race-free backend confinement. |
| S5 | Cadence does not prove supervisor liveness. | Leases expire without renewal; paused/expired/restarted provider requests wait locally. Replacement MCP reads existing state. Codex is not automatically relaunched. |
| S6 | Worker completion is confused with supervisor acceptance. | record_review persists a separate supervisor declaration at an exact settled completion boundary. It is not proof of independent reasoning or a hash of workspace contents. |
| S7 | Build ID covers only the Host. | The build identity now includes MCP and packaged skills; new reviewed admissions require the execution contract. Residual: no hash proves which instructions an active Codex turn loaded. |
| S9 | Latest summary can erase unresolved problems. | Host reconstructs stable issue IDs from accepted durable progress; explicit evidenced resolution is required and omission cannot close them. Entries remain worker claims. |
| S10 | Renew can become mechanical. | Host requires a fresh observation/criterion/basis/next-result judgment and persists the latest declaration. Format and references do not prove sound reasoning. |
| S8 | Commands may trigger indirect files/network/hooks. | Only audited opaque backends may be explicitly granted under original full-cwd scope; capabilities report externalEffectConfinement=NOT_PROVIDED. Residual: network/hooks/background work need backend enforcement; an acknowledgement is not user permission. |

An additional composition correction prevents child-authored task markers from detaching a child from the Host's parent execution authority. Effectful children must use the canonical Root cwd. Root still owns child management; Codex controls the run-tree grant, not individual child implementation.

## State and persistence

- Investigation permits known read tools. Root review/progress/failure reporting and protocol-validated terminal handoff remain available.
- Proposals withdraw earlier authority. The supervisor grants the concrete phase, then answers the exact native question. A staged grant stays AWAITING_REVIEW until the exact proposal is approved. Pending renewal is rejected. Rejection/channel failure closes that proposal even after regrant; late replies cannot alter a newer proposal or undo a pause. Concrete correction feedback is retained.
- Grant and renewal use compare-and-swap generations. An uncertain control result is reconciled with status; it is never blindly replayed.
- Files are atomically replaced and fsynced before acknowledgement. Each effect consumes its allowance before admission. I/O failure closes cached authority. Crash/cancellation does not recycle uncertain consumption.
- A new Host instance invalidates leases. Continuations begin without inherited authority. Existing recovery-capsule and uncertain-effect reconciliation rules remain binding.
- Pause prevents new effects. Tracked active calls are reported separately; zero tracked calls cannot prove all background processes stopped.

## Verification boundaries

Repository regression tests cover omitted reviews, pause/stale generation, expiry/provider waiting, concurrent allowances, persistence failure/restart, file/link preflight, automatic out-of-phase pause, independent declarations, admission compatibility, and MCP reconnect without redispatch. The native composition suite loads the pinned DSH tool scheduler when `DSH_NATIVE_CHECKOUT` is supplied (or a local checkout exists); it performs only temporary file effects and verifies Root/child gating and late permissive-policy rejection. Its coordination regression uses the native report/control adapters with an isolated delivery service: paused reporting/stopping, rejected follow-up, revised approval, child file effect and final report. This does not prove real agent-loop termination. A separate production-plugin fixture exercises the question handler, execution-control route and durable store across channel failure, regrant/rejection, pending renewal, pause/late approval and correction feedback. Gateway reconnect and isolated HTTP tests verify transport of the staged-review state without redispatch. A missing native checkout skips these probes and must be reported, not counted as native coverage.

No provider task is needed for these checks. Live deployment remains a separate acceptance step: load matching Host/MCP/skills with session state reconciled, then verify the Web question, bounded grant and correction flow on an explicitly authorized task. This change does not restart either local Host or Codex, publish a release, or silently upgrade an existing session's contract.

## Local verification result — 2026-09-09

- Final temporary-copy workspace build, typecheck and full suite: **30 files, 394/394 tests passed**.
- Included **3 pinned native scheduler composition tests** and **1 authenticated HTTP round-trip test** on an isolated ephemeral loopback port; no provider was invoked.
- Git whitespace validation and source build identity check passed. Skill frontmatter was parsed and checked with Ruby YAML; the optional Python skill validator could not run because PyYAML is absent.
- New scope/authority behavior is not deployed. No live Host/Codex restart, provider smoke test, commit, push or release was performed. Runtime tests used temporary files and a synthetic credential; production credentials were not inspected.

## Regression correction — 2026-09-12

The earlier passing suite did not cover native child coordination during a closed grant, failed/rejected proposal cleanup after grant changes, or preservation of concrete correction feedback. Those omissions allowed three confirmed regressions: required report/stop/follow-up tools were blocked; a failed or rejected review could leave an executable grant; and the lease wrapper replaced specific supervisor feedback with a generic message.

- Fixed native coordination without bypassing the native sender/parent checks. Reports and stop requests remain available while gated; additional child work consumes an approved grant.
- Persisted proposal identity independently of grant generation. Grants stay staged until exact approval; rejection/error revokes the matching proposal after regrant, pending renewal fails, and stale answers cannot change newer proposals. Rejection retains concrete correction feedback.
- Added regression tests that failed before their corresponding fixes. Final temporary-copy build, typecheck and full suite passed: **31 files, 407/407 tests**, including **4 pinned native scheduler tests**, the production-plugin review fixture, Gateway replacement checks, and the isolated authenticated HTTP round trip. Source build identity, whitespace and skill frontmatter checks passed.
- This validates the tested local composition boundaries. The native delivery service and question channel are fixtures; real provider execution, live Web interaction and real child-loop termination remain **NOT RUN**. No provider task, Host/Codex restart, deployment, commit or push occurred. Tests used temporary files, an ephemeral loopback listener and synthetic credentials; production credentials and the unrelated user artifact were untouched.

## Remaining supervision corrections — 2026-09-12

All four items from the follow-up review now have local implementations and regression coverage:

| Original finding | Local result | Evidence boundary |
| --- | --- | --- |
| Native child reporting/control blocked | PASS | Native scheduler and adapters; isolated delivery service |
| Rejected/failed review leaves grant active | PASS | Production review/control handlers, durable authority and staged-grant regression tests |
| Next summary drops unresolved problems | PASS | Accepted native progress → Host issue reconstruction → omitted summary → snapshot reload → MCP replacement; explicit closure, conflicting/unknown closure, preview overflow and continuation isolation tested |
| Renewal lacks a concrete supervisory judgment | PASS | Missing/invalid/stale/reused observations and foreign criteria rejected; valid declaration persisted and recovered through Host and MCP |

The additional correction-feedback preservation fix remains covered. Latest full verification ran in a temporary copy: **33 test files, 416/416 passed**, including the pinned native scheduler and isolated HTTP suite. Build, typecheck, source build identity, whitespace and both skill frontmatter checks passed.

Issue persistence reuses accepted durable session events; there is no second issue database. The exposed list is bounded, while omitted entries remain in the reconstructed ledger. The latest renewal declaration is persisted with the existing authority state. Worker resolutions and supervisor judgments are attributable declarations, not proof that the underlying check or reasoning is correct.

No additional model or provider task was invoked. No live Host/Codex restart, deployment, commit or push occurred. Tests used temporary files, fixture session reloads, synthetic credentials and an automatically closed loopback listener. Real model execution and live Web interaction remain **NOT RUN**; these results are local composition evidence, not live deployment acceptance. The unrelated user artifact was not changed.

## Adversarial boundary fixes — 2026-09-13

**Local verification: PASS. Live deployment acceptance: NOT RUN.** The six confirmed defects from the Goal audit and the issue-pagination visibility gap have been corrected in the working tree. This supersedes the earlier local result for these specific boundaries, without claiming the remaining engineering risks are eliminated.

| Priority / finding | Correction | Regression evidence | Result |
| --- | --- | --- | --- |
| P0: child packet text detaches budget/recovery/completion ownership | Affiliation follows durable parent lineage and own activation; budget hooks select only a durable Root. Fork seeds and historical inactive children remain excluded. | `token-budget.spec.ts`, `supervision-boundaries.spec.ts` in both packages, `admission.spec.ts`: copied Root packet and conflicting child packet remain charged, observable and blocking while unfinished; incomplete children prevent recovery capsules before provider setup. | PASS |
| P1: handoff followed by more tool work remains successful | For execution-lease-v1, later tool activity invalidates the completion snapshot at turn end; both MCP and Host terminal admission/review reject it. A fresh integrated handoff restores eligibility. | `supervision-native-boundary.spec.ts` uses the pinned native step scheduler with production handoff/progress tools: no trailing work succeeds; positive or negative trailing progress fails. Host admission test independently rejects the old boundary and accepts a fresh one. | PASS |
| P1: regrant bypasses renewal judgment | Every grant after generation zero requires the same fresh context-bound judgment as renewal. Initial optional judgments are validated and persisted. | Regrant, phase rename, pause and restart cannot reuse or omit judgment; current valid judgment succeeds and persists. | PASS |
| P1: cancellation during approval persistence leaves execution open | Cached authority stays withdrawn through approval and cancellation persistence; queued effects remain serialized and denied. Failed withdrawal persistence remains closed; a replacement Host invalidates the saved lease. | Pending child allowance, aborted approval write, disk-failure and restart tests; existing valid approval and stale-reply controls retained. | PASS |
| P1: missing question channel leaves previous grant live | A validated Root request withdraws authority before channel/PTC preflight, with matching-proposal cleanup on errors. | Production-plugin tests for missing channel and unsupported PTC, plus prior channel-error/rejection/feedback lifecycle tests. | PASS |
| P1: old resolution closes a reopened issue | Per-issue revisions bind explicit resolution to the current open issue; changed evidence/reopen advances revision. Accepted historical records have a bounded legacy replay path; later unversioned closures are rejected. | Production progress replay test, schema parity, revision/idempotence and legacy migration tests. Tool-result preview revisions survive durable replay. | PASS |
| P2: more than 16 unresolved issues cannot all be inspected | Read-only status pagination uses a snapshot-bound cursor; changes invalidate it and require rereading the first page. | 18 issues, later-page retrieval after fixture restart and replacement Gateway, unchanged authority generation, mutation rejection, stale cursor rejection, zero redispatch. | PASS |

Final verification used an isolated temporary copy of the current candidate: **36 test files, 445/445 passed**, with build and typecheck passing. This includes **7 pinned native scheduler composition cases** and the isolated authenticated HTTP round trip. The first run of the converted 13 audit probes produced 12 failures and one existing positive control; the corrected regression cases now pass. Full-suite verification caught a legacy PTC compatibility regression during implementation; the new terminal rule is scoped to the new execution contract, and the legacy positive control passes again. Source build identity, Git whitespace and both skill frontmatter checks passed.

The native completion tests run actual tool-step scheduling but append their final turn-end event in the fixture; they do not run a provider or prove real full-loop termination. Question delivery, session snapshots and Web are not a live deployment. Worker evidence and supervisor judgments remain declarations rather than proof of truth. Existing residual boundaries remain: in-flight/background effects cannot be undone by lease revocation, arbitrary shell/network effects are not confined by this plugin, and path preflight is not a race-free filesystem sandbox.

No additional model/provider/subagent task was invoked. Source, packaged skills, tests and documentation were modified as authorized; build/test artifacts and synthetic state stayed in temporary directories. The HTTP test opened and closed a random loopback listener. No real Host/Codex restart, production credential access, deployment, commit, push or release occurred. The managed DSH checkout and unrelated user artifact were not modified. The local repair is ready for commit review; live acceptance remains a separate step using matching Host, MCP and skill builds.


## Consistency-boundary follow-up — 2026-09-13

**Local repair verification: PASS. Live deployment: NOT RUN.** This result supersedes the 445-test candidate above. The subsequent audit's six counterexamples are grouped into three shared consistency defects; they are not six independent architectural problems. Earlier fixes did not cover these neighboring entrypoints and asynchronous publication intervals.

| Root boundary | Final correction | Fresh evidence | Result |
| --- | --- | --- | --- |
| Current completion identity (P0) | Host admission/review and MCP share the terminal-turn predicate. A latest bare/error turn cannot fall back to an earlier completed handoff; terminal declarations also revalidate current live descendants at publication. | Host admission counterexamples; production Host handler plus Gateway failed-turn comparison; fresh completion positive controls; child activation during declaration persistence. | PASS |
| Actual provider dispatch (P1) | A pinned-runtime compatibility shim gates the actual adapter entrypoint after preparation and downstream middleware. Native signals bind the original run; pause, expiry, restart, cancellation and superseding runs cannot lend stale authority. Raw session streams prepare once and traverse middleware once; replacement installs a live guard over the unloaded closed boundary. | Actual pinned ReactLoopAgent step and LlmRuntime with a synthetic adapter: preparation/middleware barriers, revoked authority, valid release, raw stream, replacement and missing-interface rejection. No real adapter/provider invocation. | PASS |
| Durable authority publication (P1) | Grant/renew validate inside the authority queue and after persistence before publishing cached authority. Changed evidence causes a paused successor generation and rejection, including initial grants. Terminal acceptance rechecks Root/child boundaries. Returned issue state matches publication. Failed withdrawal persistence leaves authority closed. | Real Host handler and FileExecutionStore write barriers for initial grant/regrant/renew; fresh judgment restores authority; failed withdrawal plus restart; changed Root/new child/unchanged terminal review. | PASS |

Fresh verification in an isolated copy: **39 files, 465/465 tests passed**, including 20 additional regressions/controls relative to the preceding 445-test candidate. Build, typecheck, build identity, Git whitespace and both packaged skill frontmatter checks passed. No native-composition test was skipped. Build identity: `sha256:a096a2e9f9e5e8f7e230d6606f7792709664159109d511b3df6c002914b273c8`.

The provider tests execute the real pinned native request loop and LLM pipeline with fake adapter output. They do not test external provider transport, live Web visibility or real Codex reconnection. The new shim depends on private methods in DSH commit `68dd149a1834496ced7308de5a7084328855f13e`; its runtime shape checks reject missing interfaces, but cannot prove the semantics of an arbitrary replacement implementation with matching method names. Changing that pin requires the native composition tests. Already-entered adapter work, transport retries and background/external effects remain outside revocation's undo guarantees. Supervisor judgments and worker summaries still cannot prove their own semantic truth.

This repair changed source, tests, generated build identity and documentation. Verification wrote only isolated build/test artifacts and synthetic state, with a temporary random loopback HTTP listener. It invoked no additional model/provider/subagent task and performed no production credential access, real Host/Codex restart, deployment, commit, push or release. The managed checkout and unrelated user artifact were not modified. The candidate is suitable for commit review; matching runtime deployment and live acceptance remain separate.

## Selected fixes: run control and duplicate evidence — 2026-09-19

**Requested findings 2 and 3: locally verified PASS.** This update covers the two selected findings from the subsequent optimization audit; it does not close the separately reported auxiliary/compaction token-budget omission.

| Selected finding | Correction | Verification |
| --- | --- | --- |
| Old-run steer/cancel can affect a newer run | Both MCP commands now use an authenticated Host run-control endpoint carrying sessionId/runId/action. The production admission coordinator holds its per-session exclusion across the current-Root identity check and complete native operation. A control queued behind new admission is rejected; an admission queued behind control waits. Missing endpoint/identity never falls back to session-only mutation. | Both action types tested in both queue orders, valid current-run controls, child rejection, missing native cancellation, real Gateway-to-coordinator race, no-fallback tests and authenticated HTTP transport with wrong credentials/stale/current identities. |
| Identical evidence invalidates issue pagination and judgment | Repeated identical open reports no longer advance lastChangedSeq; content/state/revision changes still do. The same fold is used for live status and replay. | Stable second-page cursor across identical evidence, changed evidence invalidates the cursor, duplicate progress during renewal preserves the judged boundary, fixture restart preserves that boundary, and prior changed-evidence rejection controls pass. |

Fresh verification in `/private/tmp/dsh-run-control-fix-c4uuiokm`: **41 test files, 480/480 passed**, with build, typecheck, build-identity and whitespace checks passing. This includes 15 added tests relative to the preceding 465-test candidate. Build identity: `sha256:1c2485a2aa1cfc2cd5d1ddc04b525b3b75eecf86f5fbec983143e6f3b3e45c4e`.

These are isolated composition/regression results. Native control effects in the race and HTTP fixtures are instrumented callbacks; no actual model task or real Host mutation was performed. No additional model/provider/subagent call, deployment, Host/Codex restart, commit, push or release occurred. Build/test artifacts and synthetic HTTP state remained in temporary directories. Source, tests, protocol documentation and the build identity were updated for the selected fixes; the managed DSH checkout and unrelated user artifact were not modified. Transport failure can remain ambiguous and does not authorize blindly replaying a control command.

## Auxiliary budget fix and supervision engineering check — 2026-09-19

**CONDITIONAL PASS.** The working tree over `b12e701` passes the local engineering checks below. This is a source/runtime-composition result, not a live deployment or paid-provider certification. The earlier run-control and evidence-cursor repairs remain included.

### Findings, in priority order

- **P0:** no new confirmed defect in the exercised supervision boundaries. This is not a claim that every possible execution path was exercised.
- **P1, confirmed and fixed — auxiliary budget coverage.** `src/index.ts:1246` and `src/provider-dispatch.ts:66` now apply shared durable admission to native compaction, session-title and raw session auxiliary calls. Before the fix, an ordinary usage sample of 20 plus compaction usage of 1100 still reported only 20 against a 150-token budget. Reproduce with `auxiliary-budget.spec.ts`, “counts historical native compaction usage…”; it now reports 1120 and OVERSHOT. The same omission affected recovery and MCP reporting, so this is one coverage defect with multiple projections, not three independent bugs. `token-usage.mjs:6` now supplies their shared usage semantics (`src/recovery.ts:188`, `../mcp-server/src/fold.ts:531`). Recovery and heartbeat regression tests verify deduplication and inclusion.
- **P1, confirmed and fixed — historical run attribution.** `src/index.ts:655` previously accumulated ordinary events after the requested run's next packet. Reproduce with “bounds historical run usage…”: run A uses 20, run B uses 40, then A receives 30 in explicitly attributed late auxiliary usage. Queries now return A=50 and B=40. Successor work no longer inflates the earlier run's budget.
- **P2, residual boundary — semantic supervision.** Host enforcement verifies identity, generations, evidence references, phase permissions, expiry and completion boundaries. It cannot prove the correctness of Codex's engineering judgment or a worker's semantic claims. The skill still requires targeted real-file inspection and independent final verification.
- **P2, residual boundary — effects already started.** Pause closes new tracked calls; it cannot undo an in-flight filesystem operation, shell hook, background process or network side effect. Path preflight is not a race-free filesystem sandbox. These pre-existing limits remain explicit.
- **P2, unconfirmed hypothesis — evidence changing while a staged review resolves.** `resolveReview` does not independently re-fold material evidence. A direct function fixture can simulate this, but the native Root review tool is exclusive; this check did not establish that same-Root concurrent progress is reachable through the supported scheduler. It is retained as a hardening question, not reported as a confirmed production defect.

Auxiliary reservations use independent IDs, share the existing Root/child accounting lock, and persist before provider entry. Native token estimation uses the actual auxiliary input without any estimation-model call. Separate retries count separately; native summary copies do not count twice. Missing/partial usage (including a missing or error finish marker), failed final persistence and ambiguous crashes retain a conservative charge. Ordinary turn end cannot release it. Nested compaction rejects insufficient shared allowance instead of waiting on its own parent. A resumed ordinary request fails explicitly when an orphan auxiliary hold would otherwise cause indefinite waiting. Historical title calls without durable usage cannot be reconstructed retroactively; reported usage and conservative reservations are not an exact bill.

### Acceptance matrix

| Boundary | Result | Evidence / limit |
| --- | --- | --- |
| First effect requires authority; Root/children share the grant | PASS | Pinned native tool scheduler + Host guard, temporary filesystem effects |
| Review requires staged grant plus exact native answer; rejection/pause stays closed | PASS | Production registration, execution-control handler and durable authority lifecycle tests |
| Async provider preparation and budget persistence cannot bypass pause | PASS | Pinned native LLM + synthetic adapter, including pause during the budget checkpoint |
| Exact-run steer/cancel and dispatch serialization | PASS | Admission locking regressions plus authenticated synthetic HTTP transport |
| Duplicate progress does not invalidate material-evidence pagination | PASS | Issue fold and authority publication tests |
| Completion requires final handoff, turn end, child convergence and settled acceptance boundary | PASS | Gateway/native tool composition and terminal publication regressions |
| Budget includes auxiliary calls and Root/child contention | PASS | New auxiliary regressions, ordinary budget tests and native LLM composition |
| Crash/partial usage cannot silently free auxiliary allowance | PASS | Ledger reload, unknown usage, turn-end exclusion and checkpoint-failure tests; synthetic crashes, not killing a live Host |
| Recovery capsule / Host budget / MCP heartbeat use consistent usage semantics | PASS | Shared parser plus projection/capsule regressions |
| Build, typecheck, full suite, build identity, whitespace | PASS | Isolated verification: 42 test files, 503/503 passed, no skips |
| Live Codex ↔ managed Host ↔ Web ↔ real provider task | NOT RUN | No deployment, Host restart, browser interaction or paid smoke test |

The tests combine real pinned DSH request/tool code with synthetic adapters and temporary persistence/HTTP surfaces. They do not prove real-provider token-reporting quality, human proposal quality, or an already-running Codex turn's loaded skill version. Recommendation: commit the reviewed project changes; keep live rollout acceptance separate. The unrelated untracked HTML artifact was neither read nor included in validation.

Verification copy: `/var/folders/3h/5jvhdq014t35q_lr0kcstz8r0000gn/T/dsh-aux-budget-mlir52au`. Build identity: `sha256:c5ecf7da98e820f6cfa290e697c0cca4173a79abe60456e196f148fe096b4ab3`.

Actions in this pass: source/tests/documentation changed as authorized; isolated build output, fixtures and temporary loopback listeners created by tests. No additional model task, real provider call, commit, push, publish, install into the active environment, Host/Codex restart, credential access or external-service mutation. Both existing Host ports were untouched.

## Reviewed engineering judgment: first three improvements — 2026-09-20

Implemented in the project skill, MCP instructions/field descriptions, task compiler and native review-tool guidance. No wire schema or Host state machine was added. The existing judgment is the durable carrier; wording alone is not a new authority mechanism.

1. Before dispatch, Codex records the approach and factual basis, concrete invariants, material unknown assumptions tied to workstream/doneWhen, and review triggers in existing context/constraints/integration fields. Missing context leads to investigation before affected implementation.
2. At review, Codex distinguishes Worker claims, Host observations and Checked evidence with concise locators. Missing checks remain explicit. Command success does not establish relevant coverage; artifact path validation does not validate its claims.
3. Before grant/renew, including the initial grant in this workflow, Codex assesses one relevant counterexample and records the answer/unknown and resulting boundary in the existing 512-character judgment evidence. A critical unresolved case requires revision or a genuinely smaller safe phase; a materially changed proposal must be resubmitted. Conditional prose does not narrow an actual grant.

Instructions and examples: `skills/codex-dsh-supervisor/references/engineering-judgment.md`. That reference is required by the reviewed skill entry point and is included by the existing recursive skill installation and build-identity hashing. Delegated mode gains no new checkpoints. The existing nextExpected mechanism was not expanded into a new progress-history feature.

Validation: focused compiler/production-Host tests **11/11 passed**; isolated full build, typecheck and **42 test files / 505 tests passed, no skips**. Added cases check task-packet round-trip without scope/unknown changes and source-qualified initial judgment persistence through durable reconnect while restart keeps authority closed. These are protocol/persistence tests, not a model-behavior evaluation or a measure of engineering judgment quality. Manual instruction review covered unsupported worker success claims, missing independent checks, unresolved critical scenarios, safe narrower phases, scope escalation and delegated-mode exclusion.

Both skill YAML metadata and reference links passed checks using Ruby's YAML parser. The bundled Python quick validator was attempted but unavailable because PyYAML is missing; no dependency was installed. Git whitespace and build identity checks passed. Build identity: `sha256:a10da1eabfa3b2a4e12ec2662f57f78cac4a95ddc5c0e689ec0699a400b3fcd3`.

Verification copy: `/var/folders/3h/5jvhdq014t35q_lr0kcstz8r0000gn/T/dsh-judgment-z0fi3t79`. No DSH/provider model task, live Host mutation, deployment, restart, commit or push. Existing user changes and the unrelated HTML artifact were preserved; the latter was not read or copied into verification.

## Previous-expectation follow-through — 2026-09-20

Fourth judgment improvement implemented by reusing `executionAuthority.lastRenewal` and its existing nextExpected/asOfSeq/criterion fields. The reviewed skill and MCP instructions require Codex to compare the old expected result with current source-qualified evidence before selecting a replacement. Met, progressing, justified adjustment, insufficient evidence and off-track are semantic assessments in bounded judgment.evidence, not new wire states. Unfinished work must be accounted for; neither activity counts nor five minutes of elapsed time establishes success or drift.

The workflow handles initial/no-record observations, same-run reconnect, paused correction, phase changes, same-cursor rereads and new continuation identities explicitly. A forecast cannot silently add worker obligations or widen scope. Inspect/correct does not issue a continue grant just to save a note. Existing question/failure/recovery/terminal boundaries take precedence. Root accounts for its previously reported nextAction using existing milestone evidence fields rather than adding routine updates. No database, full expectation-history service, control action or model task was added.

Focused checks: **3 files, 36/36 tests passed**. Full isolated verification: **42 files, 507/507 tests passed, no skips**, with build and typecheck passing. New regressions exercise production durable Host control across pause/revise, stale replacement rejection, compared renewal and restart; and a replacement Gateway observation carrying both newer worker progress and the still-outstanding Host expectation, with zero redispatches. Skill YAML metadata/reference links, Git whitespace and build identity checks passed. Instruction review also checked that incomplete-but-relevant progress is not automatically failure and that an unjustified forecast may be corrected explicitly.

These checks establish persistence and protocol transport, not the quality of a model's semantic comparison. lastRenewal remains the latest record only; earlier expectations are not a new durable history. In-process inspect/correct notes remain Codex context until a justified grant. No live provider/Codex behavioral trial was run.

Build identity: `sha256:68d216c7e247507228e9e54c230919b4abcc3f2dd172b4d127f692062e7b2c56`. Verification copy: `/var/folders/3h/5jvhdq014t35q_lr0kcstz8r0000gn/T/dsh-expectation-iesp2g4t`. Authorized source/instruction/test/documentation edits only; temporary verification artifacts and synthetic loopback tests. No commit, push, deployment, active skill installation, real DSH model call, Host restart or credential access. Pre-existing changes and the unrelated HTML file were preserved.
