简体中文 | [English](./README_en.md)

# OpenClaw

把聊天消息交给本机 QClaw 内置的 OpenClaw 运行时，并投递到指定的 OpenClaw 会话。本包拥有该 Agent 的配置卡片、扫描、会话发现和投递实现；Manager 与 Gateway 使用同一原生插件 profile。

**能力等级：`experimental`（实验）。** 已验证扫描、运行时定位、网关健康探测、设备配对状态读取、会话列表解析和失败分类；**尚未验证**「绑定 → 同一会话连续两条消息 → 观察结果」这一段，原因是本机 OpenClaw 未完成设备配对，且该 agent 没有模型凭据。详细证据见下文「已验证范围」。

## 依赖

| 依赖 | 说明 |
| --- | --- |
| QClaw 桌面版 | 提供内置 OpenClaw 运行时与 Node。本包不安装、不启动、不升级它。 |
| OpenClaw 运行时 | `<QClaw>/v<版本>/resources/openclaw/node_modules/openclaw/openclaw.mjs`。安装包若仍是 `openclaw_*.tar` 分片状态，需要先让 QClaw 完成解包。 |
| 内置 Node | `<QClaw>/v<版本>/resources/node/node.exe`，`openclaw.mjs` 要求 Node ≥ 22.12。 |
| OpenClaw 网关 | 默认 `ws://127.0.0.1:18789`，读取 `~/.openclaw/openclaw.json` 的 `gateway.port`。 |
| 设备配对 | 网关需要批准本机设备的高权限 scope；未批准时投递会被网关拒绝。 |
| 模型凭据 | 该 agent 的 `auth-profiles.json`。缺失时网关能收到消息但无法完成 turn。 |

## 所有权

| 对象 | owner | 说明 |
| --- | --- | --- |
| QClaw 桌面应用 | 用户 / QClaw | 本包只读探测安装目录，从不启动、停止或升级。 |
| OpenClaw 网关进程 | 用户 / QClaw | 本包只做健康检查，不代启。`openclaw gateway` 由用户执行。 |
| Runtime（真实 turn 执行者） | OpenClaw 网关 | 唯一 owner。本包不创建第二 Runtime。 |
| Transport | 官方 `openclaw agent` CLI → 网关 WebSocket | 一条真实消息路径。 |
| Session | `~/.openclaw/agents/<agent>/sessions/sessions.json` 中的 `sessionId` | 完整 UUID 是会话身份。 |
| Turn / Tool / Approval | OpenClaw 网关 | 工具与审批由 OpenClaw 自己解释，Rabi 不代管。 |
| `~/.openclaw` 用户数据 | OpenClaw | 本包只读；不写配置、不改身份、不批准配对。 |

## 唯一真实消息路径

```text
RabiRoute 投递 → openclaw agent --agent <id> --session-id <uuid> --message <text> --json
              → OpenClaw 网关 → 该会话的 turn
```

投递实现有三条硬性约束：

1. **显式寻址**：每次投递都带 `--session-id`（或至少 `--agent`），从不依赖「最近一个会话」。
2. **拒绝内嵌回退**：官方 CLI 在网关不可用时会把 turn 回退到本地内嵌运行时，并在 stderr 打印 `Gateway agent failed; falling back to embedded`。本包检测到该标记时**按失败上报**，即使 CLI 退出码为 0，避免本地执行冒充网关投递成功。
3. **串行投递**：同一 route 的投递在进程内排队，避免并发 start 在同一 session key 上竞争。

## 扫描与状态

`GET /api/agent-adapters/scan/openclaw`（别名 `/api/scan/agents/openclaw`）返回：

- `installed`：是否找到 QClaw 安装或显式运行时根。
- `runtime`：`appVersion`、`runtimeVersion`、`versionDir`、`runtimeRoot`、`cliEntry`、`nodeBinary`、`pendingArchives`、`configFile`、`deviceAuth`、`deviceIdentity`。
- `endpoints[]`：网关地址与 `healthy`。
- `auth`：`loggedIn` 表示网关在线且没有待批准配对。
- `sessions[]`：优先读本地 session store 快照（`~/.openclaw/agents/<agent>/sessions/sessions.json`，毫秒级），读不到时才回退 `openclaw sessions --json --all-agents`（该命令在本机冷启动约 12–17 秒）。`id` 是完整 `sessionId`，`ownerId` 是 agent id。
- `sessionsSource`：`store` / `cli` / `none`，诊断区可据此判断列表来源。
- `warnings[]`：三种状态的下一步动作，以及未验证范围说明。
- `hasProject: false`：OpenClaw 没有 Rabi 项目概念，界面不显示项目目录。

扫描是只读的：不创建会话、不执行 turn、不启动进程、不写 `~/.openclaw`。网关未监听时先做一次 TCP 端口探测直接短路，因此本机实测扫描耗时约 11 ms；网关在线时才追加 `health` 与 `devices list`（各 5–6 秒，OpenClaw CLI 冷启动开销）。

## 三种安装状态与下一步

| 状态 | 判定 | 用户下一步 |
| --- | --- | --- |
| 只装了 QClaw，运行时未解包 | 找到版本目录，但缺少 `node_modules/openclaw/openclaw.mjs`，且存在 `openclaw_*.tar` | 启动一次 QClaw 让它完成解包，然后刷新 |
| 运行时可用，网关未启动 | `cliEntry` 存在，`health` 报 `gateway closed (1006 …)` | 在 QClaw 中启动 OpenClaw 网关，或执行 `openclaw gateway` |
| 网关已启动但未配对 | `health` 成功，`devices list` 有 `Pending (n)` | 在 QClaw 配对提示中批准，或执行 `openclaw devices approve <requestId>` |
| 网关已启动且已配对 | `health` 成功，无待批准配对 | 选择会话后投递 |

## 失败分类

每次失败都带 `code`、`stage`、可执行的中文提示和原文摘要（`raw`）：

| code | 含义 |
| --- | --- |
| `OPENCLAW_NOT_INSTALLED` | 未找到 QClaw / 运行时 |
| `OPENCLAW_RUNTIME_NOT_UNPACKED` | 已装 QClaw，但 `openclaw.mjs` 尚未解包 |
| `OPENCLAW_GATEWAY_UNCONFIGURED` | `openclaw.json` 缺少 gateway 配置 |
| `OPENCLAW_GATEWAY_UNREACHABLE` | 网关端口无响应（`gateway closed (1006 …)`、`ECONNREFUSED`） |
| `OPENCLAW_PAIRING_REQUIRED` | 设备配对未批准 / scope 不足 |
| `OPENCLAW_AUTH_REJECTED` | 网关鉴权拒绝（token/password 不匹配） |
| `OPENCLAW_MODEL_AUTH_MISSING` | 网关收到消息但该 agent 没有模型凭据 |
| `OPENCLAW_EMBEDDED_FALLBACK_REFUSED` | CLI 回退到内嵌运行时，未进入网关会话 |
| `OPENCLAW_SESSION_REQUIRED` | 既没有 session id 也没有 agent id |
| `OPENCLAW_PROTOCOL_ERROR` | 退出码 0 但没有可解析的 JSON 结果 |
| `OPENCLAW_DELIVERY_TIMEOUT` | 投递超时，网关可能仍在执行 |

`mayHaveCreatedSession` 为 true 的分类（内嵌回退、超时、模型凭据缺失）表示目标端可能已经产生了本地会话记录，重投前应先看会话列表。

## 限制

- **不自动启动网关**：启动 `openclaw gateway` 会改写 `~/.openclaw/openclaw.json` 并重新生成 `identity/device-auth.json`（本机实测）。这属于用户数据变更，因此本包只给命令和文档入口，不代劳。
- **不代批准配对**：`openclaw devices approve` 会扩大本机设备权限，必须由用户执行。
- **不支持跨机**：只面向本机 `127.0.0.1` 网关。
- **没有项目概念**：`hasProject=false`，界面不显示项目目录。
- **会话 store 是内部格式**：`sessions.json` 属于 OpenClaw 内部存储，字段按候选名兼容（`sessionId`/`id`、`updatedAt`/`updatedAtMs`）；解析不到时自动回退 CLI 列表。升级 OpenClaw 后请复核该文件结构。
- **不声明 agentThreads**：本包不做线程桥接，`capabilities` 为空，避免让 Plan/记忆整理误用未验证的会话能力。
- **长消息走文件**：超过 6000 字符时写入 `<dataDir>/openclaw-prompts/`，并把路径交给 agent 读取，避免 Windows argv 长度限制。
- **`openclaw.cmd` 不可直接调用**：它要求 Electron 注入 `QCLAW_CLI_NODE_BINARY` / `QCLAW_CLI_OPENCLAW_MJS`；本包直接调用内置 Node 加 `openclaw.mjs`。

## 安装与启动

1. 安装 QClaw 桌面版并至少启动一次，让它完成内置运行时解包。
2. 在 QClaw 中启用 OpenClaw 网关（或执行 `openclaw gateway`），确认 `health` 返回 agent 与会话存储。
3. 在网关配对提示中批准本机设备的高权限 scope；可用 `openclaw devices list` 核对 `Pending (0)`。
4. 为该 agent 配置模型凭据（QClaw 界面或 `openclaw agents add <id>`）。
5. 在 RibiWebGUI「Agent 路由」中添加 OpenClaw，点「刷新 OpenClaw」，选择会话后保存。
6. 发送一条测试消息，在 OpenClaw 侧确认同一会话收到，且第二次投递没有新建会话。

## 已验证范围

2026-12-09 在本机（QClaw `0.2.23.532`、OpenClaw `2026.4.21`）实测：

- ✅ 运行时定位：`...\resources\openclaw\node_modules\openclaw\openclaw.mjs` 存在，`package.json` 报 `name=openclaw`、`version=2026.4.21`。
- ✅ `openclaw --version` → `OpenClaw 2026.4.21 (f788c88)`。
- ✅ `openclaw sessions --json --all-agents` 返回 store 路径与 `sessionId`/`agentId`/`updatedAt` 字段。
- ✅ CLI 冷启动开销实测：`--version` 12.8 s、`sessions --json --all-agents` 16.5 s、`devices list` 3.6 s、`health` 5.2 s；因此会话列表优先读本地 store，扫描在网关离线时约 11 ms。
- ✅ `openclaw gateway` 在 `127.0.0.1:18789` 启动，`openclaw health` 返回 agent 与会话存储。
- ✅ 未配对时 `gateway call status` 与 `agent` 被拒绝，原文：`pairing required: device is asking for more scopes than currently approved (requestId: …)`。
- ✅ 网关不可用时 `health` 原文：`gateway closed (1006 abnormal closure (no close frame)): no close reason`。
- ✅ `openclaw agent` 在网关失败后回退内嵌运行时的标记：`Gateway agent failed; falling back to embedded`。
- ✅ 该 agent 缺模型凭据时的原文：`No API key found for provider "openai". Auth store: …auth-agents/dev/agent/auth-profiles.json`。
- ❌ 未完成：配对批准 + 模型凭据下的真实两条同会话投递。

## 配置字段

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `openclawAgentId` | `main` | OpenClaw agent id |
| `openclawSessionId` | 空 | 完整会话 UUID，投递身份 |
| `openclawSessionName` | `OpenClaw` | 显示名 |
| `openclawGatewayUrl` | 空 | 留空则读 `gateway.port`，再默认 `ws://127.0.0.1:18789` |
| `openclawRuntimeRoot` | 空 | 覆盖自动发现的运行时根 |
| `openclawTimeoutMs` | `600000` | CLI turn 超时（进程看门狗再多 30 秒） |

对应环境变量前缀为 `RABIROUTE_OPENCLAW_*`，避免与 OpenClaw 自己的 `OPENCLAW_*` 变量冲突。

配置切换与接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。
