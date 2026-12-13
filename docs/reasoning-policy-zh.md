# 按任务分配模型和推理强度

## 从当前 ChatGPT 对话派发

在对话里直接说「交给 DSH，检查这次改动并给我测试结果」。Codex 从对话整理目标、边界和验收条件，派发后在原对话反馈。网页只负责保存偏好和查看过程。无需把任务再输一遍，也不需要用户操作 JSON。

在[协作看板](supervision-board-zh.md)打开「派发偏好」，可以保存预设、各阶段的建议档位、执行模型、直属子任务上限和可选的整树 token 预算。偏好按本机 Gate 安装目录隔离，所有连接该安装的工作区共享。保存后关闭网页仍有效。恢复默认只清除这份偏好。原始预设见 [reasoning-policy.json](../packages/mcp-server/src/reasoning-policy.json)。

对话里临时说「这次只用一个 Root，预算 6 万」，Codex 在本次任务将子任务数量设为零、覆盖预算。只改某个档位时保留其余选项。显式指定另一个预设会切换整套模型选项和对应数量上限，预算仍独立计算。单次要求不会回写偏好，不影响已开始的任务。

## 用一句话指定

> 这次用工程模式。GPT 派发 High，普通异常 Medium，关键决策 High，验收 XHigh。DSH 主任务 Flash High，最多开一个 Flash Low 子任务做资料整理。整棵任务树上限 9 万 token，达到 70% 时检查剩余工作。

这是一个配置示例。实际预算按用户授权填写。普通进度由 Gate 汇总，任务的审查、授权和终审规则继续生效。Codex 的档位是给客户端的建议。MCP 无法设置当前对话的推理强度，也不会为此启动另一个 GPT API 请求。

| 预设 | 派发 | 普通异常 | 关键决策 | 终审 | DSH Root | 默认子任务 | 数量上限 |
|---|---|---|---|---|---|---|---|
| economy | medium | low | high | medium | Flash low | 关闭 | 0 |
| balanced | high | medium | high | high | Flash high | Flash high | 2 |
| engineering | high | medium | high | xhigh | Flash high | Flash high | 3 |
| critical | xhigh | high | xhigh | xhigh | Pro high | Flash high | 4 |

## 派发和恢复

1. Codex 在 standard 会话调用 dsh_prepare，传 sessionId 和 objective。省略 reasoning 和 maxDirectChildren 继承已保存偏好。检查 chatPreferences、modelPlan 和项目证据。需要临时覆盖时只传本次修改项。
2. 给 dsh_task 传相同的 sessionId、objective、准备结果的 projectDigest 和新的 requestId。下方片段仅示范显式覆盖，准备时将数量放在顶层 maxDirectChildren。首次派发前若偏好发生变化，Codex 重新读取并核对。保留用户要求、范围、验收、升级条件和子任务授权。复杂任务参考[通用派发说明](shared-memory-zh.md)。
3. 对照回执中的 modelPlan。子任务上限可以收紧到零。启用的直属子任务共用一套 worker 配置。Host 在普通对话请求准备时应用对应档位，发送前再次核对。辅助请求如上下文压缩有独立路径。模型配置不能代替写入权限。
4. 重连先查旧任务。相同 requestId 和相同输入的重试沿用原计划。使用 parentRunId 续做时省略 reasoning 和旧式模型参数。遇到能力不足，先向监督端提交证据和建议，运行中不自动升级 Pro。

```json
{
  "supervisionMode": "reviewed",
  "reasoning": {
    "profile": "engineering",
    "supervisor": {"planning":"high","exception":"medium","critical":"high","acceptance":"xhigh"},
    "root": {"model":"deepseek-flash","effort":"high"},
    "worker": {"model":"deepseek-flash","effort":"low"},
    "reason": "主任务复核跨模块依赖，子任务仅整理证据"
  },
  "authority": {"maxDirectChildren":1},
  "tokenBudget": {"maxTokens":90000}
}
```

未保存偏好时，默认部署上使用 deliverable 或 units 的新任务选择 balanced。已保存偏好时，新版 MCP 通过 projectDigest 绑定并自动读取该次准备时的设置。显式旧式 provider、model、reasoningEffort，或自定义非默认供应商、模型、档位的部署保留原路径。旧的简单任务也保留原路径。旧式参数与 reasoning 不能混用。预设限 deepseek-official 和 reviewed。

旧客户端缺少 dsh_prepare 时，监督端在对应看板安装目录执行 `node scripts/chat-preferences.mjs`。它只读取偏好并给出兼容参数，不发送请求。监督端在派发前合并当前对话要求，复用旧版 Root 模型、推理强度、子任务数量与预算字段。旧版无法分别设置子任务模型。多个 Host 同时出现在看板时，备用 Host 的 MCP 不会自动继承另一份安装的偏好。

## 如何看懂记录

- requestedModel 是拟选名称。model 是本次 Host 目录中的路由名。Flash 仅在 deepseek-flash 和 deepseek-v4-flash 之间兼容。Pro 使用 deepseek-v4-pro。供应商、档位或模型不能确认时，派发失败。选择 Pro 需要公开的 reason，不能放敏感内容。
- DSH 推理档位只接受 off、low、high、max。preparedRoot 检查本轮产生的 request/header 配置。matched 表示观测到的头与计划一致，unobserved 表示本轮没有新头，mismatch 表示至少一次不一致。看板不会公开原始请求头。backendVersion 保留 unknown，不能用模型别名推断后端部署版本。
- dsh_wait 和 dsh_recover 返回时，reasoning.stage 给出当时的监督建议。routine 省略 GPT 档位，exception 对应普通异常，critical 对应重大风险，acceptance 对应独立终审。decision 仍决定是否需要立即介入。客户端是否实际切换档位要在客户端确认。
- 有明确树预算的任务在观察时核对 Host 用量。达到 70% 提示检查剩余工作，达到 90% 建议暂停可选拓展并复核交付范围。这两个比例不改变等待周期，不自动扩容或中止任务。硬上限继续由 Host 执行。看板的 Root token 包含缓存，不能代表整棵树或 GPT 消耗。
- TASK.md 保留计划、选择理由和请求配置核对结果。看板展开「下发任务」查看对应信息。旧任务不推断缺失的配置。

## Codex 客户端的控制边界

2026-12-13 在本机随应用安装的 codex-cli 0.177.3 上，以空的临时 CODEX_HOME 生成 app-server 协议定义，并通过标准输入输出调用 initialize 和 model/list。能读取模型目录及各模型的 supportedReasoningEfforts。TurnStartParams 的 effort 描述明确包含当前轮和后续轮。这次未发起 turn/start，未验证当前登录账号的可用档位、计费或 Plus 额度。

要实现自动切换，需要由拥有会话的客户端按当前模型核对可用档位。每次开始新回合都显式指定目标档位，缺失时提示用户，避免沿用上次终审配置。在会话所有权和计费路径明确前，Gate 只给建议，不能自行创建第二个收费会话。

## 验证

构建后运行 `pnpm exec vitest run packages/mcp-server/tests/reasoning.spec.ts packages/dsh-supervisor-tools/tests/provider-native-boundary.spec.ts scripts/tests/supervision-board.spec.ts`。原生循环测试需要固定版本的 DSH checkout，使用模拟供应商。真实 Host 可通过 `node scripts/probe-memory.mjs http://127.0.0.1:18089` 检查工具声明，端口按部署替换。上述验证不能证明模型质量或额度节省，需要同一批任务独立盲测。
