# Isolated plan-review trial

The trial checks the supervisor's preview workflow without a paid provider. A
healthy connection is not evidence of dispatch, progress, approval, or plan acceptance.
For fresh Git reproduction and the separate connected Work smoke test, see the
[delivery and recovery runbook](delivery-runbook.md).

## What review does and does not authorize

- Plan Review is `conversation_only`: only the actual user's response in the
  current conversation approves the shown revision. A digest identifies content,
  not who approved it. A JSON field, note, Host response, or model sentence cannot
  stand in for the user. A material change invalidates the prior review.
- A preview takes no budget reservation and starts no task. Keep provider
  credentials absent; do not copy secrets from normal Work. Permission,
  execution-authority, and other approval rules are independent of plan review.
- A user can explicitly waive review for the current assignment only. It does
  not waive permissions or grant provider access. Do not test a waiver by actually
  dispatching on a machine that has a configured paid provider.

## Reproduce the offline preview on another checkout

After installing this checkout's dependencies and running `pnpm build`, generate
the trial project. The absolute destination must not exist; the script does not
overwrite an existing directory or install or start a service.

```sh
node scripts/work-link/review-trial.mjs /absolute/path/to/new-trial-folder
```

1. Open that new folder as a project in Codex and trust it if prompted. Confirm
   the project MCP entry is `dsh_gate_trial` and select the project-local
   `$dsh-plan-review-trial` skill. Do not fall back to normal Work.
2. Call `dsh_trial_status` first. Record the displayed compiled Gate build ID and
   skill SHA from the generated checkout. For this entry expect `mode: offline-preview` and
   `admissionProfile: preview-only`, plus `hostConnected: false`, `hostBuildId: null`,
   `runDelta: 0`, `reservationDelta: 0`, and `modelCallsUsed: 0`.
   Stop if the profile or identity doesn't match, or if a Host is connected.
   A skill SHA identifies the expected file, not proof that an older Codex
   window loaded it; use a new session for this exact project.
3. Use this prompt in that new session:
   > $dsh-plan-review-trial 只规划怎么检查试用 README 的两个风险，先看预览，不派发。
   `dsh_prepare` uses the synthetic session `offline-review-trial` and a
   fixture project digest. Inspect the versioned plan, planned prompt and
   review/expiry/budget fields as provided by the tool. Recheck
   `dsh_trial_status` after preview. The 0/0/0 values are by construction:
   this profile does not connect to a Host, open a budget ledger, or call a
   model provider. They do **not** demonstrate that an online preview leaves a
   running Host's ledger unchanged. Do not add credentials to try to dispatch.

Keep the connected deployment path separate. The general CLI defaults to
`preview-only`. The Work launcher is the explicit connected `supervised`
entry unless generated with the offline fixture profile. CLI operators who
intentionally use a conversation-aware connected client may set
`DSH_GATE_MCP_PROFILE=supervised` in that specific registration. The `legacy`
profile is explicit compatibility only. No profile authenticates a human's
consent from the preview hash. For a
separately authorized connected preview, compare read-only task and budget
reservation counts before and after on the **same isolated** Host. If a
counter is unavailable, record **unknown**, not zero. `pnpm build-id:check`
checks the recorded checkout build; the running Host's identity must be
verified independently using the documented deployment checks.

On the desktop, the connection check is separate from the last visible task
event. An event older than the observation threshold may just mean there's no
new visible report. Usage is the recorded Root projection (including cache);
missing samples are unknown, and the projection does not attest when the token
count last changed. None of those indicators independently verifies this trial.

## Roll back without replaying

**Trial:** stop using the trial project and its generated launcher; return to the
untouched normal project. Keep the trial state while investigating. Don't migrate
provider credentials or merge trial state into normal Work.

**Managed release:** an installer health failure triggers its documented
automatic rollback ([distribution guide](distribution.md#upgrade-and-uninstall)).
If health passed but behavior regressed, pause new work, reconcile open
sessions, and preserve the stable state and installed manifests. Recover the
known-good **matching** Gate, Host and skill as one unit using the verified
retained artifact/previous release with the distribution owner. Do not mix
components, hand-edit shared journals, or use `uninstall --purge` as a repair.
If a compatible prior artifact is unavailable, stop and recover it before
touching production. Run the build compatibility check, then repeat the
isolated preview and 0/0 check before reopening normal work. A Host restart
invalidates previous grants; re-authorize as needed and never replay them just
because a session's history persisted.

See [deployment verification](../DEPLOYMENT.md#verify-with-doctor) and
[distribution recovery behavior](distribution.md#upgrade-and-uninstall).
