简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.message-adapter-control

「角色配置 → 消息连接器」用于添加、启停和检查消息端及 Agent 连接。点击卡片齿轮可查看连接配置。主控 Agent 的会话、工作目录、模型和推理强度在「基础资料 → 主控 Agent 配置」中配置，消息投递规则在「自动化」中配置。卡片会在宿主启动和健康检查期间显示「初始化中」，连接恢复后显示启用开关。

在「消息连接器」打开 DSH 卡片的齿轮，即可管理服务地址和授权。主控 Agent 配置使用这条连接读取会话和模型。

点击「添加消息端」或「添加 Agent」打开选择弹窗。消息端按用途分组，可搜索名称或用途。Agent 端可按设备浏览，也可搜索设备或 Agent 名称。选中后进入连接配置。

Agent 插件可通过 `route.adapters.agent-connection-settings` 提供连接控件。消息连接器按 Agent 类型和发布实例匹配控件。

内置 Manager 插件，通过 `host.manager.message-adapter-control@1` 使用原扫描服务与消息端探针，提供 `manager.message-adapter-control@1`。页面和导航继续通过插件贡献注册。

`createMessageAdapterControlOperations` 从同一可执行合同注册 `GET /api/scan/message-adapters`，操作 ID 为 `manager.message-adapters.scan`。结果包含适配器、独立健康状态、扫描诊断、NapCat 实例观察与原 Gateway 摘要。可选 `gatewayId` 只作为请求元数据返回，不筛选探针；重复参数取第一个，空值视为未指定。未知参数和请求 body 保留忽略语义。

消息连接器按 Route 和页面保存上次有效的卡片状态。打开页面时读取 Manager 磁盘缓存，后台照常检查连接。成功的结果逐卡更新，临时失败保留已有状态。缓存只保存状态标签，文件位于 Manager 数据目录的 `.runtime/connector-status-previews.json`。

「基础资料」中的远端主控 Agent 会先显示浏览器保存的设备和 Agent 名称，再读取当前目录。页面可见时，设备目录变更和连接恢复会触发刷新。缓存只保存名称，按 Route、设备和 Agent 实例隔离，权限失效时清除对应名称。

扫描复用原 provider registry、并行有界扫描和健康汇总。响应超时不会把适配器直接判为离线或未登录；接口不安装适配器、不改配置、不启动进程，也不登录或修复。已鉴权远端遵循同一公共合同和现有用户明确禁用项，无第二层逐适配器许可。

原生探针可能读取本地资料、检查进程或联系已配置的端点。扫描截止时间只限制响应等待；已开始的真实 adapter 与 NapCat 探针共用服务的追踪集合。插件退役停止接入，等待注册操作与真实探针结束，再移除 provider。HTTP 200 或扫描状态不代表真实设备、登录、消息收发已完成验收。
