[English](README_en.md)

# 哔哩哔哩

在「消息服务 → 添加消息端 → 社媒平台」添加一次「哔哩哔哩」，再关联角色。同一张账号卡上可以按需设置私信与互动、直播弹幕和视频投稿。

## 私信与互动

通过本机或 HTTPS 页面打开「私信与互动」，填写本人 UID 和登录会话的 SESSDATA，验证并保存，再关联角色。只填写该值，整段 Cookie、密码或令牌都不要发到聊天中。登录会话可代表账号访问网站，请只在可信本机使用。凭据按 Route 在本地加密保存，移除本机授权会停止后续同步。若需让会话失效，请到 B 站退出登录。

实验性只读接入使用 B 站网页消息中心的登录会话。网页接口可能变更。默认每分钟同步授权后的新私信、收到的赞、回复和 @ 通知，不标已读、不代发、不回填历史。赞按平台聚合卡片显示，无法还原全部点赞人的时间。分页未完成时保留进度；投递结果不明时保留去重记录。

[私信协议参考](https://github.com/xrr2016/bilibili-API-collect-backup/blob/master/docs/message/private_msg.md) · [互动参考](https://github.com/pskdje/bilibili-API-collect/blob/main/docs/message/msg.md)

## 直播弹幕

仅接收私信时，直播设置两项留空。启用直播可接收弹幕、礼物、点赞与开播下播通知。两项同时使用时会核对主播 UID 与私信账号，无法确认一致时暂停新接入的一项。

1. 在 [直播开放平台](https://open-live.bilibili.com/) 取得可用项目 ID、Access Key 和 Access Secret。按平台要求为应用开通需要的直播事件。
2. 在 [主播侧](https://play-live.bilibili.com/) 获取该直播间的主播身份码。用本机私有启动环境保存 `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ACCESS_KEY`、`RABIROUTE_BILIBILI_LIVE_MY_ROOM_ACCESS_SECRET` 和 `RABIROUTE_BILIBILI_LIVE_MY_ROOM_ANCHOR_CODE`。消息端填项目 ID 和引用 `MY_ROOM`。
3. 保存并启动消息端。卡片显示已认证直播间后，使用已授权测试直播间核对弹幕和互动事件是否进入角色消息记录。
4. 测试结束后停用消息端。RabiRoute 将关闭项目场次。平台未确认关闭时，先核对原场次，再重开项目。

消息记录保留房间、平台消息 ID 和应用范围内的发送人标识。直播状态通知在平台省略消息 ID 时使用事件类型与时间区分。这个消息端支持接收。平台授权与真实账号验收仍需在实际直播间完成。

[项目生命周期](https://open-live.bilibili.com/document/eba8e2e1-847d-e908-2e5c-7a1ec7d9266f) · [长连协议](https://open.bilibili.com/doc/4/5cac94fe-57f9-06db-7515-523d81c44f85) · [直播事件](https://openhome.bilibili.com/doc/4/c7b549c9-d5d6-0331-b510-465ed4107e01)

## 视频投稿

先配置[投稿账号和专用目录](../io.rabiroute.manager.bilibili/README.md)。在「视频投稿」保存账号引用，核对投稿昵称和 Open ID。Open ID 与私信 UID 属于不同标识，需确认是同一个账号。输入相对文件路径，检查文件并上传，再选分区、填写标题、标签和版权信息。确认后提交审核，保留稿件 ID。结果未确认时先查稿件，避免重复投稿。

## Agent Send

与上面的开放平台投稿不同，`bilibili.video-submit` 使用[社媒插件](../io.rabiroute.manager.social-media/README.md)登录的创作账号。先查 `GET /api/agent/send/capabilities`。目标路由须启用哔哩哔哩并允许文本、文件和图片输出。登录消息端或在路由定义上明确设置 `bilibiliPublishUid`；两者都设置时必须一致。`params.accountId` 填同一个数字 UID 字符串，不填 Open ID。只有已授权的发送者可以投稿。

用正式 `agent.send` 的 `channel: "bilibili"`，每稿一个固定 `deliveryId`。以下为 `payload` 示例，摘要与文件 ID 请替换为真实上传回执：

```json
{"type":"bilibili.video-submit","data":{"video":{"fileId":"<video-id>","fileSha256":"<video-sha256>"},"cover":{"fileId":"<cover-id>","fileSha256":"<cover-sha256>"},"cover43":{"fileId":"<secondary-id>","fileSha256":"<secondary-sha256>"},"title":"示例视频","desc":"示例简介","tags":["教程"],"tid":231,"original":true,"noReprint":true}}
```

- 视频、16:9 主封面、可选 4:3 首页封面使用同一种引用。已授权节点使用托管上传回执。本机也可预先把文件放在该路由数据目录的 `bilibili-outbox/<UID>/` 下，用小写 SHA-256 加 `.mp4` 或 `.jpg` 命名，每项只传 `{"stagedSha256":"<sha256>"}`。不接受任意路径、链接或 URL。有发送权限并知道摘要的调用方可引用暂存文件，核对结果后请移出该目录。
- `original: false` 时必须提供 `source`，自制稿不带此字段。可选 `neutralMark`、`delayTime` 见社媒插件说明。投稿前核对登录 UID 和所有稿件标题。账号不匹配、清单不完整或命中标题均不上传。
- `sentMessageId` 是送审 BV 号，不代表过审。进程上传时限 30 分钟。超时或结果待确认时，按原编号查 `GET /api/agent/send/receipts/:deliveryId` 和 `GET /api/social-media/bilibili/inventory?keyword=...&exhaustive=true`。不得换编号重投。

## 旧版配置

原有直播配置继续使用。若使用旧版 bilibili-inbox，请先停用旧接收，再在同一条路由上改选 bilibili，保留原数据目录及账号，复用加密授权和接收进度。核对接收后再停用旧插件。
