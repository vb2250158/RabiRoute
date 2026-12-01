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

[开始使用](#开始使用) · [当前角色](#当前角色) · [本机服务](#本机服务) · [互联服务](#互联服务) · [系统](#系统)

<p align="center"><img src="assets/diagrams/connected-work-zh.svg" alt="你 / 已有 Agent → RabiRoute → 查找记录 / 继续原任务 / 使用目标电脑" width="660"></p>

## 开始使用

先用一台 Windows 电脑和一个已有的 Codex Desktop 任务，验证第一条消息能送达。这个例子无需登录聊天平台。

1. 按[安装指南](docs/getting-started.md)下载 Windows 主程序安装包。从开始菜单启动 RabiRoute，在托盘菜单打开 WebGUI。使用当前仓库源码时，按同一指南的源码启动步骤操作。
2. 选择或创建本机角色，打开「角色配置 → 消息连接器」。如果页面显示“新增消息路由”，先创建一条路由。添加 Codex，选中已有任务和对应工作区，将它设为主控 Agent，保存配置。
3. 打开「通道检查」，在 Codex 节点点击「投递测试」。这会发送一条真实测试消息。**在原来的 Codex 聊天里看到同一测试编号，就跑通了。** [首次投递详解](docs/user-guide/first-route.md)

角色保存计划、记忆和技能。为角色绑定聊天入口、配置时间或消息规则后，它可以把后续工作投递给选定的 Agent。

接下来可以[接入第二台电脑](docs/lan-rabi-agent-bootstrap.md)、[配置聊天或定时规则](docs/user-guide/personas-and-rules.md)，也可以从[客户端目录](apps/README.md)了解手机和语音入口。

## 当前角色

### 角色配置

选择这个角色接收哪些聊天消息或定时事件，再把它绑定到具体的 Agent、工作区和已有任务。可以先发一条投递测试，确认消息到了哪里。

<p align="center"><img src="assets/feature-guide/role-settings-zh.svg" alt="发布助手 · 角色资料 · 整理测试结果 · 消息连接器 · 项目群消息 · Codex 原有任务 · 自动化规则 · 每天 17:00 · 提醒 Agent 汇总进度" width="660"></p>

[配置角色和消息规则](docs/user-guide/personas-and-rules.md)

### 计划与记忆

打开角色的计划查看目标、进度和关联任务。把需要下次仍能找到的决定写进记忆，之后可以按主题检索。

<p align="center"><img src="assets/feature-guide/plans-memory-zh.svg" alt="当前计划 · 验证候选版 · 完成构建 · 测试机安装回归 · 向原任务提交反馈 · 角色记忆 · 近期记忆 · 本次安装通过 · 沉淀记忆 · 发布前先做全新安装" width="660"></p>

[管理计划、记忆与任务关联](docs/plan-and-memory-model.md)

## 本机服务

### 角色列表

按电脑查看本机和已连接电脑上的角色。同名角色也能通过所在电脑区分，选中后进入对应角色的配置。

<p align="center"><img src="assets/feature-guide/roles-zh.svg" alt="本机 · 已连接的工作电脑 · 写作助手 · 项目助理 · 构建助手 · 评审助手" width="660"></p>

[查找和切换角色](docs/user-guide/interface-and-status.md)

### 语音助手

对着麦克风说话，助手识别语音、交给选定的对话模型，再把回答读出来。语音助手保留自己的对话记录。

<p align="center"><img src="assets/feature-guide/voice-zh.svg" alt="说出问题 · 助手对话 · 听到回答 · 语音识别 · 选定的对话模型 · 语音合成" width="660"></p>

[配置语音助手与对话模型](src/plugins/io.rabiroute.manager.voice-assistant/README.md)

### 工作台

把素材、提示词和生成步骤连成一张画布，运行后在项目里预览作品。命令、Agent 任务和人工检查也可以接进同一流程。

<p align="center"><img src="assets/feature-guide/workbench-zh.svg" alt="文本提示 · 参考图像 · 生成节点 · 生成图像" width="660"></p>

[搭建并运行工作台画布](docs/workbench-canvas.md)

## 互联服务

### 消息记录

忘了昨天的讨论在哪儿？用关键词查群消息、计划和可检索的会话，沿结果回到来源。也可以选一台电脑浏览原会话，查看任务之间的收发记录和回执。

<p align="center"><img src="assets/feature-guide/history-zh.svg" alt="测试机 · 群消息 · Agent 会话 · 发布计划" width="660"></p>

[查看会话与投递记录](docs/message-history.md) · [按来源搜索](docs/agent-search-architecture.md)

<details>
<summary>看界面：搜索结果与任务间投递（示例数据）</summary>

![同一关键词匹配的示例群消息、Agent 会话与计划](assets/screenshots/readme-search.png)

![发布任务与安装回归、资源检查任务的往来](assets/screenshots/readme-history.png)

</details>

### 设备控制

看哪台电脑在线，从列表发起手动控制。Agent 也可以按设备名或标签找到目标，使用那台设备支持的终端、文件或桌面操作。

<p align="center"><img src="assets/feature-guide/devices-zh.svg" alt="当前电脑 · 测试机 · GPU 工作站 · 打包机 · 在线 · 离线" width="660"></p>

[选择设备、开始控制与查看记录](docs/user-guide/computer-control.md)

![示例环境中的电脑及在线状态](assets/screenshots/readme-devices-zh.png)

*示例设备：GPU 工作站和测试机在线，Mac 打包机离线。*

### 互联设置

把第二台电脑接进来。已有 RabiRoute 主机可以通过 RabiLink 配对；只需提供电脑操作能力的机器可以安装轻量连接器。这里还可以管理已授权设备和共享范围。

<p align="center"><img src="assets/feature-guide/connections-zh.svg" alt="本机 · 远端节点 · 安装轻量连接器 · RabiPC 主机 · 通过 RabiLink 配对完整主机" width="660"></p>

[连接另一台电脑](docs/lan-rabi-agent-bootstrap.md) · [配对 RabiLink 主机](docs/rabilink-pc-pairing.md)

### 模型服务

按服务电脑和用途查看可用模型，包括对话、语音和媒体生成。工作台可以使用已登记的对话 API；远端电脑共享生成模型时，推理在那台电脑执行，作品回到本机项目。

<p align="center"><img src="assets/feature-guide/models-zh.svg" alt="服务电脑 · 共享模型 · 语音合成 · 图像生成 · 视频生成" width="660"></p>

[选择服务电脑并使用共享模型](docs/video-generation-plugin.md) · [远端语音模型调用](docs/user-guide/speech-api.md)

<details>
<summary>看界面：服务电脑的模型列表与推理流程（示例数据）</summary>

![Studio GPU 上共享的语音合成模型](assets/screenshots/readme-models.png)

<p align="center"><img src="assets/diagrams/remote-inference-zh.svg" alt="选择项目与素材 → 运行模型 → 在本机预览作品" width="660"></p>

</details>

## 系统

### 日志诊断

消息发出却没有收到回复时，按顺序查看接收事件、Agent 投递回执和外发记录，找出需要处理的那一步。

<p align="center"><img src="assets/feature-guide/diagnostics-zh.svg" alt="收到消息 · 查消息来源 · 送达 Agent · 查任务回执 · 发出回复 · 查外发记录 · 找到第一个缺失的记录，就能缩小排查范围。" width="660"></p>

[按投递阶段排查问题](docs/user-guide/operations-and-troubleshooting.md)

### 设置

调整当前主机的桌面快捷键、数据存储位置和局域网访问等选项。多台电脑互联时，先确认正在配置哪台主机。

<p align="center"><img src="assets/feature-guide/settings-zh.svg" alt="桌面交互 · 快捷键与划词菜单 · 存储 · 运行数据目录 · 局域网访问 · WebGUI 访问密钥 · 超时 · 请求等待时间" width="660"></p>

[查看主机配置项](docs/configuration.md) · [界面主题与桌面快捷操作](docs/user-guide/interface-and-status.md)

### 插件

查看已安装的插件及运行版本。需要更新时可以为实例切换插件包，核对实际运行结果，必要时切回原版本。

<p align="center"><img src="assets/feature-guide/plugins-zh.svg" alt="已导入的包 · 选择版本 · 原插件实例 · 沿用实例设置 · 运行版本 · 核对切换结果 · 需要回退时，为同一个实例选回旧版本。" width="660"></p>

[安装、切换和回退插件](docs/user-guide/plugins.md)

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
