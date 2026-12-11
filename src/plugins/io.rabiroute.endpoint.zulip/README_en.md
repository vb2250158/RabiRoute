# Zulip

[中文](README.md)

Connects Zulip team chat. This package owns its settings card, transport, protocol, message handling and runtime lifecycle; the host supplies routing, history, configuration and message-endpoint ports.

## First successful path

1. In Zulip, open Settings → Bots and add a Generic bot (or reuse an existing one). Note its **bot email**, **API key** and the site URL (for example `https://chat.example.com`).
2. Subscribe the bot to the channels it should receive. Zulip only pushes events for channels the bot follows.
3. Open the Zulip card on the RabiRoute Route page and fill in the site URL, bot email, API key and default topic (`RabiRoute` by default).
4. After saving, read the status rows: `Enabled`, `Transport connected`, `Authenticated` and `Can send` cover configuration, the event queue, credential validity and outbound availability.
5. Send a message in a subscribed channel or a direct message and confirm the Agent receives and replies to it.

## Fields

| Field | Purpose |
| --- | --- |
| `zulipSiteUrl` | Site URL; `https://` is added when missing, trailing slashes are removed, and a pasted `/api/v1` suffix is dropped |
| `zulipBotEmail` | Bot email used as the HTTP Basic user name |
| `zulipApiKey` | Bot API key used as the HTTP Basic password; redacted in logs and status |
| `zulipDefaultTopic` | Default topic for channel messages, `RabiRoute` by default |

## Protocol

- Authentication: HTTP Basic `base64(bot_email:api_key)`; inbound polling and outbound sends share the same credential.
- Inbound: `POST /api/v1/register` with the JSON body `{"event_types":["message"]}` returns `queue_id`, `last_event_id` and the bot's own `user_id`. The adapter then long-polls `GET /api/v1/events?queue_id=...&last_event_id=...` (no `dont_block`) and advances `last_event_id` every round.
- Failure handling: `result !== "success"` is a failure. An expired queue (`BAD_EVENT_QUEUE_ID` or HTTP 400) rebuilds the queue immediately; three consecutive transport failures also rebuild it; 401/404 and an invalid API key are treated as non-recoverable and leave the adapter in `error` until the configuration changes.
- Normalization: only `type === "message"` events are handled, and messages whose `sender_email` equals the bot email are dropped so a reply never triggers itself. Content loses its Zulip Markdown: `**bold**`, `*italic*`, backticks and code fences are stripped, `@**Name**`/`@_**Name**_` become `@Name`, and `[file](/user_uploads/...)` becomes `[image]`/`[file]`/`[video]`/`[voice]` by extension. Empty content is recorded as `[消息]`.
- Conversation keys: channels use `stream:<stream_id>` (falling back to the channel name), direct messages use `dm:<sorted recipient user ids>`. The bot itself is excluded; a note-to-self message falls back to every recipient so the key stays non-empty.
- Identity: `senderStableId` is `sender_id` (falling back to `sender_email`), `senderName` is `sender_full_name`, `identityNamespace` is `realm:<site host>` and `senderIdentityTrusted` is `true`.
- Deduplication: by `message.id`, bounded to 500 entries, dropping the oldest key past the cap.
- Outbound: `POST /api/v1/messages` as `application/x-www-form-urlencoded`. Channel messages send `type=stream&to=<channel>&topic=<topic>&content=<text>`; direct messages send `type=direct&to=<user id>` (a group direct message is written as a JSON array).
- Status: written to `messageAdapters.zulip` in `<dataDir>/gateway-status.json`, plus the legacy top-level `zulip` field.

## Agent-initiated sending

The package declares one send shape, `zulip.text` (`operation: sendZulipTextVariant`), so an Agent can start a channel or direct message or answer a Zulip conversation. It needs `target` (`private`/`group`) and the exact `conversationId` (the conversation key above), plus `text` in the data payload. The endpoint configuration comes from the same `config` source as inbound polling, so a reply never leaves from a different account or site. Without this declaration the Agent could receive messages but never answer them.

## Known limits

- Text only. Media sending is not implemented.
- Channel sends put the identifier from the conversation key straight into `to`. With `stream:<stream_id>` that is a numeric ID, and whether the server accepts a channel ID (rather than only a channel name) depends on the Zulip version; the exact version boundary was not verified here. Zulip reports failures such as `STREAM_DOES_NOT_EXIST`.
- Zulip has no per-message reply reference; the topic is the thread, so records leave `repliedMessageId` unset.
- Only channels the bot follows deliver events; subscribe the bot in Zulip first.
- Long polling relies on the server's own response cycle; there is no extra client-side timeout watchdog. Stopping aborts the in-flight request through the adapter's `AbortController`.
- Maturity is `experimental`: the protocol is complete, but no real Zulip site credential has been verified end to end.

## Tests

```bash
cd <repo>
npx --no-install tsx --test src/plugins/io.rabiroute.endpoint.zulip/src/zulip.test.ts
```

The tests cover pure functions and an injected fake transport only; nothing reaches the network.
