# Roo Code Agent 端适配器

[English](README_en.md) · 简体中文

把 RabiRoute 的消息投给 **Roo Code** 的一次真实执行。Roo Code 是 VS Code 扩展
`RooVeterinaryInc.roo-cline`（Cline 的独立分支），同时官方在仓库内提供了 CLI
（包名 `@roo-code/cli`，可执行名 `roo`）。本包只使用 CLI 这一条可编程路径，扩展只作为查看入口。

## 成熟度：`experimental`

| 已核实 | 说明 |
| --- | --- |
| 安装检测 | 读 Route 指定路径 / `ROO_BIN` / 官方安装脚本目录（`~/.roo/cli/bin/roo`、`~/.local/bin/roo`）/ PATH，并用 `roo --help` 确认身份 |
| VS Code 扩展检测 | 扫 `.vscode`、`.cursor`、`.windsurf` 等扩展目录与 `globalStorage` 任务目录，读 `roo-cline.customStoragePath` |
| 列会话 | `roo list sessions --format json -w <workspace>`，解析真实 `{workspace, sessions:[{id,task,ts}]}` |
| 续接会话 | `roo --print --output-format stream-json --stdin-prompt-stream --session-id <uuid> -w <workspace>` + NDJSON `message` |
| 投递（新建） | `roo --print --output-format json --prompt-file <path> --create-with-session-id <uuid> -w <workspace>` |
| 降级 | 无 CLI 时 `runtimeMaturity` 降为 `stub`，不渲染会话下拉，并说明本机没有投递入口 |

**未验证的部分**（因此不是 `verified`）：本机没有 Roo Code CLI、没有扩展、没有 provider
密钥，而且官方**没有发布 Windows 构建**，所以以上链路只按官方 CLI 合同与单测验证过，
没有完成"真实扫描 → 真实投递 → 读回结果"的端到端烟测。请在 macOS/Linux 上装好 CLI 后按
"验证"一节逐条确认。

## 真实能力边界（联网核实，2026-12-09）

逐条核实的结果，**不要假设它与 Cline 同构**：

1. **有官方 CLI**：仓库内 `apps/cli` 的包 `@roo-code/cli`，`bin: {roo: dist/index.js}`，
   当前 `version: 0.1.17`，但 `"private": true`——**它没有发布到 npm**，只能用官方
   `install.sh` 安装。来源：
   [apps/cli/package.json](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/package.json)。
2. **安装脚本只支持 macOS arm64 与 Linux，明确拒绝 Windows**：脚本检测到
   `mingw*/msys*/cygwin*` 直接 `error "Windows is not supported by this installer"`；安装到
   `~/.roo/cli`，并在 `~/.local/bin` 建 `roo` 符号链接；要求 Node.js 20+。来源：
   [apps/cli/install.sh](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/install.sh)。
3. **发布资产只有三个平台**：所有 `cli-v*` 发布（截至 2026-03-04 共 32 个，最新
   `cli-v0.1.17`）只带 `roo-cli-darwin-arm64` / `roo-cli-linux-arm64` / `roo-cli-linux-x64`，
   没有 win32 资产。来源：
   [releases](https://github.com/RooCodeInc/Roo-Code/releases)。
4. **headless 入口是 `--print`**，`--output-format text|json|stream-json`；程序化多轮用
   `--stdin-prompt-stream`（必须同时给 `--print` 与 `--output-format stream-json`，且 stdin 必须
   是管道）。NDJSON 命令集：`start` / `message` / `cancel` / `ping` / `shutdown`，`start` 可带
   每请求 `taskId`。来源：
   [apps/cli/README.md](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/README.md)、
   [stdin-stream.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/commands/cli/stdin-stream.ts)。
5. **续接是 `--session-id <uuid>`，`-c/--continue` 取当前工作区最近任务**；两者都**不能同时给
   prompt 或 `--prompt-file`**（CLI 原文：`cannot use prompt or --prompt-file with
   --session-id/--continue`，那是 TUI 用法）。因此"往已有任务里投新消息"只能走 stdin-stream 的
   `message` 命令。来源：
   [run.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/commands/cli/run.ts)。
6. **会话列表按工作区**：`roo list sessions --format json -w <ws>` 输出
   `{workspace, sessions}`，条目字段 `id`/`task`/`ts`/`workspace`/`mode`/`status`；CLI 内部
   `resolveWorkspaceResumeSessionId` 还会校验目标会话属于该工作区，否则报
   `Session not found in current workspace`。来源：
   [task-history/index.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/task-history/index.ts)、
   [packages/core task-history](https://github.com/RooCodeInc/Roo-Code/blob/main/packages/core/src/task-history/index.ts)。
7. **数据落在两处，互不相同**：
   - CLI 自己的任务存储：`~/.vscode-mock/global-storage/tasks/<taskId>/`（`_index.json` +
     `history_item.json`）；CLI 配置目录是 `~/.roo`（`cli-settings.json`、`cli-history.json`）。
   - 编辑器扩展的任务：`%APPDATA%\Code\User\globalStorage\rooveterinaryinc.roo-cline\tasks\`（其他编辑器
     同理），可被编辑器设置 `roo-cline.customStoragePath` 覆盖。来源：
     [src/utils/storage.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/utils/storage.ts)。
   本端**只把 CLI 那一份当作会话来源**，扩展任务只统计数量、不注入、不列成会话。
8. **鉴权只有 API key，没有交互登录**：CLI 从环境变量取密钥（`anthropic`→`ANTHROPIC_API_KEY`、
   `openai-native`→`OPENAI_API_KEY`、`gemini`→`GOOGLE_API_KEY`、`openrouter`→`OPENROUTER_API_KEY`、
   `vercel-ai-gateway`→`VERCEL_AI_GATEWAY_API_KEY`），默认 provider 是 `openrouter`，
   `~/.roo/cli-settings.json` 只存 provider/model/mode 等偏好，**不存密钥**。来源：
   [lib/utils/provider.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/utils/provider.ts)、
   [types/types.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/types/types.ts)。
9. **没有本地 HTTP/WS prompt 接口，也不是 MCP 服务端**：`packages/ipc` 是扩展宿主机用的内部
   node-ipc socket（`TaskCommand` 等消息），不是公开入口；Roo Code 是 MCP **客户端**（连接你配置的
   MCP 服务），方向相反。来源：
   [packages/ipc/src/ipc-server.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/packages/ipc/src/ipc-server.ts)、
   [MCP 概览](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/docs/docs/features/mcp/overview.md)。
10. **名字陷阱**：npm 上无关的 `roo-cli`（roo.land 数据库工具）也装一个 `roo` bin。本端因此先跑
    `roo --help` 确认出现 "Roo Code CLI" 横幅，未通过就不承认该二进制（扫描会明确说明原因）。

## 与 Cline 的差异与相同点（配置能否照搬）

相同的地方（两者都是"Cline 家族 CLI"）：

- 都是 VS Code 扩展 + 官方 CLI 两条线；扩展都只作为查看入口，任务目录 `globalStorage/<ext>/tasks`
  与 CLI 的会话库不是同一份存储。
- 都是"一次子进程 = 一次投递"，都没有常驻守护进程，RabiRoute 停止不影响 CLI 与编辑器启动。
- 都需要 provider 凭据，都支持 `--mode` / `--model` / `--provider` 与额外 argv。

**不能照搬的地方**（照搬 Cline 配置会直接失败）：

| 维度 | Cline | Roo Code |
| --- | --- | --- |
| 安装来源 | npm 全局 `cline`（`npm install -g cline`） | 官方 `install.sh`（`~/.roo/cli`），`@roo-code/cli` 是 `private`，npm 上**没有** |
| 平台 | Windows/macOS/Linux | 只有 darwin-arm64 / linux-arm64 / linux-x64；Windows 被安装脚本拒绝 |
| 工作区参数 | `--cwd <path>` | `-w/--workspace <path>` |
| 续接参数 | `--id <session-id>`（可与 prompt 同时给） | `--session-id <uuid>`（**不能**带 prompt），投新消息要走 stdin-stream |
| 列会话 | `cline history --json --limit N`（全局） | `roo list sessions --format json -w <ws>`（**按工作区**，无全局列表） |
| 会话 ID 形制 | 任意 sessionId 字符串 | 必须是 UUID（CLI 先校验） |
| 凭据来源 | CLI 自己的 `settings/providers.json` + `cline auth` | 只有 provider 环境变量或 `--api-key`，没有登录子命令 |
| CLI 任务存储 | `~/.cline/data/db/sessions.db` | `~/.vscode-mock/global-storage/tasks/` |

结论：**可以复用思路与巡视流程，不能复用 CLI 参数、会话标识约定和凭据方式。**

## 本机实测（本次交付环境）

| 检查 | 结果 |
| --- | --- |
| `Get-Command roo` | 无 |
| `~/.roo`、`~/.roo/cli`、`~/.vscode-mock` | 都不存在 |
| `%APPDATA%\Code\User\globalStorage\rooveterinaryinc.roo-cline` 与 `tasks` | 都不存在 |
| `.vscode`/`.vscode-insiders`/`.cursor`/`.windsurf` 扩展目录里的 `RooVeterinaryInc.roo-cline-*` | 无 |
| Node.js | v24.22.3（高于 CLI 要求的 20） |
| 平台 | win32/x64 → **无官方 CLI 构建** |

所以本机扫描会给出 `installed=false`、`runtimeMaturity=stub`、
`blocker.kind=platform-unsupported`，并保留"打开编辑器人工接力"的动作入口；不会宣称可投递。

## 配置字段（`roo*`）

| 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `rooBin` | `ROO_BIN` | CLI 路径；留空依次用 `ROO_BIN`、安装脚本目录、PATH |
| `rooCwd` | `ROO_CWD` | 工作目录（`-w`），同时决定会话归属 |
| `rooSessionId` | `ROO_SESSION_ID` | 已保存的任务 UUID |
| `rooSessionName` | `ROO_SESSION_NAME` | 无 ID 时按名称 + 工作目录查找 |
| `rooProvider` | `ROO_PROVIDER` | 默认 `openrouter`，与 CLI 默认一致 |
| `rooModel` | `ROO_MODEL` | 可空，留空用 CLI 默认模型 |
| `rooMode` | `ROO_MODE` | 可空，例如 `architect` |
| `rooArgs` | `ROO_ARGS` | JSON 字符串数组，原样追加 |
| `rooRequireApproval` | `ROO_REQUIRE_APPROVAL` | 是否加 `--require-approval`（无 TTY 时审批会失败，默认关闭） |

本端**不接收 API key 字段**：密钥只从 Manager 进程的 provider 环境变量读取，避免把密钥写进命令行
（`--api-key` 会出现在进程列表里）。

## 投递语义

一条消息 = 一个 `roo` 子进程。消息正文永远不进 argv：

- 新建任务：正文写入 `data/route/<route>/roo-code-prompts/<id>.txt`，用 `--prompt-file` 传入，并用
  `--create-with-session-id <新 UUID>` 让下一次投递能精确续接同一任务。
- 续接任务：正文作为 NDJSON `{"command":"message",…}` 写进 stdin，`--session-id <uuid>` 指定目标；
  不发送 `shutdown`（CLI 收到 shutdown 会取消正在运行的任务）。
- 目标解析顺序：有效 UUID 且在该工作区列表里 → 直接续接；列表读不到但存了 ID → 按原 ID 续接
  （不静默新建）；ID 失效 → 按名称 + 工作目录取唯一最新，最新时间并列则报错要求填 ID；
  零匹配才新建。保存的 ID 不是 UUID 时直接报可行动错误，不猜。

失败分类（扫描结果的 `rooCode.failures` 与运行时错误一致）：`not-installed`、
`platform-unsupported`、`no-api-key`、`extension-bundle-missing`、`workspace-missing`、
`session-not-found`、`timeout`、`exec-failed`。

## 验证

```powershell
cd src/plugins/io.rabiroute.agent.roo-code
node ..\..\..\..\node_modules\typescript\bin\tsc -p tsconfig.typecheck.json
node --import tsx --test "src/**/*.test.ts"
```

装好 CLI（macOS/Linux）后按顺序确认：

1. `roo --help` 出现 "Roo Code CLI"，扫描显示"CLI 身份已确认"。
2. `roo list sessions --format json -w <你的项目>` 与卡片会话下拉一致。
3. 投第一条消息 → 任务出现在 Roo Code 里，状态文件写出 `sessionReason: "created"` 与新 UUID。
4. 再投第二条 → 仍在同一任务里（`sessionReason: "id"`），没有新建任务。
5. 把工作目录换成别的项目再投 → 应得到 `session-not-found` 的可行动错误，而不是静默新建。

只有第 1–4 步真实跑通后，才可以把本包升级为 `verified`。

## 缺口

- 没有 Roo Code Cloud / 本地 API 的接入：官方未提供文档化的本地 prompt 接口，本包不自造协议。
- 扩展任务不可注入：扩展没有 headless 入口，任务存储与 CLI 不同。
- 续接投递依赖 CLI 把被续接任务恢复到"等待输入"状态；模型抛出追问（followup）时 CLI 会在 stdin
  EOF 后以错误结束，本端照实报告为可重试失败。
