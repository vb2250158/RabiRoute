<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# Amp Agent 端适配器

把 Rabi 的消息交给本机的 [Amp](https://ampcode.com/) CLI（Sourcegraph 的终端 AI coding agent），在指定的 Amp 线程里执行一轮。

- 插件包：`io.rabiroute.agent.amp`
- 能力：`agent.adapter.amp@1`
- 成熟度：**experimental（实验级）** —— 本机未安装 Amp CLI，安装检测、登录判定、线程续投与失败分类**尚未在真实 Amp 账号上完成端到端验证**
- 类型：CLI / 进程型（`transport.protocol = process`，`mode = amp-cli-execute`）

## 结论先说（本机事实，2026-12-09）

| 项 | 事实 | 证据 |
| --- | --- | --- |
| 是否安装 | **未安装**。`Get-Command amp` 无结果，`where.exe amp` 无结果，`~/.amp` 与 `~/.config/amp` 都不存在，`AMP_API_KEY` 未设置 | 本机 PowerShell 探测 |
| 官方包 | npm 包为 `@ampcode/cli`（`@sourcegraph/amp` 是 2026-06-15 后移除的旧名），发布即编译好的单文件可执行程序 | <https://registry.npmjs.org/@ampcode/cli> · <https://ampcode.com/news/npm-package-changes> |
| 安装方式 | 官方直装 `curl -fsSL https://ampcode.com/install.sh \| bash`（装到 `~/.amp/bin`）；npm 方式 `npm install -g @ampcode/cli`（可执行名仍为 `amp`） | <https://ampcode.com/docs/cli> · <https://ampcode.com/install.sh> |
| 非交互执行 | `amp -x` / `--execute`：发一条消息、等这一轮结束、打印最终消息、退出；`--stream-json` 输出 NDJSON | <https://ampcode.com/docs/cli/execute-mode> |
| 线程续接 | `amp threads continue <T-…>`；`amp threads new` 建空线程；`amp threads list/search/label/rename/archive/delete` 管理线程 | <https://ampcode.com/docs/threads> |
| 鉴权 | `amp login`（浏览器/终端流程，Amp 自己拥有）；非交互环境用 `AMP_API_KEY`（Settings 里的 `sgamp_` 访问令牌，`amp login` 的短期令牌不能这样用） | <https://ampcode.com/docs/cli/execute-mode> |
| 配置位置 | `~/.config/amp/settings.json\|jsonc`（Windows `%USERPROFILE%\.config\amp`），尊重 `XDG_CONFIG_HOME`。注意**不是** `~/.amp`（那是直装目录） | <https://ampcode.com/docs/cli/settings> |
| 执行位置 | **默认本地**：`-x` 在本机的 `amp` 进程里跑这一轮；加 `-ox` 才是云端 orb。本插件**只用 `--execute`，从不传 `--orb-execute`** | 同上 |
| 线程存放 | **Amp 云端**：线程是 `https://ampcode.com/threads/T-…` 这种记录，网页、CLI、桌面/手机 App 打开同一个线程。官方没有公布本地线程存储目录 | <https://ampcode.com/docs/threads> |

因为线程在云端，本插件**只说明**「把消息交给本机 `amp` 为这个线程执行一轮」，**不保证**消息在任何 Amp 桌面窗口或网页里实时可见，也**不宣称**本地桌面 owner 语义（与 Codex Desktop 那种「必须由桌面任务 owner 执行」的要求不同）。

## 所有权边界

| 对象 | 谁拥有 | RabiRoute 能做什么 | 禁止做什么 |
| --- | --- | --- | --- |
| Amp 线程（Session） | Amp（云端记录，`T-…` 是不透明 ID） | 续接、创建、读取本轮 `--stream-json` 结果 | 解析或重组 ID、猜测线程内容、把别名当身份 |
| 这一轮执行（Turn / Runtime） | 本机 `amp` 进程（`--execute`） | 起一个子进程、传 stdin、等它退出、按文档退出码判定 | 用 `-ox` 换成云端 orb、用第二个 Runtime 冒充 |
| 凭据 / 设置 | Amp CLI 与用户 | 只读探测（`--version`、`amp account list`、设置文件是否存在） | 运行 `amp login`、写 `~/.config/amp`、写用户级环境变量 |
| 工具与权限 | Amp 这一轮的实际注册 | 只报告 `system.init` 里的工具清单和 `permission_denials` | 为了让投递「成功」而自动加 `--dangerously-allow-all` |
| 工作目录 | 路由配置 `ampCwd` | 作为本机 `amp` 子进程的 cwd | 假定线程有自己的本地目录 |
| 线程账本 | 本插件（`data/route/<route>/amp/threads.json`） | 记录真实投递过的线程 ID、时间、工作目录 | 变成第二份 Amp 状态真源、供扫描写数据 |

## 一次投递到底做了什么

```
Rabi 消息
  └─ gateway 进程读路由值（AMP_THREAD_ID / AMP_THREAD_NAME / AMP_CWD / GATEWAY_ID）
      └─ 解析目标线程（见下）
          ├─ 已绑定：直接用它
          └─ 未绑定：amp threads new [--visibility <v>] → 先写账本 → 再用新 ID
              └─ amp threads continue <T-…> --execute --stream-json --no-archive-after-execute
                   [--mode <m>] [--model <p/n>] [--dangerously-allow-all]
                   ← 消息正文写在 stdin（不进 argv）
                       └─ 解析 NDJSON：system.init / assistant / result
                           └─ 退出码 0 且 result.is_error=false → 成功；否则按错误分类抛可行动错误
```

关键点：

- **消息只走 stdin**。argv 里只有配置值，Windows 的 32767 字符命令行上限、`.cmd` 重新解析都不会伤到正文。
- **`--no-archive-after-execute` 默认加**。Amp 的 execute 模式默认会把新线程归档，归档线程不再接收消息；绑定线程必须保持活跃才能连续投递。
- **`--orb-execute` 永不出现**。它会把这一轮送到云端 orb，和「本机执行」的边界冲突。
- **`--dangerously-allow-all` 只在路由显式打开时加**（`ampAllowAllTools=true`）。默认不加，需要审批的工具会让这一轮以退出码 1 结束，并被分类为「需要审批」。

## 线程身份与解析顺序

线程身份是完整的 `T-…` ID（可以直接粘贴 `https://ampcode.com/threads/T-…` 链接，`.md` / `.json` 导出后缀会被去掉）。名称只用于显示和无 ID 查找。

解析顺序（只发生在真实投递的提交点，扫描永不创建）：

1. 路由保存的 `ampThreadId` 合法 → 直接续接（`reason=id`）。
2. 否则按保存的名称 + 规范化工作目录在本路由账本里查找 → 唯一最新者绑定（`reason=name`）；最新时间并列则**报错并要求显式选择**，不会自己挑。
3. 否则按本 Gateway 进程记过的最后一条（`reason=gateway-latest`）。
4. 否则按本路由账本里最新的线程（`reason=route-latest`）——账本按 Route 的 `dataDir` 隔离，不会串到别的 Route。
5. 都没有 → 用 `amp threads new` 建一个，**先写账本再执行**（`reason=no-id / name-missing / gateway-missing`）。首次执行失败时账本已保留该 ID，重试不会再建第二个线程。

## 路由字段

| 字段 | 环境变量 | 默认 | 说明 |
| --- | --- | --- | --- |
| `ampThreadName` | `AMP_THREAD_NAME` | 空 | 显示名与无 ID 查找依据 |
| `ampThreadId` | `AMP_THREAD_ID` | 空 | 完整线程 ID（`T-…`）或线程链接 |
| `ampCwd` | `AMP_CWD` | stateRoot | 本机 `amp` 子进程的工作目录 |
| `ampCliBin` | `AMP_CLI_BIN` | 自动探测 | `amp` / `amp.cmd` / `amp.exe` 的完整路径 |
| `ampMode` | `AMP_MODE` | 空 | `low` / `medium` / `high` / `ultra`，留空用 Amp 默认 |
| `ampModel` | `AMP_MODEL` | 空 | `provider/name`，对应 `--model` |
| `ampVisibility` | `AMP_VISIBILITY` | `private` | 只作用于本端新建的线程（`--visibility`） |
| `ampAllowAllTools` | `AMP_ALLOW_ALL_TOOLS` | `false` | `true` 才传 `--dangerously-allow-all` |
| `ampTimeoutMs` | `AMP_TIMEOUT_MS` | 900000 | 单次投递超时 |

新线程默认 `private`：Rabi 转发的聊天内容不应默认进工作区可见范围。这与 Amp 自己的默认值（`workspace`）不同，是本插件刻意的隐私选择，可在卡片里改成 `workspace` / `unlisted` / `group`。

## 失败分类（都可行动）

| kind | 触发 | 用户下一步 |
| --- | --- | --- |
| `not-installed` | 找不到可执行入口 / `ENOENT` / `is not recognized` | 用官方直装或 npm 安装，或在卡片里填完整路径 |
| `not-logged-in` | 文本命中 `amp login` / `not logged in` / `unauthorized` / `401` / `api key` | 终端 `amp login`，或在运行 Rabi 的环境设 `AMP_API_KEY` |
| `thread-not-found` | 文本命中线程不存在/失效 | 重新粘贴线程链接，或清空会话让本端新建 |
| `workspace-missing` | `ampCwd` 指向的目录不存在 | 重新选择工作目录 |
| `approval-required` | 文本命中需要审批 / `permission_denials` | 调 `amp.mcpPermissions` / `amp.tools.disable`，或显式打开「允许所有工具」 |
| `timeout` | 超时后终止进程树 | 检查线程是否卡在审批，必要时提高超时 |
| `cli-error` | 其它非零退出，附 Amp 原文摘要 | 看收据里的 stdout/stderr |

每次投递都会追加一条收据到 `dataDir/amp-receipts.jsonl`（含 argv、退出码、解析结果、stdout/stderr 摘要），提示词留在 `dataDir/amp-prompts/<id>.txt`，状态通过 `reportAgentState` 上报（含 `monitorThreadId`、`monitorThreadUrl`、`threadReason`、`toolCount`、错误摘要、收据路径）。

## 扫描与安装入口

- `GET /api/agent-adapters/scan/amp`：只读。返回 `installed` / `installCandidates` / `auth` / `projects` / `sessions`（完整 `T-…` + 名称 + `updatedAt`）/ `warnings`。
- `GET /api/agent/amp-status`：只读状态（可执行路径、版本、登录判定依据、设置目录、直装目录、安装命令、文档链接）。
- `POST /api/agent/amp-install`：用户点击才执行一次 `npm install -g @ampcode/cli`（180 秒超时，等进程真实退出；不做自动重放）。

会话列表**不来自 CLI 的文本表格**：Amp 没有公布 `amp threads list` 的机器可读输出，所以本端只列「本路由账本 + 已绑定线程 ID」，并在警告里说清这一点。账本按 Route 隔离，跨 Route 只用于显示。

扫描不调用共享的 `collectAgentCwdOptions`：该 helper 会枚举 stateRoot 的每个兄弟目录，在本机临时目录有十几万条目时会把一次扫描拖到 40 秒以上。这里只从「已绑定路由的 `ampCwd` + 账本里记录过的工作目录 + stateRoot」取候选。

## 未确认项（不编造）

以下内容官方文档没有给出可验证的稳定合同，本插件按「不确定就不承诺」处理：

1. `amp threads new` / `amp threads continue` 的 **stdout 文本格式**没有正式文档。线程 ID 用 `T-` 前缀 + 字符集校验；`threads new` 的输出按「整行是 ID」解析，其它形式会明确报错而不是猜。
2. `--stream-json` 里的 `session_id` 是否**恒等于**线程 ID 未经实测。若两者不一致，只在状态里记 `reportedThreadId` 与 `threadIdMismatch` 警告，身份仍以绑定的 `T-…` 为准。
3. `amp account list` 的输出格式未公布。登录判定只把它当**文本证据**，并明确写进警告。
4. Windows：官方文档把 CLI 的 Windows 支持指向 WSL，但 npm 包确实发布了 `@ampcode/cli-win32-x64` 原生二进制。本插件按「可执行文件存在即可用」处理，原生 Windows 路径属未验证。
5. 线程是否会在任何 Amp 界面实时可见，未验证；本插件不作承诺。

## 本地验证

```powershell
cd src\plugins\io.rabiroute.agent.amp
node ..\..\..\node_modules\typescript\bin\tsc -p tsconfig.typecheck.json      # 本包 typecheck
node --import tsx --test "src/**/*.test.ts"                                    # 本包单测
```

包内单测覆盖：线程 ID 规范化、argv 构建、`--stream-json` 解析、失败分类、`amp threads new` 参数、路径探测、`AMP_API_KEY` 证据、`account list` 解读、账本读写与解析顺序、**同一线程连续两次投递不新建**、首次投递失败后重试不新建、扫描载荷。

未做的验证（所以 maturity 保持 `experimental`）：真实安装、真实 `amp login`、真实线程两次连续投递、真实失败分类、Amp 缺席/存在时的双向冷启动。

## 安全边界

- 不写用户级环境变量、注册表、Amp 设置文件，不改 Amp 启动参数。
- 不运行 `amp login`，不接触 `AMP_API_KEY` 的值（只判断是否存在、是否 `sgamp_` 前缀，且从不出现在日志/状态/前端）。
- 不默认加 `--dangerously-allow-all`；需要审批的工具让这一轮失败并给出修复建议，而不是放宽权限。
- 消息正文只写本 Route 的 `dataDir` 下（`amp-prompts/`、`amp-receipts.jsonl`），不进公开示例、日志与提交内容。

## 相关文档

- [标准 Agent 端接入需求](../../../../docs/agent-adapter-standard-requirements.md)
- [Agent 端接入：历史问题、正确边界与验证手册](../../../../docs/agent-adapter-integration-lessons.md)
- 同批范例：`io.rabiroute.agent.gemini-cli`（未安装 + 安装引导）、`io.rabiroute.agent.cline`（官方 CLI + 会话续接）、`io.rabiroute.agent.cursor-cli`（会话账本）
