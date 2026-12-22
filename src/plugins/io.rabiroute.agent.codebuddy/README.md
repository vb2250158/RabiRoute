简体中文 | [English](./README_en.md)

# CodeBuddy（腾讯 AI 编程 Agent）

在「Agent 服务 → Agent 会话」可以分批查看原生消息，向选定会话发送文字。这里按完整 ID 续接，找不到目标时会停止。只有原会话中新增的完整用户消息匹配本次正文时，Rabi 才确认已受理。

本包把 RabiRoute 的消息投递给本机 **腾讯 CodeBuddy CLI**（npm 包 `@tencent-ai/codebuddy-code`，命令 `codebuddy`）的指定会话，并在 RibiWebGUI「Agent 路由」展示安装、登录、项目、会话与诊断状态。

本包拥有该 Agent 的配置卡片、扫描、绑定与投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理的投递沿原子进程完成。

## 不要和 WorkBuddy 混淆

| 项目 | 本包（CodeBuddy） | 同仓库的 WorkBuddy 包 |
| --- | --- | --- |
| 产品 | 腾讯 AI 编程 Agent：CLI `codebuddy` + IDE 扩展 | 腾讯 AI 办公工作台：桌面应用 + HTTP session gateway |
| 数据目录 | `~/.codebuddy`（可用 `RABI_CODEBUDDY_HOME` / `CODEBUDDY_CONFIG_DIR` 覆盖） | `~/.workbuddy`（`CODEBUDDY_CONFIG_DIR` 只是历史兼容别名） |
| 投递方式 | 本地 CLI 进程 + `--resume <原生会话 ID>` | 原桌面任务 owner 的本地网关 |

两个包互不读写对方的配置。`workbuddyHome.ts` 里出现 `CODEBUDDY_CONFIG_DIR` 只是共用 home 解析的兼容别名，不构成本包的投递能力。

## 用户可观察合同

- 消息出现在：本机 CodeBuddy 的同一个原生会话里（`~/.codebuddy/projects/<workspace>/<sessionId>.jsonl`），并在 CodeBuddy 的 `/resume` 列表中以同一会话继续。
- 谁执行：本机 CodeBuddy CLI 的子进程，报告 `--output-format stream-json`，使用该会话自己的模型、工具与权限设置。
- 何时可见：进程结束后即可见；适配器在同一次投递里读取原生记录确认已经落盘。
- 结果从哪里回来：原生记录里跟随该用户消息的 assistant 记录（文本或原生错误原文）。
- 缺席时：未安装 CodeBuddy CLI 时 Manager 正常启动并显示「未安装」；CodeBuddy 未登录时投递返回可行动的 401 诊断，不重试。
- 新建与续投：只有零匹配且用户配置了名称时才新建一次（确定性 ID）；已绑定且存在的会话不会被替换。

## 所有权与生命周期

| 对象 | 所有者 | 启动/停止 | 本包能做什么 |
| --- | --- | --- | --- |
| CodeBuddy 账号与登录 | CodeBuddy CLI（用户） | 用户在终端 `codebuddy` 里 `/login` | 只读探测登录证据；不代登录、不改凭据 |
| 会话与记录 | CodeBuddy CLI | CLI 自己写入 `~/.codebuddy` | 只读列举与按 ID 定位；不手改记录 |
| 消息执行 | 本次投递的 CLI 子进程 | Manager/Gateway 受理后启动，进程与输出管道关闭后释放 | 写 stdin、读 `stream-json`、超时终止进程树 |
| 登录凭据 | CodeBuddy（不落明文可读文件） | — | 只在显式「检查登录」时发一次真实请求判定 |
| 外部桌面/IDE | 用户自己 | — | 不启动、不关闭、不改启动参数 |

CodeBuddy 可以在 RabiRoute 完全停止时独立启动、登录与使用；RabiRoute 不写用户级环境变量、注册表或 CodeBuddy 启动配置。

## 唯一真实消息路径

```
Route 消息 → Manager/Gateway → 本包 deliver
  → renderRabiDelivery(envelope)
  → 校验/解析目标会话（ID → 名称+目录 → 才新建）
  → spawn node <codebuddy bin> -p --output-format stream-json (--resume <id> | --session-id <new>)
  → 消息写 stdin（不经 argv，不受 Windows 命令行上限影响）
  → 读取 stream-json 事件 + 原生记录确认（用户记录出现 + 后续 assistant 记录）
  → 写状态文件、报告失败类别或成功回执
```

没有第二条投递路径：不启 background daemon、不切 ACP、不改投 WorkBuddy 或其它会话。ACP（`codebuddy --acp`）已实测可用（`initialize` 返回 `protocolVersion:1`、`loadSession:true`、4 个 `authMethods`），但它需要常驻进程生命周期，与本包一次受理一次子进程的合同不同，因此只作为后续选项记录在案，未作为投递通道。

## 探测到的事实（本机实测）

- CLI：`~/.npm global` 与 RabiRoute 配套目录 `%LOCALAPPDATA%\RabiRoute\support\codebuddy-signin-2.176.0\node_modules\@tencent-ai\codebuddy-code`（2.176.0）。本机 `where codebuddy` 无结果（全局 shim 安装被中断），因此本包按「PATH → RabiRoute 配套安装 → npm 全局 → npx 缓存」顺序发现，并用包内 `package.json` 的 name+version 与 `bin/codebuddy` 是否同时存在来判定「已安装」。
- 会话存储：`~/.codebuddy/projects/<workspace-slug>/<sessionId>.jsonl`，每行一条 JSON；记录里带 `sessionId`、`cwd`、`timestamp`，会话标题来自 `ai-title` 记录的 `aiTitle` 或 `session-meta` 的 `codebuddy.ai/sessionTitle`。本机共 1139 个会话记录、60+ 个目录（其中 19 个目录有实际会话）；一次显式扫描（解析全部 1139 个文件的首尾片段）约 2.9 秒。
- 续投：`codebuddy -p --resume <sessionId>` 追加写入同一个 `*.jsonl`（实测 3 行 → 6 行，目录内文件数不变），`parentId` 指向上一轮 assistant 记录，即同一会话的连续续接。`--session-id <已存在的 id>` 同样续接该会话，因此「名称派生确定性 ID」既可用于新建，也可用于幂等恢复。
- 新建：不传 `--resume` / 传 `--session-id <新 id>` 会新建；本包用 `rabi-<sha256 前 20 位>` 由「名称 + 规范化工作目录」派生。实测连续两次按同一名称投递后，会话文件仍只有一个（`rabi-822cf25878b6985e0a50.jsonl`，6 条记录，第二条消息的 `parentId` 指向第一条的 assistant 记录）。
- 未登录：CLI 以 **退出码 0** 返回，错误写在记录与 `stream-json` 的 `result`/`assistant` 里：
  `401 Authentication required. Please use /login command to sign in to your account (auth-type:cli-external-link,token-type:Bearer,token-length:1576)`。
  因此 **exit code 不代表投递成功**，必须读原生记录。
- 会话不存在：`No conversation found with session ID: <id>`（stderr，退出码 0）。
- 目录不存在：spawn 直接失败（ENOENT），本包在 spawn 前先校验目录并给出「项目目录不存在」。
- `/status`、`/login` 在 `-p` 模式下会被当成普通提示词发给模型，无法用于非交互登录检查；`--output-format json` 在本机 401 路径下没有输出，`stream-json` 有，因此固定使用 `stream-json`。

## 配置字段

| Route 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `codebuddySessionId` | `CODEBUDDY_SESSION_ID` | 完整原生会话 ID，任务身份 |
| `codebuddySessionName` | `CODEBUDDY_SESSION_NAME` | 可见名称；无 ID 时按名称 + 目录绑定唯一最新，零匹配才新建 |
| `codebuddyCwd` | `CODEBUDDY_CWD` | 本次执行目录；留空则用绑定会话自身的 `cwd` |
| `codebuddyCliBin` | `CODEBUDDY_CLI_BIN` | 显式 CLI 路径；留空自动发现 |
| `codebuddyPermissionMode` | `CODEBUDDY_PERMISSION_MODE` | 可选，透传 `--permission-mode`；留空沿用 CodeBuddy 自己的设置 |

适配器不会放宽权限：默认不传 `-y` / `bypassPermissions`。需要工具授权的无人值守场景由用户在 CodeBuddy 侧自行配置。

## 会话解析规则

1. 有合法且存在的会话 ID → 精确续投，`cwd` 与该会话记录的 `cwd` 一致才继续；不一致直接失败并显示两边路径。
2. ID 缺失或非法 → 按「保存名称 + 规范化工作目录」查找，多个同名按 `updatedAt` 取最新。
3. 零匹配 → 用确定性 ID 新建一次；并发/重试仍落在同一个 ID。
4. 扫描、刷新、输入、失焦、保存都不会创建会话。

## 失败分类

`CodebuddyDeliveryError.category`：

| category | 触发 | 用户下一步 |
| --- | --- | --- |
| `not-installed` | 找不到可用 CLI 或 spawn 失败 | 安装 CodeBuddy CLI，或填写 CLI 路径 |
| `not-logged-in` | 原生 401 / `category: auth` | 终端运行 `codebuddy` 执行 `/login` |
| `workspace-missing` | 工作目录不存在 | 重新选择存在的目录 |
| `session-workspace-mismatch` | 会话与会话目录不一致 | 把工作目录改成会话所属目录 |
| `session-invalid` | `No conversation found with session ID` | 重新扫描选择，或清空 ID 由适配器新建 |
| `cli-error` | 其它原生错误或非零退出 | 看错误原文与诊断日志 |
| `timeout` | 超过 `agent.codebuddy.command`（默认 10 分钟） | 消息已写入会话，先到 CodeBuddy 查看该轮 |
| `delivery-unconfirmed` | 进程结束但记录里没有这条消息 | 先确认再决定是否重发，避免重复 turn |

状态写入 `<dataDir>/codebuddy-state.json`，每次投递追加 `<dataDir>/codebuddy-deliveries.jsonl`。

## 诊断入口

- WebGUI 卡片：CLI 路径、工作目录、会话（原生 ID 绑定）、会话名、权限模式、安装/登录 chip、检查登录、最近投递与状态文件。
- Manager 接口：`GET /api/agent/codebuddy-status`（只读）、`POST /api/agent/codebuddy-auth`（显式真实探测，**已登录时会消耗一次模型请求**）、`GET /api/agent-adapters/scan/codebuddy`（只读扫描）。
- CodeBuddy 自己的日志：`~/.codebuddy/logs/<date>/<workspace>__<hash>.log`。

## 成熟度：experimental

已实测：CLI 发现与版本、会话列举（1139 条）、项目列举、按 ID 精确续投、同会话连续两条消息不新建会话、未登录/会话不存在/目录不存在三类失败诊断。

未实测：**成功应答**——本机 CodeBuddy 登录态已失效（token 存在但服务端返回 401），登录需要用户本人在终端完成 OAuth，适配器不代登录。因此在真实完成「登录 → 扫描 → 绑定 → 同一会话连续两条成功消息 → 读回结果」之前，`agent-adapter.json`、README 与卡片三处都保持 `experimental`。

## 接入要求

- 配置切换、共享任务依赖见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)。
- 插件生命周期与 SDK 见 [SDK](../../../contracts/plugin-sdk/README.md)。
- 版本敏感点：CLI 参数（`-p`、`--output-format stream-json`、`--resume`、`--session-id`、`--no-session-persistence`）、`stream-json` 事件字段、`projects/*.jsonl` 记录结构、401 的文本与 `errors_info[].category`。升级 CodeBuddy 后请重跑本包单测与一次真实投递。
