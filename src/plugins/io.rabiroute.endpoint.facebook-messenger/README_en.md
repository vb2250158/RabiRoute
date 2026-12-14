[简体中文](README.md)

# Facebook Page Messenger

Add Facebook Page Messenger from **Message services → Add message endpoint → Social platforms**. Save the endpoint, then enter the Page ID, Page access token, Meta app secret and your webhook verify token. RabiRoute verifies the Page identity and stores the secrets in protected local credential storage. Link the endpoint to a role in that role's **Message connectors**.

In your Meta developer dashboard, enable the Messenger webhook for the Page object, subscribe to `messages`, and subscribe the app to the Page. Map the local callback address shown on the card to an HTTPS endpoint Meta can reach, then enter the same verify token in Meta. The Page needs `pages_messaging`. Public access also depends on the Meta app's review and release status. [Meta Webhooks](https://developers.facebook.com/docs/messenger-platform/webhooks/)

Signed Page messages are recorded by Page and sender. Text can be replied to through the same conversation. Attachments preserve a message placeholder. Echoes and unrelated Pages do not trigger a role. Conversation identifiers are shaped like `fbm:<page-id>:<page-scoped-user-id>`. Success requires the real platform message ID. If the connection breaks before acknowledgement, check the original receipt.

This connector is experimental pending live callback, receive and reply acceptance with an authorized Page. Page posting and analytics use separate APIs. See [Page Feed](https://developers.facebook.com/docs/graph-api/reference/page/feed/) and [Insights](https://developers.facebook.com/docs/insights/overview) for their permissions.
