[English](README_en.md) | 简体中文

# 社媒发布与数据

把内容发布到中文社媒与视频平台。基于 [`dreammis/social-auto-upload`](https://github.com/dreammis/social-auto-upload)（MIT）的 `sau` CLI。

## 平台账号与能力

打开 **消息服务 → 社媒平台**，或在「添加消息端」里按平台名搜索。搜「虎扑」可进入视频投稿，搜「知乎」可选择文章或视频，搜「油管」可找到 YouTube。同一平台下可以分别管理消息账号、登录投稿和查看可查询的数据。添加消息账号后，在角色配置中关联消息端。各平台的权限和接入现状见 [社媒接入调研](../../../docs/social-media-integration-assessment.md)。

选择「登录与投稿」后，可选已保存的投稿别名，也可输入新别名。旧版 YouTube 资料没有保存别名时，请手动输入原别名，下次登录成功后即可从列表选择。B 站和 X 使用各自最近登录的本机账号。投稿前请检查登录态。仅投稿的平台不会创建消息连接。

抖音与小红书的个人号私信通过各自的消息端桥接。企业号私信和小程序客服沿用独立的官方接入。桥接连接状态只代表桥接可用。投稿页需要单独检查发布账号的登录态。

使用 `#/social-publish?platform=douyin&account=creator_1` 或 `#/social-publish?platform=xiaohongshu&account=creator_1` 打开指定投稿账号。别名由 1–64 个汉字、英文字母或数字组成，第二位起还可用下划线和连字符。打开链接只预选账号。切换平台或账号会清空本页的投稿草稿、二维码和检查结果。

`GET /api/social-media/capabilities` 返回平台搜索词 `aliases`、消息端 `messageEndpoints`、投稿别名 `publishing.accounts`、各类投稿的必填参数 `publishing.requiredFields` 和数据查询能力 `publicData`。投稿工具和登录组件分别报告可用性。账号别名仅用来选择本机资料，登录状态需单独检查。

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
| X | | ✓ | |

平台清单与每种形态都按 `sau <平台> --help` 实测子命令核对，不按上游宣传声明。`facebook`、`facebook-page`、`instagram` 帮助里有平台名但没有任何上传子命令，因此不列入可发布平台——声明它们只会产生调用即失败的入口。

TikTok 由仓库自带的 Chrome 上传器完成，没有 `sau` 子命令，因此不在本插件范围内。

**X 没有 `sau` 子命令**，它由本插件的浏览器投稿页驱动：登录态存在登录插件自己的加密存储里，投稿时在 X 的 compose 页面填入文字和媒体。因此 X 的 `account` 不是 `sau` 的账号名。

## 安装

本插件不打包该 CLI。Rabi 把一个独立解释器放在组件目录（`%LOCALAPPDATA%\RabiRoute\components\sau`），不改动系统 Python：

```powershell
# 源码与独立虚拟环境
git clone --depth 1 https://github.com/dreammis/social-auto-upload.git `
  "$env:LOCALAPPDATA\RabiRoute\components\sau\src"
py -3.12 -m venv "$env:LOCALAPPDATA\RabiRoute\components\sau\.venv"
uv pip install -e "$env:LOCALAPPDATA\RabiRoute\components\sau\src" `
  --python "$env:LOCALAPPDATA\RabiRoute\components\sau\.venv\Scripts\python.exe"
```

该 CLI 必须用 Python `>=3.10,<3.13`。`uv pip install --system` 会挑中系统里恰好可用的解释器（本机曾选中一个没有写权限的 3.13），所以始终显式指定虚拟环境。

首次安装时将源码目录的 `conf.example.py` 复制为同目录的 `conf.py`，保留模板中的浏览器和调试设置。确认 `BASE_DIR` 指向该源码目录，登录模块与投稿工具均使用其下的 `cookies` 子目录。更新时保留原配置并比对新增字段。安装与组件匹配的浏览器后，先运行虚拟环境里的 `sau douyin upload-note --help` 和 `sau xiaohongshu upload-video --help` 检查依赖，再刷新投稿页。

每个平台首次使用前要先登录并保存会话。统一入口是 `POST /api/social-media/login`（参数 `platform`、`account`）：

- 8 个 `sau` 平台（抖音、小红书、快手、视频号、微博、百家号、支付宝、虎扑）以异步会话运行，二维码通过 `GET /api/social-media/login/status?sessionId=` 读取，不用一个 HTTP 请求等到扫码结束。
- **X** 走共享的浏览器登录宿主（`manager.login-browser@1`），没有二维码：`x.com/i/flow/login` 只提供手机号、Google、Apple 或邮箱+密码，卡片会如实提示在弹窗里完成登录。
- **哔哩哔哩** 的 `sau login` 会转给 `biliup`（需要本地交互终端，不一定装了），所以统一入口改用 B 站自己的通行证扫码接口：`POST /api/social-media/login` 直接出二维码，手机扫码确认后把会话写入查重与投稿读取的 `bilibili-inventory/credential.json`（同账号的 `buvid3` 会保留）。

统一使用 `GET /api/social-media/check?platform=&account=` 检查账号。B 站、X 和 YouTube 分别核验对应的本机登录资料。其他使用 `sau` 的平台也可以运行 `sau <平台> check --account <账号>`。

## 在 YouTube Studio 登录

1. 在社媒投稿页选择 YouTube，填写账号别名并点击「打开专属 Chrome」。也可以用 `#/social-publish?platform=youtube&account=creator_1` 预选账号。每个别名使用一份独立的 Chrome 资料。请在运行 Rabi 的电脑上操作。
2. 在专属 Chrome 中手动登录 Google，进入 YouTube Studio，确认要投稿的频道，再关闭该账号的所有专属窗口。Rabi 不接收 Google 密码，也不会导入日常浏览器的登录资料。
3. Rabi 重新打开这份资料并核验频道。看到登录成功后，点击检查登录态可核对频道 ID。关窗时尚未登录、没有频道或网络故障都会提示具体原因。

在 Windows 上，如果取消登录或重启 Rabi 后专属窗口仍然开着，用相同别名再次点击「打开专属 Chrome」即可继续。Rabi 会等待该账号的专属窗口全部关闭。日常使用的 Chrome 和其他别名的窗口可以保持打开。

本机会话由 Chrome 保管，Rabi 仅在该别名的资料目录旁记录已核验的频道 ID。取消登录会停止本次核验，保留已打开的窗口和本机登录资料。需退出 Google 时，在专属窗口中退出。切换频道后请重新登录并确认。核验时频道不一致会停止投稿。

`GET /api/social-media/capabilities` 中的 `publishing.loginMethod` 为 `chrome-profile`。登录、检查和投稿使用相同的别名。没有启用过专属资料的旧账号可继续使用原有 `sau` 会话。使用专属资料时请在 Studio 内安排定时发布。投稿未收到视频链接时，先到 Studio 的「内容」列表核对，避免重复提交。

## 投稿前查重（仅哔哩哔哩）

发布 CLI 没有列稿命令，所以“这一期是不是已经投过”要单独查。本插件提供只读的
`bilibili/inventory`：它用 `bilibili-api-python` 读当前账号创作中心的稿件列表，只读、不外发。

- 凭据：`<数据目录>/bilibili-inventory/credential.json`，字段 `sessdata`、`bili_jct`、`dedeuserid`。
  也可用 `RABIROUTE_BILIBILI_INVENTORY_CREDENTIAL` 指向别处。
- 解释器：优先 Rabi 自己的 `components\bilibili-inventory\.venv`，其次 `RABIROUTE_BILIBILI_PYTHON`
  指定的路径。该 SDK 还需要一个 HTTP 客户端（`curl_cffi`），缺了会明确报错而不是返回空列表。
- 数据目录：默认 `%LOCALAPPDATA%\RabiRoute\data`，可用环境变量 `RABIROUTE_DATA_ROOT` 或插件配置
  `inventoryDataRoot` 覆盖。插件上下文不提供数据目录，也不回退到工作目录——那里是安装根。

**查重必须给它足够的窗口。** 只取第一页很少几条就可能漏掉本期稿件并回答“没投过”。带 `keyword`
时一律按 SDK 允许的最大页宽查询，并遍历到账号最后一条；`available:false` 表示凭据、解释器或
分页一致性无法确认，此时**不能**把结果当成“没有重复”。

## B 站投稿（不经 `sau`）

B 站是唯一一个字段表达力不足的平台：`sau` 转发给 `biliup`，只接受标题、简介、标签和一张封面。
本项目要求的双比例封面、AI 合成声明、原创/来源互斥和禁止转载，那条链路都表达不了。

因此 B 站投稿走 `POST /api/social-media/bilibili/videos`，由 `bilibili-api-python` 的
`VideoUploader` 直接提交：

| 字段 | 说明 |
| --- | --- |
| `file`、`title`、`desc`、`tid`、`tags` | 标题 ≤ 80 字，简介 ≤ 2000 字，1–10 个标签 |
| `cover` | 必填，主封面 |
| `cover43` | 4:3 首页封面（`sau` 无此字段） |
| `original`、`source` | 原创与转载互斥；转载必须给来源，原创不得带来源 |
| `noReprint` | 禁止转载，默认开 |
| `neutralMark` | 创作者声明，AI 合成内容写 `含AI生成内容` |
| `delayTime` | 定时发布 Unix 秒，需 ≥2 小时且 ≤15 天 |

[B 站消息端的 Agent Send](../io.rabiroute.endpoint.bilibili/README.md#agent-send) 复用同一个投稿服务。它会先核实 UID 并检查全部稿件，清单不完整或命中标题时停止。两张封面分别上传，AI 合成声明写入结构化字段。未标记 AI 时不会自动添加声明。

投稿会真实送审。超时、进程异常或没有可用 BV 号时，先用 `bilibili/inventory` 核对原稿件，避免重复投稿。`bilibili/videos` 可传 `expectedUid`，上传前核对账号和全部稿件，已有匹配标题时停止。

## 删除本次 B 站稿件

在社媒投稿页收到完整回执后，点「删除这条稿件」。核对投稿账号、标题和 BV 号后再确认。**删除不可恢复**。需要本人验证时，在 B 站创作中心完成验证，再回到此页重新核对。

调用 `manager.social-media.bilibili.video.delete` 时，用原投稿回执和创作中心清单填写 `expectedUid`、`aid`、`bvid`、`title`。只有平台返回成功且复查同一账号的完整清单已无此稿件，才返回 `deleted: true`。结果待确认时只重新查稿。

其余 13 个平台仍走 `publish`（`sau`）。

## 各平台独有的字段

`publish` 只接受该平台该形态**真实存在**的字段。传了它表达不了的字段会明确报错，而不是静默丢弃——
丢掉一个 AI 声明或一张竖版封面会改变实际发布内容，属于合规问题。

| 平台 | 独有能力 |
| --- | --- |
| 微信视频号 | `thumbnailLandscape` / `thumbnailPortrait` 双比例封面、`shortTitle`、`category`、`draft` 存草稿、`collection` |
| 知乎 | `--originality` **必填**；`videoMark`（AI/虚构/营销/转载/个人观点）；标题 5–50 字 |
| 大鱼号 | `category`、`source`（AI 声明等）、`thumbnail` **三项必填**；`sourceUrl`；标题 5–60 字 |
| 雪球 | `declaration` **必填**（`本文包含AI生成内容`）；`visibility` 公开/私人 |
| 微信公众号 | `originality`、`noBroadcast` 不群发、`author`、`digest` |
| YouTube | `visibility` 三档、`playlist` |
| 微博 | 标题 ≤ 30 字；`collection` |
| 小红书 | 标题 ≤ 20 字 |
| 虎扑 | 标题 4–40 字 |

上述规则全部取自各平台 `sau <平台> upload-<形态> --help` 的实际签名，并用真实 CLI 的参数解析器验证过
（错误只会是“文件不存在”，不会是“unrecognized arguments”）。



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
| POST | `/api/social-media/login` | 打开平台自己的登录页面并保存会话，由 Rabi 管浏览器生命周期 |
| GET | `/api/social-media/check?platform=&account=` | 查询某账号的会话是否仍有效 |
| GET | `/api/social-media/bilibili/inventory` | 只读列出本账号 B 站稿件，用于投稿前查重 |
| POST | `/api/social-media/bilibili/videos` | 提交一条视频稿件（完整字段：双封面、AI 声明、原创/来源、禁转、定时） |
| POST | `/api/social-media/bilibili/videos/delete` | 核对投稿账号与编号，删除一条已确认的稿件并复查清单 |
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
