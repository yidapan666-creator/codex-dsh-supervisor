# dsh-gate 项目约定

## GATE-01 · 断线接管和独立复核

核验日 2026-12-14
复核日 2027-03-01
结论 接管先核对原 Host、会话、请求和运行编号。只读报告不改变权限。完成交接后仍由监管方独立验收。
依据 同一会话可有多次任务。标题相同或显示完成均不足以确定验收对象。
验证 运行 node_modules/.bin/vitest run scripts/tests/task-trace.spec.ts，确认过期编号失败且完成后仍保留待审状态。
失效条件 Host 任务地址、授权模型或终态条件变化后重新验证。
- 证据 scripts/task-trace.mjs d81c0997ab9e71214ac2377037dbfe52965b169273793c30edebe91a2c778b5d
- 证据 scripts/tests/task-trace.spec.ts 67e29ccd2c90c31fe2f63a62bebbbfa9d2f571fcd95ce423c775f1eb39a2ed70
