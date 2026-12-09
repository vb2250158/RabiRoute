简体中文 | [English](./README_en.md)

# iFlow CLI（心流命令行 Agent）

把聊天消息交给本机 iFlow CLI（心流 / `@iflow-ai/iflow-cli`），按所选项目目录与非交互参数执行任务。本包拥有 iFlow 的配置卡片、扫描、会话发现、投递与失败诊断；Manager 与 Gateway 使用同一原生插件 profile。

**当前等级：实验（experimental）。** 扫描规则、项目键折叠、认证判定和会话发现已按发行版包内定义实现，但**本机没有安装 iFlow CLI**：投递链路、同一会话连续两次投递、真实失败原文都未端到端跑通。

## 能力与成熟度

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 安装探测 | 已验证（本机） | 本机未安装：`npm` 全局布局与 `PATH` 都没有 `iflow`，扫描按真实结果返回 `installed=false` |
| 安装引导 | 已验证（本机） | 返回 `npm install -g @iflow-ai/iflow-cli`、GitHub、npm、平台登录入口 |
| 登录状态读取 | 按包内合同实现 | 读 `IFLOW_API_KEY`、`oauth_creds.json`、`settings.json` 的认证方式；本机均不存在 |
| 项目发现 | 按包内合同实现 | 读 `config/projects.json` 与 `projects/<项目键>/` |
| 会话发现 | 按包内合同实现 | 会话身份 = `session-<uuid>.jsonl` 的文件主名 |
| 消息投递 | **未验证** | 本机没有 CLI，进程链路未跑过 |
| 同一会话连续两次投递 | **未验证** | 依赖 CLI 真实续接参数 |
| 失败诊断 | 部分验证 | 未安装 / 未登录 / 续接参数未确认 / 会话不存在 / 目录不存在 / 超时 / CLI 报错原文都有分类与 `repair`，但未在真实 CLI 上走完 |

未验证的四段（真实续接参数、连续两次同会话投递、非交互 stdout 结构、登录凭据字段名）在 `agent-adapter.json` 的 `maturity`、本文件、以及 WebGUI 卡片顶部提示三处保持一致说明，扫描结果里也以 `unverified` 数组原样返回。

## 联网核实的官方合同

本机没有安装 CLI，因此合同不是"看文档猜"的，而是从**发布到 npm 的实际产物**里读取的：

| 项目 | 结论 | 证据 |
| --- | --- | --- |
| 包名 / 版本 | `@iflow-ai/iflow-cli`，最新 `0.5.19` | `https://registry.npmjs.org/@iflow-ai%2Fiflow-cli/latest` |
| 可执行名 | `iflow`，映射到 `bundle/entry.js` | 同上 `bin` 字段 |
| 运行时要求 | Node.js ≥ 20，MIT | 同上 `engines` / `license` |
| 仓库与文档 | <https://github.com/iflow-ai/iflow-cli> | 包元数据 `repository`、`homepage` |
| 安装命令 | `npm install -g @iflow-ai/iflow-cli` | 包名 + `bin` |
| 非交互入口 | `-p, --prompt <文本>`（`"Prompt. Appended to input on stdin (if any)."`），另有位置参数 `query` 等价于 `-p` | `bundle/iflow.js` 内 yargs 定义 |
| 交互入口 | `-i, --prompt-interactive`，与 `-p` 互斥（同时给会抛 `Cannot use both --prompt (-p) and --prompt-interactive (-i) together`） | 同上 |
| 会话续接 | `-r, --resume <会话>`（`"Resume conversation from a specific session file. If no session ID is provided, shows interactive session selector."`） | 同上 |
| 最近会话 | `-c, --continue`：加载最近一次会话；与 `-p` 同用时进入非交互 | 同上 |
| 审批 | `-y/--yolo`、`--default`、`--plan`、`--autoEdit`（布尔 flag，没有 `--approval-mode=…` 取值形式） | 同上 |
| 模型 | `-m, --model <名称>` | 同上 |
| 输出 | **没有** `--output-format`；`--stream` 是布尔项，`-o/--output-file` 只在非交互模式保存执行信息 | 同上 |
| 服务模式 | **没有** `serve`/`login`/`logout` 子命令；只有 `--experimental-acp` + `--port`（ACP 协议，标注 experimental） | 同上，子命令仅 `mcp` / `workflow` / `skill` / `plugin` / `agent` / `bug` 等 |
| 数据目录 | `IFLOW_HOME` 优先，否则 `~/.iflow`（aone 构建为 `~/.iflow-aone`） | `bundle/iflow.js` 的 `Tn()` |
| 会话存储 | `~/.iflow/projects/<项目键>/<会话 ID>.jsonl`，会话 ID 形如 `session-<uuid>` | `getProjectDir()` / `loadSession()` / `getProjectSessions()` |
| 项目索引 | `~/.iflow/config/projects.json`：`{<项目键>: {name, path, sessions[], createdAt, lastActivity}}` | `updateProjectMetadata()` |
| 项目键规则 | cwd 绝对路径把 `\`、`/`、`:`、空格折成 `-`，其余非 `\w.-` 折成 `-`，前缀补 `-`，再把连续 `-` 合并 | `ProjectNameGenerator.fromPath()` |
| 登录凭据 | `IFLOW_API_KEY` 环境变量；缓存凭据 `~/.iflow/oauth_creds.json`；账号文件 `~/.iflow/google_accounts.json`；认证方式记录在 `~/.iflow/settings.json` | `IFLOW_API_KEY` 提示文案、`getOAuthCredsPath()` |
| 非交互判定 | `-p` 且非 `-i` 且（无 `--resume` 或 `--resume` 是字符串），或 `--experimental-acp`；此时审批默认 YOLO | `isNonInteractive` / `usageMode` 赋值处 |

### 没能确认的点（如实列出）

1. **续接参数从未真实执行**：`-r/--resume` 来自发行版包内定义，本机没有 CLI，`iflow --help` 与真实续投都未验证。
2. **同一会话连续两次投递**：未验证，因此本包不宣称能"稳定续投"。
3. **非交互 stdout 结构**：发行版没有 JSON 输出模式，stdout 是 Ink 渲染文本；本包只把它当文本摘要记录，不做结构化解析、也不据此判断成功。
4. **`settings.json` 的认证方式字段名**：`selectedAuthType` / `security.auth.selectedType` / `authType` 三种都尝试读取，均未在真实文件上确认；因此仅凭 settings.json 只报"已配置、凭据未确认"，绝不报"已登录"。
5. **ACP / `--port` 的 HTTP 合同**：只确认它存在且标注 experimental，没有稳定的公开 HTTP 消息投递合同，因此不实现服务型投递。

## 安装与登录

1. **安装 CLI**（二选一）：
   - 点卡片上的「安装 CLI（npm 全局）」，它会执行一次 `npm install -g @iflow-ai/iflow-cli`（180 秒超时，失败显示 stderr 原文，不会自动重放）；
   - 或自行在终端执行同一条命令。
   本包不会在扫描时安装任何东西，也不会改用户级环境变量。
2. **登录**：iFlow 的登录是交互式的（浏览器/API Key），没有可脚本化的 `login` 子命令，因此本包不提供自动登录按钮：
   - 在终端运行一次 `iflow`，按其引导完成登录；或
   - 在运行 Rabi 的环境里设置 `IFLOW_API_KEY`（只判断是否存在，从不回显值）。
3. 回到 Agent 路由页点「扫描」，确认卡片显示「已安装 / 已登录」，并且能看到项目与会话。

## 项目与会话

- **项目键不是路径**：iFlow 用 cwd 折叠出的目录名做项目键（`D:\work\sample` → `-D-work-sample`）。折叠过程把盘符冒号、反斜杠和空格都变成 `-`，**无法反解**，所以本包不猜路径，而是：你在卡片上选工作目录 → 运行时用同一个折叠函数算出项目键 → 只在该项目下找会话。
- 扫描结果里 `projects` 里 `pathKnown=false` 的项只有项目键、没有真实目录（CLI 的 `projects.json` 当前把键名写进 `path`），这类项不会被当作可选工作目录。
- 会话身份是 `session-<uuid>.jsonl` 的文件主名（含 `session-` 前缀），下拉显示「会话名 · 项目键 · 最后时间」，内部保存完整会话 ID。
- 会话显示名取自记录里第一条可读文本；CLI 没有用户可见标题，读不出时退回会话短 ID 并在 `warnings` 里说明。

## 会话续接参数（默认留空，失败关闭）

已绑定会话但没有配置续接参数时，本包**直接拒绝投递**（`IFLOW_RESUME_UNVERIFIED`），绝不"顺手新开一个会话"：

- 配置位置：路线字段 `iflowResumeArgs`（环境变量 `IFLOW_RESUME_ARGS`），支持 JSON 数组或 shell 风格文本，占位符 `{sessionId}` / `{prompt}` / `{cwd}` 会被替换。
- 卡片提供两个预设：`["--resume","{sessionId}"]` 与 `["-r","{sessionId}"]`；预设来自上面核实的包内定义，但**仍需你在有 CLI 的机器上实测确认后**再保存。
- 核对方法：`iflow --help`，或在目标项目里跑一次 `iflow -p "ping" --resume <会话 ID>`。

## 投递

一次投递只有一条真实路径：在所选工作目录启动一个非交互 iFlow 进程。

```text
iflow --prompt <正文> [--resume <会话>] [--yolo|--default|--plan|--autoEdit] [--model <模型>]
```

- 正文超过 2000 字符或入口是 `.cmd` / `.bat` 时，正文写入本次投递的私有 UTF-8 文件 `<dataDir>/iflow-prompts/<id>.txt`，命令行只收固定取件指令，文件路径通过子进程环境变量 `RABIROUTE_IFLOW_PROMPT_FILE` 传入，不经过 cmd 解析。
- 已绑定会话时，投递前会校验 `<IFLOW_HOME>/projects/<工作目录折叠出的项目键>/<会话 ID>.jsonl` 是否存在；投递后记录该文件体积是否增长（`lastSessionRecordAppended`），作为"同一会话被续接"的本地旁证。
- 审批默认 `yolo`：非交互模式下 CLI 默认就是 YOLO，显式传 `--yolo` 是为了不依赖那个隐式判定。
- 未绑定会话时是创建模式：每次投递都会开始一个新会话，卡片与扫描 warning 都会提示这一点。

## 失败分类

| 错误码 | 含义 | 用户下一步 |
| --- | --- | --- |
| `IFLOW_HOME_MISSING` | 什么都不存在（未安装且无数据目录） | 安装 CLI 后重新扫描 |
| `IFLOW_CLI_MISSING` | 有数据目录但没有可执行入口 | 安装 CLI 或填 `iflowCliBin` |
| `IFLOW_NOT_LOGGED_IN` | 没读到可用凭据 | 运行一次 `iflow` 登录，或设置 `IFLOW_API_KEY` |
| `IFLOW_RESUME_UNVERIFIED` | 绑定了会话但没配续接参数 | 用 `iflow --help` 确认后填 `iflowResumeArgs` |
| `IFLOW_WORKSPACE_MISSING` | 没选工作目录 | 在路线配置里选项目目录 |
| `IFLOW_WORKSPACE_NOT_FOUND` | 工作目录在本机不存在 | 重新选择本机存在的目录 |
| `IFLOW_SESSION_NOT_FOUND` | 该项目下没有该会话记录 | 核对工作目录与会话所属项目，重新扫描后重绑 |
| `IFLOW_SPAWN_FAILED` | 进程启动失败 | 核对 `iflowCliBin` 与执行权限 |
| `IFLOW_TIMEOUT` | 超时并已终止进程树 | 先确认该会话当前状态再决定是否重试 |
| `IFLOW_CANCELLED` | 被信号终止 | 查清终止来源后重试 |
| `IFLOW_EXIT_ERROR` | 非零退出 | 按 stderr 原文处理（登录/会话/模型名） |

投递结果写入 `agentStates.iflow`，同时追加到 `<dataDir>/iflow-output.jsonl`。诊断区显示数据目录、CLI 入口、绑定会话 ID、项目键、最后成功、来源、状态文件、会话记录路径，以及错误原文和 `repair`。

## 扫描触发

进入 Agent 设置页时由宿主自动扫描一次；之后只有用户点击卡片上的「扫描」才再次请求。展开、输入、失焦、保存和空闲都不会触发扫描。扫描只读：不安装、不登录、不启动 CLI、不写 `~/.iflow`。

## 验证

本目录内的验证命令（不触发整仓构建）：

```powershell
# 单元测试（29 项）
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.iflow/src/*.test.ts"

# 只对本目录做类型检查
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.iflow/tsconfig.check.json
```

实测结果（本机，2026-12-09）：

- `tsc`：退出码 0，无输出。
- `node --test`：`tests 29 / pass 29 / fail 0`。
- 覆盖：未安装与两种 npm 布局、PATH shim、项目键折叠、项目/会话发现（含只在注册表里的会话、名称读不出时退回短 ID）、认证四种状态、参数模板、审批映射、续接参数缺失的失败关闭、目录缺失、会话记录缺失、续接 argv 精确形状、`.cmd` 取件指令、超长消息、失败分类、`repair` 可行动性。

## 本机实测范围（未安装时的真实结果）

- `Get-Command iflow` 无结果；`~/.iflow` 不存在 ⇒ 扫描返回 `installed=false`、`auth.loggedIn=false`、`projects=[]`、`sessions=[]`，并在 `warnings` 首条给出安装命令与"安装后重启 RabiRoute"。
- 因此本包**不能**在本机完成投递烟测，等级保持 `experimental`。

## 限制

- 未安装 CLI 时不能投递，也不能完成端到端烟测。
- 没有服务型投递：`--experimental-acp` 是 ACP 协议且标注 experimental，不构成稳定的 HTTP 消息合同。
- 项目键不可反解；真实 cwd 必须由用户选择，本包只按折叠规则匹配。
- 会话显示名不是官方标题（CLI 未提供该字段）。

接入规范见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，历史问题见 [接入经验](../../../../docs/agent-adapter-integration-lessons.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。
