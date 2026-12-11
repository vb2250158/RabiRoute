# Google Chat

[English](README_en.md)

连接 Google Chat（Chat API 与 Google Chat 应用回调）。本包拥有配置卡片、HTTP 回调入口、协议解析、发送与运行生命周期；宿主只提供路由、历史、配置投影和监听器发布等通用端口。

## 协议要点

- 凭据：`googlechatServiceAccountJson` 是 Google Cloud 服务账号的**原始 JSON 字符串**。本端用它自签 RS256 JWT（`node:crypto`，header `{alg:"RS256",typ:"JWT"}`，claim `{iss:client_email, scope:"https://www.googleapis.com/auth/chat.bot", aud:"https://oauth2.googleapis.com/token", exp, iat}`），再以 `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` 换取访问令牌，缓存到 `expires_in - 300` 秒。
- 入站：`POST {回调路径}`，正文是 Google Chat 事件 JSON。先校验 `Authorization: Bearer <token>` 存在；配置了 `googlechatVerificationToken` 时，还要求事件体 `token` 字段与之相等，比较走常量时间。未配置时放行但状态保持 `signatureVerified: false`。
- 确认节奏：鉴权通过后立即 200 回执 `{}`，再异步解析、去重和投递，满足 Google Chat「5 秒内确认」要求。
- 事件归一：只处理 `type === "MESSAGE"`。`message.text` 里的用户提及 `<users/123>` 替换为 `@用户`；`message.attachment[]` 按 `contentType` 映射 `[image]`（`image/*`）与 `[file]`（其余）；`message.quotedMessageMetadata.name` 作为回复引用。
- 会话键：`space.name` 归一为 `space:<space.name>`；存在线程时追加 `#<thread.name>`。
- 身份：`senderStableId = message.sender.name`（如 `users/123`），命名空间 `bot:<服务账号 client_email>`，标记为可信来源，`senderName = message.sender.displayName`。
- 防回环：`message.sender.type === "BOT"` 的事件直接丢弃，只记日志与计数。
- 去重：按消息资源名 `message.name` 去重，内存上限 500 条。
- 出站：`POST {Chat API 地址}/{spaceName}/messages`，`Authorization: Bearer <访问令牌>`，正文为 `{ text }`。

## Agent 主动发送

本端在 egress 服务上声明了 `sendVariants`，Agent 才能主动发消息或回复 Google Chat：

| 项 | 值 |
| --- | --- |
| `payload.type` | `googlechat.text` |
| `operation` | `sendGooglechatTextVariant` |
| `params.conversationId` | space 资源名，如 `spaces/AAAA`（原样接受，非空校验） |
| `data.text` | 要发送的完整纯文本 |

`readText` 原样返回 `data.text`，宿主据此做长度与风格校验。端点配置与入站适配器同一来源（`googlechatServiceAccountJson`、`googlechatApiBaseUrl`，含同名环境变量回退），出站会自行换取并缓存访问令牌。

## 配置字段

| 字段 | 说明 |
| --- | --- |
| `googlechatServiceAccountJson` | 服务账号 JSON 原文。启动时解析；解析失败只写 `status: "error"` 与中文提示，不打印内容。 |
| `googlechatVerificationToken` | 可选。填写后事件体 `token` 必须与它相等，状态可标记 `signatureVerified: true`。 |
| `googlechatWebhookPort` | 回调端口，`0` 表示自动分配；字段缺失时回退本路由的 `gatewayPort`。 |
| `googlechatWebhookPath` | 回调路径，默认 `/googlechat`。 |
| `googlechatApiBaseUrl` | Chat API 基地址，默认 `https://chat.googleapis.com/v1`。 |

字段为空且未在卡片填写时，也会读取同名环境变量（`GOOGLECHAT_SERVICE_ACCOUNT_JSON`、`GOOGLECHAT_VERIFICATION_TOKEN`、`GOOGLECHAT_WEBHOOK_PORT`、`GOOGLECHAT_WEBHOOK_PATH`、`GOOGLECHAT_API_BASE_URL`、`GOOGLECHAT_WEBHOOK_HOST`）。凭据缺失不会抛异常：启动时写 `status: "error"`、中文 `message` 和 `lastError`，并返回空清理函数。

## 本版安全边界

**未实现完整 OIDC 验签。** Google 会在回调上带一个由 Google 签发、`aud` 指向本端点的 `Authorization: Bearer` 令牌，本版只确认该头存在，不校验签名、`aud` 与有效期：

- 配置了 `googlechatVerificationToken` 时，事件体口令相等可作为弱来源证明，状态写 `signatureVerified: true`。
- 未配置时放行回调，但状态保持 `signatureVerified: false`，卡片与本文都提示需在 Google Cloud 侧用服务账号的 JWT 校验回调。对外暴露回调端口前请自行加一层可信入口（内网、反向代理鉴权或隧道）。

## 首次成功路径

1. 在 Google Cloud 创建服务账号，启用 Google Chat API，并把服务账号加入目标 Chat 应用。
2. 下载服务账号 JSON 密钥，整段粘贴到消息端卡片的「服务账号 JSON」。
3. 需要事件体校验时，再填 Google Chat 应用配置里的 Verification Token。
4. 保存并启动路由，读取状态里的实际回调端口；用 HTTPS 隧道把它映射到 `http://127.0.0.1:<端口>/googlechat`。
5. 在 Google Cloud 的 Chat 应用配置里把 HTTP 端点指向该地址。
6. 在 space 里 @机器人 发一条消息，确认入站记录、路由结果与回复。

## 成熟度

`experimental`：协议实现完整（含 JWT 签名与令牌缓存），但尚未用真实服务账号完成连接、收发与诊断验收，回调来源也未做完整 OIDC 验签。
