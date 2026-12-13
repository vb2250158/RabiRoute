# 社媒发布

把内容发布到中文社媒与视频平台。基于 [`dreammis/social-auto-upload`](https://github.com/dreammis/social-auto-upload)（MIT）的 `sau` CLI。

## 它做什么，不做什么

**能做**：把一个视频、一组图文或一篇文章发布到指定平台，可带账号名、标题、简介、标签和定时时间。

**不做**：收发私信、自动回复评论。中文平台没有可用于此的合法通道，原因与证据见 [社媒接入调研结论](../../../docs/social-media-integration-assessment.md)。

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
| POST | `/api/social-media/publish` | 发布一条内容，真实外发 |
| GET | `/api/social-media/collect/status` | 报告采集服务是否配置、是否可达 |
| POST | `/api/social-media/collect/parse` | 提交一条抖音/TikTok 链接，返回任务 ID |
| GET | `/api/social-media/collect/task/:taskId` | 读取一次采集任务结果 |

`publish` 必填 `platform`、`kind`、`account`、`title`，并按 `kind` 提供 `file`（视频）、`images`（图文）或 `contentFile`（文章）。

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
