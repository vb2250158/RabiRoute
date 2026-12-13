# Agent 端 MCP 自动接入

本文定义 RabiRoute 如何把自己作为 MCP 服务接入本机各 Agent 端：自动发现、自动安装、手动开关与卸载。当前仓库已有 MCP 服务端与 hook 安装两条独立链路，缺的是把两者接起来的那一层。

## 结论先行

1. **Rabi 本身已经是 MCP 服务。** `apps/rabi-mcp/knowledge-mcp.mjs` 通过官方 MCP SDK 提供 stdio 与 Streamable HTTP 两种传输，默认六个通用工具（`rabi_categories`、`rabi_list`、`rabi_search`、`rabi_describe`、`rabi_call`、`rabi_session`），另有知识工具兼容名与 `rabi_computer_handoff`。安装版产物位置：`versions/<release>/apps/rabi-mcp/knowledge-mcp.mjs`。详见 [Rabi MCP](../apps/rabi-mcp/README.md)。
2. **缺的是安装层。** 目前没有任何代码把 `rabi-mcp` 写进 Agent 端的 MCP 配置，30 个 `io.rabiroute.agent.*` 插件里 MCP 相关文件数为 0。
3. **hook 已经验证过这条路。** `runHookInstallation` 提供去重与审计边界，antigravity / codex / dsh / workbuddy 四个插件各自实现安装器。MCP 安装照同一条路走，不另造机制。

## 现状矩阵

| 能力 | 服务端 | 安装到 Agent 端 | Agent 覆盖 |
|---|---|---|---|
| Hook | — | 已有 | 4 / 30 |
| MCP | 已有 | **无** | 0 / 30 |
| Skill | — | 已有（`agentSkillInstallation`） | 视插件声明 |
| UI 增强 | — | 部分（desktop-pet 等） | 视插件 |

## 目标结构

三层，逐层收窄职责。

### 1. 能力声明：写在插件 manifest

不新增平行清单，扩展 adapter manifest：

```ts
type AgentMcpCapability =
  | { supported: false }
  | {
      supported: true;
      /** Agent 端配置文件形态，决定由哪个写入器处理 */
      format: "json-mcpServers" | "toml-mcpServers" | "yaml-cordis-patch" | "custom";
      /** 相对用户主目录，或绝对路径模板 */
      configPath: string;
      /** Agent 端识别 MCP 的键名习惯，例如 mcpServers / mcp_servers */
      entryKey: string;
      /** 写完是否必须重启 Agent 端才生效 */
      requiresRestart: boolean;
      /** 是否支持 Streamable HTTP（否则只用 stdio） */
      transports: ReadonlyArray<"stdio" | "streamable-http">;
    };
```

`format: "custom"` 留给配置文件形态非常规的端，由插件自己实现读写。

### 2. 安装器：每插件实现，共享边界

新增 `mcpInstallationShared.ts`，与 `hookInstallationShared.ts` 同构：

```ts
export type McpInstallResult = { message: string; changed: boolean };

export function runMcpInstallation(
  rootDir: string,
  type: string,
  operation: () => Promise<McpInstallResult>,
): Promise<McpInstallResult>;
```

职责：同 key 去重、串行化、写 `recordDataMutationAudit`（`agent_mcp_updated` / `agent_mcp_update_failed`），不碰文件。

写入器按 `format` 分派，先实现三个高频形态：

- `json-mcpServers`：读取 → 保留未知键 → 只改 `rabi` 这一项 → 原子写回。
- `toml-mcpServers`：用仓库既有 TOML 依赖读写，不手搓字符串。
- `yaml-cordis-patch`：DSH 的 `cordis.patch.yml`，插入或替换 `mcp-manager` 条目。

### 3. 编排：启动异步初始化 + UI 按钮共用一条入口

启动链路（与现有 agent 扫描同一条异步队列，不新起线程）：

```
Manager 启动
  └─ 逐个 agent 插件后台初始化（现有行为）
       ├─ 探测本机是否装了该 Agent 端（现有 scan）
       ├─ 命中 → 建立关联（现有）
       ├─ hook 安装完成
       └─ 若 mcp.supported 且未安装 → runMcpInstallation
```

三条硬规则：

- **幂等。** 已安装且 entry 指纹一致 → 直接返回 `changed: false`，不重写文件、不触发重启提示。
- **不覆盖。** 键名固定 `rabi`。若该键已存在但内容不是本机身份写的那份，报错并让用户确认，不静默覆盖。
- **可判定归属。** 写入的 entry 带 `_rabiManaged: true` 与 release 标识；卸载只删带标记的键。用户手配的 `rabi` 不会被误删。

新增 operation（`manager.personas` 之外的 `manager.agents.mcp.*`）：

| operationId | 作用 |
|---|---|
| `manager.agents.mcp.status` | 每台 Agent 端：支持与否、已装与否、entry 指纹、是否需重启 |
| `manager.agents.mcp.install` | 安装或修复单台 |
| `manager.agents.mcp.uninstall` | 卸载，只删标记项 |
| `manager.agents.mcp.events` | 状态变化订阅，供 setup 界面刷新 |

setup 界面按钮只调这三个 operation，不自己拼配置；按钮状态完全由 `status` 驱动。

## 落地顺序

**P0 — 能验证的最小闭环**

1. `mcpInstallationShared.ts` + 三种写入器。
2. Claude Code（`~/.claude.json` 的 `mcpServers`）、Codex（`~/.codex/config.toml` 的 `mcp_servers`）、DSH（`~/.dsh/cordis.patch.yml`）。
3. 用本机真实安装的 `versions/<release>/apps/rabi-mcp/knowledge-mcp.mjs` 验证：装完在对应 Agent 端里能看到 `rabi_*` 工具并成功调用一次。

**P1 — 扩到其余 CLI 类**

cursor-cli、gemini-cli、qwen-code、iflow、kimi-cli、opencode、crush、amp、cline、roo-code、kilo-code、qoder、copilot-cli 等。每台先核对官方配置文档，再写适配；不猜路径。

**P2 — UI 与策略**

setup 界面开关、批量安装、失败原因展示；新增端接入时的默认策略（默认自动装，还是首次询问）。

## 风险与取舍

- **配置形态差异大。** 每台端路径与格式都不同，必须逐个核对官方文档。P1 的清单是变量，不是承诺。
- **部分端需重启。** `requiresRestart: true` 的端装完不能立即宣称可用，状态里要显示「待重启」，否则是假交付。
- **自动装会写用户配置。** 必须留卸载与归属标记；首装前把原文件备份到 `data/mcp-install-backups/`。
- **HTTP 传输的鉴权。** Streamable HTTP 需要 `RABI_MCP_HTTP_TOKEN`，不能明文进 Agent 端配置；优先用 stdio 本地通道，HTTP 留给显式开启的远端场景。
- **并发写入。** 同一 Agent 端可能被两个 Rabi 实例同时改，写入前读 revision，冲突时重试一次再报错，不裸写。
