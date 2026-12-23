# Email

[中文](README.md)

Sends mail through SMTP and receives it through IMAP, so a mailbox can join RabiRoute message routing. This package owns the settings card, the Gateway entry, the protocol slice, message handling, and the runtime lifecycle; the host only supplies routing, history, configuration, and egress ports.

Maturity: `experimental`. The minimal SMTP and IMAP protocols are implemented and covered by offline unit tests, but they have not been verified against a real mailbox yet.

## 0.1.4 · Connect a mailbox

Open Message services → Email → Instance settings. Enter an email address or use the arrow in the address field to search domains. Rabi selects the sign-in method for that address. Each account is saved separately. Signed in confirms IMAP access. SMTP authentication takes place on send.

**QQ Mail** accepts a QQ number and adds `@qq.com`.

- **Use an existing account.** Choose Password → Sign in to QQ Mail on the web. Enter your password or scan the QR code on Tencent’s site. If another mailbox opens, select the avatar → Add account. This signs you in only in your browser. Rabi does not start syncing mail.
- **Sync with Rabi.** Choose App code. In [QQ Mail on the web](https://mail.qq.com/), open Settings → Account and security → Security settings. Enable IMAP/SMTP and select Generate code. After verification, paste the 16-character code into Rabi. On sign-in, Rabi applies active rules to the latest email and new arrivals. Generate a new code after changing your QQ password. [Tencent instructions](https://help.mail.qq.com/detail/106/985)

- **Password** works with providers that allow third-party apps to use account passwords. For a custom domain, open Manual server settings.
- **App code** accepts client codes and app passwords. For NetEase, enable IMAP/SMTP and generate a code in settings. Gmail users with 2-Step Verification can use an [app password](https://myaccount.google.com/apppasswords) where available. Follow your provider's app password instructions for iCloud and Yahoo.
- **Provider** shows sign-in buttons for configured providers matching the address. Approve mail access with the same Google or Microsoft account on the computer running RabiRoute. Outlook.com and Hotmail require Microsoft sign-in. Switching accounts or methods clears the credential field.

For manual setup, IMAP uses direct TLS, usually on 993. SMTP defaults to direct TLS on 465. Disable direct TLS on 587 to require STARTTLS. Legacy plaintext-only relays must enable encryption.

Gmail can use an unauthenticated local HTTP proxy from HTTPS_PROXY or Windows Internet Settings. NO_PROXY exclusions apply. TLS is still verified end to end.

### Configure provider sign-in

Administrators can register desktop apps and enter their details in `.rabiroute/mail/clients.json` under the current user's home directory. Omit unused providers. Google needs the desktop client and the `https://mail.google.com/` scope. For Microsoft use a public client with delegated IMAP.AccessAsUser.All, SMTP.Send and offline_access and register the loopback redirect `http://127.0.0.1` with dynamic ports. Provider approval and organizational mail protocol policies apply.

```json
{"google":{"clientId":"YOUR_CLIENT_ID","clientSecret":"YOUR_CLIENT_SECRET"},"microsoft":{"clientId":"YOUR_APPLICATION_ID"}}
```

Restrict access to the current user. Browser sign-in expires after five minutes. Tokens are protected locally and referenced by the route. Revoke app access in the provider's security settings.

## How it runs

- Inbound: one short IMAP poll every 30 seconds — `LOGIN` → `SELECT INBOX` → `UID SEARCH UID <lastUid+1>:*` → `UID FETCH <uid> (UID RFC822.HEADER BODY.PEEK[TEXT])` per UID → `LOGOUT`.
- The body is fetched with `BODY.PEEK[TEXT]`, so messages are **not marked as read**.
- Outbound: `EHLO rabiroute` → `AUTH LOGIN` when an account is configured (base64 username and password) → `MAIL FROM` → `RCPT TO` → `DATA` → body → `.` → `250` → `QUIT`.
- Startup runs one poll to validate the account and then reports `ready`. Authentication failures (SMTP `535`, IMAP `NO`) and 5xx configuration errors stay in `error` instead of retrying forever; other network failures retry after five seconds.
- Runtime status is written to `<dataDir>/gateway-status.json` under `messageAdapters.email` (and the legacy top-level `email`).

## Message normalization

| Mail content | Normalized text |
| --- | --- |
| `text/plain` part | Text as-is |
| HTML-only message | Minimal tag stripping: drop `<script>`/`<style>`, turn line breaks into newlines, strip tags, restore `&amp;` `&lt;` `&gt;` `&nbsp;` |
| `image/*` attachment | `[image]` |
| Other attachments | `[file]` |
| No body | `[邮件无正文]` placeholder so the message is not dropped as empty |

- Headers are decoded per RFC 2047, including both `=?...?B?...?=` and `Q` encodings, so Chinese subjects and display names are not split with extra spaces.
- Bodies honor `Content-Transfer-Encoding` for `base64`, `quoted-printable`, and `7bit`/`8bit`. For base64 and quoted-printable the `charset` is decoded with `TextDecoder` (GBK included); 8bit bodies are assumed to be UTF-8.
- Reply relations come from `In-Reply-To` and are stored as `repliedMessageId`.

## Conversations and identity

- Conversation key: `mail:<lowercased sender address>`.
- Sender: `senderStableId` is the sender address, `senderIdentityTrusted` is `true`, and `senderName` is the display name or the address.
- Identity namespace: `mailbox:<account>` so multiple mailboxes cannot collide.
- Loop protection: a sender equal to `emailFrom` or `emailUsername` is marked `isSelf` and is only recorded as conversation evidence.
- Deduplication: keyed by `Message-ID` in a 500-entry in-memory table that drops the oldest key first; without a `Message-ID` it falls back to sender + time + subject.

## Agent-initiated sending

- Send variant `email.text` with operation `sendEmailTextVariant`, declared through `sendVariants` on the egress service. Without it an Agent can neither send a message nor reply.
- Parameters: `target` is `private` or `group`, and `conversationId` is the recipient address. The inbound `mail:<address>` form is accepted too and normalized to the address.
- The data payload is just `text`; the subject defaults to `RabiRoute`. The result is `{ messageId, conversationKey }` where `messageId` is the generated `Message-ID`.
- Endpoint settings come from the same reader as the inbound adapter, so the account and servers never exist twice.

## Protocol choices

- SMTP — AUTH LOGIN, PLAIN, XOAUTH2
- IMAP — LOGIN, XOAUTH2
- Non-ASCII IMAP usernames are written as UTF-8 inside the quoted string; IMAP literal login is not implemented.

## Limitations

- The `lastUid` cursor is process memory only. After a restart the adapter rescans the newest message once and relies on `Message-ID` deduplication, so nothing is delivered twice.
- The first connection only takes the highest UID in the mailbox to avoid flooding the message stream with the whole history.
- Attachments are not downloaded; they become `[image]` / `[file]` placeholders.
- Mail threads are not merged; one sender address is one conversation.
- MIME parsing handles up to four nested `multipart/*` levels and does not unwrap `message/rfc822`.
