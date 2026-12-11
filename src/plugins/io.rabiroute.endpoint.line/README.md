# LINE

[English](README_en.md)

连接 LINE Messaging API。本包拥有配置卡片、HTTP 回调入口、协议解析、发送与运行生命周期；宿主只提供路由、历史、配置投影和监听器发布等通用端口。

## 协议要点

- 入站：LINE 回调 `events[]` 中只取 `type === "message"` 的事件，归一为宿主 `endpoint_message` 记录。文本取 `message.text`；媒体与结构消息使用占位：`[image]`、`[voice]`（audio）、`[video]`、`[file]`（file 消息会附上 `fileName`）、`[sticker]`、`[location]`（有 `title`/`address` 时附上）。`follow`、`unfollow`、`postback`、`unsend` 等事件只计数，不进入路由。
- 回调签名：`X-Line-Signature` 是 `base64(HMAC-SHA256(Channel Secret, 原始请求字节))`。本端先用固定形状（43 字符 base64 加 `=`）过滤，再用 `node:crypto` 的 `timingSafeEqual` 常量时间比较；Channel Secret 是必填凭据，所以不存在「跳过校验」的分支，签名不符直接回 403。
- 确认节奏：签名通过后立即 200 回执空体，再异步解析、去重和投递；LINE 对未及时确认的 webhook 会重投。
- 去重：按 `message.id` 去重，内存上限 500 条，超出淘汰最旧。
- 会话键：`source.type` 为 `user` 时 `dm:<userId>`、`group` 时 `group:<groupId>`、`room` 时 `room:<roomId>`。群和多人会话的 `source.userId` 仍是真实发送者。
- 身份：`senderStableId` 取 `source.userId`，命名空间为 `bot:<机器人 userId>`；`replyToken` 是一次性凭据，只随单条 `raw` 保留，供排障时复现回复。LINE webhook 不带昵称，取资料需要额外调用 profile 接口，本端不发起该请求，`senderName` 先用稳定 ID 兜底。
- 防回环：配置 `lineBotUserId` 后，`source.userId` 等于该值时标记 `isSelf`，只记录上下文、不唤醒 Agent；留空时无法识别自身回声（LINE 本身不把机器人自己发出的消息回投为 webhook 事件，所以默认不影响正常收发）。
- 出站：`POST {API 地址}/v2/bot/message/push`，`Authorization: Bearer <Channel Access Token>`，正文为 `{ to, messages: [{ type: "text", text }] }`。

## 配置字段

| 字段 | 说明 |
| --- | --- |
| `lineChannelAccessToken` | Messaging API 渠道的长期访问令牌，用于外发。 |
| `lineChannelSecret` | 渠道密钥，用于校验 `X-Line-Signature`，必填。 |
| `lineBotUserId` | 可选；机器人自身 userId，填写后能识别自身回声。 |
| `lineWebhookPort` | 回调端口，`0` 表示自动分配；字段缺失时回退本路由的 `gatewayPort`。 |
| `lineWebhookPath` | 回调路径，默认 `/line`。 |
| `lineApiBaseUrl` | Messaging API 基地址，默认 `https://api.line.me`。 |

字段为空且未在卡片填写时，也会读取同名环境变量（`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_CHANNEL_SECRET`、`LINE_BOT_USER_ID`、`LINE_WEBHOOK_PORT`、`LINE_WEBHOOK_PATH`、`LINE_API_BASE_URL`、`LINE_WEBHOOK_HOST`）。凭据缺失不会抛异常：启动时写 `status: "error"`、中文 `message` 和 `lastError`，并返回空清理函数。

## 首次成功路径

1. 在 LINE Developers 控制台创建 Messaging API 渠道，取得 Channel Access Token 与 Channel Secret，并记下机器人 userId。
2. 在消息端卡片填写 Access Token、Channel Secret，按需填机器人 userId。
3. 保存并启动路由，读取状态里的实际回调端口；用 HTTPS 隧道把它映射到 `http://127.0.0.1:<端口>/line`。
4. 在 LINE 控制台把 Webhook URL 指向同一地址，点「验证」应收到成功回执；确认「使用 webhook」已开启。
5. 向机器人或已加入的群发送一条消息，确认入站记录、路由结果与回复。

## 关于消息 ID 的取舍

LINE 的 push 接口成功时返回 `{}`，不提供消息 ID。为满足宿主「必须拿到 messageId」的账本契约，本端在平台未返回 ID 时生成 `line-<uuid>` 作为投递标识并置 `generatedMessageId: true`；该值只代表一次成功投递，不能拿去 LINE 侧反查消息。若自建网关在响应体里返回 `messageId` 或 `id`，则优先采用平台值。

## 成熟度

`experimental`：协议实现完整，但尚未用真实 LINE 渠道完成连接、收发与诊断验收。

## Agent 主动发送

本包声明 `sendVariants`：`line.text`（`operation: sendLineTextVariant`）。Agent 通过宿主发送接口指定 `payload.type = "line.text"`，`params` 传 `{ "target": "private", "conversationId": "dm:<userId>" }`（群聊用 `group:<groupId>`，多人会话用 `room:<roomId>`，`target` 按私聊/群聊填 `private`/`group`），`data` 传 `{ "text": "..." }`；本端剥掉会话前缀后作为 push 的 `to`，返回的 `messageId` 见上一节的取舍说明。
