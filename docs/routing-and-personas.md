<!-- docs-language-switch -->
<div align="center">
<a href="./routing-and-personas_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# 路由与角色

> 状态：现行指南。说明 route、role/persona 和处理端的真实边界。

在「消息服务」连接账号。角色模块按需提供身份、记忆和角色专属配置。要编辑角色的触发条件、动作和投递目标，启用「角色与人格」，打开该角色的「角色配置 → 自动化」。停用角色插件后仍能管理独立账号。路由保留消息端、工作目录、会话和投递所需的连接信息，处理端负责执行任务。

- 独立账号可以不选角色。账号名称里的双下划线属于原名。已有角色绑定按角色 ID 和来源电脑识别。
- 设置过自动化规则后，以这份规则为准。空列表表示不执行规则。只有缺少自动化配置的旧数据才从兼容规则读取。
- 已暂停或带条件的通配规则仍负责普通消息。系统不会再附加一条绕过这些限制的默认转发。格式错误的过滤条件会让对应规则暂停，其他格式正确的规则继续工作。
- 修改连接、关联角色和迁移旧数据是不同操作。普通连接编辑保留账号已有的设置。只有符合升级条件的旧角色连接才会在确认后迁移。

连接参数见[路由配置](routing-configuration.md)，消息去向见[自动化投递](automation-agent-delivery.md)。

本机 Route 也可[引用远端 PC 角色](remote-persona-reference.md)（实验实现）：选择同一 RabiLink 应用中的来源 PC 和角色，自动公钥握手后只读远端正文与消息配置，保留本机消息端和处理 Agent；不复制角色目录，不回退到本机同名角色，也不新增完整管理权限。

## 切换电脑与恢复旧连接

- 两台电脑上可以有同名角色。切换后先核对侧栏中的来源电脑和角色，再编辑配置。上次选择暂时读不到时，可以重试，也可以手动选择电脑和角色。
- 打开旧的消息连接时，角色页可用且原绑定仍在，就能进入相应角色的消息设置。角色页停用后，消息端设置仍可独立打开。展开「角色来源 PC」或「绑定角色」时才需要读取相应的目录。
- 保存设置时出现冲突，先记下当前输入，再打开最新配置逐项核对。归档前核对角色、来源和关联路由。操作处理中切换页面后，先查看原电脑上的结果。
- 「桌面设置读取」默认等待 15 秒，可在超时设置中调整。它只影响新发起的读取，已有保存请求仍沿用原操作编号。

「消息账号列表读取」和「操控记录会话标题读取」分别默认等待 15 秒，可在超时设置中调整。更改仅影响新请求。打开「设备互联」的「操控记录」时，先显示已记录的操作。滚动列表或打开「控制方」筛选时，只为可见的本机会话补读标题。标题读取失败时，可刷新页面重试。

## 给角色配置连接

在「角色配置 → 消息连接器」中直接添加消息端或 Agent。每个本机角色有一份连接配置。

- `data/roles/<RoleId>/connections.json` 保存消息端、端口、Agent、会话绑定和管线设置。角色目录同时保存 `persona.md`、`personaConfig.json`、计划和记忆。
- 旧版的 `data/route/<配置名>/adapterConfig.json` 仍可读取。打开 WebGUI 的「数据升级」，确认后 Manager 会在后台将符合条件的连接配置迁入角色目录，并在线应用配置。迁移保留运行 ID、会话绑定和原日志目录，无需重启 Host。一个角色有多条旧路由时，先核对各自的连接和会话，再合并配置。
- 旧版 Agent 投递规则可以随现有配置继续读取。消息连接器升级只迁移该连接器的存放位置，旧规则可另行按[自动化投递说明](automation-agent-delivery.md)更新。

一个角色目录通常包含：

```text
<RoleId>/
├── persona.md
├── personaConfig.json
├── connections.json       # 保存消息连接器后存在
├── avatar.png              # 可选，也可以是 .jpg / .webp / .gif
├── voice/
│   └── voice-profile.json
├── conversation/
│   ├── current.jsonl
│   └── archive/
├── growth.md
├── scripts/                # 可选；自动化可运行的 cmd/bat/py
├── skills.md
├── skills/
└── prompts/
```

公开示例：

- `examples/data/roles/Rabi/persona.md`
- `examples/data/roles/Rabi/personaConfig.json`
- `examples/data/roles/Rabi/`
- `examples/data/route/main/adapterConfig.json`
- `examples/data/roles/RabiActive/`
- `examples/data/route/RabiLink/adapterConfig.json`

Rabi 示例是 RabiRoute 默认的兔娘看板娘与陪伴型成长角色样例，主要演示 `persona.md`、`personaConfig.json`、`growth.md`、`skills.md`、`skills/`、`prompts/` 和独立路由配置如何配合。其中 `skills/one-plan-one-task-tracking.md` 是不绑定消息平台或具体项目的通用范例：一旦建立任何计划，无论是旅游、调研、设计、实施还是排障，都为它绑定一个正式会话任务并持续追踪到终态。RabiActive 是 RabiLink AIUI 的主动智能样例，配套演示 record-first 会话账本、空闲/周期审阅和任务外主动下行。

## 角色之间怎样联系

对外统一使用“角色（persona）”：它表示可以复用的身份、行为和记忆主体。“角色”只保留在旧字段、目录名和界面自然称呼中，例如 `roleId`、`/api/roles/*` 与 `data/roles/`；本次不迁移这些兼容名称。

Agent 可以先查询 `/api/personas?addressable=true`，再向另一个角色的已启用 Route 显式投递消息。发送身份不是请求正文里的自由字段：Manager 校验当前 AgentPacket 提供、同时绑定 Route 与角色的凭据。角色目录只返回显示名称和 Route 可达状态，不返回角色正文、本机路径或凭据。

这种联系是单向投递，不会自动创建双向聊天。目标角色的普通回复留在自己的角色面板；需要答复来源角色时，必须显式反向投递，沿用会话 ID、引用收到的消息并增加跳数。请求使用稳定 `deliveryId` 防止超时重试造成重复任务；超过 8 跳、给自己发送或目标 Route 不明确时会拒绝。

## 语音、声线与消息上下文归属

| 业务事实 | 唯一真源 | 原因 |
| --- | --- | --- |
| 角色头像 | 角色 `personaConfig.json.avatar` 指向的角色目录内图片 | 头像跟随角色复用，不应在每条 Route 重复配置。 |
| 语音热投递或关键词模式 | `connections.json.speechPushMode` | 决定语音入口是否每段立即投递。 |
| 角色名/称呼/唤醒词 | 角色 `personaConfig.json.speechTriggerKeywords` | 同一角色被多条 Route 复用时应共用同一组称呼。 |
| 普通消息端的自动上下文条数 | 角色 `personaConfig.json.recentMessageLimits` | 同一角色的不同消息端需要不同上下文长度；`0` 只关闭自动注入，不停止记录。Heartbeat 固定无历史输入。 |
| TTS 模型、声线、语言、语速和发声说明 | 角色 `voice/voice-profile.json` | 声音是角色的长期属性，不应在 Route 复制。 |
| 当前双向消息证据 | 角色 `conversation/current.jsonl` | 入站/出站、ASR/TTS、QQ 自身回复和其他端统一记录。 |
| 说话人资料 | RabiSpeech 主机共用 `output/speaker-profiles.json` | 人物资料设置一次后可为后续角色/Route/会议复用；标签仍按 `sessionId + speakerLabel` 手工绑定。 |

热投递开启时，每段 ASR 完成即投递；关闭时所有 ASR 仍记录，仅命中当前角色关键词才唤醒。关键词为空时不回退热投递。普通消息端一旦命中规则则直接 `steer/start`；Heartbeat 的忙碌跳过由独立开关控制。

## 角色头像

在 RibiWebGUI 的“角色配置”页选择角色后，可以上传 PNG、JPEG、WebP 或 GIF，单文件上限 5 MB。Manager 会把图片保存为角色目录内的内容寻址文件，例如 `avatar-a1b2c3d4e5f6.webp`，再原子更新 `personaConfig.json.avatar`。新文件与配置均写入成功后才清理旧的托管头像，因此更换失败时旧头像仍然有效。删除头像不影响 `persona.md`、消息规则、计划、记忆或声线。

头像会显示在 WebGUI 的角色选择、Route 总览、语音角色选择和本地角色面板中。未配置、文件缺失或图片加载失败时，各界面统一回退到角色 ID 首字。Manager 只接受角色目录内的简单文件名，不允许通过 `avatar` 读取目录外路径；`personaConfig.json` 损坏时上传和删除都会失败关闭，不会用空配置覆盖原文件。

## 角色路由模板设计

`personaConfig.json` 里的模板不是单纯通知文案，它是把消息交给角色时的“判断框架”。同一个 `routeKind` 对不同角色、不同场景的意义可能完全不同：同一个 Rabi，在私聊里可以更像陪伴角色；在群里则更像看板娘和路由助手。明确私聊、直接 @ 和直接回复默认需要回应，让对方知道 Agent 理解了什么、接下来谁做什么；“嗯嗯”“收到”“谢谢”、表情、重复消息等纯结束语可以只记录。

网关根据私聊、直接 @、直接回复、回复链和普通群消息等结构提供默认回应要求，但不替 Agent 编写具体回答。Agent 仍要结合上下文判断回应内容和少数静默例外；对应角色的模板和 `persona.md` 可以进一步收窄语气、长度和场景规则。

### 陪伴型模板

陪伴型能力要分场景写。私聊里可以鼓励自然延续关系、回应情绪、轻轻找话题；群聊里即使是偏角色化角色，也通常要先看群聊节奏，不要主动把公共频道变成陪聊场。

群聊回复链模板可以写成：

```text
QQ 回复链提醒：群聊里有人继续回复了 Rabi 参与过的对话。
时间：{time}
发送者：{sender}
被回复消息：{repliedMessage}
当前消息：{message}

请读取 {groupLogPath} 查看回复链上下文，并遵循 {agentRolePath}。
在群里，本角色只轻轻接住和分诊，不主动展开陪聊。
先判断当前消息是否需要继续回应：明确追问、行动安排、方向纠正、有用补充、风险、配置/路由/状态问题都应简短回应，并说明当前理解和下一步。即使不建计划或暂不实施，也不能把它直接判成无需回复。只有纯结束语、重复消息，或已经有人完整回答且本角色没有新增价值时，才只记录并保持安静。
```

积极主动不表示逐条插话。普通群消息只有在分配了行动、改变了方向、出现风险或需要角色接续既有承诺时才回应；需要较长时间处理时先确认收到和下一步，之后只在实际进展、风险、等待条件或需要决定时更新。

私聊模板可以更柔软：

```text
QQ 私聊提醒：有人私下找 Rabi。
时间：{time}
发送者：{sender}
消息：{message}

请读取 {privateLogPath} 查看私聊上下文，并遵循 {agentRolePath}。
私聊里可以更偏陪伴：接住情绪、自然聊天、轻轻找话题，也可以帮助理解配置、提醒、记录或整理下一步。
注意保护私聊语境，不要把私聊内容带到群聊。
```

### PM / 工作型模板

PM、审校、开发助手这类角色也可以订阅回复链，但模板应该强调“先判断是否形成行动”：

```text
群聊回复链提醒：有人继续回复了本角色参与过的任务讨论。
时间：{time}
发送者：{sender}
被回复消息：{repliedMessage}
当前消息：{message}

请读取 {groupLogPath} 查看上下文，并遵循 {agentRolePath}。
先判断当前消息是否带来新增事实、决策、风险、阻塞、验收结论、责任人变化或待办变化。
如果只是确认、附和、礼貌回应或对其他 Agent 写作过程的普通回复，不要继续嵌套打扰；只记录或保持安静。
如果确实影响任务推进，请输出最小必要的下一步：状态、证据、负责人、截止点或需要追问的信息。
```

### 规则选择建议

- 陪伴型角色：私聊可以更主动；群聊订阅 `direct_reply`、`indirect_reply` 时，模板要提醒它先看公共频道节奏。
- PM / 工作型角色：可以订阅 `direct_reply`；`indirect_reply` 建议配合模板降噪，或加 `regex` 只接任务关键词。
- 多 Agent 写作场景：避免让所有角色都无条件订阅 `indirect_reply`，否则容易形成回复链嵌套和重复打扰。
- 普通群消息：优先用 `group_message + regex`，不要空 regex 全量转发。

本地使用时，推荐直接复制示例 data 包：

```powershell
xcopy examples\data data /E /I
```

```bash
cp -R examples/data/. data/
```

也可以只复制单个角色到 gateway 的角色目录：

```powershell
xcopy examples\data data /E /I
```

然后在 WebUI 的路由配置中把 `指向角色` 选择为 `Rabi`。选择角色后，转发给处理端的提示末尾会追加角色文件路径，自动化规则从该角色的 `personaConfig.json` 读取。

项目内还提供了一个开源 skill，用来指导创建新角色：

- `skills/create-rabiroute-persona/SKILL.md`

它说明了如何一起设计 `persona.md` 和 `personaConfig.json`，让角色既有稳定气质，也有对应的自动化规则。

RabiPC 语音输入、角色回复与 RabiSpeech TTS 工作站可参考：

- `skills/rabiroute-voice-workstation/SKILL.md`
- `skills/character-tts-dialogue/SKILL.md`
- [RabiSpeech 本机 TTS / ASR 服务](rabispeech-plugin.md)

语音转录事件使用 `voice_transcript`，但不等于自动 QQ/NapCat 外发。如果用户在语音里明确要求“发到群里 / 发 QQ / 你直接发”，且目标、内容和授权足够清楚，就应进入现有外发流程。角色回复的可见文本和 TTS 文本都必须保留角色语气。
