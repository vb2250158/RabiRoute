[English](README_en.md) · 简体中文

# MiniMax Code

在端列表点「安装 Skill」或「更新 Skill」，把 Rabi 技能同步到 `~/.minimax/skills`。若已设置 `MINIMAX_DATA_DIR` 或 `MAVIS_DATA_DIR`，使用该目录下的 `skills`。

「Agent 端列表」识别桌面版和命令行版。会话列表优先只读本机 MiniMax v2 索引，只显示当前数据目录中可见、未归档的主对话。索引变化会通知 Rabi 更新运行状态。没有兼容索引时，后台改用 `mcode acp` 列表。读取历史和续接仍需可运行的 `mcode`。

在「角色配置 → 消息连接器 → 添加 Agent」选择「本机 → MiniMax Code」，选中即添加。要让它处理角色消息，在「基础资料」选为主控 Agent。首次绑定时选择在 `mcode` 中已有的会话及其工作目录并保存。也可输入完整会话 ID。安装与登录流程见[官方文档](https://github.com/MiniMax-AI/minimax-code/blob/main/docs/installation.md)。

| 操作 | 所有者与验证方式 |
| --- | --- |
| 会话发现 | 本机 v2 会话索引，或官方 `mcode acp` 的 `session/list`。 |
| 续接投递 | RabiRoute 将消息通过标准输入交给 `mcode exec`，传递保存的完整会话 ID。以原生结果的会话 ID 和轮次 ID 核验结果。 |
| 模型、认证与权限 | 使用官方 CLI 的活动配置和无交互 `smart` 权限。通过官方客户端切换配置或完成登录。 |
| 安装与状态 | 配置卡片提供官方安装入口。npm 版 `mcode` 使用系统 Node.js，版本要求以官方安装说明为准。CLI 可独立于 RabiRoute 启动。 |

## Agent 线程桥与投递方式

适配器声明 `agentThreads` 能力，RabiRoute 的 Agent 线程桥可按完整会话 ID 列举、读取并投递 MiniMax Code 会话（`POST /api/agent/threads`，`action` 取 `list`、`read`、`send`）。

| 目标会话状态 | 投递结果 |
| --- | --- |
| 空闲 | 立即投递，回执为 `accepted`，以原生会话 ID 与轮次 ID 核验。 |
| 正在运行 | 判定为未投递：保留原投递编号并进入 `queued`，本轮结束后由恢复定时器重投。 |

`deliveryMode=queue` 与默认行为一致。`deliveryMode=steer` 不适用于本适配器：MiniMax Code 的插话能力属于持有该会话的桌面进程，RabiRoute 以独立进程投递时返回明确错误，不假装插话成功。显式指定投递方式还需要 Manager 侧的 `minimaxCode` 投递方式支持，随下一次 Manager 重建生效。

当前为实验接入，面向官方终端会话。先在 `mcode` 创建一个会话，再在 RabiRoute 选择已有会话。结果待确认时在原会话核对本轮状态。
