[English](README_en.md) | 简体中文

# 微博公开互动

从微博开放平台的官方 CLI 当前账号读取本人发布的微博以及收到的公开评论。微博授权由 CLI 管理，RabiRoute 读取列表并返回内容、时间和平台 ID。

通过微博开放平台提供的方式准备 `@weibo-ai/weibo-cli`，在 CLI 中登录并核对实际账号。有自定义部署路径时，可在 RabiRoute 主机进程环境中将 `RABI_WEIBO_CLI_PATH` 指向 CLI 的绝对入口路径。Windows 支持可执行程序或 npm 包中的 JavaScript 文件。

| Rabi 操作 | 官方 CLI |
| --- | --- |
| `GET /api/weibo/status` | 本机定位可执行入口，登录状态由 CLI 查看 |
| `GET /api/weibo/posts?count=20` | `weibo statuses user_timeline/biz --count 20 --output json` |
| `GET /api/weibo/comments?count=20` | `weibo comments to_me/biz --count 20 --output json` |

此处的评论是微博公开互动。创作者私信需要独立的微博账号资格与消息接口。本插件当前提供读取操作，实际账号和服务环境取决于官方 CLI 的会话配置。

[微博开放平台 CLI](https://open.weibo.com/cli) · [官方快速开始](https://open.weibo.com/cli/quickstart)
