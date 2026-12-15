# Codex MCP Harness

An MCP harness for Codex to direct, supervise, and review durable coding work executed by DeepSeek Harness (DSH), with bounded authority, recovery, and evidence-based acceptance.

> The product is **Codex MCP Harness**, previously Codex DSH Supervisor. The GitHub repository remains `yidapan666-creator/codex-dsh-supervisor`; installation and download URLs are unchanged. Published packages, CLI, MCP endpoints, skill identifiers, and state directories retain their existing names for compatibility. Codex supervises; DSH executes.

[System workflow](docs/diagrams/dsh-supervision-workflow.svg) · [Reviewed control loop](docs/diagrams/reviewed-supervision-control-loop.svg) · [中文快速上手](docs/quickstart-zh.md) · [双模型协作与 Antigravity 对照](docs/antigravity-orchestration-zh.md) · [模型与推理策略](docs/reasoning-policy-zh.md) · [跨领域派发与任务记忆](docs/shared-memory-zh.md) · [部件规范与可调检查](docs/component-brief-zh.md) · [协作时间线与额度对照](docs/supervision-board-zh.md) · [Deployment guide](DEPLOYMENT.md)

## Quick start

```sh
npx @yidapan666/dsh-gate setup
```

The setup installs the matching release, configures Codex, installs the supervisor skill, starts the independent DSH Host, and runs a live health check. See [all installation and update options](docs/distribution.md).

Then ask Codex naturally:

> Use DSH in `/absolute/path/to/project` to fix the failing authentication tests. Use Standard mode with reviewed supervision, allow at most 3 direct child agents, enforce a 60000-token budget, open DSH Web, and report aggregated progress every five minutes.

The short form is also valid:

> Use DSH in `/absolute/path/to/project` to fix the failing authentication tests.

Missing routine constraints are filled without another model call. Standard mode, full-workspace writer scope, focused-then-full verification, material-only escalation, and at most five direct children are the defaults.

## Choose how DSH works

| Choice | Best for | Constraint |
| --- | --- | --- |
| **Standard** (default) | Coding, fixes, and normal repository work | Supports reviewed or delegated supervision |
| **PTC** | Broad read-only exploration and batchable searches | Delegated supervision only |
| **Minimal / Creator** | — | Rejected because they cannot satisfy the safety contract |

| Supervision | Codex involvement |
| --- | --- |
| **Reviewed** (default for writers) | Reviews material proposals, can pause/correct work, inspects the actual diff, and reruns relevant verification before acceptance |
| **Delegated** (default for read-only work) | Observes on the five-minute cadence and validates structured terminal evidence against Host facts |

## What it guarantees

- The DSH Host and sessions survive MCP or Codex restarts and can be rediscovered without replaying the task.
- A run is completed only after a valid supervisor handoff **and** its matching turn end; a turn end alone is never treated as success.
- Writers are isolated by Git worktree and checked against their admitted path scope; parallel writers require separate worktrees.
- Token budgets, child limits, execution leases, and read-only restrictions are enforced by the long-running Host—not only by prompt instructions.
- Five-minute observations report bounded progress, project activity, verification outcomes, tool counts, and token deltas without forwarding raw reasoning or logs.

## Who owns each decision

| Responsibility | Owner and boundary |
| --- | --- |
| Goal, scope, sensitive permissions | The user establishes these; supervision preserves existing authorization. |
| Engineering direction in reviewed mode | Codex records the approach, invariants and unknowns before dispatch, then compares evidence with the previous expectation before granting the next phase. |
| Implementation and child coordination | DSH Root investigates, implements and integrates its children within the admitted task and current authority. |
| Execution enforcement | The Host checks run identity, phase authority, budgets and completion boundaries. It does not decide whether an engineering argument is correct. |
| Final acceptance | In reviewed mode, Codex checks actual changes and relevant verification against the original doneWhen. In delegated mode, it checks structured terminal evidence against Host facts. |

A worker summary is a lead for review. Host observations establish runtime facts; direct inspection establishes only what was actually checked. Protocol validation does not prove the supervisor's engineering judgment. See the [design comparison with Claude Code MCP Harness](docs/harness-design-comparison.md).

For reviewed decisions, `dsh_review_context` brings the original criteria, prior expectation, Root activity, unresolved issues and authority into one bounded read-only view. The Host checks its run/event boundary; the view preserves source labels and omission counts and performs no additional model call or independent file inspection. Actual supervision decisions persist with Host authority: recent grants, corrections, verdicts and invalidations remain available after reconnect, with explicit retention limits and legacy gaps.

<details>
<summary><strong>Source development setup</strong></summary>

```sh
pnpm bootstrap
pnpm run doctor
pnpm host:start
pnpm run doctor --live
pnpm skill:install -- --target /absolute/path/to/personal/skills
```

For a permanent source checkout, add `--link` to install a symlink. Use `--force` to preserve an older installation outside the skills directory before replacing it. Supervision uses MCP by default. Open Web on request or for Web-only interactions.

Copy `config/codex-mcp.example.toml` into the matching Codex configuration and replace `<workspace-root>` with this checkout's absolute path. The MCP executable is `packages/mcp-server/dist/cli.js`.

The source checkout pins the public DSH fork at commit `68dd149a1834496ced7308de5a7084328855f13e`. Bootstrap verifies that exact compatibility seam and refuses a dirty or mismatched checkout. See [DEPLOYMENT.md](DEPLOYMENT.md) for prerequisites, lifecycle commands, updating the pin, and recovery.

</details>

<details>
<summary><strong>How the supervision loop works</strong></summary>

1. Codex compiles one bounded task packet and admits it to one durable DSH Root.
2. DSH investigates and, in reviewed mode, submits material implementation proposals for a blocking Codex decision.
3. The Host grants only bounded execution phases and records durable identity, budget, lineage, and activity facts.
4. Codex observes at five-minute boundaries or immediately on approvals, material risk, failure, or protocol events.
   During an active reviewed lease, [dynamic plan review](docs/protocol.md#dynamic-plan-review) compares the agreed target with Root claims. Plan changes, downgraded criteria and extended work without a status change can return early.
   In reviewed v2 runs, two sequential failures of the same recognized Root verification command prompt early review. This signal leaves execution authority unchanged. See the [retry boundary](docs/protocol.md#verification-retry-boundary).
5. Host completion requires the worker handoff, matching turn end and Host checks. Reviewed acceptance additionally requires Codex's independent diff and verification review; delegated acceptance uses structured terminal evidence and Host facts.

Reconnect uses the durable `sessionId`, `runId`, request receipt, and observation cursor. Interrupted work resumes from a bounded recovery capsule; uncertain effects must be reconciled instead of blindly replayed. See the [protocol contract](docs/protocol.md).

</details>

<details>
<summary><strong>Packages, release model, and advanced components</strong></summary>

- `@dsh-gate/mcp-server` — MCP gateway, reconnect, observation, and control tools.
- `@dsh-gate/supervisor-tools` — Host-side admission, handoff, Git scope, budget, and execution enforcement.
- `@dsh-gate/decision-policy` — versioned intervention policy with explain, dry-run, and shadow evaluation.
- `@dsh-gate/run-journal` — bounded, atomic, model-free terminal run records.
- `@dsh-gate/rag-context` — ranks project notes for explicit queries. New tasks separately receive a bounded snapshot of evidence-checked notes.

Only the thin `@yidapan666/dsh-gate` installer is published to npm. It downloads an immutable, checksummed GitHub Release. npm, offline bundles, and source installs provide the same workflow when they target the same version; pushing `main` alone does not publish a release.

</details>

## Documentation

[Deployment](DEPLOYMENT.md) · [Distribution](docs/distribution.md) · [Protocol](docs/protocol.md) · [Chinese quickstart](docs/quickstart-zh.md) · [Manual E2E](docs/manual-e2e.md) · [Decision policy and RAG research](docs/decision-policy-and-rag-research.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)


### Project memory and candidate checks

Assign tasks in your ChatGPT conversation. The local board's **派发偏好**
page saves defaults for new tasks. State one-off changes in chat. The board
does not accept task submissions or grant execution permissions.

Before planning a new task, call `dsh_prepare` with the session and objective.
For a multi-step task, send back the same objective and `projectDigest`.
Specify the final `executionBrief.deliverable`, then give each independent
unit a purpose, inputs, outputs, limits and a check. See the
[analysis example](config/examples/analysis.brief.json). After a reconnect,
use `dsh_memory_read` with `view: "task"` to compare the latest Root report
with consumed supervisor guidance before acting.

Each new task pins the [supervision agreement](packages/dsh-supervisor-tools/PROJECT.md)
and validated notes from its own workspace in the task packet and admission receipt.
Root updates working memory through structured tool calls. Reattach with
`dsh_recover`, then read `dsh_memory_read` before changing direction.
See the [shared memory guide](docs/shared-memory-zh.md) for checkpoint fields,
conflicts, compaction and the read-only MCP probe.

After building, run `pnpm memory:check` and `pnpm memory:search "会话恢复"`.
The [project notes](docs/project-memory-zh.md) include specific observations,
reproduction commands, expiry dates and source fingerprints. Search excludes
expired or changed evidence. Read omissions and recheck the source before
acting. This local lookup does not grant authority or update a running task.
See the [isolated DSH 0.3 SDK probe](docs/dsh-03-validation-zh.md) before
testing a candidate outside the pinned Gate runtime.
