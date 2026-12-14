# Benchmark design

Use a fixed 12–20 task suite and compare three conditions against the same repository revision, tool permissions, timeout, and acceptance tests:

- A: Sol performs the task directly;
- B: one DSH worker performs it without Codex supervision;
- C: Sol supervises a DSH worker through `dsh-gate`.

The minimum 12 tasks should include two each of: localized bug fixes, cross-package changes, unknown-root-cause debugging, test additions, read-only architecture investigations, and approval/question-dependent tasks. At least two writer tasks must exercise independent Git worktrees; same-working-tree parallel writers are an invalid run, not a concurrency result. Freeze task prompts and setup commits before running any condition.

Record one row per task and condition with:

```csv
task_id,condition,setup_commit,success,acceptance_passed,wall_seconds,sol_input_tokens,sol_output_tokens,dsh_uncached_input,dsh_cache_read,dsh_cache_write,dsh_output_tokens,dsh_turns,human_interventions,approval_count,question_count,recovery_reports,terminal_status,failure_kind,notes
```

Primary metrics are acceptance-test success and wall time. Secondary metrics are Sol token use, DSH token/cache use, number of interventions, and terminal-state correctness. A run is successful only when its predeclared acceptance checks pass; model self-report is not sufficient. For condition C, `COMPLETED` must also satisfy the valid handoff plus corresponding `turn/end` invariant. Record wait timeouts as observations rather than task failures, and retain typed `failure_kind` values instead of collapsing them into a generic error.

Run tasks in randomized condition order with at least three repetitions when cost permits. Report medians and bootstrap confidence intervals; publish raw rows and exclusions. Do not claim cost savings until provider billing can be joined to the token fields—DSH telemetry currently reports token/cache quantities, while Codex owns Sol usage and quota telemetry.

## Paired report

Run `node scripts/benchmark.mjs trials.jsonl` locally. Convert each independent observation into one JSON line. The following example shows the schema only.

```json
{"task":"fixture","trial":1,"condition":"C","commit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","checks":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","seconds":15,"passed":true,"terminal":"COMPLETED","handoff":true,"turnEnded":true,"childrenSettled":true,"usd":null}
```

Use the same task, trial, full Git SHA and SHA-256 of the frozen evaluation contract (prompt, permissions, deadline and independent checks) in A, B and C. Supply an observed terminal result, elapsed seconds and independent pass decision. For C derive all three completion flags from the final wait. Enter the combined billed USD or null when unavailable. Missing bills suppress the affected median. Waiting and timeout observations and missing arms exclude the trial. Duplicate arms or mismatched comparisons stop the report. The script does not execute providers, reconstruct prices, or infer significance.

## Freeze a run before collecting data

Run `node scripts/benchmark-plan.mjs "$(git rev-parse HEAD)" gate-dec14 3` to emit JSONL assignments. The seed replays the order within each task and trial. The default is 12 tasks across six categories, three conditions and three repetitions, or 108 assignments. Run writers in separate disposable worktrees. Freeze identical fixtures for every arm and use an independent grader. The generator does not execute assignments or authorize sending source to external providers. A schedule contains no measurements. The evaluator counts completed, failed, cancelled and terminal escalation observations. Pending or unknown states exclude the entire trial.
