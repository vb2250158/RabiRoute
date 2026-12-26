# NapCat / OneBot

[English](README_en.md)

连接 QQ 群聊和私聊。本包拥有配置卡片、入口、协议、消息处理和运行生命周期。宿主只提供路由、历史、配置及 API 监听器等通用端口。

Manager 重复核对同一组绑定时，若进程归属记录与上次成功保存的内容相同，就跳过写盘。启动、停止、解绑和恢复仍会保存必要的记录。

一条 Route 可以绑定多个 QQ 实例，因此同一条消息端策略、日志和 Agent 下可以同时登录多个账号。每个实例用唯一标识区分，各自持有 OneBot HTTP 地址、RabiRoute WS 端口、NapCat 工作目录和登录状态；卡片按账号逐个显示并提供「添加 QQ」，新增只追加实例，不覆盖已登录的账号。重复实例标识或共用同一个 NapCat 目录会被拒绝。

新建 WS 入口使用自动端口 `0`，原 Gateway 持有实际 socket 并发布地址；OneBot 配置及启动在原绑定操作内读取并核对该地址。HTTP 与 WebUI 继续使用明确配置的外部端点。Host `@3`、启动顺序、配置与运行态分工及验收边界见[动态 WS 入口](../../../docs/napcat-dynamic-ws.md)。

支持合并转发只读分页、嵌套节点与节点附件。所有读取沿原消息和会话授权范围进行；界面卡片由人格插件提供，不改共享消息存档格式。

登录卡片打开时读取当前账号状态，接到当前 Route 的连接变化后刷新，后台读取期间保留已显示的二维码。QQ 扫码已确认但 OneBot 尚未连接时，可点「检查登录状态」读取原生结果。新设备验证请在手机 QQ 确认后点「检查验证结果」。卡片显示原生 QQ 返回的失败原因，例如账号安全限制或二维码过期。关闭卡片会取消在途状态读取。

兼容 Manager 在发送能力目录公布 `napcat.group-forward`。指定实际群号和实例，提交 `data.nodes` 文本条目。条目使用当前机器人署名，回执沿原 `deliveryId` 读取。

向 QQ 群发视频时，先上传视频，再通过 `/api/agent/send` 选择 [`napcat.video`](../../../docs/rabi-agent-interfaces.md#qq-群视频)。Route 需要允许发送文件。插件分块上传到指定实例，按消息 ID 回读原群，确认该账号发出的视频消息。需要群文件时仍选 `file`。

发送失败的 `deliveryError.code` 区分 `NAPCAT_LOGIN_REQUIRED`、`QQ_PERMISSION_DENIED`、`NAPCAT_AUTHENTICATION_FAILED`、`NAPCAT_CONNECTION_FAILED` 与 `RABI_ROUTE_PERMISSION_DENIED`，并提供中文 `message` 和 `recoveryAction`。只有同一实例取得已失效的登录证据，且原连接失败能证明请求未发出时，才返回登录错误。超时的 `platformResult` 保持 `unknown`。首次响应和原编号回执使用相同诊断；已结束的失败不会因恢复登录而重新发送。

图片已有所选原消息或转发节点提供的地址时，直接按原读取预算和字节配额下载，不先等待文件解析。图片没有地址时使用 `get_image`；视频、语音和文件仍使用 `get_file`。地址不接受调用方传入，下载请求不携带 OneBot 凭据。

读取旧消息遇到 NapCat 返回缓存失效错误时，先尝试原 ID 附近的历史页；该锚点同样失效时，只补读同一会话最近一页（最多 100 条），并重新匹配原消息 ID 与会话。沿用本次超时、取消和并发预算；页内未找到时仍报告未找到，不能据此判定完整历史中不存在。

版本化接口、调用与覆盖边界见[接口覆盖](../../../docs/napcat-api-coverage.md)。

连接状态写入临时文件后再替换 `gateway-status.json`，读取方在写入期间仍能看到上一份完整状态。
