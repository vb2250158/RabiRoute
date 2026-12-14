[English](README_en.md)

# TikTok Business 消息端

在「消息服务 → 添加消息端 → 社媒平台」添加 **TikTok Business**，保存后连接已开通 Business Messaging API 的 TikTok 企业号。填写 App ID、App Secret、OAuth Business ID 和 Access Token。授权核对该企业号的私信会话访问权限，凭据保存在本机受保护的存储中。 [TikTok 接入流程](https://business-api.tiktok.com/portal/docs/business-messaging-api-get-started/v1.3)

将本机回调映射到 TikTok 可访问的 HTTPS 地址。从 TikTok 开发者应用订阅 `DIRECT_MESSAGE` 事件。RabiRoute 校验 `TikTok-Signature`、开发应用和企业号身份后，才把 `im_receive_msg` 私信投递到所关联的角色。企业号自身发送、其他企业号消息和只有通知元数据的 `im_receive_msg_eu` 不唤醒角色。 [Webhook 签名规范](https://developers.tiktok.com/docs/en/webhooks-verification) · [入站字段参考](https://www.petworldai.com/project/tiktok-business-api/1832190670631937.html)

文本回复使用消息中记录的完整 Rabi 会话 ID，原企业号、会话和平台返回的真实消息 ID 一起核对。网络中断保留待确认状态。 [回复接口](https://business-api.tiktok.com/portal/docs/send-a-message-to-a-conversation/v1.3)

目前为实验性接入。平台企业权限、地区和真实回调的验收仍需授权企业号。公开视频和图文采用独立 [Content Posting API](https://developers.tiktok.com/docs/en/content-posting-api-get-started)，公开资料和视频使用 [Display API](https://developers.tiktok.com/docs/en/display-api-overview)。
