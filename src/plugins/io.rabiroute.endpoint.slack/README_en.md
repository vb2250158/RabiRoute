# Slack

[中文](README.md)

Connects Slack workspace channels and direct messages. This package owns the settings card, entry, protocol, message handling, and runtime lifecycle. The host provides only generic ports: routing, history, configuration, and API listeners.

## Prerequisites

Two credentials from your Slack app:

- **Bot Token** (`xoxb-`): used for `chat.postMessage`. Needs send scopes such as `chat:write`.
- **App-Level Token** (`xapp-`): used for Socket Mode. Needs `connections:write`.

Enable Socket Mode and subscribe to message events (`message.channels`, `message.im`, plus `message.groups` if you need private channels). Socket Mode connects outward from this computer, so no public callback URL is required.

## Inbound

Inbound uses Socket Mode: `apps.connections.open` with the app-level token returns a one-time WSS URL, then the adapter connects to it. The connection counts as ready only after the `hello` frame. Each `events_api` envelope is acknowledged with `{ envelope_id, payload: {} }` before the payload is handled, so Slack does not redeliver after its 3-second window. A `disconnect` frame (`warning` or `refresh_requested`) drops the old connection, fetches a fresh URL, and reconnects.

Only ordinary user messages are admitted: `event.type` is `message`, with no `bot_id` and no `subtype`. Bot messages and system events carrying a `subtype` are dropped. The body is `event.text`; attachments map to `[image]` or `[file]` placeholders by MIME type. A reply reference exists only when `event.thread_ts` differs from `event.ts`.

## Conversations and identity

Conversation keys separate direct messages (`channel_type` is `im`) as `dm:<channel>` from everything else as `channel:<channel>`; threaded messages append `#<thread_ts>` so thread context does not blend into the main channel. The identity namespace is `workspace:<team_id>`, the stable sender ID is Slack's `event.user`, and the sender identity is marked trusted.

## Outbound

Outbound uses `chat.postMessage` with a Bearer bot token and body `{ channel, text }`, adding `thread_ts` for threaded replies. Slack reports business failures with HTTP 200 and `ok:false`, so any response without `ok: true` is treated as a failure carrying the platform `error` text.

## Fields

| Field | Meaning |
| --- | --- |
| `slackBotToken` | Bot Token (`xoxb-`) for sending |
| `slackAppToken` | App-Level Token (`xapp-`) for Socket Mode |
| `slackApiBaseUrl` | Web API base URL, default `https://slack.com/api` |

If either token is missing, the endpoint writes a Chinese `status: "error"` entry and stops without throwing, leaving other endpoints on the same Gateway running.

## Lifecycle

On an upgrade the old version stops accepting new messages, closes its Socket Mode connection, and waits for already-received messages to finish direct routing or reach the host's message grouping queue. The new version then connects on the same Gateway. Startup failure reuses the same cleanup; a successful cleanup allows an in-place retry.

## Maturity

`experimental`: the protocol is implemented with unit tests for the pure functions and the connection ordering, but it has not yet been verified against a real Slack credential.
