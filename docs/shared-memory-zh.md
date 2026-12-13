# DSH Gate 双方共享记忆

## 从用户需求到可核验的交付物

Codex 每次开工先确定本轮目标，用 `dsh_prepare({sessionId, objective})` 读取当前工作区的监管协议和相关项目记忆。核对证据适用范围，再拆任务。准备过程使用本地文件和 Host 会话元数据，不发起模型调用。

以“这个月退货率上升了吗”为例。先明确用户要比较的是支付订单中发生退货的比例。若用户没有确认分母、退货状态或观察窗，把它们写为待核对的假设，不能据此直接下结论。下面的示例假定按支付月归属已经确认。

| 派发字段 | Codex 需要交代的内容 | 示例 |
|---|---|---|
| objective 和 rationale | 用户要解决什么问题，结果用来做什么 | 对比两个月退货率，辨别表观变化是否来自观察天数不同 |
| context 和 constraints | 事实依据、假设、禁止项 | 已确认按支付月归属，数据截止日待核对。限匿名数据，禁止修改原表 |
| executionBrief.deliverable | 交到用户手上的成品及边界 | 一张能复算的对照表，附数据缺口和适用范围 |
| workstreams 和 units | 依赖、各单元目的、输入、输出、边界及验证 | 先确定有效订单集合，再按订单去重售后，最后比较等长观察窗 |
| acceptanceCriteria 和 verification | 如何证明达标 | 每月分子不超过分母。用重复退货、跨月退货和零订单月份重算 |
| escalationConditions | 哪些情况必须停下来核对 | 缺少截止日或口径冲突时，先报告不可比及所缺字段 |

在 `standard` 会话中，给 `dsh_task` 传入上述字段、原始 objective、准备结果的 projectDigest、新的 requestId、`supervisionMode: "reviewed"` 及 `writerMode: "read_only"`。写入任务须另列 allowedScope。按用户授权设定预算和子任务权限。完整的 [executionBrief 样例](../config/examples/analysis.brief.json) 可在构建后用 `node scripts/compile-brief.mjs config/examples/analysis.brief.json` 离线检查。两组共五项，BASE/0 检查整组对账，BASE/1 和 BASE/2 分别检查分母、分子，COMPARE/0 检查复算，COMPARE/1 检查可比性。

迁移到其他领域时按独立结果拆分。调研的每条关键结论应有来源、反例和适用范围。部署要明确目标环境、健康检查与回滚条件。硬件可以沿用 [components](component-brief-zh.md)。同组不能混用 units 和 components。原有 doneWhen 排在各单元前面，每组最多八项，最多五组。integration 另列整体检查。

新建带 deliverable 或 units 的任务会强制校验准备摘要、必填项及监管模式。摘要绑定会话、目录、目标和选中的记忆快照。首次派发若摘要过期，先读新证据再调整计划。若仅因网络断开无法确认是否已派发，先查原 run，必要时用完全相同的请求重试。兼容入口仍允许旧格式和简单任务，不能仅凭准入成功推断监督端理解正确。

## 一次任务的生命周期

假设用户反馈“重连后同一条通知出现两次”。Codex 在 `dsh_task` 中提供 `objective`、`rationale`、约束和验收标准。这里的 rationale 是 Supervisor 对需求背景的概括。它不能代替用户授权，也不应包含聊天全文。

| 时点 | Codex Supervisor | DSH Root |
|---|---|---|
| 新任务 | 核对回执中的 sharedContext、requestId 和 runId | 读取同一任务包的背景、约束、监管模式、验收标准 |
| 发现重复事件 | 审查复现条件，判断是否需要修改接口 | 用 supervisor_memory_update 写当前判断、失败尝试、证据位置和下一步 |
| 用户修订要求 | 在 reviewed 模式用 dsh_steer.planUpdate 指定 baseRevision，核对消费结果 | 对照 planGuidance.latest 调整计划，超出原授权时重新审查 |
| 上下文压缩 | 继续观察原 run | 从动态上下文取压缩时的摘要，再用 supervisor_memory_read 查当前版本 |
| MCP 重连 | dsh_runs 找到原 run，dsh_recover 看状态及 resumeMemory，dsh_memory_read 读完整检查点 | 继续原任务，无需重新派发 |
| 最终验收 | 独立检查产物、测试结果及子任务收敛 | 在最后一次 supervisor_handoff **之前**更新工作记录，交接后停止调用工具 |

## 规则、项目经验与工作记录

1. [PROJECT.md](../packages/dsh-supervisor-tools/PROJECT.md) 随 Gate 发布。它规定双方职责、审查时机及禁止事项，修改后需要重新生成构建标识、构建并重启对应 Host。
2. 新任务从该会话的工作目录读取 `docs/project-memory-zh.md`。没有文件时 `state=absent`，文件不可用时 `state=unavailable`。校验后只取通过核验的标题、结论、复核日和失效条件，按任务目标与标题、结论的关键词匹配度排序，同分按文件顺序。最多 16 条，序列化数组预算 4096 字节。`excluded` 是校验不通过的数量，`omitted` 是超预算数量。缺少项目笔记时仍有监管协议和任务契约。
3. 新任务的 sharedContext 在准入时固定。同一 requestId 重试使用首次准入快照。中途更改项目笔记不会改写正在执行的任务。需要立即纠正方向时使用当前 run 的监管渠道。更改 rationale 后复用原 requestId 会被拒绝。
4. 在准入、Root 提交检查点、消费计划修订及回合结束时，Host 更新 `$DSH_HOME/dsh-gate/memory/<runId>/TASK.md`。双方用 `dsh_memory_read` 和 `supervisor_memory_read` 传相同的 sessionId、runId 和 `view: "task"`，按需重建同一份记录。它包含任务来源、双方职责、交付物、验收项、最新报告与计划指导。Root 本轮已观测 token 和整棵任务树的上限分别展示，不能相减当作准确剩余额度。超过 16 KiB 时按整节省略，先核对 omitted 和原任务包再行动。
5. Root 成功提交的事件投影为 `$DSH_HOME/dsh-gate/memory/<runId>/WORKING_MEMORY.md`。这个文件可供人工查看。运行时从工具调用和成功回执重建历史，手改文件无法改变任务状态。镜像写入失败时两端仍可从事件读取。

## 什么经验可以进入长期记忆

Root 可在检查点的可选 `lesson` 中写清适用场景、证据位置、可复现实验和失效条件。例如“按订单统计时，同单两次售后只计一次。见匿名样例第 2 和 3 行，用唯一订单号复算。改按退款笔数统计时失效”。Codex 先复核证据，在获准修改项目资料时才将有效结论写进项目记忆。Root 没有自动改写长期规则的权限。

每条 [项目记忆](project-memory-zh.md) 需要唯一标题、核验日、复核日、结论、依据、验证、失效条件和 1 至 6 条带 SHA-256 的证据路径。复核间隔最多 90 天，到期当日即排除。源文件变化后先重验结论再更新摘要。可以使用项目内源码，或 data、research、reports、analysis、design 下受支持的原始资料，如 CSV、PDF 和 DXF。单份证据最多 2 MiB，不跟随符号链接。文件只用于校验指纹，不向模型传递其全文。哈希只能识别变动，无法判断结论真伪。

## Root 写入示例

下面是一份模拟报告。实际调用必须用当前任务的 sessionId 和 runId，并用 supervisor_memory_read 返回的 revision 作为 baseRevision。

```json
{
  "sessionId": "root-example",
  "runId": "11111111-1111-4111-8111-111111111111",
  "baseRevision": 0,
  "status": "复现了重连后的重复投递",
  "decision": "先复现分页重叠，暂不更改持久化格式",
  "evidence": "test/cursor.ts 中的重叠分页用例",
  "attempts": "延长重连等待后仍然重复，单独增加等待时间无效",
  "files": "无",
  "verification": "重叠页复现通过，缺页未测",
  "unknowns": "旧客户端是否在每次重连时发送游标",
  "nextStep": "模拟页码缺口，检查是否主动补取且每个事件 ID 只交付一次"
}
```

每次提交完整替换工作摘要。八个必填字段和可选 lesson 各限单行 384 字符，整份记录的 JSON 不超过 4096 UTF-8 字节。不要提交密钥、原始日志、用户对话或内部推理。并发回执可能竞争同一个 baseRevision，按事件顺序首个匹配的回执生效。若 conflicts 增加，应重读、合并有效发现再提交。工作记录的 revision 和指导意见的 planGuidance.revision 独立计数。

## 恢复边界

- 若 `checkpointBehindPlan=true`，先将新指导与旧报告核对，保留仍有效的证据，更新检查点后再按新计划继续。任务记录中的旧 nextStep 仅供追溯。Root 可以传 `revision` 指定旧检查点，不能同时请求 `view: "task"`。
- `dsh_recover.resumeMemory` 只在有已提交检查点时出现。它带工作模型的进度、证据位置、验证状态、未决问题和下一步。需要查看旧实验时，用 `dsh_memory_history` 的 nextBeforeRevision 翻页，每页最多 5 条。传入 asOfSeq 后若事件已推进，重新观察。
- 成功的压缩事务由同一 compactionId 的 start、summary 和无错误的 end 确认。动态上下文保留该时刻的版本，后续普通步骤不会因为版本指针变化反复产生消息。超过 4096 字节时只返回标识和版本提示。压缩摘要和系统快照即使引用任务包或修订原文，也不会重新准入或重置检查间隔。
- Host 崩溃且恢复结果为 CONTINUATION_REQUIRED 时，仍需按原协议核对未决副作用、parentRunId 和恢复胶囊。工作记录不能恢复授权、替代正式交接或证明完成。原始约束超过读取预算时，Root 必须与 Codex 核对完整任务契约。
- 运行时只对已提交的记录提供恢复保证。Root 在报告前崩溃，未写入的调查结论需要根据原始事件重新核对。

## 验证

运行 `pnpm exec vitest run packages/mcp-server/tests/universal-task.spec.ts packages/mcp-server/tests/memory-roundtrip.spec.ts packages/mcp-server/tests/shared-memory.spec.ts packages/dsh-supervisor-tools/tests/memory-recovery.spec.ts` 验证跨端交接、篡改镜像、压缩及过期版本。测试使用模拟传输和模型输出。

构建后可对同一构建版本的本机 Host 运行 `node scripts/probe-memory.mjs http://127.0.0.1:18083`。端口按实际配置替换。该命令通过 MCP 标准输入输出检查工具声明、Host 发现和无效任务拒绝，不会创建模型任务。若使用独立状态目录，先将 DSH_HOST_TOKEN_FILE 指向对应私有凭据文件。
