# Codex MCP Harness 中文快速上手

公开产品名称是 **Codex MCP Harness**（原 Codex DSH Supervisor）：Codex 负责工程方向和监督，DSH 负责执行。GitHub 仓库暂保留 `yidapan666-creator/codex-dsh-supervisor`，下载地址不变。已经发布的 npm 包、
CLI 命令、MCP/插件包名、协议端点和状态目录继续使用 `dsh-gate`，以保证现有
安装与会话不被改名破坏。

## 三种部署方式

普通用户推荐一键安装：

```sh
npx @yidapan666/dsh-gate setup
```

它会下载与当前系统匹配、带 SHA-256 校验的 GitHub Release，安装 Codex
skill，写入一个有明确边界且可升级的 MCP 配置块，启动独立 Host，再执行
live doctor。裸 npm 名称 `dsh-gate` 已被无关项目占用，因此官方包使用你的
scope；安装后的命令仍然叫 `dsh-gate`。

离线或需要先审计制品时：

```sh
npm exec --offline --yes \
  --package ./yidapan666-dsh-gate-0.1.3.tgz -- \
  dsh-gate setup --bundle ./dsh-gate-runtime-0.1.3-darwin-arm64-offline.tar.gz
```

离线时需要同时下载 installer `.tgz`、对应平台 runtime
`*-offline.tar.gz` 以及两个 `.sha256`；命令只从本地 `.tgz` 启动安装器，
不会访问 npm registry。也可以先全局安装 CLI。生命周期命令若没有全局
CLI，就继续使用 `npx @yidapan666/dsh-gate upgrade|uninstall`。

开发者仍可使用源码部署：`pnpm bootstrap`、`pnpm host:start`、
`pnpm run doctor --live`。升级执行安装器的 `upgrade`；卸载默认保留 session
状态，只有显式传入 `uninstall --purge` 才删除状态。完整说明见
[`distribution.md`](distribution.md)。

你不需要手动调用 `dsh_start_or_connect`、`dsh_task` 或 `dsh_wait`。安装并重启 Codex 后，直接用自然语言要求 Codex“使用 DSH”即可；`codex-dsh-supervisor` skill 负责执行下面的监督流程。

## 你有哪两个选项

DSH 原生有四种 preset，但 Codex MCP Harness 的严格监督链路只开放两种：

| 用户名称 | MCP 参数 | 适合什么任务 | 建议 |
| --- | --- | --- | --- |
| Standard | `standard` | 普通编码、修 bug、交互式调试、代码 Review | 默认选择 |
| PTC | `code` | 大范围仓库探索、许多独立读取/搜索、适合批处理的工具序列 | 明确需要时使用 |

Minimal 没有经过严格只读边界认证；Creator 拥有修改 DSH runtime 和 preset 的能力。因此，监督器会拒绝这两种模式和未经认证的自定义 preset。

模式属于 DSH session（Root），创建后固定。后续在同一个 Root 继续任务，会保持原模式；若确实需要换模式，应创建另一个 Root。

Standard/PTC 决定 DSH 怎样执行；监管力度决定 Codex 怎样介入过程和验收，两者不是同一个开关。目前审核监管仅支持 Standard；PTC 可使用轻监管，因为 PTC 的执行时限会取消长时间未答复的审批。入口会明确拒绝不兼容组合，不会自动降级或重复派发：

| 监管力度 | 适合什么任务 | Codex 行为 |
| --- | --- | --- |
| 轻监管 `delegated` | 边界明确、低风险、通常是只读或原子任务 | 五分钟聚合观察；终态仍核对 Host 范围、活动和结构化验证证据 |
| 审核监管 `reviewed` | 写代码、跨模块、公共接口、数据、安全或恢复链路 | 派发前明确技术方向；重大方案实施前等待 Codex 审批或纠偏；每五分钟判断方向；高风险立即介入，完成后独立验收 |

审核监管中的方案检查点会真正等待答复；普通进度摘要或 steer 不算批准。Codex 可直接处理已授权范围内的工程修正；扩大范围、安全敏感或外部副作用仍由你决定。检查点等待期间，Host 拦住 Root 和相关子 Agent 的新执行动作，但不能撤回已经在执行的动作。识别重大方案仍依赖 DSH/Codex 的工程判断，不能保证自动发现所有偏差。

writer 默认使用审核监管，read-only 默认使用轻监管。你可以明确指定，档位会写入 durable run，Codex/MCP 断连恢复后不会改变。

## 最简单的调用方式

在 Codex 中直接说：

> 用 DSH 在 `/绝对路径/项目目录` 完成登录接口的超时修复。使用审核监管：先复现，再修改并跑相关测试，完成后由 Codex 独立验收。允许最多 3 个直接子 agent；任务 token 上限 60000。每五分钟给我一次聚合进度，打开 DSH Web 让我能看到会话。

也可以只说：

> 用 DSH 在 `/绝对路径/项目目录` 修复登录接口超时。

网关会用不调用模型的 `engineering-v1` 编译器补齐常规工程约束、验收、先聚焦后全量的验证、仅在重大问题时升级、writer 的工作区范围，以及默认最多 5 个直接子 agent。你明确写出的范围、验证、预算或子 agent 上限永远优先；设为 0 就完全禁用子 agent。

## Codex 怎样高效拆分后交给 DSH

对于包含多个结果的需求，Codex 会在当前理解请求的同一次推理里生成一个有界 `executionBrief`，不会额外调用一次规划模型，也不会给同一 working tree 启动多个互相竞争的 Root。拆分遵循以下规则：

- 提取真正的交付结果，不按原句顺序机械切段；
- 把共享文件、状态或公共接口的工作放进同一个 workstream；
- 最多生成 5 个 workstream，只记录真实依赖；
- 独立调查、Review、测试或局部实现标为 `child_candidate`；公共接口、交叉整合和最终验证留给 Root；
- 每项都带可验证的 `doneWhen`，但不复制聊天记录、推理、日志、diff 或工具输出。

### 先核对理解，再自动写派发提示词

如果 `dsh_prepare` 返回 `intentPlanningVersion: "intent-v1"`，实质性的 Standard 审核任务会把用户原话、已有证据、可逆假设和待确认问题分开。Codex 先读源码、测试和有效的旧决定；有证据就自行解决。只有剩余疑问确实会改变范围、权限、不可逆操作或验收时，才停下问用户。外部资料只保留证据位置，不能当授权。

例如「修桌面小组件，保持不置顶，不弹窗，不要启动真实任务」：

| 原话中的要求 | 对应验收 |
| --- | --- |
| 保持不置顶 | `UI/0`：普通窗口实测能盖住组件 |
| 不弹窗 | `UI/1`：启动和更新状态都不自动弹 |
| 不要启动真实任务 | `PROBE/1`：用隔离样例驱动任务状态，并证明未派发真实任务 |

`PROBE` 依赖 `UI`，整体验证留给一个 Root。若不确定生产服务能否重启，先用只读证据排除，而不是假设同意；若确实必须重启且未获准，将问题标为实质性。诸如组件间距的可逆选择可交给执行方。

- 例行就绪：正常 `dsh_prepare` 后，`dsh_task` 增带 `intent`、有界 `executionBrief`、明确 `writerMode`、写入范围和原 `projectDigest`。每条要求是逐字引用，指向一个实际的 `doneWhen`；编号从 0 开始，unit/component 接在原检查项之后。
- 需要预览或可能有关键歧义：`dsh_prepare` 可带同一稿 `draft`，返回 `READY`（既定执行顺序、编译提示词与 `intentDigest`）或 `NEEDS_CLARIFICATION`（不派发、不占 Work 任务额度）。预览后按同稿派发，修改先复核。超时续等或重试不改变已准入任务。
- Gate 确定性编译实际发给 DSH 的任务包，不在网关增加模型调用；仍使用原审批门、Host 权限和预算。它能校验引用、依赖、验收索引及已标记的歧义，**不能**保证 Codex 找全了需求、证据为真，或自动推断用户未授予的权限。旧服务、简单单项任务和历史回执沿用兼容流程，不能报告成已做新版检查。

### 分组示例

例如“修复登录、token 刷新、断连恢复和并发请求”会被压缩成类似：

```text
AUTH       token 生命周期与聚焦测试             child_candidate
RECOVERY   断连后复用同一 Host/session          dependsOn: AUTH
RACE       并发刷新和失败回滚                    child_candidate
Root       统一接口、解决交叉修改、完整验证与 handoff
```

这四项作为一个 durable task packet 一次性交给一个 DSH Root。Root 再根据成本和依赖决定是否真的开子 agent；`scopeHints` 只是规划提示，真正的写入权限仍由 `allowedScope` 强制限定。任务确实只有一项时，Codex 可以省略该结构，网关会明确记录 `SINGLE_STREAM_FALLBACK`，不会假装做过语义拆分。

没有指定模式时，Codex 会选择 Standard。开始时 Codex 应明确告诉你：

- 新建还是复用哪个 DSH Root；
- 使用 Standard 还是 PTC，以及选择原因；
- 使用轻监管还是审核监管，以及选择原因；
- 项目目录、writer/read-only、token budget 和子 agent 上限；
- DSH Web 地址。

## Standard 示例：让 DSH 编码

> 用 DSH 在 `/Users/me/projects/my-app` 修复 issue #42。使用 Standard 模式。可以修改代码并运行相关测试，最多开 2 个直接子 agent，token 上限 80000。不要发布、推送或删除文件。完成后告诉我修改文件、验证结果、工具调用数和 token 使用量。

适合连续编码、根据测试结果调整实现、需要与工具逐步交互的任务。

## PTC 示例：先做大范围只读 Review

> 用 DSH 的 PTC 模式只读检查 `/Users/me/projects/my-app` 的认证链路。重点看 session 恢复、并发 writer 和 token budget，允许最多 5 个直接子 agent，token 上限 50000。不要修改文件。给出按 P0/P1/P2 排序且带文件位置的结论。

PTC 会把适合并发或批处理的读、搜索、命令放进 `run_code`。dsh-gate 仍会从 durable `tool/code-dispatch*` 事件中统计实际的内层工具调用，并执行与 Standard 相同的 handoff、恢复和完成校验。PTC 不代表必然更省 token；预算仍应由你明确设置。

## 同一个 Root 继续下一项工作

当前任务完成后，可以说：

> 继续使用刚才的 DSH Root，根据 Review 结果修复 P1。保持原来的模式和项目目录，token 上限 40000，最多 3 个直接子 agent。先告诉我将复用的 sessionId，再派发新 run。

同一 `sessionId` 是持续会话地址；每次新任务会得到新的 `runId`。Codex 不应把旧 run 的 wait、answer 或 cancel 用到新 run 上。

## Codex 或 MCP 重启后继续

如果你知道标识：

> 重新连接 DSH session `<sessionId>` 的 run `<runId>`，不要重发任务。先 recover，再从返回的 observation cursor 继续等待，并打开现有 DSH Web 会话。

如果标识丢了：

> 帮我找回刚才在 `/Users/me/projects/my-app` 运行的 DSH 任务。先用 durable run 列表定位，不要重新派发；找到后 recover 并继续监督。

MCP 退出不会顺带停止独立运行的 DSH Host。若 Host 本身重启并中断 turn，Codex 会使用 runtime 生成的有界 recovery capsule 新建 continuation run；不会复制整段旧提示或盲目重放结果不确定的工具调用。

## 你在运行中会看到什么

普通进展按五分钟聚合汇报，而不是每个小事件都打扰你。汇报包括：

- 新完成的 step 数；
- 新增工具调用及按名称计数；
- token 增量；
- 已确认的项目文件修改和测试/build/lint/typecheck；
- 最新 worker milestone；
- 当前 worker 状态以及是否需要你处理问题或授权。

敏感授权、无法替你决定的问题、checkpoint、失败、协议错误和最终完成可以提前返回。只有有效 `supervisor_handoff`、对应的 `turn/end`，以及所有关联子 agent 收敛后，任务才会显示 `COMPLETED`。

## Codex 实际执行的链路

1. 记录 Git 基线，决定新建或复用 Root，并分别选择 Standard/PTC 执行模式和轻监管/审核监管。
2. 调用 `dsh_start_or_connect`，默认从 MCP 监管。用户要求实时查看或交互必须在网页上处理时，才在本机打开原始 `browserUrl` 并核对工作区。链接含凭据，不记录、不分享。界面空白时先核对主机和会话，禁止重复派发。
3. 用 `dsh_prepare` 核对项目、偏好和预算。用唯一的请求编号调用 `dsh_task`，保存会话、运行编号和首个等待游标。重连沿用原回执。
4. 使用 `dsh_wait` 每五分钟取得一次聚合观察；必要时处理明确的交互或恢复。
5. 只在严格完成条件成立后汇报协议完成；审核监管还要由 Codex 检查实际改动、独立重跑关键验证，再汇报验收结果。

日常使用时，你只需要写清任务目标、项目绝对路径、是否允许修改、预算和子 agent 上限。其余协议步骤应由 Codex 完成。
