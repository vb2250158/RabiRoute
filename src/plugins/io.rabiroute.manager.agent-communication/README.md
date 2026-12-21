简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.agent-communication

内置 Manager 插件。实例 `manager:agent-communication` 提供 `manager.agent-communication@1`。实现只通过 `@rabiroute/plugin-sdk` 和清单声明的版本化能力访问宿主资源。

版本 `1.1.0` 新增原回执核对与取消接口，沿原投递与状态 owner 工作；能力 major 保持 `@1`。

QQ 群引用消息已有近期回复时，普通新编号收到 409 和原投递编号。同内容的消息处理任务如果并发合并，每个受理编号都有独立的持久回执。历史追溯首次异步建立临时索引，原始 JSON 仍是回执依据。

获取完整接口帮助时，同一份只读目录可以复用已经生成的响应。按编号、路径、方法或分页条件查询时仍会单独筛选。目录或身份变化后需重新读取。取消请求不会保存不完整的响应。
