<!-- docs-language-switch -->
<div align="center">
<a href="./README.md">English</a> | 简体中文 | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute

![RabiRoute 连接 Agent 会话、电脑和模型服务](assets/rabiroute-hero-connections.webp)

<h2 align="center">让 Agent 连接我们的一切。</h2>

<p align="center">把已有的 Agent 会话、电脑和模型服务接到同一个自托管平台。</p>

<p align="center">
  <a href="https://github.com/vb2250158/RabiRoute/commits/main"><img alt="最近提交" src="https://img.shields.io/github/last-commit/vb2250158/RabiRoute?color=19bfc1"></a>
  <a href="./LICENSE"><img alt="许可证：MIT" src="https://img.shields.io/badge/license-MIT-f2c744"></a>
  <img alt="当前版本：0.15.274" src="https://img.shields.io/badge/version-0.15.274-3178c6">
  <img alt="状态：积极开发中" src="https://img.shields.io/badge/status-active%20development-19bfc1">
  <a href="#交流与反馈"><img alt="QQ 交流群：1130935416" src="https://img.shields.io/badge/QQ-1130935416-12b9bf?logo=qq&amp;logoColor=white"></a>
</p>

**[官方网站](https://rabiroute.cottongame.com/)** · [下载 Windows 版](https://github.com/vb2250158/RabiRoute/releases/latest) · [发出第一条消息](#开始使用) · [观看官网演示](https://rabiroute.cottongame.com/#scenarios) · [文档](docs/README.md)

在手机上发一句「接着检查刚才的构建」，RabiRoute 会把消息送到电脑上正在处理构建的 Codex 会话。配置回传渠道后，处理结果也能发回手机。

## 开始使用

准备一台 Windows 电脑和一个已有的 Codex Desktop 任务。首次投递测试无需登录聊天平台。

1. 在[最新发行页](https://github.com/vb2250158/RabiRoute/releases/latest)下载 Windows x64 安装程序（`*.exe`）。安装后从开始菜单启动 RabiRoute，在托盘菜单打开 WebGUI。
2. 保持 Codex Desktop 打开。在「Agent 服务」里选择已授权的电脑，打开一个已有的 Codex 会话。核对工作区和最近一条消息。
3. 在这个会话里发送一条带编号的测试消息。**原 Codex 会话收到同一编号，即完成首次投递。**

需要让来自聊天平台的消息自动进入任务时，在「消息服务」接入账号并配置自动化规则。需要角色参与时再启用「角色与人格」。[通过角色投递](docs/user-guide/first-route.md)介绍如何绑定主控 Agent 和检查通道。

[首次投递与排障](docs/user-guide/first-route.md) · [更新中心](docs/update-center.md) · [从源码启动](docs/getting-started.md) · [让 Agent 协助安装](INSTALL.md)

## 日常工作

打开首页，可以回到上一次会话、处理等待回复的问题，或者从「我的设备」连接在线电脑。执行任务的仍是原先的电脑和 Agent。按 **Ctrl+K** 查找会话、项目、设备或功能。

| 我想做什么 | 从这里开始 |
| --- | --- |
| 从上次停下的地方继续 | [首页和侧栏](docs/user-guide/interface-and-status.md) · [Agent 会话](docs/user-guide/agents-and-sessions.md) |
| 给已有的 Agent 任务发新指令 | [接入聊天或设置定时规则](docs/user-guide/personas-and-rules.md) |
| 找回一段讨论，或查看另一台电脑上的任务 | [查看消息记录和 Agent 会话](docs/message-history.md) |
| 使用另一台电脑的终端、文件或桌面 | [接入第二台电脑](docs/lan-rabi-agent-bootstrap.md) · [操控已连接的电脑](docs/user-guide/computer-control.md) |
| 把提示词、模型和生成素材编成工作流 | [运行工作台画布](docs/workbench-canvas.md) |
| 按自己的习惯布置工作区 | [首页卡片与桌面小组件](docs/user-guide/interface-theme.md) · [分享主题](themes/README.md) · [分享组件](widgets/README.md) |

## 支持范围与扩展

仓库当前版本为 `0.15.274`。可下载安装的版本以发行页为准。[Windows 发行版](https://github.com/vb2250158/RabiRoute/releases/latest)

- **消息平台与 Agent。** QQ（NapCat / OneBot）到 Codex Desktop 的核心路径已验证。查看微信、企业微信、飞书和其他 Agent 的接入条件与成熟度。[能力矩阵](docs/current-capabilities.md) · [Agent 兼容列表](https://rabiroute.cottongame.com/#agents)
- **其他设备。** 可用操作由目标平台和已连接服务决定。[Linux、移动端与穿戴设备](apps/README.md)
- **开发扩展。** RabiRoute 负责消息路由与投递记录，Agent 宿主执行任务并管理工具权限。插件通过 HTTP、CLI 和 MCP 提供可发现的能力。[API 参考](docs/api-reference.md) · [架构](docs/architecture.md) · [多实例并发验收](docs/parallel-qa.md) · [参与贡献](CONTRIBUTING_zh.md)

[用户手册](docs/user-guide/README.md) · [文档索引](docs/README.md) · [版本更新](版本更新日志.md)

## 按界面找功能

日常包括首页、Agent服务、工作台和设备互联。服务包括角色服务、消息服务和模型服务。日志诊断、设置和插件放在系统分组。可以在「全部功能」旁自定义菜单，隐藏的入口仍能从「全部功能」打开。

<details>
<summary>展开查看界面截图与功能指南</summary>

截图使用虚拟数据，点击可查看原图。

### 日常

#### 首页和 Agent服务

首页可以换卡片、调整模块顺序。会话列表按状态筛选，每行标明电脑、项目与 Agent。点开一行就能在原任务里读记录、回复或继续工作。

[查找和继续会话](docs/user-guide/agents-and-sessions.md) · [个性化首页](docs/user-guide/interface-theme.md)

#### 工作台

把分镜提示词和配色要求接到插画生成节点，再安排人工检查。点击「运行」查看运行选项，生成后可在项目里预览作品。画布也能接入命令和 Agent 任务。

[搭建并运行工作台画布](docs/workbench-canvas.md) · [功能图解](assets/feature-guide/workbench-zh.svg)

[![工作台画布示例，分镜和配色两条支线汇入插画生成，再由人工检查构图与配色](assets/screenshots/guide-workbench.png)](assets/screenshots/guide-workbench.png)

#### 设备互联

看哪台电脑在线，从列表发起手动控制。Agent 也可以按设备名或标签找到目标，使用那台设备支持的终端、文件或桌面操作。

[选择设备、开始控制与查看记录](docs/user-guide/computer-control.md) · [功能图解](assets/feature-guide/devices-zh.svg)

[![设备控制的 WebGUI 示例界面](assets/screenshots/guide-devices.png)](assets/screenshots/guide-devices.png)

##### 连接更多电脑

把第二台电脑接进来。已有 RabiRoute 主机可以通过 RabiLink 配对；只需提供电脑操作能力的机器可以安装轻量连接器。这里还可以管理已授权设备和共享范围。

[连接另一台电脑](docs/lan-rabi-agent-bootstrap.md) · [配对 RabiLink 主机](docs/rabilink-pc-pairing.md) · [功能图解](assets/feature-guide/connections-zh.svg)

[![互联设置的 WebGUI 示例界面](assets/screenshots/guide-connections.png)](assets/screenshots/guide-connections.png)

### 服务

#### 角色服务

在「角色列表、聊天、语音助手、角色配置、计划与记忆」之间切换。新建角色后可先直接聊天，再按需连接消息端和 Agent。

##### 角色列表

按电脑查看本机和已连接电脑上的角色。同名角色也能通过所在电脑区分，选中后进入对应角色的配置。

[查找和切换角色](docs/user-guide/interface-and-status.md) · [功能图解](assets/feature-guide/roles-zh.svg)

[![角色列表的 WebGUI 示例界面](assets/screenshots/guide-roles.png)](assets/screenshots/guide-roles.png)

##### 语音助手

选择角色，在「当前对话」里核对对话模型、语音识别和语音播报设置。点击「开始语音」后对着麦克风说话，助手会读出回答。语音助手单独保留对话记录。

[配置语音助手与对话模型](src/plugins/io.rabiroute.manager.voice-assistant/README.md) · [功能图解](assets/feature-guide/voice-zh.svg)

[![语音助手已选中拉比，右侧列出当前对话设置，等待点击「开始语音」](assets/screenshots/guide-voice.png)](assets/screenshots/guide-voice.png)

##### 角色配置

选择这个角色接收哪些聊天消息或定时事件，再把它绑定到具体的 Agent、工作区和已有任务。可以先发一条投递测试，确认消息到了哪里。

[配置角色和消息规则](docs/user-guide/personas-and-rules.md) · [功能图解](assets/feature-guide/role-settings-zh.svg)

[![角色配置的 WebGUI 示例界面](assets/screenshots/guide-role-settings.png)](assets/screenshots/guide-role-settings.png)

##### 计划与记忆

打开角色的计划查看目标、进度和关联任务。把需要下次仍能找到的决定写进记忆，之后可以按主题检索。

[管理计划、记忆与任务关联](docs/plan-and-memory-model.md) · [功能图解](assets/feature-guide/plans-memory-zh.svg)

[![计划与记忆的 WebGUI 示例界面](assets/screenshots/guide-plans-memory.png)](assets/screenshots/guide-plans-memory.png)

#### 消息服务

在消息服务中管理消息端、浏览聊天记录。查找消息时可沿结果回到来源，发送给 Agent 后可在日志诊断核对回执。

[查看会话与投递记录](docs/message-history.md) · [按来源搜索](docs/agent-search-architecture.md) · [功能图解](assets/feature-guide/history-zh.svg)

[![消息记录的 WebGUI 示例界面](assets/screenshots/guide-history.png)](assets/screenshots/guide-history.png)

#### 模型服务

按服务电脑和用途查看可用模型，包括对话、语音和媒体生成。工作台可以使用已登记的对话 API；远端电脑共享生成模型时，推理在那台电脑执行，作品回到本机项目。

[选择服务电脑并使用共享模型](docs/video-generation-plugin.md) · [远端语音模型调用](docs/user-guide/speech-api.md) · [功能图解](assets/feature-guide/models-zh.svg)

[![模型服务的 WebGUI 示例界面](assets/screenshots/guide-models.png)](assets/screenshots/guide-models.png)

### 系统

#### 日志诊断

消息发出却没有收到回复时，按顺序查看接收事件、Agent 投递回执和外发记录，找出需要处理的那一步。

[按投递阶段排查问题](docs/user-guide/operations-and-troubleshooting.md) · [功能图解](assets/feature-guide/diagnostics-zh.svg)

[![日志诊断的 WebGUI 示例界面](assets/screenshots/guide-diagnostics.png)](assets/screenshots/guide-diagnostics.png)

#### 设置

设置里可以调整桌面快捷键、存储目录和局域网访问。在「桌面」自定义首页和菜单，在「外观」从壁纸取色，在「主题工坊」预览、安装或分享主题。「桌面小组件」可以调整内置提示，也能制作便签、时钟、纪念日或相框。更换设置前先确认当前主机。

[主题与桌面小组件](docs/user-guide/interface-theme.md) · [组件示例](widgets/README.md)

[查看主机配置项](docs/configuration.md) · [界面主题与桌面快捷操作](docs/user-guide/interface-and-status.md) · [功能图解](assets/feature-guide/settings-zh.svg)

[![设置的 WebGUI 示例界面](assets/screenshots/guide-settings.png)](assets/screenshots/guide-settings.png)

#### 插件

查看已安装的插件及运行版本。需要更新时可以为实例切换插件包，核对实际运行结果，必要时切回原版本。

[安装、切换和回退插件](docs/user-guide/plugins.md) · [功能图解](assets/feature-guide/plugins-zh.svg)

[![插件的 WebGUI 示例界面](assets/screenshots/guide-plugins.png)](assets/screenshots/guide-plugins.png)

</details>

## 交流与反馈

QQ 交流群 **Rabi的信件整理站**：**1130935416**。欢迎分享用法、反馈问题和交流方案。使用手机 QQ 扫码，或搜索群号加入；点击卡片可打开高清码图。

[![RabiRoute 角色入群卡片 — QQ 群 1130935416](assets/rabiroute-community-qq.png)](assets/rabiroute-community-qq-qr.png)

## 许可证

采用 [MIT 许可证](LICENSE)。
