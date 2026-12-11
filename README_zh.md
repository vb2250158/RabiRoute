<!-- docs-language-switch -->
<div align="center">
<a href="./README.md">English</a> | 简体中文 | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute

![RabiRoute](assets/rabiroute-hero-connections.webp)

**让 Agent 连接我们的一切。**

<p>
  <img alt="当前版本：0.15.199" src="https://img.shields.io/badge/version-0.15.199-3178c6">
  <a href="./LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-f2c744"></a>
</p>

仓库当前版本为 0.15.199。

RabiRoute 是一个自托管的 Agent 连接平台。它把 QQ、手机和其他消息来源接到 Codex 等 Agent，按规则把指令投进指定会话，并通过配置好的渠道带回结果。

[下载 Windows 版](https://github.com/vb2250158/RabiRoute/releases/latest) · [打开使用手册](docs/user-guide/README.md) · [查看官网演示](https://rabiroute.cottongame.com/#scenarios)

## 一条 QQ 消息怎样交给 Agent

在 QQ 群说「继续检查构建」。NapCat 把群消息接入 RabiRoute，命中的规则把消息交给你选定的 Codex 任务。下一次打开 QQ 或 WebGUI，都可以沿着同一条对话查结果。开启外部回传后，结果可以发回原群。

[![QQ 消息服务预览，左侧为群聊和好友，中间为群消息和回复，右侧为群成员](assets/readme-preview/message-services-zh.webp)](assets/readme-preview/message-services-zh.webp)

画面使用 WebGUI 的 QQ（NapCat）页面和示例账号、群与消息。 [查看 QQ 聊天记录的步骤与覆盖范围](docs/user-guide/message-services.md)

## 开始使用

1. [下载安装 RabiRoute](https://github.com/vb2250158/RabiRoute/releases/latest)，从 Windows 托盘打开 WebGUI。准备一个已打开的 Codex Desktop 任务。
2. 选择或创建本机角色，在「角色配置 → 消息连接器」绑定该任务为主控 Agent，核对工作目录并保存。
3. 打开「通道检查」，在 Codex 节点点击「投递测试」。**原任务出现同一个测试编号，即完成首次投递。**

首次测试无需登录 QQ。 [首次投递与排障](docs/user-guide/first-route.md) · [从源码运行](docs/getting-started.md) · [让 Agent 协助安装](INSTALL.md)

## 根据要做的事找入口

| 我要做什么 | 打开哪里 |
| --- | --- |
| 连接 QQ 或其他消息端，找群聊、私聊和历史消息 | [消息服务](docs/user-guide/message-services.md) |
| 查看 Agent 的项目和任务，续接已有会话 | [Agent服务](docs/user-guide/agents-and-sessions.md) |
| 指定哪些消息让哪个 Agent 处理，追踪计划和进度 | [角色配置与规则](docs/user-guide/personas-and-rules.md) · [计划与记忆](docs/plan-and-memory-model.md) |
| 接入另一台电脑或手机，使用支持的终端、文件与桌面操作 | [设备互联与电脑操控](docs/user-guide/computer-control.md) |
| 搭建生成工作流、查看模型或扩展消息与 Agent 接入 | [工作台](docs/workbench-canvas.md) · [模型服务](docs/model-service-api.md) · [插件](docs/user-guide/plugins.md) |
| 判断连接成功与否，追查消息去了哪里 | [界面与状态](docs/user-guide/interface-and-status.md) · [日志与排障](docs/user-guide/operations-and-troubleshooting.md) |

QQ（NapCat / OneBot）到 Codex Desktop 是已验证的接入路径。其他平台、设备与 Agent 的可用范围见[能力与成熟度](docs/current-capabilities.md)。当前源码版本为 `0.15.199`。 [安装包发行记录](https://github.com/vb2250158/RabiRoute/releases) · [版本更新](版本更新日志.md)

## 开发与扩展

Manager 管理配置和插件生命周期，Gateway 执行消息路由并记录投递，Agent 宿主拥有实际会话和执行权限。HTTP、CLI 和 MCP 使用同一能力目录。

| 目录 | 从这里找 |
| --- | --- |
| [`src/`](src/) · [`src/plugins/`](src/plugins/) · [`plugins/`](plugins/) | Manager、Gateway、插件内核、平台插件实现、SDK 与发包配置 |
| [`ribiwebgui/`](ribiwebgui/) · [`desktop/`](desktop/) | Web 控制台、Windows Host、托盘与启动器 |
| [`apps/`](apps/README.md) · [`packages/`](packages/README.md) | RabiLink 移动端、远端 Rabi Agent、Rabi MCP 服务、共享 SDK 与接口合同 |
| [`site/`](site/) · [`docs/`](docs/README.md) · [`examples/`](examples/README.md) | 官网、使用与开发文档、可复制配置 |

[系统架构](docs/architecture.md) · [源码功能地图](docs/project-function-map.md) · [接口参考](docs/api-reference.md) · [贡献指南](CONTRIBUTING_zh.md)

## 交流与反馈

QQ 交流群 **Rabi的信件整理站**：**1130935416**。欢迎分享用法、反馈问题和交流方案。使用手机 QQ 扫码，或搜索群号加入；点击卡片可打开高清码图。

[![RabiRoute 角色入群卡片 — QQ 群 1130935416](assets/rabiroute-community-qq.png)](assets/rabiroute-community-qq-qr.png)

## 许可证

采用 [MIT 许可证](LICENSE)。
