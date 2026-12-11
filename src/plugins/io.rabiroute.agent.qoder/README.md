简体中文 | [English](./README_en.md)

# Qoder

把聊天消息交给本机 Qoder 的命令行工具（CLI），按所选项目目录与 Qoder 会话续接任务。本包拥有 Qoder 的配置卡片、扫描、会话发现和投递实现；Manager 与 Gateway 使用同一原生插件 profile。

**当前等级：实验（experimental）。** 扫描与登录状态已经在本机真实读通，投递链路尚未端到端验证。

## 能力与成熟度

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 安装探测（IDE + CLI） | 已验证 | 两个发行版分别探测，返回真实路径 |
| 登录状态读取 | 已验证 | 读 `.qoder-app-status.json`，只显示账号名，不外传邮箱 |
| 项目目录发现 | 已验证 | 优先用会话日志里的真实 `project_root` |
| 会话发现 | 已验证 | 读 `logs/sessions/<项目>/<会话>/segments/*.jsonl`，返回完整 opaque 会话 ID |
| IDE 运行状态 | 已验证 | 校验 `mcp-router.json` 的 PID 存活 + 路由可达，二者都成立才算在运行 |
| 消息投递 | **未验证** | 本机没有安装 CLI，投递路径未跑通 |
| 同一会话连续两次投递 | **未验证** | 依赖 CLI 真实会话续接参数 |
| 失败诊断 | 部分验证 | 未安装 / 未登录 / 目录缺失 / 超时 / 退出码都有分类与原文，但未在真实 CLI 上走完 |

未验证的三段（会话续接参数、连续两次同会话投递、CLI 侧失败原文）在 `agent-adapter.json` 的 `maturity`、本文件、以及 WebGUI 卡片顶部提示三处保持一致说明。

## 两个发行版

Qoder 在国际版与国内版之间使用彼此独立的数据目录、命令行名和安装入口。只读其中一个会让另一个版本的用户看到「未登录」，所以扫描始终按发行版分别进行，并在结果里标明来源。

| 项目 | 国际版（global） | 国内版（cn） |
| --- | --- | --- |
| 用户数据目录 | `%USERPROFILE%\.qoder` | `%USERPROFILE%\.qoder-cn` |
| 状态文件 product | `qoder` | `qodercn` |
| 命令行 | `qodercli` | `qoderclicn` |
| CLI 环境变量 | `QODER_CLI_BIN` | `QODERCN_CLI_BIN` |
| CLI 兜底路径 | `~/.qoder/bin/qodercli/qodercli.exe` | `~/.qoder-cn/bin/qoderclicn/qoderclicn.exe` |
| 分发入口 | `~/.qoder/entry/qoder.cmd` | `~/.qoder-cn/entry/qodercn.cmd` |
| IDE 安装位置 | `%ProgramFiles%\Qoder\Qoder.exe` | `%LOCALAPPDATA%\Programs\Qoder CN\Qoder CN.exe` |
| 下载 / CLI 说明 | <https://qoder.com> | <https://qoder.cn> |

数据目录的候选顺序是：路线配置的 `qoderHome` → 环境变量（`QODER_HOME` / `QODERCN_HOME`）→ 上述默认目录。`qoderVariant` 决定投递使用哪个发行版：

- `auto`（默认）：两个都扫描，优先选「数据目录存在 + 已登录 + 有 CLI」的那个。
- `global`：只用国际版。
- `cn`：只用国内版。

切换 `qoderVariant` 时，如果已绑定的会话属于另一个发行版，卡片会清空该会话 ID 并要求重新选择，避免把消息投进另一个版本的会话。

## 安装与登录

1. 安装 Qoder IDE（国际版或国内版）。RabiRoute 只探测，不启动、不关闭、不修改 IDE 配置。
2. 启动 IDE 并登录。登录后 IDE 会写出 `<数据目录>\.qoder-app-status.json`，扫描据此显示登录状态与账号名。
3. 安装该发行版的命令行工具。命令行的具体安装方式以官方页面为准；本包的 CLI 定位顺序与 Qoder 自带 dispatcher 一致：`QODER_CLI_BIN`（国内版为 `QODERCN_CLI_BIN`）→ PATH 中的 `qodercli`（国内版 `qoderclicn`）→ 数据目录下的 `bin` 兜底路径。
4. 在 RabiRoute 的 Agent 路由页点「扫描」，确认卡片显示该发行版「已安装 / CLI 可用 / 已登录」。

只有 IDE、没有 CLI 时，扫描会明确提示「已安装 IDE，但没有可投递的 CLI」。IDE 内部通过 `Qoder.exe <obf worker> --print …` 运行自己的 worker，这是 IDE 的内部实现，不是公开的消息合同，本包不会用它冒充 CLI。

## 会话与项目

「Agent 会话」从同一发行版的原生转录读取完整会话 ID、工作目录和聊天记录。选中会话续发时启动对应 Qoder CLI，用官方 `--resume <ID> --print` 并从标准输入传入正文；只有返回该会话的成功结果时才确认投递。已有转录可直接阅读，续发需要装有对应发行版的 CLI。 [Qoder CLI 参数](https://docs.qoder.com/cli/cli-reference) · [Qoder 输出合同](https://docs.qoder.com/cli/sdk/references-typescript)

子 Agent 沿原主会话的原生存储展示，只提供记录读取。需要继续处理时向主会话发送消息。 [Qoder SDK 会话管理](https://docs.qoder.com/cli/sdk/references-typescript#session-management-functions)

路由配置页的扫描沿用以下发现逻辑。

- 会话来自 `logs/sessions/<项目键>/<会话 ID>/segments/*.jsonl`，每个会话目录里的 `*.jsonl` 记录该次运行的 `session.config.loaded`，其中 `project_root` 是 Qoder 解析出的真实工作目录。
- Qoder 没有提供用户可见的会话标题，因此下拉显示为「项目目录名 · 会话短 ID」，内部保存完整 opaque 会话 ID 与所在发行版。
- `projects/<项目键>/` 只有项目记忆，可能有一个 `<会话 ID>.jsonl` 正文。它用于补充项目候选，不作为会话的唯一来源。
- 项目键是路径把 `:` 和 `\` 都折叠成 `-` 的结果，反解不唯一。只有在读不到会话日志时才按目录名推断，并在扫描 warning 里说明。

## 路由会话续接参数

投递按会话寻址，但 **Qoder CLI 的具体续接参数名尚未在本机验证**（本机没有 `qodercli`，无法执行 `qodercli --help`）。本包不猜参数名：

- 未绑定会话时，消息作为位置参数交给 CLI。
- 已绑定会话但没配置续接参数时，投递**直接失败**并给出下一步，绝不「顺手新开一个会话」。
- 配置方式：路线字段 `qoderResumeArgs`（环境变量 `QODER_RESUME_ARGS`）支持 JSON 数组或 shell 风格文本。绑定会话时必须包含 `{sessionId}`，投递时替换为该会话完整 ID。确认当前 CLI 支持 `--resume` 后可填写 `["--resume","{sessionId}"]`。
- 另有 `QODER_PROMPT_ARGS` 可改 prompt 的传参形状，默认 `["{prompt}"]`。

核对方法（在有 CLI 的机器上）：

```powershell
qodercli --help
# 国内版
qoderclicn --help
```

## 投递与失败分类

一次投递只有一个真实路径：在所选工作目录启动该发行版的 CLI 进程，并按会话参数寻址。消息正文超过 2000 字符或入口是 `.cmd` / `.bat` 时，正文写入本次投递的私有 UTF-8 提示词文件（`<dataDir>/qoder-prompts/<id>.txt`），命令行只收固定取件指令，文件路径通过子进程环境变量 `RABIROUTE_QODER_PROMPT_FILE` 传入，不经过 cmd 解析。

| 错误码 | 含义 | 用户下一步 |
| --- | --- | --- |
| `QODER_HOME_MISSING` | 没有任何 Qoder 数据目录 | 安装 Qoder 后重新扫描 |
| `QODER_CLI_MISSING` | 有数据目录但没有 CLI | 安装该发行版命令行 |
| `QODER_CLI_NOT_SIGNED_IN` | 没有可读的登录状态 | 启动 Qoder 登录或运行 CLI 登录 |
| `QODER_WORKSPACE_MISSING` | 没有工作目录 | 在路线配置里选项目目录 |
| `QODER_RESUME_UNVERIFIED` | 绑定了会话但续接参数缺少 `{sessionId}` | 用 `--help` 确认后填 `qoderResumeArgs` |
| `QODER_PROMPT_UNWRITABLE` | 提示词文件写不进数据目录 | 检查磁盘空间与数据目录写权限 |
| `QODER_SPAWN_FAILED` | 进程启动失败 | 核对 `qoderCliBin` |
| `QODER_TIMEOUT` | 超时并已终止进程树 | 确认该会话状态后再决定是否重试 |
| `QODER_EXIT_ERROR` | 非零退出或被信号终止 | 按 stderr 原文处理 |

投递结果写入 `agentStates.qoder`，同时追加到 `<dataDir>/qoder-output.jsonl`。诊断区显示最后成功时间、来源、状态文件路径、错误原文和下一步。

## 扫描触发

进入 Agent 设置页时由宿主自动扫描一次；之后只有用户点击卡片上的「扫描」才再次请求。展开、输入、失焦、保存和空闲都不会触发扫描。扫描只读：不登录、不创建会话、不启动 CLI、不写两个 Qoder 数据目录。

## 验证

本目录内的验证命令（不触发整仓构建）：

```powershell
# 单元测试（39 项）
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.qoder/src/*.test.ts"

# 只对本目录做类型检查
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.qoder/tsconfig.check.json
```

单测覆盖四种环境：只有国际版、只有国内版、两者都有、两者都没有（含安装引导），以及会话日志解析、目录名兜底、登录快照脱敏、product 不匹配、CLI 解析优先级、参数模板与投递失败分类。

## 已验证范围（本机实测）

- 两个发行版都被识别：IDE 路径、dispatcher 入口、登录账号名、客户端版本、状态快照时间。
- 国际版 13 个会话 / 5 个项目，国内版 7 个会话 / 5 个项目，会话 ID 与真实项目目录来自会话日志。
- 两个发行版的 CLI 均不存在，`delivery.cliAvailable` 为 `false`，卡片显示不可投递与安装引导。
- `mcp-router.json` 记录的 PID 已退出，端口 `127.0.0.1:3514` 拒绝连接，IDE 被正确判定为未运行。

## 限制

- 未安装 CLI 时不能投递，也不能完成端到端烟测，等级保持 `experimental`。
- 不提供 IDE 消息注入：`ipc/` 为空、`host-actions/result-index` 只回写 IDE 自己产生的结果、`mcp-router` 是 IDE 自身的 MCP 路由，都不构成投递合同。
- 会话显示名不是 Qoder 官方标题；Qoder 未提供该字段。
- 项目键反解存在歧义，只作兜底并显式告警。

接入规范见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。
