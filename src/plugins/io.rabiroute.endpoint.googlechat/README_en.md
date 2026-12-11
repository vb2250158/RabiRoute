# Google Chat

[中文](README.md)

Connects RabiRoute to Google Chat (Chat API plus Google Chat app callbacks). This package owns the settings card, the HTTP callback endpoint, protocol parsing, sending, and the runtime lifecycle; the host only provides generic ports for routing, history, config projection, and listener publication.

## Protocol

- Credentials: `googlechatServiceAccountJson` is the **raw JSON string** of a Google Cloud service account. This package signs an RS256 JWT with `node:crypto` (header `{alg:"RS256",typ:"JWT"}`, claims `{iss:client_email, scope:"https://www.googleapis.com/auth/chat.bot", aud:"https://oauth2.googleapis.com/token", exp, iat}`) and exchanges it at `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`. The access token is cached until `expires_in - 300` seconds.
- Inbound: `POST {callback path}` carrying a Google Chat event. A `Authorization: Bearer <token>` header is required; when `googlechatVerificationToken` is configured the event's `token` field must match it, compared in constant time. Without it, requests are accepted but the status keeps `signatureVerified: false`.
- Acknowledgement: after authentication the endpoint replies `200 {}` immediately and then parses, de-duplicates, and forwards asynchronously, satisfying the Google Chat five-second acknowledgement window.
- Normalization: only `type === "MESSAGE"` events are routed. User mentions `<users/123>` in `message.text` become `@用户`; `message.attachment[]` maps `contentType` to `[image]` (`image/*`) or `[file]`; `message.quotedMessageMetadata.name` becomes the reply reference.
- Conversation key: `spaces/AAAA` becomes `space:spaces/AAAA`, with `#<thread.name>` appended when the message belongs to a thread.
- Identity: `senderStableId = message.sender.name` (e.g. `users/123`), namespace `bot:<service account client_email>`, marked as trusted, `senderName = message.sender.displayName`.
- Loop prevention: events whose `message.sender.type === "BOT"` are dropped and only counted in the log.
- De-duplication: keyed by the message resource name `message.name`, bounded to 500 entries.
- Outbound: `POST {Chat API base}/{spaceName}/messages` with `Authorization: Bearer <access token>` and a `{ text }` body.

## Agent-initiated sending

This endpoint declares `sendVariants` on its egress service, which is what lets an Agent start a message or reply in Google Chat:

| Item | Value |
| --- | --- |
| `payload.type` | `googlechat.text` |
| `operation` | `sendGooglechatTextVariant` |
| `params.conversationId` | Space resource name such as `spaces/AAAA` (accepted as-is, non-empty check only) |
| `data.text` | Complete plain text to send |

`readText` returns `data.text` unchanged so the host can apply length and style checks. Endpoint settings come from the same source as the inbound adapter (`googlechatServiceAccountJson`, `googlechatApiBaseUrl`, including the environment fallbacks); outbound calls exchange and cache their own access token.

## Settings

| Field | Description |
| --- | --- |
| `googlechatServiceAccountJson` | Raw service account JSON. Parsed at startup; failures only write `status: "error"` with a Chinese hint and never echo the content. |
| `googlechatVerificationToken` | Optional. When set, the event `token` must match before the status can report `signatureVerified: true`. |
| `googlechatWebhookPort` | Callback port; `0` auto-allocates and falls back to this route's `gatewayPort` when unset. |
| `googlechatWebhookPath` | Callback path, defaults to `/googlechat`. |
| `googlechatApiBaseUrl` | Chat API base URL, defaults to `https://chat.googleapis.com/v1`. |

Empty fields also read same-named environment variables (`GOOGLECHAT_SERVICE_ACCOUNT_JSON`, `GOOGLECHAT_VERIFICATION_TOKEN`, `GOOGLECHAT_WEBHOOK_PORT`, `GOOGLECHAT_WEBHOOK_PATH`, `GOOGLECHAT_API_BASE_URL`, `GOOGLECHAT_WEBHOOK_HOST`). Missing credentials never throw: startup writes `status: "error"` with a Chinese `message` and `lastError`, and returns an empty disposer.

## Security boundary in this version

**Full OIDC verification is not implemented.** Google sends a Google-signed `Authorization: Bearer` token whose `aud` points at this endpoint; this version only checks that the header exists and does not verify its signature, `aud`, or expiry.

- With `googlechatVerificationToken` configured, a matching event token is weak proof of origin and the status writes `signatureVerified: true`.
- Without it, callbacks are accepted while the status stays `signatureVerified: false`. Both the card and this document state that callback verification must happen on the Google Cloud side using the service account JWT. Add a trusted ingress (private network, authenticating proxy, or tunnel) before exposing the callback port.

## First successful path

1. Create a service account in Google Cloud, enable the Google Chat API, and add the service account to the target Chat app.
2. Download the service account JSON key and paste the whole document into the card.
3. Optionally fill the Chat app's Verification Token for event-body checks.
4. Save and start the route, read the actual callback port, and expose it over HTTPS to `http://127.0.0.1:<port>/googlechat`.
5. Point the Chat app HTTP endpoint in Google Cloud at that URL.
6. Mention the bot in a space and confirm the inbound record, routing result, and reply.

## Maturity

`experimental`: the protocol is complete (including JWT signing and token caching), but it has not been validated against a real service account for connection, send/receive, or diagnostics, and callback origin verification is not full OIDC.
