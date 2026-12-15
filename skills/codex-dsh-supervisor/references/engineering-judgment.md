# Engineering judgment for reviewed supervision

Use this before dispatch and when deciding a reviewed grant, renewal or material proposal. These are decision rules for the current Codex turn, not a new model task or a requirement for extra full-suite verification. Existing user permissions, original acceptance criteria, exact-run controls and bounded evidence limits still govern. Delegated supervision stays autonomous.

## Establish what could go wrong before dispatch

Use the task context and a small relevant repository inspection when needed. Encode a short baseline in fields already sent to Root:

| Existing field | Decision-bearing content |
| --- | --- |
| `context` | Proposed approach with its factual basis; material assumptions explicitly known or unknown; workstream/doneWhen each uncertainty affects. |
| `constraints` | Concrete invariants that must survive the change, preserving all explicit user constraints. |
| `executionBrief.workstreams[].evidenceToGather` | A locator or bounded question that could resolve a material unknown, when useful. |
| `executionBrief.integration` | Which interface, persistence, authority or approach changes require another review; Root integration duties. |

Example for a recovery change: prefer reusing the durable request lookup because the current API already exposes it; preserve request identity and the public response schema; crash-after-commit behavior is unknown until the existing recovery path is inspected. Changing that identity contract requires review. Tie this to `RECOVERY` and its no-duplicate-dispatch doneWhen. These are examples, never facts to insert into another project without evidence.

If the baseline cannot yet be established, write the gap explicitly and let Root investigate. Do not authorize implementation whose safety depends on an unexamined assumption. A routine parser fix needs only its real compatibility constraint and uncertainty, not an invented distributed-systems checklist.

## Judge what the evidence supports

Use the read-only `dsh_review_context` projection at reviewed decisions. It reuses admitted task fields, event folds and Host authority; it is not a DSH-authored report. The Host validates `asOfSeq` when reading authority. Reobserve on a changed boundary without replacing the cadence baseline or replaying the task. `baseline.executionBrief` retains the full admitted workstreams/doneWhen; other baseline fields and authority paths are previews with explicit omitted counts. If a material baseline item is omitted, recover the exact original task instruction from available task context or the user before relying on it; do not infer omitted constraints or authorize from a truncated path. No raw task-packet export is provided.

`host` activity and uncertain effects cover Root events only; use `dsh_agents` for children and `dsh_wait`/`dsh_recover` for terminal/run-tree validation. Issue entries are durable worker reports, not independent findings. Worker evidencePaths are untrusted locators and this tool neither reads nor validates them. `supervisor.previousExpectation` and `independentReview` are existing declarations; the tool performs no Checked inspection. A missing record means unavailable, not passed. Even a recorded verdict matching the boundary does not replace the normal completion checks. Omitted issues, pending risks, truncated baseline and partial activity remain explicit review gaps.

Maintain the distinction in each compact review:

- **Worker:** DSH's milestone, reported test outcome, explanation or artifact content. Useful leads, not independent confirmation.
- **Host:** runtime-correlated activity, tool result, failure, identity, sequence or authority state. A successful command does not establish adequate test coverage or semantic correctness.
- **Checked:** a file, actual diff, relevant test body/result or artifact content Codex directly inspected. State what was inspected and what it establishes; reading a worker report only verifies what that report says.

Missing categories remain explicit (`not inspected` / `not observed`); do not invent an independent check to obtain a grant. Match the evidence to the original criterion: a parser unit test cannot establish crash-safe admission, and a file edit cannot establish a passing test. Resolve conflicting sources with a targeted check of the disputed fact. No reasoning traces, full logs, diffs or tool arguments enter `judgment.evidence`.

## Challenge the proposed authority before granting it

Choose one plausible failure mode that matters for this phase. Ask what would happen and which existing evidence supports the answer. Reuse an earlier relevant challenge when appropriate; novelty is not the objective.

| Evidence and consequence | Decision |
| --- | --- |
| The failure mode is addressed by relevant inspected evidence; phase fits existing scope | Grant the concrete bounded phase and retain the concise basis. |
| It remains unknown, but a narrower phase is safe without assuming an answer | Limit the actual paths/capabilities, effects and phase; state what remains unauthorized. |
| It remains unknown and the requested effects rely on it being safe | Keep affected execution closed; Revise with a specific investigation/evidence request. |
| Resolution changes user scope, acceptance or sensitive/external permissions | Ask for the missing user decision, preserving any authority already given. |

Use the same judgment for the staged grant and the exact native proposal answer. A conditional approval in prose cannot narrow a broader Host grant. If narrowing changes the submitted proposal materially, request a revised proposal rather than approving the old one with hidden conditions. For an already granted phase, pause before a material corrective intervention, as required by the main skill.

Compact `judgment.evidence` example (within 512 characters):

> Worker: claims retry-safe. Host: focused test passed at seq 42. Checked: recovery.ts lookup, test covers ordinary retry only. Counterexample: crash after commit before receipt remains unknown. Decision: grant fixture-only work; recovery implementation remains closed.

The corresponding grant must actually restrict paths/capabilities to that safe phase; this wording alone grants nothing. Preserve `asOfSeq`, original workstream ID and zero-based doneWhen index. Set `nextExpected` and follow it through at the next distinct observation as below. For a critical unaddressed counterexample, do not send `decision=continue` for the unsafe implementation phase.

## Compare the result with the previous expectation

Read the exact current run's `executionAuthority.lastRenewal` before writing the next grant/renewal judgment. It is the latest continue judgment, not a worker promise. The separate `decisionHistory` retains actual authority transitions and their basis; use it to recover intervening corrections and Host invalidations. Match its `asOfSeq`, workstream/doneWhen and `nextExpected` against current Worker/Host/Checked evidence; use read-only status if the observation does not carry it. On same-run reconnect this record remains the baseline, although Host restart closes the old lease. If absent, state that this is an initial baseline. A new continuation run starts a new baseline from its recovery evidence rather than treating an old expectation as already met.

| Comparison | Consequence |
| --- | --- |
| Expected evidence appeared and supports the criterion | Mark met; choose the next bounded result. |
| Result is not ready but relevant evidence shows useful progress | Mark still progressing; continue within justified authority. Do not impose an invented five-minute deadline. |
| Evidence reveals a necessary prerequisite or the original forecast was wrong | Explain the adjustment and its evidence, retain the unresolved goal, and set a justified new expectation. Material plan/scope changes retain their review/user boundary. |
| Summary omits the result or available evidence cannot establish it | Mark insufficient evidence; inspect the smallest relevant locator or ask Root a specific in-scope question. Missing evidence alone is not proof of failure. |
| Evidence shows work drifting from the agreed goal without a valid reason | Mark off-track; pause before corrective steering and direct Root back to the original criterion. |

Use the existing `judgment.evidence` for the concise comparison, including the prior record's sequence and criterion. It shares the 512-character limit with the evidence sources, counterexample and decision. Example:

> Follow-up@12 API[0]: unclear; retry test still absent. Worker: 20 tests passed. Host: test command succeeded. Checked: not inspected. Counterexample: lost receipt remains unproven. Decision: fixture-only phase; implementation stays closed.

Keep the next expected result concrete, for example `Show the existing retry test covers a lost receipt without a second dispatch`, not `Make progress`. Select a result already within the agreed task and phase. A private supervisor forecast is not a new worker obligation: if a necessary next step has not been communicated, give specific authorized guidance through Root. Do not send a routine steer just to echo every expectation, and do not demand an extra test when existing evidence answers the question.

Assess the old expectation before replacing it. Do not repeatedly move an unfinished result into the future without explaining the evidence and the remaining work. A new phase or different criterion does not erase the outstanding result; reconcile it explicitly. When the right decision is inspect/correct, include the comparison in `pause`/`revise` evidence with the assessed `asOfSeq` when changing authority, retain any inspection-only note in Codex context, and use the existing steer control; never manufacture a continue grant for bookkeeping. A later justified grant can carry the comparison. No comparison mechanism changes native question, failure, recovery or completion boundaries; final acceptance still checks the original doneWhen, not merely the last predicted milestone.

Same-cursor status polls cannot establish multiple stalled periods. Keep the five-minute cadence and bounded summaries; no additional model task, routine report or repeated full-suite run is required. Decision history shares the authority store: latest 64 changes, newest-first pages of 8. Check omission and legacy-gap metadata before relying on it. It does not record every inspection-only judgment, prove a correction reached Root, or replace current authority status; a past approved entry can be followed by invalidation or a Host restart.

## Review traps to avoid

- “All tests passed” with no evidence about the disputed branch: identify the coverage gap, not completion.
- An admitted artifact says “verified”: path validation establishes confinement, not truth of its claims.
- Missing independent inspection: state it; inspect only if needed for this material decision.
- A changed public interface hidden inside an otherwise successful phase: require review against the invariant, regardless of the passing tests.
- A known in-scope repair: direct the correction through Root; do not ask the user to reauthorize ordinary engineering work.

Host validates identities, evidence references and grant limits, but these labels and sentences remain supervisor declarations. No format can prove the judgment was sound. Do not claim that a protocol regression test or skill validator measures engineering judgment quality.
