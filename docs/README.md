<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文 | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute 文档

## 先看这里

| 读者 | 入口 |
| --- | --- |
| 第一次使用 | [安装与启动](getting-started.md) · [首次投递](user-guide/first-route.md) · [让 Agent 协助安装](../INSTALL.md) |
| 已经在用 | [WebGUI 使用手册](user-guide/README.md) · [界面与状态](user-guide/interface-and-status.md) · [回传与数据](user-guide/safety-and-data.md) |
| 开发接入 | [接口与 OpenAPI](api-reference.md) · [HTTP、CLI 和 MCP](unified-agent-api.md) · [插件源码归属](plugin-source-layout.md) |
| 项目维护 | [系统架构](architecture.md) · [源码功能地图](project-function-map.md) · [宿主与插件边界](host-plugin-boundaries.md) |

## 接着上次做

- 在[首页与侧栏](user-guide/interface-and-status.md)找会话、待回复的问题或在线电脑。用 [Agent服务](user-guide/agents-and-sessions.md)继续原任务，或直接[远程控制](user-guide/computer-control.md)。
- [调整首页、主题和小组件](user-guide/interface-theme.md)。分享时按内容选择[主题包](../themes/README.md)或[桌面组件包](../widgets/README.md)。

## 按场景使用

- [连接 QQ，查看群聊、私聊和转发记录](user-guide/message-services.md)。
- [设置角色规则](user-guide/personas-and-rules.md)，[续接 Agent 会话](user-guide/agents-and-sessions.md)，[追踪投递回执](user-guide/operations-and-troubleshooting.md)。
- [连接远端电脑](user-guide/computer-control.md)，[使用视觉操控](computer-control-visual-workflow.md)，[查看手机控制支持](mobile-device-control.md)。
- [使用手机通话](mobile-voice-call.md)、[记录位置](mobile-location-recording.md)、[查看全天记录](persona-all-day-recording.md)或[接入智能设备](user-guide/home-devices.md)。
- [使用工作台](workbench-canvas.md)、[调用模型](model-service-api.md)、[更换主题](user-guide/interface-theme.md)或[配置桌宠陪伴](companion-mode.md)。

[当前能力与成熟度](current-capabilities.md)记录各平台的验证范围。[Agent 调用记录](agent-call-history.md)说明请求、回复与来源信息如何保留。

## 本机安装、配置与恢复

- [电脑接入提示词](rabilink-pc-pairing.md) — 复制完整提示词，让目标 Agent 使用一次性接入码自动安装、配置并验证连接；服务器部署此版本后可用，目标云端访问与持续运行能力另行验收。

- [DSH 会话模式](dsh-session-modes.md) — 选择会话模式，确认已有对话不能切换时的处理方式。
- [DSH Web 会话桥认证](dsh-browser-auth.md) — **双向投递已验收**。使用当前 owner 的启动认证流程连接会话，保留认证与禁止写入重放边界。
- [配置与接入](configuration.md) — **现行指南**。配置消息入口、处理端和本机目录，按需查看插件与权限参数。
- [常驻性能记录与查看](performance-monitoring.md) — **现行指南**。按开关持续记录 Manager、Gateway 和 WebGUI 的近期性能，查看趋势、慢操作和独立 JSONL 文件。
- [排障](troubleshooting.md) — NapCat、编码、Codex Desktop 任务归属、模型与审批边界。
- [更新中心](update-center.md) — 一键更新宿主和插件、设置自动更新、查看必需依赖与可选联动、恢复版本。
- [Windows 启动与打包](windows-launcher-and-packaging.md) — Windows 安装、启动和打包方式。
- [Linux Host](linux-host.md) — **新增实现**。在 Linux 构建并打开 WebGUI，查询当前地址、安全停止应用，并了解 RabiLink 配置与待验收边界。
- [区分电脑与重置实例 ID](user-guide/instance-identity.md) — 修复复制配置后两台电脑共用身份，让远端电脑能独立出现在角色来源中。
- [NapCat 无值守](napcat-unattended.md) — QQ 登录状态、快速登录、Manager 恢复和守护边界。

## 接入开发：路由、角色与 Agent 接口

- [CLI 与 MCP 统一接口](unified-agent-api.md) — 分类、关键词、同一结构化输入、原生 Agent 能力和模板入口。

- [接口错误与参数恢复](api-error-recovery.md)：工作区不匹配、合法参数发现、错误样例与各接口族覆盖范围。

- [接口参考与自动发现](api-reference.md)：在文档页浏览当前运行接口，搜索合同、查看参数与响应、复制请求模板并下载 OpenAPI。
- [连接与接口使用](connection-access.md)：复用一次连接鉴权，了解明确禁用项与接口条件。
- [工作区计划查询](workspace-plan-query.md)：按宿主会话与工作区过滤的分页搜索接口。

- [家庭设备与音箱 Agent 接口](home-device-agent-api.md) — 查询全部已接入实体、发现并调用其按钮／设置／设备动作、绑定文字播报并查询幂等回执。
- [扫地机云地图连接](vacuum-cloud-map.md) — 米家扫码、原始文件及 version-2 解码合同；实时定位和导航仍待验收。

- [消息投递模板与归属](message-delivery-templates.md)：开发者查看渲染入口、场景差异和历史回执退出条件。
- [计划与记忆摘要搜索](knowledge-search.md)
- [Agent 统一搜索](agent-search-architecture.md) — 发现计划、记忆、聊天记录、操作和设备，并核对来源与覆盖。
- [可选语义知识搜索](semantic-knowledge-search.md) — 接入本地 Embedding、刷新角色记忆索引与回退。
- [角色配置与正文接口](role-configuration-api-contracts.md) — 读取、修改与并发恢复。
- [角色自动化接口](role-automation-api-contracts.md) — 规则管理、时间点和操作回执。
- [自动化 Agent 投递](automation-agent-delivery.md) — 接收者引用、指定会话、迁移和重试。
- [路由配置](routing-configuration.md) — **现行指南**。`personaConfig.json`、route kind、regex、schedule、pipeline 和模板变量。
- [路由与角色](routing-and-personas.md) — **现行指南**。route 与 role 的边界、角色包和消息模板判断框架。
- [本机路由使用远端角色](remote-persona-reference.md) — **0.3.19 实验实现**。选择同一 RabiLink 应用中的来源 PC 和角色，自动握手并只读资料，沿用本机消息端与处理 Agent；真实双 PC 投递仍待验收。
- [Agent 上下文注入](agent-context-injection.md) — **现行指南**。角色级统一双向账本、分消息端/会话的最近消息额度、归档边界，以及 `AgentPacket` 中的角色目录、跨角色投递凭据、路径和回复上下文。
- [桌宠移动接口](desktop-pet-agent-motion.md) — 移动桌宠并查询实际抵达、打断与不确定回执。
- [桌宠气泡与语音](desktop-pet-bubbles.md) — 显示角色说话文字，自定义猫爪气泡、字体、配色与停留时间。
- [可靠 Agent 投递](reliable-agent-delivery.md)：接入开发者核对持久受理、断线恢复、原回执与投递记录查询。
- [Rabi Agent 接口](rabi-agent-interfaces.md) — **当前合同**。处理端如何回复、查询可联系角色、进行带幂等回执的单向跨角色投递，以及使用 thread bridge、计划、记忆、Remote Agent 和多实例 API。
- [计划和记忆机制](plan-and-memory-model.md) — **现行指南**。Role Knowledge 的文件真源、召回和整理副作用。
- [动态整理记录统一规范](dynamic-record-lifecycle.md) — **现行指南**。统一归档、记忆沉淀、物理分卷、保留策略和 24/72 小时动态窗口的边界与验收。
- [Pipeline presets](pipeline-presets.md) — Agent 会话、明确外部目标和 Outbox 状态；其中 FenneNote 输出章节仅为归档兼容说明。
- [Agent 端接入：历史问题、正确边界与验证手册](agent-adapter-integration-lessons.md) — **现行指南**。会话重复创建、工具缺失、owner 倒置和桌面启动依赖的复盘与验证方法。
- [标准 Agent 端接入需求](agent-adapter-standard-requirements.md) — **现行指南**。发现、认证、任务、幂等创建、投递、结果、工具、生命周期、UI、安全和验收要求。
- [Grok Bot Agent 端接入](grok-bot-agent-adapter.md) — **实验实现**。使用现有 cloud owner 精确投递 Bot 会话，核对真实来源、幂等与 QQ/Codex 原路回传。
- [设备 Agent 接入合同](device-agent-adapter.md) — **实验实现**。配置眼镜为消息路线的处理端，使用眼镜模型执行，核验 PC 队列、原投递和响应回执。
- [手机代眼镜建立连接](device-peer-connection.md) — **实验实现**。核验设备凭据、独立密钥与短期连接授权，让手机转发时保留眼镜身份。
- [Agent 精确投递与正式回复](agent-endpoint-delivery.md) — **实验实现**。核验来源与目标 owner、原消息回执和必回复记录，处理超时及身份撤销。
- [Codex Desktop Agent 接入与验收合同](codex-desktop-agent-acceptance.md) — **当前事实**。稳定 ID、按需扫描、自动初始化、Desktop 唯一 owner 和元数据 bootstrap 安全门。
- [Rabi Codex Context 插件](rabi-codex-context-plugin.md) — **统一 Manager 版本**。Hook 只转发真实 Codex session 事件并注入 Rabi PC 返回的统一角色、计划、记忆与技能上下文。
- [角色数据同步退役说明](persona-data-sync.md) — **已退役**。不再提供自动/手动同步或同步 API；改用现有 RabiLink 远端角色、Agent 与数据访问，不复制数据，保留历史资料。

## 维护开发：架构、构建与诊断

- [多实例并发验收](parallel-qa.md) — 在同一构建上隔离测试角色和端口，核对节点刷新、技能读取和失败截图。

- [官网维护](site-homepage-redesign.md) — 首页演示、兼容清单、下载链接和 Pages 发布。
- [插件源码、版本与公开配置](plugin-source-layout.md)

- [已连接主机的远端 Agent 架构](connected-host-agent-architecture.md)：现状与目标图、连接/执行/投递拥有者、已完成的代码整理和待实施接线。

- [摄像头事件与 HA 恢复](home-camera-events.md)：显式人格绑定、录像落盘、管理员启动、有界恢复及迁移验收。

- [开发候选匹配验证](developer-candidate-admission.md)：冻结输入、候选证明复用及原发布入口的统一准入。


- [角色消息配置升级](persona-message-config-upgrade.md) — 将旧规则迁入角色配置，先预览、离线备份迁移，并按快照还原。

- [RabiLink 手机状态合同](rabilink-mobile-owner-api.md) — 维护者核对 ASR 优先顺序、电量上报、proof 与原生幂等回放。
- [Route 控制合同](route-control-api-contract.md) — 接入开发者核对身份、配置、绑定、消息处理与原生 CAS 回执。
- [设备 Agent 执行合同](device-agent-api-contracts.md) — 接入开发者核对设备会话、唤醒、claim、原投递与持久回执。
- [网关控制合同](gateway-control-api-contract.md) — 维护者核对配置持久化、运行时激活与原 CAS 事务。
- [Agent 会话合同](agent-thread-api-contracts.md) — 接入开发者核对原宿主会话动作、来源与幂等账本。
- [消息处理合同](message-processing-api-contract.md) — 维护者核对原消息看板、发送上下文审阅、事实围栏与回执。

- [Bilibili 浏览器历史桥](bilibili-history-bridge.md) — 维护者查看固定扩展接入、人格私有日期分卷和可执行接口合同。

- [API 合同自动发现与远端调用目标架构](api-contract-discovery-target-architecture.md) — **实施中，未完成运行验收**。统一注册与目录刷新基础已实现，查看全部公共入口迁移、旧定义清理和双机验收标准。
- [API 合同迁移实施记录](api-contract-discovery-implementation-progress.md) — 维护者核对源码接线、编译版配置与剩余生命周期验收。
- 人格 API 合同：[资源](persona-resource-api-contracts.md)、[历史](persona-history-api-contracts.md)、[计划控制](persona-plan-api-contracts.md)、[Skill](persona-skill-api-contracts.md)、[知识](persona-knowledge-api-contracts.md)、[身份](persona-identity-api-contracts.md)、[健康](persona-health-api-contracts.md)。
- [角色配置与生命周期](role-configuration-api-contracts.md)、[核心公共服务](core-public-api-operations.md)及[插件目录合同](plugin-catalog-api-contract.md) — 核对原 revision、回执、就绪状态与发布边界。
- [插件 publication 生命周期](plugin-publication-lifecycle.md) — 核对候选指针、回滚、旧 owner 退役及执行模式限制。
- [WebGUI 静态资源合同](webgui-static-api-contracts.md) — 核对原生文件、不可变 revision、最终 fallback 与句柄清理；共享接线状态见正文。
- [独立监听合同](external-listener-contracts.md)及[平台原生监听](platform-native-listeners.md) — 核对原地址、鉴权、可信生命周期发布与单独验证的远端可达范围。
- [Peer LAN 监听发现](peer-lan-listener-discovery.md) — 核对实际绑定地址、原加密协议、元数据换代与停止撤回。
- [Webhook HTTP 合同](webhook-http-contract.md) — 核对 Webhook 和 RabiLink 原生监听的方法、路径、输入与停止行为。
- [长期维护与自修复](rabi-maintenance.md) — **维护工作流**。固定故障受理任务、原计划归属、恢复验证与定期代码质量维护。
- [安装 Rabi 记忆与计划搜索](../skills/rabi-knowledge-search/README.md) — 项目维护者将技能安装到项目，在线时先查计划和记忆，离线时直接普通搜索。
- [安装身份关系管理技能](../skills/manage-rabiroute-identity-relations/README.md) — 处理端按账号查“这是谁”、确认或纠正归属、处理并发冲突与共用账号，并在现场只提交候选观察。
- [安装版 Web 热补丁](web-hot-patches.md) — 构建、激活、固定和回滚兼容的 Web Bundle。
- [架构说明](architecture.md) — **当前事实**。项目边界、Codex Desktop owner 和现有 Outbox / 未来 Action Queue 已分开说明。
- [从 DSH 学习的插件化设计理念](dsh-plugin-architecture-lessons.md) — **调研与实施总结**。说明内置 Manager 插件迁移、WebGUI/Desktop 最小扩展宿主、贡献点、进程隔离边界和第三方表现 Extension Host 后续路线。
- [DSH 如何使用 Cordis](dsh-cordis-runtime-analysis.md) — **实现调查**。说明 profile、Loader、Fiber、服务 realm、浏览器插件树、动态代码和进程沙箱的真实边界。
- [RabiRoute 插件平台目标架构](manager-plugin-implementation-hot-swap.md) — **当前架构**。定义最小插件内核、独立能力包、统一 SDK、多宿主扩展、generation 原子切换、树外插件验收和一次性删除旧运行时。
- [源码热补丁](source-hot-patches.md) — **开发中**。源码模式自动监听代码与声明资源，编译、校验、保留状态并不停服切换；安装版验收边界见文档状态。
- [插件 Bundle 与热替换](plugin-bundles.md) — **当前实现说明**。单一 Profile、独立插件包、统一 SDK、generation 热替换和浏览器 revision 回滚。
- [代码架构](code-architecture.md) — **当前事实**。后端、Manager、消息端、Role Knowledge、WebGUI 和桌面模块地图。
- [消息检索索引与时延预算](message-history-search.md) — 开发维护：索引更新、冻结快照、默认三秒客户端截止、恢复机制与容量验收范围。
- [项目功能手册](project-function-map.md) — **当前事实**。按功能、成熟度、副作用、API 和代码入口定位；成熟度仍与当前能力页交叉核对。
- [路径与目录规范](path-and-directory-conventions.md) — **当前维护规范**。区分软件目录、公开示例、本机运行数据和日志，并规定 API 中相对路径与业务 ID 的写法。
- [项目技能的分发与漂移检测](project-skill-distribution.md) — **现行维护规范**。RabiRoute 拥有的技能安装到项目 `.agents/skills/` 后的本地化副本与基线记录，以及 Agent 用来报告上游漂移、移植、再记基线的只读命令。
- [PR 安全门禁](maintainer-security-gates.md) — **现行维护指南**。秘钥扫描、生产依赖审计、CodeQL、最小权限和合并保护要求。
- [Manager 运行稳定性与故障证据](manager-runtime-resilience.md) — **现行指南**。崩溃日志、单实例、角色索引非致命持久化、watchdog 退避恢复与浸泡验收。

## 实验集成

- [远端 Agent 接入与更新](lan-rabi-agent-bootstrap.md) — **实验集成**。在「互联设置 → 节点管理」接入其他电脑，再到「消息连接器」选择目标 Agent。
- [移动端记录界面](rabilink-mobile-recording-ui.md) — 四页导航、三档采集、离线保存、会话回看与兼容边界。
- [眼镜离线录像与实时预览](rabilink-offline-recording.md)：把眼镜直播保存在手机并实时查看；真机验收进行中。
- [眼镜小组件维护与真机排障](rokid-glass-widgets.md) — 用乐奇工具箱核对已装版本，排查反复提示更新、重连和桌宠缓存。
- [乐奇开发依据与排障](rokid-development.md) — SDK 路线、官方资料读取状态、安装证据及对应开发 Skill；当前不采用 CXR-M。
- [YeYu Gamer Manager 本机接入](yeyu-gamer-manager-integration.md) — **实验集成**。固定连接本机 8877，只读 health/meta/snapshot/capabilities，并用独立 `rabiroute.token` 创建 plan-only Agent work item；默认关闭，真实安装联调待验收。
- [安装目录文件恢复与离线台词提取](yeyu-install-file-recovery.md) — 维护者使用的兼容入口、脚本参数及候选数据限制；不包含安装操作。
- [企业微信接入](wecom-integration.md) — WeCom 智能机器人 WebSocket 与 Outbox 回发。
- [飞书独立消息端接入](feishu-integration.md) — 飞书应用事件订阅、签名/加密回调、持久去重与来源 chat 回发。
- [通用消息端路由](message-endpoint-generic-route.md) — **接入基础**。第三方消息端统一走 `endpoint_message`，宿主不再逐平台扩展路由枚举；Telegram、Discord、Slack、钉钉、Teams、Google Chat、Matrix、Mattermost、WhatsApp 按同一骨架接入。
- [视频生成插件](video-generation-plugin.md) — 选择本机或已连接电脑的模型，提交生成任务，并在当前工作台保存、预览和下载作品。
- [语音交互工作站](voice-interaction-workstation.md) — 历史工作站接线记录；FenneNote/OumuQ 已停止维护，现行入口是 RabiPC + RabiSpeech。
- [RabiSpeech 本机 TTS / ASR 服务](rabispeech-plugin.md) — 本机直接 API、热投递/角色关键词唤醒、角色声线与语言、双向 ASR/TTS 记录、不透明声纹/聚类证据和 RabiLink 中转。滑词菜单的朗读子功能会把选中文字送进本机 TTS 队列。
- [远端调用 TTS 与 ASR](user-guide/speech-api.md) — 应用 token、目标 PC、可复制命令、验收与错误恢复。
- [Rabi 语音客户端](../desktop/rabi-voice-client/README.md) — 把会议室 Windows 电脑作为局域网远程麦克风和喇叭，切句与模型仍留在 RabiSpeech 主机。
- [本地语音模型下载说明](local-speech-model-downloads.md) — 使用模型管理页按需下载，并查看每个 TTS/ASR 模型的来源、隔离环境与验证要求。
- [RabiSpeech 性能与功能报告](rabispeech-performance-report.md) — 六个 TTS、五个主要 ASR 的冷/热态、效果、硬件与 CUDA 问题。
- [语音服务器与通用连接](rabilink-peer-tunnel.md) — 选择另一台电脑的语音服务，查看在线状态、实际线路和往返延迟。
- [设备发现与连接信令](rabilink-peer-rpc.md) — 查找同一应用的 PC，了解连接握手；全部接口读写和流式请求见[通用连接](rabilink-peer-tunnel.md)。
- [RabiLink Relay](rabilink-relay-server.md) — Relay server、PC worker、远程 WebGUI、统一会话账本和下行流。
- [RabiLink Cloudflare Worker](rabilink-relay-cloudflare-worker.md) — Relay 边缘代理实现。
- [RabiLink 眼镜端三条路线对比](rabilink-glasses-route-comparison.md) — 原生灵珠智能体、AIUI 与原生 App 的宿主、生命周期、设备能力、发布成本和当前建议。
- [Rabi 移动设备消息端](mobile-message-endpoint.md) — **实验集成**。手机独立聊天、可选眼镜、可靠队列、通知、附件、配置助手和真机验收边界。
- [手机语音通话](mobile-voice-call.md) — **实验实现**。从聊天页发起语音对话，了解静音、挂断、记录恢复与迟到回复的行为。
- [RabiLink 手机边缘枢纽](rabilink-phone-edge-hub.md) — 手机/穿戴设备契约和 Android SDK。
- [手机与电脑视频直连](rabilink-direct-video.md) — **实验接入**。直连视频的带宽边界、SDK 条件、构建方式和真机验证结果。
- [移动端记录与事件边界](mobile-recording-event-boundary.md) — 开发维护：设备配置归属、统一事件方向与旧协议退出条件。
- [RabiLink 智能手表 / 手环健康消息端](rabilink-wearable-health.md) — **实验集成**。手机配置、结构化健康时间线、Agent 查询 API、阈值告警和小米 ADB 过渡桥。
- [AIUI 到手机 / 原生眼镜方案的功能等价清单](rabilink-aiui-native-parity.md) — 按代码、自动化与真机证据逐项记录迁移完成度。
- [AIUI 手机设备配置 HTTP](aiui-agent-profile-http.md) — **实验实现**：手机设置页、设备归属、版本冲突和眼镜应用回执；尚未整体验收。
- [AIUI 配置应用生命周期](../apps/rabilink-aiui/docs/agent-profile-runtime.md) — 缓存、当前对话结束后应用与模型状态说明。
- [AIUI 工具合同核对](../apps/rabilink-aiui/docs/agent-tool-contract.md) — 模型与工具调用事件、续轮合同和验收边界。
- [独立 RabiPC 知识 MCP](../apps/rabi-mcp/README.md) — 为独立 MCP 客户端提供 HTTP/stdio 工具；RabiLink 使用内置 Manager 路径，无需部署此服务。
- [本机知识桥设置](user-guide/knowledge-bridge-settings.md) — 连接后使用 PC 知识工具，核对服务就绪和业务结果。
- [手机知识授权](knowledge-grant-phone-ui.md) — 了解旧知识授权页面的退役和迁移入口。
- [PC 知识桥运行配置](rabilink-knowledge-runtime.md) — 复用 Manager 知识接口、应用鉴权与就绪确认。
- [知识写入回执查询](rabilink-knowledge-operation-receipts.md) — 按真实设备凭据查询原操作键的持久回执，未知结果不重放。
- [新版 AIUI Agent 验收](aiui-agent-acceptance.md) — 开发维护：按新版合同核验构建、运行、硬件唤醒和语音交互，查看待完成项。
- [AIUI 通用接口与连接](../apps/rabilink-aiui/docs/generic-api-transport.md) — 任意公开接口、目标电脑、角色归属和传输验证范围。
- [RabiLink AIUI 常驻边界](rabilink-aiui-residency-plan.md) — 已实现链路与常驻能力限制混合文档，阅读时区分代码事实和计划。
- [RabiLink 主动智能需求](rabilink-active-intelligence-requirements.md) — 用户状态、情景识别、群消息命中计划/记忆后的处理闭环和主动介入的目标合同与实施追踪，不等同于全部完成。
- [RabiLink 原生应用设计](rabilink-glasses-app-design.md) — 手机/眼镜体验设计。
- [小爱接入技术路线](xiaoai-integration/xiaoai-rabiroute-intercept-route.md) — 小爱桥接方案，包含未实现 API 和未来路线。
- [红外网关调研](xiaoai-integration/ir-remote-gateway-research.md) — 调研资料。
- [小米手环心率探针交接](xiaomi-band-heart-rate-probe-handoff.md) — 真机探针与交接记录，不是核心路由能力。

## 设计与历史

- [以角色为主的配置架构](role-centric-architecture.md) — 独立角色选择、角色配置 / 计划与记忆 / 路由配置导航、归档与彻底删除，以及数据归属、迁移和验收条件。本变更仅收集源码与隔离验证，不安装。
- [RabiLink 全天记录统一设计](rabilink-all-day-recording.md) — **设计 / 实施中，尚未整体验收**。手机、眼镜、手表唯一协调 owner，模式与暂停分离、通知、可靠记录/转写、隐私边界、无损迁移和验收合同。
- [主动智能系统设计总纲](../主动智能设计思路.md) — **设计中**。描述持续感知、用户性格与偏好、心理状态、情景识别、主动行动、记忆和设备分工；当前实现范围以“当前能力与成熟度”为准。
- [对话消息收集、消息组与四类 Agent 协作](group-message-batching-and-triage-plan.md)（[HTML 架构预览](group-message-batching-and-triage-plan.html)）— **实验支持**。自然语言消息可先立即记录并等待合并，再综合引用消息对应的 Agent 会话、原消息组、会话、说话人和消息端熟悉度，交给动态 Codex 消息处理 Agent；真实群聊/私聊和四类 Agent 完整联调仍待验收。
- [角色路由工作台计划](persona-route-workbench-plan.md) — **部分实现**。语音关键词和分端上下文控件已实现；Dry-run RouteDecision / AgentPacket 预览尚未实现。
- [WorkBuddy 作为 Agent 端接入方案](workbuddy-agent-adapter-plan.md) — **已实现，凭据需手工一步**。把 WorkBuddy 任务接成处理端：会话进程描述文件、任务真源、本地网关 API、投递报文格式与同 ID 复投均已实测通过；网关凭据需在本地忽略文件一次性录入，成熟度仍为 `experimental`。
- [Windows 托盘任务窗口计划](rabiroute-windows-tray-task-window-plan.md) — 设计记录；实际实现以 `desktop/tray-task-window/` 和打包文档为准。
- [UE/UX 审计与重构](rabiroute-ue-ux-audit-and-refactor.md) — 阶段性审计。
- [手机 App Webhook 历史方案](mobile-app-webhook-integration.md) — **历史参考**，当前 RabiLink 主链不再以手机桥作为必经中转。

归档材料位于 [`archive/`](../archive/README.md)，可构建客户端位于 [`apps/`](../apps/README.md)，共享 SDK 位于 [`packages/`](../packages/README.md)，可复制样板位于 [`examples/`](../examples/README.md)。

## 状态说明

| 状态 | 含义 |
| --- | --- |
| 当前事实 | 已按代码、Schema、WebGUI 和测试核对，可作为当前版本口径。 |
| 现行指南 | 对应已实现功能，但仍应随代码变化持续复核。 |
| 实验集成 | 代码入口存在，外部系统或真机链路仍需环境验收。 |
| 待校准 | 文档包含有效信息，但已经发现过时或互相矛盾的描述；优先参考“当前能力与成熟度”。 |
| 设计中 | 方案、需求或路线图，不代表当前代码已经实现。 |
| 历史参考 | 旧路线、研究或交接记录，不是当前主链。 |

## 文档维护规则

1. 先核对代码、配置 Schema、API、WebGUI 和测试，再更新中文事实页。
2. 行为准确后再人工维护英文版本；不要把旧文档直接批量翻译。
3. 设计稿必须明确写“设计中”或“历史参考”，不能混进当前能力表。
4. 运行语义文件（`AGENTS.md`、`SKILL.md`、persona、prompt、memory、plan）不做机械翻译。

## 启动与插件装卸

[启动窗口与插件生命周期](startup-and-plugin-lifecycle.md)：必要初始化、后台插件、安装卸载与主题动画。

- [NapCat 接口覆盖与调用](napcat-api-coverage.md)
