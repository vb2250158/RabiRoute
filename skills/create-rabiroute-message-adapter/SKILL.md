---
name: create-rabiroute-message-adapter
description: 新增、改造或评审 RabiRoute 消息端。核对插件注册、Route 配置、账号授权、入站来源、发送回执、配置卡片和运行验收。
---

# RabiRoute 消息端接入规范

## 确认来源和能力

先核实平台提供的传输、账号、实例、授权、接收、回复、主动发送和健康检查。用最小探测验证本次涉及的能力，并记录入口、成功依据及错误。卡片和诊断使用实际平台名称。通用 Webhook 面向任意 HTTP 回调。

消息端负责平台连接、事件转换及平台原生动作。宿主负责 Route、共享授权、消息记录和投递。消息过滤、角色选择、自动化和 Agent 上下文使用宿主逻辑。接入 Agent 处理端时读 [Agent 适配器规范](../create-rabiroute-agent-adapter/SKILL.md)。

## 插件与生命周期

先检查 [现有扩展点](../source-hot-patch-development/SKILL.md#先定扩展点)。在 `src/plugins/<稳定包ID>/` 维护协议、管理操作、卡片、翻译、测试和资源。包的 `rabi.plugin.json` 按实际用途声明 Manager、Gateway、Web 入口和依赖。类型复用 [消息端共享类型](https://github.com/vb2250158/RabiRoute/blob/main/src/shared/messageEndpointTypes.ts)。

| 用途 | 接入方式 |
| --- | --- |
| Gateway 传输 | 导入 SDK 的 `ownMessageEndpoint(context, endpoint)`。在绑定端口、开启连接或创建 worker 前登记 `startup?.onFailure(dispose)`，启动成功后返回停止函数。 |
| Manager 扫描 | 需要主动探测时用 `ownMessageEndpointScan`。复用宿主扫描目录和结果结构。安装与探测结果按本端返回。 |
| 平台管理操作 | 在本端 Manager 入口注册带 Schema 的原生操作。沿用现有调用路径。操作声明、发现与执行共用同一个合同。 |
| 外发 | 用 `ownMessageEndpointEgress` 注册。本端新增发送形态时，在 `sendVariants` 声明带渠道命名空间的 `payload.type`、参数与数据 Schema、完整文本投影和原生操作。 |
| Web 卡片 | 按插件实例注册 renderer 和翻译。Route 页面负责通用布局与入口目录。插件不可用时保留已有配置并解释状态。 |

退役时先停止接收新请求，再排空已受理的工作并释放资源。入站需要等待共享路由时，复用宿主的 `forwardMessageWithCompletion`。直接投递核对投递结果，消息分组核对宿主接纳结果。切换和失败恢复以各自进程的活动版本为准。 [插件生命周期](../../docs/plugin-publication-lifecycle.md)

包内 `route-config.json` 声明归本端的现有 Route 字段、运行映射和回退依赖。保存沿用 Route 的 CAS 队列。仅改本端字段时验证常驻 Gateway 采用新快照，公共依赖变化按实际依赖进入对应生命周期。新增插件私有设置由本包 Schema 管理。检查旧配置回退、空值、显式清空和禁用。 [配置归属](../../docs/code-architecture.md) · [单包构建](../../docs/plugin-source-layout.md#版本与构建)

参考 [Webhook 插件](../../src/plugins/io.rabiroute.endpoint.webhook) 的监听与卡片注册、[NapCat 插件](../../src/plugins/io.rabiroute.endpoint.napcat) 的多实例与出站、[飞书插件](../../src/plugins/io.rabiroute.endpoint.feishu) 的平台回调，以及 [语音消息端](../../src/plugins/io.rabiroute.endpoint.speech) 与共享语音服务的生命周期划分。公开服务以目标安装版回读为准。

## 第三方聊天平台

Telegram、Discord、Slack、钉钉、Teams、Google Chat、Matrix、Mattermost、Zulip、WhatsApp、LINE、Signal、IRC、邮件和短信这类平台统一走宿主通用路由类型 `endpoint_message`，不要扩展宿主的 `ForwardRouteKind`。平台身份放在消息记录的 `adapterType`，宿主据此做上下文、分组和身份定位。完整文件骨架、`EndpointMessageRecord` 字段表、`sendVariants` 声明和验收清单见 [消息端插件骨架](references/endpoint-package-skeleton.md)；路由设计原因见 [通用消息端路由](../../docs/message-endpoint-generic-route.md)。

现成参考按入站形态选：轮询型看 [telegram](https://github.com/vb2250158/RabiRoute/tree/main/src/plugins/io.rabiroute.endpoint.telegram)、长连接型看 [discord](https://github.com/vb2250158/RabiRoute/tree/main/src/plugins/io.rabiroute.endpoint.discord) 与 [钉钉](https://github.com/vb2250158/RabiRoute/tree/main/src/plugins/io.rabiroute.endpoint.dingtalk)、HTTP 回调型看 [whatsapp](https://github.com/vb2250158/RabiRoute/tree/main/src/plugins/io.rabiroute.endpoint.whatsapp) 与 [飞书](../../src/plugins/io.rabiroute.endpoint.feishu)、原始 TCP 型看 [irc](https://github.com/vb2250158/RabiRoute/tree/main/src/plugins/io.rabiroute.endpoint.irc) 与 [邮件](https://github.com/vb2250158/RabiRoute/tree/main/src/plugins/io.rabiroute.endpoint.email)。

## 账号、授权与实例

需要认证时读 [消息端授权与凭据合同](references/authentication-and-credentials.md)。从消息端卡片发起平台支持的授权，呈现账号身份、当前动作与实际结果。共享账号使用稳定引用，Route 各自保存订阅、角色和发送策略。已有端点的账号归属和 API 按各自实现核对。

多实例使用带稳定 ID 的结构化列表。启停、地址、运行状态和诊断跟随实例。源消息的回复绑定原来的账号或实例。已保存的兼容字段按目标端点实际读取顺序迁移。新配置以受保护凭据引用保存授权。启动操作读取保存后的命令和工作目录。

## 入站、路由和发送

按宿主入口转换事件。保留平台与来源实例、事件或消息 ID、时间、会话、发送人、内容、引用和附件中实际可取得的字段。保持平台原有 ID 语义。非聊天触发使用该入口自己的事件键和来源信息。

对齐平台重连和重试语义，验证相同事件只触发一次。适用时按账号、会话与平台事件 ID 确定去重范围，按平台回执确认顺序处理记录与投递。识别本账号消息和语音回录，检验回复是否会再次触发。失败时记录可用于定位的来源和错误。

复用端点已有的聊天记录、通知或事件账本。平台原始数据按排障和重放需求保存于私有运行目录，按数据归属控制留存和读取，诊断记录脱敏摘要。 [消息记录](../../docs/message-history.md)

外发复用正式发送入口、目标校验、Route 发送规则和回执。主动外发提供明确目标，来源回复沿用已核验的来源身份。超时先按原 `deliveryId` 查结果，`uncertain` 保留待查。上传与附言等多步操作保持原请求租约。扫描、诊断、复制示例和预览保持只读或模拟。真实发送沿用用户对测试目标和内容的授权。 [发送合同](../../docs/rabi-agent-interfaces.md) · [渠道发送形态](../../docs/host-plugin-boundaries.md#渠道发送形态)

## 卡片与诊断

有外部依赖时展示安装或服务状态、必需项与可选项、已发现位置，以及官方文档、下载、打开管理页或启动命令等可执行下一步。扫描只报告实际能判断的内容。`requirements[].ok` 的 `true` 表示通过，`false` 表示失败或缺失，省略表示需进一步确认。

按真实能力展示账号或实例、依赖、授权、必要配置、操作和运行诊断。支持发现时优先提供扫描或刷新，保留手填方式。只展示适用的端口、HTTP、WS、直接启动和管理页。多实例操作定位到具体实例。地址可复制，启动针对保存后的实例，错误带具体修复动作。

区分启用、插件已激活、传输已连接、平台已登录和外发可用。按实际端点读取 Gateway 或 Manager 状态。Gateway 路线沿用现有状态写入器及每实例状态。展示最近已知状态、消息或错误，并区分未知与失败。界面修改按 [RabiRoute UI 规范](../rabiroute-ui-design/SKILL.md) 验证。

## 平台专项

- **NapCat / OneBot**。每个实例按自己的 WS 端口、HTTP 地址、WebUI 地址和启动配置运行。检查 QQ/NapCat 进程、WS 连接、WebUI 与 `get_login_info`。OneBot Access Token 与 WebUI 授权用不同标识和对应保护链路。复制监听地址时使用该实例实际端口。
- **通用 Webhook**。提供完整回调 URL、可复制的脱敏示例、鉴权状态和最近请求结果。按回调协议验证来源并处理重试。发送示例时使用隔离 Route 或 dry-run 接口。
- **Heartbeat 与手动触发**。用内部触发模型，呈现适用的间隔、消息、立即触发和运行结果。定时入口保留上次、下次及错误状态。
- **设备与语音**。保留设备、转写、附件及会话来源。设备平台登录与设备写操作沿用各自的授权和审计。米家沿用现有集成包。新增语音工作使用 RabiPC 语音消息端和 RabiSpeech。小爱独立入口已退役，FenneNote 只保留既有回调兼容。

## 验收

按本次变化选单包构建、相关测试和配置检查。使用独立端口、进程、测试配置和数据目录验证候选。改了卡片时用最终页面操作受影响流程，查控制台与实际加载资源。 [交付与实装](../rabiroute-build/SKILL.md#交付与实装)

| 改动 | 验收依据 |
| --- | --- |
| 配置或界面 | 创建、保存、回读和启停。多实例分别编辑与诊断。旧配置、缺依赖、插件缺失和未保存操作都有明确反馈。 |
| 授权 | 从卡片走完支持的流程。验证取消、过期、重新授权、重启恢复和退出，按授权合同检查脱敏与身份边界。 |
| 接收与路由 | 观察真实或无害测试事件的来源、规范化记录、路由结果、重复事件及重连。 |
| 回复与主动发送 | 校验目标、发送策略、同实例回复、回执以及超时恢复。验证停用后拒收、在途工作完成。 |
| 生命周期 | 验证启动失败清理、同进程重试、停用及换版排空。用运行回读确认实际启用的包版本。 |

维护现有成熟度字段。仅占位用 `stub`，实现已有但实际链路待验收用 `experimental`。完成适用的真实启动、接收、路由、诊断与实例隔离，并验证发送规则后再标 `verified`。演示、mock、构建和运行验收各自记录。
