[English](social-media-integration-assessment_en.md) | 简体中文

# 社媒消息端、发布与数据接入

调研时间 2026-12-14。三路并行 Agent 独立核实，关键结论均经本机 `Invoke-WebRequest` 实测复核。

## 一、接入范围

从「消息服务 → 社媒平台」或「添加消息端」选择平台。17 个平台中有 15 个提供投稿入口，6 个提供共 8 种消息端。平台只显示已实现且当前插件可用的入口。消息和投稿分别授权。搜「虎扑」可发视频，搜「知乎」可发文章或视频，搜「油管」可找到 YouTube。详见[账号与投稿](../src/plugins/io.rabiroute.manager.social-media/README.md)。

内容发布和公开数据由社媒能力接口提供。`GET /api/social-media/capabilities` 按平台返回本版本实现的发布类型、公开数据入口和私信端类型，以及本机可核实的依赖与连接状态。平台有官方文档也可能需要应用审核、账号授权与实际部署。

| 平台 | 私信 | 评论 | 发布 | 采集 |
| --- | --- | --- | --- | --- |
| B站 | [哔哩哔哩](../src/plugins/io.rabiroute.endpoint.bilibili/README.md) 接收新私信，实验性网页接口只读 | 收到的赞、回复和 @。同一消息端可接收弹幕、礼物、点赞和开播下播 | [开放平台](../src/plugins/io.rabiroute.manager.bilibili/README.md)授权专栏投稿、视频上传和投稿 | 账号资料、分区、稿件列表、审核详情和统计 |
| 抖音 | 审核通过的企业号，`enterprise.im` | `video.comment` 需申请 | 开放平台提供视频发布 | 公开链接采集与已授权数据是独立链路 |
| 小红书 | 小程序客服有消息接收与回复接口，普通专业号私信待核实 | 待核实公开接口 | 当前发布工具提供视频与图文 | 待落实正式数据来源 |
| 微博 | 粉丝服务平台提供开放消息接口，回调合同和开通条件待实测 | 官方 CLI 读取收到的公开评论 | 当前发布工具提供视频 | 官方 CLI 读取当前账号发表的微博 |
| 微信公众号 | 公众号用户消息回调和客服回复 | 待核实 | 当前发布工具提供图文 | 待落实账号数据接入 |
| Facebook Page | Messenger Page 消息回调和 Send API | 独立于私信 | 当前投稿工具未接入 | 页面和洞察接口需要相应权限 |
| YouTube | 当前未发现面向常规 API 应用的私信接口 | Data API 提供公开评论，直播聊天另算 | 当前发布工具提供视频 | Data API 可读取公开视频和频道 |
| TikTok | 商业账号可申请 Business Messaging，部分地区回调仅包含事件摘要 | 作品统计包含评论数 | Direct Post 需对应发布权限及审核 | Display API 可读授权用户的公开资料与视频 |

平台来源：[B站开放平台](https://open.bilibili.com/doc/)、[抖音企业私信](https://open.douyin.com/platform/resource/docs/ability/enterprise-account-open-ability/message-solution/)、[抖音评论管理](https://open.douyin.com/platform/resource/docs/ability/interaction-management/video-comment-management-solution/)、[小红书小程序客服](https://miniapp.xiaohongshu.com/doc/DC137160)、[微博粉丝服务](https://kefu.weibo.com/faqdetail?id=15589)、[微信公众号普通消息](https://developers.weixin.qq.com/doc/service/guide/product/message/Receiving_standard_messages.html)、[Meta Page 消息回调](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-pages/)、[YouTube Data API](https://developers.google.com/youtube/data/reference/rest)。

## 二、被证伪的关键假设

调研推翻了三条常见判断，记录下来避免后人重复踩坑：

1. **`Nemo2011/bilibili-api` 已被律师函关停。** README 现为《侵权告知函》，仓库 `isArchived: true`，代码全部删除。使用它等于把法律风险引进项目。
2. **`NanmiCoder/MediaCrawler`（72010 star）已被平台合规通知清场。** 2026-12-08 归档只读，默认分支改名 `deprecated`，全部代码删除，仅留公告。原许可证本就是"非商业学习"，不可商用。
3. **`wangrongding/social-auto-upload` 仓库不存在（404）。** 真实仓库是 `dreammis/social-auto-upload`（17499 star，MIT，2026-11-27 活跃）。

## 三、能力边界

### 发布（可落地）

采用 `dreammis/social-auto-upload`（MIT）的 CLI。实测其 README 覆盖 douyin、xiaohongshu、bilibili、kuaishou、tencent（视频号）、wechat（公众号）、zhihu、tiktok、youtube。

**技术本质**：浏览器自动化 + cookie 登录态，非官方 API。作者明确说明没有"只填表不发布"模式，因此**必须人工确认后才执行**。

### 采集（可落地）

- 抖音：`Evil0ctal/Douyin_TikTok_Download_API`（Apache-2.0，21897 star，2026-12-06 活跃），自带 MCP server。
- B站 / 小红书：高风险，仅建议只读且限少量。

### 私信与评论

消息端按平台授权接收事件，复用 Rabi 的角色绑定、消息记录和发送规则，回复使用收到消息的原账号与原会话。直播弹幕、评论和私信分别记录来源。没有验证可用协议时，目录只展示已有能力和接入缺口。

## 四、风险分级

| 做法 | ToS | 风险 |
| --- | --- | --- |
| 官方开放平台（微博/抖音/B站发布） | 合规 | 无，但有配额 |
| sau 浏览器自动化发布 | 违规 | 中—高，风控作用于账号 |
| 匿名读公开内容 | 违规（绕过风控） | 低—中，难归因到账号 |
| 带 cookie 读私密内容 | 明确违规 | 中—高 |
| 小红书任何自动化 | 明确违规 | 高，赛道正被系统清场 |

## 五、对 RabiRoute 的影响

1. 有平台消息协议的接入点各自注册为消息端，独立管理账号、接收能力和回复合同。
2. 发布与数据读取保留已存在的调用路径，与消息端共同使用平台目录。
3. 只有平台账号的真实收发和回执通过验收后，才把对应的消息端标为 `verified`。

## 六、未核实项

- 快手、知乎开放平台能力范围（全站 JS SPA，静态抓取只得壳页）。
- 视频号是否存在独立内容发布 OpenAPI（`/doc/channels/API/` 静态确认为微信小店电商接口）。
- 抖音企业号现有应用的授权、回调与原路回复实测。
- 微博粉丝服务平台的新应用开通条件、实际回调和回复合同。
- `sau` 各平台实际发布成功率与封号案例，未真实运行验证。
