# Kilo Code Agent 端适配器

[English](README_en.md) · 简体中文

把 RabiRoute 的消息交给 **Kilo Code** 的一次真实执行。Kilo Code 是 VS Code / JetBrains
扩展 `kilocode.kilo-code`，同时官方发布了独立 CLI：

- npm 包 `@kilocode/cli`（MIT，仓库 [Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode)），
  `bin` 同时提供 `kilo` 与 `kilocode`；
- npm 包本身是薄启动器，真正的原生二进制在 `@kilocode/cli-<platform>-<arch>` 里，
  `KILO_BIN_PATH` 可覆盖目标。

本包只使用 CLI 这一条可编程路径。

## 成熟度：`experimental`

| 已核实并按合同实现 | 依据 |
| --- | --- |
| 安装检测 | Route 指定路径 → `KILO_BIN` → npm 全局（`kilo.cmd` / `kilocode.cmd` / `node_modules/@kilocode/cli/bin/kilo`）→ PATH 的 `kilo`/`kilocode`，并运行 `kilo --version` |
| 编辑器扩展检测 | 扫 `.vscode`、`.cursor`、`.windsurf` 等扩展目录里的 `kilocode.kilo-code-*` 与 `globalStorage/kilocode.kilo-code` |
| 列会话 | `kilo session list --format json --all -n 200`，解析真实行 |
| 续接会话 | `kilo run --format json --session <sessionID>` |
| 创建会话 | `kilo run --format json --title <保存的名称>`（无 `--session` 时） |
| 投递 | 一次 `kilo run` 子进程，`--format json` NDJSON 事件流，写回执与状态 |
| 登录状态 | 读 `<data>/auth.json` 的 provider 名称（不读凭据值） |
| 降级 | 无 CLI 时运行时能力降为 `stub`，不渲染会话下拉，只保留「打开 IDE」查看入口 |

**未验证的部分**（因此不是 `verified`）：本机没有 `kilo`/`kilocode` 可执行文件、
没有 `~/.kilocode`、没有 `%LOCALAPPDATA%\kilo`、也没有 Kilo Code 扩展，所以以上链路只按
官方 CLI 合同与 58 条单测验证过，没有完成"真实扫描 → 真实投递 → 读回结果"的端到端烟测。
装好 CLI 后按文末「验证」一节逐条确认即可升级。

## 联网核实的真实合同（2026-12-09）

### 1. 是否有官方 CLI？

有。

- npm 包 **`@kilocode/cli`**，当前 **7.8.40**（2026-11-27 发布），MIT，仓库
  `Kilo-Org/kilocode`，`bin` = `{"kilo":"./bin/kilo","kilocode":"./bin/kilo"}`。
  <https://www.npmjs.com/package/@kilocode/cli>
- 安装：`npm install -g @kilocode/cli`；另有 `brew install Kilo-Org/tap/kilo` 与
  GitHub Releases 预编译包。
- Windows 上 `bin/kilo` 是 Node 启动器（`kilo.cmd` 包装），按
  `@kilocode/cli-windows-x64` / `-windows-arm64`（x64 无 AVX2 时用 `-baseline`）选择原生二进制。

**注意**：npm 上另有一个名为 `kilocode` 的 1.2.0 包（ISC、无 `bin`、无仓库），与本产品无关。

### 2. 是否有 headless / 自动化、本地 API、MCP？

有 headless，也有真实本地接口，但只有第一条是投递路径。

- **headless**：`kilo run --format json` 输出 NDJSON（`{type,timestamp,sessionID,...}`，
  类型含 `tool_use`/`step_start`/`step_finish`/`text`/`reasoning`/`error`）。非 TTY 的
  stdin 会被当成本轮提示词读取。
- **关键约束**：非交互运行时**没有 `--auto` 就会把权限询问自动拒绝**，随后以
  `pass --auto for autonomous use` 失败。所以本包默认传 `--auto`（见下节）。
- **本地 API**：`kilo serve` 起一个 HTTP + SSE 服务（`--port`、`--hostname 127.0.0.1`、
  `KILO_SERVER_PASSWORD` 基础认证），`kilo run --attach <url>` 可连它；配套 JS SDK 在
  `packages/sdk`。`kilo acp` 是给编辑器用的 ACP 服务。两者都是真实接口，但由本包驱动它们
  意味着 RabiRoute 拥有一个长驻服务器和第二 Runtime，**因此明确不用**。
- **MCP**：`kilo mcp add/list/auth/logout/debug` —— Kilo 是 MCP **客户端**（Kilo → 外部工具），
  不是外部向 Kilo 投递消息的入口。
- 其他相关命令：`kilo session list/delete`、`kilo export <sessionID> [--sanitize]`、
  `kilo db path` / `kilo db "<sql>" --format json`、`kilo models`、`kilo auth`（`providers` 别名）。

### 3. 会话 / 任务数据落在哪？

- 数据目录（`xdg-basedir`，应用名 `kilo`；**没有 Windows 特例**）：
  `$XDG_DATA_HOME/kilo`，否则 `~/.local/share/kilo`。
  配置目录 `$XDG_CONFIG_HOME/kilo` 或 `KILO_CONFIG_DIR`；缓存 `$XDG_CACHE_HOME/kilo`；
  日志 `<data>/log`。
- 会话库：`<data>/kilo.db`（latest/beta/prod 渠道）；dev 渠道为
  `<data>/kilo-<channel>.db`；`KILO_DB` 可整体覆盖；`KILO_DISABLE_CHANNEL_DB=true` 固定用
  `kilo.db`。权威路径用 `kilo db path` 读。
- 凭据：`<data>/auth.json`（0600），每个 provider 一条 `{type: "oauth"|"api"|"wellknown", ...}`；
  Kilo 账号（Kilo credits / Kilo Pass）的凭据**不在**这个文件里，因此本包不声称能读出账号余额。
- 编辑器扩展：`kilocode.kilo-code`，其 `globalStorage` 存在，但扩展内部同样运行
  打包好的 CLI（`serve --port 0`，并设 `KILO_DISABLE_CHANNEL_DB=true`），**与 CLI 共用同一个
  `kilo.db` 与 `auth.json`**。

### 4. 鉴权方式

两者都支持：

- **provider API key / OAuth**：`kilo auth login`（别名 `kilo providers login`，
  `-p/--provider`、`-m/--method` 跳过选择），凭据写入 `auth.json`；`kilo auth list`、
  `kilo auth logout`。
- **Kilo 账号（余额制）**：npm README 原文 "API keys optional — bring your own keys or use
  Kilo credits"，另有 Kilo Pass 订阅定价页；账号凭据走 Kilo 自己的 credential 存储
  （SQLite），不在 `auth.json`。

## 与 Cline 的对比

Kilo Code 的 IDE 扩展来自 Cline 血统，但它的 **CLI 是 opencode 的分支**，两者不是同一套合同，
本包独立核实：

| 维度 | Cline（本仓库既有包） | Kilo Code（本包） |
| --- | --- | --- |
| CLI 包 | `cline` | `@kilocode/cli`（bin `kilo` / `kilocode`） |
| CLI 出身 | 自研 CLI | opencode 分支（`packages/opencode`） |
| 一次执行 | `cline --json "<prompt>"`（prompt 可走 argv） | `kilo run --format json`，本包把 prompt 放 stdin |
| 工作目录 | `--cwd` | 子进程 cwd（`--dir` 等价，本包不用） |
| 列会话 | `cline history --json --limit N` | `kilo session list --format json --all -n N` |
| 续接 | `--id <session-id>` | `--session <session-id>` |
| 未知会话 ID | 由本端先解析再投 | CLI 直接 "Session not found" 退出 1，**必须先解析** |
| 权限默认 | 一次执行默认 yolo 自动批准 | headless **默认自动拒绝**，需显式 `--auto` |
| 会话存储 | CLI `~/.cline/data`，扩展 `globalStorage/.../tasks`，**两套** | 扩展与 CLI **共用** 一份 `kilo.db` + `auth.json` |
| 本地服务 | `cline hub dashboard`（8787，浏览器面板） | `kilo serve`（HTTP+SSE，SDK，`KILO_SERVER_PASSWORD`） |
| 编辑器协议 | `--acp` | `kilo acp` |
| 会话标题 | `metadata.title` 可判用户命名 | 无标记字段，标题由首条 prompt 生成（`--title` 可指定） |

相同点：都把 CLI 的一次执行当作唯一可编程投递入口；都把扩展当查看入口；都是
provider 凭据 + 可选账号余额的鉴权模式。

## 真实能力边界（明确不做的事）

1. **不向 IDE 聊天面板注入**。扩展跑的是它自己的 `serve` 进程；`kilo run` 写入的是共用
   `kilo.db`，会话会出现在 IDE 历史里，但不会实时流进已打开的面板，也不是同一个 live owner。
2. **不用 `kilo serve` / `kilo acp` 投递**：那需要 RabiRoute 拥有长驻服务器与第二 Runtime。
3. **不用 MCP 当消息入口**：MCP 是 Kilo 调用外部工具的方向。
4. **不把 Cline / Roo Code 当回退**：它们是独立产品，需要请另开适配器。
5. **不读 SQLite、不写用户级环境变量/注册表、不自动安装 CLI 或扩展**。会话只通过
   `kilo session list` 读，库路径只作为诊断展示。
6. **不猜 dev 渠道库名**：`<data>/kilo-<channel>.db` 无法在不运行 CLI 的情况下确定，卡片如实标注
   并以 `kilo db path` 为准。

## Owner 与生命周期

| 对象 | 谁拥有 / 谁启动 | RabiRoute 能做什么 | 禁止做什么 |
| --- | --- | --- | --- |
| Kilo Code CLI | 用户安装，按次启动 | 每次投递启动一个 `kilo run` 子进程，超时用进程树终止 | 长驻守护、接管 `kilo serve` |
| Kilo Code 扩展 | 用户自己启动 | 读取扩展目录、按需打开编辑器 | 启动/停止 IDE、向面板注入 |
| 会话（`kilo.db`） | CLI/扩展共有的持久化真源 | 只读 `kilo session list`，投递时按 ID 续接 | 直接读写 SQLite、伪造会话 |
| 一次执行（turn） | 该次 `kilo run` 进程 | start 由 CLI 唯一执行 | 并发启动同一会话的两次 turn（本包内部串行化） |

RabiRoute 停掉不影响 Kilo Code 自身启动与使用；Kilo Code 缺席时 Manager 照常启动，卡片给出
`未安装` 与可复制安装命令。

## 首次成功路径

1. 安装 CLI：`npm install -g @kilocode/cli`，确认 `kilo --version` 有输出。
2. 登录：`kilo auth login`（选 provider 走 OAuth 或填 API key），或让 Kilo 账号用 Kilo credits。
3. 在 Kilo Code 的 Agent 卡片点「重新扫描」，CLI chip 变成「已安装 Kilo Code CLI」。
4. 填工作目录（新建会话的执行目录）。需要续接时从会话下拉选一个已有会话。
5. 保存 Route，投递。回执与状态写在 Route 的 `dataDir`。

## 会话绑定规则

- 保存的是**完整 `sessionID`**（`kilo session list --format json` 的 `id` 字段），下拉显示
  `title`，没有标题时回退显示 ID。
- 投递前先按 ID 精确匹配：ID 存在就直接 `--session` 续接；名称、标题、目录都不能否定一个有效 ID。
- 未保存 ID 时按"保存的名称 + 工作目录"查找，取 `updated` 最新的一条；最新时间并列时报错要求你填完整 ID，
  不按返回顺序猜。
- 未保存 ID 且没有同名会话时可以新建，保存的名称用作 `--title`。从本轮 JSON 事件读取创建 ID，缺少 ID 时提示核对本轮结果。
- 在卡片里手写新名称会先清空旧 ID，再按新名称查找/新建。
- 扫描、刷新状态、输入都不会创建会话；创建只发生在真实投递这一次提交点。
- **续接时执行目录以会话自己的 `directory` 为准**（CLI 的行为），与 Route 里配的目录不一致时卡片与
  状态会标 `sessionLookup: degraded`，不会偷偷切换会话。

## 关于 `--auto`

非交互运行时 `kilo run` 会把权限询问**自动拒绝**并让本次执行失败。因此：

- 默认 `kiloAutoApprove = true`（传 `--auto`）；
- 关掉后只有不需要工具审批的回合能跑通，失败信息会明确提示 `permission-required`；
- 这是 Route 上可见、可改的字段，不是隐藏默认。

## Route 字段

| 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `kiloBin` | `KILO_BIN` | CLI 路径，留空走 npm 全局与 PATH |
| `kiloCwd` | `KILO_CWD` | 工作目录；投递前校验存在，创建会话时生效 |
| `kiloSessionId` | `KILO_SESSION_ID` | 完整会话 ID（`--session`） |
| `kiloSessionName` | `KILO_SESSION_NAME` | 无 ID 时按名称 + 工作目录查找；新建时作标题 |
| `kiloModel` | `KILO_MODEL` | `--model provider/model` |
| `kiloAgent` | `KILO_AGENT` | `--agent` |
| `kiloAutoApprove` | `KILO_AUTO_APPROVE` | 是否传 `--auto`，默认 `true` |
| `kiloArgs` | `KILO_ARGS` | 追加 argv（JSON 字符串数组） |

**没有 `kiloDataDir` 路由字段**：Kilo Code 不认 `KILO_DATA_DIR`，而投递用的子进程继承 Manager
的环境变量。所以数据目录只由 `XDG_DATA_HOME`（以及 `KILO_DB`）决定，扫描与投递天然看到同一份库；
卡片上的「数据目录 / 会话库 / 凭据文件」是只读诊断值，权威路径以 `kilo db path` 为准。

## 失败分类与下一步

| 现象 | 含义 | 下一步 |
| --- | --- | --- |
| `未检测到 Kilo Code CLI` | Route、`KILO_BIN`、npm 全局、PATH 都没找到 | `npm install -g @kilocode/cli` 后重新扫描 |
| `未确认凭据` | `auth.json` 里没有非空 provider 凭据 | `kilo auth login`，或让 Kilo 账号用 Kilo credits |
| `只检测到 Kilo Code 编辑器扩展` | 有扩展但无 CLI，扩展不接收消息 | 安装 CLI；或只把它当查看入口 |
| `读取 Kilo Code 会话列表失败` | `kilo session list` 非零退出或输出不是数组 | 复制「会话命令」手动跑一次，看原文 |
| `工作目录不存在` | 配置的目录已被删除 | 在卡片里重选工作目录 |
| `permission-required` | headless 拒绝了权限询问 | 打开「自动批准（--auto）」 |
| `session-not-found` | CLI 找不到该会话 ID | 重新扫描并选择会话；不要手填 ID |
| `auth-required` | provider 凭据无效/缺失 | `kilo auth login` |
| `no-output` | 运行结束但没有助手输出 | 换模型/换 agent 重试，或查看回执原文 |
| `timeout` | 超过超时被终止 | 用原提示词文件重试，或用 `kiloArgs` 调整 |

## 验证

```powershell
# 本目录类型检查
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.kilo-code/tsconfig.typecheck.json

# 本包单测（安装/凭据/路径四条环境分支 + 解析 + resolver + 投递编排 + 控制操作）
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.kilo-code/src/**/*.test.ts"
```

装好 CLI 后建议按这个顺序做真实烟测：

```powershell
kilo --version
kilo auth list
kilo session list --format json --all -n 5
kilo run --format json --auto "RabiRoute adapter smoke test. Reply with: RabiRoute injection OK." < prompt.txt
# 用上一条事件流里的 sessionID 再投一次，确认是同一个会话而不是新建
kilo run --format json --auto --session <session-id> < prompt.txt
```

## 文件

- `agent-adapter.json` / `rabi.plugin.json` / `package.json` / `route-config.json`
- `src/kiloDiscovery.ts`：安装/扩展/凭据/路径/能力推导（纯函数可测）
- `src/kiloSessions.ts`：`kilo session list` 解析、扫描映射、会话 resolver
- `src/kiloCli.ts`：执行计划、子进程、NDJSON 事件、回执、状态
- `src/kiloDelivery.ts`：唯一投递编排（P0 resolver）
- `src/agentAdapters/`：扫描与管理接口
- `src/manager/`：状态与「打开 IDE」控制操作
- `web/`：Agent 卡片、翻译、图标与来源记录
