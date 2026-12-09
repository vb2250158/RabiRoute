简体中文 | [English](./README_en.md)

# Cursor CLI

把 RabiRoute 的消息投递给本机 **Cursor CLI**（`cursor-agent`）的指定会话。本包拥有该 Agent 的配置卡片、扫描、状态与投递实现；Manager 与 Gateway 使用同一原生插件 profile，停用后拒绝新工作，保留原会话与外部执行 owner。

## 成熟度

`experimental`。已核实并在本机实际执行的部分：

- 官方安装入口、可执行文件命名、安装目录与版本目录布局。
- `cursor-agent --version` / `--help` / `status --format json` / `about --format json` 的真实输出。
- 未登录时的真实错误原文：`Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.`
- `create-chat` 会打印 chat UUID。

**未验证**（因此不提升等级）：真实登录后的 `--resume` 续接一轮、同一 chat 连续两轮的真实模型回复、Windows `.cmd`/`.ps1` shim 在长中文消息下的完整读取、以及安装后的真实投递。测试用 mock CLI 覆盖了"只创建一次会话 + 连续两次同 id 投递 + 错误分类"。

## 已核实的官方合同

来源：[Cursor CLI 文档](https://cursor.com/docs/cli)、Windows 安装脚本 `https://cursor.com/install?win32=true`、macOS/Linux 安装脚本 `https://cursor.com/install`、Cursor CLI 2026.12.04-3564be9 的 `--help` 输出。

| 项 | 事实 |
| --- | --- |
| Windows 安装 | `irm 'https://cursor.com/install?win32=true' \| iex` |
| macOS/Linux 安装 | `curl https://cursor.com/install -fsS \| bash` |
| Windows 安装目录 | `%LOCALAPPDATA%\cursor-agent`（含 `cursor-agent.exe\|.cmd\|.ps1` 与 `agent.*` 别名，版本树在 `versions\<build>`） |
| macOS/Linux 安装目录 | `~/.local/share/cursor-agent/versions/<build>/cursor-agent`，软链到 `~/.local/bin/cursor-agent` 与 `agent` |
| 可执行名 | `cursor-agent`（主名 `agent` 为同一程序） |
| Headless | `-p\|--print` + `--output-format text\|json\|stream-json` |
| 会话 | `--resume [chatId]`、`--continue`；`create-chat` 创建并打印新 id |
| 工作区 | `--workspace <path-or-name>`（无 `--cwd`），默认取进程 cwd |
| 自动批准 | `--force`/`--yolo`、`--trust`（本端默认带上，用于无人值守） |
| 登录状态 | `status --format json` → `{ "isAuthenticated": boolean, "status": "unauthenticated" \| ... }` |
| 登录 | `cursor-agent login`（`NO_OPEN_BROWSER=1` 只打印 URL）；也可用 `CURSOR_API_KEY` |
| CLI 配置 | `~/.cursor/cli-config.json`（`CURSOR_CONFIG_DIR` 可改） |

扫描时 **CLI 与桌面端分别探测**：桌面端通常位于 `%APPDATA%\Cursor` / `%LOCALAPPDATA%\Programs\cursor`（macOS 为 `~/Library/Application Support/Cursor`，Linux 为 `~/.config/Cursor`）。桌面端的工作区、历史与登录态属于桌面应用，本端只驱动 CLI。

## 会话模型

`cursor-agent ls` / `resume` 是交互式选择器，没有机器可读的会话列表命令，因此会话真源是本端的 **chat 账本** 加路由已绑定的 chat id：

1. 路由字段 `cursorChatId` 有值 → 直接 `--resume=<cursorChatId>`。
2. 没有绑定 → 按规范化工作目录查 `dataDir/cursor-cli/chats.json`；命中即复用。
3. 都没有 → `create-chat` 铸一次 id，写入账本后再投递；同一工作目录的第二次投递复用同一 id。
4. `--resume` 返回"会话不存在/失效"类错误 → 只重试一次：铸新 id、更新账本、再投递一次，并把 `recovered-session` 记入状态。

会话身份是 chat UUID；`cursorThreadName` 只用于显示与同名消歧。

## 配置字段

| 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `cursorThreadName` | `CURSOR_THREAD_NAME` | 显示名，默认 `Cursor CLI` |
| `cursorChatId` | `CURSOR_CHAT_ID` | 绑定的 chat UUID，可留空 |
| `cursorCwd` | `CURSOR_CWD` | 工作目录，同时作为子进程 cwd 与 `--workspace` |
| `cursorCliBin` | `CURSOR_CLI_BIN` | 可执行文件路径，留空自动探测 |

`CURSOR_CLI_ARGS` 可覆盖默认参数（JSON 数组或 shell 风格字符串，默认 `-p --output-format json --force --trust`）；`CURSOR_CLI_TIMEOUT_MS` / `CURSOR_CLI_CHAT_TIMEOUT_MS` 覆盖超时。

## 投递与失败分类

一次投递只起一个 `cursor-agent` 进程，串行排队。失败分类：

| 分类 | 判据 |
| --- | --- |
| `not-installed` | 探测不到可执行文件，或 spawn ENOENT |
| `not-logged-in` | 登录错误原文（含 `Authentication required` / `CURSOR_API_KEY`） |
| `session-not-found` | chat/conversation/session 相关的不存在、失效、非法 |
| `workspace-missing` | 配置的工作目录不存在 |
| `timeout` | 超过超时仍未返回，结果未知 |
| `cli-error` | 其它非零退出，保留 CLI 原文 |

Windows `.cmd`/`.ps1` shim 无法安全承载长 UTF-8 argv：这类启动器只收到固定取件指令，原始消息保存在本次投递的私有 UTF-8 提示词文件里，路径仅通过该子进程的 `RABIROUTE_CURSOR_PROMPT_FILE` 环境变量传入。原生可执行文件（macOS/Linux）默认直接接收消息参数。

## 安装后

安装或登录后需要 **重启 Manager**：可执行文件发现与登录探测在 Manager 进程内完成，重启后才会重新扫描。卡片提供一键复制安装命令、官方文档链接与登录命令，不代跑厂商安装器（Windows 安装器会写入用户级 PATH，属于用户自己的动作）。

## 验证

```text
npx tsc --noEmit -p tsconfig.json        # 仓库根，本目录源码随 profile 编译
node --import tsx --test src/plugins/io.rabiroute.agent.cursor-cli/src/*.test.ts src/plugins/io.rabiroute.agent.cursor-cli/src/agentAdapters/*.test.ts
```

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)。
