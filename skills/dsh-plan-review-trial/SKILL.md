---
name: dsh-plan-review-trial
description: Preview a proposed DSH task without any Host, dispatch or model. Use only in the generated offline Codex trial workspace.
---

Use only the project MCP named `dsh_gate_trial`. Never fall back to another server. First call `dsh_trial_status` and require `mode=offline-preview`, `admissionProfile=preview-only`, and `hostConnected=false`. If the tool or profile does not match, stop.

Plan a simulation, not a real task. Use `dsh_prepare` with sessionId `offline-review-trial` and the user's objective. Use its fixture project digest for this simulation only. For `dsh_plan_review`, use a fresh valid UUID requestId for this new assignment, `writerMode=read_only`, `supervisionMode=delegated`, `authority.maxDirectChildren=0`, and an illustrative maximum of 12000 tokens unless the user asks to compare a different budget in the simulation. Remember the request ID for exact refreshes of this plan; never use it on a real server.

Show the core plan, any unresolved questions, material changes, the actual previewed worker text, and what would be checked. State separately that no Host or budget ledger is connected. A review digest is a version, not consent. Do not call dsh_task, connect a Host, or execute any planned work, even if asked to approve the preview here.
