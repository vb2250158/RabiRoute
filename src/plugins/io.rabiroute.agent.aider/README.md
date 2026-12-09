简体中文 | [English](./README_en.md)

# Aider

把 RabiRoute 的消息交给本机 **Aider CLI**（Python 包 `aider-chat`）一次性执行，并在 RibiWebGUI「Agent 路由」里展示安装、模型凭据、工作目录与诊断状态。本包拥有该 Agent 的配置卡片、只读扫描、状态接口和投递实现；能力与成熟度由包内 `agent-adapter.json` 声明。

当前等级：**experimental**。本机未安装 aider、也没有配置模型 API key，**未完成真实端到端烟测**；未安装时扫描把运行时能力降级为 **stub**。

## 唯一真实 owner

Aider 是一个终端里的 AI pair programming 工具，只有一个可编程入口：命令行本身。

| 对象 | 事实（2026-12-09 核实，PyPI `aider-chat` 0.86.2） |
| --- | --- |
| CLI 可执行 | `aider`（`pyproject.toml` 的 `[project.scripts] aider = "aider.main:main"`），也支持 `python -m aider` |
| 非交互执行 | `--message/-m`（消息作 argv）、`--message-file/-f`（消息从文件读）；两者处理完一条消息就退出，不进入 chat 模式 |
| 审批 | `--yes-always` 对所有确认回答 yes；`--no-auto-commits` 关闭自动提交 |
| 会话 | **不存在**。没有 `--resume`/`--session-id`，没有会话列表接口，每轮都是基于工作目录文件上下文的新对话 |
| 历史文件 | `--chat-history-file` 默认 `.aider.chat.history.md`、`--input-history-file` 默认 `.aider.input.history`；工作目录在 git 仓库内时默认落在 **git 根**，否则落在当前目录 |
| 认证 | 没有登录态。凭据是各提供商的 API key（环境变量 / `.aider.conf.yml` 的 `api-key` / `.env`） |

依据：

- 安装方式：<https://aider.chat/docs/install.html>
- 官方 scripting 合同（`--message`、`--message-file`、`--yes`、`--no-auto-commits`）：<https://aider.chat/docs/scripting.html>
- 选项参考（`--yes-always`、`--no-check-update`、`--no-git`、历史文件、`--restore-chat-history`）：<https://aider.chat/docs/config/options.html>
- API key 配置：<https://aider.chat/docs/config/api-keys.html>
- 历史文件默认路径（`args.py` 的 `default_input_history_file` / `default_chat_history_file`）：<https://github.com/Aider-AI/aider/blob/main/aider/args.py>
- `--message`/`--message-file` 的执行与退出、`setup_git()`、`--check-update`：<https://github.com/Aider-AI/aider/blob/main/aider/main.py>
- `confirm_ask()` 在 `--yes-always` 下自动回答 yes：<https://github.com/Aider-AI/aider/blob/main/aider/io.py>
- 无模型无 key 时提供 OpenRouter OAuth：<https://github.com/Aider-AI/aider/blob/main/aider/onboarding.py>
- `--check-update` 会走 PyPI 升级安装：<https://github.com/Aider-AI/aider/blob/main/aider/versioncheck.py>
- `aider-install` 实际执行 `uv tool install ... aider-chat@latest`：<https://github.com/Aider-AI/aider-install>

## 用户可观察合同

| 要求 | 真源 | 验收证据 | 禁止替代 |
| --- | --- | --- | --- |
| 消息由同一条路径执行 | Manager/Gateway 启动一次 `aider --message-file`，提示词只走文件 | 回执账本 `data/aider-receipts.jsonl` 记录 argv、cwd、模型、git 决策、退出码与输出摘要 | 不启动第二 Runtime、不改投 IDE/网页、不自动重投 |
| 工作目录由 Route 决定 | `aiderCwd` → 子进程 cwd | 回执记录实际 cwd；目录不存在时在启动前失败 | 不静默改用 Manager 目录 |
| 没有会话绑定 | `agent-adapter.json` 的 `sessionBinding: {}`，扫描 `sessions: []` | 卡片显示「该 Agent 没有可绑定的会话」 | 不渲染会话下拉、不伪造会话 ID |
| 安装与凭据只读展示 | 扫描/状态接口只读安装位置、`aider --version`、配置与 `.env` 里的变量名 | `/api/agent/aider-status`、`/api/agent-adapters/scan/aider` | 不代为安装、不写用户级环境变量或注册表 |
| 无人值守不自作主张 | 投递固定带 `--no-check-update`，非 git 目录加 `--no-git` | 回执里的 argv 与 `workspaceIsGitRepository` | 不在用户目录里 `git init`，不自动升级 aider |

owner / lifecycle：

| 对象 | 谁拥有 | RabiRoute 能做什么 | 不能做什么 |
| --- | --- | --- | --- |
| aider 进程 | 本包每次投递启动、本次投递回收 | 用 Route 指定的 cwd/model/git 模式启动一次 | 不常驻、不复用进程、超时后不自动重投 |
| aider 安装与 Python 环境 | 用户 | 只读探测启动器与版本，提供可复制命令 | 不代为 `pip install`、不改 PATH |
| 模型与 API key | 用户 | 只读判断「某个提供商的 key 是否存在」 | 不读取、不回显 key 值，不写配置文件 |
| 工作目录里的文件 | 用户 | 交给 aider 按它自己的规则读写 | 不额外放宽权限，不关闭 aider 的审批机制 |
| 会话 | 不存在 | —— | 不声明会话能力、不保存会话 ID |

## 为什么没有会话：P0 条款的适用性

标准 Agent 端 P0 有「同一会话连续投递两次不新建会话」「按名称 + workspace 解析或创建会话」「改名后仍续投同一 ID」等条款。**这些条款对 Aider 不适用**，原因是产品本身没有会话这个概念：

- `--restore-chat-history` 会把本地 chat history 文件里的历史消息重新装进一段 **新对话**。它没有会话 ID、不能在多个会话之间选择、也无法被 owner 事后按 ID 寻址，因此不是续投，本包不使用它。
- 没有 `--resume`/`--session-id`，也没有 `sessions` 列表接口，所以「第二次投递复用同一会话」无法成立，本包也不声明 `hasSession` / `canListSessions`。
- 本轮的可控身份是 **工作目录**：同一个目录连续投递两次，效果是「在同一份文件上下文上再执行一条指令」，而不是续接上一轮对话。

因此本包 `agent-adapter.json` 的 `sessionBinding` 为 `{}`、扫描 `sessions` 恒为 `[]`、卡片不渲染会话下拉，并把这三种情况写在卡片与扫描告警里。

## 配置字段

`route-config.json` 声明以下 Route 字段（前缀 `aider*`）与对应环境变量：

| Route 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `aiderBin` | `AIDER_CLI_BIN` | aider 可执行文件/启动器；优先于安装目录与 PATH |
| `aiderCwd` | `AIDER_CWD` | 本轮执行目录；投递前校验存在性，也决定 git 判定与历史文件位置 |
| `aiderModel` | `AIDER_MODEL` | `aider --model`；与 aider 自身的 `AIDER_MODEL` 同义 |
| `aiderGitMode` | `AIDER_GIT_MODE` | `auto`（默认）/ `git` / `no-git` |
| `aiderExtraArgs` | `AIDER_EXTRA_ARGS` | 追加 argv 的 JSON 字符串数组，例如 `["--no-stream"]` |
| `aiderTimeoutMs` | `AIDER_CLI_TIMEOUT_MS` | 单次执行超时，默认 900000 |

可执行入口解析顺序：`aiderBin` → `AIDER_CLI_BIN` → uv/pipx 的 tool bin 目录（默认 `~/.local/bin`，`UV_TOOL_BIN_DIR` 可覆盖）→ Python 的 `Scripts`/`bin` 目录 → `%APPDATA%/Python/Python3xx/Scripts`（pip `--user`）→ PATH 中的 `aider`。都没有但存在 Python 时，退回 `python -m aider`（可用 `AIDER_PYTHON` 指定解释器）。

模型解析顺序：`aiderModel` → `AIDER_MODEL` → `.aider.conf.yml` 的 `model`。配置文件按 aider 自己的搜索路径读取：当前目录、git 根、用户目录。

## 投递合同

```text
aider --no-check-update --yes-always --no-auto-commits [--model M] [--no-git] [<extraArgs…>] --message-file <promptPath>
cwd   ← aiderCwd
stdin ← 立即关闭（不等待交互输入）
```

- 提示词**只走文件**：`--message-file <path>` 是 aider 文档化的入参，因此 Windows 命令行长度、cmd.exe 引号规则和换行编码都不影响消息内容。
- 固定 `--no-check-update`：`--check-update` 默认开启，发现新版会走 PyPI 升级安装，而 `--yes-always` 会让该确认自动变为 yes——无人值守投递不应顺带升级全局 Python 环境。
- 非 git 仓库时追加 `--no-git`：`setup_git()` 会询问「No git repo found, create one…?」，`--yes-always` 下会真的 `git init` 并往 `.gitignore` 写入 `.aider*`。`aiderGitMode` 可以显式改回 `git`。
- 启动前先做凭据检查：无模型或无可识别凭据时**不启动** aider。否则 `select_default_model()` 会进入交互式模型选择 / OpenRouter OAuth 流程，无人值守时会挂到超时。
- 每次投递写 `data/aider-prompts/<id>.md`（原始提示词）与 `data/aider-receipts.jsonl`（一次投递一条回执），并上报 Agent state。
- 超时（默认 15 分钟）终止该次进程树并报错；同一提示词文件可复用，但**不会自动重投**。
- 适配器不注入 `--yes-always` 以外的放宽参数（不加 `--no-verify`、不改审批、不传 `--dry-run` 冒充成功）。

## 安装与凭据

官方推荐（任选其一，本包只提供可复制命令，不代为执行）：

```text
python -m pip install aider-install   →  aider-install
uv tool install --force --python python3.12 --with pip aider-chat@latest
pipx install aider-chat
python -m pip install -U --upgrade-strategy only-if-needed aider-chat
powershell -ExecutionPolicy ByPass -c "irm https://aider.chat/install.ps1 | iex"
```

凭据（aider 没有登录流程）：

| 提供商 | 环境变量 |
| --- | --- |
| OpenAI | `OPENAI_API_KEY` |
| Anthropic | `ANTHROPIC_API_KEY` |
| DeepSeek | `DEEPSEEK_API_KEY` |
| Gemini | `GEMINI_API_KEY` |
| Groq / xAI / OpenRouter / Azure / Cohere / Vertex / Bedrock | `GROQ_API_KEY` / `XAI_API_KEY` / `OPENROUTER_API_KEY` / `AZURE_API_KEY` / `COHERE_API_KEY` / `VERTEXAI_PROJECT` / `AWS_ACCESS_KEY_ID` |
| 本地推理（ollama / lm_studio） | 不需要托管方 key，只需本地端点 |

也可以写在 `.aider.conf.yml` 的 `api-key:` 列表（`- provider=key`）或 git 根的 `.env` 里。扫描只报告「某个提供商的 key 是否存在」，**从不读取或回显 key 值**。

## 诊断与失败分类

| 类别 | 表现 | 处理 |
| --- | --- | --- |
| 未安装 | 扫描 `installed: false`、运行时能力 `stub` | 按卡片复制安装命令，装完重启 RabiRoute 再扫描 |
| 未配置模型/凭据 | 扫描 `credentials.configured: false`，点名缺失的变量 | 设置对应 API key 或写入 `.aider.conf.yml` |
| 无可执行入口 | 投递前报「未发现 aider 可执行入口」 | 填 `aiderBin`，或装好后重新扫描 |
| 工作目录不存在 | 投递前报「工作目录不存在」 | 重新选择工作目录 |
| CLI 报错 | 带退出码与 stderr/stdout 摘要，按未安装/参数/配置/git/凭据/限流/网络分类 | 按分类里的修复建议处理 |
| 超时 | 报超时并已终止进程树 | 收窄任务或调 `aiderTimeoutMs` |
| 会话不存在 | 不适用：本端没有会话概念 | 不要尝试绑定会话 ID |

状态与证据：`/api/agent/aider-status`（只读）、`/api/agent-adapters/scan/aider`（只读扫描）、`data/aider-receipts.jsonl`（投递回执）。

## 扫描会返回什么

扫描在独立 worker 中执行、只读：不安装、不写配置、不创建任何东西、不执行提示词。

- `installed`：是否找到 aider（可执行文件或可用的 `python -m aider`）
- `installCandidates`：启动器候选、安装文档、API key 文档
- `auth`：`loggedIn` 表示「是否检测到该模型对应提供商的凭据」，`message` 说明这是存在性检查而非登录态
- `projects`：候选工作目录，**带 `.aider.chat.history.md` 的排在最前并按时间倒序**，表示 aider 真的在这些目录执行过
- `sessions`：**恒为空**——本端没有可绑定会话
- `warnings`：无会话概念、单一投递路径、`--no-check-update` / `--no-git` 的原因、凭据只是存在性检查、未端到端验证
- `aider`：CLI/凭据/模型/git 模式/配置与环境文件/项目/安装命令的结构化明细，供本包卡片使用

项目聚合规则：候选目录来自 Route 的 `aiderCwd`、Manager 状态根目录及其同级目录（有界）。历史文件位置遵循 aider 自己的规则——工作目录在 git 仓库内时读 git 根的 `.aider.chat.history.md`，仓库外读当前目录的。

## 已知缺口（保持 experimental 的原因）

1. 本机未安装 aider、也没有模型 API key，**未完成真实端到端烟测**（扫描 → 保存 → 两条真实投递 → 失败诊断）。
2. 真实投递在本机用本地 stand-in 进程验证了传输层（`--message-file`、argv、回执、退出码分类），但没有验证真实模型调用与真实 git/仓库行为。
3. 「同一会话连续投递」不适用：aider 没有会话，无法也不应声称满足该 P0 条款。
4. 模型名 → 提供商的推断是启发式（前缀表）；自定义/私有模型名可能推断不出来，此时扫描要求显式设置已知 API key。
5. `--yes-always` 会让 aider 对**所有**确认回答 yes，包括在某些上下文里放宽它的审批提示；本包不关闭 aider 自身的审批机制，但用户应知晓这一语义。

## 版本敏感点

- `--yes-always`、`--no-check-update`、`--no-git`、`--message-file` 属于当前官方 CLI 合同（0.86.2）；旧版本可能只认 `--yes`。升级 aider 后应重新扫描并跑一次真实投递。
- 历史文件默认位置依赖 `args.py` 的实现（git 根优先）。文件位置变化只会影响项目聚合，不影响投递。
- 启动器布局由安装方式决定（uv tool / pipx 的 `~/.local/bin`、pip 的 `Scripts`）；换安装方式后需要重新扫描。
- 无模型/无 key 的交互式 onboarding 行为属于 aider 内部实现；本包用启动前检查规避它，而不是依赖其错误文本。
