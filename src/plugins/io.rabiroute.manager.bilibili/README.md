[English](README_en.md)

# 哔哩哔哩开放平台

使用已获批的 B 站开放平台应用读取当前授权账号的昵称、应用范围 Open ID，以及提交纯文字专栏文章。文章通过官方接口进入平台审核，返回文章 ID 表示已经提交。

1. 在开放平台申请相应权限并完成账号 OAuth 授权。读取资料需要 `USER_INFO`，投稿需要 `ATC_BASE`。
2. 为每个账号选择本机引用，例如 `MY_ACCOUNT`。在用于启动 RabiRoute 的本机私有环境中提供 `RABIROUTE_BILIBILI_MY_ACCOUNT_CLIENT_ID`、`RABIROUTE_BILIBILI_MY_ACCOUNT_APP_SECRET` 和 `RABIROUTE_BILIBILI_MY_ACCOUNT_ACCESS_TOKEN`。调用只传引用。
3. 用 `manager.bilibili.account.status.read` 查看凭据是否已配置，再用 `manager.bilibili.account.read` 核对当前授权账号。
4. 用平台专栏分类中的子分类 ID，通过 `manager.bilibili.article.submit` 提交标题、简介和正文。纯文本标题最多 40 字，简介至少 200 字，正文 200–40,000 字。提交响应不确定时，凭原请求 ID 检查投稿记录，再决定后续操作。

本包的投稿范围为纯文本专栏。视频上传、B 站账号私信和直播弹幕应使用各自独立的正式能力。签名和 HTTP 用测试夹具验收，真实发布需要用获批账号核对。

[账号资料](https://open.bilibili.com/doc/4/feb66f99-7d87-c206-00e7-d84164cd701c) · [文章提交](https://open.bilibili.com/doc/4/b14b77b6-8889-8c8b-2e83-17c5a4c550fb) · [签名合同](https://open.bilibili.com/doc/4/8673959e-f7bb-56e6-6e68-d225f971b81b)
