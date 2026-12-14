[English](README_en.md)

# 哔哩哔哩开放平台

使用已获批的 B 站开放平台应用读取当前授权账号的昵称、应用范围 Open ID，以及提交纯文字专栏文章。文章通过官方接口进入平台审核，返回文章 ID 表示已经提交。

1. 在开放平台申请相应权限并完成账号 OAuth 授权。读取资料需要 `USER_INFO`，投稿需要 `ATC_BASE`。
2. 为每个账号选择本机引用，例如 `MY_ACCOUNT`。在用于启动 RabiRoute 的本机私有环境中提供 `RABIROUTE_BILIBILI_MY_ACCOUNT_CLIENT_ID`、`RABIROUTE_BILIBILI_MY_ACCOUNT_APP_SECRET` 和 `RABIROUTE_BILIBILI_MY_ACCOUNT_ACCESS_TOKEN`。调用只传引用。
3. 用 `manager.bilibili.account.status.read` 查看凭据是否已配置，再用 `manager.bilibili.account.read` 核对当前授权账号。
4. 用平台专栏分类中的子分类 ID，通过 `manager.bilibili.article.submit` 提交标题、简介和正文。纯文本标题最多 40 字，简介至少 200 字，正文 200–40,000 字。提交响应不确定时，凭原请求 ID 检查投稿记录，再决定后续操作。

## 视频投稿与数据

视频上传、投稿和查稿需要 `ARC_BASE`，读取单稿件统计需要 `ARC_DATA`。为对应账号配置 `RABIROUTE_BILIBILI_MY_ACCOUNT_VIDEO_DIR`，其值为本机专用投稿目录的绝对路径。应只在此目录放置允许上传的成品。

1. 调用 `manager.bilibili.video.upload`，传成品的目录内相对路径 `relativePath` 和小写 `sha256`。本机先核对目录、文件身份和摘要，再向 B 站上传。支持 MP4 和 FLV，100 MB 以内单文件上传，更大的文件采用 10 MiB 连续分片，最大 4 GB。
2. 调用 `manager.bilibili.video.categories.read` 获取可填的子分区 ID。通过 `manager.bilibili.video.submit` 提交 `uploadRef`、标题 `title`、分区 `category`、标签数组 `tags`、创作类型 `copyright`（1 原创或 2 转载）。转载填 `repostSource`。本机上传引用绑定账号和当前运行实例，有效期 30 分钟。提交进入 B 站审核并返回 `resourceId`。
3. 用 `manager.bilibili.video.list` 分页查找稿件，用 `manager.bilibili.video.read` 查看单稿件的审核与发布状态，并用 `manager.bilibili.video.statistics.read` 获取播放、弹幕、评论、收藏、投币、分享和点赞数据。投稿结果待确认时先检查原稿件，避免重复投稿。

视频接口见 [开放平台上传预处理](https://open.bilibili.com/doc/4/0c532c6a-e6fb-0aff-8021-905ae2409095)、[官方分片上传](https://open.bilibili.com/doc/4/733a520a-c50f-7bb4-17cb-35338ba20500)和[接口目录](https://3810220770.github.io/bili-open-mcp-bilibili-mcp-server/endpoints.html)。视频上传与投稿的验证使用隔离夹具，真实账号联调需要平台授权。「哔哩哔哩」消息端统一提供私信、直播弹幕和视频投稿。可用 `manager.bilibili.video.inspect` 核对专用目录中的文件大小和 SHA-256。

[账号资料](https://open.bilibili.com/doc/4/feb66f99-7d87-c206-00e7-d84164cd701c) · [文章提交](https://open.bilibili.com/doc/4/b14b77b6-8889-8c8b-2e83-17c5a4c550fb) · [签名合同](https://open.bilibili.com/doc/4/8673959e-f7bb-56e6-6e68-d225f971b81b)
