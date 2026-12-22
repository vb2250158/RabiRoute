简体中文 | [English](./README_en.md)

# Windsurf（Codeium）

在「Agent 会话」可以查看 Cascade 导出的聊天记录。写好草稿后点「复制消息」，回到原会话粘贴并发送。回车可换行，切换会话会保留当前页面里的草稿。复制不会向 Windsurf 发出请求。

把 RabiRoute 的消息交给本机 **Windsurf 编辑器**里的人工接力：写出 prompt 文件、放进剪贴板、打开 IDE，由你在 Cascade 面板粘贴后自行确认。本包拥有该 Agent 的配置卡片、扫描、控制动作和交接实现；能力与成熟度由包内 `agent-adapter.json` 声明。

「Agent 会话」从 Windsurf 的 `~/.windsurf/transcripts/{trajectory_id}.jsonl` 读取 Cascade 已导出的用户与助手文本，并以原始 trajectory ID 分页。该只读入口为 **experimental**。文件由用户安装的 `post_cascade_response_with_transcript` Hook 生成，发送继续在原 Cascade 会话进行。 [Windsurf Cascade Hooks](https://docs.windsurf.com/de/windsurf/cascade/hooks)

## 市场定位：为什么只能是人工接力

Windsurf 是 Codeium（现已并入 Cognition）的 VS Code 派生编辑器，内置 Cascade agent。核实结论（2026-12-09，逐条对标官方文档）：

| 问题 | 核实结果 | 依据 |
| --- | --- | --- |
| 有没有官方 CLI（`windsurf` / `codeium` 二进制）？能否 headless 执行 prompt？ | **没有 Agent CLI。** 文档里的 **Windsurf Command** 是编辑器内的 Cmd/Ctrl+I 行内改写；**Terminal Command** 是同一快捷键在集成终端里做的事。两者都不是 shell 入口。 | <https://docs.windsurf.com/command/windsurf-overview>、<https://docs.windsurf.com/command/plugins-overview> |
| `windsurf` 这个词在 PATH 上代表什么？ | 只能代表编辑器启动器（安装文档提到「如果你把 Windsurf 加进了 PATH」）。它不是 Agent，参数语义官方未文档化。 | <https://docs.windsurf.com/windsurf/advanced>（Uninstall Windsurf 一节） |
| Cascade 有没有非交互入口、本地 HTTP/WS 接口？ | **没有。** Cascade 面板、Agent Command Center（Kanban）、Spaces 都是 IDE 内界面；没有对外收 prompt 的本地端口。 | <https://docs.windsurf.com/windsurf/cascade/cascade>、<https://docs.windsurf.com/windsurf/agent-command-center>、<https://docs.windsurf.com/windsurf/spaces> |
| Cascade 的 MCP 支持是什么方向？ | Cascade **消费** MCP server（`mcp_config.json`），方向是 Cascade → 外部工具。它不提供反向注入通道。 | <https://docs.windsurf.com/windsurf/cascade/mcp> |
| Cascade Hooks 能不能当注入入口？ | **不能。** Hook 是 Cascade 事件触发的 shell 命令，pre-hook 退出码 2 只能**阻断**，不能把 prompt 塞进 Cascade。它能做事后观察（`post_cascade_response`、`post_cascade_response_with_transcript`）。 | <https://docs.windsurf.com/windsurf/cascade/hooks> |
| 会话/对话数据 | Cascade 私有历史留在原端。「Agent 会话」读取官方 Hook 已生成的 ~/.windsurf/transcripts/{trajectory_id}.jsonl。 | [Cascade Hooks](https://docs.windsurf.com/de/windsurf/cascade/hooks) |
| 鉴权方式 | 账号 OAuth / 企业 SSO，登录发生在 **IDE 内**。没有公开的本地登录状态查询接口；Analytics API 用的是服务端团队 service key，属于管理统计，不是会话控制。 | <https://docs.windsurf.com/windsurf/accounts/sso-scim>、<https://docs.windsurf.com/windsurf/accounts/api-reference/api-introduction> |

补充：`docs.windsurf.com` 现在由 Devin 文档站承载。Windsurf 2.0 的 **Devin Local** 代理与 **Devin CLI** 共用同一套 agent harness，但 Devin CLI 是**独立产品**（<https://cli.devin.ai>），不是 Windsurf 编辑器暴露的接口。本包不把它当作回退路径；若需要，应另建 `devin` 适配器。

结论：**唯一 owner 是 Windsurf 编辑器进程 + 用户自己的粘贴动作**。RabiRoute 只能准备材料并把编辑器带到前台，不能进入这条链路。

## 用户可观察合同

| 要求 | 真源 | 验收证据 | 禁止替代 |
| --- | --- | --- | --- |
| 路由命中后消息不会自己进入 Cascade | 本包 `deliver()` 只做「写文件 + 剪贴板 + 打开编辑器」 | `data/windsurf/handoff-state.json` 的 `handoffOnly: true`、`injectionConfirmed: false` | 不宣称线程注入、不宣称自动投递 |
| 会话不可寻址 | `agent-adapter.json` 的 `sessionBinding: {}`，扫描 `sessions: []` | 卡片显示「该 Agent 没有可绑定的会话」 | 不渲染会话下拉、不保存会话 ID |
| 登录状态不猜测 | 扫描 `auth` 只给 `required` 与说明，**不写 `loggedIn`** | `auth.message` 说明缺少本地查询接口 | 不显示「已登录」 |
| 安装/登录不由本端执行 | 卡片只给下载页与文档链接 | `/api/agent/windsurf-status` 只读 | 不代为安装、不写用户级环境变量或 `hooks.json` / `mcp_config.json` |
| 本地痕迹只读 | `~/.codeium/windsurf/cascade`、`~/.windsurf/transcripts` 只统计条目数与最新时间 | 状态接口与扫描明细 | 不解析轨迹内容、不上传、不复制到 Rabi 数据目录 |

owner / lifecycle：

| 对象 | 谁拥有 | RabiRoute 能做什么 | 不能做什么 |
| --- | --- | --- | --- |
| Cascade 回合 | Windsurf 编辑器进程 + 用户 | 准备 prompt 并打开编辑器 | 不发起回合、不干预模型/工具/审批 |
| Windsurf 安装与升级 | 用户 | 只读探测安装路径 | 不安装、不升级、不改启动参数 |
| 账号与登录 | 用户 | 只读报告「无法本地判定」 | 不代登录、不读凭据 |
| `hooks.json` / `mcp_config.json` | 用户 | 只读判断文件是否存在 | 不创建、不修改 |
| 会话 | Windsurf | 读取已生成的 Cascade 导出 | 发送在原 Cascade 会话完成 |

## 配置字段

`route-config.json` 声明（前缀 `windsurf*`）：

| Route 字段 | 环境变量 | 默认 | 说明 |
| --- | --- | --- | --- |
| `windsurfCwd` | `WINDSURF_CWD` | Route 状态根目录 | 打开编辑器时作为目录参数传入；目录不存在时在动作前报 `workspace-missing` |
| `windsurfExe` | `WINDSURF_EXE` | 空 | 主程序路径；优先于扫描结果。它**只用于启动编辑器** |
| `windsurfCopyToClipboard` | `WINDSURF_COPY_TO_CLIPBOARD` | `true` | 是否把 prompt 写入剪贴板 |
| `windsurfOpenOnNotify` | `WINDSURF_OPEN_ON_NOTIFY` | `true` | 是否在交接时自动打开编辑器 |

主程序解析顺序：`windsurfExe` → `WINDSURF_EXE` → 已发现的安装目录候选（`%LOCALAPPDATA%\Programs\Windsurf`、`%ProgramFiles%\Windsurf`、`%ProgramFiles(x86)%\Windsurf`；macOS `/Applications/Windsurf.app/Contents/MacOS/Windsurf`）→ Windows 的 `shell:AppsFolder\Windsurf` → macOS 的 `open -a Windsurf`。

## 交接合同

```text
1. 写 data/windsurf-prompts/<id>.txt         （渲染后的 Rabi 消息，UTF-8）
2. 可选：写入剪贴板                            （Windows Set-Clipboard / macOS pbcopy）
3. 可选：打开编辑器 <exe> [<windsurfCwd>]      （detached，不等待）
4. 写 data/windsurf/handoff-state.json 并上报 Agent state
```

- 三步都失败才报错；编辑器缺失时报 `not-installed`，目录不存在时报 `workspace-missing`，剪贴板失败报 `clipboard-unavailable`。
- 状态文件固定写入 `handoffOnly: true` 与 `injectionConfirmed: false`，并有 `lastHandoffNextStep` 说明用户下一步要做什么。
- 不存在 `deliveryId` 幂等键：没有任何消息跨过这条边界，重放只是重写一个 prompt 文件、重新复制一次剪贴板。

## 扫描会返回什么

扫描在独立 worker 中执行、只读：不安装、不登录、不打开编辑器、不创建任务。

- `installed`：是否发现 Windsurf 编辑器（主程序或用户数据目录）
- `installCandidates`：主程序路径、安装目录、PATH 启动器、下载页与文档
- `auth`：`required: true`，**没有 `loggedIn`**，只有说明
- `projects`：Route 工作目录（Cascade 没有可发现的 workspace 索引）
- `sessions`：**恒为空**
- `warnings`：占位说明、未安装提示、Hooks/MCP 方向说明、未端到端烟测
- `windsurf`：`ide` / `codeium` / `capabilities` / `blocker` / `failures` / `install` 的结构化明细，供本包卡片使用

## 失败分类

| `kind` | 触发 | 可行动作 |
| --- | --- | --- |
| `not-installed` | 未发现编辑器或主程序 | 按下载页安装后重新扫描 |
| `not-logged-in` | 无法本地判定登录；由用户在 IDE 内确认 | 在 Windsurf 里确认账号 |
| `no-injection-entry` | 环境没有可编程 prompt 入口（本端恒成立） | 接受人工接力，或改用其它 Agent 端 |
| `workspace-missing` | `windsurfCwd` 不是已存在目录 | 改选目录或留空 |
| `open-failed`（含超时） | 启动编辑器失败或超时 | 手动启动 Windsurf 后粘贴 |

## 已知边界

1. **没有投递入口**：Windsurf 不提供 Agent CLI、本地 prompt API 或可注入的会话接口。这是产品能力缺口，不是验证进度。
2. **读取范围**：会话列表只包含 Cascade 已保留的 Hook 导出。原始私有存储、已过期的文件和 Hook 安装前的会话不在其中。
3. **无法判定登录**：没有本地登录状态查询接口。
4. **未在真实安装上烟测**：本机未安装 Windsurf（`Get-Command windsurf` 无、`~/.codeium` / `~/.windsurf` / `%APPDATA%\Windsurf` 均不存在），探测路径只按官方文档位置实现。
5. **剪贴板只实现 Windows 与 macOS**：Linux 只写文件并给出警告。

## 未来升级路径（现在不做）

- 若官方发布 Cascade 的可编程入口（CLI 或本地 API），按 `experimental` → `verified` 的顺序补齐会话发现、两次同会话投递与失败诊断。
- 若要利用 Hooks 做事后观察，需要**用户自己**在 `~/.codeium/windsurf/hooks.json` 里安装 `post_cascade_response_with_transcript`；本包不会写该文件，也不会把 transcript 当作投递回执。
- Cascade 的 MCP 是「Cascade 调外部工具」方向。若要让它调用 Rabi 能力，属于 MCP server 侧接入，与本适配器的投递方向相反，需单独设计。

## 版本敏感点

- Windsurf 安装目录与配置目录属于厂商私有布局，已在 `windsurfInstallDirectories` / `resolveWindsurfHome` 集中，可用 `WINDSURF_HOME` / `CODEIUM_HOME` 覆盖。
- `~/.codeium/windsurf/cascade` 与 `~/.windsurf/transcripts` 的名称来自官方文档，升级后若改名只会让计数变 0，不影响交接。

## 相关文档

- [标准 Agent 端接入需求](../../../docs/agent-adapter-standard-requirements.md)
- [Agent 端接入：历史问题、正确边界与验证手册](../../../docs/agent-adapter-integration-lessons.md)
- [插件 SDK](../../../plugins/contracts/plugin-sdk/README.md)
