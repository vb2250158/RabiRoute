<!-- docs-language-switch -->
<div align="center">
<a href="./current-capabilities_en.md">English</a> | 简体中文 | <a href="./current-capabilities_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# 当前能力与成熟度

0.3.22 连接合同：同一 RabiLink 应用已鉴权设备默认使用 PC 实际提供的全部服务。设备固定公钥与应用作用域继续复核；知识读写复用 Manager 接口，无额外 MCP 密钥或知识 grant。旧逐服务权限字段和知识表单已退役。实现与迁移见[通用连接](rabilink-peer-tunnel.md)及[知识运行合同](rabilink-knowledge-runtime.md)。

本文描述 RabiRoute 当前工作树中实际存在的能力，不把需求稿、设计稿或外部设备设想当成已完成功能。结论来自配置 Schema、运行入口、Manager API、WebGUI、适配器实现和对应自动化测试；每项的部署与真机证据分别标注。

消息处理 Agent 的列表、数量上限和实际投递共用同一套权重顺序：引用的 Agent 外发消息、原消息组、消息端、会话、说话人和最近使用时间优先，同分时才使用固定序号。缩小上限后，未完成的计划进展通知、计划/记忆回调、Agent 间待回复请求和提醒会迁移到排序范围内的当前任务；关闭消息处理模式后，这些后续工作和新聊天消息改投当前 Route 的主角色，不再自动打开旧消息处理任务。已完成记录仍保留原处理者用于审计。

## 成熟度定义

安装版 Web 热补丁为实验支持：兼容生产 Bundle 可自动激活，旧页面固定旧资源，回滚不重启 Manager。实际运行版本须通过 `/api/web-patches` 核验；限制和验收见 [Web 热补丁](web-hot-patches.md)。

源码热补丁为实验支持：统一清单可自动接入新模块、监听源码与资源，经插件服务调用时保留兼容更新的状态。已覆盖自动注册、异步版本租约、失败隔离、连续更新及恢复测试；任意 TypeScript 语法、自动结构迁移和全部业务模块覆盖尚未完成。范围与升级验收见 [源码热补丁](source-hot-patches.md)。

| 状态 | 含义 |
| --- | --- |
| 已验证 `verified` | 项目内有完整实现、配置/诊断入口和自动化契约测试；外部平台仍可能要求账号、登录或真机环境。 |
| 实验支持 `experimental` | 代码链路和配置入口已经存在，也有局部测试或扫描诊断，但真实外部系统的端到端兼容仍需要按环境验收。 |
| 人工接力 `stub` | 只有有限集成，例如打开应用、复制 prompt 或生成交接文件，不应宣传成可靠后台投递。 |
| 设计中 `planned` | 只存在方案或计划文档，当前代码没有对应闭环。 |
| 历史参考 `historical` | 记录旧路线、调研或交接过程，不代表当前主链。 |

成熟度是项目自身扫描接口使用的状态，不等于第三方平台的生产认证。

## 当前主链

```text
Message Adapter / Manager Entry
  -> JSONL Event Store
  -> RouteDecision
  -> AgentPacket
  -> Agent Adapter
  -> Outbox / Reply
```

RabiRoute 负责消息进入、规则匹配、上下文包装、处理端投递、回复路由和审计。处理端负责回答、执行、工具调用和自己的会话状态。

### 页面读取与恢复

启用相应插件时，Agent 会话、消息账号、设备互联和语音设置可以独立打开。角色列表与聊天按需读取角色数据。页面遇到短时读取故障会保留可用内容，并在受影响的区域提示重试。撤销访问权限会使对应的旧预览失效。

## 消息入口

语音入口当前会把整段 RMS 与峰值连同时间、来源、模型和完整分段保存一次到主机通用消息，再复制为各角色自己的历史/上下文快照。两项响度字段只描述音频，不扩大主机身份判断边界。

仓库另提供多个 TTS 声音合成单 WAV 的本机声纹预检；它验证组合文件内的分段提取和聚类，但显式边界不是 ASR 自动分人证据，合成结果也不具备真人正式校准资格。

| 入口 | 状态 | 实际边界 |
| --- | --- | --- |
| NapCat / OneBot | 已验证 | 每条 Route 可绑定多个 NapCat 实例，多个 QQ 可在同一条 Route 内各自独立登录、各自持有端口与工作目录。Gateway 子进程通过 WebSocket 接收 QQ 群聊和私聊；Manager 可扫描、绑定、隐藏启动、重启、移除和修复各 Route 的 NapCat。Route 卡片通过 Manager 代理快速登录、密码登录、扫码登录、腾讯验证码与新设备确认，不再要求打开 NapCat WebUI。OneBot HTTP 用于状态查询和外发；合并转发消息会展开为文本/媒体证据。收到的 QQ 图片会立即保存为本机附件；下载失败会保留明确的不可用状态，不让处理端把图片当成已经看过。 |
| 角色自动化 | 本机实现与自动化测试已验证；长期运行待继续观察 | 角色规则统一支持消息或定时触发，并可通知 Agent 或运行受限本机脚本。旧消息模板规则兼容迁移；配置好的脚本可以直接运行，只能来自角色 `scripts/` 目录，Agent 与脚本结果分开记录。 |
| 外发语言风格风控 | 本机实现与自动化测试已验证 | 角色可绑定语言风格 Skill。`/api/agent/send` 默认校验；失败时在 Outbox 前返回原因，同一 `deliveryId` 可用 `styleValidation=0` 二次确认。通用校验 API 与 Codex Hook 复用同一规则；Hook 只提示。 |
| 定时任务运行入口 | 已验证 | Gateway 子进程承载定时角色自动化；支持间隔、时间窗口、每天指定时间和单次指定时间。通知 Agent 时可选在固定 Codex 线程忙碌时跳过；脚本动作运行所属角色目录内已配置的脚本。 |
| 角色面板 | 已验证 | RabiRoute Desktop 与 WebGUI 共用的内置本地入口，不是独立网络 listener；使用固定 `role_panel_message` 规则，记录写入角色目录的 timeline。 |
| 系统截图与角色投递 | 代码与自动化测试已验证；Windows 实机验收待完成 | WebGUI“设置”页可保存 RabiRoute Desktop 的系统截图开关、全局快捷键和 Windows 登录启动。截图预览支持附加文字并选择已激活角色，图片和文字复用角色面板入口；Codex/DSH 通过图片路径接收真实图片输入。 |
| 界面主题 | 代码与自动化合同已验证；WebGUI / Desktop 安装包实机验收待完成 | 主题保存在主机级 `data/desktop/settings.json`。`theme`、`webTheme` 与 `customThemes` 分别保存 Desktop 选择、WebGUI 选择和共享自定义声明；浏览器旧主题键仅做一次迁移。自定义编辑器校验色值与文字对比度，两端从同一受限声明生成 Web token 与 Qt 样式。 |
| 首页与导航 | 浏览器示例数据及主机只读验证 | 续接原 Agent 会话、处理待回复、为支持远控的电脑打开入口。首页卡片和菜单保存在当前浏览器。 |
| 桌面小组件 | Windows 托盘与 WebGUI | 编辑三个内置组件，创建、导入和分享时钟、便签、纪念日、相框。[组件规范与示例](../widgets/README.md) |
| 任务完成 TTS Hook | 自动化执行与去重合同已验证；设备播放按环境验收 | 在角色自动化 Hook 配置 TTS 播报，与群消息共用事件投递规则和 Outbox 回执；使用所选路线的角色声线与自动播放设置，默认新建规则关闭。 |
| 角色桌宠 | 代码与自动化合同已验证；Windows 安装包和多实例动效实机验收待完成 | Manager 单点持有一个角色的全部动画素材与播放规则、角色名称、逐角色绑定和设置；素材集中在 `desktop-pet/animations/`，由 `desktop-pet/animations.json` 描述，旧动作包目录只在合并时读取、不修改也不删除。WebGUI 调用同一公开 API 编辑并试播，Qt Desktop 按 `library` 包为每个已启用角色创建一个窗口，并只消费匹配角色的任务结束事件。没有可用素材的旧启用记录不会生成空窗口。 |
| 滑词菜单 | 代码与自动化测试已验证；Windows 实机验收待完成 | WebGUI“设置”页卡片“开启滑词菜单”。支持鼠标拖选和 `Shift` 键盘扩选；悬浮条按选区范围横向居中，向上拖选放上方，向下或同一行拖选放下方。Unity 编辑器在 UI Automation 不可用时发送受保护的临时复制并恢复原剪贴板；无系统插入符时使用同一窗口最近一次点击位置。点击才执行；关闭“滑词朗读”后只保留“投递至”。 |
| 跨角色消息 | 自动化合同已验证；待真实双角色 Desktop 验收 | `GET /api/personas` 提供不含正文和本机目录的角色列表；`POST /api/personas/:personaId/messages` 校验 AgentPacket 注入的 Route + 角色绑定凭据，并复用目标 Route 的固定 `role_panel_message` 链。请求必须带稳定 `deliveryId`；同 ID 同内容复用回执，内容变化返回冲突。目标有多个已启用 Route 时必须明确选择，给自己发送和超过 8 跳都会拒绝。普通回复不会自动返回来源角色，回复时必须显式反向投递并沿用会话关联字段。 |
| 计划审批事件 | 已验证 | 审批意见落盘后由 Manager 生成独立 `plan_feedback` 系统事件；不依赖可编辑消息规则，不写聊天 timeline/会话账本，不注入最近消息。 |
| Manual trigger | 已验证 | Manager API 和日志诊断页可真实触发 `manual_trigger` 或 heartbeat 规则；它不是消息适配器。 |
| Remote Agent | 实验支持 | Manager 作为 v3 出站控制端扫描并连接远端 bridge，使用密码挑战握手，支持任务、事件和双向文件；Gateway 子进程只显示占位状态，不另开 listener。 |
| RabiSpeech 语音消息端 | 实验支持 | RabiSpeech 只维护一份 ASR/VAD、声纹处理和 FIFO。Android 手机/眼镜与独立语音客户端一样只持续传 PCM，不切句、不跑模型；PC 对手机流完成处理后只投 `rabilink` Route，本机/普通远程声卡只投 `speech` Route。每段转写先写一次主机级语音消息库，各绑定角色再分别写自己的原始记录和会话上下文。主机只保存不透明声纹/聚类证据，不判断声纹是谁或谁是“用户”；手机回复默认回原设备。正式自动声纹只接受显式确认的真人私有数据集及完整哈希门禁报告，合成 TTS/旧报告始终只作预检。标准安装不含语音环境或模型；模型管理页可列出允许清单并逐个下载权重，但“已下载”不代表独立运行环境或真实推理已经验收。 |
| FenneNote | 已退役，配置迁移到语音服务 | 新增入口和独立运行入口已移除；旧语音配置读取时转换为 `speech` / `tts`。历史来源标识与转写记录保留。 |
| 小米音箱 / 小爱 | 已退役 | 新增菜单、快速配置、规则分类、运行注册和检测入口已移除。旧配置字段和消息来源标识仅用于兼容读取；旧 Route 应移除该适配器，按需使用米家。 |
| 米家 / Xiaomi Home | 实验支持；自动化合同已验证，真实 Home Assistant 待验收 | 它是独立的 `xiaomiHome` 消息端。当前 Route 的米家消息适配器页分为 Setup 和设置两个标签：Setup 管理部署、登录与连接，设置管理事件、设备控制和录像；切换标签保留未保存的输入；令牌只进入一次带 lifecycle fence 和 `Idempotency-Key` 的请求，随后由 DPAPI/AES-256-GCM 保护，Route、设置、日志和 API 不保存或回显它。候选地址和令牌一起验证，支持 HTTP 和 HTTPS；`allowInsecurePrivateHttp=false` 时禁止非回环 HTTP，`allowPublicBaseUrl=false` 时仅允许回环或私网 IP，全局 Agent 接入开启且节点凭据与 Agent 身份通过认证时，远端 Agent 可访问与本机相同的公共配置、部署、设备和录像 API；未认证访问不获得该权限，局域网 WebGUI 的例外仍只覆盖配置。异步操作持续检查请求原租约；录像读取复用已认证的 Manager 连接，不默认要求额外读取令牌。当前实现仅支持一组本机 Home Assistant 账号。 |
| RabiLink | 实验支持 | 同时存在本地兼容入口、全局 Relay Runtime 和 Route worker；Android 手机/眼镜通过 Relay SSE 收到队列事件后按 cursor 单次补漏，音频只传 PCM，PC 完成 ASR 后进入主机通用语音库和选定 RabiLink Route；主动消息与回复走独立 Relay 下行队列。明确目标下行在 `delivered` 前不按 TTL 删除，手机持久补传 `delivered/played/playback_failed`，而 `played` 只能由手机/眼镜各自 AudioTrack marker 产生。Rokid AIUI AIX 的宿主只提供整包 HTTP、没有 SSE/WS/分块回调，为保证前台主动消息功能保留 25 秒长等待这一受控例外。代码回执闭环已完成，手机/眼镜实际扬声器和穿戴设备仍需真机验收。 |
| 智能手表 / 手环健康消息端 | 实验支持 | `wearable.health` 结构化观测进入按角色分日的健康时间线；Manager 可查询当前状态、历史和摘要，阈值/冷却命中后以 `wearable_health_alert` 投递 Agent。Android 可选 Health Connect 或 PC ADB Companion；Companion 由唯一 Host 下的 Manager Plugin Kernel 与 generation-scoped process lease 持有，动态 READY URL 经 `/meta` 和双身份 header 围栏，不再拥有登录计划任务或固定 Manager 端口。小米真机已闭环心率、睡眠会话、阶段、睡/醒状态、去重和查询；无需 ADB 的 MiWear SPP 直连仍未作为默认采集器。 |
| 通用 Webhook | 实验支持 | 接收没有专用适配器的外部 POST；已有命名平台应使用自己的适配器，以保留日志和回传语义。 |
| 企业微信 / WeCom | 实验支持 | 使用 `@wecom/aibot-node-sdk` 的智能机器人 WebSocket 长连接，支持群消息进入和 Outbox 回发；需要真实 Bot ID/Secret 验证。 |
| 微信机器人 | 实验支持 | 腾讯 iLink 官方机器人入口，支持本人扫码、邀请绑定、验证码、退出登录、受保护的会话恢复、文字和媒体接收、原生图片及视频发送、文件发送与输入状态。真实微信收发由隔离联调验收。 |
| 飞书 / Feishu | 本地实现已验收，待真实凭证联调 | 独立应用事件回调，支持 URL challenge、原始请求体签名校验、Encrypt Key 解密、按 `event_id` 持久去重、按 `chat_id` 隔离上下文并向来源 chat 回发文本。缺少应用凭据或事件订阅确认时监听与出站均关闭；未使用群机器人 Webhook。 |

`disabled` 只是兼容配置值，不是一个消息入口。

## 路由与上下文

- 一条 route 可以配置多个消息适配器、每适配器输入/输出 policy、多个 Agent adapter、pipeline、工作目录和角色绑定。
- 路由规则保存在角色根级 `personaConfig.json` 中；多条 Route 绑定同一角色时复用同一套规则、语音关键词和上下文额度。无角色 route 会生成默认规则；角色面板规则始终存在。
- 当前 route kind：`private`、`group_message`、`direct_at`、`direct_reply`、`indirect_reply`、`heartbeat`、`manual_trigger`、`role_panel_message`、`plan_feedback`、`voice_transcript`、`rabilink`、`wearable_health_alert`、`wecom_message`、`weixin_message`、`feishu_message`。
- `RouteDecision` 只负责规则匹配；`forwarding.ts` 遍历 active route profile、写审计并投递每一条命中规则。
- `AgentPacket` 会注入事件、普通消息端在当前角色/逻辑消息端/会话下的最近双向消息、角色与相对路径、计划/记忆/技能索引、必要读取项、日志路径、明确发送 API、`sendRequestJson` 和只读来源 `replyContext`。普通消息按“最近消息 → 本轮消息 → 当前讨论与引用证据”的顺序呈现；发送模板包含精确 Route、渠道和目标参数，来源上下文不参与目标推断。当前 Route 启用时，`replyContext` 还包含只绑定该 Route 与角色的跨角色投递凭据。持久计划秘书开关开启且已经绑定任务时，还注入每个槽位的完整 ID、名称、workspace 和分配规则。Heartbeat 与 `plan_feedback` 固定省略历史段。
- 持久“协助处理计划”任务是计划管理秘书，不是业务执行 owner。Route 可以用独立勾选开关启用或暂停秘书；暂停时保留完整任务绑定，但不再向角色注入秘书槽，也不自动套用秘书模型。Manager 通过 `codexPlanAssistantModel` 为当前 Route 的全部秘书维护一个统一模型，默认 `gpt-5.6-terra`，秘书数组不再各自保存模型；显式指定某一轮模型时仍尊重调用方选择。计划用独立 `secretaryBinding` 保存负责秘书，`taskBinding` 始终只指向业务任务。WebGUI 引导/审批同时投给业务任务和负责秘书；业务任务完成、普通进展和状态变化优先直达秘书，不再默认唤醒主角色。每次引导或审批都要求业务任务用固定 `response-<feedbackId>` 写处理结果；Manager 启动后扫描 `pending/failed` 记录时，先认领这条关联结果，再用原 `feedbackId` 回读绑定任务。已接收只补写回执，任务仍在运行则等待，确认缺失才在本次 Manager 运行期补投一次。Desktop 已接收但 IPC 返回超时时，Manager 会短暂轮询读回；仍在处理的记录保持 `pending`，不会立即记成失败或重发。秘书消费结果、更新计划/记忆并续投业务任务；只有需要决策、批准、授权、补充输入、跨计划裁决、完整收尾或安全外发复核时才升级给主角色。秘书及其临时子 Agent不得修改业务文件，实际调查、实现和验证由业务任务完成。代码、配置和契约测试已覆盖，真实 Desktop 多任务纵向验收仍未完成，因此该能力仍为实验状态。
- Codex Desktop 投递按完整 `threadId` 分片调度：不同任务可以并发进入 Desktop IPC，同一任务即使两次投递指定不同 workspace 也保持顺序，避免两个请求同时尝试启动新 turn。Manager 读取或更新单个计划时按计划 ID 直达标准文件，只在兼容旧的非标准文件名时回退到目录扫描；不同秘书不再因为单计划操作重复读取全部计划和全部审批记录。
- 消息组处理为实验能力。Codex Agent 开启 `messageProcessingAgents.codex.enabled` 后，聊天消息默认先写入原始记录和角色会话记录，再按停顿形成可恢复消息组，不提供逐消息端关闭开关；ASR/语音转写和结构化事件仍直接投递。调度按总分排序：群消息引用到某条 Agent 外发消息时，会按消息端、平台消息 ID 和 Route 反查发送会话，并给池内相同完整会话 ID 增加最高单项权重；原消息组、同消息端、同会话和同说话人的熟悉度仍同时计分。`messageProcessingAgents.codex.maxAgents` 可把池限制在 `1–32` 个任务；达到上限后即使任务正在运行也继续复用已有任务，设置为 `1` 时固定使用“协助处理消息1”。降低上限只从 Route 池状态移除超额任务，不删除 Desktop 任务；历史记录保留原处理者，之后产生的计划进展通知和计划/记忆回调提醒会按当前池重新选择，不再投递给已移除的旧任务。旧回执没有发送者、没有匹配池内任务或查询失败时，不会阻塞消息，只按其余分数选择。只有 Codex 当前明确为 `idle` 的任务参与普通空闲复用；`notLoaded` 的已有任务会由 Desktop 正常加载并继续使用。Desktop 离线或当前状态无法读取时，消息组保留并重试；未设置上限时按默认值 `1` 运行，不会动态扩容。任务以角色名称稳定命名为“协助处理消息”，多任务时使用从 1 开始的编号，已有旧名称按原任务 ID 改名，不改变 owner。`agents.json` 只保存任务身份和初始化信息，熟悉度恢复线索另存 `routing-affinity.json`，active/idle/notLoaded 始终来自 Codex 当前状态。消息处理轮次使用 `gpt-5.6-luna` / `medium`。交付期间新到的片段会保留为同组补充，不随上一批确认而删除。明确私聊、直接 @ 和直接回复默认需要给对方一个可见回应，即使本轮不建计划或暂不实施，也要说明已经理解的安排、下一步由谁做和继续处理的条件；“不需要计划操作”不能替代“是否需要回复”的判断。普通群消息仍按行动分配、方向纠正、风险和既有承诺选择性回应，避免逐条刷屏。恢复时会重新校验磁盘状态；缺少可推导的运行字段时使用安全默认值，缺少消息身份、会话或内容等必要字段的分组不会进入调度。“消息处理 Agent 模式”“计划协助会话”和“Hook 管理”由处理端能力声明控制：Codex 三项全支持，DSH 与 WorkBuddy 支持消息处理与 Hook 管理，计划协助会话仍限 Codex 与 DSH。未声明对应能力的 Agent 卡片不显示这些设置，其配置也不会保留。自动化测试已覆盖恢复、去重、离线等待、`notLoaded` 复用、并发补充、引用发送会话加权、数量上限和 HTTP 投递；真实群聊/私聊及四类 Agent 联调仍待验收，因此不是已验证能力。
- 启用 Codex 消息处理 Agent 后，Manager 会保存独立的消息发送需求状态，并在 Route 配置页显示消息处理看板。直接 @、直接回复、私聊和计划进展通知属于必须处理项；普通群讨论仍由消息处理 Agent 判断是否参与。看板直接读取同一份 Manager 状态，显示消息组停在哪一步、当前处理任务、转交目标、不回复原因、Outbox 发送回执、失败和超时。消息投递先列出较宽的最近双向消息，再给出当前来源消息，并让完整引用链和最近五分钟内最接近的讨论片段紧跟当前消息；QQ 图片以 Codex Desktop 可读取的本机图片附件发送。处理结果必须逐项记录已经核对的来源消息 ID、引用链 ID 和附件观察；图片不可用时只能重试或转交，不能凭文字猜测后直接回复。回复前还必须读取最新的有界双向消息，并把审核绑定到上下文版本、完整发送会话、目标和正文；群里出现新消息、已有 Agent 回复、需求状态变化或发送内容变化时会失败关闭。主角色或其它 Agent 回复同一来源消息时也不能绕过需求关联。只有 `status=sent`、发送渠道与原消息端一致，且 QQ 等渠道带真实平台标识时才算完成；TTS 成功不能关闭 QQ 发送需求。计划与来源消息通过结构化转交中的 `planId` 关联，之后通过统一计划写入接口产生的状态、当前步骤、下一步、等待事项或步骤进度变化会自动生成通知需求。来源证据和发送前上下文审核已通过相关单元测试和后端构建；看板 WebGUI 本次没有改动，真实平台发送与长时间运行仍待验收。
- 角色 `recentMessageLimits` 对普通消息端分别限制 `0–200` 条，默认 `12`；`0` 只关闭注入。Heartbeat 始终按 `0` 处理。统一账本 `conversation/current.jsonl` 没有条数上限，时间归档位于 `archive/<n>~<m>.jsonl`，自动上下文不读归档。
- 一条 Route 可以保存多个 Agent 端，但已匹配的普通消息只投递给 `primaryAgentAdapter` 指定的主控 Agent；主控是 Codex 时直接 `steer/start` Desktop owner。主控失败时不会自动切换到其他 Agent。Heartbeat 可专门配置忙碌跳过，语音可专门配置热/关键词投递。
- Delivery replay 已实现：真实投递会写 `delivery-replay-ledger.jsonl`，可按 attempt 或消息记录重新进入投递链。
- 角色路由 dry-run / AgentPacket 预览仍是设计中功能，当前 WebGUI 没有无副作用预览 API。

## 处理端

| 处理端 | 状态 | 实际边界 |
| --- | --- | --- |
| Codex | 已验证 | 真实消息只通过 Desktop IPC 投给 Codex/ChatGPT Desktop 任务 owner。有效任务 ID 定位既有任务，每次投递单独指定执行目录；任务保存的默认 cwd、Desktop 改名、索引标题滞后或 goal 完成都不会触发重复创建。任务未加载时用 deeplink 唤醒并重试，失败时不启动备用 Runtime。app-server 只用于空任务元数据 bootstrap。 |
| 局域网 Rabi Agent | 实验支持 | `apps/rabi-agent/` 连接其他电脑的 Codex/DSH 既有任务，分别使用 Desktop IPC 与 DSH 本机会话接口。一次性票据换取独立节点凭据；已有鉴权连接默认可调用全部公开 Manager API，无需逐 Agent／会话登记或受限 API 资格表。电脑操作由目标原 owner、真实能力和用户可见设置执行；原结果查询与清理保留。更新校验固定发布公钥指纹、Ed25519 清单签名与文件哈希。真实双机、群文件发送及旧节点迁移仍需验收；见[接入步骤与边界](lan-rabi-agent-bootstrap.md)及[电脑控制](user-guide/computer-control.md)。 |
| DeepSeek Harness | 实验支持 | 已实现 apiproxy Endpoint、工作目录和会话扫描，支持按完整 ID 续投、按名称 + 工作目录解析、唯一最新同名会话选择、零匹配幂等创建、改名、保存绑定和自动初始化。DSH 可作为主角色、消息处理 Agent、计划秘书、独立记忆整理 Agent 或业务 Agent；`RabiRoute Agent` 插件提供线程桥、外发、计划、记忆、消息处理和 Agent 间通信工具，DSH 也使用统一来源身份和消息投递合同。代码、WebGUI 和插件测试已覆盖；匿名测试 profile 已通过连续投递、Manager/DSH 重启读回、计划秘书、消息处理、独立记忆整理、正式回复和无效 Endpoint 失败关闭。独立扫描可读取 `RabiRoute Agent` 的运行状态、版本、Manager 地址、通信约束和三个模型工具，并诊断插件缺失、未激活和版本不匹配。发布包与全新环境回归待完成。 |
| Copilot CLI | 实验支持 | 调用本机 Copilot CLI，使用独立 session name 和 cwd，记录输出和状态；扫描接口明确提示尚未完成连续同会话端到端烟测。 |
| Claude Code | 实验支持 | 以本机 `claude` CLI 为唯一执行 owner，按完整 UUID 绑定会话：`--session-id` 建会话、`--resume` 续投，返回的 `session_id` 必须与预期一致，否则按 session-mismatch 失败。只读扫描 `~/.claude/projects/<cwd>/<session>.jsonl` 与 `~/.claude.json`，登录态优先 `claude auth status --json`。Claude Desktop 与 Cowork 会话明确不可投递。本机未安装 CLI，扫描、绑定、投递与失败分类有 41 项单测，端到端未跑。 |
| OpenClaw | 实验支持 | 只读探测 QClaw 内置的 OpenClaw 运行时，经 Gateway（默认 `ws://127.0.0.1:18789`）或 `openclaw agent` 投递。`openclaw agent` 在网关失败时会静默回退到 embedded 本地运行时，本适配器把该标记判为失败，不把本地执行当作网关投递成功。不代启动网关、不代批准设备配对。本机网关未启动且设备 scope 待批准，两条消息未跑通。 |
| Qoder | 实验支持 | 同时识别国际版 `~/.qoder` 与国内版 `~/.qoder-cn`，逐项标注 variant。会话真源是 `logs/sessions/<projectKey>/<sessionId>/segments/*.jsonl`（`projects/` 只有空目录），cwd 取 `session.config.loaded.data.project_root`。以 `qodercli` 为真实 owner；CLI 未安装时只扫描不投递，且绑定了会话却没配续接参数时直接失败（`QODER_RESUME_UNVERIFIED`），绝不静默新开会话。 |
| opencode | **已验证** | 用 `opencode run -s <sessionId> --format json` 投递；扫描走 `opencode db` 查询 SQLite，因为 `session list` 只列当前目录所属项目。已真实跑通扫描 → 保存绑定 → 同一会话连续两条消息 → 读回结果 → 制造失败并验证诊断，两条真实回复为 `RabiRoute injection OK.` 与 `RabiRoute repeat injection OK.`，同名会话数仍为 1。 |
| CodeBuddy | 实验支持 | 腾讯 AI 编程 Agent（`@tencent-ai/codebuddy-code`），与 WorkBuddy 办公工作台是两个产品。用 `-p --resume <id>` 投递，消息走 stdin；会话真源是 `~/.codebuddy/projects/<slug>/<sessionId>.jsonl`。该 CLI 认证失败时退出码为 0，因此只以原生会话记录为回执，不以退出码判成功。已实测同会话续投与确定性 ID 幂等；本机登录态失效（401），成功应答未验证。 |
| Cursor CLI | 实验支持 | 以官方 `cursor-agent` 为 owner，`--resume=<chatId>` 续投、`--workspace` 指定工作区；该 CLI 没有 `--session-id` 与 `--cwd`，`npm i cursor-agent` 是无关第三方包。扫描区分 CLI 与桌面端，未安装时给安装命令、官方文档与重启提示。本机未安装，续投与投递只在 mock CLI 上验证。 |
| Gemini CLI | 实验支持 | 用 `gemini -p --output-format json` 投递，会话存储 `~/.gemini/tmp/<project>/chats/`。`~/.gemini` 是 Google 多产品共用父目录，本机只有 Antigravity 数据，适配器显式排除 `antigravity/`、`antigravity-cli/`、`config/`。实测认证失败退出码为 0、`--resume` 缺失会话返回 1、`--list-sessions` 需要认证，因此扫描只读文件、失败按 `error.code` 判定。 |
| Trae | 实验支持（运行时无 CLI 时降级为占位） | 唯一真实路径是 `traecli exec` 一次性子进程，消息只经 stdin。`traecli exec` 没有 `--resume`，`resume`/`fork` 只属交互模式，因此不声明会话能力、不渲染会话下拉，每次投递都是新会话。Trae IDE 只作人工接力，开源 `trae-agent` 是独立产品，都不作为回退路径。 |
| Aider | 实验支持 | 以 `aider --message-file` 一次性子进程投递，正文只走文件，避开 Windows argv 限制。Aider 没有会话概念：无 `--resume`/`--session-id`，`--restore-chat-history` 只是把历史重放进一段新对话，因此不绑定会话、不渲染下拉，每次投递都是新对话。默认加 `--no-check-update --yes-always --no-auto-commits`，在非 git 目录再加 `--no-git`，避免自动升级、自动 `git init` 和自动提交；启动前先查模型凭据，缺 key 直接失败而不进入 OpenRouter OAuth。 |
| OpenHands | 实验支持 | 真实 owner 是 OpenHands Agent Server 的 REST（默认 `http://127.0.0.1:8000`，头部 `X-Session-API-Key`）：`POST /api/conversations/{id}/events` 续投、`POST /api/conversations` 新建。客户端自带 `conversation_id` 时服务端返回 200 且不重发首条消息，天然满足只创建一次。409 表示消息未保存，429 表示已保存但未起跑（应改调 `/run`，不重发）。`pip install openhands-ai` 不产生 CLI，Canvas 与 Docker 都只是同一个 Agent Server 的宿主，因此只实现一条 REST 路径。 |
| Cline | 实验支持 | 官方 CLI `cline`（npm，Apache-2.0）提供 headless：`--json` 输出 NDJSON、`--cwd`、`-t` 超时，`--id <session-id>` 续接既有会话，`cline history --json` 列会话。CLI 会话库在 `~/.cline/data/db/sessions.db`，与 VS Code 扩展的任务存储是两套，扩展只作查看入口。Cline 是 MCP 客户端而非服务端，`cline hub dashboard` 面板不是第三方注入接口。本机未安装，扫描、绑定与失败分类有 45 项单测。 |
| Qwen Code | 实验支持 | `qwen` CLI（`@qwen-code/qwen-code`）投递：`--session-id` 建会话、`--resume` 续投，回显的 `session_id` 必须匹配。与 Gemini CLI 同源但差异明显：Node 需 ≥22、会话目录是 `projects/<sanitized-cwd>/chats/<sessionId>.jsonl`（文件名即 ID）、审批取值用连字符、失败一律 exit 1 且 `result` 帧没有 `error.code`、`--prompt` 已废弃但位置参数在 `--auth-type openai` 下会丢正文，因此固定用 `--prompt`。 |
| iFlow CLI | 实验支持 | `iflow` CLI（`@iflow-ai/iflow-cli`）投递：`-p/--prompt` 非交互、`-r/--resume <session>` 续接、`-c/--continue` 续最近会话；审批是布尔 flag（`-y/--yolo`、`--default`、`--plan`、`--autoEdit`），没有 `--output-format`，也没有 `serve`/`login` 子命令。会话在 `<IFLOW_HOME>/projects/<项目键>/<sessionID>.jsonl`，项目键由 cwd 折叠生成且不可反解。`--resume` 未经真实执行，因此绑定了会话却没配续接模板时直接失败（`IFLOW_RESUME_UNVERIFIED`），不静默新开会话。 |
| Windsurf | **占位（人工接力）** | 经 635KB 官方文档全文核实：Windsurf 没有 Agent CLI（`windsurf` 最多是编辑器启动器）、没有本地 prompt API 或端口、Cascade 会话不可列举也不可寻址，Hooks 只能观察或阻断（pre-hook `exit 2` 仅拦截），MCP 方向相反（Cascade 是客户端）。因此本端只准备材料（prompt 文件、剪贴板、打开编辑器），不渲染会话下拉、不宣称线程注入、`sessionBinding` 为空。 |
| Kimi CLI | 实验支持 | 现役产品是 Kimi Code CLI（`@moonshot-ai/kimi-code`；旧 `@moonshot-ai/kimi-cli` 已 Archived）。投递用 `kimi --output-format stream-json [--session <id>] --prompt <消息>`；`-p` 不能与 `--yolo/--auto/--plan` 组合（print 固定 auto 权限），因此永不叠加。会话在 `$KIMI_CODE_HOME/sessions/<workspaceId>/<sessionId>/state.json`，退出码 4 表示会话被另一进程占用。`KIMI_API_KEY` 等不会从 shell 读取，必须写 `config.toml`，适配器如实区分「配了方式但没凭据」。 |
| Goose | 实验支持 | 项目已迁至 Agentic AI Foundation（`aaif-goose/goose`）。投递用 `goose run --resume --session-id <id> -i -`（`--session-id` 必须配 `--resume`，否则 CLI 拒绝），正文只走 stdin。会话库自 1.10.0 起是 SQLite `sessions.db`，用 `node:sqlite` 只读查询，官方 `session list --format json` 优先、CLI 失败才回退库读。Windows 配置在 `%APPDATA%\Block\goose\config\config.yaml`。 |
| Crush | 实验支持 | Charm 的终端 Agent。投递用 `crush run --cwd <会话项目> --session <uuid> --quiet`，正文走 stdin；会话是每项目一个 SQLite `<项目>\.crush\crush.db`，用 `node:sqlite` 只读打开，缺库视为该项目无会话且不建库。Windows 数据在 `%LOCALAPPDATA%\crush`、配置在 `%USERPROFILE%\.config\crush`（与 opencode 不同，源码实证）。子会话不可续接，只列顶层。 |
| Amp | 实验支持 | 安装包是 `@ampcode/cli`（旧 `@sourcegraph/amp` 已弃用）。投递用 `amp threads continue <T-…> --execute --stream-json --no-archive-after-execute`，正文走 stdin。线程存放在 Amp 云端，本机 amp 只为该线程执行一轮，因此不宣称本地 desktop owner、不保证任何本地窗口实时可见。默认 `--visibility private`，仅当显式允许才追加 `--dangerously-allow-all`。 |
| AstrBot | 实验支持 | 支持 Dashboard 登录验证、项目/会话扫描、RabiRoute 插件部署和 ChatUI 会话投递；扫描接口明确提示仍需真实连续发送验收。 |
| WorkBuddy | 实验支持 | 0.1.11 提供原生任务列表与历史、普通桌面聊天创建、原 ID 续投和 steer 引导；连接器按实际插件入口定位并支持发行包 Runtime。Windows 原生连接器核完整工作区与任务身份，原未知请求沿原回执恢复。独立实机验收记录冷启动、收件和回复；工具审批、图片读取及桌面 live 刷新仍需各自验证。详见 [WorkBuddy 接入与验收](workbuddy-agent-adapter-plan.md)。 |
| Marvis | 人工接力 | 写 prompt、复制剪贴板并打开/聚焦 Marvis；不能可靠列出、创建或重复注入同一会话。 |

处理端与 Manager 扩展使用共享 SDK 和 Plugin Kernel 的正式注册、发布与撤销入口。Manager 通过 `/api/plugins/catalog` 发布目录，WebGUI 与 Desktop 展示对应入口。发布、替换与失败时保留原实例的合同见[插件生命周期](plugin-publication-lifecycle.md)。

Manager 插件使用 schema/profile v2，明确选择 `in_process`、`isolated` 或 `declarative`。`in_process` 是受信任的同进程执行边界，不使用 VM 时间上限中断同步业务事务；不受信任任务的终止与隔离由进程 executor 负责。`health.live=true` 的 healthy/degraded Manager 可继续提供独立功能；`readyRequires` 对应的 `requiredReady` 表示声明能力是否齐备，缺项是否阻断由目标功能判断。Kernel 先释放 consumer、再释放 provider，Process Lease Registry 按 generation、activation、instance 与 revision 回收所属子进程。

目标 Desktop 任务的命令、文件、网络、权限和工具审批与 RabiRoute 的外部消息 Outbox policy 是两层不同边界。

## Outbox 与明确发送

`POST /api/agent/send` 是唯一 Agent 外发接口，必须提交稳定 `deliveryId`、发送 Agent 的 `sender.agentType + sender.sessionId`、精确 `routeId`、`channel`、渠道专用 `params` 和 `payload`；旧 `/api/agent/replies` 已删除。接口返回 `sent`、`draft`、`blocked` 或 `failed`，完成回执可按 `deliveryId` 查询，也可用渠道与 `sentMessageId` 反查发送会话。

| 输出 | 当前行为 |
| --- | --- |
| QQ / NapCat | 必须明确群/私聊目标；支持 text/image/voice/file，以及把 Markdown 文本在本机浏览器渲染成 PNG 后作为图片发送。图片消息可用有序 `segments` 把文字、图片和 Markdown 图排成一条消息；本地图片逐张检查文件存在、类型和可读性，不设目录白名单。群文件使用 `upload_group_file`。普通群发送可省略 `params.replyToMessageId` 或填空字符串；真实 ID 生成引用回复段，`message_processing` 的实际群回复仍须有效来源引用。引用消息含图片时还必须按原图顺序提交 `replyImageDescriptions`；发送成功后，每张来源图片旁保存同名 `.md` 说明和 Agent 会话映射。 |
| WeCom | 必须提供明确 `params.chatId`；使用 SDK 发送，受 adapter policy 限制。 |
| 微信机器人 | 按 Route 的外发与载荷设置向已识别的机器人会话发送文字、图片、文件和 MP4 视频。使用当前会话上下文并返回实际发送结果。 |
| 飞书 | 仅支持文本，回复到原始 `chat_id`；要求应用凭据、事件订阅确认和 adapter 出站 policy。不会回退到通用 Webhook。 |
| 旧 FenneNote 输出配置 | 读取时迁移到统一 TTS；旧发送通道仅作为转到语音服务的迁移别名，不调用独立 FenneNote 播放服务。 |
| RabiLink | 受 Route policy 控制；必须明确设备 ID 或设备类型，非主动发送还需 `sourceMessageId`。主动下行不需要伪造来源任务。 |
| 角色面板 | 直接追加角色 timeline，可带附件描述。 |

计划页已经支持与 `planId/stepId` 关联的审批意见记录，并可通过独立 `plan_feedback` 系统事件通知 Agent；这只服务于 Agent 维护的计划，不会直接推进计划，也不等于通用、持久化的 Outbox Action Queue。`draft` 仍是 Outbox 的结果和审计状态，不应写成已经完成的统一审批中心。

## Manager 与 WebGUI

- 角色列表、计划和记忆列表、消息渠道、部分会话历史和模型选项使用浏览器会话快照。刷新或重开选择器时先显示上次读取的内容，后台重新校验并更新。快照按当前连接、来源电脑和查询条件区分，最长保留 24 小时。计划与记忆快照只保留首屏标题和时间。消息快照保留有限的列表和文字预览，附件和实时 QQ 消息走原读取入口。账号凭据变更会清除这批快照。
- 远端角色卡片显示来源电脑的消息入口、投递到主 Agent 的自动化规则及暂停状态。悬停在自动化图标上可查看规则名称。Manager 把显示摘要保存在 `data/rabilink/role-overview-cache-v1.json`，按连接和电脑区分。摘要在 1 分钟内直接复用，过期后先显示上次读取的结果并在后台刷新，最多保留 24 小时。规则正文和连接凭据不进入该文件。

- Windows 安装版由唯一 RabiRoute Host 创建一代 Manager 与托盘子程序。两者加入同一 Windows Job；Manager 结构化 READY 身份匹配后才启动托盘，任一子程序异常都会触发有界整代重建，用户退出后不会由任何并行守护入口复活。
- Linux 源码路径由最小 Linux Host（`scripts/linux-host.mjs`）拥有 Manager 生命周期、动态回环地址、`flock` 单实例与状态/重启/退出命令；界面复用 RibiWebGUI，不含 Windows/Qt 托盘、截图和全局快捷键。详见 [Linux Host](linux-host.md)。
- Manager 在操作系统分配的回环端口提供 RibiWebGUI 和 HTTP API，管理 Route 配置、受 process lease 约束的子进程、扫描、日志和全局设置。Windows 安装版从 Host 状态或托盘取得本代 URL，不存在固定端口默认值。
- Manager 把需要读取大量语音历史的查询放进独立工作线程；同时最多执行 2 个、排队最多 8 个、单次上限 30 秒，超过容量或时限会明确返回 503/504，不再让主 HTTP 线程长时间失去响应。带时间范围的语音查询先根据归档索引排除不相交文件，再读取正文；同时到达、查询范围相同且不需要正文的语音统计只执行一次扫描。`GET /meta` 的 `readWorkers` 可查看当前执行数、排队数和上限。
- 完整 Route 诊断只从 JSONL 文件尾部读取有限记录，并在同一次响应中复用相同文件的读取结果。Manager 同时限制请求头接收为 10 秒、请求接收为 30 秒、Keep-Alive 空闲为 5 秒，并限制单连接最多 100 次请求；这些值可从 `GET /meta.httpLimits` 查看。
- 局域网 WebGUI 默认开启，主机会在 `data/Config.json.webguiLan` 生成并保存独立访问密钥。控制台可关闭局域网访问或轮换密钥。开启时从本机 `localhost/127.0.0.1` 打开的页面会自动重定向到优先局域网 IP，并保留当前 Route 和页面。非本机的 Manager API、SSE 和私有资源请求必须携带 `webgui_token` 或专用请求头，静态登录壳本身不授予读取权限。开关和密钥只能由运行 Manager 的本机通过回环或自己的局域网地址管理，其他设备仍被拒绝；左侧“当前路由”切换会重定向 `#/routes/<Route配置名>/overview` 或 `knowledge`，控制台可复制对应完整链接。
- 已登录 RabiLink Relay 管理后台后，可从 `https://<Relay>/manage/<账号>/<RabiGUID>/` 访问目标 PC 的完整 WebGUI 控制面。普通 API、图片、附件、音频、文件下载和视频 Range 经应用 token 认证的 PC worker 转发；Manager SSE 经独立事件通道实时推送。管理 Cookie、RabiLink 应用 token 与局域网 `webgui_token` 保持三个独立边界。
- WebGUI 当前有：控制台、消息适配器、角色配置、计划与记忆、语音服务、模型管理、日志诊断和使用手册。模型管理是主机级页面，不随当前 Route 切换；快速配置向导可以选择消息入口、处理端和角色。
- 在「日志诊断 → 消息记录」查看当前角色的消息，可从侧栏切换角色。
- WebGUI 首次进入先读取包含完整 Route 配置但不包含日志、消息文件和角色全文的轻量状态；控制台、消息适配器和日志诊断页再按需补取完整运行诊断。角色页只显示最多 420 字的正文摘要，点击“查看完整正文”后进入独立 Markdown 阅读页；两页通过受控的角色文件接口读取当前 `persona.md`，不再把所有角色全文塞进每次 `/gateways` 首屏响应。
- 性能页从 Manager 的有界原始缓存和最长 48 小时的增量汇总读取数据，不为页面读取强制写盘或重复解析 JSONL；语音页的只读文件和设备扫描移到工作线程，音频流事件按索引倒序限量读取。首屏同时请求主题、轻量 Route 状态、元信息和网络选项，日志诊断不再等待这些互不依赖的请求串行完成。
- 角色数据同步已退役，旧按钮、Changed Files 预览、手动同步和冲突工作台不再是当前入口；不是保留实现后关闭开关。通过 RabiLink 在目标电脑访问角色与数据，不创建同步副本；见[退役说明](persona-data-sync.md)。
- “身份定位”分成“已识别身份”和“未识别身份”：前者按人汇总已确认的 QQ、微信、声纹及其他消息端账号，后者按 QQ、微信、声纹等消息端分别展示尚未确认属于谁的账号，不按昵称自动合并。已识别人物使用整张卡片作为入口，打开后可在同一个界面维护基本信息、消息端账号、说话习惯和关系；界面不再使用三点下拉，也不把关系分成长短期两类。声纹可显式关联到一个已确认身份，也可从身份详情解除错误关联。语音区域首次进入不扫描最近 24 小时历史；用户点击“刷新归类”或开始“标记下一段”后才读取统计，此后页面打开期间的新录音和关系变化才触发增量刷新。
- “计划与记忆”页按“当前计划 / 近期记忆 / 沉淀记忆 / 已归档”四个标签分开显示内容；当前计划展示 `archiveStatus=未归档` 且其角色状态配置包含 `current` 视图的计划，已归档只看独立的 `archiveStatus=已归档`。Manager 从 `personaConfig.json.planWorkflow` 返回状态 key、名称、说明、颜色、顺序和视图；WebGUI 与托盘不保存固定状态表。页面先按 Manager 排序读取 8 条轻量计划摘要或 24 条记忆，并立即挂载计划摘要；摘要直接提供状态、当前步骤标题、步骤进度、附件数量和更新时间，不等待正文。下滑接近列表末尾时分批读取当前分类，计划每批最多 8 条，记忆每批最多 24 条。也可点「加载更多」读取下一页计划，每次最多 50 条。后续计划页用 `facets=0` 省略首页已取得的状态和标签统计。计划卡接近阅读位置后通过 `detail=preview` 读取计划描述、当前步骤说明、阻塞信息和附件元数据，最多 4 个预览请求并发；图片、视频和 Markdown 附件仍在折叠卡片中直接显示并按低优先级读取。用户展开卡片后再读取完整步骤和审批合同，同时查询 Agent 状态与反馈；“工作留痕”继续单独按需读取版本历史。标签页隐藏时暂停，重新可见后刷新并继续。右侧正文只挂载有界窗口，向下或向上滚动时分批调整，并保持当前卡片的视口位置。
- 计划列表排序支持状态、更新时间、重要程度和紧急程度。更新时间使用时间戳；状态、重要程度和紧急程度都由 Manager 投影为整数等级后排序。重要程度优先读取 `importance`，旧 `priority` 只在读取边界转换一次；紧急程度优先读取 `urgency`，旧计划可由 `dueAt` 转成兼容等级。每个等级的文字和色板独立映射，目录每行只在右侧显示当前排序类型的标签。
- 近期记忆卡片分别显示记录时间和最后实际召回时间，并安全渲染 Markdown 图文；同一条目版本不会在同一轮重复刷新召回时间。记忆整理通过用户配置的定时自动化执行，添加自动化时可选择记忆整理与 Skill 维护模板，结合既有计划、近期与沉淀记忆及 Skill 去重后更新或创建。普通浏览和 Hook 召回不等于写入记忆；提交结果以原回执和目标资料回读为准。
- RabiLink 当前源码页面集中提供主页、节点管理、设备控制和配置；本机、完整主机、轻量节点与已连接手机在设备控制里同一列表展示，行首图标按上报系统区分 Windows、Mac、Linux、Android 与 iOS，电脑行沿用原 owner 的总开关与六项功能设置，旧节点按真实能力继续使用，详见[电脑控制](user-guide/computer-control.md)。本轮源码不构成正式安装、真实桌面或双机验收。实例名/GUID、Relay 连接和 Agent 上传上限在“配置”中管理，超时与本机语音服务地址放在高级连接参数中，旧服务权限和知识表单已退役。目录和局域网访问保留在“设置”，Route 启停仍在控制台。主页方案为紧凑中文原生只读视图：通过 Manager 读取当前应用内电脑名、标识、在线状态和服务，不内嵌管理页面、不要求重复登录、不把 token 返回主页浏览器或写入 URL、不获取 Relay 网页管理员身份；设备对目标 PC 的 `manager` 服务采用同一应用默认允许合同。连接或读取失败不能显示成零设备或首次初始化；管理员另在新窗口 `/manage` 独立登录。各页面的正式安装与真实浏览器交互按运行版本分别验收，不能用本轮源码或自动化测试替代。
- 消息适配器页包含每 Route 单 NapCat 绑定、Remote Agent 扫描连接、外部适配器诊断、Agent 扫描、主控 Agent 选择和 pipeline/工作目录配置。
- 角色页管理 persona、route variables、规则、route kind、regex、定时计划和模板；没有实现设计稿中的 dry-run 预览。
- 日志页展示连接状态、Codex 投递通道和最近日志，并能执行手动触发。Delivery replay 已有 Manager API 和 ledger，但当前页面没有回放按钮。
- 顶栏支持简体中文 / English / 日本語运行时切换。未保存偏好时，日语浏览器自动选择日语；语言状态统一保存在浏览器 `localStorage` 的 `rabiroute:webgui:locale`，并同步 `<html lang>`；它只是 UI 偏好，不写入 route、role 或 Manager 配置。
- 英文和日语界面只翻译登记过的界面文案和动态状态；route/persona ID、规则名、模板、正则、任务名、路径、token、日志和运行数据保留原文。使用手册直接读取 `docs/user-guide/` 中的中文、`_en.md` 英文和 `_ja.md` 日语 Markdown，不维护另一套页面正文。README、文档索引、入门与当前能力页也提供日语版；未翻译的开发专题保留其链接原语言。
- Manager 还提供 Agent thread bridge、Role Knowledge、Remote Agent、多 Rabi 实例、NapCat 管理和 RabiLink 远程 WebGUI HTTP/SSE 代理 API。

## 角色知识与运行数据

- 计划、近期记忆、沉淀记忆、整理 run 和技能索引均有 Manager API 和文件真源；新记忆使用 Markdown，旧 JSON 继续兼容。
- AgentPacket 的 `message_delivery` 与 Codex 的 session、prompt、PreToolUse、PostToolUse 都进入 `RabiContextManager`；生产代码只有这个入口执行角色知识快照。消息入口使用完整上下文，推理期只注入本 turn 新命中的增量。
- Codex 处理端已有 Hook 管理：会话入口上下文在 `SessionStart` / `UserPromptSubmit` 触发，推理期上下文刷新在 `PreToolUse` / `PostToolUse` 触发，计划任务会话完成通知在计划绑定任务输出最终回答后的 `Stop` 触发；Route 还可开启“强制使用 RabiAgent 消息投递接口”，在 `PreToolUse` 拒绝主角色、计划 Agent、计划秘书和消息处理 Agent 绕过 Rabi 操作其它持久任务。四组默认开启，开关只控制 Manager 响应，不改插件注册。
- RabiRoute 投给处理端的非空消息统一携带 `messageSource`，并固定以 `[消息源]`、`[消息内容]` 开头；Agent adapter 接口本身只接收结构化信封。来源类型包括消息端、Agent、计划和系统，各类型必须提交自己的名称与完整 ID 字段。消息内容之后依次是 `contextBlocks` 和 `controlBlocks`，两者不能嵌套消息信封标题。旧 `[投递源]`、旧嵌套信封、旧 Agent 回复和旧重放记录有迁移路径；来源无法还原的旧重放明确显示“历史投递记录”。Agent 必回复请求为实验能力：Agent 互投必须明确 `responsePolicy=required|none`，带正文的 `create` 和 `send` 在 `type=agent` 时都必须提供 Agent 端、会话名称、完整会话 ID 和相同的 `sourceThreadId`，Manager 用实际 owner 名称覆盖旧名称。必回复请求由 Manager 持久化，正式回复必须带 `requestId`、结果和下一步。目标轮次结束仍未正式回复时，Manager 从该轮结束起五分钟后提醒；消息处理转交的正式回复会把原发布任务恢复为继续处理。请求状态机、接口、Hook 拒绝/Stop 处理、插件输出和 WebGUI 构建已通过自动化测试，真实 Desktop 多任务下的持续五分钟提醒仍待纵向验收。
- 实验性的计划会话任务完成提醒已实现：计划用 `taskBinding` 精确绑定 Codex 执行会话，省略 `completionHook` 时默认开启，也可用 `completionHook.enabled=false` 单独关闭。`Stop` Hook 把官方最终回答交给 Manager，再经角色面板 / Forwarding / AgentPacket 提醒同角色 Route 的主角色会话。路由层按 session + turn 去重且不自行修改计划；提醒合同要求主角色在同一轮读取计划、更新计划和记忆、向原 `taskBinding.sessionId + workspace` 续投，或在完成/暂停时释放并重新分配槽位，结束前校验没有可推进但空闲的计划。冲突失败关闭；目前只有代码、HTTP、插件和 mock RolePanel 链测试，尚未完成双真实 Desktop 任务验收。
- 命中记忆会按统一策略刷新 `viewedAt`；同一 turn 的相同条目修订不会重复刷新。只有显式 `memory-consolidation` 手动触发或 Manager API request 才会创建整理 run，提交结果后才标记输入并写入沉淀记忆；当前没有仅凭时间流逝自动启动的后台整理调度器。Codex Route 可把手动触发投给独立“`<主角色任务名> 记忆整理`”Desktop 任务，默认模型 `gpt-5.6-terra`，失败不回退给主角色。
- Codex 插件只转发 lifecycle 事件和注入 Manager 返回值，不拥有绑定、触发策略或知识副本。内部 `preview` 策略无副作用，但当前仍没有 WebGUI 预览界面。
- 运行记录以 JSONL 为主，包括消息、适配器日志、AgentPacket、Outbox、heartbeat、manual trigger、role panel、RabiLink conversation、按角色的 wearable health 时间线和 delivery replay。
- Manager 与 Gateway 的数据变动同时写入 `logs/manager/manager-operations-YYYY-MM-DD.jsonl`，以 owner、action、target、dataSource、outcome、revision/digest 和 trace 字段串联开始、提交、重放、拒绝与失败；默认保留 30 天，写盘失败会在 `/meta.operationalLog` 和健康状态中报告降级。
- 运行期 `data/`、日志、token、真实账号、真实群号和 Cookie 不应进入仓库。
- **角色数据同步：已退役。** 自动与手动同步、合并和同步 API 均不再提供；所有现有数据与历史证据保留。RabiLink 远端角色访问、RPC、tunnel 和独立只读 persona manifest 不属于同步功能，继续保留。本轮源码调整不代表部署或实机验收完成。

<details>
<summary>退役前的实验能力记录（历史事实，不是当前操作指南）</summary>

以下接口、脚本与自动对账描述只适用于旧版本，不应继续调用或作为当前验收项。

- 退役前，多电脑角色同步为实验支持：同一 RabiLink 应用 token 下的 PC 可查询 peers，优先经专用局域网数据面直连，失败后经 Relay 受限中转；JSONL 做集合合并，普通文件按共同基线快进，已知基线上的单边删除可传播，删除/编辑并发或双方修改的冲突保存在 `data/persona-sync/conflicts/`。同一角色、路径、peer、远端哈希、删除状态和基线哈希使用固定证据哈希直接定位，不再为自动去重同步遍历旧冲突目录；历史副本只在用户明确检查冲突时异步归组。可重建 manifest 索引只做一次启动校准，之后由文件事件重算变化路径；事件不可用时才在查询前做一次校准。`PersonaSyncAutoReconciler` 把本机文件变化、peer 上下线和 Relay `ready` 作为唤醒信号，持久保存待对账范围并执行一次 manifest 补漏；目标离线时等待事件，在线临时失败只做有界退避，不运行固定业务轮询。本机 Agent 或角色页可查看远端证据并选择保留本地、采用远端/删除或提交合并内容；处理过程校验本地哈希并保留解决审计，随后仅在两端仍匹配证据时把结果即时发布回来源 peer。冲突控制、索引和自动状态诊断不经 LAN/Relay 暴露。语音消息端账号的兼容归类事件带 `supersedes` 分支关系，多 PC 并发判断会保留冲突头并由角色后续 PUT 显式收敛；同步响应立即返回 `semanticConflicts`。`scripts/test-rabi-persona-sync.mjs` 仍可在两台实体 PC 上执行一次显式同步并留下脱敏 JSON 证据。

</details>

## 不应宣传为当前完成的能力

- 通用 Action Queue / 审批中心和失败自动补发队列。
- 角色路由、RouteDecision 和 AgentPacket 的无副作用 WebGUI 预览。
- Marvis 的可靠后台会话注入。
- 所有 RabiLink 手机、眼镜、手表和小米健康路线的真机生产闭环；仓库包含实现、探针、验收材料和设计稿，但成熟度不等同于核心路由能力。
- 设计/研究/交接文档中的未来 API、UI 和硬件路线，除非代码、配置入口和测试已经存在。

## 事实源

- 配置与类型：`src/shared/gatewayConfigModel.ts`
- Gateway 运行入口：`src/index.ts`
- Manager API：`src/manager/controlPlaneRoutes.ts`
- 消息端成熟度扫描：`src/messageEndpoints/*`、`src/manager/controlPlaneRoutes.ts`
- Agent 成熟度扫描：`src/agentAdapters/managerApi.ts`
- 路由与上下文：`src/plugins/io.rabiroute.endpoint.rabilink/src/forwarding.ts`、`src/routing/*`
- 回传：`src/outbox.ts`
- Codex Desktop owner：`src/plugins/io.rabiroute.agent.codex/src/codexDesktopBridge.ts`、`src/plugins/io.rabiroute.agent.codex/src/codexRuntime.ts`；空任务元数据：`src/plugins/io.rabiroute.agent.codex/src/codexAppServerClient.ts`
- WebGUI：`ribiwebgui/src/pages/*`
- 自动化契约：`src/**/*.test.ts`

### 实验性扫地机云地图文件

米家 Setup 可打开扫码连接页，Manager 提供账号内扫地机目录和有大小限制的原始文件读取，凭据不返回 Agent。自动合同测试通过；具体设备的扫码、下载、解码和物理导航各自验收。真实 pv11cn version-2 文件已完成下载、解密和绘制；支持的文件返回 decoded=true 和地图栅格、房间与位置快照，poseFreshness=unverified、coordinateNavigation=false，不提供机器人音频，见[云地图说明](vacuum-cloud-map.md)。

米家“设备列表”支持登记设备卡片、当前状态／能力查询、参数预演和真实动作测试，复用原接口和回执。扫地机详情可显示自动刷新的云地图；导航与机器人音频未接通。实体目录不等于物理设备目录，详见[使用说明](user-guide/home-devices.md)。

## 通用可靠 Agent 投递（源码接入，运行验收中）

原客户端 SQLite 持久受理、同 ID 恢复、动态地址发现、结果 ACK 去重与 WebGUI 投递记录已接入源码。隔离测试不等于安装/双机验收；Desktop 原生持久幂等和不可变附件扩展仍有明确缺口。[合同与验收范围](reliable-agent-delivery.md)。
