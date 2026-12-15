# 把多部件任务分解为可核对的要求

上次相机试验把片门、调焦、回卷、采购和验收塞进同一个完成条件。即使回卷机构缺少释放方式，监督端也只能追踪整条条件的进度。新版允许监督端在下发前把能独立失败的部件分开。简单改动继续用原来的短格式。

## 先写任务边界，再给部件分配目标

1. 在 objective 和 rationale 里概括用户需要的成品、使用场景、任务来源和成功标准。在 constraints 里保留制造、采购、预算和权限边界。把选型假设、待测数据和无法确认的前提放进 context。
2. 按功能分组，每个工作组至少有一条系统级 doneWhen。为独立失效的部件填写 components。常规螺钉可纳入所属模块的采购和装配检查。涉及外购件仍要明确接合面、输入输出和适配限制。
3. 在 integration 里明确跨组接口、需要重新审查的变化和整体验收。要求实物时，纸面计算和待做的检测不能标记为已经通过。要求方案时，可以交付有标记的试制参数和量测方法。
4. 下发后对照回执的 criterionCount，复核关键接合处。看板中的状态是 Root 自报。独立验收仍需监督端核对证据，尤其是公式、单位和反例。

## 部件示例

以下是 [完整 X65 样例](../config/examples/x65.brief.json) 内的一行。它属于 WIND 组。该组的第 0 项检查整套片路，第 1 项检查供片舱和回卷叉，因此计量轮由 WIND/2 定位。

| 字段 | 实例 |
|---|---|
| name | 计量轮 |
| purpose | 收片卷径变化时保持走片长度稳定 |
| interfaces | 135 胶片齿孔、计量轴、导片靴、定位盘 |
| target | 每圈 14 个 4.75 mm 孔距，行程 66.50 mm，画面宽 64 mm，间隙 2.50 mm |
| verify | 复算少走一孔时重叠 2.25 mm，给出废片连续十次的记录和验收方法 |

新的输入字段只在编译前存在。编译器按数组顺序把每个部件变成一条 doneWhen，追加在原条件之后，既有下标保持不变。DSH、监督端和恢复流程读取同一份编译结果。每组最多八项，含原条件与部件，整个任务最多五组。输入与编译结果都受 16 KiB 上限约束。字段空白、组内同名、超额和依赖成环直接拒绝，不截断或自动降级。

使用 components 或 reviewEverySteps 时需要 reviewed 及 criteria-v1。新任务未指定模式时自动采用 reviewed，显式 delegated 与此组合会报错。复用旧任务时保留原始监督合同。未传这些字段的任务保留现有默认行为。仅一句 objective 仍可触发兼容回退，运行时不会猜测遗漏了哪些部件。监督端必须在下发前决定拆分范围。

## 试运行与兼容

在构建后的源码目录中运行以下命令，只做本地校验，不创建 DSH 会话。

```sh
node scripts/compile-brief.mjs config/examples/x65.brief.json
node scripts/compile-brief.mjs config/examples/x65.brief.json --legacy
```

新版本可以把原 JSON 直接交给 dsh_task 的 executionBrief。旧版支持工作组但不认识 components 时，用第二条命令的标准输出作为 executionBrief，显式选择 reviewed。旧版保留自己的提醒间隔。输出中不会包含会话凭据。

示例为 4 个工作组、14 个部件或交付模块、4 条系统检查，共 18 项。reviewEverySteps 为 6，表示连续六个已结束的 Root 步骤没有相关状态变化时提醒。默认 12，允许 1 至 48。风险、计划变更、条件回退与授权边界独立生效。提醒不会自动消耗模型请求，也不会延长执行授权。运行中修改节奏需要重新设计版本化的控制协议，本版在接单时固定。

## 看见运行过程

面板的 `/x65` 提供固定样例，不访问真实会话。新回执里的 boardKey 对应面板片段 `#run=<boardKey>`，只在已连接对应 Host 且该任务仍是会话最新一次运行时可用。任务缺失时不会跳到其他运行。点开“查看任务规范”可检查每一条要求与 Root 最近自报的状态。面板不接收 Host 凭据。

DeepSeek Harness Desktop 0.3.0-rc.1 使用自己启动的 Host，`dsh://open` 用于显示客户端窗口。查看外部 Gate 任务可使用接单对应的 DSH Web 或只读看板。不要将桌面窗口已打开当成已接入正确会话。参见 [Desktop 说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/apps/desktop/README.md) 和 [窗口协议处理](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/apps/desktop/src/main.ts)。
