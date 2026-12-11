# 短信

[English](README_en.md)

连接 Twilio 兼容短信网关。本包拥有配置卡片、HTTP 回调入口、协议解析、发送与运行生命周期；宿主只提供路由、历史、配置投影和监听器发布等通用端口。

## 协议要点

- 出站：`POST {smsApiBaseUrl}/2010-04-01/Accounts/{Account SID}/Messages.json`，`Authorization: Basic base64(AccountSID:AuthToken)`，正文为 `application/x-www-form-urlencoded` 的 `From`、`To`、`Body` 三个字段。响应里的 `sid` 作为消息 ID。
- 入站：网关以 `POST {smsWebhookPath}` 提交 `application/x-www-form-urlencoded` 表单，本端在 2xx 后返回空 TwiML `<Response></Response>`，既确认收到又不触发网关自动回复。
- 签名：`X-Twilio-Signature` 是 `base64(HMAC-SHA1(AuthToken, url + 按参数名排序拼接的 key+value))`。`url` 必须是网关实际访问的完整地址，因此只有填写了 `smsPublicWebhookUrl` 才会采信校验结果；未填写时按 `http://127.0.0.1:{端口}{路径}` 计算一次但把状态标为 `signatureVerified: false`，也不据此拒绝请求。`AuthToken` 为空时同样跳过校验并标记。
- 归一：字段 `From`、`To`、`Body`、`MessageSid`、`NumMedia`、`MediaUrl0..N`。`NumMedia > 0` 时按 `MediaContentType0..N` 追加占位：`image/*` → `[image]`、`video/*` → `[video]`、`audio/*` → `[voice]`，其余或缺失 → `[file]`。
- 会话键：固定 `sms:<From>`。
- 身份：`senderStableId` 为 `From`，命名空间 `number:<smsFrom>`，并标记为可信来源；`From` 等于 `smsFrom` 时视为自身回声，只记录上下文，不唤醒 Agent。
- 去重：按 `MessageSid` 去重，内存上限 500 条；网关重投同一 `MessageSid` 时只入站一次。

## 配置字段

| 字段 | 说明 |
| --- | --- |
| `smsAccountSid` | 网关账号 SID（Twilio 为 `AC` 开头），同时用于外发鉴权和签名。 |
| `smsAuthToken` | 账号令牌，外发 Basic auth 与入站签名共用。 |
| `smsFrom` | 发送方号码，通常是网关号码，E.164 格式。 |
| `smsApiBaseUrl` | API 基地址，默认 `https://api.twilio.com`。 |
| `smsWebhookPort` | 回调端口，`0` 表示自动分配；字段缺失时回退本路由的 `gatewayPort`。 |
| `smsWebhookPath` | 回调路径，默认 `/sms`。 |
| `smsPublicWebhookUrl` | 网关实际访问的完整回调地址；填写后入站必须带有效签名。 |

字段为空且未在卡片填写时，也会读取同名环境变量（`SMS_ACCOUNT_SID`、`SMS_AUTH_TOKEN`、`SMS_FROM`、`SMS_API_BASE_URL`、`SMS_WEBHOOK_PORT`、`SMS_WEBHOOK_PATH`、`SMS_PUBLIC_WEBHOOK_URL`、`SMS_WEBHOOK_HOST`）。凭据缺失不会抛异常：启动时写 `status: "error"`、中文 `message` 和 `lastError`，并返回空清理函数。

## 首次成功路径

1. 在网关控制台准备 Account SID、Auth Token 与可用于发送的号码。
2. 在消息端卡片填写三项凭据；需要签名校验时再填公网回调地址。
3. 保存并启动路由，读取状态里的实际回调端口；用 HTTPS 隧道把它映射到 `http://127.0.0.1:<端口>/sms`。
4. 在网关的号码配置里把入站短信指向该地址（与 `smsPublicWebhookUrl` 完全一致），方法为 POST。
5. 向该号码发送一条短信，确认入站记录、路由结果与回复。

## 已知边界

- 只实现纯文本外发；短信长度、编码（GSM-7 / UCS-2）与分段由网关自行处理，本端不做截断。
- 表单重复键只保留首个值参与解析与签名，Twilio 的重复参数场景不在本端支持范围。
- 未填写 `smsPublicWebhookUrl` 时无法校验签名，任何能访问回调端口的请求都会被当作入站消息；请只在受信网络或隧道保护下使用该模式。

## 成熟度

`experimental`：协议实现完整，但尚未用真实 Twilio 凭据完成连接、收发与诊断验收。

## Agent 主动发送

本包声明 `sendVariants`：`sms.text`（`operation: sendSmsTextVariant`）。Agent 通过宿主发送接口指定 `payload.type = "sms.text"`，`params` 传 `{ "target": "private", "conversationId": "sms:+8613800000000" }`（也接受裸号码），`data` 传 `{ "text": "..." }`；本端剥掉 `sms:` 前缀后作为网关的 `To`。
