<!-- docs-language-switch -->
<div align="center">
<a href="./code-architecture_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# RabiRoute 代码架构

宿主/插件职责、定义与存储、Web资源、桌面换版及局部失败边界见 [宿主与插件边界](host-plugin-boundaries.md)。

页面资源的校验由 `WebPatchService` 按版本统一拥有。同一版本的并发请求复用正在进行的校验，完成后复用原缓存；失败仅清除该次校验，后续请求可重新尝试。

聊天记录 JSONL 是正式数据，`personaChatHistoryIndex.ts` 的 SQLite 检查点、任务摘要和往来任务关系均为可重建投影。原追加拥有者串行写入；同一文件增长时只读取检查点后的完整行，替换、截短或已记录边界变化时重建。分页沿物理写入位置而非消息时间排序；历史标题搜索保留原语义。局部坏行不阻断其他记录，已知同 ID 的坏记录只影响该次重放。

完成 Hook 的文件状态缓存归 `CodexHookContextService`，以文件版本失效，读取投影不允许外部修改共享快照；修改后先完成原子写入，再发布新缓存。它不拥有第二份正式状态，也不新增轮询。

源码及资源归属见[插件源码目录](plugin-source-layout.md)，稳定存档与升级见[插件存档](plugin-storage.md)。

消息端的运行实现、管理操作、配置卡片和扫描由各自插件包拥有。`plugins/profiles/desktop.json` 声明默认实例；`PluginProfileSettings` 在独立的实例文件中持久化用户覆盖，不改安装包的默认 Profile。坏实例设置只影响该实例，正常插件仍可列出和使用。QQ 的配置、进程控制和守护已合并进 NapCat 消息端插件；米家与语音服务的实现也随自己的包构建，不由控制面注入平台类。语音消息端和共享语音服务分别启停，移动消息端与共享连接传输分别拥有生命周期。

消息端包在 `route-config.json` 声明自己负责的 Route 字段、运行字段映射与回退依赖。只改这些字段时，原目录 CAS 队列将不可变快照交给常驻 Gateway，原生插件 owner 准备新实例、发布并排空旧实例，其他消息端保持运行。主 Agent 选择、成员列表、远端目标、计划助手配置、公共管道及未声明字段仍按真实依赖闭包重启 Gateway。Agent 包的连接、密码和普通直接投递绑定可局部更新。使用本机 Codex 作为主 Agent 时，模型和推理强度随会话绑定一起采用同一个快照。已提交的投递保留受理时的会话、工作目录和执行选项，后续消息使用新配置。Codex Desktop 仍需支持把这些选项应用到原会话。DSH 消息处理绑定可在原 Gateway 内交接，处理池等待原写入完成后读取最新绑定。记忆整理及未声明作用域交接的共享 worker 继续按原生命周期更新。启动快照在 Route 私有运行目录按进程代际保存，环境变量只传路径和摘要。Gateway 一次读取并冻结，后续更新复用原进程标准管道。

配置持久化与运行生效分别回读。原子进程、代际、操作 ID 与前后版本共同限定 ACK；丢失 ACK 只查询原操作，后台目录回读不暗中重试已拒绝配置。入口不可用警告与配置版本分开，不以无关坏入口拒绝正常更新。平台外发也走原生插件能力：同一回复的上传、附言、凭据和回执共用原请求租约，关闭插件后拒绝新外发并等待已受理工作结束。SDK 的外发操作名可扩展，具体协议与校验归平台包。

Agent 端同样按平台独立成包：Codex、DSH、Copilot CLI、Claude Code、OpenClaw、Qoder、opencode、CodeBuddy、Cursor CLI、Gemini CLI、Trae、Aider、OpenHands、Cline、Qwen Code、iFlow、Windsurf、Kimi CLI、Goose、Crush、Amp、Marvis、AstrBot、WorkBuddy、Antigravity、Device Agent 与 Grok Bot。每包发布执行能力、管理操作、发现与扫描及配置卡片，宿主沿原插件 generation 和启用设置解析当前能力；平台类型与 capability 显式对应，保留旧配置中的类型大小写。

Route、主 Agent 选择、任务身份、创建预留和投递账本仍由原宿主拥有。停用插件保留已有目标与配置，不自动改投另一会话；缺失卡片仅在本卡显示不可用。扫描按插件隔离执行和结算，页面进入或显式刷新才扫描；查询健康、展开卡片和保存配置不触发扫描。各平台继续使用真实执行 owner，不建立备用 Runtime，也不停止外部桌面应用。

左侧栏底部的[插件页](user-guide/plugins.md)参考 DSH 的列表与详情交互，读取原生插件实例的真实状态。`src/manager/pluginManagement.ts` 复用原生 generation、发布记录和退役诊断；启用设置与实际运行状态分别展示。应用生命周期持有插件管理、身份/健康、目录、事件流和静态页面入口，业务核心停用后仍能恢复；业务接口继续归原插件，未另建一套业务路由或状态。

已连接主机的现状与目标见[远端 Agent 架构](connected-host-agent-architecture.md)。`src/manager/managerPeerRuntime.ts` 组合现有 Peer 候选及 operation，控制面保留配置与 active 指针，原插件 owner 负责发布、回滚和退役；本轮另接入 `ManagerLocalComputer`，直接复用连接器的平台服务与原终端重放/SSE；`peerAgentEndpointBridge.ts` 复用原 prepared delivery 和回执，A 原投递账本保持唯一正式意图。源码接线与运行、安装版及真实双机验收分别记录。

开发候选验证复用现有发布 owner，匹配测试与候选内容绑定，不持有第二套发布状态；网关诊断的业务 handler 位于独立插件，宿主仅暴露稳定运行事实。消息记录与派生索引的唯一真源、稳定写入顺序及故障边界见[消息检索](message-history-search.md)，开发准入与证据复用见[开发候选验证](developer-candidate-admission.md)。源码实现不等于安装版生效。

Windows Bootstrap 仅按 `current.json` 定位本地版本并加载 Host Core；启动链不读取发布清单，也不执行整包枚举或逐文件哈希。旧生命周期文件检查为日志告警，检查或日志异常不阻断 Host；不再保留因清单差异或旧文件存在而终止整个应用的启动入口。构建和安装工具的产物清单仍用于离线交付。具体边界见 [Windows 启动与打包](windows-launcher-and-packaging.md#启动按需加载)。

通用投递复用原客户端持久队列、Manager 记录和真实任务 owner；CLI 退出与断线不清除已受理责任。实现边界、状态及当前验收范围见[可靠 Agent 投递](reliable-agent-delivery.md)。

远端电脑凭据与整台实例的启用开关由 `lanAgentAuthority.ts` 唯一持有（schema 2）；一次迁移先保存私有恢复快照，再清除旧逐 Agent 授权及会话声明。已有会话时记录类型和完整 Id；没有会话时记录真实节点或本机连接，目录不授权也不选择默认会话。实例默认启用，启用后使用全部公开接口，无需浏览器登录。详见[连接使用](connection-access.md)。

## WebGUI 与桌面如何共用外观

首页和会话页共用目录。选择会话沿用原电脑、处理端、项目和线程，远控沿用设备的能力与渲染设置。菜单只存入口标识，展示时与当前插件目录合并。浏览器本地保存首页媒体和导航偏好，切换主机主题时保留个人布局。

主机保存主题声明。WebGUI 把声明应用到 CSS 变量和 Vuetify 调色板，插件使用同一组表面、前景、边框和状态色。Qt 将对应颜色用于托盘和窗口。仅提供 Web 外观的插件保留桌面端原有主题。媒体内容和远端画面不经过界面调色。

桌面插件持有组件库。`GET /api/desktop/widgets` 返回版本与条目，照片按组件 ID 单独读取。`PUT /api/desktop/widgets` 用上次读到的 `previous` 修改一项。遇到版本冲突，先重新读取并核对本次修改。组件包只含内容和设计。内置开关与点击操作沿用各自的设置接口。本机托盘在后台读取已保存的组件，按 ID 复用窗口，关闭时释放对应资源。详见[组件模型](../widgets/README.md)。

## 远端 Agent 主程序与托盘

完整构建会先编译各插件的页面，再刷新远端 Agent 运行包。运行包内各插件的模块清单、入口和页面资源与 `dist/plugins/packages` 中对应的文件一致。刷新失败时保留上一次的构建完成标记。单独构建 Web 外壳不会改动 Agent 运行包。

`apps/rabi-agent/rabi-agent.mjs` 中的稳定启动器是远端唯一主程序，持有单实例租约、连接器/更新候选子程序、Windows 托盘子程序及启动设置写入权。首次接入直接在本进程进入该 owner，不保留另一层常驻 bootstrap。`lib/desktop-presentation.mjs` 的表现桥序列化进稳定启动器，启动 `desktop/tray.ps1` 子程序；窗口在该托盘子程序内创建。托盘只经 stdin/stdout 消费脱敏快照和提交受支持命令，不读配置或联系 Manager。连接器通过 IPC 发布真实状态；不以轮询或扫描宿主获取变化。停止主程序等待全部所属子程序退出后释放租约；主程序意外结束时连接器的 IPC disconnect 和托盘的管道 EOF 结束子程序。单次 CLI 客户端经既有身份核验通道请求同一 owner，不拥有运行状态。签名发布清单纳入托盘脚本及其图标；旧节点下次正常启动采用新 owner，不重建节点或任务身份。Windows 实现和本机隔离验证见 [Rabi Agent](../apps/rabi-agent/README.md)。

Linux 源码 Host 由 `scripts/linux-host.mjs` 和 `scripts/lib/linux-host-runtime.mjs` 拥有：复用 Manager 的 READY/健康身份合同，以内核 `flock` 保证同用户单实例，使用仅回环的当前进程控制接口。`src/linuxHostParent.ts` 在父 Host 的 IPC 断开后请求 Manager 正常退出。界面复用 WebGUI，不替代 Windows 托盘或 Qt 功能；运行和容器边界见 [Linux Host](linux-host.md)。

家庭设备遥控由 `vacuumRemote.ts` 唯一持有会话和松键序列，WebGUI 与 Agent 共用 Manager 接口；暂停读回、初始化等待、HA 独立计时器与退出协调见[设备 API](home-device-agent-api.md)。

完成连接鉴权后即可使用已提供的接口，不再增加逐功能或逐角色授权。发送按实际目标、消息格式和幂等回执合同执行；来源信息只记归属。详见[连接与接口使用](connection-access.md)。

家庭设备简化参数合同在 `src/shared/homeMediaContract.ts`；`src/plugins/io.rabiroute.manager.xiaomi-home/src/integrations/xiaomiHome/entityActions.ts` 从实时 HA 服务、目标 feature 与实体参数派生通用动作目录、revision 和 Schema，并校验调用。设备客户端与持久回执由同目录 `managerApi.ts` 唯一持有；通用动作与简化动作共用执行和回执链，不新增旁路或逐设备权限。音箱便捷播报仍显式绑定到通知实体。WebGUI 不持有 HA 凭据，Agent 使用[设备接口](home-device-agent-api.md)。

0.3.22 连接合同：同一 RabiLink 应用已鉴权设备默认使用 PC 实际提供的全部服务。设备固定公钥与应用作用域继续复核；知识读写复用 Manager 接口，无额外 MCP 密钥或知识 grant。旧逐服务权限字段和知识表单已退役。实现与迁移见[通用连接](rabilink-peer-tunnel.md)及[知识运行合同](rabilink-knowledge-runtime.md)。

设备接入边界已调整：手表、手环和眼镜在移动端记录系统设置，由记录系统统一投递事件。PC 独立设备入口已移除；下文旧设备协议仅作兼容维护，实施与退出条件见[移动端记录与事件边界](mobile-recording-event-boundary.md)。

`webPatchCatalog.ts` 校验不可变候选；`WebPatchService` 通过既有 generation 串行边界原子保存指针和回执；`WebPatchWatcher` 消费完成标记。Host 命令复用身份校验与审计，客户端按文档版本请求模块。容量和旧入口退出条件见[Web 热补丁](web-hot-patches.md)。

Android 全天记录整合正在实施：`RabiConversationService` 是手机/眼镜/健康的唯一协调 owner，旧独立本地音频、录像及设备状态 service 已移除；视频降为普通 controller，音频统一 durable spool 并冻结 record/source/route/policy，健康 controller 受总许可与采集窗口限制。`AllDayRecordingSettings` 将 audio/video/health 模式与 running 分离，唯一常驻状态通知不再被普通消息覆盖。视频停止后才派生音轨，不是实时视频转写。PC 仅转写能力/worker 围栏及 captureId 只读关联已接入源码；不支持时 deferred，不回退 Agent。手机人工刷新按 processedAt 最近24小时最多200条，无ID不猜。健康只统一采集/状态、完整历史仍PC；autoResume内部false、开机暂停，自动恢复未实现。新记录不按传输 ACK 保留期限自动删除，自动滚动删除尚未完成。源码变更不等于构建/安装/长稳通过；见[当前界面边界](rabilink-mobile-recording-ui.md)与[完整设计和验收](rabilink-all-day-recording.md)。

通用跨 PC 连接由 `src/peerTunnel/` 拥有：认证、三线路选择、流复用、RTT 和请求转发。语音页面使用同一目标选择，设备采集与播放保留本机归属。见[通用连接](rabilink-peer-tunnel.md)。

Manager 内部 HTTP 转发由 `src/shared/internalManagerHop.ts` 证明来源；公开 generation、loopback IP 或裸代理请求头均不能证明设备身份。已鉴权的传输 owner 使用本进程内存随机密钥，为每次 HTTP 请求签发 MAC 与唯一 nonce，绑定来源设备、转发类型、原始方法和路径、当前应用作用域及 generation。外部私有请求头先被剥离；同一请求可重复复验，新请求重放 nonce 会被拒绝，作用域或 generation 变化也会拒绝。通用 Manager 与资源下载保留该证明，独立语音服务使用自身鉴权；不增加用户配置或逐接口授权。当前源码测试包含真实 HTTP 转发和篡改、防重放验证，安装版与真机验收另行记录。

手机代理眼镜时，普通应用连接不拥有眼镜身份。真实眼镜凭据经既有通用设备 HTTP 转发到 PC 的 `device-bootstrap`，由当前 Relay MAC 证明来源和原始 `authenticatedAt`；PC 仅保存独立公钥的 45 秒绝对短租约。普通应用握手永久拒绝 `glasses-*`；到期、换 key、scope 或重启后不回落为普通应用。内存 owner guard 绑定每次内部 hop，并在 Manager 已接纳请求的后续复验与流字节处理中检查当前 key、epoch 和截止；nonce 表清理不会取消已接纳请求的 guard。无新服务端业务分发表，完整协议及离线撤销窗口见[通用连接](rabilink-peer-tunnel.md#手机代理眼镜的独立身份)。

全部跨 PC 业务读取、写入、HTTP 流、WebSocket 和二进制请求由 `src/peerTunnel/` 的通用 `manager` 服务转发，连接按 LAN → P2P → Relay 选择并复用。`rabiPeerProtocol.ts` 和 `rabiPeerClient.ts` 仅处理 `system.describe` 与连接分配信令；`rabiPeerDirect.ts` 保留现有手机所需的 `transport.offer` 接收端。旧 `/api/rabilink/peer/call`、`plans.list` / `persona.manifest` 业务注册及逐请求 P2P 调用端已移除。`rabiPeerDiscovery.ts` 继续提供独立于已退役同步功能的设备发现；RabiLink 插件拥有 HTTP 入口及释放，`src/manager/peerLanServer.ts` 的 `PeerLanServer` 承载控制信令和加密隧道，完整 Manager 不在 peer LAN 端口直接暴露。通用状态事件为 `peer_lan_status`，端口设置为 `RABILINK_PEER_LAN_PORT`，设备变更事件为 `peer_changed`。保留旧信令的依赖、退出条件与验收范围见[设备发现和连接信令](rabilink-peer-rpc.md)。

公网服务器的目标边界是连接、鉴权和中转；角色、Skill、聊天记录及接口执行归目标 PC 的现有业务 owner，AIUI 的模型由乐奇配置。新增 Manager API 和公开业务 header 通过通用隧道透传，无需向服务器新增逐业务分发表；服务器不拥有 PC 角色副本或以角色绑定决定权限。私有认证和代理身份 header 由传输 owner 重建，第三 PC 转发有界，写入结果未知时不自动重放。本轮传输核心和本机多端夹具已验证这些合同；历史服务器专用路由的迁移、全项目构建及实际运行版本仍需分别核对，不能据此宣称整个服务器或真机链路已完成迁移。

实验视频直连由 `RabiDirectVideoSender.kt` 与 `src/plugins/io.rabiroute.manager.rabilink-relay/src/manager/rabiDirectVideo.ts` 承担两端传输。RabiLink Manager 插件拥有接收器生命周期和本机文件；`rabiDirectVideoRoutes.ts` 仅接收有界 SDP，Relay 不接收视频字节。SDK 取流留在眼镜适配器。见 [能力与验收限制](rabilink-direct-video.md)。

> 状态：当前代码地图。默认 [desktop Profile](../plugins/profiles/desktop.json) 声明内置实例，对应独立插件包；具体启用与运行结果以当前实例列表为准。

这份文档面向需要改代码的人。它不重复解释 RabiRoute 的产品定位；产品边界见 [架构说明](architecture.md)。这里主要说明代码里的 Module 怎么分工、一条消息怎么流动、改某类功能应该先看哪里。

## 事件驱动红线

名称、头像和目录摘要等展示字段优先使用上一次确认的本地快照。按数据归属与稳定 ID 隔离缓存，为前台设置等待上限；来源查询在后台按对象合并，在确认值变化后更新缓存并发事件。缺失、超时或占位结果保留已有有效值。执行权限、在线状态、目标身份和业务写入继续由权威入口核验。会话名称见[消息投递模板](message-delivery-templates.md#展示顺序)。

业务状态变化默认必须由拥有者发出事件，再由 Route、角色、客户端或控制面响应；有可靠事件能力的链路禁止用固定间隔 HTTP 请求、全目录扫描或 JSONL 重读来发现“有没有变化”。cursor 只用于事件流断线后的补漏与幂等恢复，不是轮询节拍；settle、重试、超时和 Heartbeat 可以使用一次性定时事件，但定时器触发后必须处理明确工作，不能空转扫描。低层音频 stall watchdog 和 SSE/WS transport keepalive 不读取业务状态，属于连接安全机制。只有宿主或上游明确没有事件、SSE、WS 或变更通知，而且移除轮询会损坏现有功能时，才允许登记受控例外；例外必须限制生命周期和读取范围、使用长等待或分钟级低频、支持停止与退避，并在文档中写明原因。现有受控例外包括：Android 前台服务仅在系统已知离线时每五分钟检查一次 OS 当前网络，以覆盖少数厂商漏发默认网络回调，恢复后立即停止且不查询 Relay/消息/cursor；DashScope 远端异步会议 ASR 在请求 deadline 内查询任务终态；用户显式启用、上游没有推送接口的小米健康 ADB Companion；Rokid AIUI QuickJS 的 25 秒前台事件背书下行等待；以及 AIUI 页面可见时最低 60 秒一次、宿主没有变更事件的眼镜电量刷新。

消息检索另有来源完整性核对例外：正式来源可能由共享工作区的其他进程或主机修改，不能只依赖本进程提交通知。仅对已查询过的角色，每60秒在有界独立索引进程中核对来源版本；未变化时不重读JSONL，繁忙时让位并退避，停止服务时取消。正常提交仍立即按事件刷新，查询遇到延迟仍按150ms目标屏障处理，不等待下一次周期核对。该例外不允许轮询Agent进度或在Manager主线程扫描正文，详见[消息历史检索](message-history-search.md)。

## 总览

实例身份由 `manager/deviceIdentity.ts` 统一拥有：`Config.json` 的私有归属字段与 `data/rabilink/device-identity.json` 绑定 GUID、操作系统机器身份哈希和 tunnel 公钥哈希；公开 DTO 不返回归属信息。Manager 在配置归一化及任何身份联网前检查并绑定旧版身份。跨机复制、GUID/密钥冲突或未完成重置拒绝启动。Windows Host 的 `reset-instance-id` 在 fenced 停代后调用离线 CLI，持有用户 Mutex，独立 Job 管理隐藏子进程，备份、事务与 CAS 恢复由身份 owner 实现；其他数据及外部公钥固定信任不变。页面只等待显式操作，状态读取用单操作目录文件事件长等待与有界期限，不增加后台业务扫描。恢复和旧版边界见[实例身份](user-guide/instance-identity.md)。

Windows 安装版在进程内读取注册表 64 位视图的 MachineGuid，只接受完整的 REG_SZ 标识。读取失败时保留原绑定并拒绝启动。仅未安装原生依赖的独立源码工具沿用系统查询命令。

RabiRoute 的代码可以按运行角色分成以下主要区域：

```text
src/index.ts
  -> 启动消息端 Adapter
  -> 接收入口事件
  -> 写入 history
  -> forwarding
       -> RouteDecision
       -> AgentPacket
       -> Agent Adapter

src/manager.ts
  -> manager/controlPlaneRoutes.ts
       -> 配置读写
       -> Gateway 进程启停
       -> Adapter 扫描和修复
       -> WebGUI 静态文件和 HTTP 控制面

ribiwebgui/
  -> 浏览器配置界面

desktop/tray-task-window/
  -> Windows 托盘和任务窗口

plugin-adapters/
  -> 外部平台插件/桥接示例

apps/
  -> 可独立构建的 RabiLink Android 与 Rokid AIUI 客户端

packages/
  -> 供端侧应用复用的 Android SDK

examples/
  -> 可复制的配置、Hook、插件与协议样例

skills/
  -> Agent 使用指南
```

软件目录、公开示例、本机数据、运行状态和日志的完整归属见[路径与目录规范](path-and-directory-conventions.md)。项目级固定目录统一由 `src/shared/projectDirectoryLayout.ts` 给出，受限相对路径统一由 `src/shared/pathPolicy.ts` 校验。路线运行数据与角色资料分别使用 `routeDataDir` 和 `personaDataDir`；旧配置中的 `dataDir` 只在配置边界兼容读取。

## 客户端应用与共享 SDK

- `apps/rabi-mobile-android/`：同一工程内维护手机控制端和 `glass-app` 眼镜端模块。
- `apps/rabilink-aiui/`：面向 Rokid AIUI/灵珠生态的独立客户端工程。
- `packages/android-sdk/`：Android 客户端共享的 RabiRoute 事件、消息与状态契约。

这些目录是 RabiRoute 的端侧消费者，不是 Manager 配置或运行数据的事实源。可直接复制的小样例仍放在 `examples/`；新增完整产品时应进入 `apps/`，跨应用共享且有稳定接口的代码才进入 `packages/`。

## 后端入口

### `src/index.ts`

`index.ts` 是单个 Gateway 子进程的入口。

它负责：

- 读取 `config.ts` 解析出的运行时配置。
- 根据 `MESSAGE_ADAPTER_TYPE` / `MESSAGE_ADAPTER_TYPES` 创建消息端 Adapter。
- 处理 `--manual-trigger` 这类一次性手动触发。
- 更新基础 `gateway-status.json`。

它不负责：

- 管理多个 Gateway。
- 编辑配置文件。
- 拼 Agent prompt。
- 决定 WebGUI 返回什么。

多 Gateway 场景由 manager 启动多个 `index.ts` 子进程完成。

### `src/plugins/io.rabiroute.agent.codex/src/config.ts`

`config.ts` 是 Gateway 子进程的环境变量配置入口。manager 会把每条 Route 的 `adapterConfig.json` 转成环境变量，再启动 `index.ts`。

这里的原则是：

- `config.ts` 只面向单个 Gateway 子进程。
- 跨 Gateway 的配置归一化不要继续塞进这里。
- Route 配置文件的 normalize / validate 应优先放在 `src/shared/gatewayConfigModel.ts`。

## 消息主链路

### Platform Adapter

消息端 Adapter 在 `src/adapters/`。RabiLink Relay 例外：它是由 Manager 持有的系统级转接服务，不是消息端；眼镜端经它收发，当前内部仍保留 `rabilink` 兼容键：

- `napcatAdapter.ts`：接 OneBot / NapCat WebSocket，处理 QQ 群聊、私聊、回复链和 @ 识别；引用消息未落盘时，通过 `napcatReplyMessages.ts` 调用 `get_msg` 递归补齐并缓存，查询失败不阻塞当前路由。
- `wecomAdapter.ts`：接企业微信智能机器人 WebSocket 长连接，处理企业微信群聊消息、写企业微信消息日志，并把回传目标交给 outbox。当前成熟度仍是 experimental，企业微信群聊字段尽量对齐 NapCat，专用字段只作为补充。
- `weixinAdapter.ts` + `weixinOpenClaw.ts`：个人微信实验原型，负责显式请求后的 iLink 二维码登录、长轮询、安全会话恢复、文本投递，以及来源会话的文本或受控本地文件回复。Windows 使用当前用户 DPAPI 保护 token、同步游标、账号标识和 context token；非 Windows 使用权限受限的本机随机密钥与 AES-256-GCM。网络超时或 5xx 只进入“暂时不可达、凭据保留”，仅服务端 `-14` 或 HTTP 401/403 明确拒绝才标记失效。历史消息不参与当前登录判断；入站媒体仍只记录，尚未完成真实账号长期验收。
- `feishuAdapter.ts` + `feishu.ts`：飞书企业自建应用消息端，负责 URL challenge、原始请求体签名与 Verification Token 校验、Encrypt Key 解密、`event_id` 持久去重、`chat_id` 上下文隔离和来源 chat 文本回传。凭据或事件订阅确认缺失时监听与出站都失败关闭，不回退到通用 Webhook。
- `webhookAdapter.ts`：接通用 Webhook、小爱回调，并转成语音转写事件；显式命中 record-first 白名单时交给 `rabilinkObservationRecorder.ts` 写统一观察账本，不逐句投递 Agent。新本机语音入口使用 RabiSpeech。
- `rabilinkAdapter.ts` / `rabilinkRelayWorker.ts`：本地兼容入口与 Relay worker；observation 可先写统一会话账本，主动下行走独立消息流。
- `heartbeatAdapter.ts`：定时触发心跳消息。
- `messageAdapter.ts`：消息端 Adapter 的最小 Interface。

Xiaomi Home 是 Manager 持有的插件消息端，不在 Gateway 内复制常驻 listener。`src/integrations/xiaomiHome/` 统一拥有 Home Assistant REST/WebSocket 客户端、受保护单账号凭据、设置 revision、事件监听、动作 receipt 和录像 artifact；Route 卡片通过 `/api/agent/xiaomi-home/auth` 同时提交候选地址、候选令牌和设置 revision。Manager 必须先用候选令牌验证候选 origin，再原子替换设置与地址绑定凭据；运行时不得把旧地址的凭据装入新地址。认证 mutation 还接受当前 lifecycle fence 与 `Idempotency-Key`，非回环地址默认要求 HTTPS。所有公共 Xiaomi API 先验证 ingress 捕获的 Agent principal，再考虑本机或 WebGUI 配置例外；已认证远端 Agent 与本机同权。显式请求守卫跨 body、队列、provider、凭据提交、部署进程和流式分块复核原租约，global/node ABA 不会重新授权旧请求。派发前失效返回 `not_started`，派发后隐藏回执并返回 `unknown`，不抹除已提交事实；后台 monitor/start 不捕获请求生命周期。录像读取复用已有 Manager 连接凭据，不再要求第二个录像密钥。

`rolePanel` 和 `remoteAgent` 出现在 MessageAdapter 类型中，但它们的真实入口由 Manager 提供：角色面板走 Manager/托盘 timeline，Remote Agent v3 由 RabiGUI 主动扫描连接远端 bridge。Gateway 子进程只上报对应状态，不另开网络 listener。

Adapter 的职责是协议翻译和轻量入口判断。它们应该把事件转成 RabiRoute 内部 record，然后交给 `forwarding.ts`。Adapter 不应该知道 prompt 怎么拼，也不应该知道处理端怎么投递。

每个消息端的接收/发送权限由 `GatewayDefinition.messageAdapterPolicies` 表达。旧的 `messageInputsDisabled` 和 `messageAdaptersDisabled` 只作为兼容字段保留；新逻辑应该通过 shared helper 读取 policy，不要在某个 adapter 或 manager 路由里手写第二套判断。

### History / Event Store

`src/history.ts` 管 JSONL 事件记录：

- 群聊：`group-messages.jsonl`
- 私聊：`private-messages.jsonl`
- 心跳：`heartbeat-events.jsonl`
- 手动触发：`manual-trigger-events.jsonl`
- 语音转写：`voice-transcripts.jsonl`
- 企业微信：`wecom-messages.jsonl`
- 个人微信：`weixin-messages.jsonl`
- Agent 投递记录：`agent-packets.jsonl`
- Adapter 日志：`*-adapter.log.jsonl`

这些文件保留入口协议和调试证据，但不再各自担任 Agent 最近上下文的唯一来源。QQ 自身回复、ASR/TTS、WeCom、Remote Agent、Role Panel、RabiLink 等入站/出站消息会同时归一到角色级双向账本。

### `src/messageContextStore.ts`

`messageContextStore` 是双向会话上下文的唯一实现，`src/messageContext.ts` 只是兼容 facade：

```text
data/roles/<RoleId>/conversation/current.jsonl
data/roles/<RoleId>/conversation/archive/<firstSequence>~<lastSequence>.jsonl
data/roles/<RoleId>/conversation/archive/index.json
```

- `current.jsonl` 没有条数上限，只按时间窗口归档。
- 归档检查发现任意记录超过 72 小时时，把连续前缀中已超过 24 小时的完整记录移入 `n~m.jsonl`；不按自然日删除。
- Agent 自动上下文只读 `current.jsonl`，归档保留给 Agent 显式查证。
- 查询必须同时匹配当前角色、逻辑消息端和会话；入站和出站合计占用同一条数额度。
- 附件只保留类型、文件名、MIME、大小等安全元数据，不存私有绝对路径。

### `src/plugins/io.rabiroute.endpoint.rabilink/src/forwarding.ts`

`forwarding.ts` 现在是消息主链路的编排器。

它负责：

- 在低信号过滤和规则判断前，先把入站事件写入所有相关角色的统一账本。
- 遍历启用的 RouteProfile。
- 匹配“收到消息后运行脚本”的角色自动化，并交给受限脚本执行器；脚本结果不进入 AgentPacket。
- 调用 RouteDecision 判断是否命中规则。
- 按角色数据目录补写事件记录。
- 调用 AgentPacket 构造处理端消息。
- 写 `agent-packets.jsonl`。
- 调用 Agent Adapter 投递。

它不再负责：

- 具体规则匹配。
- 模板变量生成。
- 角色记忆和计划注入。
- replyContext 构造细节。

### `src/automation/personaAutomationRuntime.ts`

角色自动化运行时把“什么时候触发”和“触发后做什么”拆开。消息触发沿用 `RouteDecision` 的 route kind、正则、群和说话人匹配；定时触发由 `heartbeatAdapter.ts` 使用现有一次性调度器唤醒。通知 Agent 的动作回到 forwarding / AgentPacket 主链，运行脚本的动作留在本模块。

脚本执行必须同时满足：Route 本机明确授权、脚本真实路径位于当前角色 `scripts/` 目录、扩展名为 `.cmd` / `.bat` / `.py`。进程只继承启动所需的系统环境变量，不继承 Manager token、密码和消息正文；同一路由同一规则不重叠运行，超时会停止进程树。`automation-executions.jsonl` 只记录本机执行状态，用于重复领取保护和排障，不属于角色数据，也不因远端访问而迁移。

配置的通用结构和兼容迁移归 `src/shared/gatewayConfigModel.ts` 与 `src/manager/configMigration.ts`。旧消息模板规则只在读取边界转换，运行模块不维护第二套旧 Schema。

通用消息投递文案由 `shared/agentCommunicationPolicy.ts`、`agentThreads.ts`、`messageAgentPool.ts` 和计划秘书模块分层持有。稳定规则只出现一次；角色自动化模板只描述角色、消息端或定时任务的差异。接口字段、安全边界和回执要求保留在实际投递提示中，完整操作说明放在文档或 Skill。

外发语言风格由 `languageStyleValidation.ts` 读取角色绑定的 Skill JSON，`agentSendLanguageStyle.ts` 在 Outbox 前执行默认校验，`manager/languageStyleRoutes.ts` 提供通用校验 API。`styleValidation=0` 只跳过当前请求，不修改角色绑定。Codex Hook 调用同一 API，但只在失败时提示。

这些已经拆到 `src/routing/`。

## Routing Module

### `src/routing/routeDecision.ts`

`RouteDecision` 是“分诊单”。

它回答：

- 当前 RouteProfile 是否命中。
- 命中了哪些 notification rules。
- route kind 是什么。
- 用于匹配的 route variables 是什么。
- 原始消息转换后的 route text 是什么。
- 回复消息转换后的 replied route text 是什么。

它不读角色文件，不拼 prompt，不投递 Agent。

适合在这里加的能力：

- `route-decisions.jsonl`
- decision replay
- 更完整的 route reason
- 规则匹配测试

不适合在这里加的能力：

- 角色记忆召回。
- Agent prompt 文案。
- 外部发送。

### `src/routing/agentPacket.ts`

`AgentPacket` 是“转运包”。

它回答：

- 处理端最终收到什么消息。
- 模板变量如何展开。
- 角色路径、计划、记忆、日志路径如何注入。
- `replyContextJson` 如何构造。
- 当前角色、逻辑消息端和会话最近双向消息如何从 `conversation/current.jsonl` 取得。
- 不再注入已退役的角色同步操作合同，也不创建后台同步任务；远端访问使用 RabiLink 的同一应用鉴权和固定公钥边界。
- 当前消息询问全天/区间声纹、用户与他人发言或说话人身份时，如何注入当前角色的 `voice-transcripts` 查询和 `voice-identities` 追加修正合同；证据不足必须保持 unknown。
- 当前 Route 配置持久计划管理秘书且本轮涉及计划、秘书、委派或计划反馈时，如何把每个秘书槽的完整任务 ID、名称、workspace 和控制面边界注入主任务；计划的业务 `taskBinding` 仍指向独立业务任务，秘书及其临时子 Agent只做计划盘点、查重、状态核对、结果消费和续投，不修改业务文件。

它依赖 RouteDecision，但不重新决定路由。

适合在这里加的能力：

- packet log
- prompt profile
- 不同处理端的 packet format
- Agent 上下文注入测试

不适合在这里加的能力：

- RouteProfile 是否命中。
- NapCat / Webhook 协议判断。
- Manager 控制面 HTTP 逻辑。

`src/routing/agentCapabilityHints.ts` 单独拥有这些按当前意图出现的能力提示和触发词。它只返回调用合同，不读取角色数据、不执行 HTTP，也不决定身份或远端目标；AgentPacket 负责把返回的行作为当前任务表现出来。这样新增能力提示不会继续把 packet 编排器变成另一套业务控制面。

### `src/routing/types.ts`

这里放 forwarding / decision / packet 共享的类型，例如：

- `ForwardRouteKind`
- `ForwardRecord`
- `ForwardTemplateValues`
- `ForwardLogKind`

如果一个类型只属于某个具体 Module，不要放到这里。

## Agent Adapter

Agent 端 Adapter 在 `src/agentAdapters/`：

- `agentAdapter.ts`：兼容创建入口，从运行时注册表取得处理端 Adapter。
- `contracts.ts`：处理端 Adapter 与定义合同。
- `builtinAgentAdapters.ts`：内置 Adapter 定义，保留既有消息渲染和真实投递入口。
- `types.ts`：Agent Adapter 配置输入与兼容 normalize。
- `managerApi.ts`：manager 用于扫描、安装、登录、打开处理端的控制面能力。
- `astrbotAdapter.ts`：AstrBot 投递实现。

`src/runtime/cordisHost.ts` 是 Cordis 兼容边界，`src/runtime/cordisRoot.ts` 提供 Gateway/Manager 共用的根 Context 生命周期：同 key 初始化并发去重、失败后重试、销毁等待初始化，以及幂等根销毁。`gatewayCordisRoot.ts` 和 `managerCordisRoot.ts` 提供对称但彼此独立的宿主单例。常驻 Gateway 在同一根下挂载 Agent Adapter Registry、Message Adapter Registry 和 Contribution Registry；销毁单个 Fiber 只移除对应定义，销毁根 Context 会撤销三个 Registry 的全部定义与副作用。`src/runtime/messageAdapterRuntime.ts` 提供消息端 Definition 注册和实例 Fiber。通用 Webhook Fiber 持有 HTTP listener；Heartbeat Fiber 持有定时器；NapCat Fiber 等待全部启用实例的 WebSocket listener 就绪，并在卸载时终止客户端、关闭多实例端口、阻止新消息处理和写入 `disabled`。任一 NapCat 实例启动失败会回滚先前 listener。`src/index.ts` 只识别调用类型并动态加载一次性命令或常驻 Gateway 入口；一次性命令不能启动 Message Adapter Runtime 或 Contribution Runtime。常驻入口只组合 `MessageAdapterRegistry` 中的九种消息端，并在正常退出或启动失败时销毁整个根 Context。共享 `MessageEndpointType` 描述 Route 可接收的全部来源，`GatewayMessageAdapterType` 只描述可由 Gateway Fiber 挂载的类型；纯 `speech`、`rolePanel`、`wearable` 或 `remoteAgent` Route 不启动子进程。Cordis API 不进入路由、消息模板、Webhook payload 解析或具体处理端实现。类型解析、Gateway 配置枚举、Manager 扫描元数据和快速配置输入都读取共享 Agent Adapter manifest。Manager 启动时由 `src/plugin-kernel/` 装载独立插件包，并从 generation 的不可变快照生成 Plugin Catalog。插件声明 WebGUI 页面、导航、设置区、状态卡、主题，以及 Desktop 命令、菜单、快捷键和主题；`GET /api/plugins/catalog` 返回完整实例清单，并可按 `web`、`desktop` 筛选表现贡献。Manager 启动期间任一步骤失败都会停止已启动资源、关闭 HTTP/SSE、移除信号监听并销毁 Manager 根。Desktop/WebGUI 是“一切皆插件”模型中的最小宿主，其可扩展入口由该插件贡献目录提供。WebGUI 与 Desktop 通过宿主拥有的可信注册表解析贡献。注册表可以增加新的 renderer、route、handler 和 resource contract；导航和命令引用仍须解析到同一插件实例和注册批次。未知、未注册、跨插件或宿主不支持的贡献失败关闭。两个宿主都按本地能力注册表判断 `requiredCapabilities`，不会使用插件 manifest 代替宿主能力。第三方任意表现代码仍需受控 Extension Host。

DSH 普通插件在同一 Node 进程内运行，Cordis `isolate` 只隔离服务作用域。RabiRoute 要求未知或高风险第三方扩展在独立进程运行，不把进程内 Context 当作安全沙箱。第三方任意表现代码的受控 Extension Host 属于后续路线。

其他处理端在根目录还有：

- `codexRuntime.ts`：Codex 业务适配层，负责固定线程身份、thread/turn 选择、运行中 steer 和运行状态上报。
- `codexRolloutActivity.ts`：从 Desktop 任务记录末尾向前分块读取，只检查最近一轮是否结束；读取异步执行，并按文件版本缓存结果。
- `codexDesktopBridge.ts`：Codex 任务只读模型的唯一入口。完整 ID、cwd、归档和 rollout 定位来自 Desktop 状态；对外显示名称统一覆盖为左侧聊天栏索引中的当前名称；随后通过 Desktop IPC 向目标任务 owner start/steer。
- `codexAppServerClient.ts`：短生命周期元数据驱动，用于创建、命名空任务和读取 `model/list`；不得执行真实 prompt。
- `agentThreads.ts`：受控的本机任务桥，提供 list/read/resolve/create/rename/send；完整 ID 定位既有任务，workspace 决定本次投递目录，`rename` 只改 Desktop 可见名称。

Codex 任务有三个不同归口的事实：完整任务 ID 决定任务身份；每次 Route 或计划投递的 workspace 决定该轮执行目录；当前显示名只由 Desktop 左侧聊天栏决定。任务保存的默认 cwd、SQLite `threads.title`、首轮 prompt、Route 的 `codexThreadName` 和运行状态里的 `monitorThreadName` 都不能否定有效任务 ID。`codexThreadName` 只在没有有效 ID 时作为首次查找/创建提示；一旦 ID 有效，改名或默认 cwd 不同都不会改变绑定，也不会触发重建。
- `copilotCli.ts`
- `marvis.ts`

Agent Adapter 的职责是“把 AgentPacket 的消息投给处理端”。不要让它反向定义 RabiRoute 的路由语义。

### Codex adapter 的内部边界

```text
AgentPacket
  -> codexRuntime.ts             task identity / delivery policy
  -> codexDesktopBridge.ts       Desktop IPC transport
  -> Codex/ChatGPT Desktop       target task owner
  -> visible task + turn
```

- Provider 是 OpenAI；adapter 不复制 provider 的账号、鉴权或模型目录。
- Agent/runtime 是 Codex；稳定 adapter id 仍是 `codex`。
- Transport 是 Codex Desktop IPC；Desktop webview 是目标任务实际轮次的 owner。RabiRoute 不为消息执行另启 app-server，也没有备用 transport。
- Host 是必需的 Codex/ChatGPT Desktop。任务未加载时只允许通过 `codex://threads/<id>` 唤醒 Desktop；加载失败就停止投递。
- Model、工具、沙箱和审批由目标 Desktop 任务拥有。兼容字段 `agentModel` 不再覆盖 Desktop 任务设置。
- 已匹配的普通消息不经过另一层忙碌队列：Desktop owner 先尝试 `steer` 活跃 turn，只在没有活跃 turn 时 `start`。Heartbeat 的忙碌跳过和语音的关键词唤醒是各自消息端的显式例外。
- Heartbeat 判断目标任务是否仍在工作时，只读取任务记录末尾附近的数据，不得同步读取或拆分整个 JSONL 文件。文件正在追加时忽略末尾未写完的一行；超大的无关记录会跳过，避免任务长期运行后拖住 Manager 或 Route 子进程。
- Codex 活跃状态按时间合并两类证据：Desktop IPC 只提供当前连接内的临时活跃标记，rollout 的最近 turn/terminal 事件提供可持久查证的生命周期。较新的 terminal 会清除较旧的 IPC 活跃标记；若新一轮 IPC 活跃时间晚于已写入的旧 terminal，则在 rollout 追上前仍保持活跃。IPC 断开时清空连接内标记，不能让旧连接把已完成任务长期显示为运行中。
- `src/messageAgentPool.ts` 不拥有 Codex 任务运行状态。`/api/agent/threads` 的精确读取把 Desktop 是否在线、当前连接的活跃事件和 Codex rollout 终态归一为 `active / idle / notLoaded / unavailable`；消息池只在一次分配期间用内存 reservation 防止并发抢占，不把这些状态写入文件。`agents.json` 只保存消息处理任务的完整 ID、左侧聊天栏名称、workspace、序号和初始化信息；`routing-affinity.json` 只保存消息组与消息端/会话/说话人的恢复线索。Desktop 离线或状态不可读时，消息组仍留在 `pending.json`，恢复后继续原任务，不能依据本地快照扩容。
- `src/plugins/io.rabiroute.endpoint.rabilink/src/forwarding.ts` 在 NapCat 消息组带 `replyToMessageId` 时，通过 `src/messageProcessing/managerClient.ts` 按 `channel + sentMessageId + routeId` 查询 Agent 发送记录。匹配当前消息处理任务完整 ID 的发送会话会在 `src/messageAgentPool.ts` 获得可叠加的 `6000` 分；原消息组、消息端、会话和说话人熟悉度继续计分并按总分排序。查询完成会写 `message_processing_reply_sender_lookup_completed`，查询错误写 `message_processing_reply_sender_lookup_failed` 并取消这项加分；找到发送者后还会写不含正文的 `message_processing_reply_sender_weight_applied`，记录候选会话、最终任务及是否命中。
- 消息处理看板也不保存任务忙闲。每次读取看板时，Manager 按任务 ID 向 Codex 获取当前名称和 `active / idle / notLoaded / unavailable`，只在本次响应中显示；读取失败时显示“当前无法确认”，不沿用上一次空闲或繁忙。
- Route 的 `codexPlanAssistantSessions` 保存 1–8 个持久 Desktop 计划管理秘书槽，只负责任务身份和初始化记录；统一模型由 Manager 的 `codexPlanAssistantModel` 拥有，WebGUI 不在秘书条目中复制模型状态。秘书槽不写入计划 `taskBinding`；`taskBinding` 始终绑定独立业务任务。秘书负责计划/记忆维护、任务查重与绑定、状态核对、结果消费和续投，禁止执行调查、实现、测试或业务文件修改。控制面写入按 `planId` keyed lease 隔离：同计划单 writer、不同计划并行，共享 JSON 采用锁内最新值合并与原子替换。锁通过完整候选文件和原子 hard-link 发布，stale/损坏锁在热路径失败关闭，只能在 quiescent 维护窗口显式修复；同 key 的认领/澄清 lease 覆盖 reservation、外发、验证和终态回执，结果不明确时禁止自动重发。全局 audit 使用前后 ledger 快照，只把身份稳定的错误判为 invalid；plan-scoped strict audit 才是单计划收口门，reconcile 只跳过 active 计划。该层目前仍是实验能力，不能因为代码或 mock 通过就宣称真实 Desktop 多任务已验收。
`codexDesktopBridge.ts` 必须保持 transport-only：它不读取 route rule、不拼 AgentPacket、不决定业务外发。`codexAppServerClient.ts` 只保留“创建空任务、恢复用户名称”的元数据能力，不得接收真实 prompt 或执行 turn；元数据操作完成后立即退出。

Desktop 任务审批与 `src/outbox.ts` 的 Action Gate 是两道不同边界：前者控制 Agent 执行权限，后者控制 QQ、文档、设备和外部 API 等业务动作。任何代码都不能把一次任务审批传播成业务外发授权。

## 消息处理需求状态

`src/messageProcessing/board.ts` 是 Manager 拥有的消息处理状态机，`src/messageProcessing/persistence.ts` 负责把状态保存到运行期 `data/.runtime/message-processing-board.json`。业务规则不直接决定文件位置。Manager 启动时同步读取现有快照；运行期间把连续变更合并为最新待写快照，由 Worker 使用紧凑 JSON 和原子替换保存，避免大型状态文件的序列化、`fsync` 和重命名阻塞 HTTP 主线程。`/meta.messageProcessingPersistence` 报告待写、写入、重试、最近耗时和错误。Gateway 在消息组进入 Codex 消息处理任务前登记需求，投递成功后记录精确 Desktop 任务；消息处理 Agent 通过结果接口提交回复、不回复或结构化转交，Outbox 再用 `replyContext.messageProcessingRequirementId` 回写真实发送结果。直接 @、直接回复、私聊和计划进展是必须处理项；普通群讨论仍由 Agent 判断是否参与。

`src/plugins/io.rabiroute.endpoint.napcat/src/napcatMedia.ts` 在 NapCat 消息进入时把图片 URL 立即转成受限大小的本地运行文件，并把成功或失败写进消息附件记录；`src/messageProcessing/sourceEvidence.ts` 再从当前消息组和可追溯引用链生成消息 ID、附件清单和可投递图片路径。`src/messageProcessing/managedAttachmentDelivery.ts` 按 `requirementId + attachmentId + contentHash` 把可读图片复制到目标 Agent 工作区内的附件缓存，拒绝缓存路径中的符号链接，并按每批最多八张生成稳定批次身份。正文只进入第一批；后续批次只说明批次位置。附件复制失败时仍投递一次正文并列出不可用附件，要求处理端等待附件恢复或转交，不能推断图片内容。`messageAgentPool.ts` 使用持久批次回执复用已经成功的批次，避免同一 requirement 重试时重复投递。`src/agentThreads.ts` 继续只接受目标工作区内、实际存在的受支持图片路径，`src/plugins/io.rabiroute.agent.codex/src/codexDesktopBridge.ts` 把它们转换成 Desktop `localImage` 输入。`board.ts` 保留聚合需求的全部来源证据，并单独保存 Agent 已核对的 `sourceEvidenceReview`。回复 outcome 可以先进入 `awaiting_send`；发送审批再按 `proposedSend.params.replyToMessageId` 解析本次主消息、明确回复链和正文实际引用的附件。只有这个精确子集中的附件不可读才阻止回复；静默关闭仍必须覆盖整个聚合需求。`AgentPacket` 先给出宽泛最近消息，再给出当前消息；当前消息前五分钟内最接近的讨论片段和引用证据位于最近消息之后；已经完整显示的同 ID 消息只保留指向最近消息的引用，供处理端结合已经读过的历史解释纠正和短追问。

`src/replyImageDescriptions.ts` 在 NapCat 群聊引用发送进入幂等 reservation 前，按精确 Route、群、实例和 `replyToMessageId` 读取来源消息。受跟踪发送已经通过 send-context 审批时，图片检查只使用该需求的精确来源消息和已审核正式记录；历史 `conversationKey` 不能改写正式群号，同 ID 的其它历史副本也不能替代该证据。正式群、Route、实例或目标不一致，记录不唯一，或图片附件未审核时失败关闭；没有受跟踪审批的普通发送不使用这项回退。来源含图片时，`params.replyImageDescriptions` 必须与图片数量和原顺序一一对应；来源找不到、图片不可读、描述缺失或空泛都会阻止发送。真实平台发送成功后，每张 `napcat-media` 图片旁会创建或追加图片同名 `.md`，记录来源消息、图片序号、发送 Agent 类型与完整会话、`deliveryId`、QQ 回执和本次理解。幂等回执只保存说明文件映射，不把描述正文复制进按平台消息 ID 查询的运维结果；Manager 另写不含正文和图片路径的 `agent_reply_image_descriptions_archived` 事件。

`src/messageProcessing/sendContextReview.ts` 负责消息处理需求的发送前上下文核对。单条回复使用 `GET .../send-context?sourceMessageId=...` 读取以本次来源消息和明确回复链为起点的有界上下文，生成 `contextVersion`；如果精确来源已超出近期窗口，只能从该角色的正式 `group-messages.jsonl` 按需求登记的 Route 和消息 ID 恢复一条唯一记录，缺失、重复或 Route 冲突时拒绝。POST 审批根据精确 `proposedSend` 校验来源归属、`sourceEvidenceReview`、`projectFactAssessment`、实际引用附件和已核对的上下文 ID，再把两分钟内有效的凭证绑定到需求、完整发送会话和精确发送请求。群引用回复的来源 owner 只从 `kind=message_reply` 的需求中选择；`plan_progress_notification` 等派生通知不能拥有原群消息的引用回复权。存在同一 Route、同一 `messageGroupId` 和同一 `sourceMessageId` 的历史重复时，只归属 `createdAt` 最新的 canonical `message_reply`；没有 `message_reply` 时失败关闭，不能由计划通知承接。计划通知缺少顶层 `messageGroupId` 时仍可使用 `source.replyContext.messageGroupId` 保存和核对证据，但不参与引用回复 ownership。消息组或 Route 不同、最新项无法唯一确定、回复链缺失、引用附件不可读或正文使用了未纳入事实核验的消息时失败关闭。`/api/agent/send` 在 Outbox 与幂等 reservation 前重新读取当前上下文；出现新消息、已有 Agent 回复、新的 canonical requirement、需求不再等待发送，或发送者、目标、引用消息、正文变化时同样失败关闭。凭证只保存在 Manager 内存中，进程重启后自动失效。任何 Agent 回复到某个已登记需求的来源消息时都必须携带对应 `tracking.requirementId`，不能通过主角色或另一 Agent 绕过看板。

Agent 任务间的回复责任由 `src/agentRequests/` 单独保存到 `data/.runtime/agent-requests.json`。`/api/agent/threads` 只在 Desktop owner 接受投递后把请求改为等待回复；回复必须带原 `requestId`、结果和下一步。Codex `Stop` 只记录目标轮次已经结束并安排五分钟后的提醒，不阻止最终回答；`PreToolUse` 在 Route 开启强制开关时拒绝绕过 Rabi 的持久任务投递工具。消息处理转交收到正式回复后，原发布任务重新进入 `processing`，继续决定外发、审批或下一次转交。

大账本可由在用版本的 `dist/agentRequests/storageMaintenance.js request-migration <账本绝对路径>` 请求迁移。当前 Worker 在下一次写入前持有原锁，导入 SQLite、保留原 JSON 备份，再原子发布版本 2 指针。之后每次投递只事务提交变更记录，原投递编号和回执继续可查。迁移完成后清除 `.migrate-sqlite` 请求文件。要恢复 JSON，先停止 Worker，再用同一工具的 `restore` 导出最新账本，包括迁移后的写入，然后启动旧版。数据库和原备份保留在原账本目录。

请求记录的主进程入口是 `src/agentRequests/store.ts`，已提交读模型与完整投递正文、大列表的异步读取分开。`state.ts` 保留业务状态规则，`persistenceWorker.ts` 在单一持久化进程中执行完整 JSON 的原子提交，`persistenceTransport.ts` 提供有界分帧与确认。内部记录变更必须等待 durable 提交后才发布缓存、事件和成功结果；进程失联后保留不确定围栏，不自动重放。初始化或坏记录只影响依赖接口，退出必须确认该拥有者实际关闭。该进程不拥有 Agent 执行权，原任务、投递身份和旧版 JSON 读取合同保持不变。

计划关联只来自 `/api/agent/threads` 的结构化 `messageProcessing.planId`，不从标题或文本猜测。`roleKnowledge.updatePlan()` 成功写入后发布进程内更新事件；Manager 对已关联来源比较计划快照，并为状态、当前步骤、下一步、等待事项和步骤进度变化生成通知需求。看板通过 Manager SSE 事件读取同一状态，不轮询聊天日志或计划目录，也不建立第二个统计真源。

## Outbox / Action Gate

`src/outbox.ts` 处理 Agent 回传。

当前重点是聊天消息 reply：

- 解析 Agent 回传请求。
- 找原始 source message。
- 检查 pipeline 是否允许自动回复。
- NapCat 群聊在 `replyToSource=true` 且存在源 `messageId` 时，由 Outbox 统一补 OneBot reply 段；角色和处理端不需要手写 CQ reply，并会避免重复添加。
- NapCat 本地群文件由 Outbox 核对真实路径、文件存在性、普通文件类型和可读性后调用 `src/plugins/io.rabiroute.endpoint.napcat/src/napcat.ts` 的 `upload_group_file` 封装；可选说明文本在上传成功后单独发送，避免文本失败导致重复上传大文件。
- 允许时调用对应消息端发送封装，例如 NapCat HTTP 或企业微信智能机器人 SDK。
- 不允许时返回 `blocked` 并附带 draft 数据；发送失败时返回 `failed` 并保留 draft 数据；未选择外部输出时可以返回 `draft` 或把结果保留在 Agent 会话。

当前 Outbox 已是 QQ、WeCom、个人微信来源会话文本/受控文件、RabiLink 和角色面板的真实回传层，旧 FenneNote 配置读取时迁移到 speech / tts，但还没有通用持久化审批中心。长期方向是把它深化为通用 Action Gate：

`src/agentSend.ts` 在 Manager HTTP 边界先校验明确发送合同：稳定 `deliveryId`、调用方声明的 `sender.agentType + sender.sessionId`、精确 `routeId`、`channel`、渠道专用 `params` 和 `payload` 都是必填结构，来源 `replyContext` 不参与目标选择。消息处理回复还必须带与最新上下文核对绑定的 `tracking.requirementId + tracking.sendContextReviewToken`。`src/manager/agentSendIdempotency.ts` 随后在运行期 `data/agent-send-idempotency/` 持久化 reservation，再允许唯一请求进入 Outbox；同 ID 同请求的并发只保留一个结果，不同发送者或其它字段冲突。回执不存在时返回 `missing`；Manager 重启后，只有同 Route Outbox 明确没有同 ID 请求和终态记录时，`reserved/sending` 才能用原 payload 重试一次。Outbox 已记录请求但没有终态、payload 摘要不一致或重试仍无终态时转为 `uncertain` 并禁止再发。`GET /api/agent/send/receipts/:deliveryId` 返回持久回执，`GET /api/agent/send/traces?channel=...&sentMessageId=...` 可以从平台回执反查发送者会话；QQ 等通道仍需使用 `sentMessageId` 做真实平台回读。

NapCat 的显式发送允许按顺序混排文字、图片和 Markdown。`src/agentSend.ts` 校验原始段，Outbox 在发送前统一验证本地图片路径，再由 `src/markdownImage.ts` 把 Markdown 安全渲染为 PNG，作为 OneBot 图片段发出。Markdown 源文本仍保留在请求及幂等摘要中，生成的图片数据不写入请求日志；任何图片校验或渲染失败都会在调用平台发送前结束本次请求。

```text
Agent output
  -> action request
  -> draft / approval
  -> send adapter
  -> external system
```

也就是说，QQ reply 只是 Action Gate 的一个 Adapter，不应该成为所有外部动作的唯一形状。

## Manager 控制面

### `src/manager.ts`

`manager.ts` 只是入口：

```ts
import { startManager } from "./manager/controlPlaneRoutes.js";

startManager();
```

不要再把控制面逻辑塞回这个文件。


### 统一搜索的等待时间

所有来源共用一次查询的截止时间。查询在队列中到期后直接报告缺口，已返回的其他来源仍可查看。大批候选结果分段处理，给其他请求留出响应时间。

会话情景列表每批异步读取最多 8 个文件。读取结束后再次检查原连接、角色目录和取消状态。查询聊天编号、分类或首屏任务时，空记录不创建索引。已有记录以 JSONL 为准，首次建立 SQLite 索引时在同一个事务内准备表和索引。

Manager 等待调用记录写入完成后，校验翻页游标并确定本次查询的序号上限。最多两个独立进程以只读方式分页查询 SQLite。设备操控记录复用已有的顺序索引。取消请求会停止对应的排队或在途读取，记录写入可以继续。

### 网关性能上报

网关通过 `GET /api/performance/status` 同时读取采样配置和 Manager 的接收状态。加载历史数据期间，网关只保留最近 20 份样本，等 `data.collecting` 为真再成批上报。恢复期间只安排一次状态检查，重试间隔从 1 秒逐步增加到 15 秒。正常运行时每 30 秒检查一次。停用采集会取消上报并清空待发样本。网关退出会取消状态读取、上报和定时器。

### Manager 插件运行时

源码热补丁的清单校验由 `sourcePatchCatalog.ts` 统一提供给构建与监听；`SourcePatchWatcher` 自动发现新模块并按依赖分组编译。`ManagerSourcePatchService` 持有动态注册记录、不可变基线、模块 Worker 和发布回执，插件通过通用 `host.manager.source-patches@1` 调用导出函数，不向核心增加模块名分支。新增模块的依赖初值与后续迁移边界见[源码热补丁](source-hot-patches.md)。

正式 Manager 只通过 `startManager()` 初始化。`src/plugin-kernel/` 负责 Manifest 校验、包 revision 隔离、单一 Profile、能力图、权限、generation 和 effect 释放。默认构建从 `dist/plugins/profiles/desktop.json` 与 `dist/plugins/packages/` 加载；树外插件可通过 `RABIROUTE_PLUGIN_PROFILE` 和 `RABIROUTE_PLUGIN_PACKAGE_ROOTS` 选择独立 Profile 与额外包根目录。运行时不读取旧配置格式，也不从源码插件目录加载。

`src/plugins/` 中的内置插件各自拥有独立包 ID、Manifest、Manager 入口和中英文说明。它们与树外插件都通过 `@rabiroute/plugin-sdk` 使用 `services`、`contributions`、`permissions` 和 `effects`。宿主提供版本化原语能力；插件通过 `provides`、`requires` 和 `optional` 组合，不通过中央包枚举互相调用。

`GenerationRuntime` 按真实依赖组件切换。revision、配置、权限和依赖 revision 不变时复用现有实例；变化只重载受影响组件。缺少必需能力的实例进入 `waiting_dependency`。候选激活或 effect 发布失败时，旧组件继续服务；不相关组件照常更新。成功发布后释放旧 effect scope。Manager API 从 generation 的不可变 service 与 contribution 快照生成 Plugin Catalog；Web 模块按包 ID、版本和 SHA-256 revision 发布不可变资源。

`ManagerPluginRouteRegistry` 按已发布的 activation 隔离路由。同一插件在同一次激活中分批注册的设备、视频和 peer 路由全部保留；新激活发布后只选择该实例的最新已发布激活，不混用旧路由。每个 disposer 只移除自身注册批次。插件显示 active 不能单独证明全部 HTTP 入口可达，验收须经过真实注册表分发。

```text
plugins/contracts/plugin-sdk/
src/plugins/<package-id>/
plugins/profiles/desktop.json
src/plugin-kernel/
dist/plugins/
data/plugins/.runtime/
```

### Manager 插件持有的运行资源

构建命令 `scripts/instrument-automatic-code.mjs` 只采集一次源码、编译配置和网页输入。模块记录与后端文件摘要使用同一份源码，网页摘要仍只覆盖网页所需的文件。独立构建进程直接读写文件，运行中的更新服务继续使用异步读写。

插件包加载子进程每批最多处理 4 个文件，按相对路径的固定顺序计算包摘要。批内文件预计合计超过 2 MiB 就分批，单个大文件单独读取。复用前核对源包和已发布副本的内容、清单身份及目标宿主。未命中时，新版本仍以暂存目录的实际字节为准。任一文件失败都要等同批操作结束再清理。插件注册接口按最多 8 项的小批次让出主线程，发布前再次核对取消状态。

全局关闭先封闭新入口，并通过包 Catalog 原有的幂等 `dispose()` 取消尚未发布的元数据准备；原 Catalog 资源 owner 继续等待同一清理 Promise。更新批次等待所有已进入的加载 lane、原元数据子进程关闭和临时目录清理，取消后不再调度下一包或回退旧包，随后才完成更新队列与 Kernel 的关闭。单次请求取消只停止自身批次，不关闭共享 Catalog；已发布不可变包不作为未发布临时目录删除。

插件资源激活函数需要把有顺序要求的卸载步骤放在同一个 disposer 中。Manager 根 Fiber 还持有 `managerReadWorkerPool`、`managerCatalogWorkerPool`、`managerPerformanceWorkerPool` 和 `CoalescingMessageProcessingBoardPersistence`。Manager 退出与启动失败由 `ManagerRuntimeOwner` 按实际预算串行执行插件 Kernel 关停、共享资源 Runtime 卸载和 Cordis 根释放。共享资源 Runtime 先停止持久化服务并刷新待写数据，再停止读取池；任一停止失败时仍继续清理其余资源，最后汇总第一个错误。读取池拒绝新任务、取消排队和共享请求、终止活动与空闲 Worker，并等待子进程退出。Cordis 同一 Fiber 的多个 disposer 通过 `Promise.all(...)` 并行执行，不能依赖多个 `ctx.effect()` 的登记顺序。一个插件需要按以下顺序停止：

```text
unregister routes
→ stop accepting new requests
→ drain accepted requests
→ stop plugin-owned workers/processes/timers/sockets/services
→ await resource exit
```

`ManagerPluginRequestTracker` 拒绝新工作，并同时等待 HTTP response 与 `trackOperation()` 登记的实际业务 Promise。拥有外部资源的插件先移除路由批次，再等待已接收的发送、任务、配置写入、扫描和回调，最后在同一个 disposer 中停止资源。Remote Agent 回调使用插件级 `AbortSignal` 并等待真正结束；NapCat 由 `napcatLifecycleOwner.ts` 按路由绑定维护持久进程记录，停止前核对 PID、创建时间和程序路径；删除、停用及启动恢复都使用同一入口，普通 QQ 不作为发现目标。RabiLink 保存活动运行 Promise，停止时 abort 并等待运行结束；停止期间排队的配置会在 stop 完成后重启，但第二次 `stop()` 会先清除目标 signature，从而取消该排队重启。通用 `PeerLanServer` 关闭 listener 和活动 Socket；本地 WebGUI、Speech、SSE 与 Relay 回写都绑定停止信号。配置 watcher 的 `afterReload` 和 Rabi 身份配置 PATCH 都等待异步 Relay 同步。`GenerationRuntime` 按依赖组件生成候选并发布不可变快照，发布成功后逆序释放旧 effect scope；候选失败时释放候选资源并继续使用旧 revision。

Manager 端点、身份、完整必需插件集与 handler READY 不等待计划存储的 NAS 恢复；READY 后父进程主线程不得触碰远端文件系统。`managerWatchBroker.ts` 只对本地根目录使用原生 watcher；UNC 配置与插件根由可终止子进程执行有界 `readdir/stat`，超时后必须确认旧 child 退出再重建。`gatewayDiagnosticsSnapshot.ts` 把角色、状态和日志诊断交给 `managerReadWorker`，`/gateways` 与 `/api/gateways` 只读取带单调 revision 的深冻结内存快照；刷新失败保留上一份快照并显式标为 stale/degraded。远端角色与计划读取复用通用 `manager` 隧道和目标 PC 的既有接口、读 worker 与有界预算，不再使用独立 RPC 清单读取模块或旧同步索引。后台 watcher 或快照降级进入 `/health` 诊断，但不能阻塞回环控制面。

内置与树外 Manager 插件都在 Manager 进程内执行，并受同一 Manifest、能力图、权限和 effect scope 约束。当前插件合同面向可信扩展；需要运行不可信代码时，应新增独立进程宿主并定义跨进程能力合同，不能把进程内权限检查当作安全沙箱。

业务事实仍由原模块拥有：Route 配置归配置仓库，运行状态归 `RuntimeRegistry`，消息处理记录归 `MessageProcessingBoardStore`，Outbox 归外发模块，计划和记忆归 Role Knowledge。插件只拥有自己的注册和运行资源。

### `src/manager/controlPlaneRoutes.ts`

这是 Manager 的最小 HTTP 宿主与插件组合根。中心 HTTP 链只保留局域网鉴权、只读写门禁、插件路由分发、Manager SSE、插件目录/对账、静态资源、控制路径 JSON 404 和其他路径 WebGUI HTML 回退。`/manager` 与所有 `/manager/*` 都按控制路径处理。生产业务路由使用稳定 `routeId` 和真实 `exact` 或 `prefix` matcher；`dynamic` 只保留为扩展合同。Registry 拒绝重复 `routeId`，也拒绝 method 重叠时的 `exact/exact`、`exact/prefix` 与 `prefix/prefix` 路径冲突。`/meta`、`/manager-config` 等非 `/api` 路径也使用显式静态声明。

它还负责创建共享服务、组装插件 hook、启动 HTTP server、维护配置 watcher 和执行进程级关闭。新增业务 HTTP 分支应进入对应插件的专用 route/service 模块，不再直接追加到中央请求链。

可能遍历大量历史文件的读操作不能直接占用 Manager 的 HTTP 主线程。用户请求的完整计划列表、计划历史和记忆整理记录复用 `managerKnowledgePageWorkerPool` 的有界交互队列；后台诊断继续使用 `managerCatalogWorkerPool`，该队列阻塞或无法确认退出只影响其所属任务。分页计划按需启动最多 6 个读取进程，每个进程依次处理最多 3 个角色的目录。每个角色分别维护目录变更版本、文件监听和查询上限，最多接受 32 个未完成的请求。18 个名额都占用后，优先回收最久未用的空闲目录。同一新角色的并发请求共用一次替换。释放目录会关闭该角色的文件监听并清空缓存。最后一个角色退出时等待进程关闭确认。没有空闲目录时继续返回容量错误。首次打开未就绪的目录时，页面仍需按提示重试。`manager/managerReadWorkerPool.ts` 使用常驻子进程。Windows 上的目录读取进程采用普通优先级，`managerCatalogWorkerPool` 仍限一个进程。角色目录与网关状态读取按需加载依赖。各个池分别处理语音历史、记忆目录、Agent 扫描、性能 JSONL 解析、性能汇总和响应 JSON 序列化，并分别限制同时执行数、等待队列和执行时限；所有池合计最多执行 6 项重任务，避免一次 Agent 扫描让其他只读请求长期排队。一个池的子进程退出无法确认时，只拒绝该池的新任务并保留其并发额度；其他读池仍可使用剩余的全局额度，不能被跨池封锁。请求断开或超时时终止对应子进程，后续请求再创建替代进程。子进程在请求之间复用模块缓存，避免记忆目录读取反复支付进程启动和模块加载成本。范围相同且只要统计的并发语音请求、相同参数的并发 Agent 扫描及相同性能查询共享一个任务。性能池同时执行 1 项、等待 1 项、超时 60 秒；队列满时返回 503，不在主线程回退。Codex 任务扫描按 200 条分页，Desktop 任务目录阶段最多等待 8 秒，并记录 `manager.agent_scan.desktop_ready` 与 `manager.agent_scan.codex_catalog`；WebGUI 只在用户要求时继续加载后续页。消息处理看板列表只构建界面摘要，附件、原始回复上下文和完整证据由单项详情接口读取。计划目录冷读使用异步并发文件 I/O，同一角色的并发请求共享一个缓存填充任务；热读直接复用内存目录，文件监听只刷新变化项。Manager 开始监听后在后台预热各角色计划目录，不延迟 HTTP 就绪。单计划创建、修改和绑定更新提交后只读取该计划的投影，并增量更新父进程中的完整目录缓存；只有会改变整套状态定义或其它角色级元数据的命令才重新读取完整目录。`messageContextStore.ts` 先用归档索引的起止时间过滤文件，再读取可能命中的正文。性能存储启动时按流逐条读取已有 JSONL，不整文件读取和拆分。`manager/operationalLog.ts` 接收 Manager 和 Gateway 的统一数据变动事件，按时间片异步追加到同一份日分片；记录包含 owner、action、target、dataSource、outcome 和请求追踪字段，不包含业务正文。失败批次保留在内存中退避重试，并通过 `/meta.operationalLog` 和 Manager 健康状态报告降级。默认按 30 天和 512 MiB 历史分片上限清理。正常退出会等待消息处理快照和操作日志完成写入，再结束进程。控制面诊断通过 `manager/jsonlTail.ts` 从文件尾部读取有限记录，同一次响应使用请求级缓存，避免不同卡片重复读取同一份日志。`/meta.readWorkers`、`/meta.catalogWorkers`、`/meta.agentScanWorkers`、`/meta.performanceWorkers`、`/meta.messageProcessingPersistence`、`/meta.operationalLog` 和 `/meta.httpLimits` 提供不含业务正文的运行诊断；各子进程状态中的 `executionMode`、`workerPids`、`globalActive`、`globalMaxConcurrency`、`terminationBlocked`、`workers` 与 `spawnedWorkers` 用于检查隔离方式、总预算和异常重启。

它已经接入：

- `ManagerConfigRepository`
- `RuntimeRegistry`
- `statusPayload`
- `agentAdapters/managerApi`
- `agentThreads`：为缺少 Codex Desktop 连接器工具的后台 Agent 提供受限的正式线程查询、读取、创建和续投能力。
- `messageEndpoints/*`
- `outbox`
- `roleKnowledge`
- `manager/personaCatalog`：统一角色目录扫描、Markdown 标题解析、回退文件选择和缓存；Route 摘要与跨角色目录不得各自建立名称真源。
- `manager/personaMessageAuthority`：生成并校验同时绑定 Route 与角色的 HMAC 凭据；密钥只保存在本机运行数据中，目录、timeline 和投递回执均不返回凭据。
- `manager/personaMessagingRoutes`：保持为薄 HTTP 层，提供不暴露角色正文和本机目录的角色列表，校验来源凭据、目标 Route、跳数和持久幂等状态，再调用统一投递服务。
- `manager/rolePanelDelivery`：本地角色面板与跨角色入口共享的唯一投递语义。处理端接收成功后才写 `status=sent`；失败写 `status=failed`，不能留下错误的成功记录。
- `manager/durableDeliveryIdempotency`：Agent 普通回复和跨角色消息共用的持久 reservation/receipt 机制；同 ID 同请求只保留一个终态，内容变化冲突。只有调用方提供权威 `missing` 回读时允许一次恢复重试，结果不确定时不自动重放。

后续收敛方向：

- 新 endpoint 优先放到专门 Module，再由 `controlPlaneRoutes.ts` 接线。
- 避免在这里新增配置 normalize / validate。
- 避免在这里新增具体平台扫描细节。

`RABIROUTE_MANAGER_READ_ONLY=1` 是构建产物验收专用模式：禁止业务自动启动和 HTTP 写入，不重启当前 Host generation。`scripts/test-built-manager-readonly.mjs` 在隔离回环地址启动构建产物并等待 stdout READY，读取 Gateway 摘要、`GET /api/personas` 顶层 `personas[].personaId`、主机通用语音消息及逐角色语音账号归类和语音会话视图。验收不调用已退役的同步 manifest、索引或冲突接口；声纹与转写的角色隔离门禁继续保留。证据仅保留脱敏状态、数量与构建哈希，不含正文、角色标识、路径、token 或私有地址。本轮文档修改没有运行该构建产物验收。

### `src/manager/configRepository.ts`

管理 Route 配置与 manager 配置。

职责：

- 读取 `data/manager.json`。
- 确定 `routeRoot` / `rolesRoot`。
- 初始化示例数据目录。
- 读取和写入 `data/route/*/adapterConfig.json`。
- fallback 读取 `personaConfig.json` 里的 notification rules。
- 调用 shared config model 做 normalize / port assignment / conflict validation。

### `src/manager/configMigration.ts`

旧配置只在读取边界迁移到当前 Schema。运行模块和 WebGUI 不维护第二套旧字段语义；迁移结果由 `ManagerConfigRepository` 统一校验和写回。

### `src/shared/gatewayConfigModel.ts`

Gateway 配置的事实源 Module。

职责：

- `GatewayDefinition` / `RouteProfileDefinition` / `NotificationRuleDefinition` 类型。
- config name / role id sanitize。
- message adapters normalize。
- NapCat instances normalize。
- template / rule normalize。
- GatewayDefinition normalize。
- 校验并自动分配 RabiRoute 自己监听的端口。
- NapCat HTTP 是出站依赖地址，不是 Route 拥有的 listener；多个 Route 可以共用同一地址，配置归一化不得为了消除所谓端口冲突而改写它。

凡是“Route 配置不变量”，优先放这里。

### `src/manager/runtimeRegistry.ts`

管理 Gateway runtime 的集合和日志。

职责：

- 保存 `GatewayRuntime`。
- 根据 id 查找 runtime。
- 删除缺失 runtime。
- 截断 runtime log。

不要让控制面散落多个 `Map<string, GatewayRuntime>`。

### `src/manager/statusPayload.ts`

负责拼 manager 总状态 payload。

当前较薄，但它是状态 read model 的落点。后续如果 WebGUI 状态结构继续复杂化，应优先深化这里，而不是把 payload 拼接继续堆在 HTTP handler 里。

## Message Endpoint 管理

独立消息账号由「消息端发现」提供，按网关、消息端和账号实例区分。`src/messageEndpoints/messageServiceDirectory.ts` 识别实例和历史目录，`messageServiceHistory.ts` 在读取前后检查来源和授权。旧记录缺少网关时，仅允许独占该目录的连接匹配。复用网关的多个 QQ 账号不能接收缺少账号标识的旧记录。账号页面和角色页面共用 `ribiwebgui/src/messageServices/`，角色查询沿用指定电脑的读取入口。

消息端和角色编辑器共用 `ribiwebgui/src/automation/` 的控件及词条，按各自的插件生命周期加载。设备互联的 `web/computer/DeviceControlHistory.vue` 由 Core 持有。操控记录按来源电脑、Agent 端和会话 ID 复用标题。一次最多补读两个标题，离开视野即撤销，读取被拒时清除相应缓存。操控记录本身被拒时，列表、详情和预览一并清空。

`src/messageEndpoints/` 放消息端的管理和扫描能力。

- `napcatManager.ts`：NapCat Shell 准备、WebUI token、OneBot 配置、健康检查、启动/停止、扫描。
- `napcatWebuiSession.ts`：仅在 Manager 内复用短期管理凭据，合并并发认证，认证明确失效后重新获取；不拥有 QQ 登录状态。
- `napcatHealthScan.ts`：按 runtime/instance 并行执行纯只读 NapCat 健康观察，在共享截止时间内返回部分结果。
- `manager/scanController.ts`：为独立消息端探针提供并发起跑、共享截止时间、超时/错误诊断和 fallback 结果。
- `manager/messageAdapterHealth.ts`：把 QQ、个人微信、RabiLink、语音等入口汇总为彼此独立的 operational health；不把单入口故障提升成全局离线。
- `webhookLikeScans.ts`：Webhook / XiaoAi HTTP callback 端点扫描；旧 FenneNote 探测已移除。
- `wecomManager.ts`：企业微信主动 WebSocket 长连接的扫描 read model，检查 SDK、bot id/secret、连接认证状态和最近消息。
- `remoteAgentManager.ts`：远端 Agent 设备发现、密码挑战、连接、任务、事件和文件回传。

这些 Module 面向 manager 控制面，不参与 Gateway 子进程的实时消息处理。

## 页面读取与失效

- 直接打开插件页面时，WebGUI 优先加载目标页面所需的模块。目录恢复时，路由会核对目标页面仍已注册且仍有访问权限，再恢复原地址和查询参数。
- 设备列表和消息账号列表合并密集的状态通知。当前读取可以完成，同一批通知只需一次后续刷新。切换来源或失去权限后，旧结果不能更新当前视图。设备和账号页面将可保留的历史数据标为只读。
- 角色聊天按需读取角色目录。只有查看关联关系时才需要额外读取连接。计划与记忆按角色和来源电脑加载，归档视图同时读取已启用的两类记录。快速文件统计无法区分近期目录中的已归档条目，分项数量以分页结果为准。
- 读取失败可在对应区域重试。保存、发送和更新仍按原操作编号核对结果。

## Role Knowledge

`src/roleKnowledge.ts` 管角色计划和记忆：

- active plans
- recent memories
- consolidated memories
- memory consolidation runs
- role skills
- Agent 上下文快照

`src/plugins/io.rabiroute.manager.persona/src/personaPlanWorkflow.ts` 读取并校验每个角色 `personaConfig.json.planWorkflow`，它是状态 key、名称、说明、颜色、顺序、视图和生命周期规则的唯一真源。`src/roleKnowledge.ts` 只把 `plan.status` 当作配置 key，并通过 workflow role 与状态属性校验分析、信息不足、审批、执行、完成和归档，不包含十态枚举。v1/v2/v3/v4 配置第一次读取时由同一模块迁移为 v5：在审批标记后复用匹配的启用“已审批”定义或新增默认定义，并绑定 `roles.approved`；匹配定义未启用时拒绝迁移。其它自定义状态、说明和相对顺序保持不变。v1 仍先补齐 `roles.informationNeeded`，v2/v3 只更新未自定义的旧默认说明。v5 目录读取不自动恢复被移除的状态。`archiveStatus=未归档 | 已归档` 是独立归档变量；只有配置为 `terminal` 且 `archiveEligible` 的状态可以在 `archiveAfterHours` 后归档，归档时保留原 key。`src/roleKnowledgePresentation.ts` 返回配置中的 label、description、palette、order 与 views；`src/roleKnowledgePagination.ts` 动态生成状态筛选和 `byStatus` 计数。状态配置 revision 参与展示缓存。已归档计划在普通列表和关键词召回前被排除，只能通过明确计划 ID 或归档视图读取。状态移除采用 `enabled → retiring → retired`，当前计划先迁移，旧定义继续解释归档计划和追加式历史。

计划目录的物理写入只有一个边界：`src/planStorageRepository.ts`。它拥有跨进程 lease、完整终态快照、publish/receipt 恢复、active/archive 迁移和旧布局冲突隔离；`src/roleKnowledge.ts` 只组装业务终态并调用 Repository，不直接创建、改写或移动计划目录。Manager 在可终止的 one-shot child 中依次执行 lifecycle recovery、旧布局迁移、feedback WAL recovery 和 `planStoragePackageRecovery.ts` 的 `recoverStoredPlanPackages()` 旧事务恢复（不得接受新同步）。后台恢复不阻塞 Manager READY。后台恢复状态仅用于诊断，不授予或拒绝计划读取、变更、反馈及打开已绑定计划 Agent 的资格；这些请求继续由原目标 owner 处理；目标计划仍由 Repository 处理自己的事务和冲突。恢复状态在 `/health` 中可见，Host 与 Tray 保持当前 application generation。`src/planAttachments.ts` 只负责附件数量/大小限制、本机路径或 Base64 读取、图片/视频签名校验、哈希及待提交字节准备，不能自行落盘；附件和 `plan.json` 必须随同一次 Repository transaction 原子发布。`src/plugins/io.rabiroute.manager.persona/src/manager/planAttachmentRoutes.ts` 只按 `roleId + planId + attachmentId` 提供受控读取，在响应前同时校验词法路径和 realpath 都没有离开该计划目录；图片/视频以内联响应返回，视频支持单段字节范围读取，公开计划 DTO 去掉本机 `path`。WebGUI 只消费该 HTTP 边界来绘制固定宽度的 16:9 图片、视频和 Markdown 简短预览卡片、普通文件卡片及页内完整预览；Markdown 卡片只流式读取正文开头并转成截断纯文本，不在卡片中执行 Markdown HTML、链接或图片。局域网资源统一通过 `managerResourceUrl` 附加当前会话认证；WebGUI 不拥有计划编辑器或任意路径读取能力。

`src/manager/managerStorageMutationAdmission.ts` 定义工作进程的单次不可逆提交准入，不是可续期授权 lease。HTTP 的原始请求授权只留在父进程，由 `roleStorageApplication.ts` 与 `managerStorageMutationPool.ts` 在异步读取、入队、派发和准入时复验。IPC v2 的完整 fence、稳定 requestId、本次派发随机 nonce、固定阶段与序号须精确匹配；nonce 不进入持久 payload、摘要或审计。准入发生在回执查询、回执预留、事务恢复及业务访问之前，不能把异步握手放在同步文件锁回调里。允许后可完成整个操作；撤销只拒绝尚未准入的操作，不保证撤销返回后零发布。已派发拒绝和中断保守保留 unknown，原幂等键可能已有历史写入，须先权威回读。更强的撤销屏障需要跨进程共享的授权、提交与恢复协调边界，目前尚未实现。源码回归不代表 Host 部署或双机验收。

计划状态批量退役不是跨计划原子事务：进入首个计划写入边界后，后续验证、CAS 或 I/O 异常保留不确定回执，不得报告“未开始”或释放幂等键。未完成退役目前没有持久批次进度证明，工作流 ETag 不变或状态看似退役都不能证明该请求可重试或已完成；恢复失败关闭，须权威回读及人工协调，不自动重放。单计划请求的生命周期恢复仅访问该计划的事务目录并核对 manifest 身份；全角色扫描仅由明确的启动恢复入口使用。

`src/planFeedbackSubmission.ts` 是反馈写入的唯一 command service：它在同一个计划 lease 下重读计划、校验 `stepId/guidance/mentions`，再委托 `src/planFeedbackStore.ts` 以 WAL transaction 原子提交 JSONL 与附件。`src/planFeedback.ts` 只保留公开类型、读取折叠和 post-commit 状态更新，不是第二个物理写入器。同一 `feedbackId` 使用固定 `response-<feedbackId>` 结果 ID；`guidance` 只关联 `planId`，用于角色配置中 `acceptsGuidance=true` 且未进入审批的状态，`approval_suggestion` 关联审批步骤。Manager 的 `/api/roles/:roleId/plans/:planId/feedback` 在 durable commit 后立即返回稳定 `202`，Agent/秘书投递进入响应后的持久 post-commit saga。`src/manager/planQaFeedback.ts` 以 `feedback.id` 作为稳定 `deliveryId`，重试前权威 readback；已接收、仍执行、确认缺失分别进入成功、等待和安全重试。`src/manager/planFeedbackRecovery.ts` 参与同一计划存储资格恢复，处理未完成 WAL 和 post-commit/dispatching/dispatch_failed 状态，不能以不确定错误重放第二份反馈。`src/manager/planSecretaryAssignment.ts` 解析计划独立 `secretaryBinding`：已有有效绑定固定复用；未分配时按 planId 从当前启用秘书池稳定选一个并由 `controlPlaneRoutes.ts` 通过规范 `updatePlan()` 保存。启用秘书时，引导/审批正文直达业务任务，负责秘书同时收到控制通知；业务绑定不完整时完整反馈优先交给秘书。只有没有可用秘书时才走角色 Agent 回退。终态统一发布 `plan_feedback_changed`，事件不进入角色面板 timeline、兼容消息历史或统一会话账本。绑定业务任务收到引导后必须 PATCH 整个计划，并在需要时调整后续步骤，再用固定结果 ID 写无 `stepId` 的 `guidance_response`；审批仍写 `approval_response`。`guidance` 和 Agent 回复不改变状态。用户审批的 durable 保存则在同一 WAL 事务中发布反馈、表单、附件与计划快照，将 `markerStatus` 设为配置 `roles.approved` 的 key，保持 `activationStatus` 不变。WebGUI 消费 `presentation.approval.state=approved`，折叠审批区；编辑时回填持久数据，再提交追加历史。已审批只表示意见已提交，不授权全部选项或自动实施。仅在同一 `feedbackId` 的 confirmed 成功投递且计划版本未变时，post-commit 流程才转为配置 `roles.analysis`；`pending/failed`、不确定结果及过期回执都不能覆盖当前状态。

`src/context/rabiContextManager.ts` 是角色上下文触发的唯一归口。它把 `session_start`、`user_prompt`、`reasoning_pre_tool`、`reasoning_post_tool`、`message_delivery` 和无副作用 `preview` 映射为统一的召回、归档、`viewedAt` 与呈现策略，也是生产代码中 `roleKnowledgeSnapshot()` 的唯一调用方。

`AgentPacket` 把正常路由事件适配为 `message_delivery`；`manager/codexHookContext.ts` 把 Codex lifecycle Hook 适配为 session、prompt、推理期触发和计划任务 `Stop` 完成事件。上下文事件通过 `routing/roleKnowledgeContext.ts` 生成同一份“记忆与计划”视图；`Stop` 不进入召回，而是按 `roleKnowledge.ts` 保存的计划 `taskBinding` 精确匹配执行会话，并在私有状态中按 `sessionId + turnId` 去重。

计划完成提醒的实际交接由 `manager/planTaskCompletionDelivery.ts` 负责：选择同角色的唯一 gateway 或计划指定 gateway；启用秘书时把官方 Stop 结果经 Manager 线程桥直接投给 `secretaryBinding`，携带业务任务自己的 `sourceThreadId` 和 `sourceAgentType=plan_agent`，不写主角色角色面板。只有没有可用秘书时才写角色面板 timeline 并调用原 `triggerGatewayRolePanelMessage` 回退链。源目标同会话会失败关闭，避免 Stop Hook 循环。真实 prompt 始终只走 Desktop IPC，目标 Desktop owner、统一秘书模型、工具和审批没有第二真源。`manager/controlPlaneRoutes.ts` 只负责分配持久化、依赖接线和 HTTP 入口；插件只转发官方 Stop 字段，不能修改计划状态或读取 transcript 猜测完成。双真实 Desktop 任务验收前该能力保持实验状态。

注意：角色知识属于 Agent 上下文，不属于 RouteDecision。不要让路由是否命中依赖记忆内容。

## WebGUI

侧栏 RabiLink 统一承载 `#/rabilink?tab=home|agents|config`，旧 `#/lan-agents` 只重定向到 `agents`。`RabiLinkSettings` 复用 `/api/rabi/identity`，实例名称/GUID、Relay 连接、Agent 上传上限及高级连接参数（超时与本机语音服务地址）仍以 `data/Config.json` 为唯一配置真源；Settings 不再保留副本，目录和 LAN 访问留在原设置页。主页改用紧凑的原生中文只读视图，不再嵌入 `/admin` 或 `/manage`。浏览器调用 `GET /api/rabi/link-home`，Manager 使用服务端保存的应用 token 请求配置 Relay 的固定 `GET /api/rabilink/peers`，按应用隔离并仅投影电脑名、标识、在线状态和服务白名单。token 不返回主页浏览器、不进入 URL，该列表请求不取得 Relay 服务器的网页管理员身份；这不限制已鉴权设备使用目标 PC 的 `manager` 服务。Relay 地址不接受 userinfo、query、hash 或路径前缀。未配置、连接失败、认证失败及读取失败必须单独呈现，不能冒充零设备或首次初始化；只有成功读取的空列表才表示没有设备。管理员操作另从新窗口打开 `/manage`，需要独立账号登录，主页读取不依赖其 Cookie。此处描述现行方案，不代表部署或真实浏览器交互已验收。

`ribiwebgui/` 是 Vue + Vuetify 最小宿主。页面、导航、设置区、状态卡和主题来自 Manager 的受控插件贡献目录；宿主负责路由外壳、安全渲染、连接与恢复，不维护第二份插件入口清单。

关键位置：

- `src/stores/gatewayStore.ts`：调用 manager HTTP 接口并维护配置状态。首屏使用 `/gateways?summary=1&includeConfig=1`，保留完整可编辑 Route 定义，但只取轻量运行状态；控制台、消息适配器和日志诊断页通过 `ensureDiagnostics()` 按需补取完整诊断，避免角色页和知识页反复扫描日志、消息文件与所有角色全文。
- `src/pages/RoleKnowledgePage.vue`：通过 `/api/roles/:roleId/plans` 和 `/memory` 展示当前角色计划与记忆；计划主体只读。首屏使用 `loadRolePlanPage()` 读取 8 条摘要并立即挂载，摘要包含当前步骤标题、进度和附件数量；后续摘要仍按每批 8 条后台补齐并使用 `facets=0`。视口附近通过 `loadRolePlanPreview()` 请求 `detail=preview`，只合并计划描述、当前步骤说明、阻塞信息与附件元数据，队列最多 4 并发；附件保持在折叠卡片中可见。展开卡片时 `loadFullPlanDetails()` 再调用完整单计划接口，取得全部步骤和审批合同，并独立刷新 Agent 状态与反馈；“工作留痕”继续单独读取历史。首屏全局进度只覆盖首批列表，后台目录补齐和卡片预览使用数量状态及卡片内提示。记忆先取当前分类 24 条并按最多 100 条补齐。Manager 控制面使用紧凑 JSON，单计划预览和完整详情复用预热目录缓存；冷缓存由异步并发文件读取建立，同一角色共用填充任务，文件监听只重读变化文件。目录跳转只挂载目标起点的有界窗口并提升目标预览优先级，不新增浏览器侧事实源。WebGUI 使用 Vue `KeepAlive` 保存本次浏览器会话中的计划页实例；页面失焦、隐藏或切换到其它 WebGUI 页面时只暂停观察器和读取，返回后恢复已加载详情、筛选、展开状态与阅读位置。只有显式刷新操作或浏览器重载会丢弃并重建该缓存。排序筛选弹窗立即挂载轻量外框，并在浏览器完成一帧绘制后异步挂载控件；标签候选复用首批计划响应中的 Manager facets，并通过虚拟列表只创建可见行，不为弹窗维护第二份业务数据，也不在打开时追加请求。审批合同仍由 Manager 的 `presentation.approval.stepId` 定位，只有 `ready/enabled=true` 可提交；计划级引导只提交 `planId`。反馈成功后更新本地卡片并监听 `plan_feedback_changed`。
- `App.vue` 统一将响应式 URL 同步到 `gatewayStore.syncRouteSelection`。`routeScopedNavigation.ts` 解析正式路径及插件恢复页的原始 `from`；`main.ts` 等首个路由确认后挂载。Store 只在无明确 Route 的入口选择默认配置，显式未知 Route 保持未选中；各页面不再通过双向 watcher 回写 URL。路由下拉通过 Router 历史导航切换，名称编辑仅保留当前消息适配器配置的定向地址更新。
- `src/components/PlanAttachmentGallery.vue`：描述区与审批区共用图片、视频和 Markdown 预览卡片；附件 URL、加载状态、摘要缓存与预览弹窗仍由计划页拥有，不新增查询或存储真源。
- `src/components/PlanFeedbackComposer.vue`：计划引导与审批意见共用的输入组件。`@` 引用、Enter/Shift+Enter、文件选择、剪贴板粘贴、附件预览和删除只在此处实现；页面只传入两类反馈各自的可编辑条件、提交条件和文案。
- 计划详情展开时，通过 `manager/planAgentStatusRoutes.ts` 按需读取该计划 `taskBinding` 与可选 `secretaryBinding` 的真实会话状态；页面刷新后只补查仍保持展开的计划，不在目录摘要加载完成后扫描全部绑定。`manager/planAgentStatus.ts` 按绑定的 `agentType` 分派：Codex 读取 Desktop 任务，DSH 通过 apiproxy 读取 DSH 会话；它负责 2.8 秒有界读取、同绑定请求去重、workspace 校验以及 Agent 工作状态与会话状态的分离。Windows 普通路径与 `\\?\\` 扩展路径先归一化再比较。WebGUI 的 3 秒请求预算只决定何时显示未知。打开动作只定位已核对的精确绑定：Codex 调用 `openCodexDesktopThread()`，DSH 打开带 `rabiSessionId` 的 DSH Web 页面；两者都不发送 prompt、不创建任务或会话，也不走备用 Runtime。
- `src/roleKnowledge.ts` 为近期记忆列表生成并缓存沉淀投影。投影用 `updatedAt` / `recalledAt` 计算每条记忆的 24 小时候选时间和 72 小时触发时间，返回 `triggersNextConsolidation` 与 `willEnterNextConsolidation`；记忆目录写入或外部文件变化时与目录缓存一起失效。`src/plugins/io.rabiroute.manager.memory-consolidation/src/manager/memoryConsolidationScheduler.ts` 读取最早截止时间并设置一次性任务，到点后重新核对活跃时间、创建 run 并投递 Manager 内置事件。最不活跃记忆到达 72 小时时，`recentMemoryConsolidationCohort()` 固定 `triggerAt` 与 `candidateCutoffAt`，列表投影和真实整理 request 共用该结果，避免晚执行时扩大候选范围。新记忆写入 `.md`，结构化字段保存在元数据区，正文保留标准 Markdown；旧 `.json` 继续读取，同 ID 时 `.md` 优先。`RoleKnowledgePage.vue` 只消费 Manager 结果，不在浏览器复制沉淀候选算法。
- `src/memoryConsolidationAgent.ts` 只负责 Codex 独立记忆整理任务的精确 owner、持久绑定和 Desktop IPC 投递。配置开启时，`forwarding.ts` 只把 `manual_trigger + memory-consolidation` 投给“`<主角色任务名> 记忆整理`”；首次投递前确认主角色 Desktop 任务可读，默认模型为 `gpt-5.6-terra`。失败不回退给主角色或备用 Runtime。
- `GET /api/roles/:roleId/memory?counts=1` 只返回近期、沉淀、已归档来源和整理 run 的数量。`RoleKnowledgePage.vue` 在任何顶层标签首次进入时都让该请求与计划首屏并行，避免默认停留在“当前计划”时记忆标签长期显示 0；记忆正文仍只按当前可见分类分页读取。
- 记忆卡片直接渲染安全 Markdown，卡片最高 512px 且裁剪溢出，完整内容通过详情打开。`markdownPreview.ts` 只允许 HTTP(S) 图片，禁止本机绝对路径、`data:` 和脚本协议。
- `src/pages/OverviewPage.vue`：总览和运行状态。
- `src/pages/RouteConfigPage.vue`：Route 配置编辑。
- `src/pages/RuntimeLogPage.vue`：运行日志。
- `src/plugins/io.rabiroute.manager.persona/web/pages/PersonaTemplatePage.vue`：角色和模板相关页面；`persona.md` 只在首屏显示最多 420 字的纯文本摘要。
- `src/pages/PersonaDocumentPage.vue`：独立的完整角色 Markdown 阅读页。摘要页和正文页都通过受 WebGUI 访问控制保护的 `/api/roles/:roleId/persona-document` 读取当前角色文件；服务端只允许角色目录根部的单个 Markdown 文件，并限制为 2 MiB。安全 Markdown 渲染复用 `markdownPreview.ts`，链接协议受限、原始 HTML 转义、图片只显示占位。
- `src/components/PersonaAvatar.vue`：WebGUI 统一头像展示与首字回退；上传和文件安全由 Manager 负责。
- `src/utils/gatewayHelpers.ts`：前端配置辅助函数。
- `src/speech/speechControlClient.ts`：浏览器语音 HTTP Adapter；唯一知道 `/api/speech/*` 路径和 `{ code, data }` envelope 的前端 Module。
- `src/stores/speechStore.ts`：语音控制 read model、命令和共享事件流生命周期；RabiSpeech `/v1/events` 经 Manager `/api/speech/events` 推送麦克风、播放、音频流和记录落盘变化。每类事件只刷新自己的 read model，SSE 重连才做一次快照补漏，ASR 主机监视器与其他语音卡片不再周期请求后端。
- `src/plugins/io.rabiroute.manager.speech/src/manager/speechModelManager.ts`：主机级语音环境和模型权重安装边界。它只读取 `src/plugins/rabi-speech/model-catalog.json` 的固定别名，串行启动仓库内安装脚本，不接受浏览器提供仓库、URL 或路径，也不向响应暴露私有绝对路径。
- `src/shared/speechModelManagement.ts`、`src/pages/ModelManagementPage.vue` 与 `src/speech/speechModelManagementClient.ts`：模型管理 read model、语音模型页和浏览器 Adapter。「模型服务 → 语音模型」按需加载该页面；即使 RabiSpeech 未运行，也能列出和下载权重。任务变化通过 Manager `/api/events` 的 `speech_model_management_changed` 推送，SSE 重连只补一次快照，不轮询安装状态。旧 `/#/models` 地址跳转到「语音模型」标签。
- `src/lazyRouteRecovery.ts`：处理 WebGUI 重新构建后，长时间未刷新的浏览器标签页仍请求旧页面文件的情况。Vue Router 确认是动态导入或 chunk 加载失败后，保留用户刚才点击的目标页面和现有 `webgui_token`，只自动重新加载一次；会话级标记阻止连续失败形成刷新循环，其他页面错误不触发恢复。
- `src/i18n/index.ts`：唯一 locale 状态、浏览器偏好持久化、`<html lang>` 和切换事件。
- `src/i18n/catalog.ts`：人工校准的英文界面词条和动态文案规则。
- `src/i18n/domLocalizer.ts`：把已登记界面文案应用到 Vue / Vuetify DOM；跳过 `data-no-i18n`、代码块、输入正文和可编辑内容。
- `src/components/LocaleSwitcher.vue`：顶栏 `中 / EN` 切换入口。
- `src/pages/ProjectDocsPage.vue`：加载并渲染 `docs/user-guide/*.md`，提供双语任务导航、全文搜索、本页目录和可分享的 `?page=` 深链接；开发者 Markdown 通过仓库链接继续保持独立事实源。

前端可以做 UI 友好的默认值和展示转换，但配置不变量不要只存在前端。需要和后端一致的规则应进入 `src/shared/gatewayConfigModel.ts` 或由 manager 返回。

局域网访问同样遵守这一边界：`src/manager/globalConfig.ts` 拥有 `webguiLan` 配置真源，`src/manager/webguiLanAccess.ts` 拥有密钥生成、地址分类和鉴权规则，`controlPlaneRoutes.ts` 只接线 HTTP 门禁与 `/api/webgui-access`。`ribiwebgui/src/managerApi.ts` 只捕获 URL token、保存当前会话凭据并适配 fetch/SSE；`webguiLanRedirect.ts` 只在 Manager 已实际监听局域网时把回环页面切换到优先局域网 origin，并保留当前 hash Route/页面和一次性 URL token；`routeScopedNavigation.ts` 统一把 Route 配置名编码进 `#/routes/<Route>/overview|adapters|persona|knowledge|speech|runtime`，识别旧短路径并保留 hash query；`App.vue` 让左侧当前 Route 与当前页面类型共同决定 URL；各页面只消费这个稳定导航合同，不各自定义 Route URL 规则。`OverviewPage.vue` 仍只展示 Manager DTO、生成当前 Route 快捷链接和提交命令，不保存第二份正式开关或密钥。

RabiLink 远程 WebGUI 也保持前端与本机 Manager 的所有权边界：Relay 的 `/manage/<账号>/<RabiGUID>/` 只拥有账号会话、目标 PC 选择、静态构建和受限代理。普通 HTTP 请求进入 `webguiRequests`，PC 侧 `rabiLinkRelayRuntime.ts` 只把允许的请求头转发到回环 Manager，并回填状态、响应头和 Base64 body；`Range` / `If-Range` 与 `206` 响应用于媒体字节读取。Manager `/api/events` 不进入一次性队列，Runtime 维持一条本机 SSE，解析事件后通过 `/worker/webgui-events` 推给 Relay 的 `webguiEventHub`，再按账号应用和 PC 身份定向发布。Relay 登录 Cookie、PC 应用 token 和局域网 `webgui_token` 不相互转发或复用；请求/响应 Base64 与事件 JSON 都有独立大小门禁。

角色头像的文件读写、类型校验、内容寻址与原子配置切换集中在 `src/plugins/io.rabiroute.manager.persona/src/personaAvatar.ts`；`src/plugins/io.rabiroute.manager.persona/src/manager/personaAvatarRoutes.ts` 负责 `/api/roles/:roleId/avatar` 和表现 DTO，`controlPlaneRoutes.ts` 只注册路由。WebGUI 和 Qt 都通过 Manager HTTP 读取头像；Qt 不再通过本地 `RoleContextRepository` 读取角色目录。头像是角色展示元数据，不进入 AgentPacket，也不改变路由匹配或处理端投递。

语音控制链路采用明确的前后端分离：

```text
SpeechServicePage / SpeechHostMonitor
  -> frontend speech store
  -> frontend speech client Adapter
  -> Manager speech Interface
  -> manager/speechControl.ts
  -> localSpeechClient Adapter
  -> RabiSpeech Python implementation
```

`src/shared/speechControlContract.ts` 是 Manager 与 WebGUI 之间的稳定 camelCase Interface，也拥有 Route 语音默认值。`src/plugins/io.rabiroute.manager.speech/src/manager/speechControl.ts` 负责 Route policy、RabiSpeech payload 映射和 read model 正规化。`POST /api/speech/messages` 会等待 Gateway 子任务返回真实终态：Desktop owner `start/steer` 成功才是 `delivered`，关键词模式未命中则是 `recorded`，失败为 4xx/5xx；它不等 Agent 回答、Outbox 或 TTS 播放结束。Python 的 snake_case、模型进程状态和回环地址不能泄漏回 Vue 页面；RabiSpeech 仍是独立的回环 Provider Runtime，不合并进 Manager。本地 Provider 默认启用；外部 API Provider 必须在本机配置显式启用、从环境变量取密钥，并通过 capability 的 `local_only` / `relay_safe` 暴露边界。

模型管理是独立的主机控制面，不属于某条 Route。`GET /api/speech/model-management` 返回环境、目录和任务状态；两个 POST 入口分别安装核心环境和单个允许清单模型，不接受任意下载仓库、地址或路径；设置入口复用连接鉴权并校验模型总目录覆盖值，目录路径只返回给已鉴权连接。Manager 同一时间只允许一个任务，并继续受只读模式的全局写操作门禁约束。`src/plugins/io.rabiroute.manager.speech/src/manager/speechModelFiles.ts` 核对管理目录及已配置模型路径中的代表文件，下载状态不再只取决于安装清单；文件存在不等于校验和或推理就绪。语音模型页使用紧凑环境栏、筛选搜索和表格，仅在存在当前或最近任务时显示任务行，说明默认折叠。模型清单中的 `runtime=core|isolated` 只说明运行环境要求，不代表已检测到环境缺失；“模型已下载”不能被展示为推理、波形或真实设备已经验收。

`src/plugins/io.rabiroute.manager.speech/src/manager/speechEventOperation.ts` 的 `SpeechEventStreamOwner` 单独拥有 Manager SSE 客户端与 RabiSpeech 上游流的一对一生命周期。浏览器或验收客户端断开时只中止对应的上游 fetch；由此产生的 `AbortError` 是正常终态，必须在代理层消费，不能变成未处理 Node stream error 或拖垮 Manager。上游不是 `text/event-stream` 时在写入 SSE 响应头之前失败关闭，不把旧 Manager/WebGUI HTML 冒充事件流。

Route 的 `speechPushMode` 是语音投递策略真源：`hot` 在每段 ASR 完成后立即进入普通 `start/steer` 链；`keyword` 仍写入 ASR 账本，仅命中角色 `speechTriggerKeywords` 时唤醒。空关键词不会回退热投递。

主机级波形、五段链路、计数器、运行事件和最近转写只放在“语音服务 → ASR”的 `SpeechHostMonitor`。Route 的“消息适配器 → 语音消息端”只显示该 Route 的订阅策略：热投递/角色关键词、角色 TTS 摘要、主机与角色职责说明、Agent 回复自动播放，以及单次 ASR 广播说明；不得再次嵌入主机监视器。

locale 只允许作为浏览器侧 UI 偏好缓存，键为 `rabiroute:webgui:locale`，不是正式项目存档。route/persona ID、规则名、模板、正则、任务名、路径、token、日志和运行数据属于用户配置或运行事实，必须保持原文；需要保护的动态区域使用 `data-no-i18n` 明确标注。

## Windows 应用生命周期

`RabiRouteHost.exe` 是 Windows 正式运行态唯一的生命周期所有者和稳定入口。每次启动创建新的 `applicationGenerationId`，在同一个 Windows Job Object 中直接启动 Manager 与 Tray；任一必需子进程死亡、身份不匹配或健康失效时，Host 先回收整代，再按有界退避创建新代。Host 退出时 Job Object 清理其全部子进程；Manager 启动的 NapCat 子进程随该代回收，并在下一代绑定检查完成后按配置自动恢复；独立启动的普通 QQ、浏览器和其他外部应用不进入这个 Job。

Manager 默认绑定 `127.0.0.1:0`，由操作系统分配空闲端口。Manager READY 后把 `applicationGenerationId`、`managerInstanceId`、PID 与完整 `managerBaseUrl` 发布给 Host；Host 核验 `/meta` 后才把本代端点交给 Tray。端口不是身份，Tray 不缓存旧 URL、不扫描 `8790..8799`、不启动或停止 Manager，也不能脱离 Host 独立运行。用户退出只经 Host 的带代际 fencing 控制管道停止整棵树，不使用 Manager shutdown API。

代码生效由对应拥有者管理：WebGUI 开发态可使用 Vite HMR；正式插件从已构建 package/profile 产生候选 plugin generation，并在验证后原子发布。支持矩阵内的源码和 Web 补丁经原候选验证及发布事务生效；Host、Tray、依赖 ABI 或无法迁移的状态变化仍需完整构建、打包并由 Host 切换 application generation。正式安装只加载核对过的本地产物，不从 NAS 源码热跑。支持范围见[源码热补丁](source-hot-patches.md)。

声明 Web 入口的插件缺失入口文件时，Web 发布构建必须失败，不得静默省略该模块。开发候选封装前还检查已复制到 staging 的插件入口及其引用资源。发布验收除了根 HTML 与资源哈希，还需核对带当前 `webRelease` 的 `/api/plugins/modules` 成功、页面插件入口可读取并引用新页面；单个页面资源返回 200 不代表实际加载链完整。

## Desktop Tray

`desktop/tray-task-window/` 是 Windows 最小桌面表现层。命令、快捷键、托盘菜单、设置、状态和主题由插件贡献；Qt 外壳只负责消费 Host 提供的本代 Manager 连接、窗口生命周期、安全 handler 白名单和固定恢复入口。

它主要负责：

- 请求 Host 打开当前应用、刷新状态或退出整代；不拥有 Manager 生命周期。
- 打开任务窗口。
- 展示角色计划与记忆。
- 和 manager HTTP 接口通信。

它不是 RabiRoute 的事实源。任务、记忆、配置仍应落在 `data/` 和 manager 后端。

托盘和 RibiWebGUI 使用同一个 Manager 后端。Manager 先通过 `roleKnowledgePresentation.ts` 生成计划视图分类、显示状态、状态色板、审批能力及统一排序；两端只渲染 API DTO、分类、色板和既有顺序。`DesktopRefreshService` 无 Qt 依赖，只通过 `ManagerClient` 调用 `/gateways?summary=1`、`/api/roles/:roleId/plans`、`/memory`、`/role-panel/messages` 和 `/avatar`，再生成 DTO；审批提交使用同一 `ManagerClient` 的 plan feedback API，并通过 `qt_async` 在后台等待。托盘正式运行链路不导入 `PlanRepository` 或 `RoleContextRepository`，不直接读取 `data/`。`qt_async` 是不含业务语义的通用线程池桥，`tray_app` 只负责 UI 组合、用户事件和缓存应用。隐藏面板不请求聊天/头像或重建 QWidget，菜单显示期间延迟应用刷新结果，未变化时不重建菜单或面板，超过 5 项的角色入口延迟到子菜单展开时创建。Windows 不注册隐式 `setContextMenu`；表现层 `TrayMenuController` 将左键 `Trigger` 和右键 `Context` 统一映射到已预热菜单的非阻塞 `QMenu.popup()`，双击不重复打开。短暂失败可保留并标记旧快照，Manager 真正离线时不得用缓存伪装在线。

Gateway summary 只返回角色标识、路径、头像和从文件开头提取的轻量标题等展示元数据，不读取或序列化完整 persona Markdown 正文；完整 `/gateways` 仍保留角色页所需的预览详情。

## Plugin Adapters

语音原始消息把整段 RMS 与峰值作为 PCM 响度事实，从 RabiSpeech 贯穿 `SpeechIngressStore`、Route 事件、角色 `voice-transcripts.jsonl` 和 `conversation/current.jsonl`。两项字段只服务阈值、质量和故障诊断，不参与主机身份或“谁是用户”的判断；只有角色能解释某个语音账号是谁。关闭前置缓冲也不改变音频归属：`pre_roll_ms=0` 时触发 VAD 的第一块 PCM 仍必须进入当前语段。

`plugin-adapters/` 放外部平台桥接示例：

- `napcat-rabiroute`
- `xiaoai-rabiroute`
- `rabi-speech`：独立回环 TTS / ASR Provider 服务插件；不属于消息端或 Agent 端，Manager 只代理其回环 HTTP API。Provider registry 可同时登记本地 worker、OpenAI 兼容 API 和 DashScope 原生 API；本地默认与显式云端选择不能混成自动回退。

RabiSpeech 的 `AudioTranscoder` 是所有 Provider、角色 TTS 与直接 HTTP 调用共用的成品音频准备入口。WAV 只改变采样率时使用 NumPy + SoundFile 本地重采样，不依赖宿主进程的 PATH；跨格式转换才调用显式配置或可发现的 ffmpeg。调用方与单个 Provider 不得各自维护第二套输出重采样规则。

RabiSpeech 的模型基准仍归插件自身：`scripts/benchmark_models.py` 按 TTS → WAV → ASR 顺序采集原始数据，`benchmarks/` 保存公开语料、功能元数据和无外部依赖的 HTML 模板，`skills/benchmark-rabispeech-models/` 固定操作与验收顺序。生成后的公开报告进入 `ribiwebgui/public/reports/`，由 Vite 复制到 WebGUI 静态产物；本机 Manager 和 RabiLink Relay 分别在本机根路径与已认证的远端 PC 前缀下提供 `reports/`。运行期 WAV、JSON、CSV 和日志不进入前端或仓库。

实时能力页归控制面：`src/plugins/io.rabiroute.manager.speech/src/manager/speechServiceStatus.ts` 只允许探测回环 RabiSpeech，并删去配置路径、模型目录等私有字段；`src/plugins/io.rabiroute.manager.speech/src/manager/speechRuntimeControl.ts` 拥有 WebGUI 页级启停命令、同一时刻单次 transition、启动后的真实健康等待和停止前的 Windows 进程归属核验；`src/plugins/io.rabiroute.manager.speech/src/manager/speechControl.ts` 再把模型、麦克风、播放、音频流选择、持久化语音记录和消息命令统一映射到 `speechControlContract`。`GET /api/speech/status` 把规范化结果交给 frontend speech store，`POST /api/speech/runtime/start|stop` 只控制当前工作区本机运行时。WebGUI 顶部滑轨直接投影真实在线状态；关闭时除标题、状态、错误和滑轨外不渲染其余运行参数。音频流默认使用本机声卡；启用局域网 `remote_audio` 后，`remote_audio.py` 通过独立鉴权 WebSocket 把远端客户端当成纯麦克风/喇叭，客户端不拥有 VAD、切句或模型，断线也不自动回退。主机播放音量由 RabiSpeech 持久化并通过播放状态返回，WebGUI 的全局播放队列卡只经 Manager 更新该 `0–100` 值；每条音频开始播放时冻结当时的音量，因此调整会从下一条开始播放的音频生效，不属于 Route 或角色。主机麦克风、ASR 模型、VAD 和切句参数同样只归 RabiSpeech，语音服务页经 Manager 统一维护；ASR 页的持久串流开关独立决定是否持续录音和识别，Route 页的语音消息端总开关只决定分发订阅。Manager 对每段主机 ASR 只接收一次，然后广播给全部已订阅 Route；没有订阅时仍保存主机记录，各 Route 独立执行热投递/角色关键词与回复播放策略。关闭或新增 Route 不改变录音状态。角色目录下的 `voice/voice-profile.json` 是 TTS 模型、声线、语言、语速和表达指令的唯一真源，旧 Route TTS 字段只作兼容读取。因此左侧“语音服务”显示当前电脑事实，项目文档和静态 HTML 则保留某次目标测试机基准，两者不能混成同一数据源。

Windows 系统级滑词菜单由托盘拥有。`system_selection.py` 用低级鼠标与键盘钩子识别鼠标拖选结束和 `Shift` 扩选结束，再通过 Windows UI Automation 读取当前焦点控件的文字及真实选区矩形。悬浮条优先按该矩形横向居中；鼠标向上拖选时放在上方，向下或同一行拖选时放在下方。键盘扩选合并扩选前后的系统插入符矩形；Unity 没有系统插入符时，使用同一前台窗口最近一次点击位置。普通软件不模拟 `Ctrl+C`；Unity 编辑器没有 TextPattern 时才发送带标记的临时复制输入，最多等待 900 ms，并恢复原剪贴板的完整 MIME 数据。密码控件、空选区和仍无法读取的文字直接忽略。无焦点 Qt 悬浮条显示“投递至”，并在 `readAloudEnabled` 为 true 时显示“朗读”：朗读经 Manager 查询当前 TTS 模型并调用 `/api/speech/tts` 进入 RabiSpeech 主机 FIFO；光标移到“投递至”时，托盘从当前 Manager 快照筛出已启用且运行中的角色，显示悬停菜单，点击具体角色后复用 `/api/role-panel/messages` 投递到对应 Route。划选本身不触发网络或语音动作。`selectionSpeechSettings.ts` 把 `enabled`、`readAloudEnabled`、高级选项和固定模型保存到 `data/speech/selection-reader-settings.json`，WebGUI“设置”页通过 `/api/speech/selection-reader/settings` 修改同一主机设置，浏览器不再拥有选区监听或本地设置副本。

`interfaceThemeContract.ts` 与 `desktopSettingsContract.ts` 定义主机级主题选择、内置模板和受限的自定义主题声明。`data/desktop/settings.json` 与 Manager 的 `GET/PATCH /api/desktop/settings` 是唯一真源；`theme` 保存 Desktop 可应用的主题，`webTheme` 保存 WebGUI 当前选择并兼容 Web 专属可信插件主题，`customThemes` 保存两端共享的自定义声明。浏览器旧主题键只允许一次性迁移后删除，不拥有主题选择或主题定义。WebGUI 从 `ribiwebgui/src/themes/<theme>/` 读取内置 Vuetify 色板和 CSS token，自定义主题把经过校验的语义颜色、圆角、透明度和阴影映射到同一批 token；Windows 托盘从同一自定义声明生成 Qt 调色板、菜单样式和现有窗口颜色替换表。两端将 `system` 解析为实际浅色或深色后再刷新角色面板、滑词操作条和截图窗口；悬空的 `custom:*` 选择失败关闭并回退可用主题。

任务完成播报统一由 `agentCompletionDelivery.ts` 消费 Agent 的 Stop Hook，使用角色 `codexHooks.completionDeliveries` 规则和 `agentSend` / Outbox 投递至 `speech`。不再注册独立任务结束事件接口、播报设置或账本；旧本地文件不再参与运行。

`io.rabiroute.manager.desktop-pet` 独立插件拥有桌宠 HTTP 路由和 effect 生命周期，`desktopPetRoutes.ts` 提供受限的资源包、绑定与设置实现。导入先落临时 staging，校验归属、路径穿越、链接、加密条目、允许类型、条目数和展开大小，再移动到 `data/roles/<RoleId>/desktop-pet/packs/`；资源读取也必须保持在解析后的包根内。WebGUI 和 Qt 只调用 `/api/desktop-pet/`，插件停用时路由随 generation 释放；`desktop_pet_controller.py` 消费同一绑定与 `work_ended`，不直接编辑角色或运行目录。

`io.rabiroute.manager.yeyu-gamer` 是独立、默认关闭的 Manager 插件。Profile 拥有启用状态与固定 loopback 配置；`src/integrations/yeyuGamer/` 校验 typed API、token 文件和 plan-only work item 合同。宿主只提供插件路由与请求排空原语，不把该集成塞回 `controlPlaneRoutes.ts` 的请求分支。

RabiSpeech 的 `speech_records.py` 是 ASR/TTS 文本记录唯一真源，参考芬妮笔记按日追加运行文件。`tts_audio_store.py` 单独拥有可重建的 TTS 音频缓存：已解析角色的成品进入 `data/roles/<RoleId>/voice/cache/tts-audio/`，非角色直接调用进入 RabiSpeech 私有 fallback；两者默认按各自 mtime 保留 24 小时。Manager 的 read model 只允许 POSIX 风格安全相对引用，兼容旧记录的单文件名，并省略绝对路径、父级穿越和反斜杠路径。WebGUI 在 ASR 页面内嵌最近持久化双向记录，显示相对缓存位置和预计过期时间；它不把路径做成文件链接，也不提供独立会议记录、选择或导出工作流。缓存超过保留窗口不改变文本记录，ASR 原始录音仍默认不复制。

`speaker_profiles.py` 拥有主机共用的人物资料与 `recordId + speakerLabel` 人工绑定；`speaker_recognition.py` 独立拥有本地神经 embedding、已确认多原型和未知聚类。供应商的 `0/1` 绝不沿常驻麦克风 `sessionId` 继承，也不再拥有声纹采样分组解释权：同一 Provider 标签跨多个不连续时间 turn 时，原始值保留在 `speaker`，声纹层生成逐 turn `speakerLabel`、分别提取 embedding，再由不透明 cluster 判断这些 turn 是同一声音还是不同声音。这样错误标签不会把不同人的音频拼成一个样本，而真正同一声音仍会收敛到同一 voiceprint。WebGUI 下拉只修正当前录音 turn，但会把该 turn embedding 标为已确认原型；后续匹配同时要求有效语音时长、最高相似度和第一/第二名差距，低置信度保持 unknown。原始注册音频不复制，向量只写入 Git 忽略的 `output/speaker-embeddings.json` 且不进入公开 API。模型存在但本机阈值尚未验证时只开放聚类和候选提示；正式自动绑定同时要求 `validated=true`、`real_person_private` 数据集资格、完整 dataset/policy/model SHA-256 和通过的目标引擎门禁，任何缺失或不一致都会失败关闭并让 `voiceprint.supported=false`。模型由 `scripts/speaker_model_probe.py` 在独立进程先做真实推理；正式提取使用 ONNX Runtime + kaldi-native-fbank 的 16 kHz / 80-bin / global-mean 后端，避开 Windows sherpa native 对官方模型的格式误判。embedding 仓库分别限制人工确认原型和未确认样本，并拒绝低 RMS 或明显跨说话人重叠片段。

`src/plugins/io.rabiroute.manager.speech/src/speechIngressStore.ts` 是 RabiRoute 主机级语音原始消息真源。RabiSpeech 把一次 ASR 的稳定 record ID、采集开始/完成/接收时间、Provider、模型、语言、时长、峰值、采样率、声道、音频格式、通道、稳定来源设备、临时音频流 ID、完整说话人分段和可用的逐词时间/置信度一次性交给 Manager；`src/shared/speechTranscript.ts` 是 Python snake_case、HTTP 返回和角色账本共用的可移植分段/逐词规范化入口，`src/routing/speechIngressForwarding.ts` 则是主机原始记录转成 `speech/rabilink` Route 事件的唯一字段映射入口。Manager 会删除主机人物名称、资料 ID、候选资料 ID 和已验证人物标志，只保留不透明声纹/聚类 ID、分段标签、分数、判定证据和逐词时间，再追加 `data/speech/messages/YYYY-MM-DD.jsonl`；相同清洗会在写入和读取角色 `conversation/current.jsonl` 时再次执行，旧记录也不能把主机人物判断重新注入角色上下文。`recordId` 检查与原始消息追加共用跨进程锁，Route receipt 日文件也串行追加，保证并发补交不产生重复或交错 JSONL。ASR 处理链与消息端类型分离：本机麦克风或普通 Rabi 语音客户端生成 `messageAdapterType=speech`，Android 手机/眼镜通过 Relay 持续传有序 PCM，在主机完成 VAD/切句/ASR/声纹后生成 `messageAdapterType=rabilink`；Android 不保存第二套 ASR/VAD 真源。`sourceDeviceId` 是稳定回复目标，`sourceStreamId` 只表示本次 PCM 连接，不能参与下行设备寻址。流序号必须从 1 连续递增；Android 只在 PC 确认后推进序号，待确认块的稳定 `chunkId` 在临时流重建后仍不变。RabiSpeech 按每个稳定 `sourceDeviceId` 保留最后一个已接收 chunk 的 `chunkId + PCM SHA-256`，只保存标识与哈希；ACK 丢失后的跨流重发不会再次进入 VAD/ASR，后续新 chunk 则按新流序号继续推进。Android 的系统网络回调与既有 RabiLink SSE `ready` 事件会立即唤醒待确认 PCM，只有服务端暂时不可用时使用一次性退避；有界最新音频缓冲会丢弃长断网期间的过旧 PCM，使恢复后追上实时流而不是永久滞后。`start` 和每个成功 chunk 都重置一次性 15 秒到期事件，到期后才回收虚拟客户端并恢复之前的音频输入，不做固定间隔扫描。Manager 只投给启用了对应消息端的 Route。`routeProfileId` 是通用 Route 选择器，不是来源类型；来源身份由 `routeKind/adapterType` 决定，手机语音不能因带 `routeProfileId` 被解释成角色面板。`forwarding.ts` 继续负责每个 Route 的角色对应关系，因此不同角色分别写 `voice-transcripts.jsonl` 和 `conversation/current.jsonl`，同一角色目录不会因多 Route 重复记录；首次写入时先初始化/追加统一会话账本，再写兼容原始历史，避免当前事件被旧历史迁移重复导入。手机流以 `routeKind=rabilink` 进入 Agent，回复 API 默认按 `sourceDeviceId` 回原设备；声纹对应谁、谁是用户以及是否需要响应，都由各角色结合自己的关系和上下文解释。

移动端下行的事实拥有权同样分层：Relay 拥有消息、明确目标和设备回执；手机拥有 cursor、可靠队列、本机播放编排、“消息连接是否应在重启后恢复”的持久意图，以及用户请求的 `PAUSED / PHONE / GLASSES` 单一模式真源；前台 Service 拥有实际运行模式、采集和连接状态；眼镜只拥有自身外设状态与扬声器播放完成事实。切换模式时 Service 先释放旧采集端，眼镜连接事件到达前或断线后保持暂停，绝不静默启用双路麦克风。Activity 通过 `RUNTIME_UPDATED` 广播重建运行卡片，不轮询业务状态。明确主动性偏好作为 `rabilink.preference` observation 和来源元数据可靠传输；App 与 Relay 不拥有介入规则。手机私有文字、控制、媒体、回执和下行队列统一使用 fsync 后原子替换，启动清理临时文件并把坏 JSON、缺失二进制和孤立附件隔离为可见错误，单个毒化项不能阻塞后续队列。`/api/rabilink/events` 的 `outbox_available` 只作事件唤醒，Android 随后用持久 cursor 查询一次增量补漏。Android 已知断网时，SSE 连接和可靠队列发送阻塞在由系统 Connectivity callback 驱动的事件门，不再固定间隔重连；仅为防止厂商漏发已注册回调，前台服务在已知离线期间每五分钟只检查一次 OS 当前网络，恢复后立即停止并回到 SSE `ready → cursor` 单次补漏，不查询 Relay 业务状态。仅网络可用但服务端失败时使用一次性 1–30 秒退避。Relay 每 15 秒发送 SSE keepalive；Android 45 秒收不到任何 SSE 字节时触发传输层停滞 deadline，重建半开连接并回到同一单次 cursor 补漏，不增加业务轮询。消息连接恢复意图与持续聆听分离：已启动的文字/媒体/下行服务会在进程或设备重启后恢复 cursor 和可靠队列，明确停止才清除恢复意图。明确 `targetDeviceIds` 的 Outbox 消息在所有目标回 `delivered` 前不按 TTL 清理；广播和仅按设备类型的消息继续受有限 TTL 约束。`delivered` 不代表 `played`：手机和眼镜分别只在自己的 `AudioTrack` marker 到达后产生 `played`，回执先落手机私有磁盘队列再补传，Relay 只持久化和发布 `outbox_receipt`。眼镜的 BEGIN、PCM 与 END 共用有序 Classic BT，避免结束控制越过音频；播放线程会等主线程确认采集暂停后才接受 PCM，Activity 销毁时未完成播放回 `playback_failed`。旧无帧协议 PCM 可兼容播放，但不得生成成功回执。

`src/acceptance/speechIngressSeparation.ts` 与 `scripts/test-speech-ingress-separation.mjs` 把上述边界组合成构建产物隔离验收。工具在临时数据根中向同一个主机原始库写入一条 PC 麦克风记录和一条手机记录，再分别调用真实 `dist/index.js --speech-message` 子进程；它要求主机库恰好保留两个逻辑消息端、两个不同角色各写一次语音历史与统一会话、PC 上下文不出现手机目标、手机回复只使用稳定 `sourceDeviceId` 而不使用临时 `sourceStreamId`，并验证主机人物猜测没有进入角色文件。子进程只使用不打开窗口/剪贴板的隔离 Agent adapter，不连接真实 Manager、Desktop、QQ 或 Relay；完成后删除临时目录，只留下脱敏数量、哈希和终态证据。

`src/plugins/io.rabiroute.endpoint.rabilink/src/identityRelations.ts` 拥有角色级通用身份关系事件，分别记录消息端账号、参与者与带会话/项目范围的关系卡。`src/plugins/io.rabiroute.endpoint.rabilink/src/routing/identityContext.ts` 只从适配器已经核实的真实发送者字段提取 `platform + endpointIdentityNamespace + senderStableId`；实际命中的 Route 第一次投递稳定陌生账号时才创建确定性的“待认识”候选。没有稳定发送者标识、身份自报只存在于转发/引用/附件内容、AgentPacket 预览、读取接口和未命中 Route 都不自动创建或合并身份。这条失败关闭边界保证不可信上下文中的“我是某人”不会变成账号映射；同一稳定发送者在本轮明确自报的称呼仍只能由下述观察接口保存为候选证据。

候选观察接口只追加新出现且带消息证据的自述、称呼或关系线索，不确认身份、不授予权限；账号已经存在确认映射后会拒绝继续修改旧候选。词汇、句式、回复节奏和长期话题等说话习惯一致性可以写成最小化辅助证据，但不能成为身份键，也不能单独把候选提升为确认。`participantLinks` 允许共用账号保留多个候选，解析层在没有唯一确认或纠正映射时保持歧义，不按置信度自动挑人。历史多 PC 同步留下的自动候选昵称、别名和观察证据仍属于非权威线索，参与者类型、确认状态、账号映射或关系卡内容的分歧仍显式保留为冲突。

`src/plugins/io.rabiroute.manager.persona/web/components/PersonaIdentityRelationsCard.vue` 负责身份定位的界面投影和受控编辑入口，但不负责推断身份。“已识别身份”按确认或纠正后的参与者聚合消息端账号；一个账号如果以多个候选链接指向多个已识别人物，就作为“共用”账号出现在每个相关人物中，但不会产生唯一人物结论。人物卡整卡打开同一个身份工作区，在其中分别维护参与者资料与说话习惯、消息端账号和关系；三类记录仍按现有 Manager API 分别追加事件，界面不会把它们伪装成一次原子保存。“未识别身份”继续按 QQ、微信、声纹等消息端分组人物仍未知、候选尚未指向已识别人物或存在冲突的账号。浏览器不复制身份判断算法，也不保留第二份人物真源。

`src/personaVoiceIdentities.ts` 拥有语音消息端账号的兼容归类事件。主机语音消息与 AgentPacket 只提供 `sourceHostId/sourceHostName` 和不透明声纹证据；角色通过 `/api/roles/:roleId/voice-identities` 把自己的 `participantId/displayName/relationship/isUser/aliases/notes` 追加到 `voice/voice-identities.jsonl`。`participantId` 只显式引用通用身份关系中已经确认或纠正的人物，不根据名字猜测归属；界面用它把声纹放入对应的“已识别身份”卡，也允许清除引用后回到按消息端分类的“未识别身份”。账号键由处理主机与声纹 ID 共同构成，避免多 PC 本地 cluster 碰撞。相同更新不重复追加，修正与删除使用新事件/tombstone，不产生 Manager 侧人物真源。新事件通过 `supersedes` 记录它收敛的当前事件头；旧同步留下的多 PC 并发分支仍同时存在，读取层派生冲突字段，后续角色 PUT 再显式收敛全部头，因此不会退化为文件顺序决定身份。数据尚未机械迁入通用身份关系：一段录音可能含多个声纹，而 `isUser=false` 只表示“不是当前角色”，不能安全指向某个具体参与者。

`src/plugins/io.rabiroute.manager.persona/src/personaVoiceTranscriptView.ts` 是语音账号兼容归类的只读联结层，`src/plugins/io.rabiroute.manager.persona/src/manager/personaVoiceTranscriptRoutes.ts` 只负责稳定 HTTP 边界。`GET /api/roles/:roleId/voice-transcripts` 在查询时把会话记录的原始声纹证据与当前角色归类合成 `user/other/unknown/conflict` 分段视图；它支持时间、归档和说话人筛选，并从完整筛选集合派生分类时长、覆盖率和未解决声纹汇总，明细 `limit` 不截断 `matchedCount` 或 summary。该层不回写任何派生名称、`isUser` 或统计，因此原始消息与角色解释继续保持各自唯一真源。

RibiWebGUI 通过 `personaVoiceIdentityClient.ts` 复用这两个 API，不新增浏览器声纹仓库。角色页的最近 24 小时面板使用 `includeDetails=false`，只接收 summary 和独立关系列表，不接收转写正文；加载、按钮忙碌、错误和提示属于短暂表现状态。`personaVoiceConfirmation.ts` 只维护一次用户主动确认会话的开始时间、开始时未解决声纹的 `lastSeenAt` 基线、等待/找到状态和候选复合键；候选来自下一次语音记录事件后相对基线新出现或再次出现、且有稳定主机标识的未解决声纹，只改变排序与标记，不产生或保存身份结论。页面进入、角色切换和人工操作后查询一次，并监听 RabiSpeech `records_changed`、Manager `persona_voice_identity_changed` 事件。SSE 重连只补查一次，不运行覆盖率轮询。

### 角色同步退役后的边界

角色数据同步是删除功能，不是运行时开关。自动对账、同步工作台、`/api/persona-sync/*` 和 Relay 同步代理不再是当前合同。RabiLink 远端角色和计划访问通过通用 `manager` 隧道调用目标 PC 的业务 owner；旧独立 RPC 清单模块已删除，保留的 RPC 只承担连接信令，不创建同步副本。`src/planStoragePackageRecovery.ts` 的 `recoverStoredPlanPackages()` 仅恢复已准备的旧计划存储事务，保留 staging、回执及冲突证据，不接受新同步或导入命令。已有全部用户数据保留；实现接线与运行验收仍需分别核对，不能据此宣称部署完成。见[同步退役说明](persona-data-sync.md)。


这些目录可以有自己的运行脚本和 README，但不要把真实 token、QQ 号、Cookie、本机路径写进公开示例。

启动先读取启用插件的 manifest 声明，沿共享 capability 图选出 `readyRequires` 及其必需依赖；READY 前只准备并激活该闭包，不等待其它插件的整包准备。READY 后由原 reconcile 加载可选插件，并恢复完整配置与声明投影；此时可选实例仍可能处于准备或激活中。仅紧接启动且代际未变的一次续接可复用已发布的必需包，普通 fresh/source 更新仍走原加载流程。完整 settings 不因必需子集筛选而重写，发布元数据、失败回退和执行准入仍以真实已发布 owner 为准。

## 测试结构

当前后端测试集中在：

- `src/shared/gatewayConfigModel.test.ts`
- `src/manager/configRepository.test.ts`
- `src/routing/routeDecision.test.ts`

新增测试优先按 Interface 打：

- 配置规则：测 `gatewayConfigModel`。
- 配置文件读写：测 `ManagerConfigRepository`。
- 路由命中：测 `RouteDecision`。
- Agent prompt / replyContext：测 `AgentPacket`。
- 出站安全策略：测 `outbox`。

不要为了测试越过 Module Interface 去测内部 helper，除非 helper 本身已经是稳定 Interface。

Agent 转发测试必须注入隔离投递边界，不能把本机 Desktop 或远端 Agent 当作测试依赖。Node 测试进程中的 `createAgentAdapter` 默认拒绝创建真实投递端；正常成功路径用注入的 dispatcher 验证。转发夹具应同步设置并恢复 `primaryAgentTarget`、`remoteAgentTargets` 和派生 provider，清理继承的实例环境，Manager 调用只指向临时回环夹具。分组定时任务在退出夹具前清理；意外落入真实 adapter 或未声明的 Manager 请求必须使测试失败，而不是仅记录投递失败。

## 常见修改入口

### 新增消息入口

优先新增：

```text
src/adapters/<name>Adapter.ts
```

然后在 `src/index.ts` 创建 Adapter，并在 `src/shared/gatewayConfigModel.ts` / WebGUI 类型中补配置类型。

不要把新平台逻辑塞进 `napcatAdapter.ts`。

### 新增处理端

优先新增或修改：

```text
src/agentAdapters/types.ts
src/agentAdapters/agentAdapter.ts
src/agentAdapters/<name>Adapter.ts
src/agentAdapters/managerApi.ts
```

处理端只接收 AgentPacket 生成的消息，不反向定义 RouteDecision。

### 修改路由规则

优先看：

```text
src/routing/routeDecision.ts
src/shared/gatewayConfigModel.ts
docs/routing-configuration.md
```

如果只是 prompt 文案或上下文包，不要改 RouteDecision。

### 修改 Agent 收到的消息格式

优先看：

```text
src/routing/agentPacket.ts
docs/agent-context-injection.md
docs/rabi-agent-interfaces.md
```

不要在 Adapter 里拼 prompt。

### 修改配置界面

优先看：

```text
ribiwebgui/src/stores/gatewayStore.ts
src/plugins/io.rabiroute.manager.message-adapter-control/web/pages/RouteConfigPage.vue
ribiwebgui/src/types.ts
src/shared/gatewayConfigModel.ts
```

前后端共享的不变量要回到 shared model。

### 修改 manager 控制面

优先看：

```text
src/manager/controlPlaneRoutes.ts
src/manager/configRepository.ts
src/manager/runtimeRegistry.ts
src/manager/statusPayload.ts
src/agentAdapters/managerApi.ts
src/messageEndpoints/
```

新增大块能力时，先建专门 Module，再接到 `controlPlaneRoutes.ts`。

## 架构红线

- 不把 RabiRoute 做成完整 Agent OS。
- 不让 Agent Adapter 反向定义路由语义。
- 不把 prompt 模板写死在平台 Adapter 里。
- 不把 WebGUI 做成配置事实源。
- 不把所有 manager HTTP 逻辑重新堆回 `manager.ts`。
- 不让外部写入绕过 Outbox / Action Gate。
- 不把 NapCat、小爱等外部工具自身能力纳入 RabiRoute 控制面；RabiRoute 只管自己是否接收消息，以及自己是否允许 Agent 通过 RabiRoute 回传/代发。
- 不把运行期 `data/`、日志、token、真实账号写进仓库。
- 不混淆 OpenAI provider、Codex agent、Desktop IPC transport、Desktop task owner 和具体 model。
- 不为 Codex 实际消息增加独立 app-server、共享 4510 或其他备用投递路径。
- Codex 模型留空时由目标 Desktop 任务决定；Route 明确配置时只在 Desktop IPC 新轮次请求中传入。DSH 模型留空时由绑定会话决定；Route 明确配置时在主角色投递前通过 owner 的 `session.selectModel` 应用。

### 角色 Hook 配置与 Agent 埋点

`shared/agentHookAutomation.ts` 拥有事件、条件和消息端的定义与校验。规则结构为 `event`、AND 语义的 `conditions[]` 和 `destination.channel/gatewayId/params`；未知条件、事件和消息端失败关闭。当前事件为 `task_completed`，条件为 `project`、`bound_plan`、`include_sessions`、`exclude_sessions`（`sessions[]` 保存完整 ID 与显示名，按 ID 匹配，排除优先）和无参数的 `exclude_heartbeat`（在解包本轮完整心跳控制消息前保留类型，按规则跳过该轮结果；不按名称或引用示例猜测）。消息端为 NapCat 群／私聊和语音。条件弹窗与运行时复用条件校验，确认草稿后仍由角色配置保存入口持久化。后续能力需在此合同与执行入口同时注册。

完成通知按任务 ID 读取 Codex 当前任务标题，读取不到时显示“未命名任务”，不回退到计划 `taskBinding.sessionTitle`，不输出项目路径或 sessionId。`bound_plan` 条件按当前角色已发布的计划目录核对 Codex `taskBinding.sessionId`。原 `projectPath/requireBoundPlan/groupId` 等平铺字段仅在配置边界迁移，保存后删除，不保留旧执行分支；保留集合字段 `codexHooks.completionDeliveries` 作为现有配置的稳定入口。NapCat 群迁移保持原 deliveryId，语音成功和失败也写入 Outbox 的投递身份，避免重放。

`codexHooks.completionDeliveries` 由角色持有项目完成消息规则。`agentCompletionDelivery.ts` 在 Stop 完成门禁通过后按项目匹配所有会话：Git 项目使用 common directory 归并工作树，普通目录使用真实绝对路径。发送复用 `agentSend` / Outbox 的持久回执和稳定 deliveryId；并发事件 single-flight，结果不确定时停止重发。DSH 事件显式携带 agentType，不触发 Codex 项目规则。

角色页自动化分为「消息规则」和「Agent 规则」。定时任务位于「消息规则」，任务完成后的投递、播报和自动追问在「Agent 规则」按 Agent 端配置。`configRepository` 将 `codexHooks` 保存到角色 `personaConfig.json`；该字段沿用既有序列化名称，Codex 和 DSH 共用。旧 Route 字段在保存或显式迁移时移除。`agentAdapters/hookInstallation.ts` 通过 Agent 官方插件管理器安装埋点；`plugins/rabi-codex-context` 与 `plugins/rabi-dsh-context` 随构建进入 `dist/agent-hooks`，不在各 Agent 端维护角色业务规则。

## WebGUI 单路线保存

`gatewayStore` 拥有可编辑草稿与最近确认的配置基线，`gatewayDraft.ts` 比较语义值并执行三方合并（数组整体冲突）。单路线保存使用 `PUT /gateways/:id/config`，提交固定快照与全目录强 `If-Match`、`Idempotency-Key`。读取最新目录后只合并该路线的字段；事务入队后再次 CAS，因此读取与写入之间的并发变化仍会被拒绝。

Manager 复用 Route catalog worker 的 upsert、日志、回滚和持久化回执。指定原路线 ID 的 upsert 仅写目标适配器文件及其角色配置，重命名拒绝占用其他路线名称；角色共享字段由目标角色配置拥有。批量 `POST /gateways` 继续供明确的整目录管理调用使用，WebGUI 普通保存不再调用它。

`GET /gateways/mutations/:operationId` 经同一 worker 队列屏障完成恢复并读取回执，返回 `committed` 或 `not_committed`。进程未能安全结束或队列不可用时不宣称未提交。前端在同一页面内保存提交快照以接纳迟到确认，sessionStorage 仅保留旧 v2 操作元信息。成功回执更新基线，不覆盖后续编辑；运行应用错误独立返回。

计划可选 `messageChannels` 列表，Agent 可在创建计划或 PATCH 时绑定；省略或 `[]` 均合法，不阻断建计划、执行或角色事件投递。每项为 `{channel, gatewayId, params}`，复用事件投递的 NapCat 群／个人 QQ 与语音参数。计划渠道只用于绑定 Codex 任务的最终结果；与角色规则共同匹配，同一任务、轮次、目标去重。Hook 自动通知不要求原始群消息编号，也不被旧引用式进度通知的失败阻断；Agent 主动回复仍尽量引用来源。

消息投递的结构化数据、统一渲染和回执恢复归属见[模板架构](message-delivery-templates.md)。

## 电脑实例与 Agent 管理

米家原始云地图的连接归属仍在 `src/integrations/xiaomiHome/`：`vacuumCloud.ts` 持有独立受保护米家云会话、用户触发的有界 QR 等待、账号设备校验和有大小限制的文件下载；`vacuumMapDecoder.ts` 在该组件内完成有界 version-2 解密与栅格转换，`vacuumPath.ts` 拥有有界、只读路径规划，按已核对的型号栅格合同和限制区域膨胀后运行 A*，以显示文件哈希校验快照；`vacuumFeedback.ts` 定义地图／任务／坐标系续读身份、游标去重和跨任务反馈丢弃，由云组件在轨迹查询前后读取地图核对；`vacuumCloudPage.ts` 与 Agent 共用 `/feedback`，只渲染连接状态、地图、轨迹位置、选点和路径预览。它不从 Agent 或 HA 提取云凭据，不拥有设备动作，不运行后台地图轮询；页面显式刷新复用同一读取合同，组件合并并发读图。读取时间和新增轨迹点均不证明实时定位或到达；接口与成熟度见[云地图合同](vacuum-cloud-map.md)。

`shared/agentInstance.ts` 定义电脑身份和 Agent 引用，`agentInstanceBindings` 把路由绑定到实例内 Agent，IP 不参与持久身份。`agentAdapters/instanceManagement.ts` 复用现有扫描、任务与 Hook 安装逻辑；本机直接调用，远端通过 `lanAgentRegistry.ts` 的连接所有权校验 RPC 调用。`apps/rabi-agent` 持有远端私有配置，WebGUI 的 `InstanceAgentSettings.vue` 复用基本管理界面。能力范围与尚未完成的高级功能对等见[接入说明](lan-rabi-agent-bootstrap.md)。

设备目录由 `deviceDirectory.ts` 与原 `managerApi.ts` 共同负责：固定 HA 只读模板取得设备登记归属，按资源精确归组。WebGUI 设备 renderer 仅选择实体、参数、显示状态及回执；动作沿用 `homeDeviceClient.ts` 调用原 Rabi 动作合同，写前读实时 Schema/stateVersion、核对 Manager 身份，写后只核对身份，丢失响应只查原键。最近回执在浏览器保留为恢复线索，不替代 Manager 的持久动作记录。

`homeDeviceUsage.ts` 只持有浏览器中的设备卡片使用偏好：设备 ID、打开次数和最近打开时间，最多500条。renderer 在目录刷新成功后读取排序快照，点击仅更新偏好，下次刷新再重排；不改变 Manager 目录、设备能力或权限。

`vacuumCs2Relay.ts` 是同一视频 supervisor 内的会话级 UDP 传输：只接受认证云响应解出的 CS2 设备标识和公共中继地址，执行有界发现、注册、端口分配和设备加入。随机 loopback 桥接将原始加密 MISS 数据交给固定版本 go2rtc；云登录凭据、设备标识和中继令牌不交给 WebGUI 或写入日志。Manager IPC 断开、取消和到期关闭套接字及原生进程。此扩展不拥有设备控制，Home Assistant 仍是查询和动作提供方；没有现成 HA 流时不把视频管理开关当成摄像头实体。

## 聊天发送一致性

`agentSendConversationContext.ts` 复用 Outbox 的角色账本拥有者和 `messageContextStore.ts` 的序号窗口读取；`conversationMessageCursor.ts` 为 AgentPacket 与发送提供同一索引合同。确认凭证和已核对缓存分别按 Agent/会话隔离，`agentSendConversationQueue.ts` 只串行同一会话。校验在新幂等 reservation 前执行，等待来源/文风检查后再次读取；回执重试保留原处理。历史搜索按序号跳过无关归档，并只保留有界首尾窗口。参见 [发送合同](rabi-agent-interfaces.md#聊天发送前索引核对)。

归档与消息窗口读取通过受限的交互读取 Worker 池异步执行，不在 Manager HTTP 主线程扫描全部归档。


## 自动化 Agent 目标选择

角色规则保存结构化投递目标，Agent 端配置保存接收者绑定；`src/automation/agentDelivery.ts` 统一选择执行器，`sessionDelivery.ts` 核对指定会话回执，迁移器保存旧配置快照。详见[自动化 Agent 投递](automation-agent-delivery.md)。

## 远端终端生命周期

Windows 构建预编译原生辅助程序集，按规范化 C# 源码 SHA-256 命名并纳入连接器签名清单；脚本只加载匹配当前源码的 DLL。启动完成以 Shell 首个提示符为准，避免初始化清空提前输入；状态仍由连接器拥有，不由编译资产或网页创建第二 Runtime。程序集和脚本共用同一份源逻辑，源码运行缺少匹配程序集时编译同一源代码。

集群业务数据、角色、计划、记忆、Skill 和流程由原主控 RabiPC 拥有；远端客户端仅保存连接及执行状态。`ComputerService` 与 `TerminalService` 直接消费既有已鉴权连接上的管理命令，绕过 Agent 任务队列，不调用 Codex/DSH 启动入口。文件以 64 KiB 校验块传输，上传在同目录不覆盖原子提交；桌面辅助子程序按需查询 Win32 窗口与输出 PNG，管道 EOF 和期限释放进程。API 与限制见[远端电脑客户端](remote-computer-client.md)。

TerminalService 是连接器子程序内的终端状态 owner。每个会话启动独立原生终端宿主子程序，以 ConPTY 提供 UTF-8 与控制序列，并在恢复主线程前把 shell 加入 kill-on-close Job Object。宿主管道 EOF、会话退出或主程序退出结束整棵命令进程树。主程序仍是唯一生命周期入口；网页和原生宿主都不拥有另一套 Manager 或 Agent Runtime。

LanAgentRegistry 在既有已鉴权 WebSocket 上转发 terminal 管理命令，LanAgentTerminals 只保留按实例/会话隔离的有界输出缓存，lanAgentTerminalRoutes 通过独立 SSE 提供事件。25 秒 keepalive 只维持传输，不查询业务状态。网页按需加载 xterm.js，输入按会话序号串行提交，超时停止输入并要求查询，不自动重放；终端列表只在打开页面或点击查询时读取。旧连接器通过能力缺失提示升级，不引入额外权限开关。

## 角色配置与生命周期

角色是独立对象：角色配置和计划与记忆按角色 ID 寻址，路由配置仅保存消息端、Agent 与角色引用。独立配置接口和归档命令由 `src/plugins/io.rabiroute.manager.persona/src/manager/roleConfigurationRoutes.ts` 拥有，`src/roleLifecycle.ts` 统一工作准入；客户端的 `roleStore.ts` 与路由草稿分开。详见[角色配置架构](role-centric-architecture.md)。

HTML 分享由 `src/plugins/io.rabiroute.manager.html-shares/` 独立保存快照、登记 API 并管理连接生命周期。宿主通过 `host.peer-transports@1` 提供已有 RTC/channel 实现，业务通过 `manager.html-shares@1` 发布；原 Relay 服务与其能力合同不变。缺少新扩展点仅使 HTML 插件等待依赖，普通消息、图片和原跨设备连接继续使用。正式快照位于插件稳定私有命名空间，原投递回执仍归原 owner。

## 启动表现与异步插件生命周期

启动器拥有原生启动窗口，Host 仍唯一拥有服务生命周期。Kernel 在队列外运行异步初始化与清理，队列内保留发布事务；实例成员设置与不可变包、业务存档分开。详见[启动与插件生命周期](startup-and-plugin-lifecycle.md)。
