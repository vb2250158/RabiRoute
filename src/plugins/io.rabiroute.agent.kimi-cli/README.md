简体中文 | [English](./README_en.md)

# Kimi Code CLI

本包拥有此 Agent 的配置卡片、扫描和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成，保留原会话与外部执行 owner。能力及成熟度由包内 `agent-adapter.json` 声明。

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。

## 定位

RabiRoute 把聊天消息交给本机 **Kimi Code CLI**（月之暗面 / Moonshot AI 的终端 Agent）的指定会话处理，并把「安装 / 认证 / 项目 / 会话 / 诊断」状态显示在 RibiWebGUI 的 Agent 路由卡片里。

成熟度：**实验（experimental）**。真实投递参数、会话续接、扫描和失败分类已按官方合同实现并有单元测试，但本机**未安装** Kimi Code CLI，也没有完成「安装 → 登录 → 两次真实投递复用同一会话」的端到端验证；在完成之前不要把它当作默认稳定方案。

「Agent 会话」通过官方 `kimi acp` 列出原生会话、读取指定会话重放的聊天记录，并向同一会话发送文本。续发优先使用原端声明的 `session/resume`，用原生 `session/prompt` 回执确认该次发送。CLI 未提供会话接口或需要登录时，页面显示原端状态。 [Kimi Code ACP 文档](https://www.kimi.com/code/docs/kimi-code-cli/reference/kimi-acp.html)

## 先区分两个产品

| 产品 | 仓库 | 数据目录 | 本包 |
| --- | --- | --- | --- |
| **Kimi Code CLI**（现役） | `MoonshotAI/kimi-code`（TypeScript，单二进制 + npm） | `~/.kimi-code`（或 `KIMI_CODE_HOME`） | 本包适配它 |
| kimi-cli（旧版 Python，已归档） | `MoonshotAI/kimi-cli`（README 标注 Archived，指向新仓库） | `~/.kimi` | **不读取**；只在扫描时提示用 `kimi migrate` 迁移 |

`~/.kimi` 里出现的旧数据不代表 Kimi Code CLI 已安装或已登录；本包不会把旧版会话当作可续投会话。

## 官方的真实合同（实现依据）

| 事实 | 官方来源 |
| --- | --- |
| npm 包 `@moonshot-ai/kimi-code`，可执行名 `kimi`，Node.js ≥ 22.19.0，`bin: {"kimi": "dist/main.mjs"}`（npm registry 实测 2.9.1） | [Getting Started](https://moonshotai.github.io/kimi-code/zh/guides/getting-started)、npm registry |
| 官方安装脚本：`irm https://code.kimi.com/kimi-code/install.ps1 \| iex`（Windows）/ `curl -fsSL https://code.kimi.com/kimi-code/install.sh \| bash`；装到 `%USERPROFILE%\.kimi-code\bin\kimi.exe` 并加入用户 PATH；Windows 首次启动需要 Git for Windows（`KIMI_SHELL_PATH` 可覆盖 bash.exe 路径） | [README](https://github.com/MoonshotAI/kimi-code#readme)、[Getting Started](https://moonshotai.github.io/kimi-code/zh/guides/getting-started) |
| headless：`-p/--prompt`，`--output-format text\|stream-json`（默认 `text`，仅可与 `--prompt` 组合），`-m/--model` | [kimi 命令](https://moonshotai.github.io/kimi-code/zh/reference/kimi-command) |
| `-p` 模式固定 `auto` 权限，**`--prompt` 不能与 `--yolo`/`--auto`/`--plan` 组合**；`--yolo` 与 `--auto` 互斥 | 同上「flag 冲突规则」 |
| 续投：`-S/--session [id]` 按完整 ID 恢复；`-c/--continue` 恢复当前目录最近的会话；隐藏别名 `-r/--resume`；`--session` 与 `--continue` 互斥 | 同上；`.env` 之外的 `resolveNativeSession`（`apps/kimi-code/src/cli/v2/run-v2-print.ts`） |
| 退出码：`0` 成功、`1` 参数/鉴权/执行错误、`4` 会话正被另一个进程占用 | 同上「退出码」 |
| 会话存储：`$KIMI_CODE_HOME/sessions/<workspaceId>/<sessionId>/state.json`（`title`、`lastPrompt`、`cwd`、`createdAt`、`updatedAt`、`archived`），`session_index.jsonl` 记录 `sessionId`/`sessionDir`/`workDir`/`projectRoot` | [会话与上下文](https://moonshotai.github.io/kimi-code/zh/guides/sessions)、[数据路径](https://moonshotai.github.io/kimi-code/zh/configuration/data-locations)、`sessionIndexSource.ts`/`sessionIndex.ts` |
| 鉴权：`kimi login`（RFC 8628 设备码）或 TUI `/login`（Kimi Code OAuth 或平台 API Key）；凭据写 `$KIMI_CODE_HOME/credentials/*.json` | 同上与 [环境变量](https://moonshotai.github.io/kimi-code/zh/configuration/env-vars) |
| **`KIMI_API_KEY` 等密钥不会从 shell 环境变量自动读取**，必须写进 `config.toml` 的 `[providers.<name>.env]`，或配置 `api_key_env` 指定变量名 | [环境变量](https://moonshotai.github.io/kimi-code/zh/configuration/env-vars) |
| `kimi web` 提供本地 REST + WebSocket + web UI（默认 58627，bearer token 在 `~/.kimi-code/server.token`，`/api/v1/kap.md`、`/openapi.json`、`/asyncapi.json`） | [kimi 命令 · kimi web](https://moonshotai.github.io/kimi-code/zh/reference/kimi-command) |

### `stream-json` 的事件形状（源码实测）

`apps/kimi-code/src/cli/prompt-render.ts` 定义每行一个 JSON 对象：

```text
{"role":"meta","type":"system.version","version":"2.9.1"}
{"role":"assistant","content":"…"}                       // 可能带 tool_calls
{"role":"tool","tool_call_id":"…","content":"…"}
{"role":"meta","type":"turn.step.retrying",…}
{"role":"meta","type":"session.resume_hint","session_id":"…","command":"kimi -r …"}
{"type":"error","code":"…","message":"…"}                // 会话被占用等
```

本包据此只取「最后一条没有 `tool_calls` 的 assistant 文本」作为回复，并把 `session.resume_hint.session_id` 与请求的会话 ID 核对。`text` 模式下正文写 stdout、`To resume this session: kimi -r <id>` 写 stderr，本包从 stderr 兜底取会话 ID。

## 为什么按 CLI headless 实现，而不是 `kimi web`

官方确实有本地服务合同，但：

1. `kimi web` 是**前台**命令，由用户在自己的终端启动；按 RabiRoute 的所有权约定，外部 Agent 服务拥有自己的生命周期，适配器不能替它启动或接管端口。
2. 服务模式需要管理 bearer token（`~/.kimi-code/server.token` 或 `--json` 一次性内存 token），还要处理 `KIMI_CODE_PASSWORD`、`--dangerous-bypass-auth` 等鉴权开关；这些都不是本包能替用户决定的配置。
3. 本批同源适配器（gemini-cli / qwen-code）均为 CLI headless 形态，共用同一套扫描/投递/诊断模型，便于统一验收。

因此本包**只实现 CLI headless 一条真实执行路径**，并在卡片/README 记录服务模式合同存在但未采用。若后续需要服务型适配器（WebSocket 事件流、断线重连、多会话并发），应作为独立包按该服务合同单独验收，而不是在本包内做模式切换。

## 投递路径

单条真实消息只有一条执行路径：启动一次官方 CLI 的 print 运行。

```text
已绑定 kimiSessionId → kimi --output-format stream-json [--model <m>] --session <id> --prompt <消息>
未绑定              → kimi --output-format stream-json [--model <m>] --prompt <消息>   （同一次运行创建新会话）
```

- 会话身份是完整 `sessionId`；`state.json` 的 `title`/`lastPrompt` 只用于展示。
- **不会**使用 `--continue`：它在没有会话时会静默新建会话，违反「已绑定就走同一会话」。
- **`-p` 不叠加 `--yolo`/`--auto`/`--plan`**：官方拒绝该组合，print 模式本身已是 `auto` 权限。
- 未绑定时首投创建会话，CLI 通过 `session.resume_hint` 返回 ID；本包把该 ID 写入运行时状态，卡片显示「回填会话 ID」，用户点击后写入路由并保存，后续投递直接 `--session`。
- Windows 上优先用 `node <…>/@moonshot-ai/kimi-code/dist/main.mjs` 启动，避免 `.cmd` 的 cmd 引号与转义问题；落到 `.cmd` 时才用固定取件指令，原文保存在本次投递的私有 UTF-8 提示词文件中，路径只通过 `RABIROUTE_KIMI_PROMPT_FILE` 传给该子进程。
- 单条消息超过 2000 字符时写入私有提示词文件，让 CLI 自己读取，避免 Windows 命令行长度限制。
- 超时会终止该次投递的进程树，并在原进程 `close` 之后才释放；信号、启动失败和超时都不会写成成功回执。

### fail-closed：绑定与会话不一致时直接失败

`planKimiDelivery` 在启动任何进程之前检查绑定，命中即抛错并给出可行动说明：

| 情况 | 结果 |
| --- | --- |
| 会话 ID 非法（含空白、路径穿越等） | 失败，要求重新扫描/重新选择；不新建 |
| 会话 ID 合法但 `sessions/` 下不存在 | 失败，说明可能已被清理或属于另一个 `KIMI_CODE_HOME`；不新建 |
| 已绑定会话但没有工作目录 | 失败，要求填写项目目录；不猜目录、不新建 |
| CLI 返回的会话 ID 与请求的不一致 | 失败，说明无法保证续投同一会话 |

`sessions/` 目录本身不存在（还没跑过 CLI）时不做预检，把判断交给运行时，避免在未安装状态下给出误导性的「会话不存在」。

## 配置

| 路由字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `kimiSessionId` | `KIMI_CLI_SESSION_ID` | 完整会话 ID；留空表示下一条消息新建会话 |
| `kimiSessionName` | `KIMI_CLI_SESSION_NAME` | 仅显示与无 ID 查找 |
| `kimiCwd` | `KIMI_CLI_CWD` | 本轮执行目录，也是 `--session` 命中的会话空间 |
| `kimiCliBin` | `KIMI_CLI_BIN` | 自定义入口路径；留空自动探测（原生 `bin/kimi.exe`、npm `dist/main.mjs`、PATH shim） |
| `kimiModel` | `KIMI_CLI_MODEL` | `-m`；留空使用 `config.toml` 的 `default_model` |
| `kimiTimeoutMs` | `KIMI_CLI_TIMEOUT_MS` | 默认 10 分钟 |

认证不在 Rabi 里保存：卡片只显示状态。需要登录时在终端运行 `kimi login`（设备码）或在 CLI 里 `/login`；用 API Key 时必须写入 `~/.kimi-code/config.toml` 的 `[providers.<name>]` 段（或配置 `api_key_env` 指向一个已设置的环境变量）。

安装按钮执行一次 `npm install -g @moonshot-ai/kimi-code`（用户显式点击才触发，超时 240 秒）。官方脚本安装更轻（无需 Node.js），卡片同时给出脚本命令；本包不脚本化登录，也不会自动改写 `PATH` 或用户配置。

## 扫描与数据来源

扫描只读以下位置，绝不创建会话、启动 prompt 或写配置：

- 可执行入口：`$KIMI_INSTALL_DIR/bin/kimi(.exe)`、`%APPDATA%\npm\node_modules\@moonshot-ai\kimi-code\dist\main.mjs`、`%APPDATA%\npm\kimi.cmd`、PATH 上的 `kimi`
- 认证：`credentials/*.json`（只看存在性）、`config.toml` 的 `default_model` 与 `[providers.*]`（`api_key` / `api_key_env` 已设置）
- 会话：`sessions/<workspaceId>/<sessionId>/state.json`，`session_index.jsonl` 仅补工作目录
- 数据完整性：`config.toml`、`tui.toml`、`sessions`、`credentials` 等条目是否存在（用于说明「残留目录」）

返回 `installed`、`installCandidates`、`auth`、`projects`、`sessions`（完整 opaque id + 名称 + `updatedAt` + `projectPath` + 归档状态）、`warnings`，以及 `binPath` / `statePath`。

## 诊断

卡片显示：CLI 是否安装、认证方式与只读事实、`default_model` 是否存在、最后一次成功时间、当前绑定会话、最近回复摘要、入口来源和数据目录。

失败按类别返回可行动提示：未安装、认证、配置（含 Git Bash）、模型未配置、输入参数、会话不存在、**会话被占用（退出码 4）**、工作目录不一致、超时、轮次失败、输出无法解析。

运行时状态的键是 `kimiCli`；提示词与输出记录写入当前 route 的 `dataDir`（`kimi-prompts/`、`kimi-output.jsonl`）。

## 已知缺口

- 本机未安装 Kimi Code CLI（`Get-Command kimi` 无命中，`~/.kimi-code` 不存在），因此**没有真实投递证据**，成熟度保持 `experimental`。
- 未验证「带真实凭据时两次连续投递复用同一会话」：这需要一次真实登录（设备码或 API Key），属于用户账号动作，不在本包范围内。
- 未验证 Windows 上 npm `.cmd` shim 分支的实机投递（该分支只在探测不到 `dist/main.mjs` 时触发）。
- 未实现 `kimi web` 服务型合同与 `kimi acp`（见上文「为什么按 CLI headless 实现」）。
- 计划模式（`--plan`）在 print 模式下无法批准，本包不启用它。
- 认证过期后的自动重新登录不在本包范围内（官方登录需要浏览器/设备码交互）。

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。
