简体中文 | [English](./README_en.md)

# Kiro

把 RabiRoute 的消息投递给本机 **Kiro CLI**（`kiro-cli`）的指定会话。本包独占该 Agent 端的配置卡片、扫描、状态与投递实现；Manager 与 Gateway 使用同一原生插件 profile，停用后拒绝新工作，保留原会话与外部执行 owner。

Kiro 是 AWS 的 agentic IDE（Spec 驱动开发），CLI 是同一套 agent harness 的终端入口。**本适配器只驱动 `kiro-cli`**，不接管 Kiro IDE 的窗口、工区或登录态。

## 成熟度

`experimental`。

本机实测（Windows 11 `10.0.26200`，PowerShell `7.7.0`）：

| 探测 | 结果 |
| --- | --- |
| `Get-Command kiro` / `Get-Command kiro-cli` | 都不存在 |
| `where.exe kiro-cli` | `Could not find files for the given pattern(s).` |
| `%USERPROFILE%\.kiro` | 不存在 |
| `%LOCALAPPDATA%\Kiro`、`C:\Program Files\Kiro`（IDE） | 都不存在 |
| `KIRO_API_KEY` | 未设置 |

所以本机没有真实 CLI 可跑：**安装检测、登录判定、会话复用、真实投递四段都未端到端验证**，等级只能是 `experimental`，不能标 `verified`。

用注入式（不启动真实 CLI）验证通过的部分：headless 参数构造、`stream-json` 事件与 `runError` 解析、会话目标解析（保存 ID 优先 / 失效回退 / 并列歧义 / 零匹配创建）、账本读写、退出码 3/4 与文本错误分类、扫描的 IDE/CLI 分离与 warning。共 30 个 `node --test` 用例。

## 已核实的官方合同

来源：[安装](https://kiro.dev/docs/getting-started/installation/)、[Headless mode](https://kiro.dev/docs/cli/headless/)、[Session Management](https://kiro.dev/docs/cli/chat/session-management/)、[CLI commands](https://kiro.dev/docs/reference/cli-commands/)、[Exit codes](https://kiro.dev/docs/reference/exit-codes/)、[Authentication](https://kiro.dev/docs/getting-started/authentication/)（2026-12-09 读取）。

| 项 | 事实 |
| --- | --- |
| Windows 安装 | `irm 'https://cli.kiro.dev/install.ps1' \| iex`（PowerShell；官方要求 Windows 11 + Windows Terminal/PowerShell，**不支持 Command Prompt**） |
| macOS 安装 | `brew install kiro-cli` |
| macOS/Linux 脚本 | `curl -fsSL https://cli.kiro.dev/install \| bash` |
| 可执行名 | `kiro-cli` |
| 更新 / 卸载 | `kiro-cli update [--check] [--force]`；`kiro-cli uninstall` 删除 `~/.local/bin/kiro-cli` 并登出，但保留 `~/.kiro` |
| 无交互模式 | `kiro-cli chat --no-interactive "<instruction>"`；无位置参数时**整段 stdin 就是指令** |
| 结构化输出 | `--output-format stream-json`（JSON Lines，需 V2/V3）；失败时最后一条是 `{"type":"runError","data":{sessionId,stage,message,errorType}}` |
| 会话续接 | `--resume-id <ID>` 精确续接；`--resume` 续最近一条；`--resume-picker` 交互选择；`--delete-session <ID>` |
| 会话存储 | 按工作目录自动保存进 `~/.kiro/` 下的 SQLite；会话 ID 是 UUID（云会话为 `sess_<id>`） |
| 会话独占 | 同一会话只允许一个进程：`Failed to start session: Session is active in another process (PID …)` |
| Harness | `--v2` / `--v3` / `--agent-engine`；3.0.0+ 无交互运行**默认 V2**，官方建议显式写死 |
| 会话模式 | `--mode default\|spec`（`vibe` = `default`），只对 V3 生效（CLI 3.5.0+），spec 只能本地跑 |
| 工具信任 | `--trust-all-tools`；`--trust-tools=<ids>`（3.3.0+ 也接受 V2 工具名、`@server`、`@builtin`、`*`/`?` 模式） |
| 鉴权 | `kiro-cli login`（Builder ID / AWS IAM Identity Center / Google / GitHub / 外部 IdP）；远程用 `--use-device-flow`；`kiro-cli whoami --format json`；`kiro-cli logout` |
| API key | 环境变量 `KIRO_API_KEY`（`ksk_…`），仅 Pro/Pro+/Pro Max/Power，管理员可先关闭生成 |
| 凭据优先级 | 本机登录态 > `KIRO_API_KEY` > 提示登录 |
| 退出码 | `0` 成功、`1` 一般失败、`3` `--require-mcp-startup` 的 MCP 启动失败、`4` 指定 agent 或会话模式不可用 |

### 本地服务模式

Kiro CLI **没有** HTTP 本地服务。它提供的是 `kiro-cli acp`：一个通过 stdin/stdout 说 Agent Client Protocol 的隐藏子命令，给 JetBrains/Zed 这类编辑器用。本适配器不使用它（它要求客户端实现 ACP 会话协议，RabiRoute 侧没有对应实现），因此本端 transport 是 `process`。

### 本适配器走哪条路径：chat，不是 spec

Kiro 有两条不同的工作方式：

- **spec 驱动**：先写 `requirements.md` / `design.md` / `tasks.md`（IDE 里是 `.kiro/specs/<feature>/`），再按任务表执行。
- **chat / vibe**：直接对话执行。

本适配器默认走 **chat**（`--no-interactive` + 会话），因为 RabiRoute 的消息是「一条消息 → 一轮执行」，spec 工作流的产物归属（谁写 spec、谁批准 tasks）属于使用者的项目，不该由消息路由层代写。因此：

- `kiroSessionMode` 默认空 = 不传 `--mode`，沿用会话自己的模式。
- 可以显式设成 `spec`，但只在 harness = V3 时才会真的传 `--mode spec`；否则本端跳过该参数并在 warning 里说明（Kiro 对 V2 直接忽略 `--mode`，静默忽略比报错更糟）。
- **不需要工作目录里预先存在 spec**：Kiro 的 spec 模式自己会创建/更新工作目录下的 spec 文件；需要的是该目录可写。反过来，如果工作目录里已有 spec，Kiro 会沿用。

## 投递路径（唯一真实路径）

```
RabiRoute 消息
  → renderRabiDelivery(envelope)
  → notifyKiroCli(message, {sessionId?, workspace?})
  → kiro-cli chat --no-interactive --output-format stream-json [--v2|--v3]
                  [--resume-id <ID>] [--mode …] [--agent …] [--model …]
                  [--trust-tools=… | --trust-all-tools]
  → 指令写 child stdin（不进 argv）
  → 解析 stream-json 拿 sessionId / 最终文本 / runError
  → 账本按规范化工作目录记下 sessionId
```

只有这一条路径：没有第二个 Runtime，没有 HTTP 中转，不驱动 IDE。

**为什么用 stdin 而不是 argv**：官方写明「piped stdin 且无位置参数时整段是指令」。Windows 下 `cmd` 的引号/长度限制和中文编码是这类适配器最常见的失败点，stdin 绕开了整个问题；`.cmd`/`.bat` shim 也照样能收 stdin。

### 会话解析与幂等

投递提交点按以下顺序解析，全部是「只查不建」，只有最终零匹配才创建：

1. 路由此前的 `KIRO_SESSION_ID` / 路由字段 `kiroSessionId`：格式合法（UUID 或 `sess_…`）就用 `--resume-id` 精确续接。**会话名、标题、时间都不会让有效 ID 失效**。
2. 账本里同一规范化工作目录的上次会话 ID。
3. 配了会话名称但 ID 失效/缺失时，用一次有界（默认 15 秒）`kiro-cli chat --list-sessions` 在工作目录里按名称查，命中就复用并回写账本。
4. 零匹配：`--no-interactive` 不带 `--resume-id` 起一条新会话，跑完从 `stream-json` / 退出提示里取真 ID 写进账本。

`--resume-id` 指向的会话已经不存在时，本端按「会话失效」分类：**创建一个新会话、重投一次、写入新 ID 并回 warning**，不会反复重试同一个死 ID，也不会去匹配别的同名会话。

扫描、刷新、输入、失焦、保存、健康轮询都不会创建会话。

## 失败分类

| kind | 触发 | 用户下一步 |
| --- | --- | --- |
| `not-installed` | 找不到 `kiro-cli` | 装 Kiro CLI（Windows 需 Windows 11 + PowerShell） |
| `not-logged-in` | 文本命中未登录/凭据过期 | `kiro-cli login`，或设 `KIRO_API_KEY` |
| `session-not-found` | 会话不存在/无法解析 | 已自动重建一次；仍失败就重选会话 |
| `session-busy` | `Session is active in another process` | 先在占用它的终端里退出该会话 |
| `agent-not-found` | 退出码 4（`--agent` 不存在） | 检查 `.kiro/agents/<name>` |
| `mode-unavailable` | 退出码 4（会话不提供该 mode） | 把会话模式改回 default |
| `mcp-startup-failed` | 退出码 3 | 修 MCP 配置，或去掉 `--require-mcp-startup` |
| `workspace-missing` | 工作目录不存在 | 改路由工作目录 |
| `prompt-too-large` | 超出模型上下文窗口 | 缩短/拆分输入 |
| `timeout` | 超过超时时间 | 结果未知，先查 `kiro-cli` 是否仍在跑，再决定是否重投 |

「超时」不等于「没投出去」，本端不自动重投。

## 配置字段

路由字段前缀 `kiro*`，环境变量同名大写：

| 字段 | 环境变量 | 默认 | 说明 |
| --- | --- | --- | --- |
| `kiroSessionId` | `KIRO_SESSION_ID` | 空 | Kiro 会话 ID（UUID / `sess_…`） |
| `kiroSessionName` | `KIRO_SESSION_NAME` | 空 | 显示名与同名消歧 |
| `kiroCwd` | `KIRO_CWD` | `<stateRoot>` | 工作目录 = 会话归属目录 = 子进程 cwd |
| `kiroCliBin` | `KIRO_CLI_BIN` | 自动检测 | `kiro-cli` 路径 |
| `kiroAgentEngine` | `KIRO_AGENT_ENGINE` | `v2` | `""`/`v2`/`v3` |
| `kiroAgent` | `KIRO_AGENT` | 空 | `--agent <name>` |
| `kiroModel` | `KIRO_MODEL` | 空 | `--model <id>` |
| `kiroSessionMode` | `KIRO_SESSION_MODE` | 空 | `""`/`default`/`spec`（spec 只 V3） |
| `kiroTrustTools` | `KIRO_TRUST_TOOLS` | `read,grep,glob` | `--trust-tools=<csv>` |
| `kiroTrustAllTools` | `KIRO_TRUST_ALL_TOOLS` | 空 | `true` 时用 `--trust-all-tools` |
| `kiroTimeoutMs` | `KIRO_TIMEOUT_MS` | `1800000` | 单轮超时（30 分钟） |

本适配器**只读** `KIRO_API_KEY`（用来解释登录状态），不写它、不打印它，也不写任何用户级环境变量或注册表。Manager 不启动/停止 Kiro。

## 扫描与界面

`scanKiroAgentAdapter` 返回 `installed` / `installCandidates` / `auth` / `projects` / `sessions` / `warnings`，并额外区分：

- **CLI 与 IDE 分开报**：`installed` 只表示 CLI；`installedIde` / `idePath` 单独表示 IDE。检测到 IDE 但没 CLI 时 warning 直接说明「两条独立的安装线」。
- **`~/.kiro` 配置库**：`configHome` / `configHomeExists`。目录在、CLI 不在时提示补装。
- **会话来源可信度**：`sessionListingReliable` 表示本次是否真的从 `--list-sessions` 解析出会话 ID。Kiro 没公开该命令的输出格式，因此解析器**只接受含完整会话 ID 的行**，其余行一律丢弃——不会把横幅文字当成会话。无法解析时界面说明「会话候选来自路由绑定与账本」。
- **只读状态接口**：`GET /api/agent/kiro-status`（`manager.agent.kiro.status`）报告安装、版本、登录方式、API key 存在性、IDE 边界与官方安装/登录/更新命令；不装、不登、不建会话。

卡片字段顺序固定为：可执行路径 → 工作目录 → 会话 → 引擎/agent/模型/模式/工具信任/超时 → 安装、登录、状态 → 诊断。扫描按钮常驻，只在进入页面自动扫一次，之后必须显式点击。

## 未验证项（诚实清单）

- 真实 `kiro-cli` 的 `--version` / `whoami --format json` 输出结构（解析器按 JSON 键探测 + 官方明文形态双路兼容，未知载荷一律判为「无法确认」，不会显示已登录）。
- `chat --list-sessions` 的真实输出布局。
- 真实登录后的两轮同会话续投（`--resume-id` 是否在同一目录内稳定复用）。
- Windows `.cmd`/`.ps1` shim 下 stdin 传中文长消息。
- `--output-format stream-json` 在 V2 下除 `runError` 外的事件名（解析器不依赖具体类型名，只在能证明时取值）。
- 安装后 `PATH` 刷新前后 Manager 的重扫（装完需重启 Manager）。
- Kiro 各版本的 Windows 安装目录（候选路径是尽力清单，`where.exe` 才是权威）。

## 装上 Kiro 之后的验收步骤

1. `irm 'https://cli.kiro.dev/install.ps1' | iex`（Windows 11 + PowerShell），重启 Manager。
2. 卡片点「刷新状态」：应看到 `CLI 已安装` + 版本；未登录时显示 `kiro-cli login`。
3. `kiro-cli login` 完成浏览器登录，再刷新状态 → `已登录`。
4. 选/填工作目录，点「扫描项目与会话」。
5. 发一条真实消息；看卡片诊断区的「当前会话 ID / 会话来源 / 最后成功 / 输出记录」（`<dataDir>/kiro-output.jsonl`）。
6. 同会话再发一条：账本里的会话 ID 必须不变，`kiro-output.jsonl` 里应出现相同的 `sessionId`。
7. 想升 `verified`，还要覆盖：未登录投递、会话被另一进程占用、`--agent` 不存在（退出码 4）、超时、以及 RabiRoute 与 Kiro 的双向独立冷启动。

## 依赖共享层的改动

本包只新增 `src/plugins/io.rabiroute.agent.kiro/`。要让 Manager 真正加载它，还需要在共享层完成两件事（本包不改共享文件）：

1. `plugins/profiles/desktop.json` 增加实例：
   ```json
   { "id": "agent:kiro", "package": "io.rabiroute.agent.kiro", "version": "0.1.0", "enabled": true, "config": {}, "grants": [] }
   ```
2. 跑 `node scripts/generate-agent-plugin-metadata.mjs` 重新生成 `src/shared/agentAdapterManifests.generated.ts`（`isAgentAdapterType("kiro")` 依赖它）。

## 安全边界

- 不写用户级环境变量、注册表、Kiro 启动参数或全局 endpoint。
- 不在日志里打印 `KIRO_API_KEY`、token、私聊全文。
- 工作目录必须是已存在的目录。
- `--trust-all-tools` 等于放弃逐项审批：默认关闭，界面上同时给出「未配置工具信任时无交互运行会拒绝需要审批的工具调用」的提示。
- 指令正文不进入 argv，也不写入 Kiro 的用户配置。
