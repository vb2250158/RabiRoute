[简体中文](README.md)

# TikTok Business messaging

Select **TikTok Business** under **Message services → Add message endpoint → Social platforms**. Save it, then enter the App ID, App Secret, OAuth Business ID and access token for a TikTok Business Account with Business Messaging API access. Setup checks access to the account's private conversations and holds the secrets in protected local storage. [TikTok setup](https://business-api.tiktok.com/portal/docs/business-messaging-api-get-started/v1.3)

Expose the local callback through an HTTPS address reachable by TikTok and subscribe the developer app to `DIRECT_MESSAGE`. Signed `im_receive_msg` callbacks must match the configured application and Business Account before forwarding to the linked role. The connector skips self-sent messages, unrelated accounts and `im_receive_msg_eu` notifications that carry only metadata. [Webhook signature](https://developers.tiktok.com/docs/en/webhooks-verification) · [Inbound field reference](https://www.petworldai.com/project/tiktok-business-api/1832190670631937.html)

Replies use the conversation identifier in the RabiRoute record and the original Business Account. Success requires the real message ID. Interrupted requests retain an uncertain outcome. [Reply API](https://business-api.tiktok.com/portal/docs/send-a-message-to-a-conversation/v1.3)

This connector is experimental pending acceptance with an authorized Business Account and regional callback constraints. Public video and photo publishing uses the separate [Content Posting API](https://developers.tiktok.com/docs/en/content-posting-api-get-started). Profile and video data use the [Display API](https://developers.tiktok.com/docs/en/display-api-overview).
