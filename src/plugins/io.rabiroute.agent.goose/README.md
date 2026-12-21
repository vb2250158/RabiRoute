# goose Agent 端适配器

[English](README_en.md) · 简体中文

把 RabiRoute 的消息交给 **goose** 的一次真实执行。goose 是开源的本地 AI Agent（Rust CLI + 桌面版），
现属 [Agentic AI Foundation（Linux Foundation）](https://aaif.io/)，仓库
[aaif-goose/goose](https://github.com/aaif-goose/goose)（原 `block/goose` 已迁移）。本包只使用官方 CLI
这一条可编程路径。

## 成熟度：`experimental`

| 已核实 | 说明 |
| --- | --- |
| 安装检测 | Route 指定路径 / `RABIROUTE_GOOSE_BIN` / 安装器默认目录 / PATH，并运行 `goose --version` |
| 配置检测 | 读 goose 自己的 `config.yaml`，解析 `active_provider` 与 `providers.<name>.model` |
| 凭据状态 | 只检查 provider 凭据**环境变量是否存在**，不读取值；凭据本体始终由 goose 的钥匙串/`secrets.yaml` 管理 |
| 列会话 | `goose session list --format json`（官方合同），失败时只读打开 goose 的 SQLite 会话库 |
| 续接会话 | `goose run --resume --session-id <id> -i -` |
| 新建会话 | `goose run -n <name> -i -`，再把 goose 写回的 ID 绑定回 Route |
| 失败分类 | 未安装 / 未配置 provider 或凭据 / 会话不存在 / 目录不存在 / CLI 原文 / 超时 |
| 不写用户环境 | 不改注册表、用户环境变量、goose 的 `config.yaml`，也不写 goose 的数据库 |

**未验证的部分**（因此不是 `verified`）：本机没有安装 goose（`Get-Command goose` 无、
`~/.config/goose` 不存在、`%APPDATA%\Block\goose` 不存在），所以以上链路只按官方文档与源码合同、
加上单测验证过，没有完成"真实扫描 → 真实投递 → 读回结果"的端到端烟测。装好 goose 后请按
[验证](#验证)一节逐条确认。

## 联网核实的官方合同

核实时间 2026-12-09，来源为官方文档与仓库源码：

1. **安装与可执行名**
   - Windows CLI（PowerShell）：
     `Invoke-WebRequest -Uri "https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1" -OutFile "download_cli.ps1"; .\download_cli.ps1`
     - 安装脚本默认写到 `%USERPROFILE%\.local\bin\goose.exe`（`GOOSE_BIN_DIR` 可覆盖），并把 DLL 一起放在同一目录。
   - macOS/Linux CLI：
     `curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash`
   - macOS 桌面版：`brew install --cask block-goose`；macOS CLI 也有 `brew install block-goose-cli`。
   - 可执行名：`goose`。
   - https://goose-docs.ai/docs/getting-started/installation
2. **非交互运行**
   - `goose run -t "<text>"`、`goose run -i <file>`、`goose run -i -`（stdin）、`goose run --no-session`。
   - `--output-format text|json|stream-json`（默认 `text`）；`-q/--quiet` 只输出模型响应。
   - `--provider` / `--model` 覆盖本次运行的 provider 与模型。
   - 会话相关：`-n/--name`、`-r/--resume`、`--session-id`、`--path`，四者互斥；**`--session-id` 必须与 `--resume` 同时使用**，
     否则 CLI 直接报 `Cannot use --session-id without --resume`。
   - 新建会话的 `working_dir` 取自进程的当前目录（`create_session(std::env::current_dir()?)`）。
   - https://goose-docs.ai/docs/guides/running-tasks
   - https://goose-docs.ai/docs/guides/goose-cli-commands
3. **会话**
   - 列出：`goose session list [--format json] [--limit N] [--ascending] [-w <dir>]`；
     `json` 输出是 `Session[]`，含 `id`、`name`、`user_set_name`、`working_dir`、`created_at`、`updated_at`、`last_message_at` 等。
   - 续接交互式：`goose session --resume --session-id <id>`。
   - 存储：**自 goose 1.10.0 起改用 SQLite `sessions.db`**（旧 `.jsonl` 会自动导入但不再由 goose 管理）。
     路径为 `<data dir>/sessions/sessions.db`；`GOOSE_PATH_ROOT` 时为 `<root>/data/sessions/sessions.db`。
   - https://goose-docs.ai/docs/guides/goose-cli-commands（Session Storage Migration）
   - 数据目录实现：`crates/goose/src/config/paths.rs`（`GOOSE_PATH_ROOT` → `<root>/data`）
4. **配置与 provider**
   - 配置文件：macOS/Linux `~/.config/goose/config.yaml`；**Windows `%APPDATA%\Block\goose\config\config.yaml`**。
   - 内容：`active_provider` + `providers.<name>.{enabled,model,configured}`；旧版平铺的 `GOOSE_PROVIDER`/`GOOSE_MODEL`
     仍被读取并在升级时迁移。
   - 环境变量 `GOOSE_PROVIDER` / `GOOSE_MODEL` 覆盖本次进程的配置。
   - 同目录还有 `permission.yaml`、`secrets.yaml`（文件式密钥存储时）、`permissions/tool_permissions.json`。
   - `GOOSE_PATH_ROOT`（绝对路径）可整体搬移 config/data/state。
   - https://goose-docs.ai/docs/guides/config-files
   - https://goose-docs.ai/docs/guides/environment-variables
5. **本地服务模式**
   - `goose acp`：以 stdio 作为 ACP（Agent Client Protocol）agent server，供 Zed 等 ACP 客户端或自建客户端使用；
     goose Desktop 就是用 ACP 与后端通信。
   - `goose serve`：ACP over HTTP/WebSocket，默认 `127.0.0.1:3284`；除 `--dangerously-unauthenticated` 外必须设置
     `GOOSE_SERVER__SECRET_KEY`。
   - `goose term init/run`：终端集成会话；`goose info`：版本、配置位置、会话存储、日志位置。
   - 没有 `goose web` 这一子命令（文档里不存在）。
   - https://goose-docs.ai/docs/guides/goose-cli-commands

**明确不做的事**：不安装 goose（只给官方命令与文档入口）、不执行 `goose configure`、不写 goose 的
`config.yaml`/`secrets.yaml`/数据库、不改用户级环境变量或注册表、不使用 `goose acp`/`goose serve` 当投递通道、
不把桌面版自身的会话界面当作投递回执。

## 本机实测（事实）

```text
Get-Command goose        -> 无（未安装）
$env:USERPROFILE\.local\bin\goose.exe -> 不存在
~/.config/goose          -> 不存在
%APPDATA%\Block\goose    -> 不存在
node --version           -> v24.22.3（含 node:sqlite，可只读读取 goose 会话库）
```

因此本包在本机只能做到：扫描返回 `installed:false` + 安装候选 + 配置期望路径 + 明确的 `warnings`，
投递在提交点前就可能给出可行动错误，不会假装成功。

## 真实能力边界

- **一个真实消息路径**：只调用本机 goose CLI。没有第二个后台 Runtime、没有 fallback 通道。
- **会话身份**：Route 保存 goose 返回的完整 opaque `sessionId`；名称只用于显示与新建。
  已保存 ID 存在时一律 `--resume --session-id`，不因为名称变化或目录不同而改投别的会话。
- **执行目录**：以会话自己的 `working_dir` 为准；Route 指定的目录用于筛选/回退，二者不一致时状态里标 `sessionLookup: degraded`
  并在卡片提示，不静默切换。
- **会话库只读**：用 `node:sqlite` 以 `readOnly: true` 打开 `<data>/sessions/sessions.db`，只 `SELECT`。
  CLI 可用时优先用官方 `session list --format json`；CLI 失败才回退库读，并把 CLI 错误原样列出。
- **工具/权限**：工具能力来自 goose 自己的 extensions 配置；Rabi 不改 `permission.yaml`。
  `GOOSE_MODE` 只有在 Route 显式设置时才作为**子进程**环境变量传入，留空表示沿用 goose 自己的设置。
- **凭据**：不读、不存、不打印。只报告 provider 凭据环境变量是否存在。

## 首次成功路径

1. 安装 goose CLI（见上），确认 `goose --version` 有输出。
2. 运行一次 `goose configure`，选择 provider 与 model。
3. 在 goose 里创建并使用一个会话（`goose session -n my-project`），让它写入 `sessions.db`。
4. 回到 Rabi 的 Agent 设置页，添加 `goose`，点“刷新扫描”：
   - 应看到“已安装 + 版本 + 已配置 + N 个会话”；
   - 会话下拉约 1 秒内出现，显示 `名称 · 最后时间 · 工作目录`。
5. 选择会话 → 保存 → 从 QQ/Webhook 发一条真实消息，确认 goose 侧出现同一会话的新一轮。

## 配置字段

前缀全部为 `goose`；环境变量统一用 `RABIROUTE_GOOSE_*`，避免与 goose 自己的 `GOOSE_*` 变量语义冲突。

| Route 字段 | 环境变量 | 作用 |
| --- | --- | --- |
| `gooseSessionId` | `RABIROUTE_GOOSE_SESSION_ID` | 完整会话 ID（身份） |
| `gooseSessionName` | `RABIROUTE_GOOSE_SESSION_NAME` | 显示名 / 新建会话名 |
| `gooseCwd` | `RABIROUTE_GOOSE_CWD` | 本次执行目录（会话自己的 `working_dir` 优先） |
| `gooseBin` | `RABIROUTE_GOOSE_BIN` | goose 可执行文件路径 |
| `gooseProvider` | `RABIROUTE_GOOSE_PROVIDER` | `goose run --provider` |
| `gooseModel` | `RABIROUTE_GOOSE_MODEL` | `goose run --model` |
| `gooseMode` | `RABIROUTE_GOOSE_MODE` | 进程级 `GOOSE_MODE`（留空沿用 goose 设置） |
| `gooseTimeoutMs` | `RABIROUTE_GOOSE_TIMEOUT_MS` | 单次投递超时，默认 900000ms |

## 投递命令

```powershell
# 续接已绑定会话（prompt 走 stdin，不进命令行）
"<rendered message>" | goose run --resume --session-id 20251201_1 --output-format json -i -

# 新建会话（零匹配时）
"<rendered message>" | goose run -n "Rabi Session" --output-format json -i -
```

进程 `cwd` 为解析出的执行目录；`GOOSE_MODE` 仅在显式设置时附加；`--provider`/`--model` 仅在填写时附加。
消息另外落一份 `<dataDir>/goose-prompts/<ts>-<rand>.txt` 供事后核对（路径写进状态文件）。

## 状态与诊断

状态文件：`<Rabi dataDir>/goose-agent-state.json`（原子写，`0600`）。字段包括
`bound`、`monitorThreadId`、`monitorThreadName`、`monitorProjectPath`、`sessionMode`、`sessionLookup`、
`notificationCount`、`lastNotificationAt`、`lastNotificationError`、`lastNotificationErrorCode`、
`lastReplyPreview`、`lastStatus`、`lastTotalTokens`、`lastExitCode`、`lastPromptPath`、`statePath`。

失败码与可行动建议：

| 码 | 含义 | 下一步 |
| --- | --- | --- |
| `GOOSE_CLI_MISSING` | 找不到可执行文件 | 安装 goose 或填 CLI 路径 |
| `GOOSE_SESSION_REQUIRED` | 未绑定会话 | 刷新扫描后选择会话 |
| `GOOSE_SESSION_NOT_FOUND` | 会话不存在 | 重新扫描选择；先 `goose session list` 确认 |
| `GOOSE_WORKDIR_MISSING` | 目录不存在 | 重新选目录，或清空让适配器用会话目录 |
| `GOOSE_AUTH_REQUIRED` | provider 凭据不可用 | `goose configure` 或设置 provider 凭据变量 |
| `GOOSE_CONFIG_INVALID` | 配置无法加载 | 检查 `config.yaml` 是否为合法 YAML |
| `GOOSE_TIMEOUT` | 超时并已终止进程树 | 提高超时；确认会话没等交互确认 |
| `GOOSE_OUTPUT_UNREADABLE` | 不是预期的 JSON 输出 | 确认 goose 版本支持 `--output-format json` |
| `GOOSE_STATE_UNAVAILABLE` | 状态文件写不进去 | 检查 Rabi 数据目录权限 |

## 未确认项（请按当前安装版本复核）

1. **真实输出形状**：`{ messages, metadata }` 与 `metadata.{status,total_tokens,cost_usd}` 来自
   `crates/goose-cli/src/session/mod.rs` 的 `JsonOutput`，本机未运行验证。适配器对非 JSON 输出保留原文预览，
   不会把不可解析的内容当成成功结果。
2. **`goose session list --format json` 的字段名**：按 serde 序列化推断为 `id/name/user_set_name/working_dir/...`；
   解析器同时接受 `session_id`、`cwd`、`updatedAt` 等变体并计数丢弃项。
3. **Windows 数据目录**：`%APPDATA%\Block\goose\data\sessions\sessions.db` 由 `paths.rs`（`DirType::Data => <root>/data`）
   与“Windows 配置在 `%APPDATA%\Block\goose\config`”的文档共同推断。扫描会依次探测
   `data\sessions`、应用根目录下 `sessions`、`LOCALAPPDATA` 变体，并回报实际命中的路径；不一致时以扫描输出的
   `sessionsDb` 为准，不要照抄本文档。
4. **桌面版与 CLI 是否共用一个会话库**：两者都在同一 `Block/goose` 应用目录下，最可能共用；未在本机实测。
5. **create 后 ID 回收**：`goose run --output-format json` 不返回会话 ID，适配器按“名称匹配 + 有界重试”从只读库里取回；
   库里读不到时只保留名称，状态 `bound:false`，不会伪造 ID。
6. **`-i -` 与 `--resume` 组合**：clap 定义里 `InputOptions` 与 `Identifier` 无冲突声明；若某版本拒绝该组合，
   会落到 `GOOSE_CLI_ERROR` 并带 CLI 原文。
7. **钥匙串**：goose 默认从系统钥匙串取凭据。无人值守投递若卡在授权弹窗，官方建议对该进程设置
   `GOOSE_DISABLE_KEYRING=1` 并改用凭据环境变量——本包**不**替你设置，只在扫描里提示。

## 验证

```powershell
# 1) 包内类型检查（不触发整仓构建）
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.goose/tsconfig.typecheck.json

# 2) 包内单测
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.goose/src/**/*.test.ts"
```

装好 goose 后的人工验收（不在自动化范围）：

1. 扫描：安装状态、版本、provider、会话数、`sessionsDb` 路径都符合实际。
2. 选择已有会话保存，投递一条真实消息 → goose 侧同一会话出现该轮。
3. 连续投递第二条 → 仍是同一会话（`sessionMode` 两次都是 `resume`，`monitorThreadId` 未变）。
4. 清空绑定、输入一个不存在的名称投递 → 新建一次；状态里出现 goose 分配的 ID。
5. 故意填错 CLI 路径 / 删除工作目录 / 未配置 provider → 分别得到 `GOOSE_CLI_MISSING` /
   `GOOSE_WORKDIR_MISSING` / `GOOSE_AUTH_REQUIRED`，且错误文本来自 CLI 原文。
6. 停止 RabiRoute，确认 goose CLI 仍能独立运行；不启动 goose，确认 Manager 仍能启动并给出可行动状态。

## 升级与回滚

- `sessions.db` 的 schema 与 `goose run` 参数属于**版本敏感**合同；goose 升级后先重跑本文“验证”一节。
- 会话库读取失败不会回退到猜测：状态里给出 `sqliteError`，卡片显示扫描告警。
- 回滚本包只需停用插件；goose 侧的会话与配置不受影响。

刷新会话时按配置路径、安装目录、系统 PATH 的次序查找 goose。每批异步检查最多四个路径，重复路径只检查一次。指定的可执行文件不存在时保留该路径并提示未安装。取消刷新后停止新的探测。
