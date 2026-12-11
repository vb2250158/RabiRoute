# Microsoft Teams

[简体中文](README.md)

Connect a Microsoft Teams bot through Bot Framework v3. This package owns the configuration card, callback listener, protocol mapping and outbound send; the host provides routing, history, configuration and API listener ports.

> Maturity: **experimental**. The protocol follows Bot Framework v3 and is unit-tested on pure functions, but has not been accepted against a real Azure Bot registration. **Full JWT signature verification is not implemented** in this version; see the risk note below.

## First successful path

1. Create an **Azure Bot** in the Azure portal (single- or multi-tenant both work) and note its `Microsoft App ID` and `App Password`.
2. In RabiRoute, open “Message endpoints → Team collaboration → Microsoft Teams” and fill in App ID and App Password. Single-tenant bots also need the Tenant ID.
3. Save, then expose the callback URL shown on the card (`http://127.0.0.1:<port><path>`) as a public HTTPS address through a reverse proxy and set it as the Azure Bot **Messaging endpoint**, for example `https://your-domain/teams`.
4. Install the bot in a personal chat or a team channel and mention it.
5. The card should move from “Transport connected” to “Authenticated” and “Can send”, and `messageAdapters.teams` in `data/gateway-status.json` should show `lastMessageAt`.

The port comes from `teamsWebhookPort` and falls back to the Route `gatewayPort` when `0`; if both are `0` the OS picks a random port, so read the actual port from the card before configuring the proxy.

## Configuration fields

| Field | Meaning |
| --- | --- |
| `teamsAppId` | Azure Bot Microsoft App ID, required |
| `teamsAppPassword` | Azure Bot client secret, required; redacted in logs and errors |
| `teamsTenantId` | Optional; when set, tokens are requested from that tenant, otherwise the Bot Framework public login endpoint is used |
| `teamsWebhookPort` | Callback listen port; `0` falls back to `gatewayPort` |
| `teamsWebhookPath` | Callback path, default `/teams`, a leading `/` is added automatically |
| `teamsAllowedServiceUrlPrefixes` | Extra `serviceUrl` allowlist prefixes, comma separated, default empty; only `https://` prefixes are accepted |

A missing App ID or App Password never throws: the adapter writes `status: "error"` with a Chinese `message` and `lastError`, returns an empty dispose and stays closed.

## Authentication and risk (important)

- Inbound `POST {teamsWebhookPath}` accepts only a **Bot Framework activity** and then:
  1. requires an `Authorization: Bearer <jwt>` header;
  2. requires `activity.serviceUrl` to be `https://smba.trafficmanager.net`, `https://*.botframework.com`, or to match an `https://` prefix from `teamsAllowedServiceUrlPrefixes`;
  3. deduplicates by `activity.id` in memory (bounded at 500 entries); repeats are acknowledged with 200 but never routed.
- **The JWT signature is not verified.** Issuer, `aud` (the bot App ID), expiry and JWKS keys are not checked. Anyone who can reach the callback URL can forge an activity carrying a bearer header and inject arbitrary text into routing. `senderIdentityTrusted: true` in the record only means “accepted by the callback endpoint”; without full verification it does **not** prove the sender is the account behind `from.aadObjectId`, so a forged activity can impersonate any sender.
- The package therefore ships as **experimental** and should only be deployed on an internal network, or behind a reverse proxy / API gateway that performs the full verification (for example verifying the Bot Framework token or restricting the callback to Azure egress addresses). `scan()` always reports the `jwt` requirement with `required: false, ok: false`.
- The `serviceUrl` allowlist is the real security boundary: it decides where replies are sent. Do not add arbitrary hosts to it.

## Conversations and identity

- `conversation.conversationType === "personal"` → session key `dm:<conversation.id>`; `channel` / `groupChat` → `conv:<conversation.id>`.
- `senderStableId = from.aadObjectId || from.id`, `identityNamespace = bot:<teamsAppId>`, `senderIdentityTrusted = true`, `senderName = from.name`.
- Loop protection: `from.role === "bot"` or `from.id === activity.recipient.id` marks the record `isSelf`, which is stored as context only and never wakes an Agent.
- Only `type === "message"` activities are routed; `conversationUpdate`, `typing` and others are acknowledged with 200 and dropped.
- Text normalization strips `<at>...</at>` mentions and appends `[image]` (`image/*`) or `[file]` (anything else) per attachment; `replyToId` becomes `repliedMessageId`.

## Outbound

- `sendTeamsMessage(endpoint, params)` first obtains a token from `POST https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token` with `client_credentials`, cached until `expires_in - 300` seconds, then posts `{ "type": "message", "text": "..." }` to `{serviceUrl}/v3/conversations/{conversationId}/activities` with `Authorization: Bearer <token>`.
- `serviceUrl` comes from the most recent inbound activity and is cached per conversation in process (bounded at 500). Sending without a cached value fails explicitly instead of guessing an address.
- The cache is **process-local**: inbound activities arrive in the Gateway process, so a sender in the Manager process must pass `params.serviceUrl` explicitly (Gateway-local sends hit the cache directly). Cross-process persistence is out of scope for this version.
- Template values: `teamsConversationId`, `teamsSessionKey`, `teamsConversationType`, `teamsMessageId`, `teamsSenderId`, `teamsSenderName`, `repliedMessageId`.

### Agent-initiated sending (sendVariants)

- One send shape is declared: `payload.type = "teams.text"` (`contractVersion: 1`) with operation `sendTeamsTextVariant`, so an Agent can message Teams proactively and reply.
- Request shape: `params` needs `target` (`private` / `group`) and `conversationId`; `data` needs `{ "text": "..." }`. `readText` returns the complete text for the host length and style checks.
- `conversationId` accepts either the raw Bot Framework conversation id (`19:...@thread...` / `a:...`) or the routing session key (`conv:` / `dm:` prefix); the latter is mapped back to the raw id before `POST {serviceUrl}/v3/conversations/{id}/activities`.
- The adapter writes `serviceUrl` into `messageAdapters.teams.conversationServiceUrls` in `gateway-status.json` for every accepted inbound activity (bounded to the 200 most recent). The variant reads that map first, then the in-process cache; when neither has it the send fails with 「缺少该会话的 serviceUrl，请先收到一次该会话的消息」 instead of guessing an address.
- Endpoint configuration (App ID / App Password / Tenant ID) comes from the exact same `config` reader the adapter uses (`readTeamsSettings`), so a reply can never leave from a different bot than the one that received the conversation.
- A send only succeeds when the platform returns a message id; otherwise it throws so the host records a failure instead of a forged receipt.

## Status semantics

`messageAdapters.teams` in `data/gateway-status.json` (mirrored to the top-level `teams` entry; `httpCallbacks.teams` supplies the card URL):

- `starting`: process starting;
- `running` with `connected: true`, `authenticated: false`: the callback listener is up but no accepted activity has arrived;
- `ready` with `connected/authenticated/egressReady: true`: an activity with a bearer header was accepted and `serviceUrl` is cached;
- `conversationServiceUrls`: conversation id → `serviceUrl` map (bounded) read by Agent-initiated sends;
- `error`: missing credentials, listen failure or startup failure, with `lastError`;
- `disabled`: stopped.

## Troubleshooting

- “Enabled: no”: `teamsAppId` / `teamsAppPassword` is empty; check `lastError`.
- 401: no `Authorization: Bearer` header, or a reverse proxy stripped it.
- 403: `activity.serviceUrl` is outside the allowlist; the `service_url_rejected` log event records the rejected prefix.
- 404: the request path differs from `teamsWebhookPath`, or the method is not `POST`.
- “No Teams serviceUrl is cached”: that conversation has no inbound activity yet; ask the user to send a message first.
- Adapter log events: `listening`, `inbound_message`, `callback_rejected`, `service_url_rejected`, `missing_config`.

## Self-check

```
npx --no-install tsx --test src/plugins/io.rabiroute.endpoint.teams/src/teams.test.ts
```

The tests cover pure functions only (credential assertion, text normalization, session keys, serviceUrl allowlist, error normalization, token caching and request bodies, deduplication, record mapping) and never touch the network.
