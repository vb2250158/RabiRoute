<!-- docs-language-switch -->
<div align="center">
<a href="./README.md">English</a> | 简体中文 | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute

![RabiRoute 看板娘展示通讯、智能设备与桌面自动化连接到 Agent](assets/rabiroute-hero-connections.webp)

<h2 align="center">让 Agent 连接我们的一切。</h2>

<p align="center">自托管的互联平台，把已有的 Agent 会话、电脑和模型服务连在一起。</p>

<p align="center">
  <a href="https://github.com/vb2250158/RabiRoute/commits/main"><img alt="最近提交" src="https://img.shields.io/github/last-commit/vb2250158/RabiRoute?color=19bfc1"></a>
  <a href="./LICENSE"><img alt="许可证：MIT" src="https://img.shields.io/badge/license-MIT-f2c744"></a>
  <img alt="当前版本：0.15.122" src="https://img.shields.io/badge/version-0.15.122-3178c6">  <img alt="状态：积极开发中" src="https://img.shields.io/badge/status-active%20development-19bfc1">
  <a href="#交流与反馈"><img alt="QQ 交流群：1130935416" src="https://img.shields.io/badge/QQ-1130935416-12b9bf?logo=qq&amp;logoColor=white"></a>
</p>

你坐在笔记本前，想接着查昨天的构建问题。讨论留在聊天里，Codex 会话开在测试机上，生成素材要用的 GPU 又在另一台电脑上。**RabiRoute 把这些记录、电脑和服务接起来，供你和 Agent 一起使用。** 你可以回到已有会话继续工作，Agent 也可以在任务中查记录、操作已连接的电脑。

[安装与首次使用](#开始使用) · [连接另一台电脑](docs/lan-rabi-agent-bootstrap.md) · [查看支持范围](docs/current-capabilities.md)

## 在一处看到你的电脑

打开「设备控制」，就能分清哪台是本机、哪台是远端节点，以及现在谁在线。你可以从列表开始手动控制。让 Agent 帮忙时，它也能按名称或标签找到目标电脑，使用该设备支持的终端、文件或桌面操作。操控记录保留操作双方、时间和结果。[设备控制指南](docs/user-guide/computer-control.md)

![设备控制示例：已连接电脑的用途、平台、在线状态和控制入口](assets/screenshots/readme-devices-zh.png)

*示例设备目录：GPU 工作站和测试机在线，Mac 打包机离线。*

## 从一条线索回到原来的工作

只记得“昨天构建失败”，也可以从关键词找起。统一搜索汇总可读的消息、计划、记忆和设备。每条命中都保留来源，可以打开原文或取得下一步的操作入口。查找范围与来源状态在搜索界面里可见。[统一搜索](docs/agent-search-architecture.md)

![使用虚拟记录展示关键词命中及其来源](assets/screenshots/readme-search.png)

图中是虚构的群消息、Agent 会话和计划，使用同一个关键词即可查看不同来源的命中。

找到对应电脑后，在「消息记录 → Agent 会话」选择节点，就能浏览该节点可读的会话，并向原会话续发消息。「Agent 间投递」还可以沿一条记录查看收发任务和投递回执。[消息记录](docs/message-history.md)

<p align="center"><img src="assets/diagrams/connected-work-zh.svg" alt="从聊天或已有 Agent 任务出发，找到原始记录、目标电脑与支持的操作" width="720"></p>

<details>
<summary>展开查看一组任务之间的实际界面示例</summary>

用虚拟记录演示发布任务怎样向安装回归、资源检查两个任务提问，再收到各自的结论。

![展开查看一组任务之间的实际界面示例](assets/screenshots/readme-history.png)

</details>

## 用另一台电脑的模型

在本机工作台建项目，选择一台已授权并开启模型共享的电脑，再选它提供的模型。以视频生成为例，输入素材送到那台电脑执行推理，作品取回本机项目，你可以在原处预览和下载。文本节点也可以使用「模型服务」里登记的对话 API。[模型共享与媒体工作台](docs/video-generation-plugin.md)

<p align="center"><img src="assets/diagrams/remote-inference-zh.svg" alt="本机项目把输入发到算力电脑，推理完成后取回作品" width="720"></p>

在「模型服务」切换服务电脑，可以看到它共享的模型。下面的示例选择了 Studio GPU，列出这台电脑上的语音合成模型。

![示例模型服务页：Studio GPU 的语音合成模型](assets/screenshots/readme-models.png)

工作台画布还可以把命令、Agent 任务、生成步骤和人工检查串起来，供同类工作重复使用。[工作台画布](docs/workbench-canvas.md)

## 开始使用

先用一台 Windows 电脑和一个已有的 Codex Desktop 任务，验证第一条消息能送达。这个例子无需登录聊天平台。

1. 按[安装指南](docs/getting-started.md)下载 Windows 主程序安装包。从开始菜单启动 RabiRoute，在托盘菜单打开 WebGUI。使用当前仓库源码时，按同一指南的源码启动步骤操作。
2. 选择或创建本机角色，打开「角色配置 → 消息连接器」。如果页面显示“新增消息路由”，先创建一条路由。添加 Codex，选中已有任务和对应工作区，将它设为主控 Agent，保存配置。
3. 打开「通道检查」，在 Codex 节点点击「投递测试」。这会发送一条真实测试消息。**在原来的 Codex 聊天里看到同一测试编号，就跑通了。** [首次投递详解](docs/user-guide/first-route.md)

角色保存计划、记忆和技能。为角色绑定聊天入口、配置时间或消息规则后，它可以把后续工作投递给选定的 Agent。

接下来可以[接入第二台电脑](docs/lan-rabi-agent-bootstrap.md)、[配置聊天或定时规则](docs/user-guide/personas-and-rules.md)，也可以从[客户端目录](apps/README.md)了解手机和语音入口。

## 支持范围与扩展

仓库当前版本为 `0.15.122`。Windows 安装包和源码分别发布，下载时以发行页列出的版本为准。

| 用途 | 当前范围 |
| --- | --- |
| 聊天投递 | QQ（NapCat / OneBot）到 Codex Desktop 的核心路径已验证。微信、企业微信、飞书及其他 Agent 的接入条件见[能力矩阵](docs/current-capabilities.md)。 |
| 设备与模型 | 可用操作取决于目标平台、已连接服务和模型就绪状态。Linux Host、移动设备与穿戴设备的支持范围分别列在[客户端指南](apps/README.md)和[能力矩阵](docs/current-capabilities.md)。 |
| 开发扩展 | Rabi 管理连接、角色上下文和投递记录。Agent 宿主执行任务并管理工具权限。插件通过统一目录公开能力，Agent 可从 HTTP、CLI 或 MCP 发现并调用。[API 入口](docs/api-reference.md) · [架构](docs/architecture.md) |

[用户手册](docs/user-guide/README.md) · [文档索引](docs/README.md) · [版本变化](版本更新日志.md) · [参与贡献](CONTRIBUTING_zh.md)

## 交流与反馈

QQ 交流群 **Rabi的信件整理站**：**1130935416**。欢迎分享用法、反馈问题和交流方案。使用手机 QQ 扫码，或搜索群号加入；点击卡片可打开高清码图。

[![RabiRoute 角色入群卡片 — QQ 群 1130935416](assets/rabiroute-community-qq.png)](assets/rabiroute-community-qq-qr.png)

## 许可证

采用 [MIT 许可证](LICENSE)。
