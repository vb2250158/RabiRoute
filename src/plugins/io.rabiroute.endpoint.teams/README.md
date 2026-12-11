# Microsoft Teams

[English](README_en.md)

连接 Microsoft Teams 机器人（Bot Framework v3）。本包拥有配置卡片、回调入口、协议解析与外发函数；宿主管路由、历史、配置与 API 监听器等通用端口。

> 成熟度：**experimental**。协议按 Bot Framework v3 实现并通过纯函数单测，但尚未用真实 Azure Bot 凭据做过收发验收。完整 JWT 签名校验本版**未实现**，风险见下。

## 首次成功路径

1. 在 Azure 门户创建 **Azure Bot**（类型选单租户或多租户均可），取得 `Microsoft App ID` 与 `App Password`（客户端密码）。
2. 在 RabiRoute 的「消息端 → 团队协作 → Microsoft Teams」卡片填写 App ID、App Password；单租户机器人再填 Tenant ID。
3. 点击保存后，把卡片上显示的**回调地址**（`http://127.0.0.1:<端口><路径>`）经反向代理映射成公网 HTTPS 地址，填入 Azure Bot 的 **Messaging endpoint**，形如 `https://你的域名/teams`。
4. 在 Teams 里把机器人安装到个人聊天或团队频道，@ 机器人发一条消息。
5. 卡片状态应从「传输已连接」变为「已鉴权」「可外发」，`data/gateway-status.json` 的 `messageAdapters.teams` 出现 `lastMessageAt`。

端口默认取 `teamsWebhookPort`，为 `0` 时回退 Route 的 `gatewayPort`；两者都为 `0` 时由系统分配随机端口（此时必须读卡片上的实际端口再配置反向代理）。

## 配置字段

| 字段 | 说明 |
| --- | --- |
| `teamsAppId` | Azure Bot 的 Microsoft App ID，必填 |
| `teamsAppPassword` | Azure Bot 的客户端密码，必填；日志与错误信息会脱敏 |
| `teamsTenantId` | 可选。填写后向该租户换令牌，留空使用 Bot Framework 公共登录端点 |
| `teamsWebhookPort` | 回调监听端口；`0` 时回退 `gatewayPort` |
| `teamsWebhookPath` | 回调路径，默认 `/teams`，自动补前导 `/` |
| `teamsAllowedServiceUrlPrefixes` | 额外的 `serviceUrl` 前缀白名单，逗号分隔，默认空。只接受 `https://` 前缀 |

缺 App ID 或 App Password 时不抛异常：写 `status: "error"`、中文 `message` 与 `lastError`，返回空 dispose，消息端保持关闭。

## 鉴权与风险（重要）

- 入站 `POST {teamsWebhookPath}` 只接受 **Bot Framework Activity JSON**，并做三件事：
  1. 必须存在 `Authorization: Bearer <jwt>` 头；
  2. `activity.serviceUrl` 必须是 `https://smba.trafficmanager.net`、`https://*.botframework.com`，或命中 `teamsAllowedServiceUrlPrefixes` 的 `https://` 前缀；
  3. 按 `activity.id` 去重（内存上限 500），重复活动只回 200 不入站。
- **没有做 JWT 签名校验。** 未校验签发者、`aud`（应为本机器人 App ID）、有效期与 JWKS 公钥。任何能访问该回调地址的人都可以伪造一条带 Bearer 头的活动，从而把任意文本注入路由。记录里的 `senderIdentityTrusted: true` 表示「该活动已通过回调入口」，在未做完整验签时它**不能**证明发送者就是 `from.aadObjectId` 所指向的人，伪造活动可以冒充任意发送者。
- 因此本版按 **experimental** 交付，并且**只应部署在内网、或由反向代理 / API 网关完成完整校验之后**（Azure Bot Service 的 HTTPS 回调经由你自己的代理时，建议在代理层校验 Bot Framework 令牌或将回调限制为 Azure 出口地址）。`scan()` 的 `requirements` 里固定给出 `jwt`（`required: false, ok: false`）提示这一缺口。
- `serviceUrl` 白名单是实际的安全边界：它决定机器人把回复发到哪里；不要在没有校验的情况下把任意域名加入白名单。

## 会话与身份

- `conversation.conversationType === "personal"` → 会话键 `dm:<conversation.id>`；`channel` / `groupChat` → `conv:<conversation.id>`。
- `senderStableId = from.aadObjectId || from.id`，`identityNamespace = bot:<teamsAppId>`，`senderIdentityTrusted = true`，`senderName = from.name`。
- 防回环：`from.role === "bot"` 或 `from.id === activity.recipient.id` 记为 `isSelf`，只写会话上下文、不唤醒 Agent。
- 只处理 `type === "message"` 的活动；`conversationUpdate`、`typing` 等一律回 200 但不入站。
- 正文归一：去掉 `<at>...</at>` 提及标记；`attachments[]` 按 `contentType` 追加 `[image]`（`image/*`）或 `[file]`（其它）；`replyToId` 写入 `repliedMessageId`。

## 外发

- `sendTeamsMessage(endpoint, params)` 先向 `POST https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token` 用 `client_credentials` 换令牌，缓存到 `expires_in - 300` 秒；再 `POST {serviceUrl}/v3/conversations/{conversationId}/activities`，body 为 `{ "type": "message", "text": "..." }`，头为 `Authorization: Bearer <token>`。
- `serviceUrl` 来自最近一条入站活动，按会话缓存（进程内，最多 500 条；运行期与外发是两个 bundle，故缓存挂在 `globalThis` 上）。没有缓存时明确报错，不会猜测地址。
- 缓存是**进程内**的：入站活动由 Gateway 进程接收，若 Manager 进程里的外发要先发消息，必须由调用方通过 `params.serviceUrl` 显式传入（网关内的外发可直接命中缓存）。跨进程持久化不在本版范围。
- 模板变量：`teamsConversationId`、`teamsSessionKey`、`teamsConversationType`、`teamsMessageId`、`teamsSenderId`、`teamsSenderName`、`repliedMessageId`。

### Agent 主动发送（sendVariants）

- 已声明一个发送形态：`payload.type = "teams.text"`（`contractVersion: 1`），operation 为 `sendTeamsTextVariant`，因此 Agent 可以主动往 Teams 发消息或回复。
- 请求形态：`params` 需要 `target`（`private` / `group`）与 `conversationId`；`data` 需要 `{ "text": "..." }`。`readText` 返回完整正文供宿主的长度与风格校验。
- `conversationId` 接受两种写法：Bot Framework 原始会话 ID（`19:...@thread...` / `a:...`），或路由暴露的会话键（`conv:` / `dm:` 前缀）；后者会映射回原始 ID 再调用 `POST {serviceUrl}/v3/conversations/{id}/activities`。
- `serviceUrl` 由 adapter 在每次接受入站活动时写入 `gateway-status.json` 的 `messageAdapters.teams.conversationServiceUrls`（有上限，保留最近 200 条）。variant 先读该映射，读不到再退回进程内缓存；都拿不到时抛出明确错误「缺少该会话的 serviceUrl，请先收到一次该会话的消息」，不会猜测地址。
- 端点配置（App ID / App Password / Tenant ID）来自与 adapter 完全相同的 `config` 读取器（`readTeamsSettings`），不会出现「收消息的机器人和回消息的机器人不是同一个」。
- 必须拿到平台返回的消息 ID 才算成功；没有 ID 时抛错，让宿主按失败处理而不是伪造回执。

## 状态语义

`data/gateway-status.json` 的 `messageAdapters.teams`（并镜像到顶层 `teams`，`httpCallbacks.teams` 提供卡片显示的回调地址）：

- `starting`：进程启动中；
- `running` 且 `connected: true`、`authenticated: false`：回调入口已在监听，尚未收到可接受的活动；
- `ready` 且 `connected/authenticated/egressReady: true`：已接受过带 Bearer 的活动，`serviceUrl` 已缓存，可外发；
- `conversationServiceUrls`：会话 ID → `serviceUrl` 的映射（有上限），供 Agent 主动发送读取；
- `error`：凭据缺失、监听失败或启动失败，`lastError` 给出原因；
- `disabled`：已停止。

## 排障

- 卡片「已启用」为否：`teamsAppId` / `teamsAppPassword` 没填，看 `lastError`。
- 回调 401：请求没有 `Authorization: Bearer`，或反向代理剥掉了该头。
- 回调 403：`activity.serviceUrl` 不在白名单，日志事件 `service_url_rejected` 会记录前缀。
- 回调 404：请求路径与 `teamsWebhookPath` 不一致，或方法不是 `POST`。
- 外发报「No Teams serviceUrl is cached」：该会话还没有任何入站活动；先让用户在 Teams 里发一条消息。
- 适配器日志在 `data/` 下的 adapter 日志中（事件名 `listening` / `inbound_message` / `callback_rejected` / `service_url_rejected` / `missing_config`）。

## 自检

```
npx --no-install tsx --test src/plugins/io.rabiroute.endpoint.teams/src/teams.test.ts
```

单测只覆盖纯函数（凭据校验、正文归一、会话键、serviceUrl 白名单、错误归一、令牌缓存与请求体、去重、记录映射），不联网。
