<!-- docs-language-switch -->
<div align="center">
<a href="./codex-desktop-agent-acceptance_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# Codex Desktop Agent 接入与验收合同

本文是 RabiRoute 接入 Codex/ChatGPT Desktop 的交付门禁。目标不是“后台能跑 Codex”，而是：Rabi 投递的消息进入用户正在使用的 Desktop 任务，由该任务的 owner 执行，并在同一任务中实时可见。

## 不可妥协的用户合同

1. 已绑定 ID 存在且任务未归档时，按当前 workspace 直接投递到该任务。任务保存的默认 cwd、Desktop 标题或 SQLite `title` 变化不影响绑定。保存 ID 指向已归档任务时，真实投递或显式初始化幂等创建新任务，更新绑定后投递到新任务。
2. 计划的审批、执行引导和 QA 失败续投必须复用同一计划。绑定任务归档，或 Desktop 已重试唤醒但精确 ID 已无法从本地状态读取时，按保存标题创建替代任务，成功投递后只更新该计划原有 `taskBinding` 并返回警告；不得复用同名有效任务或创建重复计划。
3. 已绑定 ID 为空、非法或确实不存在时，按 `保存名称 + 规范化 workspace` 查找：一个或多个候选按 `updatedAt` 降序重绑唯一最新任务，零匹配才幂等创建一次；最大时间并列时让用户选择。
4. 真实消息只能交给 Desktop 当前任务 owner；不得启动备用 Runtime、不得恢复同一个 ID 后在另一个 Runtime 中执行。
5. 普通设置保存持久化当前名称、已选择的完整任务 ID 和 workspace。需要创建任务时，使用显式初始化或真实投递入口。
6. Desktop 改名或内部标题自动变成首条 prompt 时仍续投完整 ID。在 Rabi 输入新名称时清空旧 ID，之后由显式初始化或真实投递按第 3 条解析目标。
7. 进入路由设置、切换路由或更改启用的本地 Agent 端时，通过同一入口发起有时限的扫描。手动刷新和分页沿用这一入口。卡片挂载、输入、失焦、保存和健康轮询无需另起全量扫描。
8. “自动初始化会话”必须先保存并确认绑定，再通过正式角色消息链向同一 Desktop 任务投递角色、路径、计划、记忆和必读上下文。初始化投递失败时保留已创建 ID，只重试投递，不得再次创建任务。

## 4510 启动安全门

### POSIX IPC 地址发现

本机桥和远端连接器沿用同一 Desktop 协议。macOS/Linux 优先连接显式 `CODEX_DESKTOP_IPC_PATH`，随后尝试 `$CODEX_HOME/ipc/ipc.sock`（默认 `~/.codex/ipc/ipc.sock`），最后尝试旧版 Desktop 的临时目录 `codex-ipc/ipc-<uid>.sock`。Windows 继续使用既有命名管道。旧路径只用于旧版 Desktop 兼容，移除对应版本支持时删除；不扫描目录、不创建别名或修改宿主环境。路径可连接后仍须完成原 IPC initialize 和任务 owner 验证。

`127.0.0.1:4510` 属于 Codex/ChatGPT Desktop 自身生命周期。RabiRoute 不拥有这个端口，也不得让 Desktop 依赖 RabiRoute 才能启动。

以下行为一律禁止：

- 写入进程、用户或机器级 `CODEX_APP_SERVER_WS_URL`。
- 把 Desktop 固定指向 RabiRoute Manager、Gateway、托盘或其他代理端口。
- 由投递请求自行关闭、重启或接管 Codex/ChatGPT Desktop。
- 在 4510 上启动 RabiRoute listener，或把 4510 当作安装包健康检查前提。
- Desktop owner 暂时不可用时静默启动第二个 Runtime 继续执行。

必须验证两个独立冷启动：RabiRoute 未运行时 Desktop 仍可启动；Desktop 未运行时 RabiRoute Manager 仍可启动，并明确显示 Desktop 未就绪。任何一方退出都不能拖死另一方。

### Windows 直连补丁

已运行的 Windows Store Codex Desktop 缺少直连时，角色的消息连接器可以显示「修复 Codex Desktop 直连」。只有用户确认安装和重启后才应用补丁。重启会中断正在运行的轮次。RabiRoute 按 Windows 用户、安装包和启动时间核对原进程，等待退出后再启动桌面端。

RabiRoute 确认桌面进程已启动，并验证补丁直连。启动或验证失败时，RabiRoute 通过 Windows 的应用入口恢复 Codex 窗口，并报告补丁失败。

修复启动前保存本次批准的版本和启动 ID。Manager 在桌面进程启动后中断时，下次投递沿原记录核对 Windows 应用、进程及连接，核对通过后启用该版本。原聊天尚未加载时，适配器打开该聊天并等待桌面事件，再核对聊天归属并发送。

在运行 Codex Desktop 的电脑上，通过回环地址或该电脑自己的局域网 IP 打开 WebGUI，即可确认修复。补丁安装在当前 Windows 用户目录，使用当前用户权限。

桌面待答卡直接向原会话提交回答，不触发修复。用本机托盘发送截图时，RabiRoute 先检查直连。若需要重启，托盘和 WebGUI 的修复都需要在本机桌面再次确认。窗口列出运行中的 Codex 和后端的 PID、路径、补丁目录及将写入或替换的激活记录。核对目标后点「安装补丁并重启 Codex」。取消、超时或进程不唯一时不会重启。后台投递不会触发重启。

确认后，窗口显示进程复核、准备启动器、等待退出和启动验证进度。进程或文件变化时停止修复。只有验证直连后才切换生效版本。修复成功后，托盘继续原投递，发送结果在原窗口查看。修复失败时保留截图草稿。

补丁保留 Store 安装包。启动参数只作用于这次 Desktop 进程树。桌面原有的 stdio 和 RabiRoute 的本机鉴权连接共用由 Desktop 启动的 App Server。插入请求核对原会话和原轮次。排队投递可走已验证的补丁连接，在原会话空闲后开启下一轮，沿用本次指定的模型、推理强度和附件。等待期间连接断开时，可按原投递编号恢复。

## 正确链路

```mermaid
flowchart TD
    R["RabiRoute AgentPacket"] --> S["统一 Session Resolver"]
    S --> V{"保存 ID 存在？"}
    V -->|"未归档"| B["复用现有绑定"]
    V -->|"已归档或投递后确认已删除"| C2["按旧 ID 隔离的幂等键创建新任务"]
    V -->|"不存在"| L["按名称 + workspace 查找未归档任务"]
    L -->|"一个或多个同名"| N{"是否有唯一最新 updatedAt？"}
    L -->|"零匹配且原 ID 不存在"| C["幂等创建一个空任务"]
    N -->|"是"| P["持久化最新任务的新配对"]
    N -->|"最大时间并列"| A["停止并要求用户选择"]
    C --> W["等待 Desktop 任务索引可读"]
    C2 --> W
    W --> P
    B --> D["Desktop IPC / 当前任务 owner"]
    P --> D
    D --> T["同一 Desktop 任务显示并执行"]
```

新建任务与首条消息必须分开理解：允许短生命周期 bootstrap 只创建空任务元数据，但创建后必须等待 Desktop 索引识别同一个 ID；首条及后续真实消息仍由 Desktop owner 接收。等待期间不能因“暂时查不到”再次创建。

创建事务还必须在 Manager 运行期保存持久 reservation。`thread/start` 前先记录 `reserved/creating`，取得 ID 后立即记录 `thread_created`，再进入命名和初始 turn；HTTP 回执丢失、命名失败或 Manager 重启后，只要无法证明 `thread/start` 尚未执行，就保持 `uncertain` 并禁止自动再次创建。`state_db` 回读负责补充证据，不能替代 reservation 成为幂等真源。

## 模型选择

新轮次按以下顺序确定模型：投递请求明确指定的 `model` → 目标任务唯一所属 Route 的 Agent 模型设置（`agentModel`）→ Desktop 自身的默认选择。无法唯一确认目标 Route 时，不借用发送方角色的模型；不读取当前编码 Agent 的全局配置充当目标设置。

未配置模型时省略 `model`、`effort` 和 `collaborationMode`，由目标 Desktop owner 使用自身设置。任务快照缺失或模型字段为空不再作为发送前置门禁。`model_checked` 的 `modelSource=desktop-default` 只表示交由宿主选择，不声称已读取具体模型名。显式提供空白模型仍在桥接层拒绝。

主角色可以通过现有 Agent 转投接口明确传入 `model` 和 `reasoningEffort`。显式模型不继承另一个默认模型的推理档位。该选择只用于新轮次，向正在执行的轮次 `steer` 不切换模型。保留原任务 ID 和 `taskBinding`；模型缺失不触发创建替代任务或自动换投。Desktop 离线、owner 不可用和回执不确定仍按原合同处理。

## 身份与状态规则

- 用户界面显示 `任务名称 + 最后会话时间`，不要求用户查看或输入 UUID。
- 完整任务 ID 是内部任务身份；workspace 决定本次执行目录，任务保存的默认 cwd 不参与身份判断；可见名称用于显示、无 ID 时查找和用户显式切换目标。
- Windows 上，本机精确会话的执行目录可以保存为映射盘路径。Rabi 保留盘符，由 Codex Desktop 所在的登录会话使用当前映射。更换 NAS 后可以重映射原盘符，盘符变更时则更新规则工作目录。
- Codex 的用户可见名称只以 Desktop 左侧聊天栏为准：全量扫描和按 ID 读取都使用同一侧边栏会话索引的 `thread_name`，并通过 `codexDesktopBridge.ts` 的统一任务读取模型对外提供。SQLite `threads.title` 可能是首条 prompt，只能补充 owner 状态，不能成为任务名、下拉名称或同名查找依据。
- 最后时间仅用于展示；不能用“最新任务”替代精确绑定。
- 列表必须支持全部任务或可靠分页，不能只展示前 20/100 条却声称是全部。
- 同名且同 workspace 的多个任务必须按可解析的 `updatedAt` 自动取唯一最新者，不能依赖数据库返回顺序；最大时间并列或都无有效时间时才要求选择。
- 创建成功、首投失败属于“已创建、待重试投递”，不是“不存在会话”。
- 投递状态必须区分：内部过渡态 `accepted` 只表示 RabiRoute 已开始走 Desktop 主链；每次真实 Desktop 投递都附带 UUID `deliveryId`，只有该编号已写入目标任务 rollout 才能记为 `delivered`。IPC 已受理但编号暂未出现，或请求超时且未确认记录时，返回 `CodexDesktopDeliveryUnconfirmedError`，明确说明结果待确认，不标记已投递，也不自动重发。只有明确返回无活跃轮次时，才从 `steer` 转为 `start`。重试前必须回读原任务，不能把记录延迟当作未接收。不得把 Route 受理、IPC 成功或仅选中任务冒充 Desktop 已接收。
- 已匹配的普通消息端事件应直接投递：先尝试 `steer` 当前活跃 turn，只在 turn 已结束/不存在时 `start`。Heartbeat 可由专用忙碌跳过开关例外；语音可由专用热/关键词策略例外。
- 任务是否仍在运行不能只看 Desktop IPC 内存集合。Manager 按时间合并连接内活跃标记与 rollout 最近生命周期事件：较新的完成/中止/失败事件覆盖旧活跃标记，新一轮 IPC 活跃时间晚于旧 terminal 时仍保持运行；连接断开立即清空该连接的活跃标记。

### 语音消息端的公开 HTTP 终态

`POST /api/speech/messages` 不对外暴露仅表示排队的 `202 accepted`。Manager 在 HTTP 请求内等待 Gateway 子任务确认 Desktop owner 终态，但不等 Agent 回答：

- `200 / delivered`：Desktop owner 已接受 `start` 或 `steer`。
- `200 / recorded`：语音关键词模式未命中，转写已记录但未唤醒 Agent。
- `4xx/5xx`：Route 校验、Desktop owner 加载、IPC 或投递超时失败。

这个合同只证明目标 owner 收到了消息，不证明 Agent 已经生成回答、Outbox 已回传或 TTS 已播放。

闲置任务开启新 turn 时，Desktop IPC 的 `thread-follower-start-turn` 必须使用协议版本 `2`；`thread-follower-steer-turn` 保持版本 `1`。版本不匹配会让已加载的 owner 被路由器误判为 `no-client-found`。

## 自动初始化事务

按钮执行顺序固定为：

```text
保存设置
  -> 统一 resolver 校验、重绑或幂等创建
  -> 持久化名称 + 完整 ID + workspace
  -> 角色面板生成正式 AgentPacket
  -> Desktop owner 接收初始化消息
  -> Desktop 同一任务可见
```

保存失败时不得投递；初始化投递失败时不得回滚已创建任务，也不得再次 create。后续重试必须使用已经持久化的同一个 ID。

## 最低验收矩阵

| 场景 | 预期结果 |
| --- | --- |
| 有效 ID，默认 cwd 或数据库标题已变化 | 按当前 workspace 直接投递原 ID；任务数不变 |
| UI 名称与 SQLite `title` 不同 | 按 app-server `thread.name` 找到并显示原任务；不创建 |
| 保存 ID 指向已归档任务，另有同名有效任务 | 新建任务并更新绑定；不复用同名任务 |
| 保存 ID 指向已归档任务且没有同名有效任务 | 新建任务、更新绑定并投递 |
| ID 非法或已删除，名称唯一存在 | 自动重绑；任务数不变 |
| 已绑定 ID 在投递后确认已删除 | 创建替代任务、更新原计划 `taskBinding`、投递并返回警告 |
| IPC 返回成功但目标 rollout 没有本次 `deliveryId` | 结果待确认，返回明确错误并保留原编号；不再发送 `start` |
| 名称不存在 | 创建一个、保存 ID、投递到该任务 |
| 创建后 Desktop 索引延迟 | 有限等待同一 ID；不创建第二个 |
| 并发两次首次投递 | single-flight；只创建一个任务 |
| Desktop 改名或任务默认 cwd 不同 | 完整 ID 继续绑定原任务，当前 workspace 决定执行目录；任务数不变 |
| Rabi 输入新名称并保存 | 保存新名称和 workspace，清空旧 ID。随后初始化或投递时按新名称解析 |
| 多个同名任务 | 绑定 `updatedAt` 唯一最新者；最大时间并列才展示候选 |
| 初始化消息首次失败 | 保留已创建 ID；只重试消息 |
| 超过 100 个任务 | 仍可找到和选择全部任务 |
| 设置页闲置、输入、失焦、保存 | 扫描请求数不增长 |
| Desktop 系统链接只切到项目，没有加载目标任务 owner | 每次投递只请求打开一次；继续有限等待后明确失败，要求用户在 Desktop 左侧打开目标任务或回到 RabiRoute 重选；不得反复抢占窗口焦点 |
| Desktop 未运行 | 明确失败；不启动备用 Runtime |
| RabiRoute 未运行 | Desktop 独立正常启动 |
| 残留 endpoint 环境变量 | Rabi 子进程忽略；安装器不写入 |
| 4510 检查 | 端口 owner 仍为 Desktop/Codex，不是 RabiRoute |

代码测试和 mock 只能证明 resolver 与错误路径；正式交付还必须观察 Desktop 目标任务：消息真实出现、任务数符合预期、工具来自同一任务 owner。

## Agent 开发者交付顺序

1. 先写清用户看到消息的位置、唯一 owner、会话身份和禁止 fallback。
2. 先做独立生命周期与 4510 安全测试，再做会话 UI。
3. 真实投递和自动初始化共用同一 resolver。普通保存只持久化当前绑定字段。
4. 用测试锁定完整 ID 跨默认 cwd 稳定续投、按当前 workspace 执行、标题改写、归档或投递后确认删除时新建与绑定更新、Rabi 显式改绑、single-flight、索引延迟、全量列表和扫描次数。
5. 完成 Desktop 实机投递后才能标记 `verified`；仅扫描成功或后台 Runtime 成功都不算。

## 项目文件改动后的计划检查提醒

同一 Codex 任务在一轮中实际修改绑定 workspace 内的项目文件时，Hook 在 `PostToolUse` 记录变化，并在该轮 `Stop` 只向同一 Desktop owner 提醒一次：检查绑定计划的 `status`、`currentStep`、`steps`、证据和附件是否需要按实际进展更新。

提醒不自动 PATCH 计划，不创建任务，也不替换 `taskBinding`。只读工具、失败或无变化的写入、工作区外路径和没有匹配绑定计划的任务均不提醒。Manager 不可用时保持任务非阻断，并显示未送达诊断。

配套实现规范见[标准 Agent 端接入需求](agent-adapter-standard-requirements.md)，历史失误与原因见[Agent 端接入：历史问题、正确边界与验证手册](agent-adapter-integration-lessons.md)。

## 投递诊断日志

闲置任务启动新一轮时，显式模型沿本次请求传入；未指定模型时省略模型字段，由目标 Desktop owner 使用自身默认值。不以任务模型快照缺失阻止投递，不从旧聊天记录自动选模型。显式空白模型仍报参数错误。正在运行的任务使用 steer，不改变该轮模型。

`queue_released.elapsedMs` 表示同一任务队列的等待时间；`model_checked` 记录模型来源 `request` / `desktop-default`，`model_rejected` 记录显式模型无效的原因。显式配置的模型仍具有优先权，不自动替换为其他模型。

运行期数据目录下的 `codex-adapter.log.jsonl` 记录 `desktop_delivery_*` 阶段。按 `data.deliveryMarker` 和 `data.threadId` 串联投递，按 `data.requestId` 配对 IPC 请求与响应。日志包含请求方法、协议版本、耗时 `elapsedMs`、记录确认等待上限 `receiptWaitMs` 和结果 `outcome`，不新增 prompt、附件正文或凭据日志。

`steer_accepted` / `start_accepted` 只说明 IPC 已受理；`delivery_receipt_confirmed` 可来自匹配的任务记录或原请求的迟到 IPC 成功响应，需按事件阶段核对证据来源；`delivery_unconfirmed` 表示需要核对原任务，不应自动重发。这些记录均不证明模型已经执行完毕，结束仍以任务最终回复和完成事件为准。

### 有界确认与连接器交接（源码修正，运行版单独验收）

回执 reader 即使返回永不完成的 Promise，也必须受原确认截止时间约束，并释放同任务投递队列。IPC 成功但原生记录超出确认窗口时，复用既有迟到窗口只读观察同一任务和投递编号；只有匹配的接收证据才补记确认。观察不重发正文、不扩大原窗口，关闭 bridge 会取消观察，迟到结果不能重建已结束的观察器。窗口结束仍无证据时保留未确认，不能推断未派发或标成 received。

连接器交接的暂停在途发送与排空共用 `agent.update.drain` 的同一截止时间。持久 pending/unknown 记录不是活跃操作，不必先变成 received 才能交接；真实在途责任仍需收尾。预算耗尽时拒绝本次采用并保留旧 owner 与原记录，不删除 active/回执来伪造排空。无预算的正常 stop/close 仍等待实际收尾。该源码修正不表示旧运行连接器已经采用，也不授予停止其它服务或强制终止旧 owner 的权限。

### Windows 的 Desktop 队列

本机 Manager 和远程节点的预备投递在 Desktop IPC 不可用时，可探测运行中 Desktop 自带 CLI 的 `queue` 能力。投递进程与 Desktop 必须属于同一 Windows 用户和会话，并使用默认 Codex 主目录。队列要求投递工作目录与原任务一致，并沿用原任务的设置。文件附件以及本次指定的模型、推理强度和沙箱需要 IPC。

投递进程在执行 CLI 前保存所选传输，核对回执时沿用该记录。CLI 输出只确认已排队。原任务的用户输入同时匹配投递编号和正文哈希后才确认接收。超时或回执迟到时可按原投递编号查询。
