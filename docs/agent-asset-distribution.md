# Agent 资产分发：Skill / MCP / Hook

RabiRoute 是 Agent 端的配置中枢。本文只回答一件事：**装了哪个 Agent 端，Rabi 就把自己
的 skill、MCP、hook 投到它的全局目录——现在做到哪、怎么补齐、凭什么说目录是对的。**

## 一、现状矩阵

35 个 agent 插件，三项能力的实现数量：

| 能力 | 已实现 | 数量 |
| --- | --- | --- |
| Skill | codex、workbuddy、dsh | 3 / 35 |
| Hook | codex、workbuddy、dsh、antigravity | 4 / 35 |
| MCP | **无** | 0 / 35 |

判定依据：`GET /api/agent-adapters/skills?adapter=<type>` 返回 `ok:true` 即实现了
`skills.inspect`；其余端返回 `does not implement skills.inspect`。MCP 在 `src/` 内
检索 `installMcp` / `mcp.install` / `writeMcp` 均无命中。

## 二、已有机制（不需要重新设计）

skill 侧三层已经完整：

```
src/agentAdapters/agentSkillInstallation.ts      通用投影器（382 行）
  resolveRabiSkillSource(packageRoot)  源目录 → skills/<name>/SKILL.md 清单
  installRabiSkills({type, packageRoot, targetRoot, names})   写文件 + 落 .rabi-skill-lock.json
  inspectRabiSkills({packageRoot, targetRoot})                present / missing / stale
  autoSyncRabiSkills({type, packageRoot, targetRoot, signal}) fork 子进程 + 回执 + 审计
  projectLinks()                       把仓库相对链接投影成本机可用形式
```

每个端插件只需四件事（以 codex 为样板）：

1. `<type>SkillDirectory()` 返回该端的全局技能目录；
2. `<type>SkillInstallation.ts` 三行包装；
3. provider 挂 `'skills.sync'` / `'skills.inspect'`；
4. `start()` 里 `void autoSyncRabiSkills({...})` —— 安装与升级都会走到这里。

开关：`RABI_AGENT_SKILLS=off` 全局关闭。审计事件：`agent_skills_autosynced`。

hook 侧同一形状：`<type>HookInstallation.ts` + `'hooks.update'` 操作。
MCP 侧无任何实现，需要新建，不能沿用上述形状（每端配置格式不同）。

## 三、必须先解决的冲突：两套机制抢同一批目录

同一个技能名在同一个目标根里，现在有两种形态在打架：

| 机制 | 形态 | 谁在写 | 改动是否回写真源 |
| --- | --- | --- | --- |
| Rabi 投影 | 实体目录 + `.rabi-skill-lock.json` | `installRabiSkills` | 否，下次 sync 覆盖 |
| agent 私库 | junction → `~\.dsh\private-data\agent\skills\` | `link-agent-assets.ps1` | 是 |

**实测冲突（2026-12-13）**：`~\.workbuddy\skills` 里 13 个技能原本是 junction，
被 `POST /api/agent-adapters/skills/sync` 就地替换成带 lock 的实体目录。结果是
`private-data` 里那 13 份同名副本成为死副本——改它不会生效，也不会报错。

`agentSkillInstallation.ts` 的 `realPathWithoutLinks()` 对符号链接直接抛
`Linked path is not allowed`；`codexSkillInstallation.ts` 的注释也写明 Codex 对
链接的扫描不可靠。所以**投影目标不能是 junction**，这不是可以两全的事。

结论：**Rabi 投影器是分发权威，junction 只用于投影器不覆盖的技能名与端。**
同名冲突必须由清单裁决，不能靠谁先跑。

## 四、目标架构

### 4.0 先纠正方向：不该给 35 个端各写一份投影器

`~/.agents/skills/` 是 Agent Skills 生态的**跨客户端约定**（agentskills.io
`client-implementation/adding-skills-support`）：客户端的原生目录之外，再扫一份
`.agents/skills/`，则「别的合规客户端装的技能对你自动可见」。

规范原文的对照表：

| 作用域 | 路径 | 用途 |
| --- | --- | --- |
| 项目 | `<repo>/.agents/skills/` | 跨客户端互操作 |
| 用户 | `~/.agents/skills/` | 跨客户端互操作 |

明确点名读 `~/.agents/skills` 的端包括 Codex、Cursor、Copilot。所以：

- **共享根投一次，合规端全部可见**——这是「自动适配」的正解，不是把同一份技能往
  35 个目录各复制一遍。
- 原生目录仍然要投，但只补**不读 `.agents` 的端**（warp 读 `~/.warp/skills`、
  windsurf 读 `~/.codeium/windsurf/skills`、gemini 读 `~/.gemini/skills` 等）。

现状缺口：`~/.agents/skills` 已有 29 个技能，但 lock 是 **legacy schema**
（`type` 为 undefined、`installed` 为空、只有 `sourceHashes`/`installedHashes`），
且没有任何 adapter 认领它——属于旧版投影器的遗留，无人维护、会静默过期。

因此后续的正确做法是：**共享根由 manager 级统一投影一次**（不挂在某个 adapter 的
`start()` 上，避免 35 个 adapter 互相覆盖同一目录），各 adapter 只负责自己的原生根。

### 4.1 一张能力矩阵


新增 `src/agentAdapters/agentAssetTargets.ts`，把「端 → 目录」的判断集中一处，
各插件不再各写一份。每个条目带 `evidence` 字段，说明目录是从哪里确认的——
没有依据的端标 `unsupported`，不写文件。

```ts
type AssetTarget = {
  readonly type: string;
  readonly skills?: { readonly root: string; readonly evidence: string };
  readonly hooks?:  { readonly root: string; readonly format: string; readonly evidence: string };
  readonly mcp?:    { readonly root: string; readonly format: "json" | "toml" | "yaml"; readonly evidence: string };
};
```

### 4.2 技能目录与接入状态

`~/.agents/skills` 由 Manager 统一投影（`rabiSharedSkillRoot()` + `manager.ts` 启动序列），
覆盖所有读 `.agents` 的合规端。下表是**原生目录**的接入状态；标「共享根覆盖」的端不需要
单独的 `*SkillInstallation`，但保留独立投影也无害（原生根优先级更高、更可控）。

| 端 | 原生技能根 | 依据 | 状态 |
| --- | --- | --- | --- |
| codex | `~/.codex/skills` | 既有实现 | 已接 |
| workbuddy | `~/.workbuddy/skills` | 既有实现 | 已接 |
| dsh | `~/.dsh/skills` | 既有实现 | 已接 |
| gemini-cli | `~/.gemini/skills` | `GEMINI_CLI_OWNED_ENTRIES` | 已接 |
| iflow | `<iflow home>/skills` | `IFLOW_OWNED_ENTRIES` | 已接 |
| kimi-cli | `<kimi home>/skills` | `KIMI_CODE_DATA_ENTRIES` | 已接 |
| qwen-code | `<qwen home>/skills` | `QWEN_CODE_OWNED_ENTRIES` | 已接 |
| claude-code | `~/.claude/skills` | Claude Code 文档 | 已接 |
| copilot-cli | `~/.copilot/skills` | GitHub 文档：Personal skills 为 `~/.copilot/skills` 或 `~/.agents/skills` | 已接 |
| cursor-cli | `~/.cursor/skills` | Cursor 文档：User 层为 `~/.agents/skills` 与 `~/.cursor/skills` | 已接 |
| opencode | `~/.config/opencode/skills` | OpenCode 文档 Discovery 表 Global 来源 | 已接 |
| warp | `~/.warp/skills` | `warpDiscovery.ts:439` | 已接 |
| windsurf | `<windsurfHome>/skills` | `windsurfDiscovery.ts:314` | 已接 |
| minimax-code | 无自有目录 | `~/.minimax/AGENTS.md`：读 `~/.codex/skills`、`~/.agents/skills`、`~/.claude/skills` | 共享根覆盖 |
| kiro | `~/.kiro/skills` | Kiro 文档 Skill scope 表：Global 为 `~/.kiro/skills/`，且同层内优先于 `.agents` | 已接 |
| openclaw | `~/.openclaw/skills` | OpenClaw 文档：`--global` 安装目标 | 已接 |
| roo-code | `~/.roo/skills` | Roo Code 文档：Global 为 `~/.roo/skills/`，同层内 `.roo/` 优先于 `.agents/` | 已接 |
| goose | 无自有原生根 | goose 文档：`~/.agents/skills/` 是推荐标准，`.goose/skills` 仅向后兼容 | 共享根覆盖 |
| openhands | `.openhands/skills` 为 legacy | OpenHands 文档：User skills 推荐 `~/.agents/skills/` | 共享根覆盖 |
| amp | `~/.config/amp/skills` | Amp 文档优先级：`~/.config/agents/skills` → `~/.agents/skills` → `~/.config/amp/skills` | 共享根覆盖 |
| trae | 无公开文件目录 | TRAE 支持 Agent Skills，但官方只提供 Settings → Rule & Skills 的界面导入，未公开可写入的文件路径 | 无法投影 |

注意 Kiro 与 Roo Code 的共同点：**原生根在同层内的优先级高于 `.agents`**。这意味着光靠共享根
不够——如果用户机器上装了同名技能，会盖掉 Rabi 的。这两个必须接原生根。

反过来 goose / openhands / amp 都是「`.agents` 优先或唯一」，共享根就够，不必多投一份。

在 agentskills.io 的 Client Showcase 里**没有**条目、且本机目录也没有 `skills` 子目录的端：
aider、astrbot、cline、codebuddy、crush、device-agent、doubao-cli、grok-bot、kilo-code、
marvis、qoder、voice-assistant、zed、antigravity、antigravity-cli。
这些端不应强行造技能目录——它们的载体是 CONVENTIONS.md、插件体系或自研协议。

### 4.3 WebGUI 的声明（`rabiEnhancements`）

「Agent 能力支持列表」弹窗里「Rabi 直接增强」一列，读的是每个端 `agent-adapter.json`
的 `rabiEnhancements` 数组，**不会**从 `skills.inspect` 反推。所以接入投影之后必须在
manifest 里同步声明，否则功能已经能用、UI 上却是空的。

```json
"rabiEnhancements": [
  { "id": "skills", "label": "Skills" },
  { "id": "hook", "label": "Hook" }
]
```

已声明 `skills` 的 16 个端：codex、workbuddy、dsh、gemini-cli、iflow、kimi-cli、
qwen-code、claude-code、copilot-cli、cursor-cli、opencode、warp、windsurf、kiro、
openclaw、roo-code。

只有 `antigravity` 不标：它只有 hook 投影，没有技能投影。

`minimax-code`、`goose`、`openhands`、`amp` 虽然**没有自己的技能目录**，但它们都读
`~/.agents/skills`——那是 Rabi 自己投的共享根，技能确实由 Rabi 提供，所以必须标。

判据是「Rabi 投的技能这个端读不读得到」，不是「它有没有自己的技能目录」。早先按后者判断，
把 minimax-code 判成「不标」，是错的：`~/.minimax/AGENTS.md` 明确写着 MCode 读
`~/.codex/skills`、`~/.agents/skills`、`~/.claude/skills` 三个根。

新增一个端时，**这四处要一起改**，漏一处就是静默不一致：
`xxxSkillInstallation.ts` → provider 注册 → `start()` 里的 autoSync → `agent-adapter.json` 的 `rabiEnhancements`。



### 4.3 MCP：不能复用 skill 的形状

每端 MCP 配置的载体不同，矩阵必须逐端记录 `format`：

| 形态 | 例子 | 风险 |
| --- | --- | --- |
| 独立 json | kimi-cli `mcp.json` | 合并需保留用户已有 server |
| 主配置内嵌 | codex `config.toml` 的 `[mcp_servers]` | 编辑 TOML 会重排用户文件 |
| yaml | 部分 CLI | 注释丢失 |

硬要求：**只增删自己拥有的条目，保留用户已有内容与注释格式**，并用 idempotency key
保证重复安装不产生重复项。没有这一层的端宁可不做。

## 五、实施批次

1. **P0 收口**：把 `~/.agents/skills` 的归属确定下来；《SKILL-CONVENTIONS.md》与
   `agentSkillInstallation` 的表述统一（哪边是真源、junction 在哪些端还成立）。
2. **P1 技能扩端**：按 4.2 表接入 gemini-cli、iflow、kimi-cli、qwen-code、warp、
   windsurf、claude-code。每端 = 目录函数 + 三行包装 + 两行注册 + 一行 start，可批量做。
3. **P2 MCP**：先写 `agentMcpInstallation.ts` 与 kimi-cli（独立 json，风险最低）做样板，
   再逐个补,格式不同的端单独评审。
4. **P3 Hook**：按现有 4 端形状补，但各端 hook 机制互不通用，必须逐端读端方文档，
   不能批量化。

## 六、红线

- 写入前必须 `assertDirectory` 且确认目标在允许根内，禁止 junction / symlink 穿越。
- 不认识、超出白名单、digest 校验不过的文件，一律不动并保留现场。
- 安装失败只记录审计，不影响 adapter 可用（`autoSyncRabiSkills` 已如此实现）。
- 不修改用户级环境变量、注册表、外部应用启动参数。
- 没有目录依据的端不写文件。**猜错目录比不做更糟**：会在用户机器上留下垃圾目录。

## 七、会话能力覆盖（36 个端）

按桌面配置中各适配器的 `agent-adapter.json` 统计。当前电脑各插件声明的能力可在「Agent 服务 → Agent 能力支持列表」查看。

| 能力 | 覆盖 | 说明 |
| --- | --- | --- |
| 会话列表 | 34 | 由原端目录、适配器扫描或 ACP 提供 |
| 消息历史 | 31 | 通过原端记录或 ACP 读取 |
| 发送消息 | 31 | Codex、DSH、MiniMax Code 可指定插入或排队，WorkBuddy 可请求插入。另有 3 个端可复制草稿后手动发送 |
| 运行状态 | 30 | `reportAgentState` 进程级上报，由 `manager.agent-state-control@1` 汇总。其中 4 个人工交接端只能报告交接进度 |
| 查看子 Agent | 6 | codex / crush / qoder / warp / zed / opencode，界面并入增强标签 |
| 用量统计 | 9 | 适配器声明 `usageStatistics`，`manager.agent-usage` 读取原端报告的用量 |

判断支持范围时，核对实际的数据来源。

- 会话列表 → scan 结果里有没有 `sessions`
- 消息历史 → 能不能把消息投影成 `NativeThreadMessageEntry`
- 子 Agent → 会话数据里有没有父子关联（`parent_id` / `threads.members`）

### 当前限制

- `aider`：没有会话存储格式
- `marvis`：`transport: manual`，没有自动化通道
- `trae`：支持 Agent Skills，但只有界面导入，没有可写入的文件路径

### 新增一个端的最小步骤

1. 实现并验证端内操作。将已验收的能力写入 `agent-adapter.json`，由 Manager 插件发布对应字段。
2. 运行 `node scripts/generate-agent-plugin-metadata.mjs` 和 `node scripts/generate-agent-capability-defaults.mjs`。
3. 对照活动插件目录检查能力表，并从会话页验证实际行为。
