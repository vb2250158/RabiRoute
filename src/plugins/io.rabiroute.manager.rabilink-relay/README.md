简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.rabilink-relay

内置 Manager 插件。实例 `manager:rabilink-relay` 提供 `manager.rabilink-relay@1`。实现只通过 `@rabiroute/plugin-sdk` 和清单声明的版本化能力访问宿主资源。

更新角色插件时，现有中转和 HTML 分享连接保持不变。中转通过宿主服务读取设备角色模板。更换中转插件本身时，仍需等待上一实例退出。

候选只准备自己的 Peer、视频接收器与路由。正式发布使用 SDK 的 `context.publication.add`：`publish/rollback` 同步切换或恢复同一 Manager 内的 Peer 指针和同步回调；发布后等待上一实例完整退役，再启动 LAN 发现与 Relay 同步。准备或指针提交失败保留原实例；发布后的启动失败按 kernel 运行失败流程处理。

旧实例退役只撤销自己的路由和原生会话，并等待已接收的请求、流、连接尝试和实际 HTTP/WebSocket producer 关闭。只有当前同步回调的拥有者可以停止共享 Relay/LAN 服务，旧实例不会关闭新实例。此生命周期不改变已鉴权远端的公共接口能力。

旧实例停止接入时，主机目录读取和连接探测可提前结束。共用目录查询的设备选择、已受理的写入和原生连接仍按各自的生命周期收尾。

插件在准备资源前登记一次清理操作。清退超时后，内核继续跟踪原操作并阻止接管。旧实例迟到退出时，内核可以确认清退，已失败的启动不会自行复活。下一次应用配置时可重新准备实例。

停用共享 LAN 监听时，Peer 先开始关闭它拥有的已升级连接，监听器等待这些连接实际退出。Relay 和本机有限 HTTP 请求的超时与取消覆盖完整响应体。Relay 事件流断开或心跳超时时自动重连，收到新的 `ready` 事件后才恢复在线状态。

从 0.1.18 起，切换中转实例时会取消仍在读取的设备列表与模型目录探测。已受理的选版和写入继续按原请求完成，结果不明时核对原回执。旧连接仍在关闭或关闭失败时，保留旧实例的退出状态，等待实际关闭确认。

隔离验证：`node --import tsx --test --test-concurrency=1 src/peerTunnel/pluginRuntime.test.ts` 覆盖候选失败、提交回滚、成功替换、旧慢请求排空、原生 HEAD 和真实取消清理；不连接真实远端。安装版运行验收由统一发布流程另行完成。

版本 `2.0.0`：设备 Agent 管理接口由独立的设备 Agent 插件拥有；此包继续负责 Relay/Peer 传输与设备配置。

语音地址在每次能力检测和请求时从当前语音 owner 获取，不把启动时端口保存为固定快照。语音未就绪时独立停止提供该能力，Manager 与资源隧道仍可使用；已就绪后读取新地址。连接设置中的 speechServiceMode=managed 使用 Rabi 自动管理；configured 使用显式 speechServiceUrl。旧配置缺少 mode 时，历史默认地址迁为 managed 并保留原地址，自定义地址保持 configured；仅提交地址的修改视为显式 configured。
