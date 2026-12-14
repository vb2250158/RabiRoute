[简体中文](README.md)

# Bilibili Live

In **Message Services → Add message endpoint → Social platforms**, choose **Bilibili Live**, then link it to a role. It receives text danmaku, likes, gifts, and start or stop notifications from an authorized live room. Account DMs use a separate endpoint. Likes here are live-room interactions.

1. Get an approved project ID and developer Access Key and Access Secret from the [Bilibili Open Live Platform](https://open-live.bilibili.com/). Have the platform enable the event types your app needs.
2. Get the room's anchor code from the [creator page](https://play-live.bilibili.com/). Provide `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ACCESS_KEY`, `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ACCESS_SECRET` and `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ANCHOR_CODE` in the private environment that starts RabiRoute. Enter the project ID and reference `MY_ROOM` in the endpoint.
3. Save and start the endpoint. After the card shows an authenticated room, use the authorized test room to confirm messages in the role history.
4. Disable the endpoint after testing. RabiRoute closes the original project session. Check that session before starting another one if the provider does not confirm closure.

Message records retain the room, native message ID, and app-scoped sender ID. Where a lifecycle event omits a native ID, RabiRoute distinguishes it by type and timestamp. This endpoint receives events. Live platform acceptance requires an authorized room.

[Project lifecycle](https://open-live.bilibili.com/document/eba8e2e1-847d-e908-2e5c-7a1ec7d9266f) · [WebSocket protocol](https://open.bilibili.com/doc/4/5cac94fe-57f9-06db-7515-523d81c44f85) · [Live events](https://openhome.bilibili.com/doc/4/c7b549c9-d5d6-0331-b510-465ed4107e01)
