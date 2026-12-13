# Work 中断后接手项目

在已构建的 Gate 仓库运行 `node scripts/work.mjs status`。该入口只读，核对本地 Host 的启动记录、会话目录、仓库、插件构建和看板主机标识。先读返回的 Host 任务，再读看板验证结果。看板离线时，前一行 Host 返回的任务仍可用于对账。无响应、版本冲突和不完整结果均以非零状态退出。

## 接手步骤

1. 对照原派发回执的 requestId、sessionId 和 runId。只有 sessionId 不能确定任务。同一会话可先后承载多个任务。
2. 运行 `node scripts/work.mjs recover SESSION_ID RUN_ID`。只检查对应任务，输出进度游标、恢复类别和下一步决策，不提交任务、重放审批或续租。遇到旧编号、缺失或重复匹配立即停止。
3. 若显示 REATTACHED，使用同一入口的 MCP 调用 dsh_recover 获取完整记录，按返回的决策和监督权限处理。dsh_wait 使用上一次的 asOfSeq 作为 afterAsOfSeq，按既定节奏观察。只有 dsh_wait 验证完成后才能进入验收。
4. 若显示 CONTINUATION_REQUIRED，先核对原任务的文件和未确定副作用。续做必须使用完整的恢复包和原 parentRunId，新目标与新授权由用户决定。不要自行重构缺失参数。
5. 如果原任务来自较早的 Host，回到原服务和原版本核查。当前服务显示空列表不能证明其他服务没有运行。普通 ChatGPT 代码修改可能根本没有 DSH 回执，此时核对 Git 分支、工作区和测试再接手。

## 本地部署

本机设置保存在忽略提交的 `.dsh-state/work.json`，例如 `{"hostPort":18093,"boardPort":18094}`。这两个端口分别对应 Host 和看板，地址限定为 127.0.0.1。需要同一仓库已构建的 MCP、匹配的监督插件和配置好的独立目录 `.dsh-state/work-home`。不要把其他 Host 的工作目录或会话库绑定到这里。

- `node scripts/work.mjs up` 仅用于启动这对本地服务。已有服务会先校验，端口冲突时不切换其他地址。不会停止已有 Host。
- `node scripts/work.mjs mcp` 提供标准 MCP stdio 入口，由支持 MCP 的客户端启动。入口会覆盖失效的地址和启动指令，使用当前安装的私有令牌文件。客户端仍应保留对 dsh_answer_approval 的人工确认。此命令不会修改桌面应用的注册配置。
- 在看板顶栏的同步状态上悬停可核对主机标识。主机重启后标识可能变化，使用 status 重新核对。

## 审批失效

DSH 的审批与提问以 Host 当前推送为准。过期回执清除对应请求，坏格式允许更正。客户端断开时丢弃旧提示，重连后由 Host 重发仍有效的请求。无法确认发送结果时先重新读取状态。ChatGPT 控制桌面应用的审批由桌面应用管理，Gate 无法代为续期。
