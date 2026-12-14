# DSH 0.3 候选版验证记录

2026-12-12 在 macOS arm64 上实测。目标是检验跨进程会话恢复，同时保持现有监督协议可用。候选版是 [dsh-v0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1)，核对的源码提交为 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`。此记录只适用于该版本。

| 检查 | 观察到的结果 | 可据此判断的范围 |
|---|---|---|
| Web 独立启动 | 仅监听 127.0.0.1:18081，禁用自动打开 | 未加载现有会话和监督插件 |
| 连接 | GET /connect 未带令牌返回 401，带启动令牌和 interactions=none 返回 302、Set-Cookie 和 ./api/remote.mux | 连接凭据交换成功。未验证流式 RPC 重连 |
| SDK 恢复 | A 进程设置会话工作目录，关闭后 B 进程 resumeSession 同一 ID，读回 A 保存的目录 | 已验空会话元数据，未验模型对话、待决审批或子任务恢复 |
| 模型配置 | 两个进程均用 deepseek-official、deepseek-v4-flash、high 初始化成功 | 未提交 prompt，无法证明账号可用、实际模型路由或计费 |
| 旧 Gate 连接 | 0.3 的 dsh-client-connection 没有导出 ./network-client，当前 packages/mcp-server/src/host.ts 依赖该导出 | 维持 0.1.1-rc.2 固定分支与插件构建校验，禁止只改版本常量 |

## 复现 SDK 检查

使用 Node 24.22.3，在仓库根目录运行。单独指定安装目录，避免 npm 向上寻找工作区。探针使用全新的临时 HOME 和 DSH_HOME，不接收用户的 API 密钥。第一次会话初始化后必须读回单独保存的工作目录，默认工作目录无法通过断言。

```sh
candidate="$PWD/.dsh-state/lab03/runtime"
mkdir -p "$candidate"
npm install --prefix "$candidate" --ignore-scripts --no-audit --no-fund --save-exact \
  @deepseek-ai/dsh@0.3.0-rc.1 @deepseek-ai/dsh-sdk-client@0.3.0-rc.1
node scripts/probe-dsh03.mjs "$candidate"
```

预期输出包含 `restoredWorkingDirectory: true` 和 `reviewedMigrationReady: false`。Web 检查另行进行，启动 URL 含登录令牌，禁止复制进文档或日志仓库。

## 下一次切换需要的证据

1. 按上游 [Session 事件传输](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/api/session-controller/src/client/transport.ts) 的事件首尾序号处理窗口和替换。模拟重连重叠、缺口和乱序。重复页不得重复应用，缺页必须重新取证。SDK 的 resumeSession 无法单独证明事件连续性。
2. 在候选 Host 上做同一 requestId 的断连重试，验证任务只入队一次，旧 runId 的 steer 被拒绝，进程重启不能重放写权限。
3. 重放子任务晚于 Root 结算和无效 handoff。只有当前 run 的有效交接、轮次结束和子任务收敛同时成立才能完成。三项通过后再讨论迁移默认 Host。

## 2026-12-14 增量验证

运行 `node scripts/probe-rc-stream.mjs`。该检查使用本机 0.3.0-rc.1 SDK 的两个真实进程、临时会话库和仅监听回环地址的模型替身。第二个进程的请求必须带上第一个进程收到的随机回复。只在隔离夹具中读取已关闭的 v4 Zstd 日志，禁止把这条测试路径作为 Gate 的生产连接方式。

本次首轮实时事件序号为 3–17，重连后为 19–27。序号 18 是 session/end-seed。夹具中的完整持久历史从 0 开始，共 28 项。校验器遇到断序时停止，重新载入带重叠的事件页后逐项对照原记录，两轮均有结束事件。页边界由夹具重组。此测试未替代 0.3 Web Host 实时传输、审批、写权限或子任务接入验收。不得据此升级现用 Host。
