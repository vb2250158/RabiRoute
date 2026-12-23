English | [简体中文](social-media-integration-assessment.md)

# Social platform messaging, publishing, and data

Open **Message services → Social platforms** or **Add message endpoint**. Of 17 platforms, 15 support publishing and six provide eight messaging options. Available actions depend on the active plugins. Messaging and publishing use separate permissions. Search for Hupu to post a video, Zhihu to post articles or videos, or “油管” to find YouTube. See [accounts and publishing](../src/plugins/io.rabiroute.manager.social-media/README_en.md).

`GET /api/social-media/capabilities` lists the implemented publication kinds, public data methods, inbox endpoint types, and local readiness. A platform may require an approved application and account authorization before those operations work.

## Platform coverage

| Platform | Messaging and interaction | Publishing and data |
| --- | --- | --- |
| Douyin | Enterprise inbox requires `enterprise.im`. Video comment reads and replies require `video.comment`. | The open platform provides video publishing and scoped account and video data. The installed integration and current authorization determine which calls are available. |
| WeChat Official Accounts | Secure callbacks receive follower messages. Customer service replies require the corresponding account permission. | The existing publishing integration supports articles. |
| Xiaohongshu | Mini Program customer service is a dedicated inbox with its own callback and reply window. The professional-account inbox has a separate partner approval path. | The existing publishing integration supports video and image posts. |
| Facebook Page | Messenger Page events and replies require an authorized Page and a reviewed Messenger app. | Publishing is unavailable. Page data and insights have their own permissions. |
| TikTok | Business messaging is restricted to eligible authorized accounts. Region-specific metadata events can arrive without message content. | The official Display API reads an authorized account's public profile, videos and metrics. Direct Post requires a separate grant and review. |
| YouTube | The Data API reads published video comments. Live chat uses its own API. | The Data API reads public videos and channels. The existing publishing integration supports video. |
| Bilibili | [Bilibili](../src/plugins/io.rabiroute.endpoint.bilibili/README_en.md) receives new direct messages, likes, replies and mentions via the experimental read-only web protocol. The same endpoint receives danmaku, gifts, likes and stream state. | Authorized [creator API](../src/plugins/io.rabiroute.manager.bilibili/README_en.md) for profile, articles, video upload and submission, categories, drafts and statistics. |
| Weibo | The fan service platform provides inbox automation. Its third-party authorization, callback and reply contracts need account verification. The official CLI reads received public comments. | The official CLI reads the account's own posts. The existing publishing tool supports video. |

Official references: [Douyin enterprise inbox](https://open.douyin.com/platform/resource/docs/ability/enterprise-account-open-ability/message-solution/), [Douyin comments](https://open.douyin.com/platform/resource/docs/ability/interaction-management/video-comment-management-solution/), [WeChat Official Account messages](https://developers.weixin.qq.com/doc/service/guide/product/message/Receiving_standard_messages.html), [Xiaohongshu Mini Program support](https://miniapp.xiaohongshu.com/doc/DC186586), [Meta Page webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-pages/), [TikTok Display API](https://developers.tiktok.com/docs/en/display-api-overview), [TikTok Business Messaging](https://business-api.tiktok.com/portal/docs/business-messaging-api-get-started/v1.3), [YouTube Data API](https://developers.google.com/youtube/data/reference/rest), [Bilibili Open Platform](https://open.bilibili.com/doc/), and [Weibo fan service](https://kefu.weibo.com/faqdetail?id=15589).

## Production checks

Each account needs an official grant, the platform's callback verification where applicable, and a readback of the original account and reply. A local signed-callback fixture or a successful plugin build verifies the Rabi integration. A live platform account is needed to verify actual production delivery and provider limits.

The [publishing and public data plugin](../src/plugins/io.rabiroute.manager.social-media/README_en.md) describes the existing browser-based publishing tool, official public data reads, and separate collection service. Check the exact account and content before publishing. Use the platform or the original delivery receipt to resolve uncertain sends before retrying.
