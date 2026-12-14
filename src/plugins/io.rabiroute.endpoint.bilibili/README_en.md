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

## Existing routes

Existing live settings stay on bilibili. For a legacy bilibili-inbox route, stop its reader and select bilibili on the same route, keeping the data folder and account. Its encrypted credentials and cursor are reused. Retire the old plugin after checking receipt.
