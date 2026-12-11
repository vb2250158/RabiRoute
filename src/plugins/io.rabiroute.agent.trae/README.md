简体中文 | [English](./README_en.md)

# Trae（字节跳动）

把 RabiRoute 的消息交给本机 **TraeCode CLI 2.0（`traecli`）** 一次性执行，并在 RibiWebGUI「Agent 路由」里展示安装、登录、工作目录与诊断状态。本包拥有该 Agent 的配置卡片、扫描、控制动作和投递实现；能力与成熟度由包内 `agent-adapter.json` 声明。

当前等级：**experimental**。运行时若只有 Trae IDE 或什么都没装，扫描会把运行时能力降级为 **stub**，并给出可行动的下一步。

## 市场定位：三条链路只有一个 owner

字节的 Trae 生态有三条互相独立的链路。本包只把其中一条当作真实消息 owner，**不做模式切换、不做自动回退**。

| 链路 | 事实（2026-12 核实） | 在本包里的角色 |
| --- | --- | --- |
| Trae IDE（桌面 IDE） | 没有文档化的 headless / CLI / 会话注入入口；SOLO 等能力都在图形界面内 | **只看入口**：提供「打开 Trae IDE」，不接收消息、不宣称注入 |
| TraeCode CLI 2.0（`traecli`） | 官方终端编码 Agent，提供 `exec`、`login status` 和 `acp serve` | Route 独立任务用 `exec`，Agent 会话通过 ACP 读取和续接原会话 |
| 开源 `trae-agent`（Python，命令 `trae-cli`） | 独立的开源研究型 Agent，自带 `run`/`interactive`/`show-config`/`tools`，需要自备模型 API key，没有会话续投 | **不在本包内**：需要时另建适配器，本包不把它当回退路径 |

依据：

- 命令行参数（子命令、`exec` 选项、`resume`/`fork`）：<https://docs.trae.cn/cli_command-line-parameters>
- Agent 会话使用的 ACP 入口：<https://docs.trae.cn/cli_agent-client-protocol>
- 安装、登录、`login status`、Windows 建议：<https://docs.trae.cn/cli_get-started-with-trae-cli-2>
- 环境变量 `TRAE_HOME`、`TRAECLI_PERSONAL_ACCESS_TOKEN`、`TRAECLI_HOST`：<https://docs.trae.cn/cli_environment-variables>
- 配置文件 `~/.trae/traecli.toml`、项目信任：<https://docs.trae.cn/cli_config-file>
- Windows 安装脚本（安装目录、启动器、`current_version`）：<https://trae.cn/trae-cli/install_v2.ps1>
- 开源 `trae-agent`：<https://github.com/bytedance/trae-agent>

## 用户可观察合同

| 要求 | 真源 | 验收证据 | 禁止替代 |
| --- | --- | --- | --- |
| Route 执行独立任务 | Manager/Gateway 启动 `traecli exec --json`，提示词走 stdin | 回执账本（`data/trae-receipts.jsonl`）记录 argv、cwd、退出码、stdout/stderr 摘要 | 不改投 IDE |
| 工作目录由 Route 决定 | `traeCwd` → `TRAECLI` 的 `-C` | 回执里记录实际 cwd；目录不存在时 fail closed | 不静默改用进程目录 |
| Agent 会话 | `traecli acp serve` 的会话列表、历史和发送接口 | 握手确认本机支持列表和加载，发送使用原生会话 ID | 不以 `exec` 替代原会话 |
| 安装/登录只读展示 | `traecli -V`、`current_version`、`traecli login status` | `/api/agent/trae-status` 与扫描回执 | 不代为安装、不代为登录、不写用户级环境变量 |
| IDE 只是查看入口 | `POST /api/agent/trae-open-ide` 只启动应用 | 卡片提示「消息不会进入 IDE」 | 不宣称 IDE 线程注入 |

owner / lifecycle：

| 对象 | 谁拥有 | RabiRoute 能做什么 | 不能做什么 |
| --- | --- | --- | --- |
| TraeCode CLI 进程 | 本包每次投递启动、本次投递回收 | 用 Route 指定的 cwd / profile / model 启动一次 `exec` | 不常驻、不复用进程、不在超时后重投 |
| Trae 账号与配置 | 用户 | 只读 `login status` 与 `traecli.toml` | 不写凭据、不改 `traecli.toml` |
| Trae IDE | 用户 | 打开它 | 不注入消息、不改启动参数 |
| Agent 会话 | TRAE CLI 的 ACP 会话服务 | 按原生 ID 读取历史、发送消息 | 不把发送改成新会话 |

## 配置字段

`route-config.json` 声明以下 Route 字段（前缀 `trae*`）与对应环境变量：

| Route 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `traeCwd` | `TRAE_CWD` | 本轮执行目录；缺省为 Route 状态根目录，投递前校验存在性 |
| `traeBin` | `TRAE_CLI_BIN` | 可执行文件/启动器；优先于安装目录与 PATH |
| `traeProfile` | `TRAE_PROFILE` | `traecli --profile`，对应 `$TRAE_HOME/<profile>.traecli.toml` |
| `traeModel` | `TRAE_MODEL` | `traecli -m` |
| `traeArgs` | `TRAE_CLI_ARGS` | 追加 argv 的 JSON 字符串数组，例如 `["--skip-git-repo-check"]` |

可执行文件解析顺序：`traeBin` → `TRAE_CLI_BIN` → 安装器目录的 `traex.exe` → 安装器目录的 `traecli.cmd` → PATH 中的 `traecli`。安装器目录默认是 `%LOCALAPPDATA%\Programs\TraeCLI\bin`，可用 `TRAECLI_INSTALL_DIR` 覆盖。

## 投递合同

```text
traecli exec --json --color never [--profile P] [-m M] [<traeArgs…>] -C <traeCwd>
stdin ← 渲染后的 Rabi 消息（UTF-8）
```

- 提示词**从不**进入命令行：`exec` 在省略 `PROMPT` 时读 stdin，因此不受 Windows 命令行长度与 cmd.exe 引号规则影响。
- 每次投递写 `data/trae-prompts/<id>.txt`（原始提示词）与 `data/trae-receipts.jsonl`（一次投递一条回执），并上报 Agent state。
- 超时（默认 15 分钟，`TRAE_CLI_TIMEOUT_MS` 可覆盖）终止该次进程树并报错；同一提示词文件可复用，但不会自动重投。
- 执行失败保留退出码或原生 JSONL 错误。CLI 退出 0 且没有可识别事件时标记为结果待确认，可从本次回执核对。
- 适配器不默认注入 `-y/--yolo`、`--dangerously-bypass-*` 等放宽权限的参数；审批与沙箱由 `traecli.toml` 的 `approval_policy` / `default_permissions` 或用户显式追加的参数决定。

## 安装与登录

1. 安装（Windows PowerShell，需要 .NET/PowerShell 5.1+）：`irm https://trae.cn/trae-cli/install_v2.ps1 | iex`
2. 登录：`traecli login`；自动化场景可设置 `TRAECLI_PERSONAL_ACCESS_TOKEN` 后执行 `traecli login --with-trae-pat`
3. 核对：`traecli login status`、`traecli doctor`、`traecli -V`

卡片只提供上述命令的**复制**按钮与官档链接，不代跑安装和登录。官方文档写明 TRAE CLI 2.0 目前面向 TRAE 企业版旗舰版套餐；未开通时 `exec` 会在登录或权益校验处失败，错误会按原样回显。

## 诊断与失败分类

| 类别 | 表现 | 处理 |
| --- | --- | --- |
| 未安装 | 扫描 `installed: false`；运行时能力 `stub` | 按卡片复制安装命令 |
| 未登录 | 扫描 `auth.loggedIn: false`，`auth.source` 说明依据 | `traecli login` 或 PAT |
| 无可执行文件 | 投递报「TraeCode CLI failed to start」 | 检查 `traeBin` / PATH |
| 工作目录不存在 | 投递前报目录不存在 | 重新选择工作目录 |
| 超时 | 报超时并已终止进程树 | 收窄任务或调 `TRAE_CLI_TIMEOUT_MS` |
| 会话不存在 | 当前 ACP 会话目录没有原生 ID | 刷新并重新选择目标 |
| 配置错误 | `TRAE_CLI_ARGS` 不是 JSON 字符串数组 | 按卡片提示修正 |

状态与证据：`/api/agent/trae-status`（只读）、`/api/agent-adapters/scan/trae`（只读扫描）、`data/trae-receipts.jsonl`（投递回执）。

## 扫描会返回什么

扫描在独立 worker 中执行、只读：不安装、不登录、不创建任务、不执行提示词。

- `installed`：是否找到 `traecli`
- `installCandidates`：可执行文件候选、安装文档与下载页
- `auth`：登录状态及依据（`login-status` / `pat-env` / `none`）
- `projects`：`traecli.toml` 里的 `[projects."…"]`、Route 工作目录
- Route 扫描的 `sessions` 为空。Agent 会话从 TRAE CLI 原生 ACP 独立加载。
- `warnings`：一次性执行、无 `--resume`、IDE 只是查看入口、未端到端验证等
- `trae`：CLI/IDE/auth/能力/路径/安装命令的结构化明细，供本包卡片使用

## 已知缺口（保持 experimental 的原因）

1. 本机没有安装 TraeCode CLI，也没有可用账号，**未完成真实端到端烟测**（扫描、保存、两条消息投递、失败诊断）。
2. Agent 会话需要所装版本声明 ACP 会话列表和加载能力。真实账号续接需在对应 CLI 安装上验收。
3. Windows 原生版本官方建议优先用 WSL2，首次启动需要在界面完成沙箱初始化；这两步本包不代做。
4. `exec --json` 的事件结构官方未给字段级 schema，本包只做保守解析（计行、抽取错误文本），最终答复不依赖事件字段。

## 版本敏感点

- `traecli` 子命令与 `exec` 选项属于官方 CLI 合同，可能随版本变化：升级后重新扫描并跑一次真实投递。
- 安装器目录与 `current_version` 文件属于安装器私有布局，已用 `TRAECLI_INSTALL_DIR` / `TRAE_HOME` 覆盖点兜底。
- `login status` 的输出文本用于判定登录与否，匹配不到明确措辞时按「未确认登录」处理，不会误报已登录。

## 相关文档

- [标准 Agent 端接入需求](../../../docs/agent-adapter-standard-requirements.md)
- [Agent 端接入：历史问题、正确边界与验证手册](../../../docs/agent-adapter-integration-lessons.md)
- [插件 SDK](../../../plugins/contracts/plugin-sdk/README.md)
