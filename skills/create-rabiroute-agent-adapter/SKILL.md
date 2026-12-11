---
name: create-rabiroute-agent-adapter
description: 新增、改造或评审 RabiRoute Agent 端。核对原生会话、设备与实例身份、插件注册、配置卡片、会话发现、真实投递与回执。
---

# RabiRoute Agent 端接入流程

## 确定能力与原生 owner

先读 [Agent 端接入规范](../../docs/agent-adapter-standard-requirements.md) 与 [插件扩展点](../source-hot-patch-development/SKILL.md#先定扩展点)。查宿主的正式 CLI、API 或受支持桥接，记录实际执行者、目标身份、工作目录语义、用户可见位置与结果依据。读 [执行者与证据清单](references/owner-first-design-gate.md)。涉及 Desktop、宿主生命周期 Hook 或工具注入时，再读 [宿主检查表](references/host-onboarding-checklist.md)。Codex Desktop 沿用 [专项验收](../../docs/codex-desktop-agent-acceptance.md)。

按本端实际能力选择接入面。使用原绑定的完整会话 ID 或服务实例。仅在支持相应合同的端提供同名找回、自动创建、结果回读、取消、流式信息或桌面实时可见。明确登录、离线、权限拒绝和回执未知的下一步。

## 负一号关卡：冻结用户可观察合同

写探测、后端或界面之前，先把需求改写成可验收事实：插件的稳定 ID、配置字段、会话与投递入口、回执字段都属于冻结用户可观察合同，不因内部实现调整而改名或改变语义。

## 关键约束

一个 adapter 只能有一条真实消息执行路径。发现必须靠第二条路径才能“可用”时，先判断产品要求是否其实包含两种不同 adapter；拆分产品边界，不做模式切换。

- 真实消息必须通过 Agent 桌面应用实际使用的 owner 接口执行，保证桌面端统一可见并沿用同一任务的模型、工具、权限和状态；不得用第二 Runtime 冒充。
- 用户在 Rabi 设置中选择已有会话或输入新名称后，点击保存必须完成解析/创建并持久化新的名称、完整 ID 和 workspace。
- 完整任务 ID 是任务身份；workspace 是每次投递的执行目录，名称用于显示和无 ID 查找。Agent 或桌面端改名、默认 cwd 不同或首投后标题变化时继续同一 ID。
- 首次进入可见设置界面时自动检查已启用的 Agent，用户可点击扫描或刷新。按共享扫描容量排队。同一临时故障允许有限次后台只读复查，检查通过即停止。
- 允许提供用户显式点击的“自动初始化会话”：它必须先完成同一保存/解析事务，再通过唯一 owner 投递一条携带角色文件、记忆、计划和必读项的角色初始化消息。

## 注册与配置

| 接入面 | 落点 |
| --- | --- |
| 包与能力 | `src/plugins/<稳定包 ID>/`。在 `rabi.plugin.json` 声明出入口，在 `agent-adapter.json` 声明端类型、正式显示名、成熟度、传输、能力及绑定字段。声明与实现一起核对。 |
| Gateway、Manager、worker | 通过 SDK 的 `ownAgentAdapter` 注册实际操作。通过平台 Manager 注册需要公开的原生调用。需要单端扫描时用 `createAgentScanOperations`，结果沿用 `/api/agent-adapters/scan/<type>` 的 `agents[type]`。 |
| Route 与界面 | 通过包内 `route-config.json` 声明归本端的 Route 字段。卡片及翻译按实例注册，使用共享选择器和活动目录。保存沿用 Route 合同。缺包或刷新失败时保留绑定。 |
| 公共操作 | 复用 [统一 Agent API](../../docs/unified-agent-api.md)、原授权、投递账本及工作区校验。宿主新增原生业务能力时随 handler 注册 Schema、发现元数据和参数来源。 |

用户输入、浏览或探测不创建会话、不投递。按原生合同解析精确目标，支持创建时沿用共享预留和同号恢复。对已绑定会话避免全量拉取，取消或超时按原阶段核查。记录共享请求 ID 与该端原生回执，按实际证据区分启动、提交、完成和待查。

按 [添加与主控配置](../../docs/agent-adapter-standard-requirements.md#添加-agent-端与主控-agent-配置) 实现界面。选中连接即添加。只有选择尚缺必需设置的主控 Agent 时才自动打开配置，已有配置直接切换。

Agent 的工具、模型、权限和执行生命周期由原生 owner 管理。Rabi 持有路由、计划、记忆等共享状态和业务策略。插件按实际归属清理自身工作，在途请求保留原租约。 [宿主边界](../../docs/host-plugin-boundaries.md#agent-会话与桌面连接器) · [投递合同](../../docs/rabi-agent-interfaces.md)

## 验收

- 按变化验证生成目录、单包构建、配置保存与回读、原生操作和对应负例。使用隔离进程、测试配置和会话。前端改动沿最终页面核对可搜索选择、状态和恢复操作。
- 核对真实目标时从正常入口执行，保留原 owner、目标 ID、输入与可核对的结果。支持续接的端验证连续两次仍是同一原生会话。涉及插件切换时回读真实活跃版本和资源。 [交付与实装](../rabiroute-build/SKILL.md#交付与实装)
- 按声明范围更新成熟度与中英文说明。模拟、源码、构建、活动目录和真实业务验收分别记录；缺少的平台或账号条件列待验收。排查已有实现先查 [接入经验](../../docs/agent-adapter-integration-lessons.md)。消息端按 [消息端接入规范](../create-rabiroute-message-adapter/SKILL.md)。
