简体中文 | [English](./README_en.md)

# DeepSeek Harness

本包拥有此 Agent 的配置卡片、扫描、会话操作和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成，保留原会话与外部执行 owner。能力及成熟度由包内 agent-adapter.json 声明。

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。无需额外的 `web.mjs` 转发文件。

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。

支持作用域交接的 Gateway 可在原进程采用消息处理会话绑定。旧处理池完成在途写入后，新池沿原存档打开最新绑定。记忆整理等共享消费者仍按其生命周期切换。

初始地址可填写 `dshBaseUrl`。省略时按 `DSH_WEB_URL`、本机启动日志的顺序发现地址。发现过程不扫描端口，也不回退到固定端口。

本机 DSH 只换了端口时，Rabi 从当前 DSH Home 的最新启动记录取得新地址，单独认证并核对原会话 ID 和已绑定的工作目录。DSBot 会核对原作用域和机器人 ID。核对失败时停止投递，旧端口的 Cookie 不会转发，写入后丢失回执也不会自动重发。

在「Agent 服务 → Agent端列表」中，Windows 适配器只用当前本机服务已保存的授权读取运行插件清单，不刷新登录或自动安装。仅唯一、已启用且运行中的 `rabi-dsh-context` 显示为「已安装」。未加载、停用、加载失败、重复注册或需要授权会分别提示；清单没有该项不等于未安装。

## DSH 原生会话与插件功能

在「主控 Agent 配置」的「接收对象」选择 DSH 会话或本机 DSBot。发给主控的角色面板消息、语音转写和自动化消息共用该选择。DSBot 沿用自己的模型和会话，图片随消息提供本机文件路径。

读取单个会话和投递到已绑定的会话时，按原生会话 ID 请求 DSH。投递前核对工作目录，由 DSH 返回接收结果。较旧的 DSH 若返回完整目录，RabiRoute 会按完整 ID 匹配原会话。

恢复已配置的本机会话时，适配器通过 DSH 的正式启动入口等待服务就绪，再按原会话 ID 查询。原会话已归档，或原可信连接确认它已删除时，适配器按宿主预留的 ID 创建并初始化替代会话。创建结果待确认时沿同一 ID 核对，恢复会话所用的标题和模式来自原配置。DSBot 仍由自己的投递接口处理。

会话列表展示可独立绑定的主会话。子 Agent 记录沿父会话查看。扫描发现无法绑定的主会话时，合并为一条提示。

未指定地址的扫描优先使用本机发现的 DSH。指定地址未响应时，扫描会显示该地址和发现的可用本机地址。会话目录读取成功且为空时，才提示可创建会话。

本包在 `/api/agent/providers/dsh` 下发布 DSH 原生会话目录、会话元信息与 `sessions/:sessionId/history`。历史直接调用当前 DSH `session/events`，保留 `records` 内的原事件、消息、工具 ID、`seq`、`cursor` 和 `hasMore`；查询可传 `beforeSeq/throughSeq/maxMessages`。读取子 Agent 历史时传原 `parentSessionId` 与 `mode`，仍由 DSH 校验真实父子地址。历史来源与 Rabi 投递往来记录分别发现。

`plugins` 和 `bundles` 查询 DSH 的运行插件与已安装包，`plugin-market` 列市场源，`POST plugin-market/search` 传原 `url/query`。`POST plugins/install` 传 `spec/options`，`POST plugins/:name/update` 传 `version/options`，`DELETE plugins/:name` 移除原包；有作用域的包名按单段 URL 编码。所有操作经既有 DSH 连接认证和 RPC 调用原 `pluginManager` / `pluginMarket`，原生安装结果、依赖、配置和激活仍由 DSH 持有。`options.requestId` 保留原生进度与取消身份，不能据此推断原生安装支持幂等重放；结果未知时核对原包与原请求，不自动重装。
