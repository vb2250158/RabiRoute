<!-- docs-language-switch -->
<div align="center">
<a href="./agent-adapter-standard-requirements_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# 标准 Agent 端接入需求

本文定义 RabiRoute 接入一个 Agent 端时，应尽可能达到的产品、架构、接口、可靠性、UI、安全和验收要求。它既适用于 Codex/ChatGPT Desktop 这类桌面 owner，也适用于 CLI、后台 Runtime、远程 Agent、机器人服务和只能人工跳转的外部应用。

这不是要求所有 Agent 强行实现同一种能力。不同产品可以没有项目、会话、工具、流式结果或取消能力，但 adapter 必须如实声明，UI 必须按真实能力显示，未验证的能力不能假装可用。

## 每端插件交付合同

每个 Agent 平台交付独立原生包，包含 `rabi.plugin.json`、`agent-adapter.json` 及其 Manager、Gateway、Web 入口。`agent-adapter.json` 拥有平台能力、成熟度及保存字段映射；运行服务与可信配置卡片来自同一插件身份。新增平台接入实际 owner，不向中央工厂增加一个名称后仍转调整批实现。

Manager 与 Gateway 使用同一插件 Profile 和用户启停设置，分别发布所属宿主的能力。Agent 执行、发现、会话与平台管理由各包实现；Route、创建预留、来源鉴权、计划、记忆和正式投递账本由原共享 owner 持有。插件停用拒绝新调用并等待已受理资源实际结束；外部桌面应用和外部服务不随插件停止。

公共会话 API 通过当前插件能力调用原会话拥有者。宿主负责请求校验、工作区授权、统一回执与版本租约。平台负责目标寻址、原生历史解读、执行和原生结果的核对。新增平台能力时扩展通用合同，平台差异归插件。缺少能力的请求在原平台返回可行动的错误。

验收一次固定宿主和外部客户端进程的插件换版及回滚。分别检查配置版本、运行版本、连接器版本和原会话结果。关联外部进程时，保持连接的进程与可换版的业务操作采用独立生命周期，已受理的操作沿原版本和原编号核对。详见[宿主与插件边界](host-plugin-boundaries.md#agent-会话与桌面连接器)。

单端扫描在其独立执行边界加载本包实现，聚合入口逐端结算，坏包和坏数据只影响所属结果。页面进入仅自动扫描一次，其他扫描由用户显式触发；加载卡片、展开、输入、健康查询和保存不扫描。缺失插件仍保留保存字段、完整任务 ID、远端实例身份和主 Agent 选择；不借用其他平台任务或自动改投。

## 基础接入与可选宿主增强

基础接入由 RabiRoute 统一管理绑定、解析、投递和回执，各端只适配宿主实际拥有的会话接口。DSH 使用其 owner API；不以额外的 Rabi 工具插件、插件固定版本或增强状态作为基础发现/投递前提。扫描不请求旧 `rabirouteAgent/status`，也不提示安装退役的插件集合。

宿主增强是独立可选能力。例如 DSH 侧栏展示绑定计划，按实际宿主与扩展版本验收；Codex 和其他 Agent 无须复制同一界面。增强通过 Rabi 公共接口读取权威计划，基础连接、API 调用和投递不依赖其启用。生命周期 Hook 按实际需要单独安装、诊断和验收，沿用宿主已有权限与用户显式配置。

迁移不自动卸载已安装扩展、不变更原任务绑定、不回滚 DSH profile；先使基础扫描不依赖扩展，再分别验证宿主会话发现、同任务续投和增强功能。源码测试通过不等于运行 Manager 已部署，真实投递仍须单独验收。

## 功能归属：Rabi 优先，宿主只补必要能力

本节是 Rabi 与 DSH、Codex 及其他 Agent 端的功能归属规范，不是已部署功能清单。能由 Rabi 统一实现的业务与策略，应在 Rabi 实现并通过公共合同提供给各端；宿主增强只补 Rabi 无法通过现有受支持接口直接完成、且必须进入宿主内部的能力。Rabi 暂时缺少接口不是把业务搬到 DSH 的理由，应先评估补齐 Rabi 接口。

### 职责划分

- **Rabi 统一管理业务与策略**：人格定义、上下文选取策略、记忆管理与整理调度、计划状态、秘书与业务任务绑定、消息路由、回复请求、渠道发送及回执。需要模型思考或工具执行时，Rabi 可委派给 DSH、Codex 等处理端；执行结果回到 Rabi，不把规则和业务真源迁到处理端。
- **Agent 负责真实执行**：模型调用、回答问题、文件和工具操作、宿主会话生命周期及本地权限执行仍归实际 owner。Rabi 的业务授权不扩大宿主权限，也不替代宿主的审批和沙箱。
- **适配层负责翻译和传递**：Rabi 向 Agent 投递、读取原生会话与历史，以及管理 DSH 原生插件时，由平台 adapter 调用真实 owner；Codex Desktop 投递保留精确 Desktop task owner。Agent 调用 Rabi 公共业务时，共用同一目录、schema 和执行 owner，宿主只做协议转接与结果呈现。生命周期 Hook 上报宿主事件、应用 Manager 返回的上下文或决定。
- **宿主增强只处理宿主专属缺口**：例如 DSH 内部事件捕获、在正式扩展点注入上下文、执行工具拦截、展示绑定计划的本地界面。这些是归属示例，不表示全部已经实现。展示和暂存不得成为业务真源；增强不能复制 Rabi 计划引擎、记忆库、路由器或跨 Agent 调度器。

### 开发前判断

每项需求在设计或任务说明中写清以下内容，再进入实现：

1. **业务归属**：该能力是否也适用于 Codex 或其他 Agent？跨端通用的业务规则和状态由 Rabi 持有，不按 DSH 工具名称或界面结构定义公共业务模型。
2. **接口缺口**：列出可复用的 Rabi 接口；接口不足时说明应补充的公共能力。只有确实需要宿主内部事件、权限或 UI，才把最小实现留在宿主，并说明 Rabi 无法直接完成的具体原因。
3. **最小分工**：分别列出 Rabi 的决定与状态、adapter 的协议转换、宿主的动作与临时状态。不得用第二份计划、人格、记忆、绑定或回复队列换取接入方便；必要缓存必须声明真源、失效和恢复方式。
4. **跨端与降级**：明确 DSH、Codex 及其他端可共用的合同和各自能力差异。未安装可选增强的端仍按其基础接入合同工作；缺少宿主能力时如实报告，不伪造对等能力、不暗中换 Runtime 或降低安全要求。
5. **验收证据**：分别验证公共业务、宿主适配和实际目标会话。跨端公共行为应覆盖 DSH 与 Codex 的适用路径；无法实测的端标为未验证，不以另一端成功代替。工具已注册、Hook 已加载、Manager 健康、真实投递完成必须分开报告。

### 典型归属

- 自动整理记忆、推进计划、选择秘书、安排跨 Agent 回复：Rabi 负责规则、调度和状态；处理端按授权执行委派任务。
- 在 DSH 工具执行前取得事件并执行 Manager 的拒绝决定：DSH Hook 负责本地事件和执行，Rabi 负责业务策略，宿主保留自身权限限制。
- 在 DSH 侧边栏展示 Rabi 计划：DSH 可提供可选 UI，读取 Manager 真源；按实际版本验收，Codex 无须复制界面，公共计划能力独立可用。
- “让模型能调用 Rabi API”：属于工具接入，不应宣传为 DSH 独立实现了计划、记忆或消息系统。

### 公共能力接入与验收

CLI 与 MCP 共用 operation SDK。标准 MCP 入口提供六个共享工具；已有通用 HTTP、CLI 或 MCP 工具的宿主，直接转接同一公共合同，无须机械注册六个原生工具或重做业务接口。DSH 通用 HTTP 桥可读取 `/api/agent/categories`、`/api/agent/operations` 和单项 describe，再调用其描述的真实业务接口。宿主的短提示来自同源目录，随目录更新。

公共能力从原 `ApiOperationDefinition.discovery` 声明业务标题、摘要、中英文关键词、参数来源 `inputSources`、关联操作 `relatedOperations` 和可选 `examples`，随原 handler 注册进入活动目录。新插件使用该声明自动接入各宿主；具体协议见[插件声明与宿主接入](unified-agent-api.md#插件声明与宿主接入协议)。宿主提示提供稳定发现流程，实际能力与参数从当前目录取得。

已配置且鉴权的连接默认可调用全部公共功能；用户显式限制由对应可查看、修改的配置解释。平台会话适配与公共业务调用各自保留原目标 owner、request ID 和回执。

目录列出 API 能力，不列电脑、消息、计划等业务资源；`total` 是接口数量。发现后调用实际资源目录，才可报告电脑数量或在线状态。空关键词结果或空终端会话列表，只说明该次查询结果。

验收记录当前宿主实际工具、加载的提示与 adapter 版本。用“电脑列表”“群历史”等场景词发现真实 API，再读取对应业务资源；Host 版本、HTTP 200、工具已注册或源码构建不能单独证明模型已能完成该场景。完整发现与参数规则见 [CLI 与 MCP 统一接口](unified-agent-api.md)。

代表任务验收从用户原话开始，覆盖统一搜索、describe、参数来源、真实业务调用与回读，并记录实际宿主工具、加载提示及当前 Manager 身份。用核心未预置名称或关键词的新插件能力验证声明自动接入。单个来源或操作失败时继续其它可用入口；发现、连接或检索工具不可用时记录一次实际错误并继续原任务。需要宿主专有动作时，记录实际能力缺口并按当前授权选择工具。

## 一句话标准

一个合格的 Agent 端应该做到：

> 用户不需要理解内部端口、进程和 UUID，就能发现 Agent、选择或自动绑定正确会话、可靠投递消息、看到真实状态和结果；失败时知道失败在哪一层，并且不会静默换 Runtime、换会话、重复创建或扩大权限。

## P0：RabiRoute Agent 端最小主合同

无论 Agent 端还有多少高级能力，首先必须满足以下六条：

1. **存在会话时，直接投递到 Rabi 配置所绑定的会话。** 对 Codex 用内部完整任务 ID 读取 owner 记录；ID 存在且任务未归档就是有效绑定，随后按当前配置的 workspace 续投同一任务，不新建。任务保存的默认 cwd、owner 标题和 SQLite `title` 都不能参与身份判定。固定归属 workspace 的其它 Agent 端仍按各自合同校验。保存 ID 指向已归档任务时，不再查找或复用其它同名任务；真实投递或保存提交点幂等创建一个新任务，持久化新 ID 后再投递。Desktop 唤醒重试后精确 ID 已无法从本地状态读取时，也按旧 ID 隔离地创建替代任务，投递成功后返回警告。
2. **不存在会话时，先按 Manager 保存名称查找，只创建一次再投递。** 只有 ID 为空、非法或确实不存在时，才按“RabiPC Manager 保存名称 + 规范化 workspace”查找；存在一个或多个候选时按 `updatedAt` 降序绑定唯一最新任务，最新时间并列才让用户选择；零匹配才幂等创建，持久化新 ID 后再投递。用户显式输入新名称时 UI 必须先清空旧 ID。
3. **与 Agent 桌面应用使用同一套任务接口合同，保证统一可见。** 真实消息必须进入桌面应用实际使用的 task/session owner、实时事件流和工具上下文。共享数据库、共享标题或恢复同一个 Session ID 的第二个 Runtime，都不等于桌面统一可见。
4. **Rabi 设置页保存时必须完成目标切换。** 选择已有会话后保存，应校验并持久化名称、完整 ID 和 workspace；输入不存在的名称后保存，应幂等创建一次并持久化新配对。保存成功后，下一条消息直接使用该配对。
5. **改名或默认 cwd 变化不能隐式改变目标。** Codex 完整 ID 仍指向原任务，当前 workspace 只决定本次执行目录，因此继续续投且不创建。用户在 Rabi 端明确输入新名称时，UI 清空旧 ID 后再按名称 + workspace 查找/创建并保存新 ID。
6. **会话扫描必须按需触发且次数可证明。** 进入设置界面时自动扫描一次；之后只有用户点击扫描/刷新按钮才向 RabiPC Manager 请求项目和会话列表。展开面板、输入、`blur`、保存、健康轮询和空闲计时不得持续扫描。

如果目标 Agent 没有提供能进入桌面任务 owner 的正式接口、受支持桥接协议或经过真实验证的兼容接口，adapter 必须标为 `experimental`，并明确写出“不能保证桌面实时可见”，不能用后台 Runtime 假装满足第 3 条。

标准主流程：

```mermaid
flowchart TD
    M["RabiRoute 准备投递真实消息"] --> I{"精确读取保存 Session ID"}
    I -->|"存在且未归档"| B["绑定原会话；按当前 workspace 投递"]
    I -->|"ID 已归档"| C2["按旧 ID 隔离的幂等键创建新会话"]
    I -->|"ID 为空、非法或确实不存在"| Q["按保存名称 + 规范化 workspace 查找未归档任务"]
    Q -->|"一个或多个同名"| N{"是否有唯一最新 updatedAt？"}
    Q -->|"零匹配且原 ID 不存在"| C["按幂等键创建一次会话"]
    N -->|"是"| P["持久化最新任务的 Session ID"]
    N -->|"最大时间并列"| A["停止并要求用户选择"]
    C --> V["等待新会话可读取 / 可由 owner 加载"]
    C2 --> V
    V --> P2["持久化新 Session ID"]
    B --> D["通过桌面应用同一任务接口投递"]
    P --> D
    P2 --> D
    D --> O["同一桌面任务实时显示、执行并返回状态"]
```

这里的“自动创建”只属于一次真实投递或用户保存配置的提交事务，不属于扫描、刷新、输入、失焦和重启。Rabi 设置页点击保存时必须复用上图同一个 resolver，先解析或创建，再把完整 ID、标题和 workspace 一起保存。创建与投递应被视为一个可恢复流程：创建成功但投递失败时保留并复用已经创建的 ID，后续只重试投递，不能再次创建同名会话。项目/会话扫描与 resolver lookup 是两件事：扫描只在进入设置界面时自动一次或用户显式点击按钮时发生；lookup 可以在保存前按目标名称检查，但不能变成持续全量扫描。

## 1. 用户可观察合同

接入前先写清以下问题。任何一项说不清，都不应直接进入正式实现：

| 问题 | 必须明确的事实 |
| --- | --- |
| 消息出现在哪里 | Desktop 任务、CLI 输出、WebChat、群聊、文件还是后台任务列表 |
| 谁执行真实消息 | 精确到 task/session owner 或服务实例，不能只写“某个 Agent” |
| 用户何时看见 | 立即、轮询后、任务完成后，还是只能查看日志 |
| 结果从哪里回来 | 同一会话、callback、事件流、轮询 API、stdout 或人工复制 |
| 模型和工具归谁 | 目标任务、Agent 服务、RabiRoute 配置还是外部平台 |
| Agent 缺席时怎样 | 明确失败、排队、等待恢复，还是允许创建任务 |
| RabiRoute 缺席时怎样 | 外部 Agent 是否仍能独立启动、退出和升级 |
| 新建和续投如何区分 | 什么动作只查找，什么动作允许创建，什么动作必须复用 |
| 哪些替代被禁止 | 备用 Runtime、模糊换会话、自动放宽权限、写用户全局配置等 |

验收必须观察真实目标端。数据库有记录、mock 返回成功、普通协议客户端收到通知，都不能替代“正确 owner 实际接收并执行”。

## 2. 统一概念

| 概念 | 含义 | 例子 |
| --- | --- | --- |
| ModelProvider | 提供账号、模型或云服务的厂商 | OpenAI、GitHub、腾讯 |
| 目录 provider | 公共能力的提供方标识；保留接口字段 `provider` | 对应插件或能力提供方 |
| Agent | 理解和执行任务的产品或服务 | Codex、Copilot CLI、AstrBot |
| Host | 用户看见和操作的宿主 | Desktop、终端、Dashboard、WebChat |
| Runtime | 实际执行 turn 的进程或服务 | Desktop 管理 Runtime、CLI 进程、远端服务 |
| Transport | Adapter 与 owner 通讯的通道 | IPC、stdio、HTTP、WebSocket、插件 API |
| Workspace | Agent 工作的项目或目录范围 | cwd、project、repository、bot workspace |
| Session / Task | 可持续续接的会话身份 | thread、conversation、channel、task |
| Turn | 会话中的一次用户输入和 Agent 执行 | start、steer、resume、cancel |
| Tool | 当前执行 owner 注册的能力 | 文件、Shell、MCP、浏览器、业务插件 |
| Adapter | 把 RabiRoute 事件翻译为 Agent 协议的边界层 | `codex`、`copilotCli` 等 |

这些概念不能互相代替：

```text
同一 Agent 名称 ≠ 同一 Runtime
同一 Session ID ≠ 同一实时任务 owner
记录可读 ≠ 目标 UI 已接收
Transport 已连接 ≠ 指定任务可执行
恢复同一会话 ≠ 自动拥有另一 Runtime 的工具
```

## 3. 标准架构边界

```mermaid
flowchart LR
    I["消息入口"] --> R["RabiRoute：上下文、路由、动作门"]
    R --> A["Agent Adapter"]
    A --> D["Discovery / Auth / Capability"]
    A --> S["Session Resolver"]
    S --> T["唯一 Transport"]
    T --> O["精确 Session / Task Owner"]
    O --> U["Turn + Tools + Approval"]
    U --> E["Event / Result / Error"]
    E --> R
```

职责必须分开：

| 模块 | 负责 | 不负责 |
| --- | --- | --- |
| Discovery | 安装、版本、服务、项目、会话候选发现 | 创建会话、执行真实消息 |
| Capability | 声明真实支持的能力和限制 | 根据 UI 需要伪造能力 |
| Session Resolver | 精确绑定、查找、消歧、受控创建 | 执行 turn、模糊选择同名会话 |
| Transport | 与唯一 owner 通讯、超时、重连 | 偷换 Runtime 或 fallback |
| Turn Driver | start、steer、resume、cancel、状态 | 保存 UI 草稿或修改外部系统 |
| Result Adapter | 解析流式事件、最终结果和错误 | 猜测未返回的成功状态 |
| WebGUI | 展示、选择、提交用户意图 | 成为会话事实真源、自己拼 ID |
| RabiRoute | 上下文、路由、外部动作安全门 | 替代外部 Agent 思考和拥有 Runtime |

## 4. 能力等级

### `stub`

- 只能打开网页/应用、复制 prompt 或人工接力。
- 不能声称支持会话绑定、自动投递、结果回传或后台运行。
- UI 必须写明“人工接力”。

### `experimental`

- 已找到协议或实现部分主链。
- 真实登录、会话复用、结果、错误、权限或端到端烟测尚未完整验证。
- 可以提供测试入口，但不能作为默认稳定方案。

### `verified`

- 真实环境完成发现、认证、绑定、两次同会话投递、状态、结果和失败诊断。
- 完成 Agent 缺席与 RabiRoute 缺席的双向冷启动验证。
- 没有隐藏 fallback、重复创建和权限扩大。
- 文档、UI、状态 API 与实际能力一致。

能力等级必须基于证据，不基于代码量、测试数量或“理论上支持”。

## 5. 标准能力清单

### 5.1 发现与环境

Agent 端应尽可能提供：

- 自动发现安装位置、版本、运行状态和可执行入口。
- 区分“已安装”“服务运行”“Transport 可连接”“目标会话可用”。
- 检查必要插件、扩展、模型、Runtime 或系统依赖。
- 列出可用 workspace/project；没有项目概念时明确声明。
- 列出会话总数、分页信息、来源和最后更新时间。
- 提供刷新、打开应用、打开登录页、安装/更新插件、健康检查等动作。
- 扫描失败时返回部分结果和 warning，而不是整个接口空白。

扫描、刷新和健康检查必须只读，不能创建会话、启动 turn、修改配置或发送消息。项目/会话扫描只允许页面进入一次和用户显式点击刷新触发；禁止定时器、展开面板、输入、`blur`、保存或普通状态轮询反复调用全量扫描。

### 5.2 认证与授权

- 明确认证类型：本机登录态、API key、token、cookie、device code、用户名密码或无需认证。
- 能检测登录状态时自动检测；不能检测时不要显示“已登录”。
- 登录过期返回可行动错误和重新登录入口。
- secret 不进入日志、示例、URL、前端持久缓存或可提交配置。
- 认证成功不等于获得所有工具和外部动作权限。

### 5.3 Workspace / Project

- 使用 Agent 自己的 workspace/project 身份；不要强行把所有 Agent 都建模为文件目录。
- 文件目录需要规范化盘符、大小写、符号链接、UNC、映射盘和 extended path。
- 保存原始展示值，同时使用规范化 key 做比较。
- 选择已有会话时，以会话实际 workspace 为准并回填 UI。
- 精确会话存在但 workspace 冲突时明确拒绝，不能偷偷切到同名会话。

### 5.4 会话发现与展示

- 会话 ID 由 Agent 生成，是系统内部身份，不让用户或 AI 手填。
- UI 显示名称、最后时间、项目/来源和必要状态，不显示 UUID。
- 会话很多时提供分页、搜索、虚拟列表或增量加载；不能固定显示前 20/100 条却称为“全部”。
- 同名会话必须用最后时间、项目或来源区分。
- 已归档、已删除、无权限和暂不可恢复应有不同状态。
- 本地索引或数据库只能作为候选来源时，必须标明；最终绑定要由真实 owner 验证。

### 5.5 会话解析与受控创建

标准 resolver 顺序：

```text
1. 有有效 Session ID：精确读取 owner 记录
2. Codex ID 存在且未归档：直接绑定并使用本轮 workspace，不比较任务保存的默认 cwd 或可变标题
3. ID 已归档：真实投递或保存提交点直接幂等创建新任务，不复用其它同名任务；扫描、刷新和失焦仍只报告归档状态
4. ID 为空、非法或确实失效：按 savedName + normalizedWorkspace 查询
5. 一个或多个匹配：按 updatedAt 降序自动绑定并持久化唯一最新任务的 ID、名称和 workspace
6. 最大 updatedAt 并列或都无有效时间：返回 candidates，等待用户选择
7. 零匹配：空/非法/失效 ID 按名称决定是否创建；归档 ID 按旧 ID 隔离的幂等键创建新任务
```

允许创建的明确提交点：

- 用户在配置页输入新名称后点击“保存/应用”。
- 第一条真实消息准备投递，route 明确配置了 `createIfMissing`。
- 用户显式点击“新建会话”。
- 用户显式点击“自动初始化会话”；必须先保存名称 + ID，再向同一 owner 投递人格初始化消息。

禁止创建的触发点：

- 页面加载、下拉展开、输入中、失焦 `blur`。
- 扫描、刷新、健康检查、状态轮询。
- Manager、Gateway、Desktop 或插件重启。
- 读取配置、配置 normalize、错误重试。
- 仅仅因为列表暂时没刷新或 owner 暂时不可见。

创建必须幂等：

- 幂等键至少包含 `agentProfile + normalizedWorkspace + requestedName`。
- 并发请求必须 single-flight，只能有一个实际 create。
- create 返回后、发现索引尚未刷新期间，立即重试必须返回同一个新 ID。
- 新 ID 必须在向调用方报告“绑定成功”前持久化。
- 创建超时但结果未知时先按幂等键重查，不能直接再创建。
- 相同输入事件重放不能创建新会话或重复 turn。

### 5.6 消息投递

- 一个 adapter 只能有一条真实消息执行路径。
- 投递必须指向精确 session/task owner，而不是“任意可用实例”。
- 支持的动作需明确声明：`start`、`steer`、`resume`、`queue`、`cancel`、`retry`。
- active turn 时使用 Agent 支持的 steer/queue；不能并发 start 制造竞态。
- 大消息、附件、编码、换行和 Windows 命令行长度需要真实验证。
- 每次投递都有稳定 `deliveryId` / idempotency key。
- 超时必须区分“未接收”“已接收但未完成”“结果未知”。
- 结果未知不能直接重复投递；先查询原 delivery/turn 状态。

#### 已绑定会话的投递路径

1. **按完整 ID 寻址。** 从保存的 provider、owner 实例和 session ID 调用原生精确查询或使用宿主按 ID 查找的索引。目录扫描、分页、名称匹配和界面状态补全放在发现或绑定流程。只有原 ID 确实缺失或已归档时，才走上面的绑定恢复规则。连接、鉴权、超时、取消和索引暂不可用必须明确保留原绑定。旧宿主忽略精确选择器时仍按完整 ID 匹配，并在兼容说明中记录全量查询开销和退出条件。
2. **让数据拥有者承担校验。** 准备阶段只读目标身份和执行所需字段。发送边界确认当前授权、目标和宿主拥有的执行约束。只有权限、实例、会话归属、工作目录或执行模式可能变化且影响正确性时，才对该事实做新鲜的精确校验。跨机由接收端核对原实例和会话，发送端验证带原投递身份的回执。展示标题、侧栏、活动状态和目录缓存不参与已绑定会话的准入。
3. **使用调用方的总预算。** 将请求取消信号传给可取消的 owner 查询与发送，并保持各阶段的超时受总预算约束。验收分别记录目标解析、发送前校验、原生接受和回执落账的耗时以及 RPC 次数。Gateway 的 Manager 请求预算覆盖连接、读取响应和关闭连接，收到零散响应字节不会延长时间。
4. **以原 owner 的回执确认。** Relay、Gateway、HTTP 或本地队列的接收记录只代表其所在阶段。只有原会话 owner 确认相同投递与会话，才记录已接受。有证据表明尚未发送时保留原预留，让同一意图恢复。发送后断连或证据不足保持待确认，按原投递 ID 读取或核对回执。已落账回执通过当前权限检查即可返回，宿主离线、会话归档或目录暂不可用时仍能确认历史结果。
5. **验收要跑真实调用入口。** 使用大量无关会话验证已绑定消息不请求全量目录。覆盖原会话缺失、读取失败、请求取消、权限撤销、写入前失败、接受后断连和重复请求，核对精确查询次数以及实际执行次数。临时会话、Webhook、机器人和人工交接只有在其 owner 提供明确回执时才报告该阶段的结果。

### 5.7 状态、事件与结果

至少区分：

```text
discovered
unavailable
auth-required
ready
resolving-session
creating-session
bound
queued
running
busy
completed
failed
cancelled
result-unknown
```

状态应包含：

- `agentType`、版本、transport、host/owner。
- 实际 workspace、session ID、会话名称。
- delivery/turn ID、开始时间、最后事件时间、完成时间。
- 是否由正确 owner 接收。
- 错误类别、可行动说明和建议动作。
- 流式事件序号或 generation，防止旧状态覆盖新状态。

不能用一个 `connected: true` 同时表示服务在线、认证通过、会话可用、owner 已加载和消息已执行。

### 5.8 工具、模型、权限与审批

- 工具能力来自执行该 turn 的 Runtime/owner 实际注册结果。
- 会话记录、提示词和另一个客户端不能证明工具存在。
- 模型、sandbox、文件/网络权限和 approval 的最终解释权必须明确。
- 未知审批、超时和连接中断默认 fail closed。
- Agent 执行权限与 RabiRoute 外部动作权限分离。
- 不得因为主路径失败而自动切换到权限更大的 Runtime。

### 5.9 错误与诊断

错误至少分类为：

| 类别 | 示例 |
| --- | --- |
| discovery | 未安装、版本不兼容、插件缺失 |
| auth | 未登录、token 过期、权限不足 |
| transport | 连接拒绝、协议不兼容、超时 |
| workspace | 目录不存在、越界、路径别名冲突 |
| session | 不存在、归档、重名、ID 非法、owner 未加载 |
| turn | busy、steer 不支持、取消失败、结果未知 |
| tool | 工具未注册、模型不支持、审批拒绝 |
| result | 回传格式错误、callback 丢失、事件乱序 |
| policy | 外部动作被安全门阻止 |

每个错误必须回答：

1. 哪一层失败。
2. 真实消息是否已经被 owner 接收。
3. 是否可能产生了会话或 turn。
4. 用户现在能做什么。
5. 系统是否会自动重试，以及是否保证幂等。

日志必须带 route、adapter、workspace/session/delivery 的受控标识，但不得打印 token、cookie、私聊全文和敏感绝对路径。

### 5.10 生命周期

- 外部 Agent 必须能在 RabiRoute 未启动时独立冷启动、退出和升级。
- RabiRoute Manager 必须能在 Agent 缺席时启动，并显示可行动状态。
- 普通 adapter 不修改用户级环境变量、注册表、外部应用启动参数或全局 endpoint。
- RabiRoute 不擅自启动/停止外部 Desktop 或服务，除非用户明确操作且 adapter 合同允许。
- Manager 退出要关闭自己的连接和临时子进程，不能拖死 Agent。
- 临时 bootstrap 只能做声明过的元数据动作，不能演变成第二执行 Runtime。

### 5.11 安全、隐私与外部动作

- 工作目录、文件附件和返回文件必须限制在允许根目录。
- 路径校验要防止 symlink/junction 越界。
- 单文件、单任务和总传输量要有限制。
- 网络、Shell、设备和高权限能力默认最小化。
- QQ、Webhook、文档、设备和发布动作继续经过 RabiRoute Action Gate。
- 不把用户消息、转写、参考音频、secret 或运行日志打进公开包。
- 远端 Agent 需要设备身份、双向认证、协议版本、任务归属和重放保护。

### 5.12 版本、兼容与升级

- Adapter 报告自身版本、Agent 版本和协议版本。
- 私有 IPC、内部数据库或非公开 API 必须标为版本敏感。
- 升级前后运行同一套合同测试，不能只做编译测试。
- 旧字段只在配置读取边界做一次性迁移；运行时只接受规范模型。
- 前端和 Manager 应暴露构建标识，检测“新前端 + 旧后端”混合部署。
- 不保留无人知晓的旧入口、旧 fallback 或双实现。

## 6. 推荐能力模型

```ts
type AgentAdapterCapabilities = {
  discovery: {
    install: boolean;
    version: boolean;
    health: boolean;
    auth: boolean;
  };
  workspace: {
    supported: boolean;
    list: boolean;
    validate: boolean;
  };
  session: {
    supported: boolean;
    list: boolean;
    search: boolean;
    read: boolean;
    create: boolean;
    resume: boolean;
    archive: boolean;
  };
  turn: {
    start: boolean;
    steer: boolean;
    queue: boolean;
    cancel: boolean;
    streamEvents: boolean;
    readResult: boolean;
  };
  tools: {
    inspect: boolean;
    approval: boolean;
  };
  transport: {
    protocol: string;
    owner: string;
    versionSensitive: boolean;
  };
};
```

能力模型用于决定 UI 和验收，不应该由 UI 反向决定后端“必须假装支持什么”。

## 7. 推荐接口语义

不同 Agent 的真实协议可以不同，但 adapter 对 Manager 至少应提供等价语义：

```text
scan()                         只读发现环境和能力
listWorkspaces(cursor/query)   分页列项目
listSessions(cursor/query)     分页列会话
readSession(id)                精确读取
resolveSession(input)          查找/消歧；默认不创建
createSession(input, key)      显式且幂等创建
send(sessionId, delivery)      精确投递
getTurnStatus(turnId)          查询真实状态
cancelTurn(turnId)             能力支持时取消
readResult(turnId)             读取最终结果
health()                       只读健康检查
```

`resolveSession` 与 `createSession` 应分开。即使为了兼容提供 `createIfMissing`，默认也必须是 `false`，并且只有保存/应用或真实投递提交点可以传 `true`。

## 8. WebGUI 标准

进入 Agent 设置界面时自动执行一次只读扫描；添加 Agent 后可以自动展开参数面板，但复用现有扫描结果。面板至少展示：

- Agent 类型、maturity、版本和真实 transport。
- Host/Runtime 是否必需、当前是否运行。
- 安装、登录、插件、endpoint 和健康状态。
- workspace/project 选择。
- 会话名称 + 最后时间；内部隐藏 ID。
- 当前绑定状态、最后成功、最后错误和消息是否被正确 owner 接收。
- 刷新、登录、安装/更新、打开应用、重新绑定等明确动作。

交互规则：

- 页面进入自动扫描一次；后续只有用户点击扫描/刷新按钮才再次扫描，其他 UI 事件和计时器不得触发。
- 输入新会话名时只标记 `pending-new`，不在输入和 blur 时创建。
- 保存前先 lookup-only；一个或多个匹配按 `updatedAt` 绑定唯一最新者，最大时间并列才要求选择。
- 零匹配且用户点击保存/应用时才创建。
- 创建中禁用重复提交并显示明确状态。
- 创建成功后先持久化 ID，再显示“已绑定”。
- 创建失败不能静默吞掉，也不能在下一次轮询继续创建。
- 自动初始化必须复用保存 resolver 和正式人格/AgentPacket 投递链；首投失败保留新 ID，只重试投递，不创建第二个会话。

## 9. 必须覆盖的测试矩阵

### 基础能力

- [ ] 未安装、未登录、服务离线、版本不兼容。
- [ ] 能列出全部 workspace 和全部会话；超过 100 条仍可访问。
- [ ] 同名同 workspace 会话按 `updatedAt` 绑定唯一最新者；最大时间并列时以时间/项目区分并要求选择，内部始终绑定完整 ID。
- [ ] Codex 完整 ID 是任务身份真源；workspace 是本次执行目录，默认 cwd、名称和时间只作运行、显示或无 ID 查找。
- [ ] Agent 端改名或首投改写标题后仍续投同一 ID；Rabi 端输入新名称先清空旧 ID，再安全重绑或只创建一次。
- [ ] 扫描请求只在页面进入一次和显式点击刷新时增长，展开、输入、blur、保存和空闲等待不增长。

### 会话创建与幂等

- [ ] 扫描、刷新、blur、状态轮询和重启不会创建会话。
- [ ] 输入已有名称只绑定，不创建。
- [ ] 输入不存在名称，在保存/应用时只创建一次。
- [ ] 两个并发 create 请求只产生一个会话并返回同一 ID。
- [ ] create 已返回但列表尚未刷新时，立即重试仍返回同一 ID。
- [ ] create 超时且结果未知时先重查，不盲目再创建。
- [ ] Manager/Gateway 重启后使用已持久化 ID，不再次创建。

### 投递与结果

- [ ] 同一会话连续投递两次，不创建新会话。
- [ ] 大量无关会话时，已绑定投递使用精确 ID，记录原生查询、发送次数和总耗时。
- [ ] 发送前取消与接受后断连分别覆盖，按原 ID 恢复时只产生一次真实发送。
- [ ] active turn 使用 steer/queue 或明确 busy，不并发 start。
- [ ] 重复 deliveryId 不产生重复 turn。
- [ ] 目标端真实显示消息、状态和结果。
- [ ] 结果未知与明确失败可以区分。

### Owner、工具与权限

- [ ] 真实消息由声明的唯一 owner 执行。
- [ ] 目标 owner 未加载时可行动失败，无执行 fallback。
- [ ] 工具来自实际 turn owner；缺失时不靠 prompt 假装存在。
- [ ] cwd 冲突、审批拒绝和越权路径 fail closed。
- [ ] RabiRoute 与 Agent 可以分别冷启动和退出。

### 部署与升级

- [ ] 前后端构建标识一致。
- [ ] 安装保留本机私有 route，不覆盖 token 和日志。
- [ ] 旧配置迁移后只走规范入口。
- [ ] 新版本真实环境烟测通过后才标 `verified`。

## 10. 新 Agent 接入文档模板

每个 Agent adapter 至少记录：

1. 产品形态：Desktop owner、独立 Runtime、CLI、服务、远程 bridge 或人工接力。
2. 用户可观察合同。
3. Host、Runtime、Transport、Session、Turn、Tool 的 owner 表。
4. 唯一真实消息路径。
5. 能力声明和 maturity。
6. 安装、认证、项目和会话发现方式。
7. 会话 resolver、创建提交点和幂等键。
8. start/steer/queue/cancel/result 合同。
9. 错误分类与诊断入口。
10. 安全、隐私、权限和外部动作边界。
11. 真实烟测证据和未完成能力。
12. 升级、回滚和版本敏感点。

## 11. 红线

以下任一项存在时，不应标记为标准可用 Agent 端：

- 用户或 AI 需要手填 UUID、内部端口或私有数据库字段。
- 页面加载、扫描、刷新、blur 或重启会创建会话。
- 同一名称因并发或索引延迟重复创建。
- 只能看到前 N 条会话却没有分页/搜索。
- 未按精确名称、workspace 和 `updatedAt` 合同验证，就静默切换会话、另一 Runtime 或另一设备。
- 真实消息可能由两条路径执行。
- 会话可读但目标 UI、工具和实时状态不属于同一个 owner。
- 失败时自动扩大 sandbox、网络或系统权限。
- Adapter 修改用户级环境变量，使外部 Agent 依赖 RabiRoute 启动。
- `connected: true` 掩盖认证、会话、owner、turn 和结果的真实状态。
- mock、构建或数据库记录被当成真实端到端成功。

## 12. 与现有文档的关系

- 本文定义“标准 Agent 端应该达到什么”。
- [Agent 端接入：历史问题、正确边界与验证手册](agent-adapter-integration-lessons.md) 解释为什么形成这些标准。
- [Agent 需要关注的 Rabi 接口](rabi-agent-interfaces.md) 定义 RabiRoute 暴露给 Agent 的具体接口。
- [代码架构](code-architecture.md) 说明实现应放在哪一层。
- [配置与接入](configuration.md) 说明用户如何配置现有 adapter。
- `skills/create-rabiroute-agent-adapter/SKILL.md` 把本文转换成新增/改造 Agent 端时的执行工作流。
