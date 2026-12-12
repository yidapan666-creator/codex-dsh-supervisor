# Codex MCP Harness：职责与参考设计

调研日期：2026-09-22。参考项目：[Claude Code MCP Harness](https://github.com/zhuzai-2007/claude-code-mcp-harness)。以下对照依据其公开 README 的架构与限制说明，不是对该项目实现、安全性或运行效果的认证；本次未运行外部项目，也未复制其代码。

## 产品定位

Codex MCP Harness 让 Codex 经 MCP 监督 DSH 的持久编码执行。Codex 拥有工程判断，DSH Root 拥有实现和子 Agent 协调，Host 拥有运行时约束。名称中的 Codex 指监督端；当前执行端仍然是 DSH，并未新增 Codex Worker 或通用多执行器支持。

## 借鉴及现有承接

| 参考项目的机制 | 本项目的承接 | 边界 |
| --- | --- | --- |
| Supervisor Decision 在派发前记录技术方向、预期变化和验证计划 | reviewed 的既有 `context`、`constraints`、workstream `doneWhen`、`evidenceToGather` 和 `integration` 保存任务基线 | 未知项应明确记录；不新增独立 Planner 模型或第二套任务库 |
| 审批关联具体规划结果及能力范围 | 既有 run/proposal 身份、阶段 grant、路径/能力、有效期和 effect allowance；阻塞提问与 grant 一致后才能执行 | 一般性赞同不能代替实际授权；参考项目的人类审批不被移植为每一步都问用户 |
| Review Package 将原始请求、实现证据和评审结果放在一起 | `dsh_review_context` 汇集原始任务、上次 `lastRenewal.nextExpected`、Root 活动、问题和授权；按同一 run/事件边界读取 | 复用既有事件和授权存储，不新增模型；独立文件检查仍由 Codex 执行，声明不会自动变成 Checked 事实 |
| Supervisor Review 与执行 Workflow 状态分开 | 保留 Host 完成边界与 reviewed 独立验收边界 | handoff 与 turn end 不能证明方案正确；审核记录不能替代真实检查 |
| 跨 Workflow 的项目连续性 | 当前以 durable session/run、receipt 和 Host recovery capsule 恢复一次监督执行 | 本项目未新增跨任务项目记忆；不能把 Worker 结论自动升级为长期项目事实 |

这些机制大部分已存在于当前 working tree。统一审核视图增加一个只读 MCP 入口及 Host status 的事件边界确认，没有新增持久协议状态、额外模型调用或另一条审核流水线。第二项已补上实际监督决定沿革：与 Host 授权状态同一次写入，记录放行、续期、暂停、修正、验收以及提案和 Host 拒绝；最近 64 条、每页 8 条，缺失和淘汰显式报告。它记录控制变化及提交的依据，不证明判断正确，也不证明 steer 已送达。项目级记忆仍不在实现范围内。

## 保留的差异

- 原任务范围内的工程修正由 Codex 决定；范围扩大、安全敏感或外部副作用沿用用户授权边界。
- `delegated` 保持轻监管；`reviewed` 才要求主动工程判断和独立最终检查。
- Root 继续统一管理子 Agent；Codex 不直接接管子 Agent。
- 恢复沿用 Host 的完整 capsule 和 uncertain-effect 核对规则。不能照搬“失败后新建 Workflow”成为自动重复派发。
- 监督是否有效，要看判断是否改变了实际 grant、修正指令或验收结果。字段完整和测试通过不能证明模型判断正确。

## 名称与兼容性

公开产品名改为 **Codex MCP Harness**。GitHub 地址仍为 `yidapan666-creator/codex-dsh-supervisor`；本地目录、npm 包、CLI、MCP/Host 标识、技能名称、release 文件名和持久状态位置保持原值。安装器继续使用现有发布源。

GitHub 仓库改名、npm 新包发布及已安装环境升级属于独立发布操作，本次未执行。历史 changelog 和技能角色名称中的 Codex DSH Supervisor 可以保留，不表示另一个产品。
