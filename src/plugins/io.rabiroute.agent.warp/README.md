简体中文 | [English](./README_en.md)

# Warp

把 RabiRoute 的消息交给本机 **Warp** 里的人工接力：写出 prompt 文件、放进剪贴板、打开 Warp 窗口，由你在新窗格里粘贴后自行确认。本包拥有该 Agent 的配置卡片、扫描、控制动作和交接实现；能力与成熟度由包内 `agent-adapter.json` 声明。

「Agent 会话」以只读方式从 Warp Desktop 和 Warp Agent CLI 各自的 `warp.sqlite` 列出本机已有的对话。按原始会话 ID 读取主任务的用户与助手文本，旧版本没有摘要时从原任务恢复标题。当前只读接入为 **experimental**。发送继续在 Warp 原会话完成。 [Warp 持久化源码](https://github.com/warpdotdev/warp/blob/main/app/src/persistence/agent.rs)

在父会话下可查看同一 Warp 配置中已持久化内容的本地子 Agent。每个子 Agent 以自己的会话 ID 打开独立历史，远端子 Agent 仍从 Warp 的原生界面查看。 [Warp 子 Agent 编排](https://docs.warp.dev/platform/orchestration/)

## 市场定位：为什么只能是人工接力

Warp 是用 Rust 写的 agentic terminal（AI 终端），官方文档自称 "the agentic development environment"。核实结论（2026-12-09，逐条对标官方文档与公开 issue）：

| 问题 | 核实结果 | 依据 |
| --- | --- | --- |
| Windows 是否支持？安装方式与可执行名？ | **支持** Windows x64 与 ARM64（要求 Win10 1903+ / ConPTY）。安装方式是安装包或 `winget install Warp.Warp`，装完在开始菜单里。**官方没有公布 Windows 主程序路径**，所以本包不猜 `Warp.exe` 的位置。 | <https://docs.warp.dev/getting-started/quickstart/installation-and-setup> |
| 有没有**非交互** agent 入口？ | **`warp` 没有。** `warp` 是交互式 TUI，全部参数是 `--api-key`、`--auto-approve`、`--clear-provider-api-key`、`--help`、`--resume <CONVERSATION_TOKEN>`、`--set-provider-api-key`、`--version`。文档说这些参数「change how the CLI starts, or make it perform a one-off action and exit」，而真正自行退出的只有版本/帮助/provider key 管理——**没有「执行一条 prompt 后退出」的参数**。`--resume` 也只是重新打开 TUI 会话。 | <https://docs.warp.dev/agents/cli/reference/>、<https://docs.warp.dev/agents/cli/quickstart/> |
| 那么 `oz` 是什么？ | 是 **Oz CLI**（二进制 `oz`，旧名 `warp-cli`），官方标注为「a supported legacy interface」，属于云平台/自动化入口。它有 `oz agent run --prompt "..."`，但它**每次新开一次运行**，不会进入你在 Warp 里看到的那条会话；Windows 上也没有独立包，必须先装 Warp 应用才能拿到。本包**不采用**它，理由见下文「未来升级路径」。 | <https://docs.warp.dev/agents/cli/oz-cli/> |
| 本地 HTTP/WS/API？ | **没有。** Warp 不提供接收 prompt 的本地端口。相关的公开诉求仍是 open 状态；Warp 的 triager 也确认 API key 覆盖的是云 agent 运行，「in the opposite direction」，没有外部 harness 可用的 chat-completions 面。 | <https://github.com/warpdotdev/warp/issues/8741>、<https://github.com/warpdotdev/warp/issues/13375> |
| `warp://` 深链能投递吗？ | **不能。** 官方原文：它 "does **not**: Run a shell command, script, or agent prompt in the new tab or window"，也不能 "Target or control an already-open tab or pane"。它只能打开窗口/标签/Tab Config/Settings/Drive 对象。 | <https://docs.warp.dev/terminal/more-features/uri-scheme/> |
| MCP 能不能当注入通道？ | **不能，方向相反。** Warp Agent **消费** MCP server（`~/.warp/.mcp.json`），是 Agent → 外部工具。 | <https://docs.warp.dev/agents/capabilities/mcp/> |
| 有没有生命周期 Hook？ | **没有。** Warp 贡献者在 feature request 里明确：native Oz agent「没有」等价的用户自定义生命周期 Hook API。Agent 文档集全文也检索不到 hook。 | <https://github.com/warpdotdev/warp/issues/15673> |
| 会话数据 | Warp Desktop 和 Warp Agent CLI 各自使用本机 warp.sqlite。只读会话目录与根任务记录来自原生数据库。 | [Warp 持久化源码](https://github.com/warpdotdev/warp/blob/main/app/src/persistence/agent.rs) |
| 鉴权方式？ | Warp 账号（浏览器 + 设备码/验证链接登录），自动化场景用 `WARP_API_KEY`（等价 `--api-key`）。登录态由 Warp 自己持有；**没有公开的本地登录状态查询接口**，本包不猜、不显示「已登录」。 | <https://docs.warp.dev/agents/cli/quickstart/>、<https://docs.warp.dev/agents/cli/reference/> |

结论：**唯一 owner 是 Warp 应用（或交互式 `warp` TUI）+ 用户自己的粘贴动作**。RabiRoute 只能准备材料并把 Warp 带到前台，不能进入这条链路。

## 关键判别

| 候选入口 | 能否把一条 Rabi 消息交给 Warp Agent | 结论 |
| --- | --- | --- |
| `warp` CLI | 否：交互式 TUI，没有一次性 prompt 参数 | 只能由人手输入 |
| `warp --resume <token>` | 否：仍打开 TUI 等人输入 | 不是投递 |
| `warp://action/new_window` | 否：官方明确不执行命令/prompt、不能操作已开窗格 | 只用作「打开窗口」 |
| Oz CLI `oz agent run --prompt` | 技术上会执行一次运行，但每次是新运行，且属 legacy 云平台 CLI | **不采用**（见下） |
| `oz run message send` | 需要 sender/recipient run id，面向云编排的 run 间 inbox | 不是向用户看到的会话投递 |
| MCP / Hooks | 方向相反 / 不存在 | 不可用 |

## 用户可观察合同

| 要求 | 真源 | 验收证据 | 禁止替代 |
| --- | --- | --- | --- |
| 路由命中后消息不会自己进入 Warp Agent | 本包 `deliver()` 只做「写文件 + 剪贴板 + 打开 Warp」 | `data/warp/handoff-state.json` 的 `handoffOnly: true`、`injectionConfirmed: false` | 不宣称线程注入、不宣称自动投递 |
| 路由使用人工交接 | `agent-adapter.json` 的 `sessionBinding: {}` | 路由卡片无可绑定的发送目标。Agent 会话页按原 ID 读取历史 | 发送在 Warp 原会话进行 |
| 登录状态不猜测 | 扫描 `auth` 只给 `required` 与说明，**不写 `loggedIn`** | `auth.message` 说明缺少本地查询接口 | 不显示「已登录」 |
| CLI 存在不等于可投递 | 扫描把 `warp` / `oz` 只当作「发现」，能力表恒为 `canDeliverPrompt: false` | `warp.cli.interactiveOnly: true`、`warp.surfaces.*` | 不把 PATH 上的 `warp` 当成投递通道 |
| 安装/登录不由本端执行 | 卡片只给下载页与文档链接 | `/api/agent/warp-status` 只读 | 不代为安装、不写用户级环境变量或 `settings.toml` / `.mcp.json` |
| 本地痕迹只读 | 文档目录与 `~/.warp` 只判断存在性 | 状态接口与扫描明细 | 不解析数据库、不上传、不复制到 Rabi 数据目录 |

owner / lifecycle：

| 对象 | 谁拥有 | RabiRoute 能做什么 | 不能做什么 |
| --- | --- | --- | --- |
| Warp Agent 回合 | Warp 应用窗格或交互式 `warp` TUI + 用户 | 准备 prompt 并打开 Warp | 不发起回合、不干预模型/工具/审批 |
| Warp 安装与升级 | 用户 / 各自安装器（winget、install script、brew、apt） | 只读探测文档路径与启动器 | 不安装、不升级、不改启动参数 |
| 账号与登录 | 用户 | 只读报告「无法本地判定」 | 不代登录、不读 `WARP_API_KEY` 或凭据 |
| `settings.toml` / `.mcp.json` / `skills` | 用户 | 只读判断文件/目录是否存在 | 不创建、不修改 |
| 会话 | Warp（不对外） | 只判断状态目录是否存在 | 不列会话、不读内容、不绑定 ID |

## 配置字段

`route-config.json` 声明（前缀 `warp*`）：

| Route 字段 | 环境变量 | 默认 | 说明 |
| --- | --- | --- | --- |
| `warpCwd` | `WARP_CWD` | Route 状态根目录 | 打开 Warp 时作为目录参数传入；目录不存在时在动作前报 `workspace-missing` |
| `warpExe` | `WARP_EXE` | 空 | 主程序路径；优先于扫描结果。它**只用于启动 Warp** |
| `warpCopyToClipboard` | `WARP_COPY_TO_CLIPBOARD` | `true` | 是否把 prompt 写入剪贴板 |
| `warpOpenOnNotify` | `WARP_OPEN_ON_NOTIFY` | `true` | 是否在交接时自动打开 Warp |

> `WARP_*` 是本包的 Route 字段名，与 Warp 自己的 `WARP_API_KEY` / `WARP_TUI_DISABLE_AUTOUPDATE` 无关；本包不读取、不写入后两者。

启动顺序（`planWarpLaunch`，Gateway 交接与 Manager 动作共用同一份决策）：

1. `warpExe` 指向的文件存在 → 直接启动，工作目录作为参数
2. Windows → 文档方式 `Start-Process` 打开 `warp://action/new_window?path=<encodeURIComponent(cwd)>`
3. macOS → `open -a Warp [cwd]`
4. Linux → `xdg-open <warp://…>`

**每一步都只打开窗口**：深链不带命令、不带 prompt，`$args[0]` 让工作目录不进入命令字符串。

## 交接合同

```text
1. 写 data/warp-prompts/<id>.txt            （渲染后的 Rabi 消息，UTF-8）
2. 可选：写入剪贴板                          （Windows Set-Clipboard / macOS pbcopy）
3. 可选：打开 Warp（见上面的启动顺序）         （detached，不等待）
4. 写 data/warp/handoff-state.json 并上报 Agent state
```

- 三步都失败才报错；应用缺失时报 `not-installed`，目录不存在时报 `workspace-missing`，剪贴板失败报 `clipboard-unavailable`。
- 状态文件固定写入 `handoffOnly: true` 与 `injectionConfirmed: false`，并有 `lastHandoffNextStep` 说明用户下一步要做什么。
- 不存在 `deliveryId` 幂等键：没有任何消息跨过这条边界，重放只是重写一个 prompt 文件、重新复制一次剪贴板。
- spawn 恒挂 `error` 监听：缺 PowerShell / `xdg-open` 时不会在宿主进程里抛未捕获异常。

## 扫描会返回什么

扫描在独立 worker 中执行、只读：不安装、不登录、不打开 Warp、不创建任务。

- `installed`：是否发现 Warp（可执行文件、文档目录或 Agent CLI）
- `installCandidates`：主程序、文档目录、CLI 启动器、PATH 上的 `warp`/`oz`、下载页与文档
- `auth`：`required: true`，**没有 `loggedIn`**，只有说明
- `projects`：Route 工作目录（Warp 没有可发现的 workspace 索引）
- `sessions`：**恒为空**
- `warnings`：占位说明、未安装提示、只有 CLI 没有应用时、无 Windows 路径时、MCP/settings 方向说明、未端到端烟测
- `warp`：`app` / `cli` / `surfaces` / `capabilities` / `blocker` / `failures` / `install` 的结构化明细，供本包卡片使用

其中 `surfaces` 把每个「看起来能用」的入口固定成数据：

```json
{
  "agentCli": "interactive-tui-only",
  "uriScheme": "launcher-only",
  "hooks": "unavailable",
  "mcp": "consumed-by-agent",
  "localApi": "unavailable",
  "legacyOzCli": "documented-but-not-adopted"
}
```

## 失败分类

| `kind` | 触发 | 可行动作 |
| --- | --- | --- |
| `not-installed` | 未发现 Warp 应用 | 按下载页安装后重新扫描 |
| `not-logged-in` | 无法本地判定登录；由用户在 Warp 内确认 | 在 Warp 里确认账号 |
| `no-injection-entry` | 环境没有可编程 prompt 入口（本端恒成立） | 接受人工接力，或改用其它 Agent 端 |
| `workspace-missing` | `warpCwd` 不是已存在目录 | 改选目录或留空 |
| `clipboard-unavailable` | 剪贴板写入失败 | 打开 prompt 文件手动复制 |
| `open-failed`（含超时） | 启动 Warp 失败 | 手动启动 Warp 后粘贴 |

## 已知边界

1. **没有投递入口**：Warp 的 agent TUI 只能交互式使用，`warp://` 明确不执行 prompt，也没有本地 HTTP 接口或 Hook。这是产品能力缺口，不是验证进度。
2. **读取范围**：只列本机留存的 Warp 会话。仅存在于云端的会话由 Warp 加载后才能进入本机持久化范围。
3. **无法判定登录**：没有本地登录状态查询接口。
4. **未在真实安装上烟测**：本机未安装 Warp（`Get-Command warp` 无、`~/.warp` 与 `%APPDATA%\Warp` 均不存在），探测路径只按官方文档位置实现。
5. **Windows 主程序路径未知**：官方只公布「开始菜单」与 winget，因此启动走 `warp://` 深链而不是猜测安装目录。
6. **剪贴板只实现 Windows 与 macOS**：Linux 只写文件并给出警告。

## 未来升级路径（现在不做）

- **Oz CLI 的 `oz agent run --prompt`**：确实是非交互执行，但（a）官方标注为 legacy interface；（b）每次新开运行，没有把消息续投到「你在 Warp 里看到的那条会话」的入口；（c）Windows 上必须依托 Warp 应用安装。若确实要做，应作为**独立的云/自动化适配器**（例如 `warp-oz`）设计，并按 `experimental` 起步，而不是塞进本包的第二条路径——那会违反「一个 adapter 只有一条真实消息执行路径」。
- 若官方发布 Warp Agent 的非交互入口（例如 `warp` 增加一次性 prompt 参数），按 `experimental` → `verified` 的顺序补齐会话发现、两次同会话投递与失败诊断。
- 若要利用 MCP，让 Warp Agent 调用 Rabi 能力属于 MCP server 侧接入，与本适配器的投递方向相反，需单独设计。
- Remote Control 只能把**第三方** CLI agent 会话（Claude Code / Codex / OpenCode）发布到云端，需要人工点 `/remote-control`，没有公开的程序化接口，也不能发布 Warp 自己的 Agent 会话。

## 版本敏感点

- 文档路径与 CLI 启动器位置属于厂商私有布局，已集中在 `warpRootSets` / `warpAgentCliPaths`；升级后若改名只会让探测落空，不影响交接。
- `warp` 的参数表是本适配器的关键前提；若 Warp 增加非交互 prompt 参数，应同步更新 `warpDiscovery.ts` 的注释、`surfaces.agentCli` 与 README，而不是只改代码。
- `warp://action/new_window?path=` 的查询参数编码方式官方未给示例；本包使用标准 `encodeURIComponent`，若某版本不接受百分号编码，只需改 `warpHandoffUri` 一处。

## 相关文档

- [标准 Agent 端接入需求](../../../docs/agent-adapter-standard-requirements.md)
- [Agent 端接入：历史问题、正确边界与验证手册](../../../docs/agent-adapter-integration-lessons.md)
- [插件 SDK](../../../plugins/contracts/plugin-sdk/README.md)
