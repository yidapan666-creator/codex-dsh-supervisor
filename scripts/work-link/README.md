# DSH Gate 本机派发与侧栏联调

在已安装 Work 环境的集成仓库执行。先核对原 Host 的活跃任务，保留原任务回执。切换不会迁移旧会话、审批或模型密钥。

## 三个入口共用一份设置

- `node scripts/work.mjs up` 按本机 .dsh-state/work.json 启动 Host 和带侧栏的看板。遇到旧看板占用端口时，保留原 Host，选择空闲的看板端口并重新核对 status。只读查询 dsh_runs 使用独立连接，15 秒超时后可重新查询，不会重复派发。
- `node scripts/work-link/entry.mjs` 和 `node scripts/work.mjs mcp` 共用 stdio 入口。它校验本机 Work 的端口、会话目录、仓库、插件和 Host 实例，调用原注册逻辑。每次新任务准入成功后才记录 Host 和任务的哈希短标识。显示失败不会改变回执。原有请求的重试不会切换当前关注任务。
- `node scripts/work-link/config.mjs check` 只读核对客户端配置和新看板。只支持现有单行 TOML 形式。明确保留审批提示和原超时。修改配置前应先确认没有要从旧端接回的活跃任务。使用 `activate` 写入前在原配置旁保存权限 0600 的备份。备份含完整原配置，留在本机，禁止分享。使用 `rollback` 可在新配置未被改动时恢复。更换入口后重载 MCP，旧任务仍须按原 Host 和原编号处理。

## Mac 切换与回滚

确认原 Host 无待接管任务后，在本机终端运行 `scripts/work-link/activate.command`。它先验证服务、看板和新 Host 的密钥配置状态。检查失败时保留原配置。切换成功后重载桌面 MCP，核对 dsh_start_or_connect 返回的主机与 status 一致。检查结果 ready 表示可以准备切换，active 表示配置已指向新入口。用 `scripts/work-link/activate.command rollback` 恢复原配置后也要重载。回滚不要求新 Host 在线。

## 在 Desktop 内观察

在 DeepSeek Harness Desktop 0.3.0-rc.1 右侧 Browser 中使用 `http://127.0.0.1:<boardPort>/desktop`。该页显示本安装最近写入的有效新任务回执，不会把 Gate 任务导入原生会话列表。多聊天同时派发时，跟随模式会切换到后写入的回执。确认短标识后点击“锁定此任务”，或直接打开 `/desktop#<16位主机标识>.<20位boardKey>`。其中主机标识是派发回执 hostInstanceId 的 SHA-256 前 16 位，boardKey 来自同一回执。任务明细链接使用原看板的 `/#run=<boardKey>`。

页面只读，每次响应后约 2.5 秒刷新，沿用原看板缓存。只能看到 Host 当前提供且被原看板收录的运行。旧任务被同会话的新任务替换、主机切换、数据不全时不按标题或列表顺序猜测。离线或错误提示不能当作任务失败。看板没有独立账号认证，只供受信任本机使用，不得转发到外网。Host 的交接完成与独立验收分开显示。

## 离线回归

```sh
node --test scripts/work-link/check.test.mjs
```

使用 Node 24，测试不需要模型密钥。另附 `node scripts/work-link/browser-check.mjs`，需要本地已安装 Playwright 和 Chromium，也可通过 CHROMIUM_BIN 指定可执行文件。浏览器检查使用模拟回执和快照，不能替代真实 Desktop 联验。

## 真机验收记录

1. 在可丢弃工作区仅派发一次受控只读任务。保存脱敏的 Host 短标识、requestId、sessionId、runId 和 boardKey。不要保存浏览器登录链接、令牌或完整任务包。
2. 核实新入口确实提供 dsh_prepare，确认偏好和原手动审批规则。将 Host 记录与 Desktop Browser 上锁定的任务逐项对应。观察两个中间里程碑，分别记录 Host 事件时间和页面首次可见时间，目标各不超过 10 秒。
3. 中途断开后按原标识接回。按原 MCP 规则核验 dsh_wait、交接和结束事件。检查入队一次、顺序正确、没有重复记录。执行结束后独立验收另记。
4. 在隔离演练中让主机标识不一致，确认明确显示未关联。只要需要用标题猜、重新派发或仅看到终态，就保留待验状态。
