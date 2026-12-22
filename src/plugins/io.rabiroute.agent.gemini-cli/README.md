简体中文 | [English](./README_en.md)

# Gemini CLI

「Agent 服务 → 用量统计」读取本机 `~/.gemini/tmp/<project>/chats` 中 JSON 和 JSONL 消息的实际用量。相同消息 ID 在同一会话内计算一次。工具提示计入输入，思考计入输出。

本包拥有此 Agent 的配置卡片、扫描和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成，保留原会话与外部执行 owner。能力及成熟度由包内 `agent-adapter.json` 声明。

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。无需额外的 `web.mjs` 转发文件。

## 定位

RabiRoute 把聊天消息交给本机 **Google Gemini CLI** 的指定会话处理，并把「安装 / 认证 / 项目 / 会话 / 诊断」状态显示在 RibiWebGUI 的 Agent 路由卡片里。

成熟度：**实验（experimental）**。真实投递路径、参数和扫描已按官方合同实现并有单元测试，但本机尚未完成「安装 → 登录 → 两次真实投递复用同一会话」的端到端验证；在完成之前不要把它当作默认稳定方案。

## `~/.gemini` 的归属

Windows 上 `%USERPROFILE%\.gemini` 是**多个 Google 产品共用**的父目录：

| 子目录 | 归属 | 本包是否读取 |
| --- | --- | --- |
| `antigravity/` | Antigravity Desktop（已由 `io.rabiroute.agent.antigravity` 适配） | 否 |
| `antigravity-cli/` | Antigravity CLI（已由 `io.rabiroute.agent.antigravity-cli` 适配） | 否 |
| `config/` | Antigravity 的共享配置（含 `config/projects/*.json`、`rabi-antigravity-context` 插件设置） | 否 |
| `projects.json` | Gemini CLI 的项目注册表（绝对路径 → 短 slug） | 是 |
| `tmp/<slug>/chats/*.jsonl` | Gemini CLI 的会话记录 | 是 |
| `tmp/<slug>/.project_root` | Gemini CLI 写在项目临时目录里的归属标记 | 是 |
| `settings.json` | Gemini CLI 的用户设置 | 是（只读认证方式） |
| `oauth_creds.json` / `google_accounts.json` | Gemini CLI 的 Google 账号登录缓存 | 是（只读存在性） |

因此：`~/.gemini` 里出现 Antigravity 数据**不代表** Gemini CLI 已安装。扫描只读上表中「是」的路径，并在只有 Antigravity 数据时返回明确提示，不会把 Antigravity 的会话或项目当作 Gemini CLI 的。

## 官方的真实合同（实现依据）

| 事实 | 官方来源 |
| --- | --- |
| npm 包 `@google/gemini-cli`，可执行名 `gemini`，Node.js ≥ 20 | [installation.mdx](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/installation.mdx)、npm registry `bin: {"gemini": "bundle/gemini.js"}` |
| headless：`-p/--prompt`，`--output-format text\|json\|stream-json` | [headless.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md)、[cli-reference.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md) |
| 会话存储在 `~/.gemini/tmp/<project>/chats/`，身份是记录里的完整 `sessionId` | [session-management.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/session-management.md) |
| 续投：`--resume <完整会话 ID>`；新建并指定 ID：`--session-id <uuid>`；三者 `--resume`/`--session-id`/`--session-file` 互斥 | `docs/cli/cli-reference.md` 与 `packages/cli/src/gemini.tsx` 的 `resolveSessionId` |
| `--yolo` 已废弃，改用 `--approval-mode=yolo`（另有 `default`/`auto_edit`/`plan`） | `docs/cli/cli-reference.md` |
| `--skip-trust` 跳过工作区信任检查 | `docs/cli/cli-reference.md` |
| 认证：Google 账号 OAuth（本地缓存）、`GEMINI_API_KEY`（AI Studio）、Vertex AI（`GOOGLE_CLOUD_PROJECT` + 凭据）、Cloud Assist | [authentication.mdx](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.mdx) |
| headless 会复用已缓存的凭据；没有缓存时必须用环境变量认证 | authentication.mdx 的 "Running in headless mode" |
| 退出码：0 成功、41 认证失败、42 输入错误、52 配置错误、130 取消 | `packages/core/src/utils/exitCodes.ts`（`docs/cli/headless.md` 列的是另一组，以源码为准） |
| 默认 30 天清理会话，`general.sessionRetention` 可配 | session-management.md |

### 本机实测的补充事实（0.73.0，Windows）

用官方 npm 包在私有临时目录验证，未登录真实账号：

- `--version` → `0.73.0`；`--help` 确认 `-r/--resume`、`--session-id`、`--session-file`、`--list-sessions`、`-o/--output-format`（`text|json|stream-json`）、`--approval-mode`、`--skip-trust` 均存在。
- **`--output-format json` 的输出含 `session_id`**：`--session-id <uuid>` 会被采纳并原样回显，因此首投与续投都能确定性地核对会话身份。
- **认证失败时进程退出码是 0，错误写在 JSON 里**：`{"session_id":"…","error":{"type":"Error","message":"Please set an Auth method …","code":41}}`。只看退出码会把失败当成功，本包因此优先读 `error.code`。
- `--resume <不存在的会话>` 不返回 JSON，而是纯文本 `Error resuming session: No previous sessions found for this project.`，退出码 **1**，不是 42。
- `--list-sessions` 需要认证（未登录直接 exit 41），因此扫描不调它，直接读 `~/.gemini` 的文件合同。
- `~/.gemini/projects.json` 的 key 是**小写反斜杠**绝对路径（如 `"d:\\work\\sample"` → `"rabiroute"`）；`.project_root` 内容同样是该小写路径。本包按规范化后比较，两种分隔符都能匹配。

## 投递路径

单条真实消息只有一条执行路径：启动一次官方 CLI 的 headless 运行。

```text
已绑定 geminiSessionId → gemini --resume <id> --prompt <消息> --output-format json --approval-mode=yolo --skip-trust
未绑定              → gemini --session-id <Rabi 生成的新 UUID> --prompt <消息> …（同一次运行）
```

- 会话身份是完整 `sessionId`；文件名（`session-<时间>-<前8位>.jsonl`）和显示名只用于展示。
- 未绑定时 Rabi 生成 UUID 作为 `--session-id`，首投后把该 ID 写入运行时状态；卡片显示「回填会话 ID」，用户点击后写入路由并保存，后续投递直接 `--resume`。
- Windows 上优先用 `node <…>/@google/gemini-cli/bundle/gemini.js` 启动，避免 `.cmd` 的 cmd 引号与转义问题；只有落到 `.cmd` 时才用固定取件指令，原文保存在本次投递的私有 UTF-8 提示词文件中，路径只通过 `RABIROUTE_GEMINI_PROMPT_FILE` 传给该子进程。
- 单条消息超过 2000 字符时写入私有提示词文件，让 CLI 自己读取，避免 Windows 命令行长度限制。
- 超时会终止该次投递的进程树，并在原进程 `close` 之后才释放；信号、启动失败和超时都不会写成成功回执。

`~/.gemini/settings.json` 中 `security.auth.enforcedType` 若与运行环境不符，CLI 会以 41 退出；此时卡片显示认证类错误，不改写用户配置。

## 配置

| 路由字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `geminiSessionId` | `GEMINI_CLI_SESSION_ID` | 完整会话 ID；留空表示首投由 Rabi 生成 |
| `geminiSessionName` | `GEMINI_CLI_SESSION_NAME` | 仅显示与无 ID 查找 |
| `geminiCwd` | `GEMINI_CLI_CWD` | 本轮执行目录，也是 `--resume` 命中的项目空间 |
| `geminiCliBin` | `GEMINI_CLI_BIN` | 自定义入口路径；留空自动探测 |
| `geminiModel` | `GEMINI_CLI_MODEL` | `--model`，可填 `pro`/`flash`/`flash-lite` |
| `geminiApprovalMode` | `GEMINI_CLI_APPROVAL_MODE` | 默认 `yolo`；无人值守投递需要它 |
| `geminiTimeoutMs` | `GEMINI_CLI_TIMEOUT_MS` | 默认 10 分钟 |

认证不在 Rabi 里保存：卡片只显示状态。需要环境变量认证时，在运行 Rabi 的环境里设置 `GEMINI_API_KEY`，或先在本机终端运行一次 `gemini` 完成 Google 账号登录。

安装按钮执行一次 `npm install -g @google/gemini-cli`（用户显式点击才触发，超时 180 秒）。Gemini CLI 的登录由它自己打开浏览器，本包不脚本化登录过程。

## 诊断

卡片显示：CLI 是否安装、认证方式与消息、Antigravity 数据是否被忽略、最后一次成功时间、当前绑定会话、最近回复摘要、入口来源和状态文件路径。

失败按类别返回可行动提示：未安装、认证、输入、配置、取消、超时、会话、模型轮次、结果无法解析。

运行时状态的键是 `geminiCli`；提示词与输出记录写入当前 route 的 `dataDir`（`gemini-prompts/`、`gemini-output.jsonl`）。

## 已知缺口

- 本机未安装 Gemini CLI（`Get-Command gemini` 无命中，`%APPDATA%\npm\gemini.cmd` 不存在），也没有可用的 Google 账号或 `GEMINI_API_KEY`，因此**没有真实投递证据**，成熟度保持 `experimental`。
- 未验证「带真实凭据时两次连续投递复用同一会话文件」：这需要一次真实登录，属于用户账号动作，不在本包范围内。
- 认证过期后的自动重新登录不在本包范围内（官方登录需要浏览器交互）。
- `~/.gemini` 已被 Antigravity 共用，本机只有 Antigravity 数据；扫描会明确指出这一点，但无法替代 Gemini CLI 自身的安装与登录。

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。

读取会话列表和历史时异步扫描本机 Gemini CLI 记录。每批最多读取四份会话，保留项目目录和时间顺序，排除身份冲突的记录。取消请求后停止新一批读取。发送前仍在当前工作区核对会话。
