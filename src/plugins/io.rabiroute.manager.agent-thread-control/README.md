简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.agent-thread-control

内置 Manager 插件。实例 `manager:agent-thread-control` 提供 `manager.agent-thread-control@1`。实现只通过 `@rabiroute/plugin-sdk` 和清单声明的版本化能力访问宿主资源。

会话目录只跟踪仍在读取的请求。读取结束后清除超时计时器，关闭目录时取消在途请求。
