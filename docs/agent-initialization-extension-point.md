# Agent 端初始化扩展点

每个 `io.rabiroute.agent.*` 插件在自己那侧初始化对应的 Agent 软件：hook 配置、MCP 配置、UI 增强、集成配置。Rabi 只定义扩展点、调度与记录，不替插件决定怎么装。

本文取代「只做 MCP 安装层」的旧草案：MCP 是四类能力之一，不是独立机制。

## 扩展点在哪

不是新造的抽象，是现有两处的正式化，仓库里已有先例：

1. **operation 表** —— 插件 `createManager` 返回对象的键值，例如 codex 的 `'hooks.update'`、`'skills.sync'`、`'skills.inspect'`。setup 界面的手动按钮调这里。
2. **`start()` 钩子** —— 适配器启动后执行。codex 已经在里面 `void autoSyncRabiSkills(...)`：后台异步、失败只记录审计、不影响适配器可用。自动初始化照这条路走。

新增的是**统一的步骤契约与调度器**，让四类能力共享同一套幂等、顺序、失败隔离与状态语义。

## 步骤契约

`src/agentAdapters/agentInitialization.ts`：

```ts
type AgentSetupKind = "hooks" | "mcp" | "ui" | "integration";

type AgentSetupStep = {
  kind: AgentSetupKind;
  /** 本机是否装了这个 Agent 端；false 时整步跳过，不记失败 */
  detect(): Promise<boolean>;
  status(): Promise<AgentSetupState>;   // unsupported | absent | installed | missing | outdated | failed
  install(): Promise<{ changed: boolean; message: string; requiresRestart?: boolean }>;
  uninstall?(): Promise<{ changed: boolean; message: string }>;
};
```

插件只实现这四个方法，其余由共享层保证：

- **固定顺序** `hooks → mcp → ui → integration`。hook 先落地，MCP 再挂；传进来的数组顺序不影响执行顺序。
- **失败隔离**。单步抛错只记录并继续，后续步骤照跑，适配器不因初始化失败而不可用。
- **幂等**。`status` 为 `installed` 且指纹一致时返回 `unchanged`，不重写文件、不弹重启提示。
- **未装即跳过**。`detect` 为假时 `skipped`，不污染失败统计。
- **审计**。每步写 `recordDataMutationAudit`：`agent_<kind>_initialized` / `_unchanged` / `_initialize_failed`。
- **总开关**。`RABI_AGENT_AUTOSETUP=off` 关后台自动初始化；手动入口不受影响。

`inspectAgentSetup` 给 setup 界面做只读汇总，不碰文件。

## 各能力怎么做

单步内部不要绕过既有的写入边界。一个能力一类边界，调度器只管跨能力的顺序与隔离。

| 能力 | 写入边界 | 说明 |
|---|---|---|
| hooks | `runHookInstallation` | 已有；antigravity / codex / dsh / workbuddy 四个实现可参照 |
| mcp | `runMcpInstallation` + `mcpEntryFingerprint` / `isManagedMcpEntry` | 新增；servers 端点与归属标记 |
| ui | 由插件自定 | 例如桌面宠物、状态栏增强；同样要能卸载 |
| integration | 由插件自定 | 例如 MCP 之外的桥接配置、CLI 别名 |

### MCP 那一类的具体约定

- 键名固定 `rabi`，不随版本变。
- 写入项带 `_rabiManaged: true`；卸载只删带标记的项，用户手配的同名项永不覆盖、永不误删。
- 装之前把原配置备份到 `data/agent-setup-backups/<type>/`。
- 需要重启的端，`requiresRestart: true`，状态显示「待重启」，不得宣称已可用。
- 优先 stdio（本机 `versions/<release>/apps/rabi-mcp/knowledge-mcp.mjs` + 自带 `node.exe`）。Streamable HTTP 需要 `RABI_MCP_HTTP_TOKEN`，明文不进 Agent 端配置。

## 现状

| 能力 | 服务端 | 安装到 Agent 端 | 覆盖 |
|---|---|---|---|
| hooks | — | 已有 | 4 / 30 |
| mcp | 已有（`apps/rabi-mcp`） | **无** | 0 / 30 |
| ui | — | 零散（desktop-pet 等） | 视插件 |
| integration | — | 零散 | 视插件 |

Rabi 本身已经是 MCP 服务：stdio 与 Streamable HTTP 双传输，默认 `rabi_categories`、`rabi_list`、`rabi_search`、`rabi_describe`、`rabi_call`、`rabi_session` 六个工具，另有知识工具兼容名与 `rabi_computer_handoff`。见 [Rabi MCP](../apps/rabi-mcp/README.md)。

## 落地顺序

**P0 — 契约 + 三个可验证的端**

1. `agentInitialization.ts` 调度器（已落）+ `mcpInstallationShared.ts` 写入边界（已落）。
2. Claude Code（`~/.claude.json` 的 `mcpServers`）、Codex（`~/.codex/config.toml` 的 `mcp_servers`）、DSH（`~/.dsh/cordis.patch.yml` 插 `mcp-manager`）。
3. 验收：装完在对应 Agent 端里能看到 `rabi_*` 工具并成功调用一次。

**P1 — 扩到其余 CLI 类**

cursor-cli、gemini-cli、qwen-code、iflow、kimi-cli、opencode、crush、amp、cline、roo-code、kilo-code、qoder、copilot-cli 等。每台先核官方配置文档再写适配，不猜路径。

**P2 — 界面与策略**

setup 界面开关与批量安装、失败原因展示、新增端接入的默认策略。

## operation 入口

setup 界面与自动化脚本只调 operation，不自己拼配置：

| operationId | 作用 |
|---|---|
| `setup.inspect` | 四类能力的只读汇总 |
| `setup.hooks.update` | 已有 `hooks.update` 的别名，保持兼容 |
| `setup.mcp.update` / `setup.mcp.remove` | 装 / 卸 MCP |
| `setup.ui.update` / `setup.integration.update` | 其余两类，视插件是否实现 |

按钮状态完全由 `setup.inspect` 驱动，前端不做本地推断。

## 风险

- 配置形态差异大，逐个核文档，P1 清单是变量不是承诺。
- 部分端需重启；装完不重启就是假交付。
- 自动装会写用户配置，因此必须有归属标记、备份与卸载。
- 同一 Agent 端可能被两个 Rabi 实例同时改：写入前读 revision，冲突重试一次再报错，不裸写。
