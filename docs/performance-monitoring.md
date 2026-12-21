<!-- docs-language-switch -->
<div align="center">
<a href="./performance-monitoring_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# 常驻性能记录与查看

打开“日志诊断 → 性能监控”。侧栏使用统一的日志诊断入口，已有 `/performance` 书签继续访问同一性能页面。切换运行日志或调用记录标签时，性能监控的未保存设置继续保留。

> 受众：本机运维人员和项目维护者。用于保留最近一段时间的性能证据，定位 Manager、Gateway 或浏览器界面中的持续变慢、内存增长和慢请求。

## 开启和查看

1. 打开 RibiWebGUI，进入“日志诊断”，选择“性能监控”标签。
2. 打开“开启性能记录”，设置采样间隔、保留时间、最大空间和慢操作阈值。
3. 保存后，Manager 和当前浏览器立即按新配置采集。已启动的 Gateway 最迟在 30 秒内读取新配置。
4. 页面显示 CPU、内存、垃圾回收、接口 P95、事件循环延迟、内部阶段热点、接口热点、采集器状态和最近 JSON 记录。

该功能默认关闭。关闭后不再新增记录，已有文件仍按保留时间和最大空间清理。

性能页直接读取 Manager 内存中的有界数据：最近原始记录最多保留 1000 条且合计不超过 16 MB；趋势使用 10 秒、1 分钟和 5 分钟的增量汇总，最长覆盖 48 小时。尚未写入 JSONL 的样本也会立即显示。720 小时保留只影响磁盘文件，不会让 Manager 恢复或常驻全部原始样本。

磁盘文件数量与字节数使用内存索引：启动、配置更新和每小时保留清理时扫描目录，平时按实际追加的 UTF-8 字节数和成功删除的文件更新。写入失败时只核对受影响文件，不为每批记录重新统计全部分片。该索引可从磁盘重建；原采样间隔、记录格式和保留设置保持不变，外部修改在上述扫描时重新统计。

## 页面缓存与刷新

性能监测先显示当前时间范围上次读取的图表和汇总。标签页隐藏时取消未完成的配置、汇总和日志读取，并关闭订阅。返回时保留画面并立即补读；已载入的配置和未保存的编辑继续保留。打开页面后按采样和状态事件刷新。

模型服务的 Antigravity CLI 清单先显示已缓存的模型。刷新仍在进行或暂时失败时可继续浏览已有条目。访问被撤销时清除该清单的浏览器预览。

模型服务按来源保存可显示的模型清单。重新打开浏览器或切回电脑时，先显示本地持久化的清单。远端 CLI 和 Antigravity 分别更新，慢来源期间可继续浏览已有条目。节点管理先显示上次读取的实例名称和 Agent，在线状态与配置操作随实时目录一起载入。插件管理的已安装清单随自己的读取结果更新，包目录可以稍后返回。

页面进入、手动刷新和适用的数据变更事件触发读取。临时失败保留对应清单，明确拒绝访问或资源不存在时清除该来源的预览。浏览器预览有容量和保留期限。带访问令牌的读预览保存在当前标签页会话内。

远程桌面标签页隐藏时停止取图和视频接收。返回时保留上次画面，立即补读会话状态和当前画面。会话仍有效且新画面到达后恢复输入。控制状态跟随所属电脑的变更事件，浏览器连接租约到期后可重新连接。

远程桌面的帧率、码率和链路统计随实际呈现的视频帧更新，最多每秒读取一次。画面停止时也停止统计读取。

Android 独立屏幕的操作、观察和关闭状态由桥接所属的 Manager 推送变更。浏览器只补读原桥接和屏幕。观察状态在实际到期时触发一次更新。

## 按需采样 CPU

先运行 `node scripts/resolve-manager.mjs` 发现当前 Manager，再用 `/meta` 核对返回的实例；沿原连接调用下列接口。

`POST /api/performance/cpu-profile` 使用当前 Manager 的原已鉴权连接，无请求正文。接口采样当前 Manager 主 JavaScript isolate 约 10 秒，直接返回可下载的原始 `.cpuprofile` JSON；`Content-Disposition` 给出文件名，`x-rabiroute-profile-pid/target/duration-ms` 表明目标和实际持续时间。

无需开启性能历史记录，不改配置或 `.env`，不开调试 TCP 端口。同一性能实例已有采样时，并发请求共享本次结果；不会停止原 startup 采样。客户端离开不取消其他调用者共享的采样；插件退役会取消并等待自己的 Session 清理。失败或断线后不要自动重复采样，它是一次新的测量。

事件循环阻塞可能延后完成，10 秒不是硬实时响应保证。结果不完整覆盖 child process、Worker isolate 或 native/kernel CPU 栈。原始 profile 的函数名和脚本 URL 可能包含本机绝对路径，仅保存到用户自己的私有诊断位置，不写公共仓库或日常广播日志。此接口不写 profile 文件，也不修改计划、消息、凭据或业务回执。

## 启动恢复的重复工作

计划反馈恢复先读取原事务清单与终态回执，核对原身份及 specHash；确认已提交的事务直接返回原回执，不再为只读核对启动写租约与心跳 Worker。尚未提交的事务仍取得原租约并再次核对，损坏清单、回执或摘要冲突只影响对应事务。没有新增状态、定时器或全局阻断。合成 32 条终态事务的对照中，租约与心跳 Worker 从 32 降为 0；耗时约 1.47 秒降为 29 毫秒。该结果用于验证减少重复工作，不代表实际机器 CPU 或完整启动时间的降幅。

## 插件更新与停止

性能插件的候选版本只准备接口与资源；候选失败或发布前回滚不会切换 HTTP 记录入口，也不会启停当前采集器。发布通过 kernel 的 `context.publication` 提交入口切换，随后启动共享采集器；成功更新与版本回滚沿用同一采集器和内部埋点 sink，不重复初始化。

旧版停止接收新请求后，会取消并等待原始事件订阅、心跳、流生成器及已经接纳的接口工作结束。HTTP 超时响应、断开连接或插件清理超时都不视为工作已经释放。共享采集器只在最后一个已发布版本的真实工作结束后停止；旧版延迟清理不能清除新版 HTTP 入口。发布后的启动失败由插件 runtime failure 流程报告，不伪装成发布前回滚。

## 接口字段发现

当前性能 operation 合同公开配置的五个输入字段、单 sample 与 `{samples: [...]}` 形状、`rangeMs`/`limit` query，以及已有响应中的系统、HTTP、前端和慢操作指标。配置字段的默认值、Number 转换、四舍五入与边界说明直接读取原生 normalization 共用定义。

输入结构用于发现，保留原 any JSON 行为：非对象配置等同空 patch，未知字段被忽略；无效 sample 由原生 admission 返回 accepted/rejected 计数。没有新增必填字段或字段类型拒绝。query 仍取首值并走原生转换，空值与重复参数语义不变。

指标的已知字段已经列出，但原生 sample 校验没有深入验证可选指标或 `pid`，因此这些值仍允许原有不透明内容。字段可见不表示深层验证完整；注册覆盖和精度状态继续保守报告。

## 文件位置和格式

性能记录与普通运行日志分开保存在：

```text
data/.runtime/performance/performance-YYYY-MM-DD-HH.jsonl
```

每小时一个文件，每行一个完整 JSON 对象。文件属于本机运行数据，不提交到仓库。示例：

```json
{"schemaVersion":1,"kind":"performance_sample","sampleId":"...","time":"2026-08-17T08:00:00.000Z","intervalMs":5000,"source":{"kind":"manager","id":"manager","runtimeId":"...","pid":1234},"system":{"cpuPercent":4.2,"rssBytes":146800640,"heapUsedBytes":73400320,"heapTotalBytes":94371840,"externalBytes":2097152,"eventLoopP50Ms":10.1,"eventLoopP95Ms":12.6,"eventLoopMaxMs":18.4,"eventLoopUtilization":0.03,"gcCount":1,"gcDurationMs":2.4,"gcMaxMs":2.4},"http":{"operation":"all","count":21,"errorCount":0,"totalMs":146.2,"p50Ms":4.8,"p95Ms":31.2,"maxMs":46.7,"totalBytes":482100,"operations":[]},"operations":[{"operation":"manager.http.json_serialize","count":21,"errorCount":0,"totalMs":18.6,"p50Ms":0.4,"p95Ms":3.1,"maxMs":4.2}]}
```

`source.kind` 的取值：

- `manager`：Manager 进程的 CPU、内存、事件循环和 HTTP 请求。
- `gateway`：每个 Gateway 进程的 CPU、内存、事件循环和 HTTP 请求。
- `webgui`：已打开页面的 Manager API 耗时、导航耗时和浏览器长任务。

`operations` 记录低基数的内部阶段，不写任务 ID、角色 ID或消息 ID。当前覆盖：

- Manager：元信息和 Gateway 状态构建、JSON 序列化、计划目录缓存/刷新、只读 Worker 排队与执行、Agent 扫描中的 Desktop 就绪与任务目录阶段、消息看板摘要/写入、RabiSpeech 状态查询合并及健康与能力探测、性能汇总。
- Gateway：路由判断、AgentPacket 构建、消息登记、Agent 投递和完整转发。
- 通用运行路径：JSONL 历史追加，以及语音/飞书消息去重时的历史文件扫描。
- WebGUI 的 `webgui.route_render.*` 从开始离开当前页或进入导航守卫时计时，覆盖页面模块加载和正文挂载，再等待两次动画帧回调。切换到其他页面后，已失效的导航不会上报。接口返回和内容可操作时间需结合请求记录单独核对。

页面按累计耗时排列内部阶段和接口。接口同时显示累计响应字节，可区分“计算慢”和“返回数据过大”。记录器自身的追加、汇总、写文件和清理耗时单独显示，避免性能工具掩盖自身开销。

`/api/events` 和 `/api/speech/events` 是持续保持连接的事件流，不计入接口耗时、P95 和慢请求；它们的连接时长不代表 Manager 处理变慢。页面顶部的 Manager 指标读取最近上报的 Manager 运行实例，重启前的历史实例只保留在时间图和明细中。

## 优先检查的性能风险

| 现象 | 先看埋点 | 常见原因 |
| --- | --- | --- |
| `/gateways` 或 `/api/gateways` 变慢 | `manager.gateways.build_*`、`manager.http.json_serialize`、接口累计字节 | 状态构建读取的诊断信息增多，或响应对象过大 |
| 语音记录、冲突检查偶发排队 | `manager.read_worker.queue_wait.*`、`manager.read_worker.execute.*` | Worker 并发已满、单次目录扫描或解析耗时增长 |
| 聊天记录搜索等待索引更新 | `manager.read_worker.queue_wait.message_history_index`、`manager.read_worker.execute.message_history_index`、`manager.message_search.total` | 每轮后台校准逐角色提交。真实写入和搜索请求可直接提交索引刷新，暂时失败沿用原重试 |
| Agent 扫描很慢 | `manager.agent_scan.desktop_ready`、`manager.agent_scan.codex_catalog`、`manager.read_worker.*.agent_scan`、`/api/scan/agents` 响应字节 | Desktop 就绪检查或任务目录服务变慢；任务目录阶段最多等待 8 秒，超时后页面继续加载并显示可重试提示 |
| 近期记忆读取很慢 | `manager.read_worker.*.role_memory_*` | 记忆目录较大；枚举、Markdown/JSON 解析和 `viewedAt` 写入都在 Worker 中执行 |
| 消息看板响应过大 | `manager.message_board.summary`、`/api/message-processing/board` 响应字节 | 列表只返回界面所需摘要；完整证据按需求详情接口读取 |
| 语音状态首次查询慢 | `manager.speech.status.cache_hit`、`manager.speech.status.shared_flight`、`manager.speech.probe.health`、`manager.speech.probe.capabilities` | RabiSpeech 冷态健康检查或模型能力发现耗时；并发查询共用一次探测，紧邻查询复用 500 ms 状态结果 |
| 计划页首次打开慢 | `manager.plan_catalog.cold_load`、`manager.plan_catalog.refresh`、`manager.plan_catalog.cache_hit` | 冷启动需要枚举并解析计划文件，或文件变更频繁导致刷新 |
| 消息处理时事件循环出现尖峰 | `runtime.history.append`、`runtime.history.duplicate_scan`、事件循环 P95 | 同步 JSONL 写入，或去重逻辑扫描持续增长的历史文件 |
| 消息已经路由但回复迟迟未到 | `gateway.forward.message_register`、`gateway.forward.agent_deliver.*`、`gateway.forward.total` | Manager 登记、Desktop/Agent 投递或外部处理端等待 |
| 页面切换卡顿 | `webgui.route_render.*`、浏览器长任务、JS 堆内存 | 页面组件绘制量大、主线程长任务或浏览器内存压力 |
| 所有接口同时短暂变慢 | 垃圾回收耗时、事件循环 P95、CPU | GC、CPU 争用或同步阶段阻塞主线程 |

判断时先比较同一时间段的接口、内部阶段、事件循环和 GC。只有接口变慢而内部阶段正常时，再检查网络、浏览器或调用端等待。

请求路径会在写入前删除查询参数，并把常见动态 ID 替换为占位符，避免按具体任务或消息生成大量不同的指标名称。性能文件仍可能反映接口名称、进程 ID 和本机运行时间，分享前应按诊断材料处理。

## 配置范围

| 设置 | 范围 | 默认值 |
| --- | --- | --- |
| 采样间隔 | 1–60 秒 | 5 秒 |
| 保留时间 | 1–720 小时 | 48 小时 |
| 最大空间 | 16–4096 MB | 256 MB |
| 慢操作阈值 | 100–120000 毫秒 | 2000 毫秒 |

Manager 每小时检查过期文件和空间上限。达到空间上限时，先删除最旧的性能文件。内存另外限制为每层最多 20000 个时间桶和 50000 个操作项、10000 个去重 ID、1024 个来源状态和 100 条慢操作。单个时间桶超过 64 个操作名称时，其余名称合并为 `__other__`。

## 接口

WebGUI 使用以下 Manager 接口：

- `GET /api/performance/config`：读取配置。
- `PATCH /api/performance/config`：保存配置。
- `POST /api/performance/batches`：Gateway 和 WebGUI 批量上报样本。
- `GET /api/performance/summary?rangeMs=...`：读取降采样后的趋势和慢操作。
- `GET /api/performance/logs?limit=...`：读取最近的原始记录。
- `GET /api/performance/status`：读取文件数量、空间、待写记录和错误状态。
- `GET /api/performance/events`：新样本通知，用于刷新页面。

上述 7 个操作由同一份可执行接口合同安装 HTTP 路由并生成发现目录，稳定标识为 `manager.performance.config.read`、`config.save`、`batches.append`、`summary.read`、`logs.read`、`status.read` 和 `events.subscribe`（后六项共用 `manager.performance.` 前缀）。已鉴权且启用的远端连接默认可以调用这些公开接口，不需要额外功能许可。Gateway 样本仍需本机地址和已存在的 Gateway ID，这是上报来源校验；WebGUI 样本可以从已鉴权远端提交，外部伪造的 Manager 样本不被接收。

配置 PATCH 最多 16 KiB，批量上报最多 1 MiB，均沿用 JSON 解码和原生配置/样本校验。配置保存后可通过 GET 配置回读；没有 CAS 或请求级幂等键。批量上报的 202 只证明样本进入内存，写盘状态应查看 `status`；原生样本去重有容量限制，结果不确定时先按原 `sampleId` 检查，不能假定任意时间重放都不会重复。

事件流先发送 `ready`（重连间隔 3000 ms），随后发送包含 `time`、`source` 的 `sample` 通知，每 15 秒发送保活注释。单连接最多排队 256 帧，每帧最多 4096 字节；慢消费者超过队列上限时断开连接。客户端断开或插件退役会取消原订阅、停止保活并等待迭代器清理。通知没有持久游标，重连后应重新读取摘要或最近记录。

## 主线程保护

- `/api/scan/agents` 在独立有界低优先级子进程中执行目录探测、任务读取和结果构建；相同并发请求共享一个扫描任务。Codex Desktop 任务目录阶段最多等待 8 秒，超时会终止短生命周期元数据进程并返回部分扫描结果。
- Codex Desktop 任务默认每页 200 条。界面按需加载后续页，避免一次构建和序列化数 MB 响应。
- 近期记忆和沉淀记忆的目录枚举、文件解析、生命周期投影及查看时间写入在低优先级只读子进程中执行。
- 消息处理看板列表不返回附件、本地路径、原始回复上下文和完整证据；需要这些内容时读取单项详情。
- 同一 RabiSpeech 地址的并发状态查询共用一个探测任务，紧邻查询复用 500 ms 状态结果；多个页面不会重复创建同一批 `/health` 和 `/v1/capabilities` 请求。
- 性能汇总读取 10 秒、1 分钟和 5 分钟的内存增量汇总；最近记录只保留 1000 条、合计最多 16 MB，接口最多返回 1000 条，非法 `limit` 使用默认 100 条。页面查询不触发写盘或 JSONL 解析。
- 记忆和 Agent 扫描等只读子进程在请求之间保持常驻并复用模块缓存。所有池合计最多执行 2 项低优先级重任务；各状态中的 `executionMode`、`workerPids`、`globalActive` 和 `globalMaxConcurrency` 显示隔离方式与总预算，`workers` 与 `spawnedWorkers` 可发现异常重启。
- Manager 启动时只扫描与当前保留配置和最长 48 小时查询范围相交的 JSONL，并逐行建立汇总；不会解析剩余的长期磁盘历史。
- 子进程达到并发或队列上限时返回可重试错误，不把任务移回 HTTP 主线程执行。

## 判断异常

- 采集器显示离线：最近三次采样间隔内没有收到记录。先确认对应进程仍在运行。
- 文件数量或空间不再变化：确认开关已开启，并查看页面错误提示和 `/api/performance/status` 的 `lastError`。
- 页面有请求耗时但没有 CPU：WebGUI 采集器正常，Manager 或 Gateway 采集器没有上报。
- 短时间尖峰：切换到最近 15 分钟查看原始变化；长期增长则使用 6 小时或 24 小时范围。

该系统保存近期趋势和慢操作证据，不生成火焰图，也不替代操作系统级性能分析器。


## 后台初始化与恢复

性能历史记录在已发布插件的后台初始化，页面和其他接口继续可用。只有历史加载完成后才开始采集；`loaded` 表示读取已结束，`collecting` 表示当前真实采集状态，`initialization` 提供阶段、尝试次数及错误。初始化期间不接收新样本，避免同一历史与新采样重复计数。页面会显示加载状态与真实错误，不把开关开启等同于已经采集。

单个历史分片读取或文件元数据查询失败时，继续读取其他分片并开启实时采集；页面保留局部缺失警告，初始化状态为 `degraded`，磁盘字节数仅包含可读取的文件统计。原日志不会因读取错误而重写或删除。清理遇到锁定文件时保留原文件并继续处理其他文件，保留时长或磁盘预算可能暂时超出配置值。修复原因后重新启动插件，会从已保存日志重建有界汇总，避免重复计数；健康的再次启动复用现有汇总。性能日志仍采用尽力写入，写入失败丢弃的遥测保留在 `droppedRecords` 计数中，不伪装为持久化成功，也不阻止 Manager 退出。

释放插件会取消原激活身份并等待同一次初始化完成，不会在退出后迟到启动采集。真实初始化错误由原插件生命周期报告并局部失败；修正原因后使用既有插件重新协调入口恢复，不自动永久重试。已经成功加载的同一存储对象再次启动不会重放历史；读取错误仍保留后续恢复机会。
