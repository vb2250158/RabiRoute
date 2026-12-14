[English](README_en.md)

# 哔哩哔哩直播

在「消息服务 → 添加消息端 → 社媒平台」选「哔哩哔哩直播」，即可关联角色。它读取已授权直播间的文本弹幕、点赞、礼物与开播／下播事件。账号私信由独立消息端接入。点赞是直播间互动事件。

1. 在 [直播开放平台](https://open-live.bilibili.com/) 取得可用项目 ID、Access Key 和 Access Secret。按平台要求为应用开通需要的直播事件。
2. 在 [主播侧](https://play-live.bilibili.com/) 获取该直播间的主播身份码。用本机私有启动环境保存 `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ACCESS_KEY`、`RABIROUTE_BILIBILI_LIVE_MY_ROOM_ACCESS_SECRET` 和 `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ANCHOR_CODE`。消息端填项目 ID 和引用 `MY_ROOM`。
3. 保存并启动消息端。卡片显示已认证直播间后，使用已授权测试直播间核对弹幕和互动事件是否进入角色消息记录。
4. 测试结束后停用消息端。RabiRoute 将关闭项目场次。平台未确认关闭时，先核对原场次，再重开项目。

消息记录保留房间、平台消息 ID 和应用范围内的发送人标识。直播状态通知在平台省略消息 ID 时使用事件类型与时间区分。这个消息端支持接收。平台授权与真实账号验收仍需在实际直播间完成。

[项目生命周期](https://open-live.bilibili.com/document/eba8e2e1-847d-e908-2e5c-7a1ec7d9266f) · [长连协议](https://open.bilibili.com/doc/4/5cac94fe-57f9-06db-7515-523d81c44f85) · [直播事件](https://openhome.bilibili.com/doc/4/c7b549c9-d5d6-0331-b510-465ed4107e01)
