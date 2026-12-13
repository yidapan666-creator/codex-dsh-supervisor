# DSH Gate 项目记忆

在仓库根目录用 `node scripts/project-memory.mjs` 校验。构建后可用 `node scripts/project-memory.mjs "会话恢复"` 检索。每次最多取三条完整记录，正文上限 8192 字节。检索结果只能帮助定位证据，不能授权、恢复执行或证明任务完成。

每条记录的复核日为首个停用日，按 UTC 计算。任一证据文件发生变化、日期过期或必要字段缺失时，该条记录退出检索。重新核对实现、复跑指定验证并修订结论后，再手工更新日期和 SHA-256。散列只能识别文件变化。现场记录受当时机器和版本限制，不能自动证明新环境行为。

## DSH 0.3 会话恢复与升级边界

核验日 2026-12-12

复核日 2027-01-12

结论 0.3.0-rc.1 的 SDK 能恢复已保存的会话工作目录。现有 Gate 仍依赖固定分支的 network-client，不能直接切默认 Host。

依据 macOS 上两个独立子进程使用同一临时 DSH_HOME。第二个进程启动时默认路径为 fresh，恢复后读到 saved。候选包未导出旧连接入口。未发送模型请求，也未验证历史事件是否无缺口。

验证 安装步骤见 docs/dsh-03-validation-zh.md。运行 `node scripts/probe-dsh03.mjs`，要求 restoredWorkingDirectory 为 true，reviewedMigrationReady 为 false。

失效条件 更换候选版本、引入新的连接适配器或更改会话持久化后重做恢复、乱序、重放与权限测试。

- 证据 scripts/probe-dsh03.mjs 585b3f1fa5eef72ee33e35d023ab538f837694ac6ee760186bc13ad8f3c43d00
- 证据 packages/mcp-server/src/host.ts e1ee0a35fd410dff753114ecd02c21a0cf3837a9eeb55ebf043f2997ea24238d
- 证据 docs/dsh-03-validation-zh.md 029bee26f8280a2de234dc533b78be59eb67882d75b4ec96158d7b4e2fb8bb0b

## 需求变更何时进入工作会话

核验日 2026-12-13

复核日 2027-03-01

结论 reviewed 任务用 dsh_steer 的 planUpdate 发送修订。下一次决策前比对 planGuidance.latest 的内容和 revision，收到 accepted 仍可能只在排队。

依据 Host 在同一会话锁内检查运行身份、待处理修订和 baseRevision。只有当前轮次消费了格式和版本匹配的修订才增加版本。压缩摘要及动态上下文携带的 user/message 即使引用了原文也不计入。并发提交相同基线的两个修订时，测试只接受一个。普通 steer 不改版本。

验证 运行 `pnpm exec vitest run packages/dsh-supervisor-tools/tests/admission.spec.ts packages/mcp-server/tests/review-context.spec.ts`，核对并发拒绝、收件箱未消费和过期版本冲突。

失效条件 修改事件格式、入队时机、消息消费方式或允许动态变更验收标准后重新复核。修订本身没有写权限。

- 证据 packages/dsh-supervisor-tools/src/admission.ts 9aa88b02268c6e5a2a6b3ea3f0a7ed15fc0709cdea8047ebf10c4ab799cec876
- 证据 packages/dsh-supervisor-tools/run-control-protocol.mjs c684da9ce55d4a787ab4a0ee0551b94a4c8d8de816b19f61521ebf47947b88d3
- 证据 packages/dsh-supervisor-tools/tests/admission.spec.ts b71caf00c1670c9e69c96a7f5f4ed613b0ac16dd2f45084ec4237fe654a1486e
- 证据 packages/mcp-server/tests/review-context.spec.ts c3502d609660d932c7c1878bd27a16eafc27de90fdd68032859c8c44d43a4826

## MCP 交接时如何避免重复尝试

核验日 2026-12-13

复核日 2027-03-01

结论 重连先用 dsh_recover 取当前任务状态及最近一次 Root 报告的 resumeMemory，再用 dsh_memory_read 核对来源、规则和最新方向。审查模式按当前 asOfSeq 读 dsh_review_context.workingHistory。按失败签名核对已做过的实验及反证。

依据 supervisor_report_failure 的输入和成功回执必须匹配，未返回、跨轮或签名错误的调用不进入历史。negativeEvidence 保留在后续里程碑之后。两者都来自工作模型，失败次数本身无法排除一个原因。

验证 运行 `pnpm exec vitest run packages/mcp-server/tests/review-context.spec.ts packages/mcp-server/tests/shared-memory.spec.ts packages/dsh-supervisor-tools/tests/memory-recovery.spec.ts`。512 字节用例省略较长中文条目并保留短条目，默认 4096 字节能取回两条。omitted 大于零时扩大到 8192 或查对应原始事件。

失效条件 更改工具回执、压缩策略或预算算法后重测。historyBytes 仅约束 entries 数组，不限制整份交接报告。

- 证据 packages/mcp-server/src/review-context.ts b839efa521bd8f01b9d5c4fd2552d55ffff63051db7d9655bbc60615835a88e2
- 证据 packages/mcp-server/src/fold.ts bddea5da06fbbbfe9bdaa6ae919866441c7f3b2204a70a3a940bf1ac58720e99
- 证据 packages/mcp-server/tests/review-context.spec.ts c3502d609660d932c7c1878bd27a16eafc27de90fdd68032859c8c44d43a4826
- 证据 packages/mcp-server/src/shared-memory.ts 79dba180ad719cc6d887548c15107da27f429d9818dd60498d76e9a42447c2be
- 证据 packages/mcp-server/tests/shared-memory.spec.ts 110cd33c28ffe2086bc60fde78adb033e9ba48e1081c0ac83a3d8ef1ec1a4eca
- 证据 packages/dsh-supervisor-tools/tests/memory-recovery.spec.ts a9ea77d25a3a4bea7e9fb95afc8c96c73326178d82530ad2b024de9900f738da

## 动态检查何时需要监督模型介入

核验日 2026-12-13

复核日 2027-03-01

结论 检查 planCheck 的 reportedRegression、reportedChange 和 stepCheckpointSeq。一个已满足的条件退回 unknown 或 unmet 时，应先核对原始 doneWhen 和新证据。

依据 同一条件由工作流 ID 和 doneWhenIndex 确定。按 executionBrief.reviewEverySteps 设置的间隔提醒（1 至 48，默认 12），只计算没有相关状态变化的已结束步骤。压缩摘要、自动恢复的上下文、改写里程碑文案或更新无关工作流都不会自动推迟检查。触发条件不证明偏航。

验证 运行 `pnpm exec vitest run packages/mcp-server/tests/plan-check.spec.ts`，复核续期和 MCP 重连后能重建条件回退，且不重复发送任务。

失效条件 改动步数间隔、事件边界、条件标识或监督决策优先级后，重新核验正常长任务的误报场景。

- 证据 packages/mcp-server/src/plan-check.ts 73770e7fce61c34dd22486ef608cb36854394ea2586b26d5eb2167adaa8b31ac
- 证据 packages/mcp-server/tests/plan-check.spec.ts e54c74b10dd64f9770a2a68cb0bfdcde4587399267a700ab7edc31039bd2b360

## macOS 上 Host 握手成功后退出

核验日 2026-12-12

复核日 2027-02-01

结论 遇到 EMFILE watch 时先验证单目录监听，再判断是否需要增加句柄上限。首次握手成功后还要延迟复查插件。

依据 本次环境单次 fs.watch 即异步报错。改用 Chokidar 轮询后延迟复查通过，启动器在 macOS 探测失败时才设置子进程轮询，默认间隔 1500 毫秒，保留用户显式配置。

验证 运行 `pnpm exec vitest run scripts/tests/dsh-gate-lib.spec.ts`。Host 启动数秒后执行 `node scripts/dsh-gate.mjs doctor --live --host http://127.0.0.1:18080`，按实际端口替换并核对 live supervisor plugin。

失效条件 变更监听库、系统权限或启动器后重测。如果目录不可读或轮询仍崩溃，另查文件权限与资源限制。

- 证据 scripts/dsh-gate-lib.mjs fab196042c55002d0e029ba3a945cc061964c53be188977c89f9ebe223a056d0
- 证据 scripts/dsh-gate.mjs 2e5b6fcf7729ae8aa4488d9c5aec266c4815b17dc55093ba1cc764e4b994824c
- 证据 scripts/tests/dsh-gate-lib.spec.ts ad2044dd226719d3658782c8d0b2c43abfb367cbea4923ad6cb7dccf197a02bf

## 多部件任务下发和逐项验收

核验日 2026-12-13

复核日 2027-03-01

结论 多部件任务在 reviewed 下为每个可独立验证的部件填写 components，注明用途、接口、目标和验证方法，同时保留整体验收项。简单任务可以省略。

依据 编译器在原 doneWhen 之后按序追加部件条件。X65 样例四组共十八项。即使所有整机条件都满足，缺计量轮证据仍不能按 criteria-v1 成功交接。内容真实性由监督端复核。

验证 运行 `node scripts/compile-brief.mjs config/examples/x65.brief.json` 和 component-brief.spec.ts，确认下标稳定、超额拒绝、重复下发可对账。

失效条件 修改编译格式、条件索引、工作组上限、终审覆盖检查或旧版本适配后，重跑样例与漏项测试。

- 证据 packages/mcp-server/src/task-prompt.ts c2fd9555fb6ba4acb75c2ddfe8c69c851dcb3414f2697c53f899e97b71375143
- 证据 packages/mcp-server/src/contracts.ts eb8eefdd43462b299ccfa9056d5cfa0d19d6908563901cecb2d40834c66166ef
- 证据 packages/mcp-server/tests/component-brief.spec.ts da544f16357cb3ed3fb7197d115dde864d04a7b561c23355a0b3118b78bc12ab
- 证据 packages/dsh-supervisor-tools/src/review-evidence.ts ddb0b3ce377a156bbb6d61a550d2881fc01669d24c2fbee7aba2f796971067e6
- 证据 docs/component-brief-zh.md 1518137ae4be35c715f03ac7320c11f45da8e7b87ec2a28e906a318065c11bdf
