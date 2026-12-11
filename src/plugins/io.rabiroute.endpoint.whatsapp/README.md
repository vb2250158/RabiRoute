# WhatsApp

[English](README_en.md)

连接 WhatsApp Cloud API（Meta）。本包拥有配置卡片、HTTP 回调入口、协议解析、发送与运行生命周期；宿主只提供路由、历史、配置投影和监听器发布等通用端口。

## 协议要点

- 入站：Meta 回调 `entry[].changes[].value.messages[]` 归一为宿主 `endpoint_message` 记录。文本取 `text.body`；媒体与结构消息使用占位：`[image]`、`[voice]`（audio）、`[video]`、`[file]`（document）、`[sticker]`、`[location]`；按钮和交互回复取标题或按钮文本。`statuses` 数组只计数，不进入路由。
- 校验挑战：`GET {回调路径}?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...` 命中时以 `text/plain` 返回 challenge，否则 403。
- 回调签名：`X-Hub-Signature-256: sha256=<hex>` 是 HMAC-SHA256(App Secret, 原始请求字节)。本端用 `node:crypto` 的 `timingSafeEqual` 常量时间比较；App Secret 为空时跳过校验，并在运行状态标记 `signatureVerified: false`。
- 确认节奏：校验通过后立即 200 回执 `EVENT_RECEIVED`，再异步解析、去重和投递，满足 Meta「5 秒内确认」要求。
- 去重：按平台消息 ID（`wamid`）去重，内存上限 500 条；Meta 对未及时确认的回调会重投，同 `wamid` 只入站一次。
- 会话键：私聊 `wa:<发送者号码>`，存在 `group_id` 时为 `group:<group_id>`。
- 身份：`senderStableId` 为发送者号码，命名空间 `phone:<Phone Number ID>`，并标记为可信来源；`message.from` 等于业务号码时视为自身回声，只记录上下文，不唤醒 Agent。
- 出站：`POST {Graph 地址}/{Phone Number ID}/messages`，`Authorization: Bearer <Access Token>`，正文为 `{ messaging_product: "whatsapp", to, type: "text", text: { body } }`。

## 配置字段

| 字段 | 说明 |
| --- | --- |
| `whatsappPhoneNumberId` | Meta 应用里的 WhatsApp 业务号码 ID。 |
| `whatsappAccessToken` | 外发使用的永久访问口令。 |
| `whatsappVerifyToken` | 与 Meta 后台一致的回调验证口令。 |
| `whatsappAppSecret` | 可选；填写后回调必须带有效签名。 |
| `whatsappWebhookPort` | 回调端口，`0` 表示自动分配；字段缺失时回退本路由的 `gatewayPort`。 |
| `whatsappWebhookPath` | 回调路径，默认 `/whatsapp`。 |
| `whatsappGraphBaseUrl` | Graph API 基地址，默认 `https://graph.facebook.com/v21.0`。 |

字段为空且未在卡片填写时，也会读取同名环境变量（`WHATSAPP_PHONE_NUMBER_ID`、`WHATSAPP_ACCESS_TOKEN`、`WHATSAPP_VERIFY_TOKEN`、`WHATSAPP_APP_SECRET`、`WHATSAPP_WEBHOOK_PORT`、`WHATSAPP_WEBHOOK_PATH`、`WHATSAPP_GRAPH_BASE_URL`、`WHATSAPP_WEBHOOK_HOST`）。凭据缺失不会抛异常：启动时写 `status: "error"`、中文 `message` 和 `lastError`，并返回空清理函数。

## 首次成功路径

1. 在 Meta 应用后台准备 WhatsApp 业务号码与永久 Access Token。
2. 在消息端卡片填写 Phone Number ID、Access Token 和 Verify Token；需要签名校验时再填 App Secret。
3. 保存并启动路由，读取状态里的实际回调端口；用 HTTPS 隧道把它映射到 `http://127.0.0.1:<端口>/whatsapp`。
4. 在 Meta 后台填写同一地址与 Verify Token，订阅 `messages` 字段；完成验证挑战后状态变为「已鉴权」。
5. 向业务号码发送一条消息，确认入站记录、路由结果与回复。

## 成熟度

`experimental`：协议实现完整，但尚未用真实 Meta 凭据完成连接、收发与诊断验收。

## Agent 主动发送

本包声明 `sendVariants`：`whatsapp.text`（`operation: sendWhatsappTextVariant`）。Agent 通过宿主发送接口指定 `payload.type = "whatsapp.text"`，`params` 传 `{ "target": "private", "conversationId": "wa:<号码>" }`，`data` 传 `{ "text": "..." }`；本端剥掉 `wa:` 前缀后作为 Cloud API 的 `to`。Cloud API 的文本发送只能指向号码，`group:<id>` 会话键会明确报错。
