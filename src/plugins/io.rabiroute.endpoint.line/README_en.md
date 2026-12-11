# LINE

[中文](README.md)

Connects RabiRoute to the LINE Messaging API. This package owns its settings card, HTTP callback listener, protocol parsing, sending and runtime lifecycle; the host only provides shared routing, history, configuration projection and listener publication ports.

## Protocol notes

- Inbound: only `events[]` entries with `type === "message"` become host `endpoint_message` records. Text uses `message.text`; media and structured messages use placeholders: `[image]`, `[voice]` (audio), `[video]`, `[file]` (file messages include `fileName`), `[sticker]`, `[location]` (with `title`/`address` when present). `follow`, `unfollow`, `postback`, `unsend` and other events are only counted.
- Signature: `X-Line-Signature` is `base64(HMAC-SHA256(Channel Secret, raw request bytes))`. The value is first filtered by its fixed shape (43 base64 characters plus `=`) and then compared in constant time with `timingSafeEqual` from `node:crypto`. Channel Secret is mandatory, so there is no skip-verification branch; a mismatch returns 403.
- Acknowledgement: after a valid signature the listener replies 200 with an empty body immediately, then parses, de-duplicates and delivers asynchronously, because LINE retries webhooks that are not acknowledged.
- Dedupe: platform `message.id` values are admitted once, capped at 500 in memory with oldest-first eviction.
- Conversation key: `dm:<userId>` for `source.type = "user"`, `group:<groupId>` for `group`, `room:<roomId>` for `room`. In groups and rooms, `source.userId` still identifies the real sender.
- Identity: `senderStableId` is `source.userId`, the namespace is `bot:<bot userId>`. `replyToken` is a one-time credential, kept only inside the per-message `raw` for troubleshooting. LINE webhooks carry no display name and reading one requires the profile API, which this package does not call; `senderName` falls back to the stable id.
- Loop protection: with `lineBotUserId` configured, a `source.userId` equal to it is marked `isSelf` and only recorded, never waking an Agent. When it is empty, self echoes cannot be recognised (LINE does not deliver the bot's own outgoing messages as webhook events, so normal traffic is unaffected).
- Outbound: `POST {apiBaseUrl}/v2/bot/message/push` with `Authorization: Bearer <Channel Access Token>` and the fixed `{ to, messages: [{ type: "text", text }] }` envelope.

## Settings

| Field | Meaning |
| --- | --- |
| `lineChannelAccessToken` | Long-lived access token of the Messaging API channel, used for outbound sends. |
| `lineChannelSecret` | Channel secret used to verify `X-Line-Signature`; required. |
| `lineBotUserId` | Optional bot user id; when set, self echoes are recognised. |
| `lineWebhookPort` | Callback port, `0` auto-assigns; when the field is absent the route `gatewayPort` is used. |
| `lineWebhookPath` | Callback path, default `/line`. |
| `lineApiBaseUrl` | Messaging API base url, default `https://api.line.me`. |

The same names as environment variables (`LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET`, `LINE_BOT_USER_ID`, `LINE_WEBHOOK_PORT`, `LINE_WEBHOOK_PATH`, `LINE_API_BASE_URL`, `LINE_WEBHOOK_HOST`) are read when the route value is empty. Missing credentials never throw: startup writes `status: "error"`, a Chinese message and `lastError`, then returns an empty cleanup function.

## First successful path

1. Create a Messaging API channel in the LINE Developers console, then note the Channel Access Token, Channel Secret and the bot user id.
2. Fill Access Token and Channel Secret in the settings card; add the bot user id when available.
3. Save and start the route, read the bound callback port, and expose `http://127.0.0.1:<port>/line` through an HTTPS tunnel.
4. Point the Webhook URL at that address in the LINE console and use "Verify" to get a successful receipt; make sure "Use webhook" is enabled.
5. Send a message to the bot or to a joined group and confirm the inbound record, routing result and reply.

## Message id tradeoff

A successful LINE push returns `{}` without a message id. To satisfy the host contract that requires a `messageId`, this package generates `line-<uuid>` as the delivery id and sets `generatedMessageId: true` when the platform returns none. That value proves one successful delivery; it cannot be used to look the message up on LINE. If a self-hosted gateway returns `messageId` or `id` in the response body, the platform value wins.

## Maturity

`experimental`: the protocol is implemented, but no real LINE channel has been used for connection, send/receive and diagnostics acceptance yet.

## Agent-initiated sending

The package declares the `sendVariants` entry `line.text` (`operation: sendLineTextVariant`). An Agent calls the host send interface with `payload.type = "line.text"`, `params` = `{ "target": "private", "conversationId": "dm:<userId>" }` (`group:<groupId>` for groups, `room:<roomId>` for rooms, with `target` set to `private` or `group`), and `data` = `{ "text": "..." }`. The package strips the local session prefix and uses the bare id as the push `to`; the returned `messageId` follows the tradeoff above.
