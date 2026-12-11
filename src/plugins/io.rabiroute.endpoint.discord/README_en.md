# Discord

[中文](README.md)

Connects Discord guild channels and direct messages. This package owns its settings card, Gateway entry, protocol implementation, message normalization and runtime lifecycle; the host supplies routing, message history, forwarding and configuration ports.

Maturity: `experimental`. The protocol follows Discord Gateway v10 and REST v10, but no real bot credentials have been used for a send/receive acceptance run.

## First successful path

1. Create an application in the Discord developer portal, add a Bot, and copy the **Bot Token** and **Application ID**.
2. Enable **MESSAGE CONTENT INTENT** on the Bot page; without it message text arrives empty.
3. Fill the token and application ID in "Routes → Message endpoints → Discord". Leave the API base empty to use `https://discord.com/api/v10`.
4. After saving, the Gateway resolves `GET /gateway/bot`, connects, and the card shows "Authenticated" once `READY` arrives.
5. Invite the bot to a server (or DM it) and send a message; an `inbound_message` log line means the link works.

## Settings

| Field | Meaning |
| --- | --- |
| `discordBotToken` | Bot token shared by REST and Gateway; never written to logs |
| `discordApplicationId` | Application ID; sender identity namespace becomes `bot:<Application ID>` |
| `discordApiBaseUrl` | REST base URL, defaults to `https://discord.com/api/v10` |

## Protocol notes

- **Inbound**: Gateway WebSocket. `HELLO` starts the heartbeat (`{op:1,d:seq}` per tick, `op 11` acknowledges), `READY` records `session_id` and `resume_gateway_url`, and `MESSAGE_CREATE` becomes an `endpoint_message` record.
- **Reconnect**: exponential backoff starting at 1s capped at 30s. `RESUME` (op 6) when a session exists, otherwise `IDENTIFY` (op 2, `intents: 33281`). A missing heartbeat ACK closes the socket as a zombie connection. Close codes 4004/4010-4014 are treated as unrecoverable; 4007/4009 drop the session and identify again.
- **Outbound**: `POST /channels/{channel_id}/messages` with `Authorization: Bot <token>` and `allowed_mentions: { parse: [] }`, so agent text cannot ping `@everyone`.
- **Conversation keys**: guild messages use `guild:<guild_id>#<channel_id>`, DMs use `dm:<channel_id>`.
- **Identity**: `senderStableId = author.id`, `identityNamespace = bot:<Application ID>`, `senderIdentityTrusted = true`, `senderName = global_name || username`.
- **Loop protection**: `author.bot === true` is recorded as `isSelf` without waking an Agent, and `message.id` is deduplicated with a 500-entry memory cap.
- **Placeholders**: `attachments[]` map by `content_type` to `[image]` / `[video]` / `[file]` (audio counts as a file); `sticker_items` map to `[sticker]`; replies read `message_reference.message_id`.

## Known limits

- No shard support beyond counting `shard_count` in the Gateway log; single-bot deployments do not shard.
- Attachments are described from platform metadata only; nothing is downloaded or re-uploaded.
- Slash command registration and message edit/delete events are not implemented.

## Agent-initiated sending

This endpoint declares one minimal text variant, `discord.text` (operation `sendDiscordTextVariant`):

- `params`: `target` (`private` / `group`) and `conversationId` (the Discord channel ID).
- `data`: `text` holds the plain-text body; `readText` returns the complete text for the host's length and style checks.
- Credentials come from the same `discordBotToken` / `discordApiBaseUrl` configuration the Gateway entry reads.
