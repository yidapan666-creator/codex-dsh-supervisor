# Delivery and recovery runbook

## Pick the right check

| Question | Minimum evidence | Does not prove |
| --- | --- | --- |
| Does this checkout implement plan review without dispatch? | From an already built checkout run `node scripts/check-review-delivery.mjs`; then use the [isolated Codex trial](review-trial.md) if user-visible behavior is the target. | A reachable/installed Host, live accounting, a production rollout, or human consent. |
| Does a newly installed Host match this checkout? | The bootstrap-selected fork/pin, successful offline doctor, then an authorized same-origin live doctor. Keep the Gate commit, compiled build identity, expected fork commit, and check verdict. | Provider requests, task progress, or which skill an older conversation loaded. |
| Did a review decision or user-approved cleanup happen? | Retain the exact review revision and user decision, action result, and what remained untouched. | Approval from a digest, local file, absence of a task, or an unanswered question. |

The delivery check reuses the actual Work stdio fixture from the trial tests.
It opens no live connection, runs only a preview and the fixture's deliberately
blocked dispatch, and prints allowlisted identities/verdicts rather than raw subprocess
output. It reports both skill digests and refuses to pass on a dirty source
tree or a fresh checkout without matching build artifacts. It
does not install dependencies, open Codex, inspect credentials or read task journals.

## Fresh checkout, only when an isolated Host is explicitly authorized

Use a separate checkout at an explicit Gate commit, not the active Work
checkout. The clone example requires the reviewed commit to have been published;
for a local-only candidate, create a separate detached Git worktree from the
existing repository at that commit instead. Do not push solely to run a trial.
Node must satisfy `^22.19 || >=24`, and use Git and the repository's
pinned pnpm version in `package.json` (Corepack may need approved package/cache
access). Do not change system bindings or enable Corepack globally to run a
trial. If the exact toolchain is unavailable, stop before installing or starting
services rather than reuse someone else's checkout or state.

```sh
git clone https://github.com/yidapan666-creator/codex-dsh-supervisor.git /absolute/path/to/new-gate-checkout
cd /absolute/path/to/new-gate-checkout
git checkout --detach <verified-gate-commit>
node --version
corepack pnpm --version
corepack pnpm bootstrap
node scripts/dsh-gate.mjs doctor
node scripts/check-review-delivery.mjs
```

Bootstrap fetches the exact fork pin declared in the checkout, refuses a dirty
or mismatched managed fork, builds both repos, and uses this checkout's own
`.dsh-state`. It neither starts a Host nor installs a user-global Codex skill.
It creates local Host authentication material; never read it into a report or
copy `.dsh-state` from another project. If using a standalone pnpm executable
instead, verify its version against the same pin.

Choose a free loopback port for this checkout. Do not assume an occupied port
is disposable; if startup reports a foreign service, stop and choose a
separate origin. Starting and stopping below are operational steps, not part of
the offline trial:

```sh
trial_origin=http://127.0.0.1:18080
node scripts/dsh-gate.mjs host start --host "$trial_origin"
node scripts/dsh-gate.mjs host status --host "$trial_origin"
node scripts/dsh-gate.mjs doctor --live --host "$trial_origin"
# After operation, only from the same checkout and with the same origin:
node scripts/dsh-gate.mjs host stop --host "$trial_origin"
node scripts/dsh-gate.mjs host status --host "$trial_origin"
```

Verify doctor results, not merely the status command's exit code: that command
can report an unmanaged or non-responsive service. Do not run provider/session
probing, attach normal Work, or copy credentials to satisfy a preview-only test.
Rollback for an isolated test is to stop *its owned Host* and stop using its
project, leaving state intact. For production rollback use the
[distribution procedure](distribution.md#upgrade-and-uninstall) and
[review recovery notes](review-trial.md#roll-back-without-replaying); a restart
invalidates grants, not the records of decisions, and does not grant permission to
replay a prior action.

## Connected Work and desktop board (optional, on the new clone only)

The generic Host commands above use the default clone-local home. To test the
actual connected Work entry, keep the profile's separate `work-home` and both
unused loopback ports fixed. If you previously started the generic example,
stop that Host first. Run from the same new clone throughout:

```sh
work_home="$PWD/.dsh-state/work-home"
corepack pnpm bootstrap --dsh-home "$work_home"
# Choose two verified unused ports before continuing. Do not reuse active Work ports.
printf '%s\n' '{"hostPort":18080,"boardPort":18081}' > .dsh-state/work.json
trial_origin=http://127.0.0.1:18080
node scripts/dsh-gate.mjs host start --host "$trial_origin" --dsh-home "$work_home"
node scripts/dsh-gate.mjs doctor --live --host "$trial_origin" --dsh-home "$work_home"
# This process runs in the foreground; Ctrl+C stops just the board.
node scripts/work-link/board.mjs
```

In a second terminal in the same clone run `node scripts/work.mjs status`.
It verifies that the live Host and board agree with the candidate and gives
the `/desktop` URL. For a fresh Host, no sessions/rows is the expected
result. The time of the connection check is not a Host task event or a
token sample; no observations are unknown, not zero tokens. To exercise the
connected Work stdio interface without dispatch, a local test client may use
`node scripts/work-link/entry.mjs` to list tools and call `dsh_runs`; do not
call `dsh_task` or install the connection into normal Codex. The Work
supervisor skill is `skills/codex-dsh-supervisor/SKILL.md`; the
[standalone Codex project](review-trial.md#reproduce-the-offline-preview-on-another-checkout)
uses the separate offline skill and cannot connect to this Host. This board
is a local web surface, not the native DSH Status widget.

When finished, press Ctrl+C in the board terminal. In the other terminal,
stop only the identical owned origin/home:

```sh
node scripts/dsh-gate.mjs host stop --host "$trial_origin" --dsh-home "$work_home"
node scripts/dsh-gate.mjs host status --host "$trial_origin" --dsh-home "$work_home"
```

Retain isolated state unless a specific later cleanup is approved.

## Keep useful closure evidence, then ask before cleanup

For each stage keep a short allowlisted note: purpose, inputs in general terms,
selected revision, user versus system versus proposed decisions, verification,
artifacts the user owns, open questions, and what happened next. Label a
synthetic fixture, an actual deployment check, and a user decision separately.
Build ID, Gate commit and expected DSH fork commit are distinct. A Host instance,
session ID, machine path, bearer token, browser URL with a fragment, raw logs,
customer data, and provider credentials don't belong in a public handoff.
Do not infer 0 from missing data.

After delivery offer three separate choices: keep records, extract a reusable
BKM with anonymized decisions, or review a cleanup proposal. Before removal,
show the precise managed outputs that would go, what useful evidence is
already preserved, and anything that must remain. No action while awaiting
the user's choice. Never propose production state/journals or
`uninstall --purge` as routine trial cleanup.


The connected Work tool `dsh_closeout` **does not act** on any of
these choices. It records bounded references in the existing Work database, not
a second copy of notes or deliverables. Decision reasons remain in the
existing Host review history; use the matching generation and observation
sequence in the closure record to find them. The plan version identifies a
checked preview, not the user's reply. In a legacy/absent record, label it
unknown rather than infer assent.

Only an exact accepted independent review for a completed run can make a
closeout prompt eligible. Claim once before asking; a committed claim does not
prove delivery or an answer. If the client lost its claim reply, read status,
keep original files, and do not send a duplicate question automatically. The
user can explicitly resume the discussion. Cleaning reversible scratch
outputs requires a new explicit confirmation after a concrete preview.
Writing a BKM requires separate confirmation of the draft and destination.
