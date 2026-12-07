简体中文 | [English](README_en.md)

# Antigravity CLI

「模型服务 → 大语言模型」自动读取本机 Antigravity CLI 的模型。打开详情，选择模型和推理档位后可以发起连接测试，官方 CLI 会在独立会话中完成一次真实调用。

工作台的文本生成节点从同一清单选择模型和推理档位，使用本机官方 CLI 执行。新增模型在目录刷新后自动出现。刷新失败时可在模型详情查看原因。

首次读取运行一次 `agy models`。成功后，Manager 将型号 ID、名称和读取时间原子写入 `stateRoot/data/plugins/io.rabiroute.agent.antigravity-cli/model-catalog.json`。之后可跨重启直接显示这份清单。清单满 5 分钟后，下次读取会在后台更新。手动刷新会立即查询 CLI。临时失败时可使用上次成功的清单，超过 24 小时则重新读取。缓存可以由 CLI 重建。

在 Rabi 的路由设置中添加 **Antigravity CLI** 并保存。需要支持 `agy acp` 的 Google 官方 CLI。Rabi 会在进入设置时发现 CLI 和会话，右上角的刷新按钮会重新扫描。

在 CLI 设置中选会话或填写新会话的工作目录，输入消息并点击发送。续投使用完整会话 ID。回复显示在卡片内，Antigravity CLI 保存原生会话。新会话的 ID 回填后可保存到路由。需要用户批准的工具操作由本卡片取消，CLI 自己的权限设置依然生效。

手动发送使用官方 `agy` 的登录。若路由需要自动投递，在运行 Rabi 的环境配置 Google AI Studio 签发的 `GEMINI_API_KEY`，并绑定会话。自动请求明确选择 ACP 的 Gemini API Key 登录方式。账号和密钥由官方 `agy` 处理。

CLI 会话和 Antigravity Desktop 会话使用各自的适配器。当前 ACP 适配处于实验阶段。若断开时显示投递结果待确认，先在同一 CLI 会话中查看结果再决定是否重试。

[Google ACP 文档](https://antigravity.google/docs/cli/acp/) · [Google 服务条款](https://antigravity.google/terms)
