简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.agent-thread-control

内置 Manager 插件。实例 `manager:agent-thread-control` 提供 `manager.agent-thread-control@1`。实现只通过 `@rabiroute/plugin-sdk` 和清单声明的版本化能力访问宿主资源。

会话目录只跟踪仍在读取的请求。读取结束后清除超时计时器，关闭目录时取消在途请求。

会话目录按来源独立刷新。某一路刷新耗时达到 15 秒时，该路在结束后休息 15 秒，期间的目录变更合并到下一轮。已缓存的列表仍可读取，已知会话的活动事件继续即时更新。

在提供独立会话入口的 Web 界面中，启用会话管理插件后即可从首页或侧栏进入 Agent 服务。无需先启用角色。带角色的链接继续由角色插件校验，停用角色后可在原页面恢复时重试。
