[简体中文](README.md)

# Bilibili

Choose **Message services → Add message endpoint → Social platforms → Bilibili** once and link the endpoint to a role. Set up inbox, live chat and video submissions on the same card. Enable only the features you need.

## Inbox and activity

On localhost or HTTPS, verify your UID and SESSDATA, then link your role. Only supply the single session value on a trusted host. It grants account access. Never send cookies or secrets to chat. Credentials are encrypted locally per route. Remove the local authorization to stop sync and sign out of Bilibili to invalidate the session.

This experimental read-only connector uses the website inbox protocol, which may change. It polls new direct messages, likes, replies and mentions every minute from authorization onward. It never marks items read, sends replies or imports old conversations. Aggregated likes lack individual timestamps. Incomplete pages retain their cursor and uncertain deliveries are deduplicated.

[Community DM reference](https://github.com/xrr2016/bilibili-API-collect-backup/blob/master/docs/message/private_msg.md) · [Interactions](https://github.com/pskdje/bilibili-API-collect/blob/main/docs/message/msg.md)

## Live chat

Leave both fields empty to skip live chat. With an inbox connected, the room owner UID must match the inbox UID. An unverified or different owner prevents the second channel from receiving messages.

1. Get an approved project ID and developer Access Key and Access Secret from the [Bilibili Open Live Platform](https://open-live.bilibili.com/). Have the platform enable the event types your app needs.
2. Get the room's anchor code from the [creator page](https://play-live.bilibili.com/). Provide `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ACCESS_KEY`, `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ACCESS_SECRET` and `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ANCHOR_CODE` in the private environment that starts RabiRoute. Enter the project ID and reference `MY_ROOM` in the endpoint.
3. Save and start the endpoint. After the card shows an authenticated room, use the authorized test room to confirm messages in the role history.
4. Disable the endpoint after testing. RabiRoute closes the original project session. Check that session before starting another one if the provider does not confirm closure.

Message records retain the room, native message ID, and app-scoped sender ID. Where a lifecycle event omits a native ID, RabiRoute distinguishes it by type and timestamp. This endpoint receives events. Live platform acceptance requires an authorized room.

[Project lifecycle](https://open-live.bilibili.com/document/eba8e2e1-847d-e908-2e5c-7a1ec7d9266f) · [WebSocket protocol](https://open.bilibili.com/doc/4/5cac94fe-57f9-06db-7515-523d81c44f85) · [Live events](https://openhome.bilibili.com/doc/4/c7b549c9-d5d6-0331-b510-465ed4107e01)

## Submit a video

Set up a [creator account and approved video folder](../io.rabiroute.manager.bilibili/README_en.md). Save the reference on the Video tab and verify the creator name and Open ID. Open ID and UID are different identifiers. Verify the relative file path, upload the file, select a category and enter the title, tags and copyright. Confirm and submit once. The returned resource ID identifies a submission for review. Check its status before retrying an uncertain request.

## Agent Send

Unlike the Open Platform flow above, `bilibili.video-submit` uses the creator login from the [social media plugin](../io.rabiroute.manager.social-media/README_en.md). Check `GET /api/agent/send/capabilities` first. Enable Bilibili on the Route with text, file and image output. Sign in to the inbox or set `bilibiliPublishUid` on the Route. If both exist, they must agree. Set `params.accountId` to this numeric UID string, not the Open ID. Only authorized senders can submit.

Use `agent.send` with `channel: "bilibili"` and one stable `deliveryId` per video. Example `payload` (replace IDs and digests with managed upload receipts):

```json
{"type":"bilibili.video-submit","data":{"video":{"fileId":"<video-id>","fileSha256":"<video-sha256>"},"cover":{"fileId":"<cover-id>","fileSha256":"<cover-sha256>"},"cover43":{"fileId":"<secondary-id>","fileSha256":"<secondary-sha256>"},"title":"Example video","desc":"An example","tags":["Tutorial"],"tid":231,"original":true,"noReprint":true}}
```

- Use one reference format across the video, 16:9 cover and optional 4:3 home feed cover. Authorized nodes can use managed upload receipts. Alternatively, stage files locally in `bilibili-outbox/<UID>/` under the Route data directory. Name each by its lowercase SHA-256 plus `.mp4` or `.jpg` and pass only `{"stagedSha256":"<sha256>"}` per file. Paths, links and URLs are rejected. Authorized callers who know the digests can reference these files. Remove them after reconciliation.
- Supply `source` only for a reprint (`original: false`), where it is required. See the social media plugin for `neutralMark` and `delayTime`. A UID mismatch, partial archive scan or matching title prevents upload.
- `sentMessageId` is the submitted BV ID, not review approval. The uploader has a 30-minute timeout. On timeout or uncertainty read `GET /api/agent/send/receipts/:deliveryId` and `GET /api/social-media/bilibili/inventory?keyword=...&exhaustive=true`. Do not retry with a new ID.

## Existing routes

Existing live settings stay on bilibili. For a legacy bilibili-inbox route, stop its reader and select bilibili on the same route, keeping the data folder and account. Its encrypted credentials and cursor are reused. Retire the old plugin after checking receipt.
