# Mattermost

[中文](README.md)

Connects a Mattermost team server. This package owns the settings card, the input endpoint, the protocol, message handling and the runtime lifecycle. The host only provides generic ports: routing, history and configuration.

## Setup

1. Create a bot account or a personal access token on the Mattermost server. The token needs permission to create posts.
2. Fill in the server URL and the bot token in the message endpoint card. The team ID is optional and only scopes the identity namespace.
3. The server URL accepts `https://mattermost.example.com`, `mattermost.example.com:8065` or a sub-path such as `https://example.com/mattermost`. Trailing slashes, `ws://` prefixes and a repeated `/api/v4` are normalized.

## Protocol notes

- Inbound: `wss://<server>/api/v4/websocket`. The first frame after connecting is `authentication_challenge` (`seq: 1`, `data.token` = bot token). The endpoint is authenticated when the server replies `{"status":"OK","seq_reply":1}`. The global WebSocket cannot set custom headers, so the token travels in that frame only.
- Outbound: `POST /api/v4/posts` with `Authorization: Bearer <token>` and the body `{ "channel_id", "message" }`. A threaded reply additionally carries `root_id`.
- Text: `post.message` is kept as Markdown. When `metadata.files` (or `file_ids`) is not empty, a `[file]` placeholder is appended. `system_*` events are dropped.
- Conversation key: `channel:<channelId>` for channel messages, plus `#<rootId>` when `post.root_id` is set, so two threads never share a conversation.
- Identity: `senderStableId` is `post.user_id`, the identity namespace is `team:<teamId>` (the server host when no team ID is configured), and `senderIdentityTrusted` is `true`.
- Loop prevention: the sender username equals the bot username, or `post.user_id` equals the `GET /api/v4/users/me` id. Self messages are recorded without waking an Agent.
- Deduplication: by `post.id`, with an in-memory window of 500 entries.
- The socket reconnects with a backoff capped at 30 seconds and re-sends the authentication frame.

## Agent-initiated sending

This package declares one send variant, `mattermost.text` (operation `sendMattermostTextVariant`), so an Agent can start a conversation or reply on Mattermost. `paramsSchema.conversationId` is the Mattermost `channel_id`; when the adapter's thread conversation key (`channel:<channelId>#<rootId>`) is passed instead, it is split back into channel and thread root, and `rootId` can be supplied explicitly. Plain text is sent through `POST /api/v4/posts` using the same Route configuration as the inbound adapter.

## Maturity

The protocol is complete, but it has not been accepted against a real Mattermost server yet, so `ownMessageEndpointScan` reports `experimental`.
