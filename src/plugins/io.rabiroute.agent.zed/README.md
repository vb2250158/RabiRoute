简体中文 | [English](./README_en.md)

# Zed

把 RabiRoute 的消息交给本机 **Zed 编辑器**里的人工接力：写出 prompt 文件、放进剪贴板、打开编辑器，由你在 Agent Panel 粘贴后自行确认。本包拥有该 Agent 的配置卡片、扫描、控制动作和交接实现；能力与成熟度由包内 `agent-adapter.json` 声明。

当前等级：**stub（占位 / 人工接力）**。这不是「还没验证的 experimental」——Zed 本身**不接受**外部投递：它是 ACP 的客户端，负责启动 Agent 子进程并托管会话。缺的是产品能力，不是我们的验证进度。

## 关键判别：Zed 的 agent 通道是 ACP 客户端还是服务端

**Zed 是 ACP 客户端（client / host），不是服务端，因此不能被 RabiRoute 注入。**

- ACP 规范写明：用户连接某个 agent 时由**编辑器按需启动该 agent 子进程**，全部通信走 stdin/stdout；一个连接可支持多个并发会话。
  <https://agentclientprotocol.com/get-started/architecture>
- Zed 官方 External Agents 文档同样表述：External Agents 走**自己的进程**，「Zed hosts the thread in the Agent Panel」。Zed 负责显示线程，agent 拥有自己的运行时、鉴权、模型与工具。
  <https://zed.dev/docs/ai/external-agents>
- 自定义 agent 的唯一配置项是 settings.json 的 `agent_servers`，内容是 Zed **要执行的命令**（`type: "custom"`, `command`, `args`, `env`）——方向永远是 Zed → agent。
  <https://zed.dev/docs/ai/external-agents#custom-agents>
- 扩展提供 agent 的通道自 Zed v1.5.0 起已废弃，改为 ACP Registry，因此也没有「扩展缝」可用。
  <https://zed.dev/docs/extensions/agent-servers>
- 三条 agent 路径（Zed Agent、External Agents、Terminal Threads）都只能在编辑器内发起线程。
  <https://zed.dev/docs/ai/agents>、<https://zed.dev/docs/ai/terminal-threads>

结论：**唯一 owner 是 Zed 编辑器进程 + 用户自己的粘贴动作**。RabiRoute 只能准备材料并把编辑器带到前台，不能进入这条链路。

> 反向接入（让 Zed 把 RabiRoute 当成一个 ACP agent 启动）属于另一个方向的产品：那需要 RabiRoute 实现 ACP server 并由用户在 `agent_servers` 里登记，Zed 调 RabiRoute，而不是 RabiRoute 向 Zed 投递消息。本包不实现、也不宣称。

## 核实清单（2026-12-09）

| 问题 | 核实结果 | 依据 |
| --- | --- | --- |
| Windows 是否可用、可执行名、安装方式 | **原生支持**：Windows 11 22H2+、Windows 10 1903+，64 位。安装方式：官网下载包、`winget install -e --id ZedIndustries.Zed`。CLI 随安装包提供，可执行名为 `zed.exe`，位于 `<安装目录>\bin\zed.exe`（打包脚本把 `cli.exe` 移到这里），需把安装目录加入 PATH 或写全路径。 | <https://zed.dev/docs/installation>、<https://zed.dev/docs/reference/cli> |
| 是否有非交互 agent 入口（`zed --agent` / `zed acp` / MCP server 模式） | **没有。** CLI 的完整选项就是打开路径相关的 `-w/--wait`、`-n/--new`、`-a/--add`、`-r/--reuse`、`-e/--existing`、`--diff`、`--foreground`、`--user-data-dir`、`-v/--version`、`--completions`、`--uninstall`、`--zed`，以及用 `-` 从 stdin 打开临时缓冲区。没有 agent、acp、headless 或 prompt 子命令。`zed: acp registry` 是编辑器内的命令面板动作，不是 shell 入口。MCP 在 Zed 里是**给 agent 用**的工具来源，不是收消息的接口。 | <https://zed.dev/docs/reference/cli>、<https://zed.dev/docs/ai/mcp> |
| Agent Panel 是否通过 ACP 与其他 agent 通信，是客户端还是服务端 | **是 ACP，且 Zed 是客户端。** 它按 `agent_servers` 启动 agent 子进程、经 stdin/stdout 通信，并托管线程 UI；agent 是子进程（服务端）。 | <https://agentclientprotocol.com/get-started/architecture>、<https://zed.dev/docs/ai/external-agents> |
| 对话/线程数据落在哪 | 数据目录：Windows `%LOCALAPPDATA%\Zed`、macOS `~/Library/Application Support/Zed`、Linux `$XDG_DATA_HOME/zed`；本地 SQLite 数据库在 `<数据目录>\db`，命名 `0-<channel>`；从 ACP Registry 下载的 agent 在 `<数据目录>\external_agents`；日志在 `<数据目录>\logs\Zed.log`。配置目录另在 Windows `%APPDATA%\Zed`（`settings.json` 在这里），macOS/Linux 为 `~/.config/zed`。目录名与文件名来自官方故障排查页与上游 `crates/paths/src/paths.rs`；**库表结构未文档化**，因此本包只统计文件数量，不打开、不解析、不列出会话。 | <https://zed.dev/docs/troubleshooting>、<https://zed.dev/docs/reference/cli>（`--user-data-dir` 默认位置） |
| 鉴权 | **不登录也能用编辑器**。登录（GitHub OAuth）只用于实时协作与「由 Zed 提供模型」；也可以自带 provider API key 或用本地模型，无需登录。扫描不声明登录状态，因为没有任何公开的本地登录状态查询接口。 | <https://zed.dev/docs/authentication>、<https://zed.dev/docs/ai/use-api-access>、<https://zed.dev/docs/ai/use-a-local-model> |

本机实测（同一台机器，本次会话）：`Get-Command zed` 无；`%USERPROFILE%\.zed`、`%APPDATA%\Zed`、`%LOCALAPPDATA%\Zed`、`%LOCALAPPDATA%\Programs\Zed`、`%ProgramFiles%\Zed` 均不存在（Zed 未安装）；`winget` 可用。真实探测结果为 `installed=false`、`blocker=not-installed`，能力全部关闭。

## 用户可观察合同

| 要求 | 真源 | 验收证据 | 禁止替代 |
| --- | --- | --- | --- |
| 路由命中后消息不会自己进入 Agent Panel | 本包 `deliver()` 只做「写文件 + 剪贴板 + 打开编辑器」 | `data/zed/handoff-state.json` 的 `handoffOnly: true`、`injectionConfirmed: false` | 不宣称线程注入、不宣称自动投递 |
| 线程不可寻址 | `agent-adapter.json` 的 `sessionBinding: {}`，扫描 `sessions: []` | 卡片显示「该 Agent 没有可绑定的会话」 | 不渲染会话下拉、不保存线程 ID |
| 登录状态不猜测 | 扫描 `auth` 只给 `required` 与说明，**不写 `loggedIn`** | `auth.message` 说明缺少本地查询接口 | 不显示「已登录」 |
| ACP 角色不夸大 | `capabilities.acpRole: "client"`、`acceptsExternalInjection: false` | 扫描明细与 `/api/agent/zed-status` 的 `acp` 字段 | 不把 `agent_servers` 说成注入通道 |
| 安装/登录不由本端执行 | 卡片只给下载页与文档链接 | `/api/agent/zed-status` 只读 | 不代为安装、不写用户级环境变量或 `settings.json` |
| 本地痕迹只读 | `<数据目录>\db`、`<数据目录>\external_agents` 只统计条目数与最新时间 | 状态接口与扫描明细 | 不打开 SQLite、不解析线程内容、不读取 `agent_servers` 的 `command`/`args`/`env` |

owner / lifecycle：

| 对象 | 谁拥有 | RabiRoute 能做什么 | 不能做什么 |
| --- | --- | --- | --- |
| Agent Panel / Terminal Thread 回合 | Zed 编辑器进程 + 用户 | 准备 prompt 并打开编辑器 | 不发起线程、不干预模型/工具/审批 |
| 外部 Agent 子进程（ACP） | Zed（按 `agent_servers` 启动、停止） | 只读列出条目名称 | 不启动、不停止、不改命令与环境 |
| Zed 安装与升级 | 用户 | 只读探测安装路径与 `zed --version` | 不安装、不升级、不改启动参数 |
| 账号与登录 | 用户 | 只读报告「无法本地判定」 | 不代登录、不读凭据 |
| `settings.json` | 用户 | 只读解析 `agent_servers` 的条目名称 | 不创建、不修改、不回写 |
| 线程 | Zed（不对外） | 只统计 `<数据目录>\db` 的 `0-*` 文件数 | 不列会话、不读内容、不绑定 ID |

## 配置字段

`route-config.json` 声明（前缀 `zed*`）：

| Route 字段 | 环境变量 | 默认 | 说明 |
| --- | --- | --- | --- |
| `zedCwd` | `ZED_CWD` | Route 状态根目录 | 打开编辑器时作为 `zed <目录>` 参数传入；目录不存在时在动作前报 `workspace-missing` |
| `zedExe` | `ZED_EXE` | 空 | 优先填 `zed` CLI 路径；也接受主程序路径（此时不传目录参数）。优先于扫描结果 |
| `zedCopyToClipboard` | `ZED_COPY_TO_CLIPBOARD` | `true` | 是否把 prompt 写入剪贴板 |
| `zedOpenOnNotify` | `ZED_OPEN_ON_NOTIFY` | `true` | 是否在交接时自动打开编辑器 |

可执行文件解析顺序：`zedExe` → `ZED_EXE` → 已发现的 CLI（Windows `%LOCALAPPDATA%\Programs\Zed\bin\zed.exe`、`%ProgramFiles%\Zed\bin\zed.exe`；macOS `/Applications/Zed.app/Contents/MacOS/cli`；Linux `<安装目录>/bin/zed` 或 `zeditor`）→ 已发现的 GUI 主程序（`Zed.exe` / `zed`；**不带目录参数**）→ PATH 上的 `zed` → Windows `shell:AppsFolder\Zed` / macOS `open -a Zed`。

## 交接合同

```text
1. 写 data/zed-prompts/<id>.txt          （渲染后的 Rabi 消息，UTF-8）
2. 可选：写入剪贴板                       （Windows Set-Clipboard / macOS pbcopy）
3. 可选：打开编辑器 zed <zedCwd>          （detached，不等待；只有 CLI 接受目录参数）
4. 写 data/zed/handoff-state.json 并上报 Agent state
```

- 编辑器缺失时报 `not-installed`，目录不存在时报 `workspace-missing`，剪贴板失败报 `clipboard-unavailable`，打开超时归到 `open-failed`。
- 状态文件固定写入 `handoffOnly: true` 与 `injectionConfirmed: false`，并有 `lastHandoffNextStep` 说明用户下一步要做什么。
- 不存在 `deliveryId` 幂等键：没有任何消息跨过这条边界，重放只是重写一个 prompt 文件、重新复制一次剪贴板。

## 扫描会返回什么

扫描在独立 worker 中执行、只读：不安装、不登录、不打开编辑器、不创建线程。

- `installed`：是否发现 Zed（CLI、主程序或数据目录任一）
- `installCandidates`：CLI 路径、主程序路径、安装目录、PATH 启动器、下载页与文档
- `auth`：`required: true`，**没有 `loggedIn`**，只有说明
- `projects`：Route 工作目录（Zed 的项目索引没有公开读取接口）
- `sessions`：**恒为空**
- `warnings`：占位说明、未安装提示、缺 CLI 提示、`agent_servers` 方向说明、只计数说明、未端到端烟测
- `zed`：`cli` / `editor` / `layout` / `agentServers` / `capabilities` / `blocker` / `failures` / `install` 的结构化明细，供本包卡片使用

Manager 侧另有 `GET /api/agent/zed-status`（只读状态）与 `POST /api/agent/zed-open`（只打开编辑器）。没有投递、线程或回合端点。

## 失败分类

| `kind` | 触发 | 可行动作 |
| --- | --- | --- |
| `not-installed` | 未发现编辑器、主程序或数据目录 | 按下载页安装后重新扫描 |
| `not-logged-in` | 无法本地判定登录；由用户在编辑器内确认 | 在 Zed 里确认账号、API key 或本地模型 |
| `no-injection-entry` | 环境没有可编程 prompt 入口（本端恒成立） | 接受人工接力，或改用其它 Agent 端 |
| `cli-missing` | 只找到主程序、没有 `zed` CLI | 把安装目录加入 PATH，或直接填 CLI 路径 |
| `workspace-missing` | `zedCwd` 不是已存在目录 | 改选目录或留空 |
| `clipboard-unavailable` | 剪贴板写入失败或平台未实现 | 手动打开 prompt 文件复制 |
| `open-failed`（含超时） | 启动编辑器失败或超时 | 手动启动 Zed 后粘贴 |

## 已知缺口（保持 stub 的原因）

1. **没有投递入口**：Zed 是 ACP 客户端，不提供接收 prompt 的本地端口、socket、CLI 子命令或扩展缝。这是产品能力缺口，不是验证进度。
2. **无法列线程**：Agent Panel 线程由 Zed 自己创建和托管，`<数据目录>\db` 的表结构未文档化，本包只计数不解析。
3. **无法判定登录**：没有本地登录状态查询接口。
4. **未在真实安装上烟测**：本机未安装 Zed，探测路径只按官方文档与上游 `crates/paths` 实现。
5. **剪贴板只实现 Windows 与 macOS**：Linux 只写文件并给出警告。
6. **GUI 主程序不带目录参数**：`Zed.exe`（macOS/Linux 的 `zed`）的 argv 语义未文档化，本端只在找到 CLI 时传工作目录。

## 未来升级路径（现在不做）

- 若官方发布可编程的 prompt 入口（本地 API、非交互 CLI 子命令等），按 `experimental` → `verified` 的顺序补齐线程发现、两次同线程投递与失败诊断。
- 若要让 Zed 主动使用 RabiRoute，正确方向是实现 ACP **server** 并由用户在 `agent_servers` 登记；那是「Zed 调 RabiRoute」，与投递方向相反，需单独设计，且本包不会写该配置文件。
- `agent_servers` 的 `env` 是 provider 凭据的合法位置，本端只读条目名，不读值。

## 版本敏感点

- Windows 安装目录（per-user `%LOCALAPPDATA%\Programs\Zed`，机装 `%ProgramFiles%\Zed`）与 CLI 位置（`bin\zed.exe`）来自上游 Inno Setup 脚本与打包脚本；集中在本包 `zedInstallDirectories` / `zedCliExecutableCandidates`。
- 配置目录 `%APPDATA%\Zed` 与数据目录 `%LOCALAPPDATA%\Zed` 来自上游 `crates/paths/src/paths.rs`；可用 `ZED_CONFIG_DIR` / `ZED_USER_DATA_DIR` 覆盖。
- `db` 内的 `0-<channel>` 命名与 `external_agents` 目录同样来自上游源；升级后若改名只会让计数变 0，不影响交接。
- 若 ACP 方向在将来改变（例如 Zed 增加接收外部投递的本地接口），本端的能力声明必须同步更新，不能在旧声明下悄悄启用投递。

## 相关文档

- [标准 Agent 端接入需求](../../../docs/agent-adapter-standard-requirements.md)
- [Agent 端接入：历史问题、正确边界与验证手册](../../../docs/agent-adapter-integration-lessons.md)
- [插件 SDK](../../../plugins/contracts/plugin-sdk/README.md)
