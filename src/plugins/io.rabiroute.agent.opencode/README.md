<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# opencode Agent 端

在「Agent 服务 → Agent 会话」选择未归档的 OpenCode 主会话，可查看历史、发送文字和添加本机图片。Rabi 用原目录和会话 ID 调用 CLI。子会话和缺少工作目录的记录只读。如果未收到目标会话的完成事件，请先核对原记录。

把聊天消息投递到本机 [opencode](https://opencode.ai/docs/) 的**指定会话**，并让 RibiWebGUI 的「Agent 路由」看到安装、登录、项目、会话和诊断状态。

- 插件包：`io.rabiroute.agent.opencode`（版本 `0.1.7`）
- 能力：`agent.adapter.opencode@1`，Route 端点类型 `agent:opencode`
- 成熟度：**已验证（verified）**，验证范围见下文「验收记录」
- 实测版本：opencode CLI `1.18.30`（Windows，npm 全局安装）

## 这个适配器做什么

opencode 自己拥有会话、模型、工具和本地权限。本适配器只做三件事：

1. **只读发现**：找到 opencode 可执行文件、版本、登录凭据的 provider 名称、项目目录和会话列表。
2. **绑定会话**：把用户选中的会话保存成完整会话 ID + 可见名称 + 会话目录。
3. **真实投递**：把消息交给 `opencode run --session <会话ID>`，由 opencode 自己执行这一轮并写回同一个会话。

不新建第二套 Runtime、不复制 opencode 的模型与工具配置、不改 opencode 的全局配置。

## 首次成功路径

1. **安装**：`npm i -g opencode-ai`，确认 `opencode --version` 能输出版本号。
2. **登录**：在终端运行 `opencode auth login`，按提示选择 provider 并完成授权。
3. **在 opencode 里有一个会话**：先用 `opencode`（TUI）或 `opencode run` 创建/使用一个会话。本适配器**只绑定已有会话，不会替你创建会话**。
4. **在 Rabi 里添加 opencode Agent**：进入「Agent 路由」→ 选择 opencode 卡片。页面进入时会自动扫描一次。
5. **按顺序选择**：CLI 路径（留空即用 npm 全局安装）→ 工作目录（用于筛选）→ 会话（下拉里带标题和时间）→ 模型（可选，留空用 opencode 自己的默认模型）。
6. **保存路线**，然后给这条路线发一条消息。消息会出现在所选 opencode 会话里，回复也会被读回 Rabi 的状态。

扫描只在进入设置界面时自动执行一次；之后只有你点「刷新扫描」才会再次请求。

## 字段与环境变量

| Route 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `opencodeThreadId` | `OPENCODE_THREAD_ID` | 完整会话 ID（`ses_…`），任务身份，保存后优先使用 |
| `opencodeThreadName` | `OPENCODE_THREAD_NAME` | 显示名称，用于下拉和无 ID 时辨认 |
| `opencodeCwd` | `OPENCODE_CWD` | 会话目录；投递时以 opencode 自己记录的会话目录为准 |
| `opencodeCliBin` | `OPENCODE_CLI_BIN` | 可执行文件路径；留空则用 `%APPDATA%\npm` 下的安装或 PATH |
| `opencodeModel` | `OPENCODE_MODEL` | `provider/model`；留空用 opencode 默认模型 |

可选环境变量：`OPENCODE_DATA_DIR`（覆盖数据目录，默认 `%USERPROFILE%\.local\share\opencode`）、`OPENCODE_CLI_TIMEOUT_MS`（单次投递超时，默认 15 分钟）、`OPENCODE_CLI_PROBE_TIMEOUT_MS`（扫描单次调用超时，默认 10 秒）。

## 投递是怎么做的

- **命令**：`opencode run --session <id> --dir <会话目录> --format json [--model provider/model] [--file 附件…]`。
- **正文走 stdin**：消息不进入命令行参数，因此不受 Windows 参数长度和 `cmd` 转义影响。
- **目录用会话自己的**：投递前先只读查询该会话记录的目录，并把它作为 `--dir` 和子进程工作目录。会话目录与 Route 里保存的目录不一致时仍按会话目录执行，并在状态里记 `sessionLookup: "degraded"`。
- **串行**：同一适配器内的投递排队执行，避免同一会话同时跑两轮。
- **回执**：CLI 正常退出并返回原会话的 step 完成事件后才计为成功。遇到会话 ID 不一致或缺失完成事件时，先核对原会话。
- **超时**：超时后结束整个进程树并返回 `OPENCODE_TIMEOUT`。
- **失败诊断**（按 CLI 原文分类）：

| 错误码 | 触发 | 用户该做什么 |
| --- | --- | --- |
| `OPENCODE_CLI_MISSING` | 找不到可执行文件 | 安装 opencode 或填写 CLI 路径 |
| `OPENCODE_SESSION_REQUIRED` | 没有绑定会话 / ID 非法 | 在卡片里选择会话 |
| `OPENCODE_SESSION_NOT_FOUND` | CLI 报 `Session not found` | 刷新扫描后重新选择会话 |
| `OPENCODE_SESSION_MISMATCH` | 原生事件含其他会话 ID | 核对原会话和本次 CLI 回执 |
| `OPENCODE_OUTPUT_UNREADABLE` | 未收到目标会话的完成事件 | 核对原会话和本次 CLI 回执 |
| `OPENCODE_WORKDIR_MISSING` | CLI 报 `Failed to change directory` | 确认会话目录仍存在 |
| `OPENCODE_AUTH_REQUIRED` | `api_key_expired` / `authentication_error` / 401 | 重新运行 `opencode auth login` |
| `OPENCODE_LOOKUP_FAILED` | 会话目录读取失败且无可用目录 | 检查 CLI，或先填写工作目录 |
| `OPENCODE_TIMEOUT` | 超过投递超时 | 检查模型额度与服务状态后重试 |
| `OPENCODE_CLI_ERROR` | 其它 CLI 错误事件 | 按返回的原文处理 |

## 状态与诊断

每次投递都会写状态文件（当前 Route 的 `dataDir`）：

```text
<dataDir>/opencode-agent-state.json
```

字段包括 `monitorThreadId`、`monitorThreadName`、`monitorProjectPath`、`sessionLookup`、`notificationCount`、`lastNotificationAt`、`lastReplyPreview`、`lastCost`、`lastNotificationErrorCode`、`lastNotificationError`、`statePath`。卡片底部展示最后成功时间、最后错误、投递次数、回复预览和状态文件路径。

消息正文会另存为 `<dataDir>/opencode-prompts/<时间戳>-<随机>.txt`，路径记在 `lastPromptPath`。

## 隐私与安全

- 只读取 `auth.json` 里的 **provider 名称**，从不读取、记录或展示凭据值。
- 扫描只执行 `opencode --version`、`opencode db "select …"`、`opencode models` 三条只读命令，不发送提示词、不创建会话、不改配置。
- 不写用户级环境变量、注册表或 opencode 配置；不启动、不停止、不改动用户的 opencode 进程。
- 消息只在用户显式发送时进入 opencode；本适配器不轮询、不定时投递。

## 实测协议事实（opencode 1.18.30）

| 项目 | 结论 |
| --- | --- |
| 可执行文件 | `%APPDATA%\npm\node_modules\opencode-ai\bin\opencode.exe`；同目录 `opencode.cmd` 是包装器，也能投递但更慢 |
| `session list --format json` | **按当前目录所属项目过滤**：在 git 项目目录只列该项目会话，在普通目录列 `global` 项目会话。因此扫描不用它 |
| `db "<select>" --format json` | 返回干净 JSON，可一次读出全部会话（含 `directory`、`title`、`time_updated`、`time_archived`），约 1 秒 |
| 数据目录 | `%USERPROFILE%\.local\share\opencode`（含 `opencode.db`、`auth.json`、`repos`、`log`）；`~/.opencode` 不存在 |
| `opencode.db` | SQLite（WAL）：`project`、`project_directory`、`session`（`id`/`project_id`/`directory`/`title`/`time_updated`/`time_archived`/`model`/`cost`）、`message`、`part`、`session_message`、`todo`、`credential` 等 |
| `auth.json` | `{ "<provider>": { "type": "api", "key": "…" } }`；provider 名可直接用于登录状态 |
| `run --format json` | 每行一个事件：`step_start`、`text`（`part.text`）、`step_finish`（`part.cost`）、`error`（`error.name`/`error.data.message`），均带 `sessionID` |
| `run -s` 复用 | 同一会话连续投递不新建会话（已验证同名会话仍为 1 条） |
| 失败原文 | `Error: Session not found`、`Error: Failed to change directory to <dir>`、`{"type":"error","error":{"name":"UnknownError",…}}`，退出码非 0 |
| `serve` | `GET /doc` 提供 OpenAPI；`GET /session?directory=…` 按目录列会话；未设 `OPENCODE_SERVER_PASSWORD` 时打印 `server is unsecured`。本适配器不使用常驻服务，只在需要时用 CLI |
| 登录命令 | `opencode auth login`（`providers login` 同义，交互式，无法在无终端环境自动完成） |

## 验收记录

`scripts/opencode-smoke.ts` 是真实端到端验证入口，跑真实 CLI 与真实会话：

```powershell
node --import tsx src/plugins/io.rabiroute.agent.opencode/scripts/opencode-smoke.ts
```

2026-12-09 实测结果（opencode 1.18.30，模型 `opencode/deepseek-v4.1-flash-free`）：

1. 扫描：`installed=true`、`version=1.18.30`、`loggedIn=true`、34 个会话、无分页残留。
2. 保存绑定：Route 字段经共享投影后 ID/名称/目录一致（`fieldsMatch=true`）。
3. 同一会话连续两条：回复分别是 `RabiRoute injection OK.` 与 `RabiRoute repeat injection OK.`，两次 `sessionID` 相同。
4. 不新建会话：同名会话数量仍为 1。
5. 读回状态：状态文件 `notificationCount=2`、`lastReplyPreview` 为第二条回复、`lastNotificationError=null`。
6. 失败诊断：不存在的会话返回 `OPENCODE_SESSION_NOT_FOUND`，状态文件记录该错误码且 `bound=false`。

成本：两条真实投递使用免费模型，`cost=0`。未向用户已有会话发送测试消息。

单元测试：

```powershell
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.opencode/src/*.test.ts"
```

## 已知边界

- **不自动创建会话**：opencode 会话由 opencode 自己创建；Rabi 只绑定已存在会话。输入的名称匹配不到任何会话时，卡片会先清空旧 ID，避免旧 ID 覆盖新选择。
- **不常驻 `serve`**：投递走一次性 CLI 进程，不占用端口，也不依赖用户是否开着 opencode。
- **多目录会话**：会话属于它自己的目录，投递按该目录执行；跨目录投递在实测中出现过进程不退出（消息已送达但不返回），因此不采用。
- **桌面实时可见性**：opencode 没有 Desktop owner 概念；消息写入 opencode 自己的会话记录，用户在 TUI / `opencode web` 打开同一会话即可看到。本适配器不声称能唤醒某个已打开的 TUI 视图。
- **并发**：同一适配器内串行投递；不同会话的并发由 Rabi 侧排队，不做并行写同一存储。

## 目录

```text
agent-adapter.json          平台类型、能力、成熟度、会话字段映射
rabi.plugin.json            插件清单（manager / gateway / web 入口）
route-config.json           Route 字段与运行时环境变量投影
manager.mjs / gateway.mjs   宿主入口（扫描契约 / 投递操作）
src/opencodeCli.ts          投递、事件解析、错误分类、状态文件
src/opencodeDiscovery.ts    安装/版本/登录/项目/会话扫描
src/agentAdapters/*         Manager 侧扫描 worker 与操作注册
web/*                       RibiWebGUI 卡片、扫描查询与翻译
scripts/opencode-smoke.ts   真实端到端验证入口
```
