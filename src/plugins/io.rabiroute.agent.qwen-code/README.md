简体中文 | [English](./README_en.md)

# Qwen Code

「Agent 服务 → 用量统计」使用助手消息里的用量和单独记录的子 Agent 请求，自动去掉主请求在遥测日志中的副本。依次读取 `QWEN_RUNTIME_DIR`、`QWEN_HOME` 或默认的 `~/.qwen`。

本包拥有此 Agent 的配置卡片、扫描和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成，保留原会话与外部执行 owner。能力及成熟度由包内 `agent-adapter.json` 声明。

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。无需额外的 `web.mjs` 转发文件。

## 定位

RabiRoute 把聊天消息交给本机 **Qwen Code**（阿里通义开源终端 Agent，npm 包 `@qwen-code/qwen-code`，命令 `qwen`）的指定会话处理，并把「安装 / 认证 / 项目 / 会话 / 诊断」状态显示在 RibiWebGUI 的 Agent 路由卡片里。

成熟度：**实验（experimental）**。CLI 参数、会话目录、认证判定、输出解析和失败分类已按官方源码与 0.29.7 实测实现，并有单元测试；但本机**没有安装 Qwen Code、也没有可用账号或 API Key**，因此「安装 → 登录 → 两次真实投递复用同一会话」尚未端到端验证。在完成之前不要把它当作默认稳定方案，也不要把它当作「Gemini CLI 已验证可用」的证据。

## 与 Gemini CLI 的关系（请先读）

Qwen Code 是 **Gemini CLI 的 fork**，所以两者共享 `--output-format json`、`-r/--resume`、`--session-id`、`--approval-mode`、`.cmd` shim、按项目目录分组的会话等骨架。但它们的**合同已经分叉**，配置不能互换，本包也不复用 `io.rabiroute.agent.gemini-cli` 的任何实现：

| 维度 | Gemini CLI | Qwen Code（0.29.7） |
| --- | --- | --- |
| npm 包 / 可执行名 | `@google/gemini-cli` / `gemini` | `@qwen-code/qwen-code` / `qwen` |
| 包内入口 | `bundle/gemini.js` | `cli-entry.js`（包根） |
| Node 要求 | ≥ 20 | **≥ 22** |
| 认证方式 | Google 账号 OAuth、`GEMINI_API_KEY`、Vertex AI、Cloud Assist | Qwen 账号 OAuth/订阅、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`、Vertex AI |
| `--auth-type` | 无 | 有，取值 `openai`/`openai-responses`/`anthropic`/`qwen-oauth`/`qwen-subscription`/`gemini`/`vertex-ai` |
| 全局目录 | `~/.gemini`（无覆盖开关） | `~/.qwen`，可用 **`QWEN_HOME`** 覆盖；运行时输出另可用 `QWEN_RUNTIME_DIR` 覆盖 |
| 会话目录 | `~/.gemini/tmp/<slug>/chats/` | `~/.qwen/projects/<sanitizeCwd>/chats/`（旧注释里的 `tmp/<hash>/chats` 也读） |
| 会话文件名 | `session-<时间>-<前8位>.jsonl` | `<sessionId>.jsonl`（**文件名即会话 ID**） |
| 会话标题 | 取首条用户消息 | 首条 prompt，另有 `<sessionId>.title.json`（`source: manual/auto/prompt`） |
| 会话列表命令 | `--list-sessions`（需认证） | `qwen sessions list [--json] [--limit]`（空环境不认证也能返回） |
| 审批模式取值 | `default`/`auto_edit`/`yolo`/`plan`（**下划线**） | `plan`/`default`/`auto-edit`/`auto`/`yolo`（**连字符**，另有 `auto`） |
| 正文参数 | `-p/--prompt` | `-p/--prompt` 仍可用但**已标 deprecated**，推荐位置参数 |
| 正文传参实测 | 位置参数与 `--prompt` 均可用 | **只传位置参数时，`--auth-type openai` 路径会丢正文**（见下） |
| 失败表达 | exit 41/42/52 + JSON `error.code` | **一律 exit 1**；错误在 `result` 帧的 `is_error` + `error.message`，**没有 error.code** |
| `--resume` 失败 | 纯文本 + exit 1 | 纯文本 `No saved session found with ID …` + exit 1 |
| 预算/超时 | 无 `--max-wall-time` | 有 `--max-wall-time`，超限以 **exit 55** 结束 |
| headless JSON 形态 | 单个对象 `{session_id, response, error}` | **JSON 帧数组**：`system/init` → `assistant` → 结果 `result` |

结论：**不要把 Gemini CLI 的配置、会话目录或错误码照搬到 Qwen Code**。本包的探测、解析和失败分类都按上表右侧实现。

## 官方的真实合同（实现依据）

| 事实 | 官方来源 |
| --- | --- |
| npm 包 `@qwen-code/qwen-code`，可执行名 `qwen`，`bin: {"qwen": "cli-entry.js"}`，Node.js ≥ 22 | npm registry `@qwen-code/qwen-code@0.29.7`；[安装文档](https://qwenlm.github.io/qwen-code-docs/en/users/overview/) |
| headless：`-p/--prompt`（deprecated）、`-o/--output-format text\|json\|stream-json`、`--input-format` | [Headless Mode](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)、`packages/cli/src/config/parse-arguments.ts` |
| 续投：`-r/--resume <id>`、`-c/--continue`、`--session-id <uuid>`、`--fork-session`；四者互斥 | 同上；`check()` 中的互斥校验 |
| `--session-id` 必须是合法 UUID | `packages/cli/src/config/session-id.ts` |
| 审批：`--approval-mode plan\|default\|auto-edit\|auto\|yolo`；`--yolo` 与 `--approval-mode` 互斥 | `parse-arguments.ts` 的 `check()` |
| 认证类型与对应环境变量 | `packages/cli/src/config/auth.ts`（`OPENAI_API_KEY`/`ANTHROPIC_API_KEY`/`GEMINI_API_KEY`/`GOOGLE_API_KEY`） |
| 全局目录 `~/.qwen`，`QWEN_HOME` 覆盖；运行时目录 `QWEN_RUNTIME_DIR` 覆盖 | `packages/core/src/config/storage.ts`（`getGlobalQwenDir`/`getRuntimeBaseDir`） |
| 会话路径 `<runtimeBaseDir>/projects/<sanitized-cwd>/chats/<sessionId>.jsonl` | `packages/core/src/services/sessionService.ts`（`getChatsDir`/`getChatFilePath`） |
| 会话标题 sidecar `<sessionId>.title.json`（`displayName`/`source`/`updatedAt`） | `packages/core/src/services/session-title-sidecar.ts` |
| 项目目录名 = 小写 + 非字母数字转 `-` | `packages/core/src/utils/paths.ts`（`sanitizeCwd`） |
| `qwen sessions list [--json] [--limit]` | `packages/cli/src/commands/sessions/list.ts` |

### 本机实测的补充事实（0.29.7，Windows，私有临时目录，未登录真实账号）

用官方 tarball + `npm pack` 解压到 `%TEMP%`、并把 `QWEN_HOME` 指到临时目录后实测（未全局安装、未写用户级配置）：

- `--version` → `0.29.7`；`--help` 确认上表全部参数存在。
- **`--session-id <uuid>` 会被采纳并原样回显**在 `session_id`，因此首投与续投都能确定性核对会话身份。
- `--resume <不存在的 ID>` → 纯文本 `No saved session found with ID … Run \`qwen --resume\` without an ID to choose from existing sessions.`，退出码 **1**。
- 未认证时 `--output-format json` 输出 **JSON 帧数组**，结果是 `{"type":"result","subtype":"error_during_execution","is_error":true,"error":{"message":"No auth type is selected. Please configure an auth type…"}}`，退出码 **1**，**没有 `error.code`**。
- 传 `--auth-type openai --openai-api-key … --prompt "…"` 时进入真实 API 调用并失败（说明参数链正确）；但**同一组参数改用位置参数传正文时**，CLI 报 `No input provided via stdin. Input can be provided by piping data into gemini or using the --prompt option.` 并退出 1。因此本包固定用 `--prompt`。
- `qwen sessions list --json` 在空的 `QWEN_HOME` 下返回空列表并 exit 0（不需要认证）；用人工构造的会话文件未被它识别，所以本包扫描**不依赖该子命令**，而是直接读文件合同。
- `~/.qwen/projects/<sanitized-cwd>/chats` 与 `~/.qwen/tmp/<project-hash>/chats` 两种布局都会读取（源码注释与代码里都出现过）。

## 投递路径

单条真实消息只有一条执行路径：启动一次官方 CLI 的 headless 运行。不启动 `qwen serve` 守护进程，也不占用它的端口，因此不存在第二个 owner。

```text
已绑定 qwenSessionId → qwen --prompt <消息> --output-format json --approval-mode=yolo --resume <uuid>
未绑定              → qwen --prompt <消息> --output-format json --approval-mode=yolo --session-id <Rabi 生成的新 UUID>
```

- 会话身份是完整 UUID；`--session-id` 非法时在启动前就失败（因为 CLI 只接受 UUID），不会启动一次注定失败的运行。
- 未绑定时 Rabi 生成 UUID 作为 `--session-id`，首投后把该 ID 写入运行时状态；卡片显示「回填会话 ID」，用户点击后写入路由并保存，后续投递直接 `--resume`。
- 同时校验 CLI 回显的 `session_id`：与请求 ID 不一致时按会话串线失败处理，不写成成功回执。
- Windows 上优先用 `node <…>/@qwen-code/qwen-code/cli-entry.js` 启动，避免 `.cmd` 的引号与转义问题；只有落到 `.cmd` 时才用固定取件指令，原文保存在本次投递的私有 UTF-8 提示词文件中，路径只通过 `RABIROUTE_QWEN_PROMPT_FILE` 传给该子进程。
- 单条消息超过 2000 字符时写入私有提示词文件，让 CLI 自己读取，避免 Windows 命令行长度限制。
- 超时会终止该次投递的进程树，并在原进程 `close` 之后才释放；信号、启动失败和超时都不会写成成功回执。

## 配置

| 路由字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `qwenSessionId` | `QWEN_CODE_SESSION_ID` | 完整会话 UUID；留空表示首投由 Rabi 生成 |
| `qwenSessionName` | `QWEN_CODE_SESSION_NAME` | 仅显示与无 ID 查找 |
| `qwenCwd` | `QWEN_CODE_CWD` | 本轮执行目录，也是 `--resume` 命中的项目空间 |
| `qwenCliBin` | `QWEN_CODE_BIN` | 自定义入口路径；留空自动探测 |
| `qwenModel` | `QWEN_CODE_MODEL` | `--model`，例如 `qwen3-coder-plus` |
| `qwenApprovalMode` | `QWEN_CODE_APPROVAL_MODE` | 留空时沿用 Qwen Code 自身的审批配置；显式填写时覆盖本次调用 |
| `qwenTimeoutMs` | `QWEN_CODE_TIMEOUT_MS` | 默认 10 分钟 |

认证不在 Rabi 里保存：卡片只显示状态。需要环境变量认证时，在运行 Rabi 的环境里设置 `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` 之一；Qwen 账号登录则先在本机终端运行一次 `qwen` 并使用 `/auth`。

安装按钮执行一次 `npm install -g @qwen-code/qwen-code`（用户显式点击才触发，超时 180 秒）。官方还提供独立安装脚本（Windows：`irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex`），本包只在卡片里说明，不会替用户执行。

## 诊断

卡片显示：CLI 是否安装、认证方式与消息、会话根目录、最后一次成功时间、当前绑定会话及其状态（`bound`/`archived`/`absent`/`invalid`）、最近回复摘要、入口来源和状态文件路径。

失败按类别返回可行动提示：未安装、认证、输入、配置、工作目录、取消、超时、会话不存在、会话记录被关闭、模型轮次、结果无法解析。

运行时状态的键是 `qwenCode`；提示词与输出记录写入当前 route 的 `dataDir`（`qwen-prompts/`、`qwen-output.jsonl`）。

## 已知缺口

- 本机未安装 Qwen Code（`Get-Command qwen` 无命中、`%APPDATA%\npm\qwen.cmd` 不存在、`~/.qwen` 不存在），也没有可用账号或 API Key，因此**没有真实投递证据**，成熟度保持 `experimental`。
- 未验证「带真实凭据时两次连续投递复用同一会话」：这需要一次真实登录或有效 Key，属于用户账号动作，不在本包范围内。
- 「位置参数在 `--auth-type openai` 下丢正文」只在 0.29.7 的未认证路径观察到；上游修复后本包的 `--prompt` 方案仍然有效，但需要重新实测。
- 共享层的 `src/shared/agentAdapterManifests.generated.ts` 需要在包落地后重新生成（`node scripts/generate-agent-plugin-metadata.mjs`），否则运行时兼容清单里还没有 `qwenCode`。
- 认证过期后的自动重新登录不在本包范围内（官方登录需要交互式 `/auth`）。
- `qwen serve` 守护进程、IM 频道、桌面应用都不在本包范围内：它们会成为第二个 owner，本包只适配 CLI 自己的 headless 运行。

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../plugins/contracts/plugin-sdk/README.md)。
