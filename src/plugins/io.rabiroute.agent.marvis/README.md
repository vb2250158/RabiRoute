简体中文 | [English](./README_en.md)

# Marvis

本包接入腾讯 Marvis 马维斯。RabiRoute 从系统应用目录发现桌面端，路由触发时准备提示词和剪贴板，由用户在 Marvis 原会话继续。官方资料面向应用界面，尚未发现可用于查询会话或提交消息的公开接口。 [腾讯 Marvis 文档](https://marvis.qq.com/docs)

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。无需额外的 `web.mjs` 转发文件。

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。
