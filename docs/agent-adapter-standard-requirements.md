<!-- docs-language-switch -->
<div align="center">
<a href="./agent-adapter-standard-requirements_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# RabiRoute Agent 端接入规范

接入前确认原生 Agent 在哪里接收消息、由哪个会话或服务实例执行，以及用户从哪里看到接收、执行和结果。桌面会话、CLI、服务、设备和手动跳转按各自真实能力提供入口。新增或改造按 [Agent 适配器开发流程](../skills/create-rabiroute-agent-adapter/SKILL.md) 执行。

## 归属、配置与发布

| 负责方 | 合同 |
| --- | --- |
| RabiRoute 宿主 | 持有 Route、工作区约束、来源与目标授权、会话创建预留、共享业务状态和投递账本。按当前活动的插件能力分发。数据和策略继续由原拥有者维护。 |
| Agent 插件 | 持有本端协议、身份解析、扫描、原生操作、回执解读、专用配置与 UI。平台差异留在本包，公共接口复用正式 SDK。 |
| 原生 Agent 或服务 | 持有本端会话、实际执行、模型、工具、权限、审批和事件流。有桌面实时可见承诺时，实际桌面任务 owner 必须执行本轮。 |

在 `src/plugins/<稳定包 ID>/` 维护实现。`rabi.plugin.json` 声明插件身份、版本及适用的 Manager、Gateway、Web 入口；`agent-adapter.json` 声明端类型、显示名、传输、成熟度、能力和会话字段映射。包拥有 Route 字段时用 `route-config.json` 声明归属、映射与兼容读法。用实际平台名展示，保持公开名称、持久化 ID 和包版本各自稳定。

通过 SDK 注册原生 provider、按需声明 worker 和 Web renderer。Manager、Gateway 和 Web 分别核对实际发布。插件升级沿用实例 ID 和已有配置，停止接收新请求后处理已受理请求并释放资源。外部软件的启动和退出继续由其自身管理。由本包启动的 CLI 子进程和 worker 由本包清理。独占资源须等原实例退出，独立初始化需要实测依据。 [宿主边界](host-plugin-boundaries.md#agent-会话与桌面连接器) · [插件生命周期](plugin-publication-lifecycle.md) · [单包构建](plugin-source-layout.md#版本与构建)

## 添加 Agent 端与主控 Agent 配置

- 在「Agent 服务 → Agent端列表」按电脑查看和搜索 Agent 端。只有该电脑已启用对应适配器，且有本机程序入口或原生服务的安装证据，才显示该端。旧绑定、历史会话和 Hook 不作为安装证据。电脑离线或无法核实时保留电脑及提示，不列出未经确认的端。已安装不代表已登录或已就绪；打开支持检查的端设置时会自动检查。要了解支持哪些端，请打开公共标签栏的「Agent 能力支持列表」。
- 执行节点只在当前连接上报告已激活插件及本机启动入口均可核实的端，保留原节点和端 ID。旧版、断线或证据过期时不根据配置补出行。列表不会为了检查而启动执行插件。节点尚未提供的接入检查会单独提示。
- Hook、MCP 和额度统计分开检查。没有近期额度结果时显示「未探测」，不通过会话用量推算余额。只有本机原端确认缺项且可安全创建时才提供「一键补齐」。例如 Copilot CLI 已有用户配置文件时不会覆盖它；需要批准或重启时，请在原客户端完成。
- 在角色的「消息连接器」中选择「设备 → Agent 端」，选中即绑定现有端。启停或解绑只影响当前角色使用该端，不安装软件、不更改端的授权，也不移除端本身。连接设置从卡片跳转至 Agent端列表。
- 在「基础资料」选择主控 Agent 时，按该端的原生要求检查本角色已保存的绑定。已有可用配置时直接切换。缺少必需设置时自动打开「主控 Agent 配置」，保存成功后切换。关闭弹窗保留原主控 Agent。
- 原生会话和执行工作目录归使用它们的绑定保存。主控 Agent 配置仅展示该端实际需要或支持的字段。其他明确指定会话的投递、计划和任务在自己的入口选目标。添加、浏览连接和选择主控 Agent 都不创建会话或发送消息。

## 已绑定会话的投递路径

1. 在本端可见的范围内用稳定身份锁定来源设备、Agent 实例和完整原生会话 ID。名称用于显示或明确支持的查找；工作目录按原生合同校验。Codex 用完整任务 ID 定位原 Desktop 任务，Route 的执行目录可区别于任务保存的默认目录。固定工作区的端按原生归属校验。
2. 优先用精确查询或可核对且有时效的 owner 索引。已绑定 ID 的普通投递无需拉取整份会话目录。记录原生查询及执行次数，覆盖目录量大、取消、回执丢失和重试。 [精确查询案例](agent-adapter-integration-lessons.md)
3. 已绑定目标暂时不可读、离线或回执未知时，保留绑定，沿原 owner、原投递 ID 和运行阶段核对。能够确定目标失效时，按本端明确公布的恢复方式操作。选取新目标必须符合该端和用户配置的合同，禁止静默换实例、换 Runtime 或改投当前会话。
4. 同名解析、归档替换和创建是可选能力。仅在用户选择的绑定方式明确允许时，按该端的目录与消歧规则查找或创建。支持自动创建时，把解析、创建预留、实际 ID 持久化和首投做成可恢复流程；首投失败继续使用已创建的 ID，读取或浏览动作不创建会话。
5. 无会话概念的端锁定有意义的服务实例、设备或命令配置，并明确新任务还是同一目标。仅提供打开或复制操作的端按手动交接展示。

本机主控投递调用活动适配器声明的 `managedTasks.configuredSessionRecovery`。适配器通过 `binding.lookup` 核对原会话，并在已配置的本机 owner 未就绪时使用原生启动入口。只有原生接口确认归档或删除后，宿主才用稳定预留 ID 调用 `binding.recover`。适配器确认同一 owner 下的新会话已初始化后，宿主按原配置修订更新绑定，再走原投递入口。连接失败、授权失败、工作区不符和结果未知保留原绑定。同一消息已有投递记录时先核对原回执。

手机直聊在短暂等待角色知识索引后即可使用已配置的角色和原消息继续投递。索引仍在预热时，本次暂不附带可选的知识召回结果。角色、设备和授权校验始终按原路由执行。

### 回执与权限

区分已启动、已提交、完成、明确拒绝和结果未知。只有原生回执、实际目标历史或进程退出合同能支持某个阶段时，才报告该阶段。未知结果保留原投递 ID 和内容身份，通过已声明的恢复入口核对；静默重发会把一次投递变成多次。异步端按实际能力报告编号、状态和终态，手动交接只报告手动动作。

保留宿主与原生端各自的权限边界。服务认证、凭据、会话及日志由各自拥有者保护，诊断只记录定位所需的身份与脱敏错误。涉及远端时，验证设备、实例、授权版本与原会话的组合；涉及文件时按适用入口验证工作区、路径和传输限制。 [投递与回传合同](rabi-agent-interfaces.md)

## 能力、发现与界面

各 Agent 端在自己的 `agent-adapter.json` 用 `rabiEnhancements` 声明 Rabi 专属集成。条目使用稳定的 `id` 和显示用的 `label`，由 Manager 入口通过 `GET /api/plugins/catalog?host=web` 发布到本端 `agent-adapter` 注册记录的 `manifest.capabilities.rabiEnhancements`。弹窗按声明顺序显示前三个标签，更多标签可点「…」查看。标签翻译归本端 Web 模块维护。

WorkBuddy 和 Google Antigravity 用此字段声明 Hook 支持。安装状态和实际触发分别按本端操作及运行事件核对。

Agent 服务能力表读取 `GET /api/plugins/catalog?host=web` 中已启用适配器的 `agent-adapter` 注册记录。各适配器在自己的 `agent-adapter.json` 声明 `agentServices`，由其 Manager 入口随原 provider 发布到 `manifest.capabilities.agentServices`。键为 `listSessions`、`readMessageHistory`、`sendMessages`、`viewSubagents`、`usageStatistics`。仅把已接入 Agent 服务页面的功能设为 `true`。用量统计还依赖用量模块及实际采集记录。操作仍沿 [统一 Agent API](unified-agent-api.md) 路由到各自的原生拥有者。

「Agent 会话」从当前设备的活动注册发现端。会话列表和历史使用 `threads.list`、`threads.read` 和 `threads.history`，用原生会话 ID 实施读取。普通文本历史返回按会话顺序排列的 `entries`，其中包含 `sequence` 和 `record`，`record` 保存消息角色、正文及原生端提供的时间或 ID。原端从最新一页向前翻阅时返回 `direction: "older"`，使用 `nextCursor` 读取更早一页。发送同时验收 `threads.send` 和页面经 `/api/agent/webchat` 调用的 `endpoint.execute`。有原生回执编号时通过 `nativeReceiptId` 回传，保留 Rabi 投递 ID 供核对和恢复。

端侧服务自行解析上下文且无本机执行目录时，在 `sessionOperations` 声明 `workspace: "none"`。这时原端返回的项目路径只作为会话元数据，显式传入的执行路径由原端按实际支持处理。执行本地 CLI 或读取固定项目的端继续校验原会话目录。

接入原生子 Agent 目录时，`list` 请求通过完整的 `parentThreadId` 调用 `threads.members`，按原端父子关系返回结果。子会话也可按原生 ID 读取历史。只能查看的会话返回 `readOnly: true`，发送请求在原端拒绝。

- 能力从真实注册与 owner 行为取得。持久化模型见 [Agent 能力类型](../src/shared/agentAdapterCapabilities.ts)。`managedTasks.agentThreads`、计划或记忆任务、Hook、附件、回执恢复分别验证。`nativeThreadOperations` 表示原 provider 提供原生线程操作；`sessionOperations` 对应共享线程 API 的 list/read/send 合同，按声明扩展创建或回执观察。一次 HTTP 受理不能证明存在可恢复历史。
- 读取 [统一 Agent API](unified-agent-api.md) 发现、描述和调用实际业务接口。外部客户端从 Host/READY 动态发现当前 Manager 并用 `/meta` 核对身份。新增公共原生操作随本端 handler 注册 Schema、`discovery` 和参数来源。宿主 Hook 或增强只补本端内部事件、工具注入、权限执行和界面，计划、记忆与路由复用公共真源。
- 按本包实际支持提供安装、登录、项目、会话、健康及排障。扫描是有界的发现操作，聚合按端返回成功与失败。Web 优先复用对应 Route、Agent 实例与 owner 的扫描结果；首次需要、目标变化、显式刷新或分页可触发。输入、失焦、保存和定时轮询不能反复触发全量扫描，也不能顺带登录、创建会话或发送正文。
- 通用页面读取活动目录，本端按实例注册卡片和翻译。Agent 设置与角色消息连接器按各自使用的入口验收。能发现时提供可搜索选择；需要手填时说明完整 ID 或端点格式，以及实际验证范围。区分已配置、已激活、已登录、可达、可投递与未知。插件或扫描不可用时保留原配置和已选目标，给出对应恢复入口。 [WebGUI 规范](../skills/rabiroute-ui-design/SKILL.md)

## 成熟度与验收

| 声明 | 依据 |
| --- | --- |
| `stub` | 提供占位、打开或复制等手动操作。无自动投递回执。 |
| `experimental` | 已有自动化实现，尚缺适用的真实环境、目标、结果或故障恢复证据。 |
| `verified` | 对声明范围完成实际宿主和目标会话/端点验收。源码测试、模拟、目录加载与真实环境分别记录。 |

| 适用范围 | 应核对的证据 |
| --- | --- |
| 通用注册与配置 | 选中 Agent 端一步添加。选择未配置的主控 Agent 自动打开配置，已有绑定直接切换，关闭弹窗保留原主控 Agent。回读目录、实例和保存字段；验证缺包、停用及旧数据。 |
| 投递、续接 | 从实际入口验证原生目标、输入、受理或完成和原编号。用两个可区分的测试输入证明续接留在同一会话；覆盖离线、错误实例、无效 ID、超时和恢复。 |
| 会话列表或创建 | 分页、过滤、重名和路径语义；并发保存、首次投递失败和重试；读取或浏览保持只读。 |
| Desktop、Hook、权限或增强 | 验证真实 owner、可见事件和工具权限；宿主与 RabiRoute 可按各自生命周期启动；基础能力与增强分别验收。 |
| 资源或独立发布 | 验证初始化失败、停用、排空、回滚；记录运行版本、包哈希与 Web 资源，核对旧回执可查。 |

本地测试使用隔离进程、配置和测试会话。报告每项能力的证据层级、实际运行版本及待验证条件。平台专用规则沿用 [Codex Desktop 验收](codex-desktop-agent-acceptance.md)、[设备 Agent](device-agent-adapter.md) 和各插件自己的文档。
