<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# Crush Agent 端

把聊天消息投递到本机 [Crush](https://crush.charm.land) 的**指定会话**，并让 RibiWebGUI 的「Agent 路由」看到安装、provider、项目、会话和诊断状态。

- 插件包：`io.rabiroute.agent.crush`（版本 `0.1.0`）
- 能力：`agent.adapter.crush@1`，Route 端点类型 `agent:crush`
- 成熟度：**实验（experimental）**
- 本机实测状态：**未安装 Crush**，因此没有完成真机端到端投递；扫描与投递逻辑由 41 条单元测试覆盖（真实 SQLite 会话库 + 桩进程），见「验收记录」

## 这个适配器做什么

Crush 自己拥有会话、模型、工具和本地权限。本适配器只做三件事：

1. **只读发现**：找到 Crush 可执行文件、版本、provider 凭据来源、项目目录和会话列表。
2. **绑定会话**：把用户选中的会话保存成完整会话 ID + 可见名称 + 会话自己的项目目录。
3. **真实投递**：把消息交给 `crush run --session <会话ID>`，由 Crush 自己执行这一轮并写回同一个会话。

不新建第二套 Runtime、不复制 Crush 的模型与工具配置、不改 Crush 的全局配置、不执行 `crushrc`。

## 首次成功路径

1. **安装**：任选其一——`brew install charmbracelet/tap/crush`、`npm install -g @charmland/crush`、`winget install charmbracelet.crush`、`go install github.com/charmbracelet/crush@latest`。确认 `crush --version` 能输出版本号。
2. **配置 provider**：运行 `crush`，在模型选择器里粘贴 API key，或设置 provider 的 API key 环境变量（见下表）。
3. **在 Crush 里有一次会话**：正常用一次 Crush（TUI 或 `crush run`）产生会话。本适配器**只绑定已有会话，不会替你创建会话**。
4. **在 Rabi 里添加 Crush Agent**：进入「Agent 路由」→ 选择 Crush 卡片。页面进入时会自动扫描一次。
5. **按顺序选择**：CLI 路径（留空即用 PATH / WinGet / Scoop / npm / go 安装）→ 工作目录（用于筛选）→ 会话（下拉里带标题、时间和项目）→ 模型（可选）。
6. **保存路线**，然后给这条路线发一条消息。消息会进入所选 Crush 会话，回复也会被读回 Rabi 的状态。

扫描只在进入设置界面时自动执行一次；之后只有你点「刷新扫描」才会再次请求。

## 字段与环境变量

| Route 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `crushSessionId` | `CRUSH_SESSION_ID` | 完整会话 UUID（`crush session list` 的 `uuid`），会话身份，保存后优先使用 |
| `crushSessionName` | `CRUSH_SESSION_NAME` | 显示名称，用于下拉和无 ID 时辨认 |
| `crushCwd` | `CRUSH_CWD` | 工作目录筛选值；投递时以会话自己记录的项目目录为准 |
| `crushCliBin` | `CRUSH_CLI_BIN` | 可执行文件路径；留空则按 PATH、WinGet、Scoop、npm、go 顺序发现 |
| `crushModel` | `CRUSH_MODEL` | `provider/model`；留空用 Crush 为该会话保存的模型 |
| `crushDataDir` | `CRUSH_GLOBAL_DATA` | 覆盖 Crush 的机器数据目录，仅在扫描与诊断时使用 |

本适配器另外识别（只影响自身行为，不写用户环境）：

- `CRUSH_CLI_TIMEOUT_MS`：单次投递超时，默认 15 分钟。
- `CRUSH_CLI_PROBE_TIMEOUT_MS`：扫描单次调用超时，默认 10 秒。

## 投递是怎么做的

- **命令**：`crush run --cwd <会话所属项目> --session <会话UUID> --quiet [--model provider/model]`。
- **正文走 stdin**：`crush run` 在 stdin 是管道或文件时读取 stdin 并作为 prompt，因此消息不进入命令行参数，不受 Windows 参数长度和 `cmd` 转义影响。
- **目录用会话自己的项目**：投递前只读查会话库，确认该会话属于哪个项目，再用该项目的目录作为 `--cwd` 与子进程工作目录。Route 里的工作目录与本轮不一致时仍按会话的项目执行，并在状态里记 `sessionLookup: "degraded"`。
- **不额外提升权限**：适配器不加 `-y` / `-yy`。注意 `crush run` 自身会对该会话自动批准权限请求（Crush 源码 `internal/app/app.go` 的 `AutoApproveSession`），这是 Crush 非交互模式的行为，用户需要在 Crush 侧控制权限与工具。
- **串行**：同一适配器内的投递排队执行，避免同一会话同时跑两轮。
- **超时**：超时后结束整个进程树并返回 `CRUSH_TIMEOUT`。
- **附件**：`crush run` 没有文件参数，因此 `imagePaths` 会把本机绝对路径写进 prompt 末尾，由 Crush 自己用工具读取。

失败诊断按 Crush 自己的原文分类：

| 错误码 | 触发（Crush 原文） | 用户该做什么 |
| --- | --- | --- |
| `CRUSH_CLI_MISSING` | 找不到可执行文件 / `is not recognized` | 安装 Crush 或填写 CLI 路径 |
| `CRUSH_SESSION_REQUIRED` | 没有绑定会话 / ID 非法 | 在卡片里选择会话 |
| `CRUSH_SESSION_NOT_FOUND` | `session not found` | 刷新扫描后重新选择会话 |
| `CRUSH_SESSION_AMBIGUOUS` | `is ambiguous` | 从下拉里重新选择完整会话 |
| `CRUSH_SESSION_IS_CHILD` | `cannot continue a child session` | 选择顶层会话 |
| `CRUSH_WORKDIR_MISSING` | `failed to change directory` | 确认会话项目目录仍存在 |
| `CRUSH_PROVIDER_REQUIRED` | `no providers configured` | 先运行 `crush` 配置模型与 key |
| `CRUSH_AUTH_REQUIRED` | 401/403、`unauthorized`、`invalid api key` | 更新 provider 凭据 |
| `CRUSH_TIMEOUT` | 超过投递超时 | 检查模型额度与服务状态后重试 |
| `CRUSH_CLI_ERROR` | 其它错误原文 | 按返回的原文处理 |

## 扫描是怎么做的

1. **安装与版本**：解析 CLI 路径（显式配置 → `CRUSH_CLI_BIN` → WinGet / Scoop / npm / go 安装位置 → PATH），再跑 `crush --version`。
2. **项目**：读 Crush 自己维护的项目登记文件——Windows 上是 `%LOCALAPPDATA%\crush\projects.json`（字段 `path` / `data_dir` / `last_accessed`）。读不到文件即视为「还没有项目」，不会创建它。
3. **会话**：Crush 的会话库是**每个项目一个 SQLite**——`<项目>\.crush\crush.db` 的 `sessions` 表。扫描用 `node:sqlite` 以 `readOnly: true` 打开，只执行一条 `select`；文件不存在时直接视为该项目没有会话，因此扫描既不会建库也不会跑迁移。只在顶层会话（`parent_session_id` 为空）上列出，因为 `crush run --session` 不能续接子会话。
4. **CLI 回退**：如果当前 Node 运行时不提供 `node:sqlite`，或某个库无法只读打开，就退回 Crush 自己的只读命令 `crush session list --json --cwd <项目>`，并在 `sessionSource` 里标明来源（`sqlite` / `cli` / `mixed`）。
5. **provider**：读取 `~/.config/crush/crush.json`（旧版 JSON 配置，仍受支持）与 `%LOCALAPPDATA%\crush\crush.json` 里的 `providers` 名称，以及文档列出的 provider API key 环境变量**是否存在**。`crushrc` 是 Bash 脚本，适配器**只做文本匹配并标注为提示**，绝不执行。
6. **分页**：会话按 `updated_at` 降序，超过上限（5000 条）截断并告警；一页默认 100 条，`hasMore` / `nextOffset` 明确返回，不把第一页当全部。

## 状态与诊断

每次投递都会写状态文件（当前 Route 的 `dataDir`）：

```text
<dataDir>/crush-agent-state.json
```

字段包括 `monitorThreadId`、`monitorThreadName`、`monitorProjectPath`、`sessionLookup`、`notificationCount`、`lastNotificationAt`、`lastReplyPreview`、`lastNotificationErrorCode`、`lastNotificationError`、`statePath`。卡片底部展示数据目录、项目清单、配置文件、会话读取来源、最后成功、最后错误、投递次数、回复预览和状态文件路径。

消息正文另存为 `<dataDir>/crush-prompts/<时间戳>-<随机>.txt`，路径记在 `lastPromptPath`。

## 隐私与安全

- **只读凭据来源**：只读配置里的 provider **名称**与环境变量**是否存在**，从不读取、记录或展示凭据值；`$VAR` 形式的 key 只检查变量名是否设置。
- **不执行用户配置**：`crushrc` 是 Bash 且被 Crush 视为可信代码，适配器只做文本匹配，不 `source`、不 `eval`。
- **不写用户数据库**：会话库以 SQLite 只读连接打开，SQL 固定为一条 `select`；测试用真实 SQLite 文件验证「打开不存在的库不会创建文件」。
- **扫描只读**：只跑 `crush --version`、`crush session list --json`（回退时）两条只读命令，不发送提示词、不创建会话、不改配置。
- **不改外部环境**：不写用户级环境变量、注册表或 Crush 配置；不启动、不停止、不改动用户的 Crush 进程。
- **不自动建会话**：Rabi 的投递合同（`AgentDeliveryOptions` → `deliver(): Promise<void>`）无法把新建会话 ID 回传并持久化，而 Crush 也不支持创建时命名。为避免每次投递都新开会话，本适配器在会话缺失时明确失败，要求在 Crush 里先建会话再扫描选择。

## 官方合同核对（2026-12-09 核实）

| 项目 | 结论 | 来源 |
| --- | --- | --- |
| 安装方式 | `brew install charmbracelet/tap/crush`、`npm install -g @charmland/crush`、`winget install charmbracelet.crush`、`yay -S crush`、`pkg install crush`、`go install github.com/charmbracelet/crush@latest` | [README](https://github.com/charmbracelet/crush)、[安装文档](https://crush.charm.land/installation) |
| 可执行名 | `crush`（Windows 为 `crush.exe`，npm 安装为 `crush.cmd`） | 同上 |
| 非交互投递 | `crush run [prompt...]`，支持 `-q/--quiet`、`-v/--verbose`、`-m/--model`、`--small-model`、`--reasoning-effort`、`-s/--session <id>`、`-C/--continue`；prompt 可来自参数或 stdin；**没有 `--json`** | `internal/cmd/run.go` |
| 会话列表 | `crush session list --json` → `[{id,uuid,title,created,modified}]`；另有 `show`/`last`/`rename`/`delete` | `internal/cmd/session.go` |
| 项目列表 | `crush projects --json` → `{projects:[{path,data_dir,last_accessed}]}` | `internal/cmd/projects.go` |
| 会话库 | 每个项目一个 SQLite：`<项目>\.crush\crush.db`，表 `sessions(id,parent_session_id,title,message_count,prompt_tokens,completion_tokens,cost,updated_at,created_at)`，时间戳为 Unix 秒 | `internal/db/connect.go`、`internal/db/migrations/20250424200609_initial.sql`、`internal/config/config.go`（`data_directory` 默认 `.crush`） |
| **Windows 数据目录** | `%LOCALAPPDATA%\crush`（`crush.json`、`projects.json`、`cache`）；`LOCALAPPDATA` 缺失时退到 `%USERPROFILE%\AppData\Local` | `internal/config/load.go` 的 `GlobalConfigData()` |
| **Windows 配置目录** | `%USERPROFILE%\.config\crush`（XDG 风格，**不是** `%APPDATA%`）；`XDG_CONFIG_HOME` 可覆盖 | `internal/config/load.go` 的 `GlobalConfig()` + `internal/home/home.go` |
| 配置格式 | 现行是 Bash 的 `crushrc`；`crush.json` 是旧格式、仍受支持但已弃用 | [配置文档](https://crush.charm.land/configuration/index) |
| provider 环境变量 | `HYPER_API_KEY`、`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`、`OPENROUTER_API_KEY` 等（适配器内置文档列表，仅检测存在性） | [API Keys 文档](https://crush.charm.land/providers/index) |
| 服务模式 | 有 `crush server`（`-H/--host`），以及由 `CRUSH_CLIENT_SERVER=1` 打开的多窗口客户端/服务端模式；Windows 上用命名管道。**没有 ACP 命令**（仓库里没有 ACP 实现） | `internal/cmd/server.go`、[Client/Server 文档](https://crush.charm.land/server/index) |
| 最新版本 | `v0.105.0`（2026-12-03 发布，含 `Windows_arm64` / `Windows_x86_64` 产物） | [releases](https://github.com/charmbracelet/crush/releases) |
| 其它 | `crush dirs`（打印配置与数据目录）、`crush login` / `logout`、`crush logs`、`crush stats`、`crush --clean` | `internal/cmd/*.go`、[CLI 参考](https://crush.charm.land/reference/cli) |

## 验收记录

本机（Windows）实测：

```text
Get-Command crush → 无
Test-Path "$env:USERPROFILE\.local\share\crush" → False
```

即 **Crush 未安装**，因此没有真机投递证据，成熟度保持 `experimental`。

已完成的验证（可复跑）：

```powershell
# 单元测试：真实 SQLite 会话库（按官方迁移建表）+ 桩进程
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.crush/src/*.test.ts" "src/plugins/io.rabiroute.agent.crush/src/agentAdapters/*.test.ts"
# 结果：tests 41 / pass 41 / fail 0

# 类型检查
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.crush/tsconfig.typecheck.json
# 结果：无输出（通过）
```

覆盖到的行为：

1. Windows 数据根 `%LOCALAPPDATA%\crush`、配置根 `%USERPROFILE%\.config\crush`、`XDG_*` 与 `CRUSH_GLOBAL_DATA` / `CRUSH_GLOBAL_CONFIG` 覆盖。
2. `projects.json` 字段解析、缺文件不报错不创建、路径规范化比较。
3. 会话库只读读取：顶层会话按 `updated_at` 降序、子会话排除、时间戳转 ISO、缺库视为空且不建库、损坏库报错而不是当作空项目。
4. 会话身份：精确 ID 命中；无 ID 时按名称查找，同名取最新，最新时间并列返回候选。
5. 投递：参数与 stdin、会话自己的项目目录优先、两次投递同一会话不新建、失败码与状态文件落盘、缺会话在跑模型前失败且不创建数据库。
6. 扫描：安装/版本/provider/项目/会话/分页/查询、CLI 回退路径、`crushrc` 只作提示。
7. 包元数据自检：`agent-adapter.json` / `rabi.plugin.json` / `package.json` / `route-config.json` / 两个 build 清单的身份、前缀、投影和产物存在性一致。

**未完成的验证**：真机 `crush run` 投递、真实回复读回、真实 `crush session list` 输出、Windows 上 `crush.exe` 与 `.cmd` 包装器的实际启动。这些需要在安装了 Crush 的机器上补，补齐后才能评估是否升级为 `verified`。

## 已知边界

- **不自动创建会话**：Rabi 的投递合同无法回传并持久化新会话 ID，Crush 也不能在创建时命名；因此缺会话时明确失败，避免每次投递新开会话。
- **不常驻服务**：投递走一次性 `crush run` 进程，不使用 `crush server`，不占用端口，也不依赖用户是否开着 Crush。
- **桌面实时可见性**：Crush 是终端 TUI，没有「桌面任务 owner」概念；消息写入 Crush 自己的会话记录，用户在 TUI 里打开同一会话即可看到。本适配器不声称能唤醒某个已打开的 TUI 视图。
- **不续接子会话**：`crush run --session` 拒绝子会话，扫描只列顶层会话。
- **权限自动批准**：`crush run` 自身会为该会话自动批准权限请求；适配器不加 `-y`，也不替用户改变 Crush 的权限策略。
- **provider 检测是只读推断**：`crushrc` 不执行，只能给出提示；最终以 Crush 自己能否跑通一轮为准。
- **CLI 回退的写入风险**：`crush session list` 由 Crush 自己打开数据库，升级后首次打开可能触发 Crush 自己的迁移；只读直读路径没有这个问题，扫描优先走直读。

## 目录

```text
agent-adapter.json          平台类型、能力、成熟度、会话字段映射
rabi.plugin.json            插件清单（manager / gateway / web 入口）
route-config.json           Route 字段与运行时环境变量投影
manager.mjs / gateway.mjs   宿主入口（扫描契约 / 投递操作）
runtime.build.json          gateway 侧构建入口
manager-runtime.build.json  manager 侧构建入口 + scan worker
src/crushPaths.ts           Crush 配置/数据/项目路径解析（Windows 结论固化为代码）
src/crushSessions.ts        会话库只读读取与会话解析
src/crushCli.ts             投递、参数、错误分类、状态文件
src/crushDiscovery.ts       安装/版本/provider/项目/会话扫描
src/agentAdapters/*         Manager 侧扫描 worker 与操作注册
web/*                       RibiWebGUI 卡片、扫描查询与翻译
```
