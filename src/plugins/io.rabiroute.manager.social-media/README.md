[English](README_en.md) | 简体中文

# 社媒发布与数据

把内容发布到中文社媒与视频平台。基于 [`dreammis/social-auto-upload`](https://github.com/dreammis/social-auto-upload)（MIT）的 `sau` CLI。

## 平台账号与能力

在 **消息服务 → 添加消息端 → 社媒平台** 配置已接入的私信账号，再前往角色配置关联。对应消息端负责接收、记录和从原渠道回复。平台权限和接入现状见 [社媒接入调研](../../../docs/social-media-integration-assessment.md)。

本插件按平台提供视频、图文和文章发布以及公开数据读取。发布账号使用 `sau` 中已登录的账号名，消息账号从对应平台申请权限和配置回调。

## 支持的平台

| 平台 | 视频 | 图文 | 文章 |
| --- | --- | --- | --- |
| 哔哩哔哩 | ✓ | | |
| 抖音 | ✓ | ✓ | |
| 小红书 | ✓ | ✓ | |
| 快手 | ✓ | ✓ | |
| 微信视频号 | ✓ | | |
| 微信公众号 | | | ✓ |
| 微博 | ✓ | | |
| 知乎 | ✓ | | ✓ |
| 百家号 | ✓ | | |
| 大鱼号 | ✓ | | ✓ |
| 支付宝生活号 | ✓ | | |
| 虎扑 | ✓ | | |
| 雪球 | | | ✓ |
| YouTube | ✓ | | |
| Facebook | ✓ | ✓ | |
| Facebook Page | ✓ | ✓ | |

TikTok 由仓库自带的 Chrome 上传器完成，没有 `sau` 子命令，因此不在本插件范围内。

## 安装

本插件不打包该 CLI。在 `social-auto-upload` 仓库根目录执行一次：

```powershell
uv pip install -e .
# 视频发布还需要浏览器内核
$env:PLAYWRIGHT_DOWNLOAD_HOST="https://npmmirror.com/mirrors/playwright"
patchright install chromium
```

每个平台首次使用前要先登录并保存会话：

```powershell
sau bilibili login --account my-account
```

## 风险

- **非官方通道**。全部通过浏览器自动化操作已登录的网页会话，不是平台官方写接口。
- **账号风险中到高**。平台风控作用于账号本身，而不只是 IP。
- **没有预览模式**。该 CLI 没有"只填表不发布"的开关，调用即真实发出，超时后可能已经发出。
- **小红书尤其敏感**。其 `robots.txt` 为全站 `Disallow`，同赛道头部项目已被平台合规通知清场。

## 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/social-media/status` | 报告 CLI 是否安装、各平台与可发布类型 |
| GET | `/api/social-media/platforms` | 列出平台与类型 |
| GET | `/api/social-media/capabilities` | 查看各平台发布类型、数据入口、消息端和本机连接状态 |
| POST | `/api/social-media/publish` | 发布一条内容，真实外发 |
| GET | `/api/social-media/youtube/video/:id` | 读取公开视频与可用统计 |
| GET | `/api/social-media/youtube/channel/:id` | 读取公开频道与可用统计 |
| GET | `/api/social-media/youtube/video/:id/comments` | 分页读取公开发布的视频评论 |
| GET | `/api/social-media/tiktok/profile` | 读取已授权 TikTok 账号的公开资料 |
| GET | `/api/social-media/tiktok/videos` | 分页读取已授权账号的公开视频和作品统计 |
| GET | `/api/social-media/tiktok/video/:id` | 读取已授权账号的单条公开作品 |
| GET | `/api/social-media/collect/status` | 报告采集服务是否配置、是否可达 |
| POST | `/api/social-media/collect/parse` | 提交一条抖音/TikTok 链接，返回任务 ID |
| GET | `/api/social-media/collect/task/:taskId` | 读取一次采集任务结果 |

`publish` 必填 `platform`、`kind`、`account`、`title`，并按 `kind` 提供 `file`（视频）、`images`（图文）或 `contentFile`（文章）。

YouTube 使用 [Data API v3](https://developers.google.com/youtube/data/guides/authentication)，将 API Key 配置到 Manager 进程可读取的 `RABIROUTE_YOUTUBE_DATA_API_KEY`。TikTok 使用 [Display API](https://developers.tiktok.com/docs/en/display-api-overview)，将授权账号的令牌配置到 `RABIROUTE_TIKTOK_DISPLAY_ACCESS_TOKEN`。资料需要 `user.info.basic`，视频需要 `video.list`。列表页返回 `nextCursor` 时将该值原样作为下一次的 `cursor`。能力目录只显示配置状态。

## 采集

采集是**只读公开内容**，与发布的账号风险完全分开。它对接你自己部署的
[`Evil0ctal/Douyin_TikTok_Download_API`](https://github.com/Evil0ctal/Douyin_TikTok_Download_API)（Apache-2.0），不是平台官方接口。

在插件配置里填两项，凭据只存本地、不接受请求传入：

| 配置键 | 说明 |
| --- | --- |
| `collectBaseUrl`（或 `baseUrl`） | 你的采集服务地址，例如 `http://127.0.0.1:8000` |
| `collectApiKey`（或 `apiKey`） | 该服务的 API Key，可留空 |

部署该服务（上游默认把容器 80 端口映射到本机 8080）：

```powershell
docker run -d --name dtk -p 8080:80 evil0ctal/douyin_tiktok_download_api:latest
```

然后 `collectBaseUrl` 填 `http://127.0.0.1:8080`。

采集是**异步任务**：`collect/parse` 只返回 `taskId`，要再调 `collect/task/:taskId` 轮询，`pending` 为 `true` 时结果还没好。

能取：作品、作者、评论、音乐、话题、直播间、热榜、搜索结果，以及无水印视频和图集。

风险：该服务靠逆向请求签名工作，账号与 IP 风险由部署者承担；匿名只读他人公开内容比带登录态读取风险低，但不代表合规。
