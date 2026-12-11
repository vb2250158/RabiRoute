# DingTalk message endpoint (RabiRoute)

English | [简体中文](README.md)

Connect DingTalk to RabiRoute: receive bot direct and group messages over the Stream long connection, route them to an agent, and send replies back when needed.

Maturity: `experimental`. The protocol follows DingTalk's published APIs, but this delivery has not been exercised against a real enterprise tenant.

## Configuration

Set these on the "DingTalk" card under Settings → Message endpoints. They live in the Route definition:

| Field | Purpose | Required |
| --- | --- | --- |
| `dingtalkClientId` | AppKey of the DingTalk app | for inbound |
| `dingtalkClientSecret` | AppSecret of the same app | for inbound |
| `dingtalkRobotCode` | Robot code used by the direct-message send API | for robot egress |
| `dingtalkWebhookUrl` | Full group custom-robot webhook URL | optional |
| `dingtalkApiBaseUrl` | Open API base; defaults to `https://api.dingtalk.com` | optional |

Inbound uses AppKey/AppSecret to open the Stream connection. Egress prefers the group webhook and falls back to the robot direct-message API.

## Inbound

1. `POST {dingtalkApiBaseUrl}/v1.0/gateway/connections/open` with `clientId`/`clientSecret` headers, subscribing to the `CALLBACK` topic `/v1.0/im/bot/messages/get`. The response carries `{ endpoint, ticket }`.
2. Connect to `{endpoint}?ticket={encodeURIComponent(ticket)}`. DingTalk's WebSocket handshake needs custom request headers, which Node's global `WebSocket` cannot set, so this package reuses the repository's `ws`.
3. Frames:
   - `SYSTEM` + `topic=ping` → reply `{code:200, headers:{messageId, topic:"ping"}, message:"OK", data:"{}"}`;
   - `CALLBACK` → handle the message, then reply `{code:200, headers:{messageId, contentType:"application/json"}, message:"OK", data:"{}"}`;
   - `SYSTEM` + `topic=disconnect` → no ack, reconnect instead.
   - `headers.messageId` must be echoed verbatim.

Ack timing: the ack is written once the synchronous part of the frame (dedupe, field extraction, log, status, dispatch start) finishes, while agent delivery continues in the background. A slow agent therefore cannot trigger platform retries; the trade-off is that a crash right after the ack loses that one message.

Normalization:

- `text` → `data.text.content`
- `richText` → concatenated `data.content.richText[].text`, image-only fragments become `[image]`
- `picture`/`file`/`audio`/`video` → `[image]`/`[file]`/`[voice]`/`[video]`
- anything else → empty body, recorded as `[<msgtype>]`

Conversation key: `conversationType === "2"` (group) yields `group:<conversationId>`; `"1"` (direct) yields `dm:<senderStaffId>`, falling back to `senderId`.

Identity: `senderStableId = senderStaffId || senderId`, `identityNamespace = bot:<dingtalkClientId>`, `senderIdentityTrusted = true`, `senderName = senderNick`.

Loop protection: `isSelf: true` when the sender is the bot itself (`dingtalkClientId`, `dingtalkRobotCode`, or the frame's `chatbotUserId`). DingTalk stamps the receiving bot's own `robotCode` on every bot callback, so "same robotCode" is only treated as an echo when the frame carries no human sender fields; otherwise every real user message would be dropped.

Dedupe: by `data.msgId`, an in-memory map capped at 500 entries that evicts the oldest.

## Egress

With `dingtalkWebhookUrl`:

```
POST <webhookUrl>
{"msgtype":"text","text":{"content":"..."}}
```

Otherwise the robot direct-message API:

1. `POST /v1.0/oauth2/accessToken` with `{ appKey, appSecret }`; the token is cached until five minutes before expiry.
2. `POST /v1.0/robot/oToMessages/batchSend` with header `x-acs-dingtalk-access-token` and body
   `{ robotCode, userIds:[userId], msgKey:"sampleText", msgParam: JSON.stringify({ content }) }`.

`msgParam` is a JSON **string**; DingTalk parses it again. A non-empty `invalidStaffIdList` is reported as a failure rather than silently dropping the message.

A group custom robot replies only with `{"errcode":0,"errmsg":"ok"}`, so no platform message ID exists; the robot API usually returns `processQueryKey`. When an ID is missing this package generates a local `dingtalk-webhook-*` / `dingtalk-robot-*` delivery ID so the receipt chain still has a reference (it is not a platform-queryable ID).

## Agent-initiated sends (sendVariants)

The egress service declares `sendVariants: [egress.dingtalkTextVariant]`, so an agent can both start a DingTalk message and reply to one:

- `payload.type`: `dingtalk.text`
- `operation`: `sendDingtalkTextVariant` (same name as the egress export)
- Params: `target` (`private` / `group`), `conversationId` (required), `userId` (optional)
- Data: `text` (required)

`readText` returns the complete outgoing text for the host's length and style policy. Delivery reuses the egress rules: a configured `dingtalkWebhookUrl` posts straight to the group webhook, otherwise `dingtalkRobotCode` plus `params.userId` goes through `oToMessages/batchSend`. Missing `conversationId` / `text`, or a send result without `messageId`, fails loudly instead of reporting success.

## Runtime status

`<dataDir>/gateway-status.json` carries both `messageAdapters.dingtalk` and a top-level `dingtalk` entry:

- `starting`: the Stream connection is being opened
- `ready` + `connected` + `authenticated`: handshake succeeded and the ticket is live
- `error`: missing credentials or a failed connection; `lastError` holds the reason
- `disabled`: the endpoint stopped

Endpoint logs go to `<dataDir>/dingtalk-adapter.log.jsonl`. AppSecret, tickets and access tokens are never logged.

## Known limitations

- No end-to-end run against a real tenant, so this is not `verified`.
- The host's `src/config.ts` only declares built-in endpoint fields; this package declares its fields in `route-config.json` and reads the runtime projection by key. `GatewayDefinition` does not type these five fields yet, so both the card and the adapter access them as string keys. Adding them to the host type removes that workaround.
- The host's `src/outbox.ts` binds reply delivery only for built-in endpoints; this package declares agent-initiated sending (`dingtalk.text`) through `sendVariants`, but routing it into automatic replies remains host-owned.
- Group replies currently need `dingtalkWebhookUrl`; the robot API delivers by `userId`, so the caller must supply the recipient.

## Self-check

```
npx --no-install tsx --test src/plugins/io.rabiroute.endpoint.dingtalk/src/dingtalk.test.ts
```
