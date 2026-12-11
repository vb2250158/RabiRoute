# Signal

[中文](README.md)

Connects Signal direct messages and groups. This package owns its settings card, transport, protocol, message handling and runtime lifecycle; the host supplies routing, history, configuration and message-endpoint ports.

## First successful path

1. Start the signal-cli REST API (signal-cli-rest-api) and register or link the phone number to that instance (`signal-cli -a +number register`, `verify`, or link an existing device).
2. Confirm the API is reachable: container setups commonly map `8080`, which is the default `http://127.0.0.1:8080`.
3. Open the Signal card on the RabiRoute Route page and fill in the service URL and the phone number in E.164 form (with `+`).
4. After saving, read the status rows: `Enabled`, `Transport connected`, `Authenticated` and `Can send` cover saved configuration, long polling, the instance accepting the number, and outbound availability.
5. Send a message to that number from another phone and confirm the Agent receives and replies to it.
6. signal-cli must stay running. This plugin only connects to it; it never starts or supervises that process.

## Fields

| Field | Purpose |
| --- | --- |
| `signalBaseUrl` | signal-cli REST API URL, default `http://127.0.0.1:8080`; a bare `host:port` gets `http://` and trailing slashes are removed |
| `signalNumber` | The E.164 number registered to that signal-cli instance; used for receiving, the identity namespace and self-message filtering |

## Protocol

- Inbound: long polling `GET {signalBaseUrl}/v1/receive/{signalNumber}?timeout=30`. Each response is a batch of `[{ "envelope": ... }]`, and the next poll starts as soon as the batch is handled. Stopping aborts the in-flight request through an `AbortController`; the loop exits on an `active` flag, so no request is issued after stop.
- Normalization: only `envelope.dataMessage` counts as a message, and `dataMessage.message` is the body. `attachments[].contentType` becomes a placeholder: `image/*` → `[image]`, `video/*` → `[video]`, `audio/*` → `[voice]`, anything else → `[file]`. Body and placeholder combine as "body [image]".
- Reply reference: `dataMessage.quote.id` (Signal uses the quoted message timestamp as its id) is stored as `repliedMessageId`.
- Conversation key: `group:<groupId>` for groups, `dm:<envelope.source>` for direct messages.
- Identity: `senderStableId` comes from `envelope.source` (E.164), `identityNamespace` is `number:<signalNumber>`, `senderName` comes from `envelope.sourceName`, and `senderIdentityTrusted` is set so identities never bleed across accounts.
- Loop protection: a message whose `envelope.source` or `envelope.sourceNumber` equals the configured number is marked `isSelf` and only recorded as conversation context; no Agent is woken.
- Deduplication: the key is `envelope.timestamp` plus the sender, bounded to 500 entries with the oldest evicted.
- Outbound: `POST {signalBaseUrl}/v2/send` with `{ "message": text, "number": ownNumber, "recipients": [recipient] }`. A direct recipient is an E.164 number; a group recipient must be written as `group.<groupId>`. The returned `timestamp` is used as the message id.

## Agent-initiated sending

The package declares one send shape, `signal.text` (`operation: sendSignalTextVariant`), so an Agent can start a message in a given conversation or answer a Signal conversation. It needs the exact conversation id (`dm:+number` for a direct chat, `group:<groupId>` for a group) plus `text`; the endpoint configuration comes from the same `config` source as inbound polling, so a reply never leaves from a different number. Without this declaration the Agent could receive messages but never answer them.

## Known limits

- Text-only outbound. Media sending is not implemented.
- Attachments only register metadata such as `contentType`, file name and size (`status: unavailable`); content is not downloaded.
- Only `dataMessage` is parsed. `syncMessage` entries (messages sent from your other devices) never enter the message stream, which keeps a bot from answering itself.
- Requires an externally running signal-cli REST API; the plugin does not install it, start it or validate its version.
- Maturity is `experimental`: the protocol is complete, but no real signal-cli instance has been verified end to end.
