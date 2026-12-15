[简体中文](README.md)

# Local personal DM bridge

Bring a message you select in an official Douyin or Xiaohongshu client into Rabi. Review the resulting reply in the local queue, then send and verify it yourself in the official conversation. If personal DMs are unavailable on the website, use the official app and paste the selected text into the local panel.

## Start

Use Node.js 24. In the RabiRoute repository, generate separate local runtime and operator tokens on first setup. Retain the same values for subsequent starts:

```powershell
$env:RABIROUTE_PERSONAL_SOCIAL_BRIDGE_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:RABIROUTE_PERSONAL_SOCIAL_OPERATOR_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
node tools/personal-social-bridge/bridge.mjs
```

Open the [local panel](http://127.0.0.1:43283/) and enter the operator token. Set the runtime token in the private environment that starts the corresponding Rabi Gateway, for example `RABIROUTE_PERSONAL_DOUYIN_MYNAME_TOKEN` or `RABIROUTE_PERSONAL_XIAOHONGSHU_MYNAME_TOKEN`. These two variables can use the same bridge token. Set the endpoint's port to `43283`, credential reference to `MYNAME`, and account ID to a stable local identifier. Use the same account ID in the local panel. Enter the operator token only in the panel.

The bridge listens on `127.0.0.1`. It saves messages and receipts in the current user's `%LOCALAPPDATA%/RabiRoute/personal-social-bridge/bridge.sqlite`. Set `RABIROUTE_PERSONAL_SOCIAL_BRIDGE_STATE_DIR` for a private local directory and `RABIROUTE_PERSONAL_SOCIAL_BRIDGE_PORT` to change the port.

## Import and verify

1. Open your account and conversation in the official client. Select the same platform and account ID in the panel. Reuse stable identifiers for each conversation and correspondent.
2. Paste one selected message. Review the account, conversation, and text, then import it. Include a visible native message ID when available to help prevent duplicate imports.
3. Refresh the queue and review the reply. Copy it and send it yourself in the selected official conversation.
4. Once you see the sent message, confirm the observation in the local panel. A native message ID lets Rabi record confirmed delivery. Without the ID, the original receipt retains the observation and remains uncertain. The same delivery ID always refers to the original queue item. Record a verified no-send only when you know the reply was never sent.

### Optional webpage selection

Turn on developer mode in Edge or Chrome's extension manager and load `tools/personal-social-bridge/extension` unpacked. Start the bridge on its default port. Select one message on an official Douyin or Xiaohongshu webpage and choose **将选中的私信交给 Rabi** from the context menu. Confirm the selected text and source in the local panel before importing. The capture is held briefly in browser-session memory. Reply copy and official client submission are user actions.

[Douyin](https://www.douyin.com/) · [Douyin desktop chat](https://imdesktop.douyin.com/) · [Xiaohongshu](https://www.xiaohongshu.com/explore)

## Local API

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/v1/inbox?platform=&accountId=&cursor=` | Up to 50 events. Reuse `nextCursor`. Selection or import time is in UTC milliseconds. |
| POST | `/v1/reply` | Records the delivery ID once. HTTP 202 means it awaits manual sending. |
| GET | `/v1/reply?platform=&accountId=&conversationId=&deliveryId=` | Reads the original receipt. |

Platform IDs are `douyin-personal` and `xiaohongshu-personal`. The API uses `Authorization: Bearer <bridge token>`. The operator panel uses a separate token. Platform sign-in credentials stay in the official client. Run the local fixtures with `node --test tools/personal-social-bridge/bridge.test.mjs tools/personal-social-bridge/extension/selection.test.mjs`.
