<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文 | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute 使用手册

先把一条测试消息送到指定任务，再连接实际使用的聊天平台或设备。每一步都可以在 WebGUI 查到连接状态、目标会话或投递结果。

## 第一次使用

1. 从托盘打开 WebGUI，确认左下角显示「服务已连接」。
2. 在「角色配置 → 消息连接器」绑定一个已有 Codex Desktop 任务。
3. 运行投递测试，到原任务核对测试编号。 [完整步骤](first-route.md)

## 日常从哪里打开

| 你想做什么 | WebGUI 入口与指南 |
| --- | --- |
| 继续会话、远控电脑、定制首页或制作桌面组件 | **首页／设置** · [首页与导航](interface-and-status.md) · [主题和小组件](interface-theme.md) |
| 管理 QQ 等平台的连接，浏览群聊、私聊与转发消息 | **消息服务** · [消息服务与 QQ 聊天记录](message-services.md) |
| 通过规则把某些消息送给指定任务 | **角色服务 → 角色配置 → 消息连接器／自动化** · [消息路由与消息端](routes-and-adapters.md) · [角色与消息规则](personas-and-rules.md) |
| 查看 Agent 的项目、会话与回复，续接原任务 | **Agent服务** · [Agent、项目与任务](agents-and-sessions.md) |
| 切换本机或远端角色，查看该角色的计划、记忆和技能 | **角色服务 → 计划与记忆** · [查看角色技能](persona-skills.md) · [计划与记忆](../plan-and-memory-model.md) |
| 接入另一台电脑，查看屏幕或操作终端和文件 | **设备互联** · [电脑操控](computer-control.md) |
| 设置主题、添加插件或接入家庭设备 | **设置／插件** · [界面主题](interface-theme.md) · [管理插件](plugins.md) · [智能设备](home-devices.md) |

## 连接失败或消息没到

- 左下角未连接、页面显示旧数据或改动待保存时，先看[界面与状态](interface-and-status.md)。
- QQ 看得到消息但 Agent 没收到时，先查[日志与排障](operations-and-troubleshooting.md)中的规则命中、目标任务和投递回执。
- 需要给外部平台发送或收集反馈材料时，先看[安全、回传与数据](safety-and-data.md)和[如何反馈](faq-and-support.md)。

WebGUI 手册上方的「接口参考（开发者）」读取当前运行服务的接口目录。源码、架构与安装维护入口见[项目文档](../README.md)。各平台成熟度见[当前能力](../current-capabilities.md)。
