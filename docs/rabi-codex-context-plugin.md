<!-- docs-language-switch -->
<div align="center">
<a href="./rabi-codex-context-plugin_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# Rabi Codex Context 插件

### 安装与信任

Codex 桌面版在支持 MCP Hook 时选用 0.4.5。首次安装或更新后，打开 `/hooks`，核对来源 `rabi-codex-context@rabiroute-local`、服务 `rabiroute_codex_hook` 和工具 `codex_event`，分别审阅会话开始、提交输入、工具执行前后与结束五项。插件通过标准输入输出复用同一个服务进程，调用工具时不用启动 PowerShell。旧 CLI 0.144 无法识别这种声明。两种客户端都要用 Hook 时，为旧 CLI 单独指定 `CODEX_HOME` 并安装 0.4.4 命令版。同一配置目录只安装一种版本。

首次安装后，在 Codex 的 `/hooks` 审阅 Rabi 插件。Rabi 会核对五个事件的注册、启用和信任状态。待审阅或已关闭时，保留原安装。检查无法完成时显示未核验。已打开的对话可能仍使用原配置，需在加载当前配置的会话中核对实际回调。

Codex、WorkBuddy、Google Antigravity 和 DSH 的事件入口独立于 Rabi 业务版本。修改自动投递条件、消息模板和计划处理只更新 Manager 或对应业务插件。重复安装时复用有效入口。WorkBuddy 通过用户配置和原生插件二选一接入。DSH 还需核对 web profile 中插件的加载状态。其它适配器按原生能力提供功能，不代装第三方插件。

只有变更宿主实际加载的代码或声明时才发布新版入口。构建会检查 `scripts/agent-hook-releases.json` 记录的独立分发包摘要。审核入口变化时先核对各端事件和文件差异，更新受影响的包版本与摘要，再按原端要求审阅。Rabi 不代写信任记录。


## Hook 耗时和接入规范

Codex 0.4.4、WorkBuddy 0.4.5 的便携插件与 Antigravity 0.1.4 的命令超时为 1 秒。命令为启动和退出预留时间，服务发现、身份核对、请求和读取响应共用剩余时间。DSH 内嵌回调与远端 Agent 的前台预算为 800 毫秒。只有绑定方允许，DSH 才会使用已核实的上下文快照。

Stop 未及时返回时，按原会话和轮次查回执，不重复发送。Codex 按唯一绑定的完整任务 ID 和所属实例识别会话，允许默认目录与计划执行目录不同。固定工作区的处理端继续核对目录。

### 新增接入端

构建后从 `dist/agent-hooks/bridge/agent-hook-bridge.mjs` 导入 `createAgentHook`，为每个适配器创建一次 `const submit = createAgentHook(agentType)`。按原始会话调用 `await submit({sessionId, turnId, eventName}, {signal})`，保留业务字段。只支持命令的宿主可运行 `node dist/agent-hooks/bridge/agent-hook-bridge.mjs <agentType>` 并从标准输入提供一条 JSON。两种方式都返回 Manager 原始决定，由宿主执行。类型来自适配器声明，缺少会话或别名冲突时不发送。仅映射宿主真实提供的事件，收到消息回执不能代替 Stop。

先把宿主事件、完整会话和轮次 ID 映射到 Manager 合同。独立命令用 `createHookClient`，兼容 Codex 的返回协议用 `createCommandHook`。其他宿主自行转换输出。内嵌端从 `apps/rabi-agent/lib/agent-hook-policy.mjs` 复用 `hookSignal`、`withinHook` 和 `hookBody`。工具授权在执行前判断，不缓存权限结果。完成通知由原投递方核对回执。

独立包在 `scripts/sync-agent-hook-runtime.mjs` 注册。修改 `scripts/lib/agent-hook-runtime.mjs` 和共用策略后，运行 `node scripts/sync-agent-hook-runtime.mjs`，再执行 `node --test scripts/agent-hook-runtime.test.mjs`。打包时会检查各端副本。新增接入端要用实际命令覆盖慢响应、大工具输出、权限拒绝、继续当前轮次和投递待确认。

> 状态：0.4 统一上下文与计划任务完成 Hook 版本。计划完成提醒仍为实验能力；源码位于 `plugins/rabi-codex-context/`。

该插件只注册并执行自身 `PLUGIN_ROOT` 下的 Hook。安装、升级和运行均不改写其他插件的 `hooks.json`、市场条目或启用状态，可与独立的语言风格 Hook 同时加载。

Manager 将角色资料与知识召回的物理读取交给受限存储进程，保留原有召回与查看时间规则。同一会话的上下文请求按顺序处理；每次异步读取后复核会话归属与绑定，解绑或变更会拒绝迟到结果。读取失败不记录成功指纹，可恢复后重试，慢存储期间健康请求仍可响应。

## 安装位置与发现失败

Codex、WorkBuddy 和 Antigravity 的 Hook 共享同一 Host 发现实现，独立插件包包含该实现的生成副本。显式 Manager 地址仍核对 `/meta`；否则使用 `RABIROUTE_HOST_EXE`、Host 发布的 `RABIROUTE_HOST_EXECUTABLE` 或标准安装位置，并可读取 `RABIROUTE_MANAGER_ENDPOINT_FILE`。没有显式指定安装且标准入口不可用时，按精确 Host 进程名取得实际可执行路径，等待 `status --json` 完整输出后核对 generation、instance 和 `/meta`。不扫描端口，不启动或停止服务。

发现失败提示“Host 状态尚未确认”，并指出可配置的 Host/端点文件入口；缺失默认路径不能推断 Host 未运行。显式指定安装时不静默切换到其它安装。源码回归覆盖非默认安装；升级插件后仍需在目标机器核验。

## 角色可配置的 Stop 追问

已绑定角色的 Stop 只检查该角色的恢复状态，并在同一角色范围内查找计划追问、文件变更提醒和完成通知。其它角色恢复失败不会阻断它；当前角色未恢复时仍在写入前返回 `PLAN_STORAGE_STARTUP_UNAVAILABLE`。未绑定角色的会话仍需等待全部计划恢复后，才能跨角色查找任务绑定。

`personaConfig.json.codexHooks.planFollowup` 拥有 `enabled`（默认 false）、`cooldownSeconds`（默认 300）和有序 `rules`。每条规则包含稳定 `id`、`enabled`、`statusKeys` 和 `prompt`。状态 key 引用该角色状态目录，没有内置业务状态触发列表。Manager 在唯一业务任务绑定下匹配第一条规则，返回 `followup: { decision: "block", reason }`，插件只转换为 Codex Stop 输出。配置保存复用角色 Repository，UI 位于「自动化 → Agent Hook」。

既有 Hook 运行记录保存规则与计划步骤指纹、轮次和时间。同轮、相同指纹、冷却期及 `stop_hook_active` 阻止重复追问；终态、归档、绑定歧义或 Manager 不可用时不触发。追问期间不提前发送完成通知。该决策不会变更业务计划、替代授权或安排未来唤醒。独立本机守卫的固定 Stop 拦截应另行退役为提示；插件不会改写其他 Hook。

## 角色聊天记录

计划反馈实际投递给绑定任务或计划秘书后，以 `user_delivery` 写入同一文件。记录保留实际 `deliveryId`、`feedbackId`、计划名称和目标任务；以计划、反馈及目标任务组合去重。用户来源不解析为 Codex 任务，目标名称和定位链接按页解析。只保存、Agent 反馈和失败投递不新增用户消息；未确认投递保留记录时状态。追加后使用相同事件增量更新。

Manager 在 `Stop` 收到非空 `last_assistant_message`（或 `lastAssistantMessage`）和 `turn_id`（或 `turnId`）时，将完整正文追加到唯一归属角色的 `chat-history/final-replies.jsonl`。归属复用显式 Hook 绑定、Route 任务及计划/秘书/消息处理任务绑定；归属冲突或缺失时不写入。Codex 和通过同一 Hook API 上报的 DSH 回复共用此入口，不读取桌面聊天数据库或补录旧消息。

`GET /api/roles/:roleId/chat-history?limit=50&cursor=<byte-offset>` 返回 `entries` 和 `nextCursor`，按追加顺序倒序读取；cursor 省略时从最新位置开始，`nextCursor=null` 表示已到最早记录。正文不截断，分页最多 100 条且达到约 1 MiB 后提前返回游标。`sessionId + turnId + 正文` 的摘要用于重复回调去重。追加成功后发布 `persona_chat_history_changed`，WebGUI 仅在聊天记录标签激活时读取，收到事件或重连后按消息 ID 增量补入顶部，不清空已有记录；跨页补齐断线期间的新回复，保留更早记录游标、展开状态和阅读位置，请求期间到达的事件合并为随后一次补读。支持手动翻页与补读，只有切换角色时重置列表。该记录动作独立于计划完成通知开关，并保留现有启动恢复门禁。

聊天记录读取时按本页任务 ID 批量解析 Codex 侧栏名称，不重写历史正文；点击任务名称使用与计划面板相同的 Codex 任务深链接。完整任务 ID 和回合 ID 保留在折叠详情中。桌面元数据不可用或任务不存在时保留 ID 和正文，不提供定位链接。

线程 `send` 的 Agent 互投从此版本起写入同一聊天记录文件，按实际投递 ID 去重，保留纯消息正文及来源/目标任务 ID。卡片同一行左侧为来源任务、右侧为目标任务；两端 Codex 名称和定位链接按页解析。唯一归属的角色分别可见，同角色只记录一次；未绑定或归属冲突的端不猜角色。失败投递不入记录，送达未确认的记录明确展示“记录时尚未确认送达”（这是记录时的状态，不是后续回执状态）。不补录历史投递，不把 Hook 最终回复推断成互投消息。原 `chat-history/final-replies.jsonl` 路径保留，以保持已有记录和字节分页游标兼容；没有第二份历史存储。

## 唯一边界

Rabi PC / RabiRoute Manager 是以下事实的唯一管理者：

- 角色目录与配置；
- Codex `session_id → RoleId` 绑定；
- 计划、近期记忆、沉淀记忆和角色技能；
- 关键词召回、`viewedAt`、计划归档、记忆编辑窗口与整理流程。

Codex 插件只做薄转发：把 `SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse` 和 `Stop` 原样提交给 Manager；上下文事件把 Manager 返回的 `additionalContext` 注入 Codex，`Stop` 只上报官方提供的 `session_id`、`turn_id`、`cwd` 和 `last_assistant_message`。插件不扫描角色目录、不解析计划记忆、不评分关键词、不保存绑定，也没有离线知识缓存。

```text
Codex Hook 事件
  -> POST /api/codex-hook/context
  -> Rabi PC Manager 会话绑定
  -> RabiContextManager 统一触发策略、召回与副作用
  -> roleKnowledgeSnapshot() 唯一调用入口
  -> 共享 RoleKnowledgeContextView
  -> additionalContext
  -> Codex Hook 注入

RabiRoute 消息投递
  -> message_delivery 标准触发
  -> 同一个 RabiContextManager
  -> AgentPacket

Codex Stop
  -> Manager 按计划 taskBinding 精确匹配执行会话
  -> 角色面板 timeline
  -> Forwarding / AgentPacket
  -> 提醒角色 Route 绑定的精确处理会话
```

## 统一触发策略

| 标准触发 | 来源 | 上下文形式 | 生命周期 |
|---|---|---|---|
| `session_start` | Codex `SessionStart` | 完整入口上下文 | 正常归档；按需重发角色 |
| `user_prompt` | Codex `UserPromptSubmit` | 完整入口上下文 | 正常召回并刷新命中记忆 |
| `reasoning_pre_tool` | Codex `PreToolUse` | 本轮新命中的增量 | 不重复归档；新命中才刷新 `viewedAt` |
| `reasoning_post_tool` | Codex `PostToolUse` | 本轮新命中的增量 | 同上，可发现工具结果产生的新计划或记忆 |
| `message_delivery` | RabiRoute 正常消息投递 | 完整入口上下文 | 服从现有计划、记忆和整理机制 |
| `preview` | Manager / UI 预览调用方 | 完整预览 | 不归档、不刷新 `viewedAt`、不创建整理 run |

推理期 Hook 不会把每个工具输入和输出复制进 prompt。Manager 只用有界文本对同一套 ID、标题和 `keywords` 元信息评分；没有知识命中或明确 Rabi 知识路径时返回空上下文。相同 `turn_id` 下按“条目类型 + ID + 修订时间”去重，避免 Pre/Post 重复注入和重复刷新 `viewedAt`。

## WebGUI Hook 管理

角色「自动化 → Agent Hook」集中管理 Hook 开关，并说明触发时机；Agent 端只负责安装或更新 Hook：

| 开关 | Codex Hook | 何时触发 | 默认值 |
|---|---|---|---|
| 会话入口上下文 | `SessionStart` / `UserPromptSubmit` | 打开、恢复、清空或压缩任务，以及用户提交新消息时 | 开启 |
| 推理期上下文刷新 | `PreToolUse` / `PostToolUse` | Codex 调用工具前后；只注入本轮新命中的计划、记忆或技能上下文 | 开启 |
| 计划任务会话完成通知 | `Stop` | 绑定计划的执行任务输出本轮最终回答后，经 Rabi 投递到该角色 Route 绑定的会话 | 开启 |

配置分别写入 `codexHooks.sessionContextEnabled`、`codexHooks.reasoningContextEnabled` 和 `codexHooks.planTaskCompletionEnabled`。开关只控制 Manager 是否响应对应 Hook；插件中的 Hook 注册保持不变，因此重新开启不需要重装插件。没有 Route 精确绑定到计划执行任务时，Manager 对该执行任务继续使用默认开启值，让独立计划任务仍可上报 `Stop`；提醒目标 Route 自己关闭完成通知时则失败关闭。

## 计划任务完成 Hook

计划可用 `taskBinding` 精确绑定一个 Codex 执行会话。存在 `taskBinding` 且省略 `completionHook` 时，完成通知默认开启；可用 `completionHook.enabled=false` 对单个计划关闭。当该会话完成一轮并产生最终回答后，`Stop` Hook 把官方 `last_assistant_message` 交给 Manager。Manager 以计划文件为“计划 ↔ 执行会话”真源，以 Route/gateway 为提醒角色目标会话真源；提醒继续走现有角色面板、Forwarding、AgentPacket 和 Agent adapter 链路。

- 同一 `sessionId + turnId` 持久化去重。
- Hook 不读取 transcript 猜测结果，也不自动修改计划状态、步骤或记忆。
- 目标 Codex 会话必须已精确绑定，且不得与执行会话相同；workspace、角色或 gateway 冲突时失败关闭。
- 未命中角色追问时，完成通知成功不会输出 Hook JSON；投递失败只返回非阻塞 `systemMessage`。命中已启用追问规则时，按上文返回一次 Stop block。
- 完成记录写入私有运行文件 `data/codex-hook/sessions.json`，不得提交。

## Codex-only 模式

只使用 Codex 的用户仍需安装并运行 Rabi 的 Manager 上下文服务，但不需要启动消息网关、Relay 或发现服务：

```powershell
$env:RABIROUTE_MANAGER_AUTOSTART = "0"
npm run manager
```

该模式不启动 Route 配置轮询；角色、计划、记忆和技能仍在每次 Hook 请求时从 Manager 当前 `rolesDir` 读取，显式修改 Manager 配置后也会立即使用新的目录。这样知识服务可以在 NAS 工作区长期运行，而不会为了未启动的 Gateway 反复扫描和迁移 Route 配置。

角色目录通过 Rabi PC / Manager 的 `rolesDir` 配置管理。插件不再提供 `source add`，也不再使用用户目录下的插件私有 `roles/`。

### 从 0.1 插件迁移

0.1 版插件保存在插件用户目录里的角色根注册和 session 绑定不会自动迁移到 Manager。升级到 0.4 后，先启动 Rabi PC Manager，再按准确的完整 `session_id` 重新绑定角色；不要根据任务标题、工作区或最近时间猜测 ID。旧实现只保留在 `archive/plugins/rabi-codex-context-v0.1.0-local-context/` 作为只读迁移参考，不能重新接回活动调用链。

新的绑定写入 Manager 私有运行数据 `data/codex-hook/sessions.json`。该文件、旧插件用户目录和任何真实角色数据都不得提交。

## 会话控制

任务内严格控制标记：

```text
[rabi:use YeYu]
[rabi:status]
[rabi:refresh]
[rabi:off]
```

标记由 Manager 解释。普通自然语言不会修改绑定。Rabi PC 也可以通过准确的完整 session ID 主动管理绑定：

```text
PUT    /api/codex-hook/sessions/{sessionId}  { "roleId": "YeYu" }
GET    /api/codex-hook/sessions/{sessionId}
DELETE /api/codex-hook/sessions/{sessionId}
```

不要用任务标题、工作目录或最近时间猜测 session ID。

## Manager API

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/codex-hook/context` | 接收原始 Hook 事件并生成统一上下文 |
| GET | `/api/codex-hook/roles` | 列出 Manager 当前角色 |
| GET | `/api/codex-hook/sessions` | 列出 Manager 持有的 Codex 绑定 |
| GET/PUT/DELETE | `/api/codex-hook/sessions/{sessionId}` | 查询、主动绑定或解除 |
| GET | `/api/codex-hook/doctor` | 检查 rolesRoot、角色和绑定状态 |

绑定状态保存于 RabiRoute 私有运行目录 `data/codex-hook/sessions.json`，不属于插件数据，也不得提交。

## 召回与整理

Manager 让所有标准触发通过 `RabiContextManager` 调用现有 `roleKnowledgeSnapshot()`：

- 使用同一套 ID、标题、`keywords` 评分；
- 使用同一套进行中计划与活跃近期记忆加成；
- 生成同一套 `[处理前上下文确认]` 和 GET 路径；
- 命中近期/沉淀记忆时刷新 `viewedAt`；
- 继续服从现有计划归档、记忆编辑窗口、校验和 consolidation API。

Hook 不直接注入命中条目的全文。Codex 必须按 Manager 返回的 GET 路径阅读全文，再通过既有计划/记忆 API 更新；不能直接改 JSON 冒充生命周期成功。

## 安装与验收

```bash
codex plugin marketplace add .
codex plugin add rabi-codex-context@rabiroute-local
```

首次安装或入口变化后，在 `/hooks` 审阅后新建任务验证。

1. Manager 离线时插件不使用本地知识回退。
2. 未绑定会话收到空上下文。
3. `[rabi:use <RoleId>]` 同一轮由 Manager 完成绑定和注入。
4. 关键词命中走 `roleKnowledgeSnapshot()` 并刷新对应记忆 `viewedAt`。
5. 两个 session 可绑定不同角色，互不串线。
6. Rabi PC 可以按完整 session ID 主动绑定和解除。
7. `SessionStart` 在启动、恢复、清空和压缩时向 Manager 请求重新注入。
8. `PreToolUse` / `PostToolUse` 只在命中相关知识或明确 Rabi 知识路径时注入推理期增量。
9. 同一 turn 的重复命中不会重复注入或重复刷新 `viewedAt`；条目更新后允许重新注入。
10. 正常 RabiRoute 消息投递与 Codex Hook 共用 `RabiContextManager`，代码中没有第二个 snapshot 调用入口。
11. 绑定计划的 `Stop` 只向指定角色 Route 投递一次最终回答提醒；计划顶层为 `暂停` 时忽略提醒，未绑定、重复 turn、workspace/角色/gateway 冲突和源目标同会话均失败关闭或忽略。
12. 完成提醒成功时 Hook stdout 为空；失败只产生非阻塞系统警告。新增或变更 `Stop` 时在 `/hooks` 审阅该事件。

代码和本地 mock 测试不等于 Desktop 实机验收。未在两个真实 Codex Desktop 任务之间观察到提醒前，本能力保持实验状态。


## 完成通知的内容与配置

完整的心跳控制回复（`heartbeat` 内依次为 `automation_id`、`decision`、`message`）在发送前处理：`DONT_NOTIFY` 不发通知，`NOTIFY` 只发送 `message` 正文；正文为空也不发送。原始 Hook 内容保留给其它消费者。普通回复、代码块中的示例和未识别的格式不做通用标签删除，避免误删业务内容。

完成通知只读取角色 `codexHooks.completionDeliveries` 与绑定计划 `messageChannels` 的显式目标，不根据私有项目路径或问题记录推断发送对象。两者命中同一目标时，每个任务轮次只发送一次。来源任务名称按完整任务 ID 从 Desktop 当前名称读取，无法读取时显示“未命名任务”，不使用旧计划绑定名称。正文保留完整最终回复，不追加计划中的旧“下一步”；QQ 长消息按最多 3000 个 UTF-16 单元分段，保留换行与完整 Unicode 字符，每段复用独立 Outbox 回执，失败时不继续发送后续段。

旧的按业务项目自动发送摘要的入口已移除；升级前在相应角色或计划中确认通知目标。私有项目路径、群号与业务规则仅保存在 Git 忽略的角色数据中。升级不会重发历史回复。

Windows x64 构建机有 MSVC 和 Windows SDK 时，Codex、WorkBuddy 与 Antigravity 共用本机启动器。单独构建 Hook 包可运行 `node scripts/build-agent-hook-packages.mjs --hooks-only`。Codex 在构建后的市场包里通过 `commandWindows` 选择启动器。更新后在 `/hooks` 审阅五个新命令，再新开会话。直接安装源码或构建机缺少工具链时沿用 Node 入口。

在 Windows 上，同一入口的并发冷启动只启动一个后台进程。启动器通常最多等待 460 毫秒。遇到系统调度延迟时，它会根据剩余时间给已运行的进程留出最多 80 毫秒的通信时间。后台进程最多处理 340 毫秒，超过前台截止时间的事件不再开始执行。WorkBuddy 用户配置的宿主超时为 3 秒。系统排队和外壳启动也占用宿主的时间。启动过慢或 Manager 未响应时，本轮可能缺少新上下文。迟到的通知按原请求查回执，客户端不重发。

接入端在入口导出 `processEvent(input, signal)`，在 `--rabi-worker` 模式下跳过标准输入读取。用空输入调用可预热进程，不上报事件。后台进程按安装路径、登录会话和连接配置分开，空闲 15 分钟后退出。每次事件都重新核对 Manager 身份、绑定和权限。

全局技能索引可显式开启 `--static-context SessionStart` 或 `--static-context UserPromptSubmit`。提前生成 `<入口文件名>.index` 纯文本，使用 UTF-8，最多 64 KiB，24 小时后失效。后台进程未按时返回或不可用时，启动器将文本转义后作为附加上下文返回。文件中不得写入提问、项目资料、会话内容、凭据和决策。Rabi 人格 Hook 默认关闭这项回退。
