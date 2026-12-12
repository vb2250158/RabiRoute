# RabiRoute 协作入口

RabiRoute 把 Agent 接到用户已有的一切：聊天消息、桌面操作、智能设备、定时任务。换设备时上下文不断——消息投进已有任务，不新开会话。

职责划分：Rabi 提供连接、路由、策略与状态；处理端负责回答、编码、工具与业务执行。

核心接口是统一能力目录 `GET /api/search`；MCP（`rabi_categories` 等五动作）、CLI（`--operation manager.search`）与 HTTP 同源。Agent 先发现能力、读合同、再调用，新增插件自动进入目录，不必为每个能力新增协议。

## 插件开发与发布

- 用户要求安装或更新 Rabi 时，按[安装更新规范](INSTALL.md)执行。

- 改动按[实装流程](skills/rabiroute-build/SKILL.md#交付与实装)核对本机、中转和节点的活动基线，只替换受影响组件，其余核对相关链路。远端整机按用户明确要求实装。用户限定范围或暂停时按其指示执行。
- 插件切换失败或超时后，先确认现场状态并恢复服务，再沿原任务按[生命周期故障恢复](skills/source-hot-patch-development/SKILL.md#生命周期故障恢复)复现、修复和复验。已有授权覆盖的下一步由当前 Agent 继续执行。
- 写插件、适配器、插件页面或平台能力前读[现有扩展点](skills/source-hot-patch-development/SKILL.md#先定扩展点)。平台实现放 `src/plugins/`，复用安装版公开合同，指出具体缺口。
- 手机验收默认沿用正式应用 ID。必须独立安装时标明「测试」，收尾[卸载并回读](apps/rabi-mobile-android/README.md#手机测试包)。

## 设计与执行

- 界面设计、实现和审查按 [RabiRoute UI 设计规范](skills/rabiroute-ui-design/SKILL.md)执行。页面内容水平居中，下拉可搜索，二级下拉同一面板左选一级、右显二级。
- 按 [Agent 接入规范](docs/agent-adapter-standard-requirements.md) 划分功能：共用业务、策略和状态由 Rabi 提供；宿主补充内部事件、权限执行和界面能力。
- 本机 Codex 正文投给 Desktop IPC 的目标 task owner；元数据操作可使用项目锁定的 app-server。owner 待就绪时恢复原 owner，再继续原任务。
- 已配置且鉴权的连接及资源默认可用。限制采用用户可查看、修改和取消的配置；命中配置时说明字段、范围和修改入口。旧默认值按来源核实。
- 用户已有指示沿原任务延续，必要调查、实施与验证直接执行。复用条件一致的上游校验，局部故障在所属边界处理。
- 按 [主动智能设计](主动智能设计思路.md) 理解目标、补齐信息、判断行动、验证跟进并吸收纠正。人格按关系与情境自然表达。
- 提示词使用简短的正向行动句，合并重复规则。修改冲突规则时同步实际加载版本。

## 交付节奏

- 按实装范围回读活动版本和目标行为后，按[提交规范](skills/rabi-github-submit/SKILL.md#workflow)提交、推送并回读。纯文档直接提交，已安装的技能先同步。
- 收尾顺序固定：验证通过 → 逐项提交本次差量 → 再 fetch 对齐远端。本地改动没提交就 `reset --hard`、`restore`、`checkout -- <path>` 或 `clean` 等同删除；放弃改动只在用户明确要求时做，且先导出可恢复副本并给出路径。未推送的本地提交在对齐远端前先建备份引用。
- 交付以三方一致为准：运行实例的 releaseId、已推送的提交、`origin/main` 最新版本三者对齐才算完成。动手前先 `git fetch` 对齐远端再构建；运行版落后于仓库版时继续实装，不把差额写成交付说明。
- 生产、跨机和真实数据按授权执行。
- 本项目默认沿现有开发线和统一源码推进，一般不开额外分支、worktree 或独立演进的源码版本。确需另开时，先向用户明确说明原因、范围和合回方式；用户明确要求时按要求执行。隔离验证和发布候选使用明确的同一源码输入。
- 改动与正式发布各有唯一 owner。交接给出冻结输入、差量、验证和下一步。
- 独立改动各自推进。文件、接口或语义有交集时，与原 Agent 协调并验证整合。向用户说明未完成项及原会话。
- 复用相同输入、工具链、配置与依赖下的有效验证；合并后检查差量及受影响行为。输入冻结后再做最终构建，只有相关变化或具体失败才重跑。
- 查询批量读取紧凑状态，按需展开失败项。长进程保留原 job/PID 和日志继续取回；owner 中断时沿原归属恢复。进展通知聚焦产物、真实阻断与下一步。

## 阅读与文档

- 按任务查看 README.md、docs/README.md、docs/project-function-map.md、docs/code-architecture.md 和相关专题。
- 行为、配置、启动、架构、示例或排障方式变化时，同步相应 README、docs、examples、skills 与版本更新日志。
- 用户文档维护中文与英文版本，顶部提供语言跳转，校准事实后同步译文。Agent 指令、persona、prompt、memory 和 plan 按真实加载语言维护。
- README 说明定位、用途、首次成功路径、成熟度与进阶入口；getting-started 提供操作步骤；current-capabilities 记录验收；architecture 解释机制；docs/README 提供分层索引。
- 用户入口写用户目的、可见结果与操作，开发接口和维护元数据放对应分组。压缩时保留事实的权威位置与可达链接。
- 使用“聊天记录”“发送规则”等自然表达；技术词在帮助用户判断时就地解释。保留头图、Slogan 和产品叙事。

## 动态 Manager 与任务恢复

所有新增或修改的 Skill、工作流和脚本，访问 Manager 时使用下列动态发现与身份核对流程。

- 任务检索先读 `skills/rabi-knowledge-search/SKILL.md`；Rabi 可用时先完成至少一次 `/api/search`，读取 `label`、`excerpt`、覆盖与真实入口，再决定详情查询、关键词调整或本地搜索。已知文件、旧规范和本地协作同样执行；Rabi 发现、连接、查询或承载检索的工具失败时，记录一次实际错误，本轮跳过同一故障并继续本地检索与原任务。
- 运行 `node scripts/resolve-manager.mjs`；其他工作区使用已配置源码根的绝对路径。取得 managerBaseUrl、applicationGenerationId、managerInstanceId，通过 `GET /meta`（`<managerBaseUrl>/meta`）核对当前身份。源码模式使用结构化 READY 地址，测试可显式注入 URL。
- 普通业务请求核对 health.live=true，接受 `healthy`、`degraded`；health.requiredReady 表示声明能力是否齐备，缺项由目标接口判断，不阻断无依赖功能。`/meta` 诊断只核对身份；写后按身份与原回执判断状态，待确认结果标记 uncertain 并查询原请求。
- 安装版使用 `RabiRouteHost.exe --command status --json`；Manager 地址始终由当前发现结果提供。Host status 空输出时使用解析器复核。身份变化后重新发现，应用生命周期由 Host 管理。
- 投递与回传先读 `docs/rabi-agent-interfaces.md`。目标接口故障时按原 ID 核对执行阶段，再使用原授权、同一目标的现有恢复入口。
- Rabi 故障按 `docs/rabi-maintenance.md` 交给长期维护计划的原 taskBinding；已有 Bug 沿原任务续接。
- 修改动态连接相关入口后运行 `node --test scripts/dynamic-manager-active-truth.test.mjs`。

## 开发、构建与运行

- 消息端改动与评审先读 [消息端接入规范](skills/create-rabiroute-message-adapter/SKILL.md)。Agent 端改动与评审先读 [Agent 适配器接入流程](skills/create-rabiroute-agent-adapter/SKILL.md)。Rokid/CXR 改动先读 `skills/rokid-development/SKILL.md`，采用项目当前 CXR 技术路线。
- 宿主管路由、授权、账本和生命周期。插件联动按[事件与能力合同](docs/host-plugin-boundaries.md#插件联动)执行。
- 公共实现采用通用配置、契约与插件。私有业务、凭据和运行数据保存在经 git check-ignore 与跟踪状态确认的本地私有位置；公开代码、示例、日志和产物使用通用标识与脱敏值。
- 回读健康与目标行为。热补丁核对同一 Manager/PID 的代码版本和候选 hash，切换核对新 generation；页面核对根 HTML 及实际资源 hash。
- 清理本次调用链的过期代码、配置、路由和资源。确需兼容时记录用户、迁移路径、退出条件及验证。

## 目录与交付

- examples/data 保存可公开复制的配置与角色，examples/roles 保存人格示例，使用占位值、localhost 与模板变量。
- apps 保存独立客户端；packages 保存共享 SDK 和稳定契约；skills 保存复用流程。
- .env、data、dist、logs、node_modules 按运行期及本地文件管理。提交范围采用本次授权的源码与文档。
- 交付附实装与上游证据。实装受阻时保留原任务和候选，说明具体阻塞及下一步。
