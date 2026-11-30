<!-- docs-language-switch -->
<div align="center">
<a href="./agent-adapter-integration-lessons_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# Agent 端接入：历史问题、正确边界与验证手册

这份文档总结 RabiRoute 接入 Codex、Copilot CLI、Marvis、AstrBot、DSH 和远程 Agent 时出现过的典型问题，并给出统一设计规则。重点不是某个端口或某段脚本，而是把 **Agent 所有权、会话身份、工具能力和 RabiRoute 路由职责** 分开。

## 先给结论

RabiRoute 的边界仍然是：

> RabiRoute 不拥有 Agent，但拥有上下文和门。

正确接入遵守四条硬规则：

1. 桌面 Agent、CLI、服务端 Agent 都必须能在 RabiRoute 未启动时独立启动、退出和升级。
2. 当产品要求消息实时出现在桌面任务并使用桌面工具时，桌面任务 owner 必须是唯一执行者；RabiRoute 只投递，不另启执行 Runtime。
3. 会话以 Agent 返回的不可变 ID 为身份，以名称和最后会话时间供用户识别；名称不是绑定键。
4. 工具是否可用由当前 Agent 运行时实际注册的能力决定，不能靠提示词让一个未注册工具出现。

不要通过用户级环境变量、注册表或桌面启动参数，把桌面 Agent 强制改造成依赖 RabiRoute 的客户端。Codex Desktop IPC 是当前版本明确验证的集成合同，但它必须 fail closed、带版本回归测试，不能附带第二条备用投递路径。

## 已绑定会话投递巡检

DSH 曾在每次投递时两次拉取完整目录。一次返回 1,438 个会话的原生列表请求用了 37.46 秒，超过 Gateway 对 Manager 的 30 秒预算。改用相同 owner 的 `session/list` ID 选择器后，独立探测返回单条会话约需 0.55 秒。该数字衡量原生查询，整次投递还包含授权、执行和账本。接入及验收沿用 [已绑定会话的投递路径](agent-adapter-standard-requirements.md#已绑定会话的投递路径)。

| 接入 | 已绑定目标与确认边界 |
| --- | --- |
| DSH | 用 `sessionIds` 查询原会话并核对工作目录。原生 `session/prompt` 接受后才有投递回执。 |
| Codex Desktop | 按完整 ID 读取 owner 存储，由原 Desktop 任务执行。侧栏名称和活动状态用于界面。空任务首投仍保留其名称恢复流程。 |
| WorkBuddy、Antigravity | WorkBuddy 按 ID 读任务行并由原桌面任务执行，连接描述符沿宿主文件格式定位，只探测命中会话。Antigravity 按 ID 查询元数据，现有入口支持聚焦。 |
| DeviceAgent | 按 `agentId` 和 `sessionId` 读取。校验 owner epoch 和设备分配，设备领取后才确认。 |
| 语音助手 | Manager 直接读取所拥有的单一会话，用原投递 ID 核对已持久化的提交。换会话时按身份校验拒绝旧目标。 |
| AstrBot | 使用完整 ChatUI 会话 ID。认证与发送共用预算，请求结果按 ChatUI 的接受、拒绝和断连分类。 |
| Grok Bot、DSBot | 保留原服务实例、机器人与投递 ID。Grok 的原生默认会话可以精确核对，普通会话仍需查询所属 Bot 的目录，收到回执后只复验账户和配置。DSBot 优先核对原投递状态。 |
| 跨电脑 Peer、LAN Connector | 固定电脑、实例、Agent 和会话。接收端验证并执行，发送端核对原回执。旧 LAN 任务 ID 只确认入队。 |
| Copilot CLI、Marvis、脚本、Webhook | 分别记录进程任务、手动交接或独立动作结果，按所用入口展示该阶段的回执。 |

回归时记录完整目标、原生查询和消息提交次数、四个阶段的时间以及原回执。把慢目录和丢失的 HTTP 响应注入正常投递入口，可分别验证性能回归和重复投递风险。

## 概念不要混用

| 概念 | 含义 | 例子 |
| --- | --- | --- |
| Agent | 真正理解和执行任务的产品或服务 | Codex、Copilot CLI、AstrBot |
| 宿主 | 用户看见并操作的界面 | Codex/ChatGPT Desktop、终端、AstrBot Dashboard |
| Runtime | Agent 的执行进程或服务 | `codex app-server`、Copilot CLI 进程、AstrBot 服务 |
| Transport | RabiRoute 与 Agent owner 通讯的通道 | Desktop IPC、stdio JSONL、HTTP、Webhook、插件 API |
| Adapter | 把 RabiRoute 消息翻译成 Agent 官方协议的边界层 | `src/agentAdapters/*` |
| Session | Agent 自己拥有的会话/线程 | Codex thread、Copilot session、bot channel |
| Tool | 当前 Runtime 向这一轮任务注册的可调用能力 | Codex 桌面任务工具、项目工具、插件工具 |

“同一个 Agent 产品”不代表“同一个 Runtime”。要同时满足实时可见和桌面工具，真实轮次必须由 Desktop 当前任务 owner 启动；共享同一个 thread ID 不够。

## 历史提交说明了什么

### `4a4fa5c`：依赖桌面私有 IPC 的线程投递

这一阶段通过 Windows 管道 `\\.\pipe\codex-ipc` 和桌面客户端状态尝试投递，包含 `thread-follower-start-turn`、`thread-follower-steer-turn` 等动作，同时扫描本地 session index 和 transcript。

它解决了“向已打开的桌面任务续投”的一部分需求，但暴露出几个结构性问题：

- 找到会话记录，不等于存在一个已经加载该会话、可以接收私有 IPC 的桌面客户端。
- 桌面客户端未加载目标任务时会得到类似 `no-client-found` 的错误。
- IPC 和 Desktop 状态会随客户端版本变化，需要版本探测和回归测试。
- 名称查找遇到重名、改名、归档或旧记录时容易选错任务。
- 当时没有先用 `codex://threads/<id>` 让 Desktop 加载目标任务，也没有把“绝不回退到其他 Runtime”写成硬约束。

经验：问题不在 Desktop IPC 本身，而在缺少 owner 唤醒、精确 ID、工作目录校验和失败关闭。当前方案补齐这四项，并把 Desktop owner 设为实际消息的唯一真源。

### `d6b56fc`：回到项目固定的 app-server stdio

这一阶段改为由 Codex adapter 按需启动项目固定版本的：

```text
codex app-server --listen stdio://
```

Adapter 完成 `initialize` / `initialized`，再通过官方线程和轮次协议列出、读取、恢复会话并执行 `turn/start` 或 `turn/steer`。桌面端保持可选、独立。

这个方向修复了 Desktop 被 RabiRoute 拖死的问题，但只是中间修正：

- RabiRoute 只管理自己启动的隔离子进程。
- Codex/ChatGPT Desktop 不依赖 RabiRoute 的启动顺序。
- 会话由 app-server 协议验证，不只看本地 transcript。
- 审批请求由 adapter fail-closed 处理，不在未知状态下默认放行。

最终没有采用它作为正式投递链路。隔离 app-server 与 Desktop 是两个 Runtime：它们可以访问同一套持久化任务，所以稍后可能“看见”同一记录，但 Desktop 不会即时收到该轮事件，后台轮次也没有 Desktop 注入的工具。这正是本次需求不能接受的差异。

### `d4dd964`：共享 Runtime 导致所有权倒置

这一阶段为了让多个客户端共用一个端口，新增了用户级：

```text
CODEX_APP_SERVER_WS_URL=ws://127.0.0.1:4510
```

同时让 RabiRoute Manager 负责启动和关闭 4510 上的 WebSocket Runtime。结果是桌面端启动时被永久指向 RabiRoute 管理的端口；只要 Manager 没启动，就会直接报：

```text
connect ECONNREFUSED 127.0.0.1:4510
```

这不是普通的“连接失败”，而是 **所有权倒置**：可选的路由器变成了 Agent 桌面应用的启动依赖。相关测试只证明“服务已启动时两个 WebSocket 客户端能连接”，没有覆盖 Manager 缺席、冷启动、独立退出和残留环境变量，因此给出了错误的安全感。

经验：不能为了共享一个端口而反转生命周期依赖。正确的“一个 Runtime”不是让 RabiRoute 拥有 4510，而是让 Desktop 始终拥有实际轮次，RabiRoute 只作为客户端投递。

## 为什么会改来改去

这些提交并不是简单地“前一次代码写坏了”。更准确的原因是：每次都在修一个局部症状，但没有先冻结最终用户要看到的行为，因此局部正确不断覆盖整体正确。

| 阶段 | 当时优化的局部指标 | 被遗漏的用户合同 | 后果 |
| --- | --- | --- | --- |
| `075966d` 至 `4a4fa5c` | IPC 能向已加载任务 start/steer；超时和 active turn 能继续处理 | 目标 owner 未加载时必须先加载且不能换执行者 | 不断增加名称匹配、超时启发式、拉起应用和 fallback |
| `1a8d786` | `no-client-found` 后消息仍能被某个 app-server 接收 | 消息必须立即进入原 Desktop 任务，并使用 Desktop 工具 | “可靠投递”变成了第二 Runtime 后台执行 |
| `d6b56fc` | Desktop 与 RabiRoute 可以独立启动；stdio 协议和审批可控 | Desktop 必须实时显示并拥有实际轮次 | 修复生命周期，却失去实时事件和 Desktop 工具 |
| `d4dd964` | 两个 WebSocket client 能读同一 thread 和通知 | RabiRoute 缺席时 Desktop 仍必须冷启动 | 用用户级环境变量把 Desktop 永久绑定到 4510，形成所有权倒置 |
| 当前方案 | Desktop owner 接受真实消息；完整 ID 定位任务、每次投递携带 cwd；失败关闭 | 同一套用户合同 | 消息、状态、工具和生命周期重新由同一个 owner 对齐 |

共同根因有十一个：

1. **验收目标漂移**：先追求“能投递”，再追求“能看到”，最后才明确“必须由 Desktop owner 执行并保留工具”。这些不是同一指标。
2. **把持久化会话等同于运行中任务**：同一个 thread ID 只能说明记录可能共享，不能证明 webview owner、active turn、实时事件和工具注册共享。
3. **可用性偏见**：遇到 `no-client-found` 时优先增加 fallback，而不是把它视为“正确 owner 尚未加载”的身份错误。
4. **测试层级错误**：单元测试证明了 fallback 会触发，共享 Runtime 测试证明了两个普通 client 能通信，却没有证明真实 Desktop UI 可见、工具存在和 Manager 缺席冷启动。
5. **副作用没有进入架构审查**：写用户级环境变量被当成配置便利，没有被视为改变外部产品生命周期的高风险安装动作。
6. **产品形态混淆**：本机交互式 Desktop 和远端无人值守 bridge 对 Runtime owner 的要求不同，却一度被强行统一到同一端口。
7. **改动面过大**：Runtime、Manager、WebGUI、文档、Remote Agent 和打包同时变化，使大量通过的测试只能证明新实现内部一致，不能证明产品合同正确。
8. **创建提交点和 resolver 分裂**：配置页在 `blur` 时创建，Manager 与 Gateway 又各写一套 ID/名称解析；Desktop 索引稍有延迟，同一个名称就会被重复创建，保存后的新 ID也可能没有成为下一次投递的真源。
9. **把可变标题当成身份**：Desktop 的 SQLite `title` 会在真实投递后变成首条 prompt，而 UI 仍保留人工任务名；把两者强制配对会让第二条消息误判绑定失效并创建同名任务。
10. **扫描触发点散落在 UI 事件中**：页面进入、展开卡片、添加 Agent、`blur`、保存和状态刷新都可能各自调用全量扫描；任务多时既卡顿，也让一次用户操作产生不可预测的重复请求。
11. **源码、构建目录和实际启动入口不是同一产物**：测试文件越出 `rootDir` 后，TypeScript 曾把新代码写到 `dist/src`，而安装器仍复制并启动旧的 `dist/manager.js`；源码测试、构建和哈希都可能“通过”，真实运行的却是残留旧入口。

以后不要从错误文本直接推导补丁。先写“用户可观察合同、owner/lifecycle 表、唯一真实消息路径和禁止替代”，再做一个最小纵向烟测。若烟测不能同时证明 UI 可见、owner 正确、工具来源正确和双向冷启动，就保持实验状态，不继续铺 UI 或打包。

## 常见故障及根因

### 1. Agent 工具甚至桌面端都打不开

症状：桌面应用启动立即 `ECONNREFUSED`，或必须先启动 RabiRoute。

根因：RabiRoute 写入了用户级环境变量、注册表或启动配置，使桌面应用强制连接一个由 RabiRoute 拥有的端口。

正确处理：

- 删除这种全局依赖和持久化配置。
- 清除用户级 `CODEX_APP_SERVER_WS_URL`；Desktop 恢复自行拥有的默认 Runtime。
- RabiRoute 只连接 Desktop IPC；Desktop 不在线时显示“未就绪”，不能启动备用 Runtime。
- 测试时必须先关闭 RabiRoute，再验证 Agent 能否冷启动。
- 安装器若确实要修改系统配置，必须显式告知、可回滚，并且不是普通 adapter 配置动作。

### 2. “列表里有会话”，投递却找不到

可能原因不是一个：

- 列表来自私有索引或缓存，Runtime 已无法恢复该 ID。
- 会话属于另一个 `cwd` / workspace。
- 会话已归档、迁移、删除或当前权限不可见。
- 配置只保存了名称，重名后匹配到零个或多个结果。
- 桌面私有 IPC 要求目标任务已被某个客户端加载。
- 扫描和投递使用了不同 Runtime、用户目录、版本或认证上下文。

正确处理是把“配置解析”和“实际投递”分开。配置解析可以自动修复失效绑定，但不能模糊选择：

1. 下拉项显示“会话名称 + 最后会话时间”，内部 value 保存完整 opaque ID。
2. 同时保存规范化后的项目目录，用来发现配置错位，但不要把目录或名称拼成伪 ID。
3. 投递前从 Desktop 状态按精确 ID 读取，并校验 `cwd` 与归档状态；不要用可变 `title` 否定有效 ID。若精确 ID 已归档，真实投递直接幂等创建新任务并更新绑定，不查找或复用其它同名任务；扫描和状态刷新仍只报告归档。
4. ID 为空、不是合法任务 ID 或确实不存在时，按“保存名称 + 规范化 cwd”自动解析：一个或多个同名候选按 `updatedAt` 绑定唯一最新者，零匹配创建，最大时间并列才要求用户选择。
5. 精确 ID 仍存在但 cwd 冲突时停止，不能改走同名任务；这是配置错位，不是“找不到”。
6. 名称和 cwd 匹配出多个结果时按可解析的 `updatedAt` 降序选择唯一最新者，不能取数据库返回的“第一个”；只有最大时间并列或都无有效时间时才让用户选择。
7. 扫描接口必须能访问全部任务；可以分页或搜索，但不能用固定前 100 条冒充完整列表。Windows 映射盘、UNC 和 `\\?\UNC` 必须先规范化再比较。

### 3. 失焦或重复保存后不断创建同名会话

症状：只是点开下拉、输入名称、离开输入框或连续保存，就在 Desktop 侧出现多个同名任务。

根因通常是四项叠加：

- `blur`、扫描或状态刷新错误地传入了 `createIfMissing: true`。
- Manager 配置页和 Gateway 真实投递维护了两套 resolver。
- create 已返回，但 Desktop 只读索引还没出现新任务，立即重试再次判定为零匹配。
- 新任务 ID 只存在于一次 HTTP 返回或内存状态，没有在保存成功前写回 route 配置。

正确处理：

1. 输入和 `blur` 只做 lookup-only；零匹配显示 `pending-new`，不能创建。
2. 点击保存才允许 `createIfMissing: true`，并在报告保存成功前持久化完整 ID、标题和 workspace。
3. 配置保存和真实投递调用同一个 resolver 状态机。
4. 以 `agentProfile + normalizedWorkspace + requestedName` 做 single-flight；索引延迟期间立即重试复用最近创建结果。
5. 连续保存和连续投递测试都必须断言 create 次数仍为 1。
6. “自动初始化会话”也是显式提交点，但必须先保存名称 + ID，再复用正式人格 AgentPacket/owner 投递；创建成功而初始化首投失败时，只能复用该 ID 重试。

### 3A. 第一条成功、第二条又创建同名会话

症状：第一条 Rabi 消息进入正确的长任务；紧接着第二条却创建同名新任务。Desktop UI 中原任务名没有变化，但 SQLite `threads.title` 已变成首条 Rabi prompt。

根因：resolver 把“保存名称必须等于 owner 当前 `title`”当成身份条件。该字段并不稳定；真实轮次后自动标题、首条 prompt 或索引延迟都可能改变它。更隐蔽的一种错误是直接用 SQLite `threads.title` 构建同名索引：Desktop 侧边栏仍显示人工名称，但数据库标题已经是首条 prompt，于是 lookup 返回零匹配并错误创建新任务。

正确处理：

1. Codex 持久化身份是完整 opaque ID；workspace 是每次投递的执行目录，可见名称用于下拉显示、无 ID 查找和用户显式切换。
2. 精确 ID 存在、cwd 一致且未归档时直接续投，不比较可变标题。
3. 用户在 Rabi 端输入新名称时，UI 必须先清空旧 ID；resolver 看到无 ID 后才按名称 + cwd 查找/创建。
4. 保存和真实投递必须走同一个 resolver；已创建 ID 要先持久化，后续消息只复用它。
5. 必测连续两次真实投递：第一条使数据库标题变化后，第二条仍进入同一 ID，任务数不变。
6. Codex 无 ID 查找和下拉名称只使用 Desktop 左侧栏共用索引的 `thread_name`；SQLite 只补充精确 ID、cwd、归档、时间和 owner/rollout 定位，不提供用户可见名称真源。

### 3B. 会话越多，设置页越卡或一直扫描

症状：停留在设置页时 Manager 持续收到 `/api/scan/agents`，展开卡片、输入、失焦或保存也会重复读取全部项目和任务。

根因：把扫描同时当成页面初始化、状态刷新、字段校验和保存后的同步手段，扫描触发点分散在多个 watch/event 中。

正确处理：

1. 进入 Agent 设置页或打开快速配置时自动扫描一次，并缓存结果供下拉选择。
2. 后续只有用户点击“扫描/刷新”按钮才再次向 RabiPC Manager 请求项目和会话列表。
3. 展开/折叠、添加 Agent、输入、`blur`、保存、健康轮询和计时器都不能触发全量扫描；按名称 lookup 与全量 scan 分开。
4. 测试记录请求次数：页面进入 `+1`，每次显式点击 `+1`，其余交互和空闲等待保持不变。

### 3C. 测试和构建都绿，安装版仍运行旧逻辑

症状：源码单测已经证明只创建一次，实际 RabiPC Manager 仍创建两个任务；源目录与安装目录某些文件哈希相同，却仍观察到旧行为。

根因：TypeScript 输出根目录漂移产生 `dist/src/*`，旧 `dist/*.js` 没被清理；安装器采用覆盖复制，目标目录又保留旧文件，启动脚本继续运行旧根入口。

正确处理：固定 `rootDir`、构建前删除受控 `dist`、禁止 `dist/src` 阴影树；安装时对代码产物目录做安全的镜像替换而非叠加复制。验收必须检查实际 launcher 入口包含新合同、源/安装关键文件哈希一致且安装目录没有阴影运行树。

### 4. 后台任务没有桌面端工具，也不能实时刷新

症状：桌面 Codex 中可调用 `codex_app__*`，RabiRoute 投递到独立 app-server 后却提示工具不存在；Desktop 任务也不会即时出现该条消息或运行状态。

根因：工具和实时事件属于当前任务 owner，不是会话文本的一部分。另一个 app-server 恢复相同 thread ID，只共享持久化记录，不会变成 Desktop owner。

正确处理：

- 实际 prompt 只通过 Desktop IPC 交给 Desktop owner。
- 目标任务未加载时先打开 `codex://threads/<id>`，等待 owner 接管后再 start/steer。
- Desktop 未加载成功就失败；不要把消息交给独立 app-server。
- 工具仍缺失时，说明该工具没有注册到目标 Desktop 任务；提示词不能注册工具。

### 5. 多个 app-server 导致任务看起来不联通

对于“必须在 Desktop 实时可见”的 Codex adapter，多个执行 Runtime 就是错误架构。它会产生三种不同步：持久化记录稍后可见但实时事件不通、工具注册不通、active turn 状态不通。

正确做法是：Desktop 只拥有自己的 Runtime；RabiRoute 只连接 Desktop IPC；Codex CLI 仍是独立产品入口，不参与这一条 route 的实际消息执行。多个 gateway 还必须串行投递并避免重复消费同一事件。

### 6. 把扫描结果当成已经验证可用

检测到可执行文件、读取到本地 session 文件或打开了网页，只说明“发现了候选”，不代表能恢复会话、重复投递、读取结果或处理权限请求。

能力等级必须诚实：

- `verified`：真实完成扫描、绑定、同会话重复投递、结果/状态确认和失败诊断。
- `experimental`：协议存在但端到端链路尚未全部验证。
- `stub`：只能打开外部页面、复制提示词或人工接力。

## 正确架构

```mermaid
flowchart LR
    I["QQ / Webhook / 语音 / 定时器"] --> R["RabiRoute：上下文、路由、动作门"]
    R --> A["Agent Adapter"]
    A -->|"精确任务 ID；本轮 cwd"| B["Codex Desktop IPC bridge"]
    B -->|"任务未加载：codex://threads/id"| D["Codex / ChatGPT Desktop"]
    B -->|"follower start / steer"| D
    D --> O["Desktop task owner"]
    O --> T["同一个用户可见任务、实时事件与桌面工具"]
    A -->|"官方 CLI；cwd + session"| P["Copilot CLI"]
    A -->|"HTTP / 插件 API"| S["AstrBot 服务"]
    A -->|"人工接力"| M["Marvis / 桌面跳转"]
    X["短生命周期 app-server"] -. "仅在新名称时创建空任务；不执行 prompt" .-> D
```

生命周期规则：

| 对象 | 谁启动/停止 | RabiRoute 能做什么 | 禁止做什么 |
| --- | --- | --- | --- |
| Codex/ChatGPT Desktop | Desktop 自己 | 连接 IPC、读取任务候选、用 deeplink 加载目标 | 改用户环境让它依赖 RabiRoute；Desktop 缺席时备用执行 |
| Codex Desktop bridge | RabiRoute gateway | 向精确任务 owner start/steer | 自己执行 prompt、模糊切换同名任务 |
| 任务元数据 bootstrap | Codex adapter | 仅在用户输入新名称时创建空任务，并在首条消息后恢复用户名称 | 携带真实 prompt、执行 turn、成为 fallback |
| Copilot CLI | Copilot adapter | 用官方 CLI 启动当前投递进程 | 把私有 session 文件当官方 resume 成功 |
| AstrBot | AstrBot/运维服务 | 健康检查、认证、插件 API 投递 | 未经授权接管服务生命周期或写秘密配置 |
| 远程 Agent bridge | 目标设备的 bridge | 在目标设备使用固定版本官方接口 | 让一台设备依赖另一台桌面私有 IPC |
| Marvis 等跳转端 | 外部应用自己 | 打开应用、复制/交接提示 | 宣称已完成可靠会话注入和回传 |

## 每种 Agent 端的正确做法

### Codex

- Desktop 左侧栏共用的 `session_index.jsonl.thread_name` 提供唯一用户可见名称；本地状态库提供任务 ID、cwd、归档、时间和 owner/rollout 定位。两者按完整 ID 合并，下拉显示侧栏 `Name` 和最后时间，内部保存完整 opaque ID。
- 配置绑定统一走一个 resolver：有效 ID 且未归档 → 精确绑定并使用本轮 cwd，不比较任务保存的默认 cwd 或可变标题；ID 为空/非法/失效 → 保存名称 + 规范化 cwd；一个或多个同名 → 按 `updatedAt` 自动绑定唯一最新者；零匹配 → 创建空任务；最大时间并列 → 返回候选。
- 投递前按最终 ID 读取任务并校验规范化 `cwd`；目录冲突、重名未消歧或 owner 无法加载都停止。
- 通过 Desktop IPC 先 steer；确认没有活动轮次时再 start。
- `no-client-found` 时先只用 deeplink 加载目标任务并重试，绝不转给独立 app-server。重试后精确 ID 已无法从本地状态读取，才按旧 ID 隔离地创建替代任务、重新投递并返回警告；任务仍存在时保留原失败。
- 实际 prompt 由 Desktop owner 执行，因此沿用该任务的模型、工具、沙箱和审批。
- 短生命周期 app-server 只负责读取用户可见任务元数据，以及在用户输入新名称时创建/命名空任务；它不得接收真实 prompt 或执行 turn，完成元数据操作后立即退出。
- Desktop IPC 属于版本敏感合同；Desktop 升级后必须先跑探测和可见性烟测，失败时保持 fail closed。

### Copilot CLI

- 可执行文件和私有 session-state 只能用于发现候选。
- 必须用官方 CLI 的 `cwd` / `--resume` 实际验证所选 session。
- Windows 下验证长 prompt、编码、退出码、认证失效和同 session 重复投递。
- 没完成真实 resume 和重复投递前保持 `experimental`。

### AstrBot

- 把它视为外部服务：检查 endpoint、认证、插件版本和插件健康。
- 若官方 API 有 bot、channel、workspace、session，分别建模，不强行套 Codex thread。
- 若没有会话 API，明确显示“使用默认管线，无可选会话”。
- 密码/token 不写进日志、示例或可提交配置。

### Marvis 与其他桌面跳转端

- 只有打开应用、URL 或复制 prompt 时，按人工接力 adapter 处理。
- UI 明确标记 `stub` 或 `experimental`，不展示假的会话下拉。
- 获得公开注入和回传 API 后，才升级为可靠 Agent adapter。

### 远程 Agent

- 每台目标设备的 bridge 使用该设备上固定版本的公开 Runtime 接口。
- 远程消息保留 device、workspace、session ID 和幂等键，防止跨设备串会话或重复投递。
- 远程设备离线时返回可诊断状态，不回退到另一台机器的同名会话。

## 会话绑定算法

解析并保存配置时：

```text
显示：name + updatedAt
保存：agentType + endpoint/runtimeProfile + savedName + fullSessionId + normalizedProjectPath

有效 fullSessionId -> 精确读取 owner 记录
ID 存在且 cwd 匹配、未归档 -> 直接绑定，不比较 title
ID 为空/非法/失效 -> 按 savedName + normalizedProjectPath 查询
一个或多个同名 -> 按 updatedAt 保存唯一最新任务的 ID
零匹配 -> 创建空任务并保存新 ID
最大 updatedAt 并列或无有效时间 -> 返回候选，等待用户选择
```

投递时：

```text
1. 从 Desktop 状态按 fullSessionId 读取任务
2. 校验任务 cwd 与配置项目目录
3. 连接 Desktop IPC，尝试交给目标任务 owner
4. 若没有 owner，deeplink 打开该任务并有限重试
5. 若有 active turn，则 follower steer；否则 follower start
6. 写入成功状态、实际 session ID 和时间
7. Desktop 缺席、最终 ID 不存在或 cwd 冲突时停止；没有执行 fallback
```

新建时：

- 下拉选择永远绑定 ID。
- 用户直接输入名称且无匹配项，resolver 自动创建空任务。
- 存在一个精确名称匹配时自动绑定，并在界面显示其时间和项目。
- 存在多个同名同 cwd 匹配时自动绑定 `updatedAt` 唯一最新者，不创建新任务；最大时间并列或都无有效时间时才让用户选择。

## 工具和能力合同

Adapter 需要分别报告：

- `transportCapabilities`：Desktop IPC 是否就绪、能否加载目标任务、start、steer。
- `turnCapabilities`：目标 Desktop 任务实际注册的工具、审批和文件权限。
- `hostCapabilities`：Desktop 是否运行并能拥有目标任务；对 Codex 主链是健康条件，不是装饰信息。

不要用一个 `connected: true` 掩盖三者差异。IPC 管道可连接仍不代表目标任务 webview 已成为 owner；必须以该 owner 接受 start/steer 为投递成功。

## 上线前必须覆盖的测试矩阵

| 场景 | 预期结果 |
| --- | --- |
| RabiRoute 未启动，单独冷启动 Agent/Desktop | 正常启动 |
| Agent/Desktop 未启动，RabiRoute 启动 | Manager 正常；Codex adapter 显示 Desktop 未就绪，不启动备用 Runtime |
| 分别关闭/重启 RabiRoute 和 Agent | 互不拖死；状态可恢复 |
| 用户环境残留旧 endpoint | 不被普通 adapter 继承；给出清理提示 |
| 会话重名 | UI 以时间/项目区分，内部按 ID |
| 会话 ID 不是 UUID、过期或删除 | 按名称 + 规范化 cwd 自动解析；一个或多个匹配绑定唯一最新者，零匹配创建，最大时间并列要求选择 |
| 保存 ID 指向已归档任务 | 真实投递创建新任务并更新绑定；不复用其它同名任务 |
| Desktop 改名、默认 cwd 不同或 SQLite 标题变成首条 prompt | 完整 ID 继续按当前 cwd 续投；不查名、不创建 |
| Rabi 端明确输入新名称 | UI 先清空旧 ID，再按新名称唯一重绑或只创建一次 |
| 会话总数超过 100 | 分页/搜索仍能访问全部任务；WebGUI 不固定截断 |
| 设置页进入、展开、输入、blur、保存和空闲等待 | 只有页面进入和显式点击扫描增加扫描请求；其余操作请求数不变 |
| cwd 不一致 | 拒绝投递并显示两边路径 |
| 同一会话连续投递两次 | 不创建意外新会话 |
| 已有 active turn | 使用 steer 或明确排队，不并发 start |
| Desktop 任务应有的工具缺失 | 确认实际轮次由 Desktop owner 执行；仍缺失则报告任务能力缺失 |
| 登录过期、服务离线、权限请求 | 可行动错误；审批 fail-closed |
| 两个 gateway 同时运行 | 有租约/幂等或明确禁止，不能重复消费 |
| Manager 在连接中途退出 | 不破坏 Desktop；关闭自己的 IPC 客户端和未完成的空任务 bootstrap |
| 安装版启动入口 | 无 `dist/src` 阴影树；实际 launcher 文件包含当前 resolver；源/安装关键产物哈希一致 |

测试不能只覆盖“服务已经启动时能连接”。冷启动、依赖缺席、残留配置和独立退出才是发现所有权错误的关键。

## 实施检查清单

设计前：

- [ ] 写清 Agent、宿主、Runtime、Transport、Session 和 Tool 分别由谁拥有。
- [ ] 找到 owner 的真实 API/IPC/CLI；本地状态只作只读候选发现，不直接写。
- [ ] 明确该 Agent 是否真的有项目、会话和回传概念。
- [ ] 确认不会写用户级环境变量、注册表或外部应用启动配置。

实现时：

- [ ] scan 返回 `maturity`、真实 transport 模式、host 是否必需和 warnings。
- [ ] 会话 value 使用完整 ID，同时保存可见名称；最后时间只用于显示。
- [ ] 投递前验证完整 ID、cwd、归档状态、Desktop owner 和 active turn；不把可变 title 当身份。
- [ ] 项目/会话扫描只在页面进入一次或显式点击扫描时触发，不绑定到展开、输入、`blur`、保存和计时器。
- [ ] 工具能力来自当前 Runtime 探测，不来自 prompt 假设。
- [ ] 错误分类为未安装、未登录、未启动、会话失效、目录冲突、工具缺失、权限拒绝。
- [ ] 外部动作和审批保持 fail-closed。

完成时：

- [ ] 完成同一会话两次真实投递。
- [ ] 完成 RabiRoute 缺席和 Agent 缺席的双向冷启动测试。
- [ ] 完成重名、失效 ID、两端改名、错误 cwd、扫描次数、工具缺失和认证过期测试。
- [ ] 验证构建与安装目录没有阴影运行树，实际启动入口就是本次构建产物。
- [ ] 文档、WebGUI、状态 API 与实际 maturity 一致。
- [ ] `git diff` 证明没有意外修改用户全局配置或私有数据。

## 相关实现与文档

- `src/agentAdapters/`：各 Agent adapter 与 Manager 扫描入口。
- `src/plugins/io.rabiroute.agent.codex/src/codexDesktopBridge.ts`：Desktop 任务发现、IPC、deeplink 唤醒与 fail-closed 投递。
- `src/plugins/io.rabiroute.agent.codex/src/codexAppServerClient.ts`：仅用于新名称创建空任务的 bootstrap 客户端。
- `src/agentThreads.ts`：正式的 Agent thread 桥接 API。
- `docs/rabi-agent-interfaces.md`：RabiRoute 暴露给 Agent 的接口和工具边界。
- `docs/code-architecture.md`：模块所有权和 Codex runtime 边界。
- `docs/troubleshooting.md`：用户侧故障恢复。
- `skills/create-rabiroute-agent-adapter/SKILL.md`：新增或改造 Agent 端时必须执行的工作流。
