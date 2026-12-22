简体中文 | [English](./README_en.md)

# Claude Code（CLI）

在「Agent 服务 → Agent 会话」选择原会话，可按页查看用户消息和回答，发送文字继续对话。Rabi 通过标准输入传入文字，用原项目目录和完整 ID 调用 `--resume`。若找不到唯一会话或工作目录不一致，发送会停止。

本包拥有 Claude Code Agent 端的配置卡片、扫描、会话发现和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成。能力与成熟度由包内 `agent-adapter.json` 声明。

## 能力等级：`experimental`

代码、扫描、绑定字段和投递链路已实现并通过单元测试，但**尚未完成真实端到端验证**。当前判定依据：

- 本机未安装 Claude Code CLI（`claude` 不在 PATH，也没有 `~/.claude/projects` 会话记录），因此“真实扫描 → 保存绑定 → 同一会话连续两条真实投递 → 观察结果 → 失败诊断”这一段没有跑通。
- 已核实的替代证据：官方 CLI 参考文档中的参数合同、npm 包 `@anthropic-ai/claude-code@2.1.337` 的真实结构与安装方式、插件元数据通过仓库真实解析器校验、`tsc` 无本包诊断、`node --test` 全绿（含伪造 CLI 子进程的投递路径测试）。
- 未验证项：真实 `--resume` 行为、真实 `--session-id` 建会话、Windows 长提示词真实路径、真实登录状态读取结果。

安装 CLI 并登录后，卡片会显示“已安装/已登录”和真实会话；此时可继续把等级提升到 `verified`，但必须重新跑完整烟测，不能用本文档代替证据。

## 产品定位与所有权

| 对象 | Owner | RabiRoute 能做什么 | 禁止做什么 |
| --- | --- | --- | --- |
| Claude Code CLI | 用户自己的安装 | 探测可执行文件、版本、登录态、会话库 | 代为启动交互式会话、修改用户配置、写用户级环境变量 |
| 真实消息执行 | `claude -p` 进程 | 每次投递启动一个进程，在指定 `cwd` 与会话里跑一轮 | 另起第二条执行路径、静默换会话或换模型 |
| 会话身份 | Claude Code（返回 `session_id`） | 首次投递用 `--session-id` 固定 ID；后续用 `--resume` 续接；核对返回值 | 用名称猜测或伪造会话 ID |
| Claude Desktop | Desktop 自己 | 只做存在性提示 | 把 Desktop/Cowork 会话当作 CLI 会话投递 |

Claude Code 缺席时 Manager 仍正常启动，本适配器返回可行动的安装提示；RabiRoute 缺席时 CLI 不受影响，仍可在终端独立使用。

## 依赖

1. Claude Code CLI：`npm install -g @anthropic-ai/claude-code`（官方安装方式，原生二进制；也可用官方文档的其它安装通道）。
2. 已登录：`claude auth login`。
3. 一个本机项目目录（`cwd`），以及至少一个会话或“首次投递自动创建会话”。

卡片里的“安装 Claude Code”按钮会执行一次全局 npm 安装（用户显式点击才触发，安装完成后需重新登录）。登录是交互式浏览器授权，RabiRoute 只给出命令，不代跑。

## 配置

按依赖顺序填写：**CLI 可执行路径 → 项目目录 → 会话**，其后是权限模式与模型。

| 字段 | 含义 |
| --- | --- |
| `claudeBin` | CLI 可执行路径；留空使用 PATH / npm 全局的 `claude` |
| `claudeCwd` | 交付时 `claude` 进程的工作目录，决定会话归属（项目） |
| `claudeSessionId` | 绑定的完整会话 ID（UUID）。由扫描结果写入，不需要手填 |
| `claudeSessionName` | 用于显示，也是首次创建会话时的 `--name` |
| `claudePermissionMode` | 可选：`default`/`acceptEdits`/`plan`/`auto`/`dontAsk`/`bypassPermissions`；留空沿用 CLI 自身默认，**不会**自动放宽权限 |
| `claudeModel` | 可选：`sonnet`/`opus` 等别名或完整模型名 |

没有绑定会话时，下一条真实消息会用新生成的 UUID 创建会话；流程结束后状态里记录“最近新建会话”，卡片可一键采用为绑定。扫描、刷新、输入和保存都**不会**创建会话。

## 投递合同

```
claude -p --output-format json --resume <sessionId> [--permission-mode <mode>] [--model <model>] <prompt>
claude -p --output-format json --session-id <newUuid> [--name <name>] ... <prompt>
```

- `--resume` 与 `--session-id` 互斥：续接不新建，创建不复用。
- 返回值里的 `session_id` 必须等于预期身份，否则按“结果未知”失败并停止，不静默接受。
- 长消息（> 6000 字符）写入 `dataDir/claude-prompts/<时间>-<投递ID>.txt`，命令行只传固定取件指令，避开 Windows 命令行长度限制。
- 超时（默认 10 分钟，`agent.claudeCode.command`，可用 `RABI_CLAUDE_TIMEOUT_MS` 覆盖）会终止该次投递的进程树，不会写入成功回执。
- 同一 `deliveryId` 重放不会产生第二轮：已完成直接返回；结果未知或失败则拒绝重复执行，要求上游生成新的投递 ID。
- 同一会话的投递在进程内串行，避免同一 transcript 并发写入。

## 会话发现

只读 `~/.claude/projects/<project>/<session-id>.jsonl`（`CLAUDE_CONFIG_DIR` 可重定位根目录）。`<project>` 是工作目录把非字母数字替换成 `-` 的结果。transcript 条目格式是 Claude Code 内部格式、随版本变化，因此：

- 会话 ID 以**文件名**为准，transcript 里的 `sessionId` 仅作交叉校验；
- 显示名按 CLI 自己的标签顺序：自定义名称 → 生成标题/摘要 → 首条用户消息；
- 时间用文件修改时间；
- 每页默认 100 条（卡片一次扫描取 200 条），支持 `claudeOffset`/`claudeQuery` 分页与搜索；
- 项目列表合并 transcript 里的 `cwd` 与 `~/.claude.json` 的 `projects` 记录，只保留本机存在的目录。

## 状态与诊断

状态文件：`<route dataDir>/claude-code-state.json`（原子写入，0600 权限）。投递日志：`<route dataDir>/claude-code-deliveries.jsonl`（只记路径与结果摘要，不复制消息正文）。

字段包括：`bound`、`monitorThreadId`、`monitorThreadName`、`monitorProjectPath`、`lastSessionId`、`lastCreatedSessionId`、`notificationCount`、`lastNotificationAt`、`lastNotificationError`、`lastNotificationErrorCategory`、`lastPromptPath`、`lastStdoutPreview`、`lastStderrPreview`、`recentDeliveries`。

错误分类（都会给出可行动的中文提示）：未安装 / 未登录 / 会话不存在 / 会话 ID 非法 / 目录不可用 / 超时 / 进程被结束 / CLI 原文错误 / 返回会话与绑定不一致 / 输出无法解析。

## 已验证范围（真实命令与输出）

- `npm view @anthropic-ai/claude-code version` → `2.1.337`（stable `2.1.332`）。
- `npm pack @anthropic-ai/claude-code@2.1.337` 后解包：`bin/claude.exe` 占位 + `install.cjs` 从 `@anthropic-ai/claude-code-win32-x64` 等平台包复制原生二进制；`engines.node >= 22`。
- 官方文档 `https://code.claude.com/docs/en/cli-reference.md`、`sessions.md`、`headless.md`：`-p`、`--resume`、`--session-id`、`--output-format json`、`--permission-mode`、`--name`、`auth status`、transcript 位置与 `CLAUDE_CONFIG_DIR`。
- 仓库真实解析器校验：`agent-adapter.json` 通过 `parseAgentAdapterPackageDescriptor`；`route-config.json` 通过 `readEndpointRouteDeclarations`。
- `tsc -p tsconfig.json --noEmit`：本包 0 诊断；`vue-tsc -p ribiwebgui/tsconfig.json --noEmit`：本包 0 诊断。
- `node --import tsx --test` 本包 4 个测试文件、41 个用例全部通过（含伪造 CLI 子进程验证同会话两次投递、身份不符失败、超时终止、重复投递 ID 不重复执行）。
- 用 Manager 真实 worker 宿主执行扫描（临时目录构建 → `executeAgentAdapterCatalogWorkerTask`）：本机返回 `installed: false`、`candidates: []`、`sessionStore.root = %USERPROFILE%\.claude\projects`（空）、`desktop.installed = true`，并在 294ms 内完成。
- 该实测发现并修复了一个真实误判：`%LOCALAPPDATA%\AnthropicClaude\claude.exe`（Claude Desktop 启动器）原本会被当成 CLI 报告“已安装 1.52386.3”。现在只有回答出 `--version`/`--help` CLI 合同的可执行文件才会被确认，其余进入 `rejectedCandidates` 并给出提示。

未验证：真实 CLI 的 `--resume`/`--session-id`、Windows 长提示词真实取件、真实登录状态输出、Desktop 会话不可投递这一现场结论。

## 边界

- 不写用户级环境变量、注册表或 Claude 启动参数；不把 RabiRoute 端口写进 Claude 配置。
- 不复制、打印或持久化任何 token / cookie；read-only 扫描只读文件元数据和 `auth status` 输出。
- 不启动、不关闭、不重配 Claude 应用；安装动作只由用户显式点击触发。

更多背景见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md) 与 [插件 SDK](../../../contracts/plugin-sdk/README.md)。
