[English](README_en.md) | 简体中文

# 小红书小程序客服消息端

在「消息服务 → 添加消息端 → 社媒平台 → 小红书小程序客服」添加消息端，再关联角色。用户从小程序打开客服会话并发消息后，角色可按原小程序、原 OpenID 回复。

1. 填写小程序 AppID 和回调端口。端口设为 0 可自动分配并显示监听地址。
2. 在 RabiRoute 主机的受保护进程环境提供 `RABI_XHS_MINIAPP_<大写APPID>_TOKEN`、`RABI_XHS_MINIAPP_<大写APPID>_AES_KEY` 和 `RABI_XHS_MINIAPP_<大写APPID>_APP_SECRET`，分别对应小程序开放平台的 Token、EncodingAESKey 和 AppSecret。Route 和 Web 状态仅保存非敏感回调设置。
3. 在小程序开放平台登记转发到本机监听地址的 HTTPS 回调。保存后核对「小红书回调验证」显示已验证。
4. 用授权测试账号从小程序客服入口发消息，核对角色收到的原会话与客服回复。平台文档规定收到用户消息后 48 小时内可以回复。

入站支持文本、图片、视频、商品和订单五种客服消息，媒体和业务对象保留平台引用。客服文本回复返回平台接收确认。小红书普通账号与创作者私信、笔记和视频发布、笔记数据读取归属其他平台接口，独立验证其授权和调用。

已在隔离回调和模拟客服 API 验证。公开文档的发送正文未包含公共参数，连接器将 `app_id` 和 `access_token` 放在请求查询参数；需用授权小程序沙箱确认这一点。

[消息推送](https://miniapp.xiaohongshu.com/doc/DC577113) · [消息加解密](https://miniapp.xiaohongshu.com/doc/DC519884?path=/third/api-3rd-doc/msgCrypt) · [客服收消息与回复](https://miniapp.xiaohongshu.com/doc/DC897608) · [发送客服消息](https://miniapp.xiaohongshu.com/doc/DC234367)
