# Signal

[English](README_en.md)

连接 Signal 私聊与群聊。本包拥有配置卡片、入口、协议、消息处理和运行生命周期；宿主只提供路由、历史、配置及消息端端口。

## 首次成功路径

1. 先让 signal-cli REST API（signal-cli-rest-api）跑起来，并把手机号注册或链接到该实例（`signal-cli -a +号码 register`、`verify`，或链接已有设备）。
2. 确认接口地址可访问：容器常见映射是 `8080`，即默认值 `http://127.0.0.1:8080`。
3. 在 RabiRoute 的 Route 页打开 Signal 卡片，填服务地址与手机号（E.164，带 `+`）。
4. 保存后看状态行：`已启用`、`传输已连接`、`已鉴权`、`可外发` 分别代表配置已保存、长轮询已接通、signal-cli 接受了这个号码、出站可用。
5. 用另一台手机给这个号码发一条消息，确认 Agent 收到并回复。
6. signal-cli 必须保持运行；本插件只连它，不启动、不管理它的进程。

## 字段

| 字段 | 用途 |
| --- | --- |
| `signalBaseUrl` | signal-cli REST API 地址，默认 `http://127.0.0.1:8080`；只写 `host:port` 时补 `http://`，尾部斜杠会去掉 |
| `signalNumber` | 该 signal-cli 实例已注册的 E.164 号码，用于接收、身份命名空间与自身消息过滤 |

## 协议

- 入站：`GET {signalBaseUrl}/v1/receive/{signalNumber}?timeout=30` 长轮询。每次返回一批 `[{ "envelope": ... }]`，处理完立即再拉。停止时用 `AbortController` 中断在途请求，循环靠 `active` 标志退出，停止后不再发请求。
- 归一：只有 `envelope.dataMessage` 算消息，`dataMessage.message` 是正文。`attachments[].contentType` 映射为占位：`image/*` → `[image]`、`video/*` → `[video]`、`audio/*` → `[voice]`，其余 → `[file]`。正文与占位同时存在时写成「正文 [image]」。
- 回复引用：`dataMessage.quote.id`（Signal 用被引用消息的时间戳当 ID）写入 `repliedMessageId`。
- 会话键：群聊 `group:<groupId>`，私聊 `dm:<envelope.source>`。
- 身份：`senderStableId` 取 `envelope.source`（E.164），`identityNamespace` 为 `number:<signalNumber>`，`senderName` 取 `envelope.sourceName`，并标记 `senderIdentityTrusted`，避免跨账号串号。
- 防回环：`envelope.source` 或 `envelope.sourceNumber` 等于配置号码时标记 `isSelf`，只记入消息上下文，不唤醒 Agent。
- 去重：键为 `envelope.timestamp` + 发送者，内存上限 500，超出丢最旧。
- 出站：`POST {signalBaseUrl}/v2/send`，正文 `{ "message": 文本, "number": 本机号码, "recipients": [收件人] }`。私聊收件人是 E.164 号码，群聊必须写成 `group.<groupId>`；返回的 `timestamp` 作为消息 ID。

## Agent 主动发送

本包声明一个发送形态 `signal.text`（`operation: sendSignalTextVariant`），Agent 可主动向指定会话发纯文本，也可用它回复 Signal 对话。参数需要确切的会话 ID（私聊 `dm:+号码`，群聊 `group:<groupId>`）与 `text`；端点配置从与入站长轮询同一份 `config` 读取，避免回复从另一个号码发出。没有该声明时 Agent 只能收消息、不能回。

## 已知限制

- 出站只发送文本。图片、文件等媒体外发未实现。
- 附件只登记 `contentType`/文件名/大小等元数据（`status: unavailable`），不下载内容。
- 只解析 `dataMessage`。`syncMessage`（自己其他设备发出的消息）不进入消息流，避免自己回自己。
- 依赖外部运行中的 signal-cli REST API；插件不安装、不拉起、不校验其版本。
- 成熟度为 `experimental`：协议完整，但尚未用真实 signal-cli 实例完成收发验收。
