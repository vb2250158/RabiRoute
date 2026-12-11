# Cline Agent 端适配器

[English](README_en.md) · 简体中文

把 RabiRoute 的消息投给 **Cline** 的一次真实执行。Cline 是 VS Code 扩展
`saoudrizwan.claude-dev`，同时官方发布了独立的 CLI（`cline`，Apache-2.0，仓库
[cline/cline](https://github.com/cline/cline)）。本包只使用 CLI 这一条可编程路径。

## 成熟度：`experimental`

| 已核实 | 说明 |
| --- | --- |
| 安装检测 | 读 Route 指定路径 / `CLINE_BIN` / npm 全局目录 / PATH，并运行 `cline -V` |
| VS Code 扩展检测 | 扫 `.vscode`、`.cursor`、`.windsurf` 等扩展目录与 `globalStorage` 任务目录 |
| 列会话 | `cline history --json --limit N`，解析真实 `SessionHistoryRecord[]` |
| 续接会话 | `cline --id <session-id> --cwd <workspace> "<prompt>"` |
| 投递 | 一次 `cline` 子进程，`--json` NDJSON，写回执与状态 |
| 降级 | 无 CLI 时能力降为 `stub`，不渲染会话下拉 |

**未验证的部分**（因此不是 `verified`）：本机没有安装 Cline CLI，也没有可用凭据，
所以以上链路只按官方 CLI 合同与单测验证过，没有完成"真实扫描 → 真实投递 → 读回结果"
的端到端烟测。请在装好 CLI 后按下文"验证"一节逐条确认。

## 真实能力边界

联网核实的结论（2026-12-09）：

1. **官方 CLI 存在**。`cline` npm 包 v3.0.76，`bin: cline`，Apache-2.0，仓库
   `cline/cline`，维护者是 `@cline.bot` 域账号。安装：`npm install -g cline`。
   - https://www.npmjs.com/package/cline
2. **有 headless / 自动化模式**。`--json` 输出 NDJSON，一次执行（one-shot）默认
   自动批准工具调用；`--cwd` 指定工作目录，`-t` 设置超时，`--acp` 是编辑器集成协议。
   - https://github.com/cline/cline/blob/main/apps/cli/README.md
3. **有本地 HTTP/WebSocket 接口，但不是投递入口**。`cline hub dashboard --port 8787`
   起的是浏览器面板（HTTP + WebSocket），定位是 dashboard 与内部 SDK hub client，
   没有面向第三方注入的公开 API 文档。Cline 是 MCP **客户端**（`cline mcp install`），
   不是 MCP server。两者都不作为本适配器的投递路径。
4. **会话数据位置**（两条存储，不能混用）：
   - CLI：`~/.cline/data`（`CLINE_DATA_DIR` / `--data-dir` 可覆盖），
     会话库 `<dataDir>/db/sessions.db`，凭据 `<dataDir>/settings/providers.json`，
     日志 `<dataDir>/logs/cline.log`。
     - https://github.com/cline/cline/blob/main/sdk/packages/shared/src/storage/paths.ts
   - VS Code 扩展：`globalStorage/saoudrizwan.claude-dev/tasks/<taskId>`
     （Windows 是 `%APPDATA%\Code\User\globalStorage\saoudrizwan.claude-dev\tasks`）。
     - https://github.com/cline/cline/blob/main/apps/vscode/src/core/storage/disk.ts
5. **能否不依赖 IDE UI 向既有任务注入**：
   - **CLI 会话：能**。`--id <session-id>` 的官方描述就是 "Resume an existing
     session by ID"，`cline history --json` 给出真实 `sessionId`。
     - https://github.com/cline/cline/blob/main/apps/cli/src/commands/program.ts
     - https://github.com/cline/cline/blob/main/apps/cli/src/commands/history.ts
   - **VS Code 扩展任务：不能**。扩展没有文档化的 headless/注入入口，任务树与 CLI
     会话库也不是同一个存储。所以扩展在本包里只是"打开查看"的入口。

**明确不做的事**：不向 VS Code 扩展任务注入、不用 hub dashboard 当投递通道、不用 ACP
模式投递、不把 Roo Code / Kilo Code 当作回退（它们是独立分支，需要请另开适配器）、
不写用户级环境变量或注册表、不自动安装扩展或 CLI。

## 首次成功路径

1. 安装 CLI：`npm install -g cline`，确认 `cline -V` 有输出。
2. 登录/配置 provider：`cline auth`，或
   `cline auth --provider anthropic --apikey sk-... --modelid claude-sonnet-4-6`。
3. 在 Cline 的 Agent 卡片里点「重新扫描」，确认 CLI chip 变成"已安装"。
4. 填工作目录（本轮执行目录），需要续接时从会话下拉选一个已有会话。
5. 保存 Route，投递。回执与状态写在 Route 的 `dataDir`。

## 会话绑定规则

- 保存的是**完整 `sessionId`**（`cline history --json` 的 `sessionId` 字段），
  下拉显示 `metadata.title`，没有标题时用首条 prompt。
- 保存了 ID 就让 Cline CLI 用 `--id` 续接。CLI 拒绝该 ID 时，请刷新会话并重新选择。
- 只有名称的旧绑定按名称和工作目录查找，选择 `updatedAt` 最新的一条。并列时请选完整 ID。
- 未绑定或旧名称零匹配时可新建。适配器只从本次 `run_start.sessionId` 记录新会话 ID。CLI 未回传 ID 时，卡片会提示刷新并手动绑定原任务。
- 在卡片里手写新名称会先清空旧 ID，再按新名称查找/新建。
- 扫描、刷新状态、输入都不会创建会话；创建只发生在真实投递这一次提交点。

## Route 字段

| 字段 | 环境变量 | 说明 |
| --- | --- | --- |
| `clineBin` | `CLINE_BIN` | CLI 路径，留空走 npm 全局与 PATH |
| `clineCwd` | `CLINE_CWD` | 本轮执行目录（`--cwd`），投递前校验存在 |
| `clineSessionId` | `CLINE_SESSION_ID` | 完整会话 ID（`--id`） |
| `clineSessionName` | `CLINE_SESSION_NAME` | 无 ID 时按名称 + 工作目录查找 |
| `clineModel` | `CLINE_MODEL` | `--model` |
| `clineDataDir` | `CLINE_DATA_DIR` | 数据目录，留空用 `~/.cline/data` |
| `clineArgs` | `CLINE_ARGS` | 追加 argv（JSON 字符串数组） |

**注意**：本包不会传 `--data-dir`，因为该参数会让 CLI 自动进入沙箱模式；数据目录
只通过继承的 `CLINE_DATA_DIR` 环境变量选择。

**一次执行默认自动批准工具调用**。需要人工审批请显式加
`["--auto-approve","false"]`，但非 TTY 环境下需要审批的调用会被拒绝。

## 失败分类与下一步

| 现象 | 含义 | 下一步 |
| --- | --- | --- |
| `未检测到 Cline CLI` | PATH、npm 全局目录、Route 路径都没找到 | `npm install -g cline` 后重新扫描 |
| `未确认凭据` | 没读到 `providers.json` 里的非空凭据字段 | `cline auth` |
| `只检测到 VS Code 扩展` | 有扩展但无 CLI，扩展不能注入 | 装 CLI；或只把它当查看入口 |
| `读取 Cline 会话列表失败` | `cline history` 非零退出或输出不是数组 | 复制「诊断命令」跑 `cline doctor` |
| `工作目录不存在` | `--cwd` 指向的目录没了 | 在卡片里重选工作目录 |
| `退出码 N：...` | 真实执行失败，后面是 CLI 原文 | 看原文，多数是认证/模型/权限问题 |
| `超过 ...ms 未完成` | 超时被终止 | 用原提示词文件重试，或在 `clineArgs` 调 `-t` |

## 验证

```powershell
# 本目录类型检查
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.cline/tsconfig.typecheck.json

# 本包单测（四条环境路径 + 解析 + 投递编排）
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.cline/src/**/*.test.ts"
```

装好 CLI 后建议按这个顺序做真实烟测：

```powershell
cline -V
cline auth
cline --json --cwd "<workspace>" "RabiRoute adapter smoke test. Reply with: RabiRoute injection OK."
cline history --json --limit 5
# 用上一条返回的 sessionId 再投一次，确认是同一个会话而不是新建
cline --json --id <session-id> --cwd "<workspace>" "RabiRoute adapter repeat smoke test #2"
```

## 文件

- `agent-adapter.json` / `rabi.plugin.json` / `package.json` / `route-config.json`
- `src/clineDiscovery.ts`：安装/扩展/凭据/能力推导（纯函数可测）
- `src/clineSessions.ts`：`cline history` 解析、扫描映射、会话 resolver
- `src/clineCli.ts`：执行计划、子进程、回执、状态
- `src/clineDelivery.ts`：唯一投递编排（P0 resolver）
- `src/agentAdapters/`：扫描与管理接口
- `web/`：Agent 卡片、翻译、图标
