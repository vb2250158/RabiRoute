# Matrix

[中文](README.md)

Connects Matrix rooms. This package owns its settings card, transport, protocol, message handling and runtime lifecycle; the host supplies routing, history, configuration and message-endpoint ports.

## First successful path

1. Prepare a Matrix account and note its homeserver URL (for example `https://matrix.org`) and user ID (for example `@rabi:matrix.org`).
2. Open the Matrix card on the RabiRoute Route page and fill in the homeserver URL and user ID.
3. Fill in an access token. Without one, fill in the password: startup exchanges it through `POST /_matrix/client/v3/login` (`m.login.password`) and keeps the returned token in memory only.
4. After saving, read the status rows: `Enabled`, `Transport connected`, `Authenticated` and `Can send` cover configuration, long polling, token validity and outbound availability.
5. Send a message in a room the account has joined and confirm the Agent receives and replies to it.

## Fields

| Field | Purpose |
| --- | --- |
| `matrixHomeserverUrl` | Homeserver URL; `https://` is added when missing and trailing slashes are removed |
| `matrixUserId` | The signed-in account; used for the identity namespace and self-message filtering |
| `matrixAccessToken` | Preferred credential; a password is used when it is empty |
| `matrixPassword` | Only traded for a token during startup and never persisted |

## Protocol

- Inbound: long polling `GET /_matrix/client/v3/sync?timeout=30000&since={next_batch}` with a Bearer token. The first sync sends `filter={"room":{"timeline":{"limit":20}}}` to bound the history window; later requests follow the server cursor.
- Outbound: `PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}` with `{ "msgtype": "m.text", "body": ... }`. The `txnId` looks like `rabi-<timestamp>-<random>`; a retry of the same message reuses that id so the homeserver deduplicates it.
- Normalization: only `m.room.message` is handled. `m.text` keeps its body; `m.image`, `m.file`, `m.audio` and `m.video` become `[image]`, `[file]`, `[voice]` and `[video]`; `m.emote` becomes `* body`. The reply reference comes from `content["m.relates_to"].m.in_reply_to.event_id`.
- Conversation key: `room:<roomId>`. A Matrix direct message is still a room, so it needs no separate key.
- Own messages: an event whose `sender` matches the signed-in account is marked `isSelf` and recorded as conversation context without waking an Agent.

## Agent-initiated sending

The package declares one send shape, `matrix.text` (`operation: sendMatrixTextVariant`), so an Agent can start a message in a given room or answer a Matrix conversation. It needs the exact conversation id (a room id such as `!xxx:server` or `#xxx:server`) plus `text`; the endpoint configuration comes from the same `config` source as inbound sync, so a reply never leaves from a different account. Without this declaration the Agent could receive messages but never answer them.

## Known limits

- Plaintext rooms only. End-to-end encryption (`m.room.encrypted`) is not decrypted, so those events are ignored and encrypted rooms are currently unusable.
- Text only. Media sending is not implemented.
- Room invitations are not accepted automatically; join the room in a Matrix client first.
- Maturity is `experimental`: the protocol is complete, but no real homeserver credential has been verified end to end.
