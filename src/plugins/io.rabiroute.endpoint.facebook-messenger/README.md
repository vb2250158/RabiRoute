[English](README_en.md)

# Facebook Page Messenger

在「消息服务 → 添加消息端 → 社媒平台」添加 Facebook Page Messenger。保存消息端后填写公共主页 ID、Page Access Token、Meta App Secret 和自定的 Webhook Verify Token。授权会校验 Page Access Token 所属主页，秘密保存在本机受保护的凭据文件中。角色绑定仍在角色的「消息连接器」完成。

在 Meta 开发者后台配置 Facebook Page 的 Messenger Webhook，订阅 `messages` 并将应用订阅到相应主页。将卡片显示的本机回调地址映射到平台可达的 HTTPS 地址，并在 Meta 使用相同的 Verify Token。消息发送需要主页的 `pages_messaging` 权限，公开用户联调还受 Meta 应用审核和发布状态约束。 [Meta Webhook](https://developers.facebook.com/docs/messenger-platform/webhooks/)

已签名的主页私信按主页和发送者记录。文本可以原路回复，附件事件保留占位文字。平台回声及无关主页不投递给角色。会话 ID 形如 `fbm:<page-id>:<page-scoped-user-id>`。发送按主页和会话匹配，取得平台真实消息 ID 后才报告完成。断线后仍需核对原回执。

当前为实验性接入，需用用户授权的真实主页验证平台回调、收信和回复。Facebook 公共主页发帖和数据接口使用独立能力。可分别从 [Page Feed](https://developers.facebook.com/docs/graph-api/reference/page/feed/) 和 [Insights](https://developers.facebook.com/docs/insights/overview) 核对权限。
