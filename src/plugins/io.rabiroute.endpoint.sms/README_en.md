# SMS

[中文](README.md)

Connects RabiRoute to a Twilio-compatible SMS gateway. This package owns its settings card, HTTP callback listener, protocol parsing, sending and runtime lifecycle; the host only provides shared routing, history, configuration projection and listener publication ports.

## Protocol notes

- Outbound: `POST {smsApiBaseUrl}/2010-04-01/Accounts/{Account SID}/Messages.json` with `Authorization: Basic base64(AccountSID:AuthToken)` and an `application/x-www-form-urlencoded` body carrying `From`, `To` and `Body`. The response `sid` becomes the message id.
- Inbound: the gateway posts an `application/x-www-form-urlencoded` form to `POST {smsWebhookPath}`. The listener answers every accepted request with an empty TwiML body `<Response></Response>`, which confirms delivery without triggering a gateway auto-reply.
- Signature: `X-Twilio-Signature` is `base64(HMAC-SHA1(AuthToken, url + sorted key+value pairs))`. The `url` must be the exact address the gateway called, so the result is only trusted when `smsPublicWebhookUrl` is set; otherwise the check is computed against `http://127.0.0.1:{port}{path}`, the runtime reports `signatureVerified: false`, and the request is never rejected on that basis. An empty `AuthToken` skips verification the same way.
- Normalization: fields `From`, `To`, `Body`, `MessageSid`, `NumMedia` and `MediaUrl0..N`. When `NumMedia > 0`, `MediaContentType0..N` decides the placeholder: `image/*` → `[image]`, `video/*` → `[video]`, `audio/*` → `[voice]`, anything else or missing → `[file]`.
- Conversation key: always `sms:<From>`.
- Identity: `senderStableId` is `From`, the namespace is `number:<smsFrom>`, and the sender is marked trusted. A `From` equal to `smsFrom` is treated as a self echo and only recorded.
- Dedupe: `MessageSid` is admitted once, capped at 500 in memory; a retried callback never enters routing twice.

## Settings

| Field | Meaning |
| --- | --- |
| `smsAccountSid` | Gateway account SID (`AC…` on Twilio), used for outbound auth and signatures. |
| `smsAuthToken` | Account token shared by outbound Basic auth and inbound signatures. |
| `smsFrom` | Sender number, usually the gateway number, in E.164 form. |
| `smsApiBaseUrl` | API base url, default `https://api.twilio.com`. |
| `smsWebhookPort` | Callback port, `0` auto-assigns; when the field is absent the route `gatewayPort` is used. |
| `smsWebhookPath` | Callback path, default `/sms`. |
| `smsPublicWebhookUrl` | The exact callback url the gateway calls; when present, inbound requests must carry a valid signature. |

The same names as environment variables (`SMS_ACCOUNT_SID`, `SMS_AUTH_TOKEN`, `SMS_FROM`, `SMS_API_BASE_URL`, `SMS_WEBHOOK_PORT`, `SMS_WEBHOOK_PATH`, `SMS_PUBLIC_WEBHOOK_URL`, `SMS_WEBHOOK_HOST`) are read when the route value is empty. Missing credentials never throw: startup writes `status: "error"`, a Chinese message and `lastError`, then returns an empty cleanup function.

## First successful path

1. Prepare the Account SID, Auth Token and a sending number in the gateway console.
2. Fill those three values in the settings card; add the public callback url when signature checks are required.
3. Save and start the route, read the bound callback port, and expose `http://127.0.0.1:<port>/sms` through an HTTPS tunnel.
4. Point the gateway number's inbound messaging webhook at that address (identical to `smsPublicWebhookUrl`) using POST.
5. Send a message to the number and confirm the inbound record, routing result and reply.

## Known limits

- Outbound is text only; message length, encoding (GSM-7 / UCS-2) and segmenting are left to the gateway.
- Duplicate form keys keep only their first value for parsing and signatures; repeated Twilio parameters are out of scope.
- Without `smsPublicWebhookUrl` the signature cannot be verified and any request that reaches the callback port is treated as inbound. Use that mode only behind a trusted network or tunnel.

## Maturity

`experimental`: the protocol is implemented, but no real Twilio credentials have been used for connection, send/receive and diagnostics acceptance yet.

## Agent-initiated sending

The package declares the `sendVariants` entry `sms.text` (`operation: sendSmsTextVariant`). An Agent calls the host send interface with `payload.type = "sms.text"`, `params` = `{ "target": "private", "conversationId": "sms:+8613800000000" }` (a bare number also works) and `data` = `{ "text": "..." }`; the package strips the `sms:` prefix and uses the bare number as the gateway `To`.
