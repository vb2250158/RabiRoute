[English](README_en.md)

# 抖音企业号消息端

在「消息服务 → 添加消息端 → 社媒平台」添加抖音企业号，再将该消息端关联角色。已获企业号私信权限的应用通过 `receive_msg` 接收文本私信，可以从原账号发回文字。当前状态为实验性，需使用真实已授权应用验收。

1. 在抖音开放平台填写企业号的 Client Key 和 OAuth 授权对应的 Open ID。
2. 选择本机凭据引用，例如 `MY_ACCOUNT`。由启动 RabiRoute 的现有本地凭据配置提供 `RABIROUTE_DOUYIN_MY_ACCOUNT_CLIENT_SECRET` 和 `RABIROUTE_DOUYIN_MY_ACCOUNT_ACCESS_TOKEN`。Route 只保存引用，替换 access token 沿用本机凭据入口。
3. 指定端口，或用 `0` 让系统选择端口。把已有公网 HTTPS 入口的 `/douyin` 转到卡片显示的本机回调，提交验证并订阅 `receive_msg`。保持原始请求体、`X-Douyin-Signature` 和 `Msg-Id`。
4. 用已授权测试账号发送一条新私信，核对消息记录、角色投递和原会话回复。

开启监听和收到已验签私信是两个状态。当前仅处理私信文本，应用审核、平台发送额度、视频投稿、评论管理与数据授权由平台各自的权限决定。平台成功响应可省略消息 ID，发送操作统一记录平台受理。该接口未声明调用方可依赖的幂等键。网络或服务端响应不确定时，保留原回执并查原会话，确认结果前保持原请求。

官方文档：[企业私信接入方案](https://open.douyin.com/platform/resource/docs/ability/enterprise-account-open-ability/message-solution/)、[Webhooks](https://open.douyin.com/platform/resource/docs/develop/webhooks/summarize/)、[私信发送](https://open.douyin.com/platform/resource/docs/openapi/enterprise-open-ability/message-management-enterprise/message-to-user/)。

## 作品数据与评论

以下操作通过 RabiRoute 的 API 能力目录发现，使用同一已配置消息端的授权账号。路径含 `gatewayId`；使用子路线时通过查询参数显式指定 `routeId`。

- `manager.douyin.video-metrics.read` 读取该账号最多十个公开作品的即时数据。通过 `video.data` 授权。
- `manager.douyin.video-comments.list` 按作品 ID 和原游标读取评论。通过企业号的 `video.comment` 授权。
- `manager.douyin.video-comments.reply` 要求同时提供作品 ID、原评论 ID 和回复正文。有确切回复 ID 才表示结果已确认。响应不确定时核对原评论线程。

抖音官方文档注明企业号评论读取能力暂停接受新申请。已有授权的账户可按原权限验收。[作品数据](https://open.douyin.com/platform/resource/docs/openapi/video-management/douyin/search-video/video-data/) · [评论列表](https://open.douyin.com/platform/resource/docs/openapi/enterprise-open-ability/comment-management-enterprise/comment-list/) · [回复评论](https://open.douyin.com/platform/resource/docs/openapi/enterprise-open-ability/comment-management-enterprise/video-comment-reply/)
