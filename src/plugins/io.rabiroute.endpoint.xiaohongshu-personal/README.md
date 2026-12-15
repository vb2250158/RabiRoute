[English](README_en.md) | 简体中文

# 小红书个人号

在「消息服务 → 添加消息端 → 社媒平台」选择「小红书个人号」，设置独立账号别名并保存。在「角色配置 → 消息连接器」关联已保存的消息端。已有小红书小程序客服保持原配置。

- 选择「登录与投稿」后，核对平台和别名，用本人账号登录。可发视频或图文。安装依赖见[社媒投稿](../io.rabiroute.manager.social-media/README.md)。投稿面向账号的作品列表，私信回复只面向原会话。
- 私信可选。启动[本机桥接](../../../tools/personal-social-bridge/README.md)，配置端口 43283 和凭据引用，例如 MYNAME，对应本机环境变量 `RABIROUTE_PERSONAL_XIAOHONGSHU_MYNAME_TOKEN`。使用其他端口时，同步在本机设置对应的 `RABIROUTE_PERSONAL_XIAOHONGSHU_MYNAME_PORT`。不要在卡片填写令牌。
- 本人从官方客户端转交选定的私信。回复进入桥接队列，需在原客户端核对发送。待确认时按原投递 ID 核对，避免重发。连接桥接不代表平台已登录。每个别名固定对应同一账号，换号请使用新别名。

当前为实验性接入。暂不支持自动抓取个人收件箱或后台自动代发私信。
