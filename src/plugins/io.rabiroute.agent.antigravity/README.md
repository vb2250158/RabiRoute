简体中文 | [English](./README_en.md)

# Google Antigravity

Manager 通过扫描进程读取会话目录。即使本机索引响应缓慢，Manager 也可以继续处理其他请求。搜索、工作区筛选和分页沿用原有参数。读取目录不会创建会话或投递消息。

本包拥有此 Agent 的配置卡片、扫描、会话操作和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成，保留原会话与外部执行 owner。能力及成熟度由包内 agent-adapter.json 声明。

AgentAPI 返回后，RabiRoute 会检查原会话的消息记录。只收到 AgentAPI 回应时标记「已提交，待原会话确认」。先打开原会话核对，再决定是否重发。

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。无需额外的 `web.mjs` 转发文件。

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。
