<!-- docs-language-switch -->
<div align="center">
<a href="./configuration_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# 配置与接入

## 恢复共享目录地址

共享存储的地址变化后，通过 `GET /manager-config` 核对当前引用，再以 `POST /manager-config` 更新原 `routeDir`、`rolesDir`。目录配置入口在初始路由目录不可读时仍可使用；实际目录重新读取继续由原生命周期串行处理，不搬动角色或路由数据。

更新后重新 GET 核对保存结果，并分别核对路由目录和目标功能。请求失败或结果不明时先回读原配置，不重复提交；普通路由写入仍等待完整目录就绪，既有连接鉴权保持原样。

## 超时设置

在 WebGUI“设置 → 超时设置”中选择模块，或搜索模块和操作。填写整数毫秒并保存，留空恢复该操作原有默认值。切换模块或翻页时会保留草稿，保存会提交全部草稿。页面会重新读取保存结果；并发修改同一设置时保留草稿并提示重新加载。

每项设置标明生效阶段：新请求、下次连接或相关服务下次启动。已开始的操作使用开始时的预算。显式传入的单次操作期限、调用方取消信号和上游已剩余的总预算仍然有效；调大一个子操作不会延长已开始的上游操作。请求超时后的写入结果继续由原操作回执核对，不自动重发。

设置保存在原全局配置 `data/Config.json` 的 `timeoutOverrides` 中。缺少覆盖值时沿用各组件原来的配置、环境变量和默认值。设置目录包含已接入的调用点及插件注册的接口期限；轮询间隔、退避、防抖和数据保留时间不属于超时设置。

开发者可通过 `GET /api/rabi/timeouts` 获取 `{code,data:{overrides,catalog}}` 和强 ETag。以该 ETag 作为 `If-Match`，调用 `PATCH /api/rabi/timeouts`，正文为 `{ "overrides": { "agent.codex.catalog": 60000 } }`。这是完整覆盖表；删除键恢复默认，保留不打算修改的键。缺少版本条件返回 428，版本冲突返回 412，非法值返回 400。允许范围为 1–2147483647 毫秒。成功后再次 GET 核对；不确定结果先回读，不能盲目重放旧表覆盖新设置。更改前的完整配置快照保存在本机 `data/.runtime/timeout-settings-backups/`，其中可能含私有配置，不应公开。

远端 Agent 从已验证的 Manager 元数据同步并缓存超时快照；首次离线发现沿用缓存或默认。独立子进程通过 `RABIROUTE_TIMEOUT_OVERRIDES` 接收 JSON 快照，按目录所示在下次启动生效。高级区域的“导出独立服务设置”只复制已保存的纯数字覆盖表。独立运行的服务需要其启动配置提供同一快照，不会因另一台 PC 保存设置而自动改变。


远端 Agent 归 Agent 执行端，不再作为消息端添加；通过[远端接入](lan-rabi-agent-bootstrap.md)选择实例与 Agent。

设备接入边界已调整：手表、手环和眼镜在移动端记录系统设置，由记录系统统一投递事件。PC 独立设备入口已移除；下文旧设备协议仅作兼容维护，实施与退出条件见[移动端记录与事件边界](mobile-recording-event-boundary.md)。

> 状态：现行指南。字段和成熟度以当前配置模型、Manager API 和扫描结果为准；验收状态见[当前能力与成熟度](current-capabilities.md)。

## 插件平台

用户配置的包目录默认可以使用插件声明的 `in_process`、`isolated` 或 `declarative` 执行方式，不再按内置/树外来源增加许可。如果需要限制进程内执行，在 Manager 启动环境设置 `RABIROUTE_PLUGIN_IN_PROCESS_ROOTS`，值为包根目录路径的 JSON 数组；目录必须已在包目录中配置。`[]` 禁用全部进程内入口，显式列表只允许其中目录；清空或移除变量恢复所有已配置目录可用，下次启动时生效。拦截信息会列出实际目录、设置值与修改入口。嵌入式调用使用同一含义的 `PluginPackageCatalog` 选项 `trustedInProcessRoots`。

默认 Profile 位于 `dist/plugins/profiles/desktop.json`，默认包根目录是 `dist/plugins/packages/`。源码构建通过 `plugins/profiles/desktop.json` 和 `src/plugins/` 生成这两个目录。

树外插件通过 `RABIROUTE_PLUGIN_PROFILE` 指定唯一 Profile，通过 `RABIROUTE_PLUGIN_PACKAGE_ROOTS` 增加包根目录。Manifest 与 Profile 都必须是 schema v2；Profile 使用 `readyRequires` 和 `instances`，实例包含稳定 `id`、包名、版本、启用状态、JSON 配置、权限 `grants` 及有界的 restart/resource `policy`。任何非 v2 Schema 与 Patch 都不进入运行链。

Manager 监听当前 Profile 和全部包根目录。revision、配置、权限和依赖 revision 不变时不重新激活；变化只重载对应依赖组件。候选失败保留上一可用 generation，缺少依赖进入 `waiting_dependency`，权限不足失败关闭。

`GET /api/plugins/reconciliation` 返回活动、等待、失败和诊断状态，`POST /api/plugins/reconciliation` 立即重读。WebGUI 通过 `plugin_catalog_changed` 更新目录和 Web 模块。完整目录与插件作者入口见[插件包与热替换](plugin-bundles.md)。

### 插件入口与资源所有权

当前内置目录注册 31 个 Manager 插件。入口按 `in_process`、`isolated` 或 `declarative` 执行；`isolated` 入口不会由 Manager loader 导入顶层代码，长期子进程必须持有 process lease。`manager:core` 保留恢复、目录和基础页面贡献；可选业务入口由各插件注册。中央 HTTP 链只保留局域网鉴权、只读写门禁、插件路由分发、Manager SSE、插件目录/对账、静态资源、Host 专用关闭路径、控制路径 JSON 404，以及其他路径 WebGUI HTML 回退。业务路由必须声明稳定 `routeId`。生产 Manager 路由使用真实 `exact` 或 `prefix` matcher，`dynamic` 只保留为扩展合同。Registry 拒绝重复 `routeId`，以及 method 重叠时的 `exact/exact`、`exact/prefix` 和 `prefix/prefix` 路径冲突；`/meta`、`/manager-config` 等非 `/api` 路径同样使用显式静态声明。

表现 Contribution Catalog 发布 `page`、`navigation`、`settings-section`、`status-card`、`command`、`tray-menu`、`hotkey` 和 `theme`。WebGUI 的可信 command/renderer 注册表处理随构建发布的表现合同；Desktop 的冻结 Registry 只包含本机构建内置合同，并消费 Manager 校验过的声明式贡献。所有合同绑定 `pluginId + instanceId`，目录引用必须命中同一插件实例，跨插件引用失败关闭。`manager:desktop` 的 `settings-section` 负责系统划词、系统截图、剪贴板贴图快捷键和指向 Host 的登录启动设置；活动 command 贡献控制系统监听、目录操作和手动触发，不能贡献应用 lifecycle。目录不可用或刷新失败时撤销旧贡献，只保留 Host 绑定的 WebGUI 入口。

WebGUI 的可信页面扩展在前端构建时调用 `registerTrustedWebPage()`，注册 `routeId`、`rendererId`、异步组件 loader、页面路径和允许的导航位置/图标。插件目录只能引用已经注册的合同，不能提供远程模块 URL 或任意脚本。

Desktop 不加载第三方 Python entry point。第三方可执行逻辑使用 Manager 插件的 `isolated` 模式；Desktop/Web 扩展只使用 `declarative` 资源和宿主已经发布的 renderer/command 合同，不能把代码注入 Qt 进程。
Manager 根 Fiber 持有三个共享读取 Worker Pool 与 `CoalescingMessageProcessingBoardPersistence`。停止时持久化服务拒绝新写入、清理 timer、flush 并等待活动 Worker；读取池取消排队和共享请求、终止活动与空闲 Worker，并等待子进程退出。任一停止失败时仍继续清理其余资源，最后返回第一个错误。停止完成后可以重新启动。

所有使用 `ManagerPluginRequestTracker` 的路由都执行同一停用顺序：先撤销路由，再拒绝新请求，然后等待已接收响应触发 `finish` 或 `close`。同步和异步 handler 都纳入统计。默认 drain 截止时间为 30 秒；超时后销毁仍未结束的响应，再继续释放插件资源。

| 实例 | 拥有的入口或资源 | 停用行为 |
| --- | --- | --- |
| `manager:diagnostics` | `GET /meta`、`GET /api/gateways`，以及 WebGUI“日志诊断”页面和导航 | 撤销诊断入口并 drain 已接收请求；只读取其他插件状态，不启动或恢复已停用插件 |
| `manager:desktop` | `/api/desktop/settings`、`/open-config-file`，以及 Desktop/WebGUI 的桌面设置、命令、托盘和快捷键声明贡献 | 撤销入口并 drain 请求；不启动、关闭或监督 Manager/托盘 |
| `manager:desktop-pet` | `/api/desktop-pet/` 下的桌宠资源包、绑定、设置和素材读取入口 | 撤销桌宠入口并 drain 已接收请求；桌面端空闲调度由本机控制器停止 |
| `manager:yeyu-gamer` | 固定 loopback 的 YeYu Gamer health/meta/snapshot/capabilities 读取，以及 plan-only work item 创建 | 撤销入口并 drain 请求；不 claim 工作项、不申请能力，也不启动游戏 |
| `manager:gateway-runtime` | Gateway 配置、启停、重启、删除、手动触发、Agent 投递测试、回放、网络选项和重载入口；Gateway、投递测试与手动触发子进程 | 撤销入口并 drain 请求，停止本实例的手动触发进程，再停止并等待 Gateway 进程树退出 |
| `manager:agent-adapter-catalog` | Agent Adapter 目录与 `/api/scan/agents`、`/api/scan/agents/dsh`、`/api/scan/agents/grokBot` 扫描入口；受控扫描 Worker Pool | 撤销入口、取消排队或活动扫描，并停止 Worker 进程树 |
| `manager:agent-thread-control` | Agent 任务创建、查询和绑定入口 | 撤销入口并 drain 请求；任务和业务记录继续由稳定业务模块拥有 |
| `manager:agent-communication` | Agent 请求、发送、回执和追踪入口 | 撤销入口并 drain 请求；继续复用 Outbox、审批、回执和消息处理业务模块 |
| `manager:remote-agent` | Remote Agent 扫描、连接、任务和事件入口；活动 WebSocket 与 Hub 回调 | 撤销入口并 drain 请求；未完成任务改为 `interrupted`，关闭 WebSocket 并等待已开始的回调结束 |
| `manager:napcat-control` | NapCat 修复、健康检查、三种登录方式、OneBot 配置、绑定、启动、重启和删除入口 | 停止接收并 drain 请求，停止 supervisor，然后只停止本插件明确启动且仍归它所有的实例；端口扫描发现或由外部程序启动的实例不归本插件所有 |
| `manager:napcat-supervisor` | Manager 自动启动后的 NapCat 登录检查队列 | 取消剩余账号队列，等待当前检查结束，并忽略停用后的旧完成回调 |
| `manager:rabilink-relay` | RabiLink Relay Runtime 与通用 peer LAN listener（`PeerLanServer`），保留远端访问、RPC 和 tunnel | 停止 Relay、peer listener 和活动回调，不删除角色或历史数据 |
| `manager:memory-consolidation` | 记忆整理调度器和本实例启动的一次性进程 | 停止调度器、终止进程并等待当前整理结束 |
| `manager:message-processing-automation` | Agent 回复提醒、计划订阅和知识回调提醒 | 取消订阅和计时器，阻止旧回调重新排程，并等待已开始的投递 |
| `manager:plan-feedback-delivery` | 计划反馈恢复扫描、投递和重试计时器 | 拒绝新投递，清除重试计时器，并等待当前扫描和投递结束 |

`manager:performance` 每次激活都会创建新的 `PerformanceApi` 和 HTTP handler；停用时取消性能样本订阅、结束 SSE，再停止监控服务。重新激活不会复用已关闭的 API 实例。

## OpenAI / Codex 术语边界

RabiRoute 配置把 provider、agent、transport、host 和 model 分开表达，避免桌面产品名称变化再次污染运行时配置：

| 概念 | 当前含义 | 是否写进 adapter id |
| --- | --- | --- |
| provider | OpenAI 提供的账号、服务和模型能力 | 否 |
| agent / runtime | Desktop 管理的 Codex 负责任务、turn、工具调用和执行 | 是，稳定 id 为 `codex` |
| transport | Codex Desktop IPC | 否，由 `codex` adapter 管理 |
| host / owner | Codex/ChatGPT Desktop，拥有用户可见任务和实际轮次 | 否，但它是 Codex 投递的必需依赖 |
| model | 目标 Desktop 任务实际选择的模型 | 否 |

Codex 已并入新的 ChatGPT desktop，但 Codex 仍是 Agent 和 runtime 的名称。不要把 adapter 改名为 `chatgpt`。RabiRoute 的正式投递协议是 Desktop IPC；app-server 只保留短生命周期元数据用途，不进入真实消息主链。

## 运行时文件

运行期配置现在按文件夹拆在 `data/route` 和 `data/roles`：

- `data/route/<配置名>/adapterConfig.json`：消息端、端口、Agent 端、工作目录、指向角色。
- `data/roles/<角色名>/persona.md`：角色正文。
- `data/roles/<角色名>/personaConfig.json`：角色自动化规则、语音唤醒关键词和各消息端最近上下文额度。一个角色可以服务多个路由配置。

如果运行期 data 不存在，manager 会优先复制整包 `examples/data`，让默认 Rabi 路由与 RabiLink 主动智能模板一起落地。只有 `main` 默认启用；其他接入均以禁用模板出现，填写凭据、工作目录并检查端口后再逐条启用。`examples/data` 不是运行依赖；缺少 examples 时，manager 也能创建最小 QQ / NapCat 到 Codex 配置。RabiLink 模板不包含 Relay 地址或 token，仍需在“设备互联 → 配置”中显式配置并开启连接。

## 代表性 Route 配置

```json
{
  "enabled": true,
  "messageAdapters": [
    "napcat"
  ],
  "messageAdapterPolicies": {
    "napcat": {
      "inputEnabled": true,
      "outputEnabled": true,
      "supportedOutputs": [
        "text",
        "image",
        "voice",
        "file"
      ],
      "messageGrouping": {
        "settleSeconds": 6,
        "incompleteSettleSeconds": 12,
        "maxWaitSeconds": 20
      }
    }
  },
  "gatewayPort": 8789,
  "napcatHttpUrl": "http://127.0.0.1:3000",
  "codexThreadName": "QQ 消息监听",
  "codexCwd": "C:/Path/To/Your/Project",
  "codexPlanAssistantEnabled": false,
  "codexPlanAssistantModel": "gpt-5.6-terra",
  "codexPlanAssistantSessions": [],
  "codexMemoryConsolidationAgentEnabled": false,
  "codexMemoryConsolidationAgentModel": "gpt-5.6-terra",
  "codexHooks": {
    "sessionContextEnabled": true,
    "reasoningContextEnabled": true,
    "planTaskCompletionEnabled": true
  },
  "agentModel": "gpt-5.6-terra",
  "agentReasoningEffort": "high",
  "dshModelProvider": "deepseek-official",
  "dshModel": "deepseek-v4-pro",
  "dshReasoningEffort": "max",
  "agentAdapters": [
    "codex"
  ],
  "primaryAgentAdapter": "codex",
  "messageProcessingAgents": {
    "codex": {
      "enabled": true,
      "model": "gpt-5.6-luna",
      "reasoningEffort": "medium",
      "maxAgents": 1
    }
  },
  "heartbeatSkipWhenAgentBusy": true,
  "dataDir": "./data/route/main",
  "rolesDir": "./data/roles",
  "configName": "main",
  "agentRoleId": "Rabi",
  "agentRoleFile": "persona.md"
}
```

## 核心字段

- `messageAdapters`：可配置消息入口列表。支持 `napcat`、`remoteAgent`、`speech`、`webhook`、`fennenote`、`xiaoai`、`rabilink`、`wearable`、`wecom`、`weixin`、`feishu`；旧配置中的 `rolePanel` 仍兼容，但 WebGUI 不再把它显示为可配置消息端，因为角色面板消息由 Manager 默认提供，Gateway 子进程不另开 listener。
- 定时任务由“自动化”中的规则直接驱动，不需要 `heartbeat` 消息连接器。该内部标识仍用于调度与历史记录，旧连接器开关会迁移到原任务的启用状态和来源路由范围。

- `messageAdapterPolicies`：每个消息端的管道级权限。`inputEnabled` 控制是否接收，`outputEnabled` 控制是否允许出站。QQ、微信、飞书、企业微信、角色面板和 RabiLink 文字聊天默认使用消息组，不提供关闭开关；可用 `messageGrouping` 的三个秒数调整普通停顿、疑似半句话停顿和最长等待，默认 `6 / 12 / 20` 秒。ASR / 语音转写、heartbeat、命令、审批、健康告警和结构化事件照常直接投递，不进入这段等待。只有 Codex Agent 同时开启消息处理模式时，聊天消息才交给消息处理 Agent；否则保持原有逐条路由。
- `supportedOutputs`：这个消息端允许发送的消息类型。NapCat/OneBot 当前支持 `text`、`image`、`voice`、`file`；旧的纯文本 `text/message/content` 请求仍兼容。QQ 群本地文件使用 `upload_group_file`，不是把大文件伪装成普通文本或普通消息段。
- 本地文件发送：不设目录白名单，无需配置目录许可；发送时核对真实路径、存在性、普通文件类型和可读性。
- `messageAdapterPolicies.napcat.textConfirmationThreshold`：单条 QQ 正文超过多少字时提示 Agent 再次确认，默认 `0` 关闭；可在 NapCat 的“长消息确认”中设置。数字、英文、标点与正文内空格计入，引用与 @ 控制标记不计入。超限检查在 Outbox 前返回，提示先精简；一条说不清就按完整意思分条，每条独立检查和发送。确需保留单条原文时带原编号和接口返回的确认凭据再次调用。详见[长消息确认接口](rabi-agent-interfaces.md#napcat-长消息确认)。
- `messageAdapterPolicies.napcat.readableGroupFileIds`：可选的 QQ 群文件元数据读取限制。未设置时，本机与已启用且鉴权的远端 Agent 默认可查询；显式数组仅允许所列精确群号，`[]` 拒绝全部。保存配置不自动填入空数组；移除该字段恢复默认。调用仍须精确 Route 和唯一启用的 NapCat 实例，账号能访问哪些群由 QQ 决定。只读取当前目录元数据，不下载、递归或修改 QQ。响应中的 `completenessUnknown` 与 `potentiallyTruncated` 表示无法证明群文件已查全。
- `gatewayPort`：NapCat WebSocket Client 连接的端口。
- `napcatInstances`：一条 Route 可以绑定多个 NapCat 实例，因此同一条消息端策略、日志和 Agent 里可以同时登录多个 QQ 账号。每个实例用唯一的 `id` 区分，并各自拥有独立的 OneBot HTTP 地址、RabiRoute WS 端口、NapCat 工作目录和登录状态；重复的实例标识会在保存时被拒绝。RabiRoute 在消息端卡片里为每个账号单独显示状态和登录控制；新增账号只追加实例，不会顶掉已登录的账号。多个 Route 仍可明确共用同一个 NapCat 和 HTTP 地址；自动端口分配只处理 RabiRoute 自己监听的端口，不会把已经配置的 NapCat 地址改到一个未启动的端口。
- `data/endpoints/napcat/instances.json`：Manager 级的 NapCat 账号池，一个 QQ 账号的连接事实（OneBot/WebUI 地址、凭据、启动命令、工作目录、绑定 QQ 号）只在这里权威保存一次，先登录后绑定，和消息端绑定、角色都无关。Route 的 `napcatInstances` 仍保存每个账号的完整镜像和归属路由的字段（启用、自动登录、RabiRoute WS 端口），所以进程记录、端口修复和旧版本读取都不依赖池；读取时以池为准，同一账号被一处修改后所有绑定它的 Route 都会生效。启动时会把仍写在 Route 里的账号补齐进池（`ensure` 只在缺号时插入，不覆盖已有条目）。该文件在 `data/` 下，不进入版本库；卡片上的「账号列表」接口只返回不含凭据的投影。
- `napcatHttpUrl`：RabiRoute 调用的 OneBot HTTP 服务地址，取自当前实例；无或零个启用实例时才回退到 Route 级字段。
- `webhookPort`：Webhook 监听端口。未配置时回退到 `gatewayPort`。
- `webhookPath`：Webhook 入口路径，默认 `/webhook`。
- `rabiLinkWebhookPort` / `rabiLinkWebhookPath`：RabiLink 本地兼容入口端口和路径，默认路径 `/rabilink`。局域网脚本或手工调试可直接 POST 到这里；正式 AIUI 链路由电脑端 RabiLink worker 直连公网 Relay，接收 observation 输入并消费独立的主动下行队列。
- `data/Config.json` 里的 `rabiGuid`：这台 Rabi PC 的稳定身份。服务器远程 WebGUI 使用 `/manage/<账号>/<RabiGUID>/` 定位 PC；旧 `/webgui` 子路径只作兼容。显示名和 `deviceId` 只用于展示、兼容和任务领取。
- `data/Config.json` 里的 `rabiLinkRelay`：这台 Rabi PC 的全局 Relay 连接配置，包含全局开关 `enabled`，以及 `url`、`token`、`deviceId`、`replyIdleTimeoutMs`。应用 token 在服务器 Relay WebGUI `/manage` 里创建；开启全局开关后，Manager 会常驻订阅 `/api/rabilink/events`，收到事件后即时领取远程 WebGUI、语音或任务，不依赖任何单条路由启动；同时订阅本机 Manager `/api/events`，把非 `ready` 事件转发到 Relay 的远程 WebGUI SSE。远程附件、下载和媒体 Range 仍走同一个受限 WebGUI 请求通道。旧配置中的 `claimWaitMs` 只为 Schema 兼容保留，不再控制轮询。服务器应用自身仍可禁用，PC 开关与服务器应用必须同时启用才会接收输入和发布下行消息。
- `data/Config.json` 里的 `webguiLan`：本机 Manager 的局域网 WebGUI 开关与访问密钥。首次启动默认 `enabled=true`，自动生成并保存 32 字节随机访问密钥，监听 `0.0.0.0`，端口由操作系统分配。配置中的 `enabled=false` 在重启后让 Manager 只监听 `127.0.0.1`。局域网 URL 使用 `http://<本机局域网IP>:<当前-manager-port>/#/overview?webgui_token=<密钥>`。浏览器只在当前会话保存密钥，并从地址栏移除。轮换密钥后旧链接立即失效。
- 旧版 `adapterConfig.json` 里的 `rabiLinkRelayEnabled` / `rabiLinkRelayUrl` / `rabiLinkRelayToken` / `rabiLinkRelayDeviceId` 仍兼容读取；新配置应放在全局 `data/Config.json`，路由消息端只保存监听端口、路径和是否启用。
- `routeVariables.rabilinkAutoReview` / `rabilinkContinuousReflection`：分别控制新 observation 的空闲审阅和无新输入时的周期反思。配套的 `rabilinkReviewIntervalMs`、`rabilinkReviewSettleMs`、`rabilinkReflectionIntervalMinutes`、`rabilinkConversationSplitAfterHours` 控制检查频率、输入稳定窗口、反思间隔和会话切分。`rabilinkRecordFirstSources` 是可选的逗号分隔消息源白名单，例如 `fennenote`；把对应消息端放在承载 `RabiActive` 的同一条 Route 后，命中的 FenneNote/Webhook 转写只进入同一 RabiLink 账本和审阅器，不逐句直接投递 Agent。该列表默认留空，持续录音源必须显式启用；不要让另一条直投 Route 同时消费同一个 webhook。可直接参考 `examples/data/route/RabiLink/` 与 `examples/data/roles/RabiActive/`；示例不包含 Relay 地址或 token。
- `routeVariables.rabilinkReflectionModel` / `rabilinkReflectionReasoningEffort`：仅覆盖 RabiLink 定期复盘（心跳）的新 Codex 轮次。模型留空时沿用 Route 主角色设置；显式选择模型时，未填写的推理强度沿用该模型默认值，不继承主角色另一模型的档位。新 observation 的自动审阅、手动复盘和普通消息仍使用主角色设置。通过 Route 变量保存，按 Route 配置激活结果核对生效。
- `wecomBotId` / `wecomBotSecret` / `wecomWsUrl`：企业微信智能机器人 WebSocket 长连接配置。`wecomWsUrl` 可选；公开示例只能使用占位值，真实 secret 建议走 `WECOM_BOT_ID` / `WECOM_BOT_SECRET` / `WECOM_WS_URL` 环境变量。
- `weixinBaseUrl` / `weixinBotType`：个人微信 OpenClaw/iLink 实验原型配置；默认分别为 `https://ilinkai.weixin.qq.com` 和 `3`，也可用 `WEIXIN_BASE_URL` / `WEIXIN_BOT_TYPE` 覆盖。扫码得到的 token、同步游标、账号标识和会话 context token 只以受保护密文保存在运行期 `data/`，不得写入公开配置、示例或日志。
- `feishuAppId` / `feishuAppSecret` / `feishuVerificationToken` / `feishuEncryptKey`：飞书企业自建应用的独立凭据。`feishuWebhookPort` / `feishuWebhookPath` 配置本机回调；只有平台侧 HTTPS 回调和 `im.message.receive_v1` 已完成配置后，才设置 `feishuEventSubscriptionEnabled: true`。群机器人 Webhook 不能替代这些字段；详见 [飞书独立消息端接入](feishu-integration.md)。
- `napcatHttpUrl`：OneBot HTTP API 地址。
- `agentAdapters`：Agent 端适配器列表。当前目录包含 `codex`、`copilotCli`、`marvis`、`astrbot`、`dsh`、`workbuddy`、`antigravity`、`deviceAgent` 和 `grokBot`；能力与成熟度以当前 adapter manifest 和扫描结果为准，Grok Bot 保持实验状态。
- `dshSessionId` / `dshSessionName` / `dshCwd` / `dshBaseUrl`：DeepSeek Harness主角色绑定。WebGUI 按“API 地址 → 工作目录 → 会话”扫描并选择；地址留空时从本机 `DSH_HOME` 的 web profile 和 `logs/web-host.stdout.log` 的 `dsh web:` 横幅自动发现当前 loopback 地址，不再把文档默认端口 `3080` 当成“未安装”。也可输入新名称，保存时按名称和工作目录查找，零匹配才幂等创建。创建前先通过 DSH `workspace.create` 注册或复用该工作目录，再把返回的 `workspaceId` 传给 `session.create`；RabiRoute 创建的主角色、消息处理、计划秘书和记忆整理会话会直接进入对应工作空间分组。选择或创建后保存完整 `session-<uuid>`、名称和工作目录；“自动初始化会话”先保存绑定，再向同一 DSH owner 投递角色、计划、记忆和必读项。真实消息通过 `POST /api/session.prompt` queue 模式续投，失败时不改投 Codex。DSH“设置 → 我的插件”需要启用 `RabiRoute Agent`；该插件提供线程桥、外发、计划、消息处理、记忆和 Agent 间通信工具。WebGUI 的 DSH 刷新和会话分页使用独立的 `GET /api/scan/agents/dsh`，不等待 Codex、Copilot CLI、AstrBot 或 Marvis 的通用扫描。匿名测试路由已通过连续投递、Manager/DSH 重启读回、计划秘书、消息处理、独立记忆整理、`required` 正式回复和无效 Endpoint 失败关闭；独立扫描还会读取 `RabiRoute Agent` 的运行状态、版本、Manager 地址、通信约束和三个模型工具，缺失、未激活或版本不匹配时给出更新并重启 DSH 的修复提示。适配器仍标为实验，等待发布包和全新环境回归。
- `dshModelProvider` / `dshModel` / `dshReasoningEffort`：可选的 DSH 主角色模型设置。WebGUI 在 DSH 可用时通过 `llm.models` 读取提供方、模型和推理强度；读取失败时仍可按 `provider/model` 手动输入。配置非空时，Gateway 在主角色下一次消息投递前先读取 `session.models`，仅在当前选择不一致时调用 `session.selectModel`，随后再调用 `session.prompt`。留空则沿用 DSH 绑定会话自己的当前设置。
- `primaryAgentAdapter`：当前 Route 的主控 Agent，必须是 `agentAdapters` 中的一项。消息命中规则后只投递给主控，不会广播给列表里的其他 Agent。旧配置没有该字段时使用列表第一项；删除主控后自动改用仍存在的第一项。
- Agent 端先使用基础能力层描述安装、认证、项目、会话和投递，再按真实支持情况声明托管任务扩展。Codex 与 DSH 都声明“消息处理 Agent 模式”“独立记忆整理 Agent”“计划协助会话”和“Hook 管理”；这些设置只归当前主 Agent，切换主 Agent 时会过滤另一端的辅助会话绑定。DSH 通过 `RabiRoute Agent` 插件提供对应工具；其它 Agent 端仍按各自真实能力显示。
- `messageProcessingAgents.codex` / `messageProcessingAgents.dsh`：当前主 Agent 的消息处理 Agent 调度资格、任务数量上限和运行参数。只有与 `primaryAgentAdapter` 相同的条目生效；Codex 使用独立模型与推理强度，DSH 会话沿用 DSH 端配置的模型。默认关闭；开启后，聊天消息形成消息组并按不同话题复用或动态创建消息处理会话，ASR 和结构化事件照常直接投递。Agent 列表、上限截取和实际投递共用同一套权重顺序：依次考虑引用的 Agent 外发消息、原消息组、消息端、会话、说话人和最近使用时间，同分时才使用固定序号。`maxAgents` 可选，范围 `1–32`；未设置时默认为 `1`，达到上限后继续复用唯一消息处理会话。降低上限只解除超额会话与当前 Route 的消息处理池关联，不删除 owner 会话。消息端、计划回调、记忆回调和 Agent 待回复继续使用当前主 Agent 端，不会失败后切换到另一端。 Codex 新建或改名消息处理任务时，名称前缀取 Desktop 侧栏显示的 `Name`；不会使用状态库中的原始 `name`。
- 关闭 `messageProcessingAgents.codex.enabled` 后，普通聊天恢复逐条投递给主角色；已关联消息组产生的计划进展通知、知识回调提醒和 Agent 间待回复也迁移到当前 Route 的主角色任务。旧消息处理任务和审计记录保留，但不会再因这些后续工作自动打开。
- 开启 `messageProcessingAgents.codex.enabled` 后，同一设置区域会显示消息处理看板。看板不是另一套统计：它读取 Manager 保存的消息发送需求，明确区分必须回复、由 Agent 判断、已转交、等待发送、等待审批、已发送、不需要回复和发送失败。直接 @、直接回复和私聊默认必须处理；普通群消息允许 Agent 主动参与讨论，也允许提交有原因的“不回复”。计划与来源消息完成结构化关联后，统一计划写入函数会在进展变化时生成通知需求，并复用原消息处理任务把结果发回来源群或私聊。看板通过 Manager 事件刷新，不定时扫描聊天或计划目录。
- `codexThreadId` / `codexThreadName` / `codexCwd`：下拉显示 Desktop 任务的名称和最后时间，内部保存完整任务 ID、可见名称和投递目录。有效的未归档 ID 是稳定身份；任务保存的默认 cwd 可以不同，下一轮使用当前配置的 `codexCwd`。保存 ID 指向已归档任务时先复用同目录唯一最新的未归档同名任务，没有候选才要求恢复/重选，且绝不自动创建替代任务。用户明确输入新名称时前端会清空旧 ID，后端才按名称 + 目录完整查找。只有 RabiRoute 自己按稳定名称动态建立的消息处理任务使用 app-server 状态库的名称过滤，避免首次投递扫描完整任务目录；普通会话绑定仍保留完整查找。一个或多个同名同目录候选按最后更新时间绑定唯一最新者，零匹配时幂等创建，最大时间并列时要求选择。普通 Route 保存不会解析或新建主角色任务；只有“自动初始化会话”等明确的绑定操作才会这样做，因此关闭消息处理、计划协助等设置不受项目发现状态影响。
- `codexCwd`：目标 Desktop 任务的项目目录。它用于校验已保存 ID、同名任务消歧和新建位置；选择已有任务时自动采用任务自己的目录。
- `codexMemoryConsolidationAgentEnabled`：是否把自动到点或手动发起的记忆沉淀交给独立 Codex Desktop 任务。默认关闭。关闭时仍按 72 小时自动触发，但由主角色处理；开启后任务名固定由主角色任务名派生为“`<主角色任务名> 记忆整理`”，主角色不再收到同一请求。独立任务投递失败时明确失败，不回退给主角色或备用 Runtime。
- `codexMemoryConsolidationAgentModel`：独立记忆整理 Agent 的模型，默认 `gpt-5.6-terra`。只影响该独立任务的新轮次，不改变主角色、消息处理 Agent、计划秘书或计划执行 Agent。
- `codexPlanAssistantEnabled`：是否启用当前 Route 的持久计划秘书。默认关闭；旧配置已经保存 `codexPlanAssistantSessions` 时按开启兼容读取。关闭后不再向角色提供秘书槽，也不再为这些任务自动套用秘书模型；已绑定任务仍保留，重新开启后继续复用。WebGUI 保存 Route 会等待 Manager 的路由目录事务完成并保留同一幂等键；短暂不可用时可安全重试同一项修改。
- `codexPlanAssistantModel`：Manager 为当前 Route 的全部计划秘书统一选择的模型，默认 `gpt-5.6-terra`。WebGUI 只编辑这一处；秘书任务数组不再分别保存模型。旧配置若只在秘书条目里保存模型，读取时迁移为统一值，之后按统一配置运行和保存。调用方明确指定某一轮模型时仍尊重该选择。
- `codexPlanAssistantSessions`：当前 Route 精确绑定的持久计划管理秘书列表，只保存完整任务 ID、可见名称、workspace、槽位序号和初始化时间。该列表与启用开关、统一模型分开保存，关闭秘书或修改模型都不会删除绑定。1 个时命名为“`<主会话显示 Name> 协助处理计划`”；多个时命名为“`<主会话显示 Name> 协助处理计划1`”“…计划2”。从 1 个扩容时会把原任务改名为“…计划1”；创建或改名时从 Desktop 侧栏显示的 `Name` 取前缀，不使用状态库中的原始 `name`；缩容只从 Route 解绑多余任务，不删除 Desktop 任务。Manager 在计划的独立 `secretaryBinding` 中保存当前负责秘书；业务 `taskBinding` 始终只指向执行任务。秘书负责计划/记忆、业务任务查重与续投，禁止执行调查、实现、测试或修改业务文件。该多任务能力尚未完成真实 Desktop 纵向验收，当前按实验能力展示。
- `codexHooks.sessionContextEnabled`：默认 `true`。控制 `SessionStart` / `UserPromptSubmit`；打开、恢复、清空或压缩 Codex 任务，以及用户提交新消息时触发。
- `codexHooks.reasoningContextEnabled`：默认 `true`。控制 `PreToolUse` / `PostToolUse`；Codex 调用工具前后触发，只返回本轮新命中的计划、记忆或技能上下文。
- `codexHooks.planTaskCompletionEnabled`：默认 `true`。控制 `Stop` 完成提醒；绑定计划的执行任务输出本轮最终回答后触发。启用计划秘书且存在有效秘书任务时，Manager 直接投递给计划 `secretaryBinding` 指向的负责秘书，不写入主角色角色面板，也不默认唤醒主角色；未启用或没有可用秘书时才回退到原主角色链路。关闭只让 Manager 忽略或拒绝对应 Hook，不卸载或改写 Codex 插件 Hook。

- `copilotThreadName`：Copilot CLI 独立会话名。它不再复用 `codexThreadName`；旧的 Copilot-only 配置会在读取边界迁移一次并以新字段保存。
- `copilotCwd`：Copilot CLI 独立工作目录，不与 `codexCwd` 共享真源。
- `agentModel` / `agentReasoningEffort`：Manager 统一应用到当前 Route 主角色的 Codex Desktop 新轮次。模型留空时沿用目标 Desktop 任务当前设置；推理强度留空时也不覆盖 Desktop 设置。支持的推理强度为 `low`、`medium`、`high`、`xhigh`、`max`。这两个字段只控制主角色，不覆盖消息处理 Agent、计划秘书或独立计划执行 Agent 的设置。
- `automationRules[].trigger.schedule.skipWhenAgentBusy`：每条定时任务的忙时策略。`true` 在本机主 Codex 忙时跳过（远端与其他处理端正常投递），`false` 正常投递；省略时保留旧路由的 `heartbeatSkipWhenAgentBusy` 策略。脚本动作不使用 Agent 忙时策略。
- `speechPushMode`：Route 拥有的语音投递模式。`hot` 表示每段 ASR 完成后立即投递；`keyword` 表示转写仍全部记录，只在命中角色关键词时唤醒 Agent。WebGUI 中“热投递”开关的开对应 `hot`，关对应 `keyword`。
- `speechTriggerKeywords`：归角色 `personaConfig.json`，用于角色名、常用称呼和唤醒词。列表为空且 Route 关闭热投递时，ASR 只记录、永不暗中回退 `hot`。
- `automationRules`：归角色 `personaConfig.json`。每条规则先选择 `message` 或 `schedule` 触发，再选择 `deliver_agent` 或 `run_script` 动作。旧 `notificationRules` 和 heartbeat 内嵌 `schedules` 会在读取时转换，后续保存只写新结构。
- `recentMessageLimits`：归角色 `personaConfig.json`，分别配置 `napcat`、`remoteAgent`、`heartbeat`、`rolePanel`、`speech`、`fennenote`、`xiaoai`、`rabilink`、`wearable`、`webhook`、`wecom`、`weixin` 的自动注入条数。每项 `0–200`，未设置时默认 `12`；`0` 不删记录，只关自动注入。旧 `recentMessageLimit` 和显式分端值继续生效。
- `contextInjection`：归角色 `personaConfig.json`。默认 `{"mode":"focused","relevantKnowledgeLimit":3,"personaMaxChars":1600}`，只放高相关知识摘要和精简角色工作集；`mode=legacy` 可回滚到旧的全量活动索引。数值范围分别为 `1–12` 和 `800–6000`。
- `dataDir`：路由级协议记录、投递记录和心跳记录目录。角色级双向会话真源另位于 `data/roles/<RoleId>/conversation/`。
- `rolesDir`：角色目录，只放 `persona.md`、成长记录、提示词等角色文件。
- `configName`：路由配置文件夹名。
- `agentRoleId`：当前路由配置指向的角色文件夹名。
- 角色自动化规则不写在 `adapterConfig.json` 里。Manager 会按 `agentRoleId` 读取对应角色的 `personaConfig.json`。

最小示例：

```json
{
  "automationRules": [
    {
      "id": "private-agent",
      "name": "私聊交给 Agent",
      "trigger": { "type": "message", "routeKinds": ["private"] },
      "action": { "type": "deliver_agent", "template": "" }
    },
    {
      "id": "daily-check",
      "name": "每天检查",
      "trigger": {
        "type": "schedule",
        "schedule": { "id": "daily-check-time", "type": "daily_time", "timeOfDay": "09:00" }
      },
      "action": { "type": "run_script", "scriptPath": "daily-check.py", "timeoutSeconds": 300 }
    }
  ]
}
```

脚本路径只能指向当前角色的 `scripts/` 目录，支持 `.cmd`、`.bat` 和 `.py`。运行时不会继承 Manager 的 token、密码和消息正文；只保留启动脚本所需的系统环境变量，并增加 Route、规则、角色目录和脚本路径标识。脚本参数按字符串数组传入，超时范围为 5–3600 秒。同一 Route 的同一规则不会重叠运行，执行记录追加到本机 `automation-executions.jsonl`。

Windows 路径在 WebUI 里写 `C:\Path\To\Project` 或 `C:/Path/To/Project`；只有手写 JSON 文件时才需要把反斜杠转义成 `\\`。

## 消息适配端

当前可用：

- `napcat`：通过 OneBot WebSocket 接收 QQ 事件，通过 OneBot HTTP 预留主动调用能力。
- `heartbeat`：定时任务的兼容运行入口。角色自动化中的定时规则在本机时间到达时由它唤醒；动作可以通知 Agent，也可以在本机权限允许时运行角色脚本。通知 Agent 时仍遵守消息处理 Agent 和 `heartbeatSkipWhenAgentBusy` 的现有行为；脚本执行结果单独记录，不会被当成 Agent 投递成功。
- `rolePanel`：Manager/托盘默认提供的内置消息能力，本地面板和经过身份校验的跨角色投递共用固定 `role_panel_message` 规则与统一投递服务；它不显示在 WebGUI 的可配置消息端列表中，不是 Gateway 网络 listener，也不能从角色规则中删除。服务只在处理端接收后记录成功，失败记录只表示尝试。
- 计划审批不是另一个消息 adapter。Manager 在 feedback 审计记录后直接生成 `plan_feedback` 系统事件；启用计划秘书时，引导/审批正文直达业务 `taskBinding`，负责秘书同时收到控制面通知，主角色不再收到每次自动投递通知。业务绑定不完整时完整反馈优先交给负责秘书；只有未启用或没有可用秘书时才回退给主角色。该事件没有可配置最近消息额度，也不进入角色 timeline 或统一会话账本。
- `remoteAgent`：Manager 级实验入口。RabiGUI 扫描并连接远端 bridge，支持密码挑战、任务、事件和文件；Gateway 子进程只显示状态占位。
- `speech`：RabiPC / RabiSpeech 语音消息端。总开关同时控制当前 Route 的常驻录音；热投递开时每段 ASR 直接投递，关时仅命中角色关键词投递。无论是否唤醒，ASR 都保留；成功 TTS 回传与同 `sessionId` ASR 共用双向上下文。
- `wecom`：通过企业微信智能机器人 WebSocket 长连接接入企业微信群聊，写入 `wecom-messages.jsonl`，并允许 Agent 通过 RabiRoute outbox 回发到企业微信。它的群聊模板变量尽量对齐 NapCat 的 `groupId`、`userId`、`sender`、`message`、`messageId`，额外补充 `wecomReqId`、`wecomConversationId`、`wecomChatId` 等字段；详见 [企业微信接入](wecom-integration.md)。
- `weixin`：开发者级实验原型。Route 启动时先从安全存储恢复会话；WebGUI 分别显示“正在恢复、已恢复、暂时不可达但凭据保留、确实失效、从未登录”。只有确实失效或从未登录时，用户明确点击“生成登录二维码”才会访问二维码 API。网络超时、HTTP 5xx 和扫描超时不会清登录态；服务端 `-14` 或 HTTP 401/403 明确拒绝才进入需扫码状态。消息写入 `weixin-messages.jsonl`，但历史消息数量不代表当前登录。Outbox 仍只向已有 context token 的来源会话回复文本或受控文件；不能主动选择任意联系人，真实账号长期风险仍未验收。
- `feishu`：飞书独立消息端。签名/加密事件回调写入 `feishu-messages.jsonl`，按 v2 `event_id` 持久去重，并按来源 `chat_id` 隔离会话和回发文本。缺少应用凭据、Verification Token、Encrypt Key 或事件订阅确认时，监听和出站都保持关闭。
旧配置仍然兼容：`messageInputsDisabled=true` 或 `messageAdapters=["disabled"]` 会临时关闭整个路由的消息进入；`messageAdaptersDisabled` 会被视为对应 adapter 的 `inputEnabled=false`。新配置建议优先使用 `messageAdapterPolicies` 表达“接收”和“发送”两个管道级开关。

NapCat 的 QQ 密码、设备验证和验证码不属于 RabiRoute 配置。每个 Route 所绑定 NapCat 的“启动 Rabi 时自动登录”默认开启；Manager 监听成功后异步启动绑定实例、使用已有 quick login 并修复 OneBot 连接，不等待该流程完成。路由页“启动并管理登录”可随时手动执行同一流程，并在卡片内提供快速登录、密码登录和扫码登录；密码只用于一次请求，Manager 计算 MD5 后即丢弃。详见 [NapCat 无值守与登录稳定性](napcat-unattended.md)。

- `rabilink`：旧配置中的内部兼容键，界面名称为“眼镜端（经 RabiLink）”。眼镜才是消息端；RabiLink Relay 是 Manager 持有的系统内置转接服务。当前 AIUI 把最终 ASR 文本作为 `rabilink.observation` 上送；电脑端 worker 先写入角色目录下的 `rabilink-conversation.jsonl` 统一会话账本并完成上行，不逐句同步等待 Codex。审阅器在线程空闲、触摸板引导或周期反思时读取账本并唤醒或 steer 固定 Codex 线程；Agent、定时器和规划器的文本再通过 Outbox 与 Relay 独立下行。旧插件消息和本地 `/rabilink` POST 仍走兼容转发路径，并保留 `rabilink-voice-transcripts.jsonl` 调试记录。
- `wearable`：智能手表 / 手环健康消息端。它复用全局 RabiLink Relay worker 接收结构化 `wearable.health` observation，按角色写入 `wearable-health/` 时间线；普通样本不进入聊天账本，只有命中心率/睡眠规则时才以 `wearable_health_alert` 投递 Agent。手机配置、Agent 查询 API 和实验数据源见 `docs/rabilink-wearable-health.md`。
- `webhook`：接收暂时没有专用消息端的外部系统 POST 事件。FenneNote、小爱、企业微信、飞书、眼镜端这类已命名来源应使用各自专用消息端，避免日志、模板变量和回传语义混在通用 webhook 里。

如果要让 Rokid/灵珠在公网访问 RabiRoute，不应暴露本机 Manager，而是部署公网 Relay，在服务器 `/manage` 创建 RabiLink 应用，并在“设备互联 → 配置”中填写全局 Relay 地址、应用 token 和本机 PC 标识，再打开“连接服务器”开关。Manager 会立即让这台 PC 在服务器上线；新设备统一在移动端记录系统设置；已有 `rabilink` 路由仅用于旧客户端兼容。当前主链路不经过手机桥：Relay 的输入队列由电脑端 worker 领取，AIUI observation 采用 record-first；主动回复走独立的全局下行队列，不与某个输入任务的生命周期绑定。需要在服务器上配置这台 PC 时，登录后访问 `/manage/<账号>/<RabiGUID>/#/routes`，PC worker 会从 Host 状态取得当前 `managerBaseUrl` 后转发，不依赖固定本机端口。

新增平台时，优先在 `src/adapters/` 新增 adapter，并输出统一消息记录和路由事件，不要把新平台逻辑塞进 NapCat adapter。

## RabiLink 全局配置

角色数据同步已经退役，不提供重新开启同步的配置。RabiLink 连接保留远端角色访问、RPC 与 tunnel；不要为删除同步而关闭整条 Relay 连接或删除现有角色、计划、记忆及历史同步数据。通用 peer listener 使用 `PeerLanServer`、`peer_lan_status` 与 `RABILINK_PEER_LAN_PORT`，设备变更使用 `peer_changed`；它们不是旧同步服务的别名。源码接线正在校准，安装版状态须单独验收。见[退役说明](persona-data-sync.md)及[跨电脑调用](rabilink-peer-rpc.md)。

侧栏“RabiLink”提供“主页 / 远端智能体 / 配置”三个标签。在“配置”（`#/rabilink?tab=config`）查看本机实例 GUID，编辑实例名称、Relay 地址与应用 token、连接开关、高级超时、语音中转和 Agent 上传上限。原“设置”不再重复这些字段，目录、局域网访问和桌面设置仍留在原处。保存复用 `/api/rabi/identity` 与 `data/Config.json`，不新建配置副本；上传上限 `agentUploads.maxFileMiB` 为整数 `1..2048`，默认 `2048`，重启 Manager 后生效。

主页通过 Manager 保存的应用 token 读取同应用电脑的只读概览，无需重复登录；token 不返回主页浏览器或进入 URL。管理员另在新窗口 `/manage` 独立登录，不能由应用 token 提权。读取失败与空设备列表分开显示。详情见[界面与状态](user-guide/interface-and-status.md#设备互联)。

`data/Config.json` 持有本机 `rabiGuid`、全局 Relay 开关、地址、应用 token、设备身份和 LAN WebGUI 设置。它是 Manager 级配置，不属于任何单条 Route；公开示例不包含 Relay 地址或 token。

## 企业微信

`wecomBotId`、`wecomBotSecret` 和可选 `wecomWsUrl` 配置智能机器人 WebSocket。真实凭据优先使用 `WECOM_BOT_ID`、`WECOM_BOT_SECRET` 和 `WECOM_WS_URL`；详见[企业微信接入](wecom-integration.md)。

## 个人微信实验

`weixinBaseUrl` 和 `weixinBotType` 配置 OpenClaw/iLink 实验入口。登录 token、账号标识、同步游标和会话 context token 只保存在运行期 `data/`；临时网络失败不会清除已有会话，明确的凭据拒绝才会失效。

## 飞书企业应用消息端

`feishuAppId`、`feishuAppSecret`、`feishuVerificationToken` 和 `feishuEncryptKey` 配置企业应用，`feishuWebhookPort` 与 `feishuWebhookPath` 配置回调。平台 HTTPS 回调和 `im.message.receive_v1` 未确认前保持 `feishuEventSubscriptionEnabled=false`；详见[飞书消息端接入](feishu-integration.md)。

## 多路由与角色复用

每个 `data/route/<配置名>/adapterConfig.json` 是一条可启动路由。它可以有自己的消息端、端口和 Agent 工作目录：

```json
{
  "messageAdapters": ["napcat", "heartbeat"],
  "gatewayPort": 8789,
  "napcatHttpUrl": "http://127.0.0.1:3000"
}
```

多个路由配置也可以指向同一个角色：

```text
data/route/main/adapterConfig.json          -> agentRoleId: Rabi
data/route/fennenote-voice/adapterConfig.json -> agentRoleId: Rabi
data/roles/Rabi/personaConfig.json
```

多条 Route 绑定同一角色时，共用该角色根级 `personaConfig.json` 的自动化规则、语音关键词和上下文额度；Route 自己仍保留消息端、pipeline、热投递模式、处理端等运行配置。绑定角色但没有匹配外部消息规则时，外部消息只记录不投递；内置角色面板规则仍存在。显式无角色 route 会按已启用消息入口生成默认规则。

角色可在 `personaConfig.json` 绑定外发语言风格：

```json
"languageStyle": {
  "styleSkillUrl": "file:///C:/Users/Example/.codex/skills/direct-evidence-language-style"
}
```

URL 可指向 Skill 目录、`SKILL.md` 或 `references/style-data.json`。`/api/agent/send` 默认使用 `styleValidation=1`；校验失败时消息停在 Outbox 前，并返回原因。Agent 确认本次原文后，可用同一 `deliveryId` 和 `styleValidation=0` 重发。

在「角色配置 → 表达与语音 → 语言风格」可以查看已保存的目标语言和外发校验规则。风格来源属于当前角色的 Skill 时，页面还会显示该 Skill 的摘要和表达指引全文。

默认投递规则只保留当前任务必须知道的动作、边界和接口字段。完整流程说明放在文档或 Skill 中；角色模板只补充该角色、消息端或定时任务的差异。

一旦普通消息命中规则，会直接进入 Route 选定的主控 Agent。主控是 Codex 时，当前 turn 活跃则 `steer`，空闲则 `start`。不需要给每个普通消息端另配“热推送”开关。Heartbeat 的忙碌跳过和语音的热/关键词模式是两个明确例外。

具体的 route kind、`regex` 和模板写法见 [路由配置](routing-configuration.md)。

## Agent 端适配器

其他 Agent 端说明：

- `codex`：从 Desktop 左侧栏共用索引读取用户可见 `Name`，并按完整 ID 合并本地默认 cwd、归档、时间和 owner/rollout 状态；完整任务 ID 定位任务，当前配置的工作目录用于本次投递。投递时让 Desktop 加载目标任务，再通过 Desktop IPC start 或 steer，实际消息只由 Desktop owner 执行。
- `copilotCli`：通过本机 Copilot CLI 命令投递一次性 prompt，输出写入 `copilot-output.jsonl`，运行态上报给 Manager。它不会注入已有 VS Code Copilot 面板线程；如需后台调用，请确保 CLI 可执行文件在 PATH 中，或设置 `COPILOT_CLI_BIN`。
- `astrbot`：使用 `ASTRBOT_URL`、Dashboard 登录凭据和必需的 `ASTRBOT_SESSION_ID`。发送时只调用 ChatUI `POST /api/chat/send`；缺少 Session ID 时失败关闭。旧 AstrBot 插件回退与部署入口已经删除。
- `marvis`：通过本机 handoff 方式接入 Marvis 桌面端。RabiRoute 会把 prompt 写入 `marvis-prompts/`、复制到剪贴板，并优先启动/聚焦 Windows 桌面应用 `Tencent.Marvis`；由于 Marvis 当前未提供稳定公开后台 API，这个适配器不会自动点击发送。

### Grok Bot（实验）

在 Agent 列表添加 **Grok Bot**，填写可选 `grokBotBackendUrl` 和 `grokBotProfilePath`，显式扫描后从已有会话中选择。界面把扫描结果的 `ownerId/id/name` 保存为 `grokBotAgentId/grokBotSessionId/grokBotSessionName`，无需手填 UUID、本地工作目录或 token。修改输入和保存不自动扫描。

原生 HTTP 复用已有 Grok cloud owner；`GET /api/scan/agents/grokBot` 使用 `grokBotAgentId`、`grokBotProfilePath`、`grokBotBackendUrl`、`grokBotLimit`、`grokBotOffset`、`grokBotQuery` 参数进行专用扫描。当前服务只接入真实已有会话，不提供新建、改名或打开操作。账号资料只读并保护凭据，能力仅声明 `agentThreads`，成熟度为 `experimental`。

Bot 来源使用自己的完整会话 ID；公共 `threads.send` 的稳定 `deliveryId` 按真实来源作用域复用，`system` 无可核验 owner 时明确失败。完整配置、环境变量、请求及回传边界见 [Grok Bot 接入](grok-bot-agent-adapter.md)和 [Agent 接口](rabi-agent-interfaces.md)。HTTP 受理与回答完成分别确认。

### 已删除的兼容 API

- 插件对账只保留 `GET/POST /api/plugins/reconciliation`，不再提供 `POST /api/plugins/reconcile`。
- Agent 扫描使用 `/api/scan/agents`、`/api/scan/agents/dsh` 和 `/api/scan/agents/grokBot`，不再提供 `/api/agent-adapters/availability` 与 `/api/agent-adapters/dsh/availability`。
- FenneNote 播放使用 `/api/fennenote/playback`，不再提供 `/api/playback/request`。
- AstrBot 不再提供 `/api/plug/rabiroute_agent/chat`、`/api/deploy-astrbot-adapter` 或仓库内部署脚本。

## Desktop owner 要求

Codex adapter 的默认安全边界：

- Codex/ChatGPT Desktop 必须运行；RabiRoute 不负责启动或停止 Desktop Runtime。
- 目标任务未被 Desktop owner 加载时，RabiRoute 只打开 `codex://threads/<id>` 并短暂重试。
- 有效 ID 且工作目录一致时始终复用，不因标题索引滞后、Desktop 改名或 goal 完成而新建。ID 被明确清空或确实失效时，才按保存名称和规范化工作目录查找/创建。
- 无 ID 查找和下拉名称只以 Codex Desktop 左侧栏显示的 `Name` 为准。app-server `thread.name` 和 SQLite `threads.title` 都可能与侧栏不同，不能用于同名查找；任务 ID、工作目录、归档和时间从本地任务状态按完整 ID 读取；侧栏缺少 `Name` 时名称查找失败关闭。
- 项目与任务列表只在进入设置界面时自动扫描一次；之后只有点击“扫描/重新扫描”按钮才刷新。
- 主角色已有完整 ID 和工作目录时，配置页显示“定位会话”：Codex 只按完整 ID 读取并校验未归档状态，DSH 仍同时校验所属工作目录；随后打开 Codex Desktop 任务或携带 `rabiSessionId` 的 DSH Web。该动作不发送 prompt、不创建会话、不修改绑定。“自动初始化会话”只在主角色尚无完整绑定时显示，先保存并解析稳定绑定，再通过角色面板/AgentPacket 正式链路把角色资料交给同一个 owner。
- 模型、工具、文件/网络权限和审批沿用目标 Desktop 任务；RabiRoute 不伪造或覆盖。
- app-server WebSocket 与 `CODEX_APP_SERVER_WS_URL` 不进入主链，也不得由普通 adapter 配置写入用户环境。
- `codexCwd` 是主角色工作目录。消息处理 Agent、计划秘书和记忆整理 Agent 只复用同一规范化目录的任务。主角色切换目录后，旧目录的辅助绑定不再投递；消息处理任务会从持久化池移除，计划秘书和记忆整理任务会在新目录查找或创建替代任务。

默认建议使用：

```json
"agentAdapters": ["codex"],
"primaryAgentAdapter": "codex",
"codexThreadId": "<由 WebGUI 保存的任务 ID>",
"codexThreadName": "Rabi",
"codexCwd": "C:/Path/To/Your/Project",
"codexHooks": {
  "sessionContextEnabled": true,
  "reasoningContextEnabled": true,
  "planTaskCompletionEnabled": true,
  "onlyPrimaryPersonaCanSendMessages": false
}
```

使用 Copilot CLI 时：

```json
"agentAdapters": ["copilotCli"],
"copilotThreadName": "Rabi",
"copilotCwd": "C:/Path/To/Your/Project"
```

可选环境变量：

```text
COPILOT_CLI_BIN=C:/Path/To/copilot.cmd
COPILOT_CLI_ARGS=["--silent","--allow-all-tools","--no-ask-user","--prompt","{prompt}"]
COPILOT_CLI_TIMEOUT_MS=600000
COPILOT_CWD=C:/Path/To/Your/Project
COPILOT_THREAD_NAME=Rabi
```

使用 Marvis 时：

```json
"agentAdapters": ["marvis"]
```

可选环境变量：

```text
MARVIS_APP_ID=Tencent.Marvis
MARVIS_OPEN_DESKTOP_APP=1
MARVIS_URL=https://marvis.qq.com/
MARVIS_OPEN_ON_NOTIFY=1
MARVIS_COPY_TO_CLIPBOARD=1
```

如果处理端没有收到消息，优先检查：

- WebUI 中 gateway 是否运行。
- `data/route/<配置名>/agent-packets.jsonl` 是否有投递记录。
- `codexThreadName` 是否能匹配到 Codex 中的线程。
- `codexCwd` 是否是处理端应工作的项目目录。

## RibiWebGUI 与 NapCat 插件

RibiWebGUI 是独立控制台，由 Manager 在本代动态地址提供。安装版从托盘打开，或查询 Host `status --json` 的 `managerBaseUrl`：

```text
<managerBaseUrl>
```

仓库也包含一个可选 NapCat 插件入口，位于插件侧适配目录：

```text
plugin-adapters/napcat-rabiroute/
```

这个插件不是主 WebGUI，也不是 Codex 网关。它只让 NapCat 插件页打开已显式配置或发现的当前 RibiWebGUI；它不能启动、修复或关闭本地 Manager。NapCat 本身只是 `messageAdapters` 里的一个消息端适配器。

如需从 NapCat 内打开入口，把该目录复制到 NapCat 插件目录后启用。示例路径：

```text
NapCat.*/resources/app/napcat/plugins/napcat-plugin-rabiroute
```

插件会注册：

- 页面：`gateways`
- API：`/plugin/napcat-plugin-rabiroute/api/...`
- 静态资源目录：`webui/`，只包含 NapCat 入口页

插件页会提供入口跳转到 RibiWebGUI：

```text
<managerBaseUrl>
```

本地调试 NapCat 插件时，把 `plugin-adapters/napcat-rabiroute/` 复制到 NapCat 插件目录并命名为 `napcat-plugin-rabiroute`，然后重新加载插件。直接使用 RibiWebGUI 时不需要安装 NapCat 插件。

## 配置保存与冲突恢复

消息适配器页顶部“保存”只提交当前路线；其他路线的未保存修改会保留。“未保存”根据草稿与最近确认的配置差异计算，改回原值后自动消失。保存期间继续编辑不会被迟到的响应覆盖。

保存超时或断线后，页面显示“保存结果待确认”，先查询原操作的持久化回执，再允许下一次写入。浏览器只保存操作编号与摘要，不复制配置凭据；旧页面遗留的待确认操作也通过同一入口恢复。查询仍不可用时保留修改，点击保存可继续确认。

其他入口修改了不同字段时自动合并；同一字段发生冲突时保留草稿并显示字段位置。“重新加载当前路线”会在确认后丢弃该路线草稿，其他路线的修改保留。保存成功与运行生效分开报告。多人共用同一角色时，角色配置仍共享一个正式值。

控制台可同时编辑多条路线；顶部保存逐条提交已修改路线，每条仍使用独立事务，遇到冲突时保留剩余草稿。


## 聊天发送前索引核对

每个聊天消息端设置两项返回数量，在 WebGUI 的「角色 → 自动化 → 消息规则」中打开对应消息端的设置：

```json
{ "conversationReview": { "initialMessageCount": 50, "maxIncrementalMessages": 100 } }
```

写入 `messageAdapterPolicies.<消息端>`。首次消息数范围 1–500，增量上限范围 2–500；超过增量上限时返回最早和最新各半，并提示省略范围。索引缺失时可复用同一 Agent/会话的已核对缓存；不同 Agent 不共享。确认凭证与长消息、文风检查分别处理。

完整调用、并发和搜索合同见 [Agent 接口](rabi-agent-interfaces.md#聊天发送前索引核对)。

## Relay 语音服务地址

`rabiLinkRelay.speechServiceUrl` 使用用户配置的本机或远端 HTTP(S) 语音服务地址。语音服务不可用时，不阻断无关 Manager/WebGUI 转发。在 RabiLink 设置中修改该地址。

语音 HTTP 控制、状态查询和录音请求同样可使用配置的远端地址。本机进程启动/停止只管理本机拥有的服务；远端进程应由来源电脑的 Manager 操作，本机接口会说明这一实际能力边界，不会启动或结束同端口的本机替代进程。
