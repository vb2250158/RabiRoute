# WhatsApp

[中文](README.md)

Connects RabiRoute to the WhatsApp Cloud API (Meta). This package owns its settings card, HTTP callback listener, protocol parsing, sending and runtime lifecycle; the host only provides shared routing, history, configuration projection and listener publication ports.

## Protocol notes

- Inbound: Meta callbacks under `entry[].changes[].value.messages[]` become host `endpoint_message` records. Text uses `text.body`; media and structured messages use placeholders: `[image]`, `[voice]` (audio), `[video]`, `[file]` (document), `[sticker]`, `[location]`. Button and interactive replies use their title or button text. The `statuses` array is only counted.
- Challenge: `GET {path}?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...` returns the challenge as `text/plain`, otherwise 403.
- Signature: `X-Hub-Signature-256: sha256=<hex>` is HMAC-SHA256(App Secret, raw request bytes). Verification uses `timingSafeEqual` from `node:crypto`. With an empty App Secret the check is skipped and runtime status reports `signatureVerified: false`.
- Acknowledgement: after a valid request the listener replies 200 `EVENT_RECEIVED` immediately, then parses, de-duplicates and delivers asynchronously, staying inside Meta's five-second budget.
- Dedupe: platform message ids (`wamid`) are admitted once, capped at 500 in memory; Meta retries callbacks that were not acknowledged, and a repeated `wamid` never enters routing twice.
- Conversation key: `wa:<sender>` for a direct chat, `group:<group_id>` when a group id is present.
- Identity: `senderStableId` is the sender number, the namespace is `phone:<Phone Number ID>`, and the sender is marked trusted. A `message.from` equal to the business number is treated as a self echo and only recorded.
- Outbound: `POST {graphBaseUrl}/{Phone Number ID}/messages` with `Authorization: Bearer <Access Token>` and the fixed `{ messaging_product: "whatsapp", to, type: "text", text: { body } }` envelope.

## Settings

| Field | Meaning |
| --- | --- |
| `whatsappPhoneNumberId` | WhatsApp business phone number id from the Meta app. |
| `whatsappAccessToken` | Permanent access token used for outbound sends. |
| `whatsappVerifyToken` | Callback verification token shared with the Meta app settings. |
| `whatsappAppSecret` | Optional; when set, callbacks must carry a valid signature. |
| `whatsappWebhookPort` | Callback port, `0` auto-assigns; when the field is absent the route `gatewayPort` is used. |
| `whatsappWebhookPath` | Callback path, default `/whatsapp`. |
| `whatsappGraphBaseUrl` | Graph API base url, default `https://graph.facebook.com/v21.0`. |

The same names as environment variables (`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_PORT`, `WHATSAPP_WEBHOOK_PATH`, `WHATSAPP_GRAPH_BASE_URL`, `WHATSAPP_WEBHOOK_HOST`) are read when the route value is empty. Missing credentials never throw: startup writes `status: "error"`, a Chinese message and `lastError`, then returns an empty cleanup function.

## First successful path

1. Prepare the WhatsApp business number and a permanent access token in the Meta app dashboard.
2. Fill Phone Number ID, Access Token and Verify Token in the settings card; add App Secret when signature checks are required.
3. Save and start the route, read the bound callback port, and expose `http://127.0.0.1:<port>/whatsapp` through an HTTPS tunnel.
4. Enter the same URL and Verify Token in Meta, subscribe to the `messages` field; after the challenge the status becomes authenticated.
5. Send a message to the business number and confirm the inbound record, routing result and reply.

## Maturity

`experimental`: the protocol is implemented, but no real Meta credentials have been used for connection, send/receive and diagnostics acceptance yet.

## Agent-initiated sending

The package declares the `sendVariants` entry `whatsapp.text` (`operation: sendWhatsappTextVariant`). An Agent calls the host send interface with `payload.type = "whatsapp.text"`, `params` = `{ "target": "private", "conversationId": "wa:<number>" }` and `data` = `{ "text": "..." }`; the package strips the `wa:` prefix and uses the bare number as the Cloud API `to`. Cloud API text sends can only target numbers, so a `group:<id>` conversation key fails with an explicit error.
