[English](README_en.md)

# 哔哩哔哩消息

在本机浏览器或 HTTPS 页面打开「消息服务 → 添加消息端 → 社媒平台 → 哔哩哔哩消息」，添加后填写本人 UID 和登录会话的 SESSDATA，验证并保存，再关联角色。只填写该值，整段 Cookie、密码或令牌都不要发到聊天中。登录会话可代表账号访问网站，请只在可信本机使用。凭据按 Route 在本地加密保存，移除本机授权会停止后续同步。若需让会话失效，请到 B 站退出登录。

实验性只读接入使用 B 站网页消息中心的登录会话。网页接口可能变更。默认每分钟同步授权后的新私信、收到的赞、回复和 @ 通知，不标已读、不代发、不回填历史。赞按平台聚合卡片显示，无法还原全部点赞人的时间。分页未完成时保留进度；投递结果不明时保留去重记录。直播弹幕使用独立的「哔哩哔哩直播」消息端。

[私信协议参考](https://github.com/xrr2016/bilibili-API-collect-backup/blob/master/docs/message/private_msg.md) · [互动参考](https://github.com/pskdje/bilibili-API-collect/blob/main/docs/message/msg.md)
