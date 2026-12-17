# DSH Gate 项目记忆

在仓库根目录用 `node scripts/project-memory.mjs` 校验。构建后可用 `node scripts/project-memory.mjs "会话恢复"` 检索。每次最多取三条完整记录，正文上限 8192 字节。检索结果只能帮助定位证据，不能授权、恢复执行或证明任务完成。

每条记录的复核日为首个停用日，按 UTC 计算。任一证据文件发生变化、日期过期或必要字段缺失时，该条记录退出检索。重新核对实现、复跑指定验证并修订结论后，再手工更新日期和 SHA-256。散列只能识别文件变化。现场记录受当时机器和版本限制，不能自动证明新环境行为。

## DSH 0.3 会话恢复与升级边界

核验日 2026-12-14

复核日 2027-01-12

结论 0.3.0-rc.1 的 SDK 能恢复已保存的会话工作目录。现有 Gate 仍依赖固定分支的 network-client，不能直接切默认 Host。

依据 macOS 上两个独立子进程使用同一临时 DSH_HOME。第二个进程启动时默认路径为 fresh，恢复后读到 saved。候选包未导出旧连接入口。候选版校验器通过合成日志页的重叠、缺口、乱序和替换测试。独立 SDK 进程通过模拟模型对话复用，按持久日志核验断序。Web Host 迁移仍未验收。

验证 安装步骤见 docs/dsh-03-validation-zh.md。运行 `node scripts/probe-dsh03.mjs`，要求 restoredWorkingDirectory 为 true，reviewedMigrationReady 为 false。

失效条件 更换候选版本、引入新的连接适配器或更改会话持久化后重做恢复、乱序、重放与权限测试。

- 证据 scripts/probe-dsh03.mjs 5d493c12c70caf952c3901f96d6974e0d751e0b7c05779253487cd6172e8a842
- 证据 scripts/session-window.mjs aa8cad339cb96e8e9bf8c5bbeaf09b14a79c938759e7fec180f2de220c64a15f
- 证据 scripts/probe-rc-stream.mjs 9604e77c9fe5c73598e0faefeff1c47fd130b857b1cf72108f99a13148c22ba0
- 证据 packages/mcp-server/src/host.ts be3b0458566608a0b21eebfd71a22ce9091fddb331f5976f511dc2e667ac950f
- 证据 docs/dsh-03-validation-zh.md 587ea0cbcdc0eab49adaab6600d165a8c81568c8bf0b2200ce347e752fa63901

## 需求变更何时进入工作会话

核验日 2026-12-13

复核日 2027-03-01

结论 reviewed 任务用 dsh_steer 的 planUpdate 发送修订。下一次决策前比对 planGuidance.latest 的内容和 revision，收到 accepted 仍可能只在排队。

依据 Host 在同一会话锁内检查运行身份、待处理修订和 baseRevision。只有当前轮次消费了格式和版本匹配的修订才增加版本。压缩摘要及动态上下文携带的 user/message 即使引用了原文也不计入。并发提交相同基线的两个修订时，测试只接受一个。续做时沿用已有的模型计划。普通 steer 不改版本。

验证 运行 `pnpm exec vitest run packages/dsh-supervisor-tools/tests/admission.spec.ts packages/mcp-server/tests/review-context.spec.ts`，核对并发拒绝、收件箱未消费和过期版本冲突。

失效条件 修改事件格式、入队时机、消息消费方式或允许动态变更验收标准后重新复核。修订本身没有写权限。

- 证据 packages/dsh-supervisor-tools/src/admission.ts c019a605cfd1cf115bc4ddd2d1bc356d952fb5de2ff9645c9984c280c3852757
- 证据 packages/dsh-supervisor-tools/run-control-protocol.mjs c684da9ce55d4a787ab4a0ee0551b94a4c8d8de816b19f61521ebf47947b88d3
- 证据 packages/dsh-supervisor-tools/tests/admission.spec.ts fdb773fea225862553c6f0aea31bcbc9122c0a2ce5a9628080eea8f0fbee32de
- 证据 packages/mcp-server/tests/review-context.spec.ts c3502d609660d932c7c1878bd27a16eafc27de90fdd68032859c8c44d43a4826

## MCP 交接时如何避免重复尝试

核验日 2026-12-13

复核日 2027-03-01

结论 重连先用 dsh_recover 取当前任务状态及最近一次 Root 报告的 resumeMemory，再用 dsh_memory_read 的 view=task 核对来源、交付物和最新方向。若 checkpointBehindPlan 为真，先对齐新指导再继续。审查模式按当前 asOfSeq 读 dsh_review_context.workingHistory。按失败签名核对已做过的实验及反证。

依据 supervisor_report_failure 的输入和成功回执必须匹配，未返回、跨轮或签名错误的调用不进入历史。negativeEvidence 保留在后续里程碑之后。两者都来自工作模型，失败次数本身无法排除一个原因。

验证 运行 `pnpm exec vitest run packages/mcp-server/tests/review-context.spec.ts packages/mcp-server/tests/shared-memory.spec.ts packages/dsh-supervisor-tools/tests/memory-recovery.spec.ts`。512 字节用例省略较长中文条目并保留短条目，默认 4096 字节能取回两条。omitted 大于零时扩大到 8192 或查对应原始事件。

失效条件 更改工具回执、压缩策略或预算算法后重测。historyBytes 仅约束 entries 数组，不限制整份交接报告。

- 证据 packages/mcp-server/src/review-context.ts b839efa521bd8f01b9d5c4fd2552d55ffff63051db7d9655bbc60615835a88e2
- 证据 packages/mcp-server/src/fold.ts bddea5da06fbbbfe9bdaa6ae919866441c7f3b2204a70a3a940bf1ac58720e99
- 证据 packages/mcp-server/tests/review-context.spec.ts c3502d609660d932c7c1878bd27a16eafc27de90fdd68032859c8c44d43a4826
- 证据 packages/mcp-server/src/shared-memory.ts b93aa7e016e07bbec509f479e350b634e7a72424dc86eb0d5e643cc5bc7e4a49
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

结论 多部件任务在 reviewed 下为每个可独立验证的部件填写 components，注明用途、接口、目标和验证方法，同时保留整体验收项。分析、调研等按 units 拆分，同一组只选一种。简单任务可以省略。

依据 编译器在原 doneWhen 之后按序追加部件条件。X65 样例四组共十八项。即使所有整机条件都满足，缺计量轮证据仍不能按 criteria-v1 成功交接。内容真实性由监督端复核。

验证 运行 `node scripts/compile-brief.mjs config/examples/x65.brief.json` 和 component-brief.spec.ts，确认下标稳定、超额拒绝、重复下发可对账。

失效条件 修改编译格式、条件索引、工作组上限、终审覆盖检查或旧版本适配后，重跑样例与漏项测试。

- 证据 packages/mcp-server/src/task-prompt.ts f0aaf6633a396a5db0a62a5bc21a723ea81e694d1a227218f099b7f31eda1516
- 证据 packages/mcp-server/src/contracts.ts a598eb830ee9a1a1026ca91afe53b043907309f7c79c7a20c212b0deea58d0b7
- 证据 packages/mcp-server/tests/component-brief.spec.ts da544f16357cb3ed3fb7197d115dde864d04a7b561c23355a0b3118b78bc12ab
- 证据 packages/dsh-supervisor-tools/src/review-evidence.ts ddb0b3ce377a156bbb6d61a550d2881fc01669d24c2fbee7aba2f796971067e6
- 证据 docs/component-brief-zh.md 1518137ae4be35c715f03ac7320c11f45da8e7b87ec2a28e906a318065c11bdf

## 跨领域任务拆分和项目记忆

核验日 2026-12-16

复核日 2027-03-01

结论 先用 dsh_prepare 对照当前目标读取项目证据。把最终交付物和每项工作的目的、输入、输出、边界及复核手段写入任务；在第一次派发前保存调用方请求 ID，续做也先生成 ID，结果不明用同一个 ID 核对，不重新开单。支持 intent-v1 时把用户原话或有来源的概括映射可验收结果。新 Work 任务先预览版本，默认在对话审核后才派发，明确跳过只作用于这单；预览版本不是用户批准。未解的权限、范围或验收歧义先停下，参考资料只作证据。准入前若项目证据或已保存的派发偏好改变，重新核对后再派发。

依据 月度退货率样例的分母、分子和观察窗分别对应独立验收项。模拟更改明细后，旧摘要的首次派发被拒绝，已准入的相同请求重试仍只产生一次派发。模拟桌面组件和预算案分别验证排序、原话、拒绝、额度和续跑边界。

验证 运行 `pnpm exec vitest run packages/mcp-server/tests/universal-task.spec.ts packages/mcp-server/tests/task-intent.spec.ts packages/mcp-server/tests/plan-review.spec.ts`，并运行 `node scripts/compile-brief.mjs config/examples/analysis.brief.json` 核对两组共五项。

失效条件 项目筛选算法、准入快照、任务编译和请求去重契约变化时，重跑上述测试并检查首次派发和重试两条路径。

- 证据 packages/mcp-server/tests/universal-task.spec.ts b36e45d2699efc1e7274f4524b1a9ffbf6de9657afdea799d73e208587cbd440
- 证据 packages/mcp-server/src/gateway.ts ac2c71d1d4a5054ddce7c821f40cf31da8acd739ddc3730a3579713583884542
- 证据 packages/dsh-supervisor-tools/project-memory.mjs caabfce2c50a25d9df18137fd43957e32552dc16d35113924bc804dc6ecd397e
- 证据 packages/dsh-supervisor-tools/working-memory.mjs 82a3a0286bf369fb9d4fb661520c2930fd31b058369783175b2da7912f3c2f7e
- 证据 packages/mcp-server/tests/task-intent.spec.ts 60162de8456b6369d237442b758805af28c99657b45009801e94cc466300f401
- 证据 packages/mcp-server/src/task-intent.ts 1e487303d7181924548f0a030e6331f819f95ace1d8dc33c5a76b55677582b58

## 推理策略、模型选择和用量核对

核验日 2026-12-13

复核日 2027-03-01

结论 从对话派发时用 dsh_prepare 读取已保存的偏好和项目记忆，仅显式传入本次覆盖项，核对 Root 和子任务档位。Codex 侧的规划和验收档位属于建议。使用 Pro 需注明公开理由。

依据 本机目录以 deepseek-v4-flash 提供 Flash，四套预设可通过预检。原生循环搭配模拟供应商能将 Root 和子任务分别送往不同档位。请求配置只能说明送出的参数，不能确认后端模型版本。

验证 运行 `pnpm exec vitest run packages/mcp-server/tests/reasoning.spec.ts packages/dsh-supervisor-tools/tests/provider-native-boundary.spec.ts`。检查缺少档位、重复派发、子任务限额和监控建议，确认原生测试未跳过。

失效条件 供应商目录、DSH 请求处理顺序、模型名称、预算统计或客户端控制接口变化时重新核对，不能沿用此前的成本判断。

- 证据 packages/mcp-server/src/reasoning.ts 2c465ff63df6ee4bdee4c42975fde03ce3aa8dd91106427b310304eb2be17f51
- 证据 packages/mcp-server/src/reasoning-policy.json 11aee165146f1035cabc9be1c1aaad977402668bc2fbb1ec339af6f5bfe6593e
- 证据 packages/mcp-server/tests/reasoning.spec.ts e8c3cfc8076dbe4fd833adeaf6e76ec16f8f3beb9b6fdd5dbd9c25d5b2153b0f
- 证据 packages/dsh-supervisor-tools/tests/provider-native-boundary.spec.ts fce45eda8c982580deb5ebd48ee5ec5ab75cf71b2c5a2bdc316ccf8aded10d32
- 证据 packages/dsh-supervisor-tools/src/model-route.ts 542292f513a4ed6a61626c0f5371b115543e7c1c9190f189e05d5829f09f0a21
- 证据 docs/reasoning-policy-zh.md 4bfcd99de6bf4e9005273d0a37f0c365345c2735ba2b3bd3b19569f3782be63e

## 对话派发和看板偏好如何衔接

核验日 2026-12-13

复核日 2027-03-01

结论 用户在当前对话派发任务。看板只保存默认偏好和展示进度。旧 MCP 需要监督端用 scripts/chat-preferences.mjs 读取兼容参数，不能独立指定子任务模型。

依据 临时目录保存工程预设和六万 token 上限，刷新后能从准备结果读回。临时关闭子任务或更换 Root 档位不改默认值。首次派发拒绝过期摘要，已准入请求可用原参数对账。

验证 运行 `pnpm exec vitest run packages/mcp-server/tests/chat-preferences.spec.ts scripts/tests/supervision-board.spec.ts`，核对预算覆盖、版本冲突、恢复默认和拒绝跨站写入。

失效条件 看板和 MCP 运行于不同安装目录、请求摘要字段改变或路由接口升级后，重新验证继承与重试。

- 证据 packages/mcp-server/src/chat-preferences.ts 7fb965174e962f6a1af0f3f31a0ee6332fdc1246cc3493970f312c8a7d4cf01e
- 证据 packages/mcp-server/tests/chat-preferences.spec.ts 9e3a971caef18ce40374e17175bbfda8b4d1dea11e92be87b9d4af75bf340f50
- 证据 scripts/chat-preferences.mjs 0a5fb235c931ecf137bbd116a85d02fc9775ea189aa1eecb23d15fd33e730fe8
- 证据 scripts/board/server.mjs 0ab8f478647f6c8daa4b203678fa16ec065ffd5c2f2dd5534fb68e6744f9fee8
- 证据 scripts/board/reasoning.js 69ea34cdd6322bd5c492a1e24d66d98cb5f9d02b786571c0277002b680739311
- 证据 scripts/tests/supervision-board.spec.ts 9b62bdd301cb86dacc846b16df7d5edbbef98da1c5f6ff1014d406ac1ae48c6a

## Work 断线与过期审批如何接手

核验日 2026-12-14

复核日 2027-03-01

结论 已配置 Work 入口时，先用 node scripts/work.mjs status 看服务标识和任务编号。只使用原 sessionId 和 runId 执行 recover。空服务不能证明旧任务未执行。ChatGPT 桌面审批由客户端处理，不能用 Gate 的审批接口代替。

依据 断线清除内存中的请求，Host 重推仍有效的审批和问题。过期回执与迟到的结束事件只能清除对应请求。独立客户端已在执行中接回同一只读任务，另见看板验证记录。

验证 运行 node scripts/work.mjs status 和 pnpm exec vitest run packages/mcp-server/tests/host.spec.ts scripts/tests/work-reconnect.spec.ts，核对身份变化、重连、重复点击和过期回执。

失效条件 改变 Host 重放语义、构建校验、会话目录或看板数据源时，重新验证中断期间的审批变化和跨进程连接。

- 证据 packages/mcp-server/src/host.ts be3b0458566608a0b21eebfd71a22ce9091fddb331f5976f511dc2e667ac950f
- 证据 packages/mcp-server/tests/host.spec.ts 9f53d38f8c95f1bfcc21498039256d8d422e31f7784ebd45d55b826f73593734
- 证据 scripts/work.mjs 3994ad6757e1833f39492fe7d5fde35266499dccf18e0995bccfd0e46a74f7f5
- 证据 scripts/tests/work-reconnect.spec.ts 17dce8159630b4bc9c4b837fb6c28a0c99f8b3754503872641a1ad98c9662a69
- 证据 scripts/board/server.mjs 0ab8f478647f6c8daa4b203678fa16ec065ffd5c2f2dd5534fb68e6744f9fee8
- 证据 docs/work-reconnect-zh.md 025e5307c4294695ceace98fe3aae0aa62197b4ec92f1da2e7712e663cc463da

## 看板实时进度与只读任务断线验证

核验日 2026-12-14

复核日 2027-03-01

结论 监督端 WAITING 与执行端运行状态分开判断。单个数据源读取超过 12 秒后保留旧记录并标记断线，下一次刷新重连。看板故障不构成重新派发的依据。

依据 隔离 Host 使用三次本地模拟模型响应。首个客户端断开后，第二个客户端在执行中接回同一任务。看板在 jsdom 中从执行中更新为运行完成，一次下发、两次进展和一次交接。未覆盖线上模型、原生 DSH 界面或桌面审批。

验证 运行 `node scripts/probe-work-live.mjs` 和 `pnpm exec vitest run scripts/tests/work-reconnect.spec.ts scripts/tests/supervision-board.spec.ts`，核对原任务编号、页面文本、超时重连和迟到响应隔离。

失效条件 等待状态语义、看板刷新缓存、模型接口或客户端连接方式变化后重新运行隔离测试。

- 证据 scripts/probe-work-live.mjs 6c4eaef8edab12460d8c92683757252f226002ce8de6ce3fc53fbe3ed1c998a2
- 证据 scripts/board/board.js 4174e1d83f30482690ceb77d38f5898e387d54ec269c0d2109c87239e1ebe618
- 证据 scripts/board/project.mjs 1a759e96db91da5f9fbb50bea6033e020480239dc2a8d8748e16b653d6c9e9bc
- 证据 scripts/tests/supervision-board.spec.ts 9b62bdd301cb86dacc846b16df7d5edbbef98da1c5f6ff1014d406ac1ae48c6a
- 证据 scripts/tests/work-reconnect.spec.ts 17dce8159630b4bc9c4b837fb6c28a0c99f8b3754503872641a1ad98c9662a69
- 证据 scripts/board/server.mjs 0ab8f478647f6c8daa4b203678fa16ec065ffd5c2f2dd5534fb68e6744f9fee8

## Work 桌面侧栏与任务查询超时

核验日 2026-12-16

复核日 2027-03-01

结论 通过 Work 入口派发时，侧栏用主机与任务短标识匹配新回执。多任务并行时要锁定目标。查询超时保留回执，核对原任务后再决定后续操作。

依据 任务查询使用独立连接，15 秒超时只释放查询连接。测试覆盖查询卡住、迟到响应、换主机、重复派发请求和配置回滚。侧栏只读且不写入原生会话列表。

验证 候选用隔离的模拟 Host 运行真实 Work MCP 入口，检验不预览不派发、预算漂移拒绝，以及任务发现的原有行为。离线档另经真实 stdio 展示预览，不创建 Host 或工作预算账本。运行 node --test scripts/work-link/check.test.mjs scripts/work-link/review-trial.test.mjs 和 node scripts/work-link/config.mjs check。切换后还要重新加载客户端，并把实际返回的主机与 status 对照。

失效条件 准入回执、Host 身份、看板投影或 MCP 配置格式变化时重测。

- 证据 scripts/work-link/entry.mjs 230ffbe61edfae48bcf5452bb4b01b323285774253d0e088ae68f3d1f5c901d2
- 证据 scripts/work-link/link.mjs 1128093738ecf2e14a3561e75f83722dfdf598ef18c733b8b2c56f353796f334
- 证据 scripts/work-link/runtime.mjs 1407944fcc114eef53dded2f1e20b5bee6101c952c3a5a335c239f4ce3e3391c
- 证据 scripts/work-link/board.mjs f5475f5470dd0f0c81f6ba7cbf2687e5661b863bc65e9a3c5213eb4b45137a65
- 证据 scripts/work-link/config.mjs 956fdacb98f6e78f160ea851b1720c6905ee89adf1b25e245514c9e3c8e59f98
- 证据 scripts/work-link/check.test.mjs 6f46a63d34ea9c15d9f59bc45db5cbb73634e3d62acf119f13be64e2b48e9d0b
