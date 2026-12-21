# Telegram

[中文](README.md)

Connects a Telegram bot through the Bot API. This package owns the settings card, the Gateway entry, the protocol slice, message handling, and the runtime lifecycle; the host only supplies routing, history, configuration, and egress ports.

Maturity: `experimental`. The protocol is implemented and covered by offline unit tests, but it has not been verified against a real bot token yet.

## First connection

1. Open `@BotFather` in Telegram, run `/newbot`, and copy the `<bot id>:<token>` token.
2. Open the Telegram card on the RabiRoute route page and paste the token into "Telegram bot token".
3. The API base URL defaults to `https://api.telegram.org`; change it only for a self-hosted Bot API gateway.
4. The long-poll timeout defaults to 30 seconds; the accepted range is 1–50.
5. Save the route and enable this endpoint.

Long polling requires the bot to have no webhook configured. When a webhook is set, Telegram rejects `getUpdates` with a 409 and the card shows that code plus the platform message.

## How it runs

- Inbound: Bot API `getUpdates` long polling. The adapter keeps `offset = highest update_id + 1` and advances it right after each batch. Stopping aborts the in-flight request through `AbortController`, so no request is sent after shutdown.
- Outbound: `POST {api base url}/bot{token}/sendMessage` with a body containing only `chat_id`, `text`, and an optional `parse_mode`.
- Startup validates the token with `getMe` and then reports `ready`. Temporary network failures during startup or long polling retry after one second. Startup stays `running` while waiting. Stopping the endpoint cancels the retry. Configuration errors 401/404/409 stop retries and set the state to `error`.
- Runtime status is written to `<dataDir>/gateway-status.json` under `messageAdapters.telegram` (and the legacy top-level `telegram`).

## Message normalization

| Platform content | Normalized text |
| --- | --- |
| `message.text` | Text as-is |
| `message.caption` | Caption as-is; kept with the placeholder when media is present |
| `photo` (largest size) | `[image]` |
| `document` | `[file]` |
| `voice`, `audio` | `[voice]` |
| `video` | `[video]` |
| `sticker` | `[sticker]` |
| `location` | `[location]` |

Reply references come from `message.reply_to_message.message_id`. Only new-message updates are handled; edits and other update kinds stay out of the message stream.

## Conversations and identity

- Conversation keys: private chats use `private:<chat.id>`, groups and supergroups use `group:<chat.id>`.
- Sender: `senderStableId = String(from.id)` with `senderIdentityTrusted = true`.
- Identity namespace: `bot:<bot username>`, falling back to `instance:<instance id>`. The token prefix is never used so secrets cannot leak into history or identity records.
- Loop protection: messages with `from.is_bot === true` or `from.id` equal to the bot's own id are marked `isSelf`; they are recorded as conversation evidence and do not wake an Agent.
- Deduplication: keyed by `update_id:message_id` in a 500-entry in-memory table that drops the oldest key first; it is process-local.

## Agent-initiated sending

- Send variant `telegram.text` with operation `sendTelegramTextVariant`, declared through `sendVariants` on the egress service. Without it an Agent can neither send a message nor reply on Telegram.
- Parameters: `target` is `private` or `group`, and `conversationId` is the exact chat ID (negative for groups). The data payload is just `text`.
- Endpoint settings come from the same reader as the inbound adapter, so the token and API base URL never exist twice.
- Returns `{ messageId, conversationKey }`; it fails instead of faking success when the platform returns no message ID.

## Limitations

- Media sending, reply parameters, and formatting fallback are not implemented; `parse_mode` must be supplied explicitly by the caller.
- Neither `offset` nor the dedupe table is persisted, so Telegram may replay recently unconfirmed updates after a restart.
- Webhook mode is not implemented; only long polling.
