# Email

[中文](README.md)

Sends mail through SMTP and receives it through IMAP, so a mailbox can join RabiRoute message routing. This package owns the settings card, the Gateway entry, the protocol slice, message handling, and the runtime lifecycle; the host only supplies routing, history, configuration, and egress ports.

This endpoint is `experimental`. A real QQ Mail account has been used to verify web pagination and cross-folder search. SMTP and IMAP have offline tests. Live sending and receiving remain unverified.

## 0.1.7 · Connect a mailbox

Open Message services → Email → Instance settings. Enter an email address or use the arrow in the address field to search domains. Rabi selects the sign-in method for that address. Each account is saved separately. Signed in confirms IMAP access. SMTP authentication takes place on send.

**QQ Mail** accepts a QQ number and adds `@qq.com`.

- **Browse using a QR code.** Enter a numeric QQ account, choose QR or password and open QQ Mail. On the computer running Rabi, use mobile QQ to scan the code in the dedicated window or enter your password on Tencent’s page. When the address matches, select View mail. Keep the window open to browse, preview and search messages. Read full messages in the Tencent window. This connection has no sending or inbound rules.
- Each account uses a separate Chrome or Edge profile. The browser manages sign-in. Close the window or select Disconnect and close window to stop Rabi access. To sign out of Tencent, sign out inside the window first. After a restart, reopen the window. Scan again if the session has expired.
- **Sync with Rabi.** Choose App code. In [QQ Mail on the web](https://mail.qq.com/), open Settings → Account and security → Security settings. Enable IMAP/SMTP and select Generate code. After verification, paste the 16-character code into Rabi. Generate a new code after changing your QQ password. [Tencent instructions](https://help.mail.qq.com/detail/106/985)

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

## Manage accounts and mail

Choose **Add account** in instance settings to connect another mailbox. Confirm **Remove account** to remove a dedicated local connection and its route settings. A route shared with other endpoints keeps those connections and clears only the mail settings. Mail stays on the provider. Revoke grants with the provider if needed.

For **Shared inbox**, paste an [icloud.mida.vip](https://icloud.mida.vip/docs) share link here or in the email field. Verify the address before connecting. First access starts the sharing period. The token is protected locally. These inboxes are read-only and an expired link shows only history the service still provides.

**View mail** lists the folders exposed by the provider. Read earlier messages as text without marking them read or triggering rules. The IMAP reader shows 20 messages per page by default and indicates truncation after the first 512 KiB of a raw message. The sharing service returns all available messages in one response, limited to 16 MiB and 65,536 displayed characters per message.

**Inbox rules** apply to a dedicated local mailbox. Associate a role and match sender addresses, subjects, text or attachment placeholders with a regular expression. Record the message, run a role script or notify an available Agent. Verify the source before acting on mail from unknown senders.

**Search history.** Select the magnifying glass in View mail to search the current folder. In Rabi search, select Email alone and enter keywords to query the connected providers. QQ Mail uses Tencent’s advanced search. IMAP searches headers and bodies in each accessible folder. Shared inboxes search available content locally. Coverage reflects the provider’s index and visible folders. Incomplete searches report partial coverage.

Cross-source queries stay local. Rabi indexes recent and viewed messages in memory, with up to 2,000 headers per account and the first 4,096 characters of opened messages. It refreshes the 50 newest IMAP inbox headers at most once a minute. Browser accounts use previously loaded content. Cross-source queries also reuse matches from the last eight complete mail searches for the same keywords, including matches in addresses or bodies missing from the preview. Select Email alone to refresh the results.

## Agent mail access and sending

Use `manager.email.mailbox` (`POST /api/message/email/mailbox`). Start with `{"action":"accounts"}`, select one returned `routeId` and `account`, and pass both on subsequent requests. Use `folders` to discover folders, `list` to browse one (default INBOX) and `search` with `q` to search it. Each page has up to 50 messages. Keep the same query, `folder` and `uidValidity` with `nextBeforeUid` as `beforeUid` for older messages. Use `read` with the same folder, `uidValidity` and `uid`, or follow a search result’s `detailUrl`. A response with `previewOnly` is a web preview.

To search across folders, use `GET /api/search?scope=email&q=project&budgetMs=60000`. Check `coverage` and `nextCursor`. Search supports up to 12 terms. Unified search and web queries read up to 2,000 matches per account per term and report limited coverage when truncated. For QQ web login, use `POST /api/message/email/webmail` with `account` and `action` (`start`, `status`, `close`). Start only on the user’s request. Use the returned `routeId` when the state is `ready`.

- Send variant `email.text` with operation `sendEmailTextVariant`, declared through `sendVariants` on the egress service. Without it an Agent can neither send a message nor reply.
- Parameters: `target` is `private` or `group`, and `conversationId` is the recipient address. The inbound `mail:<address>` form is accepted too and normalized to the address.
- Use `agent.send` on an authorized route with `channel=email` and the address of the user or another recipient. Supply `data.text` and an optional single-line `subject` (default `RabiRoute`). Shared inboxes cannot send. Check receipts by `deliveryId`. A returned `messageId` confirms SMTP acceptance. The provider handles delivery.
- Endpoint settings come from the same reader as the inbound adapter, so the account and servers never exist twice.

## Protocol choices

- SMTP — AUTH LOGIN, PLAIN, XOAUTH2
- IMAP — LOGIN, XOAUTH2
- Non-ASCII IMAP usernames are written as UTF-8 inside the quoted string; IMAP literal login is not implemented.

## Limitations

- The listener takes the newest message as its starting point. Mail received during downtime remains available in the list and does not trigger events when the listener restarts.
- Attachments are not downloaded; they become `[image]` / `[file]` placeholders.
- Mail threads are not merged; one sender address is one conversation.
- MIME parsing handles up to four nested `multipart/*` levels and does not unwrap `message/rfc822`.

Email (io.rabiroute.endpoint.email 0.1.8) checks QQ Mail sign-in on demand and releases the session when its window closes. Pending sign-ins still expire after ten minutes.
