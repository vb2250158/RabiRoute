[English](host-onboarding-checklist_en.md) | 简体中文

# Agent 宿主接入检查表

配合 [接入流程](../SKILL.md) 与 [Agent 端规范](../../../docs/agent-adapter-standard-requirements.md) 使用。

1. **宿主入口**。确认版本、正式 CLI/API、进程或服务、原生会话身份与工作目录。核对依赖、认证和配置来源，只探测任务需要的能力。已有会话的用户命名与自动标题分别处理。
2. **原生插件**。在本包维护 `rabi.plugin.json`、`agent-adapter.json` 和适用入口。用 SDK 的 `ownAgentAdapter` 注册原生操作，在本包注册有合同的扫描与平台管理。按策略声明适用的 Route 字段与旧值读法，保存后回读。UI 与翻译随所属实例注册，核对 Agent 设置和角色消息连接器实际消费的入口。
3. **Hook 与增强**。检查原生事件、输入、输出、matcher 与加载时机。用明确结构化结果判定自检。只更新自身配置条目，验证旧配置、幂等安装、宿主重启或需重新打开的原会话。按需使用 [动态 Manager 发现](../../rabi-knowledge-search/SKILL.md)。验证工具注册与真实注入分别成立。
4. **目标和回执**。用显式目标验证回显、原生来源类型及结果。断线、权限拒绝、原生错误、退出 0 但无回执、重复请求等场景沿原 owner 和请求编号核对。只有明确确认了目标和结果时才报告相应状态。
5. **隔离和复验**。测试显式隔离宿主 Home、数据库、配置、凭据和日志。使用脱敏夹具验证缺依赖、错误工作区、过期 owner、停用和切换。安装、加载、可用、投递与完成分别记录。

[实际接入经验](../../../docs/agent-adapter-integration-lessons.md) · [插件源码与构建](../../../docs/plugin-source-layout.md)
