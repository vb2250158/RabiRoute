简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.diagnostics

实例 `manager:diagnostics` 提供 `manager.diagnostics@1`。`operations.mjs` 拥有 `/api/gateways` 的 HTTP 合同与查询处理；修改该查询无需修改宿主业务提供表。

插件通过 `host.manager.gateway-status@1.readStatuses()` 读取现有 Gateway owner 的状态，不复制运行状态、配置或缓存。通过 SDK 的 `host.manager.operations@1` 注册操作，注册释放随插件 effect 生命周期执行。认证仍由统一 API 入口负责；失败透传给原 API 错误处理，不返回伪造的空成功。

`/meta` 由 core 插件提供，与本插件生命周期无关。运行日志页面复用现有 Gateway 诊断接口，随诊断插件版本发布。

在 WebGUI 的「日志诊断 → 运行日志」中，按模块或插件名称搜索并多选，查看当前角色最近 30 条日志中的匹配记录。同时使用两项筛选时，日志需同时符合模块和插件条件。「来源未标记」可筛选缺少归属标记的记录。点击长日志的预览可以展开完整正文。

投递记录按电脑和状态恢复上次读取的首屏摘要，随后在后台读取原账本并更新。电脑连接恢复时刷新其首屏。已加载更多记录时保留浏览位置，可随时点「刷新」回到最新首屏。详情和操作回执从原记录实时读取。
