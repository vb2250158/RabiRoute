[English](README_en.md) · 简体中文

# MiniMax Code

在 MiniMax Code CLI 登录并打开工作区后，到 RabiRoute「角色配置 → 消息连接器 → 添加 Agent」选择「本机 → MiniMax Code」。刷新会话，选中已有会话和工作目录，再保存。可用完整会话 ID 绑定列表以外的会话。安装与登录流程见[官方文档](https://github.com/MiniMax-AI/minimax-code/blob/main/docs/installation.md)。

| 操作 | 所有者与验证方式 |
| --- | --- |
| 会话发现 | 官方 `mcode acp`，通过 `session/list` 读取原生记录。 |
| 续接投递 | RabiRoute 将消息通过标准输入交给 `mcode exec`，传递保存的完整会话 ID。以原生结果的会话 ID 和轮次 ID 核验结果。 |
| 模型、认证与权限 | 使用官方 CLI 的活动配置和无交互 `smart` 权限。通过官方客户端切换配置或完成登录。 |
| 安装与状态 | 配置卡片提供官方安装入口。npm 版 `mcode` 使用系统 Node.js，版本要求以官方安装说明为准。CLI 可独立于 RabiRoute 启动。 |

当前为实验接入，面向官方终端会话。先在 `mcode` 创建一个会话，再在 RabiRoute 选择已有会话。结果待确认时在原会话核对本轮状态。
