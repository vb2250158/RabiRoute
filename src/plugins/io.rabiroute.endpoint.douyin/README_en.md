[简体中文](README.md)

# Douyin Business message endpoint

Add **Douyin Business** in **Message Services → Add message endpoint → Social platforms**, then link it to a role. An authorized enterprise app can receive `receive_msg` text DMs and reply through the original account. The endpoint is experimental and needs acceptance with an authorized platform app.

1. Enter the app Client Key and the enterprise Open ID returned by OAuth.
2. Choose a local credential reference, such as `MY_ACCOUNT`. Configure the existing local credential environment for RabiRoute with `RABIROUTE_DOUYIN_MY_ACCOUNT_CLIENT_SECRET` and `RABIROUTE_DOUYIN_MY_ACCOUNT_ACCESS_TOKEN`. The Route stores only the reference. Rotate access tokens through that local credential entry.
3. Set a port or use `0` for an assigned port. Forward the existing public HTTPS `/douyin` endpoint to the local listener shown on the card. Verify it and subscribe to `receive_msg`. Preserve the raw body, `X-Douyin-Signature` and `Msg-Id` headers.
4. Send a new DM using an authorized test account and verify the message history, role delivery and original conversation reply.

Listening and receiving a signed DM have distinct statuses. This endpoint handles DM text. App admission, send quotas, video publishing, comment management and data access each follow platform permission. The platform can omit a native message ID on success. The send operation records provider acknowledgment. The send API has no documented caller idempotency key. If the network or provider response is uncertain, check the original receipt and conversation before retrying.

[Enterprise DM contract](https://open.douyin.com/platform/resource/docs/ability/enterprise-account-open-ability/message-solution/) · [Webhooks](https://open.douyin.com/platform/resource/docs/develop/webhooks/summarize/) · [Send a DM](https://open.douyin.com/platform/resource/docs/openapi/enterprise-open-ability/message-management-enterprise/message-to-user/)

## Video metrics and comments

Discover these operations in the RabiRoute API directory. They use the authorized account attached to the selected endpoint. The path includes `gatewayId`. For a nested route, specify `routeId` in the query.

- `manager.douyin.video-metrics.read` reads current metrics for up to ten public videos owned by that account. Requires `video.data`.
- `manager.douyin.video-comments.list` reads comments by video ID and the original page cursor. Requires enterprise `video.comment`.
- `manager.douyin.video-comments.reply` takes the video ID, original comment ID and reply text. A confirmed response includes the native reply ID. Inspect the original comment thread after an uncertain outcome.

Douyin's documentation currently shows enterprise comment-list applications as paused. Already authorized accounts can verify their existing permissions. [Video metrics](https://open.douyin.com/platform/resource/docs/openapi/video-management/douyin/search-video/video-data/) · [List comments](https://open.douyin.com/platform/resource/docs/openapi/enterprise-open-ability/comment-management-enterprise/comment-list/) · [Reply to a comment](https://open.douyin.com/platform/resource/docs/openapi/enterprise-open-ability/comment-management-enterprise/video-comment-reply/)
