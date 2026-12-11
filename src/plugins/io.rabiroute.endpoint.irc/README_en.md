# IRC

[简体中文](README.md)

Connect to channels and private messages on an IRC server. This package owns the settings card, Gateway entry, protocol, message handling, and runtime lifecycle; the host only provides routing, history, config, and the egress port.

Maturity: `experimental`. The protocol is fully implemented and covered by offline unit tests, but it has not been verified against a real IRC server and account.

## First setup

1. Open the IRC card on the RabiRoute routes page and fill in **Server host**, for example `irc.example.org`.
2. **Port** defaults to `6667`; after enabling **Use TLS**, set it to `6697` if needed (toggling TLS follows the other default while the port still equals the current one).
3. Fill in **Nickname** — this is the bot's visible name in channels.
4. **Channels** is comma separated, for example `#rabi,#general`; only targets starting with `#` or `&` are kept, other values are ignored.
5. Fill in **Server password** when the server requires one, and **NickServ password** when nickname protection is enabled.
6. Save and enable the endpoint.

## How it runs

- Transport: plain `node:net`, or `node:tls` when `ircTls` is true. No WebSocket, and no "skip certificate verification" switch — that would turn a man-in-the-middle risk into a default.
- Connection flow: `PASS` (only when a server password is set) → `NICK` → `USER <nick> 0 * :RabiRoute` → answer server `PING` with `PONG` → on `001`, `JOIN` each channel and send `PRIVMSG NickServ :IDENTIFY ...` when a NickServ password is configured.
- Keepalive: a `PING` anywhere in the stream is answered immediately with `PONG :<token>`, otherwise the server drops the connection on timeout.
- Reconnects 3 seconds after a disconnect; the partial line buffer is cleared so leftovers cannot leak into the first line after reconnecting.
- Runtime status is written to `messageAdapters.irc` in `<dataDir>/gateway-status.json` (plus a top-level `irc`), moving through `starting` → transport `connected` → registered `authenticated` + `ready` → `disabled` on stop.

## Message normalization

| Platform content | Normalized text |
| --- | --- |
| `PRIVMSG <target> :text` | original text |
| CTCP `\x01ACTION text\x01` | `* <nick> text` |
| CTCP `VERSION` / `TIME` / `PING` and other queries | not part of the message stream |
| `NOTICE` | not part of the message stream, adapter log only |
| empty body | dropped |

IRCv3 `@tags` prefixes are discarded; `PING` is answered correctly wherever it appears.

## Conversations and identity

- Conversation keys: channels use `channel:#channel` (same for `&local` channels), private messages use `dm:<peer nick>`.
- Sender: `senderStableId = nick`, `senderIdentityTrusted = true`.
- Identity namespace: `server:<host>:<port>`, never containing credentials.
- Loop protection: a nick equal to this endpoint's `ircNick` (case-insensitive) is marked `isSelf` and only recorded, never forwarded to an Agent.
- Deduplication: IRC has no message IDs, so the first 16 hex characters of `sha256(time|target|nick|text)` are used as the message identifier; the in-memory table holds 500 entries and evicts the oldest.

## Agent-initiated sending

- Send variant `irc.text`, operation `sendIrcTextVariant`, declared through `sendVariants` on the egress service. Without it an Agent can neither start a conversation nor reply on IRC.
- Parameters: `target` is `private` or `group`, `conversationId` is the conversation key produced by inbound normalization (`channel:#rabi` or `dm:alice`); the data only carries `text`.
- The endpoint config is read from the same place as the inbound adapter, so server, nick, and passwords never exist twice.
- Returns `{ messageId, conversationKey }`. IRC has no server-side message ID: this `messageId` is a local identifier derived from the sent content and means "the command was written to the connection", not that the server confirmed delivery.

## Outbound connection and nick conflicts

A single IRC nick cannot hold two connections at once. Within the same Node process the outbound path reuses the inbound connection the adapter already registered (the table hangs off `globalThis`, so the gateway and manager build outputs see the same connection); only when no inbound connection exists does it open its own and `JOIN` channels after `001`.

If gateway and manager run in separate processes, each opens a connection with the same nick and the server usually drops one of them (433 or a plain disconnect). In that case share the process, or give one side a different nick.

## Long outbound text

Each line is split on a UTF-8 byte budget, `400` bytes by default (the IRC line limit is 512 bytes, leaving room for the `PRIVMSG <target> :` prefix and CRLF), never splitting a multi-byte character; newlines are used as the first split boundary.

## Limitations

- Text only: `DCC` files, images, and voice are neither parsed nor sent.
- No SASL authentication; only the classic `PASS` server password and NickServ `IDENTIFY`.
- Channel membership is not tracked, invites are not answered, and queries such as `WHOIS` are not performed.
- Deduplication is second-granular: the same sender repeating the same line in the same target within one second is treated as a duplicate and dropped.
- The deduplication table is not persisted, so a message the server resends after a process restart is admitted again.
