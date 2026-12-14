[简体中文](README.md)

# Bilibili Inbox

Open Message Services → Add message endpoint → Social platforms → Bilibili Inbox via localhost or HTTPS. Add the endpoint, verify your UID and SESSDATA, then link your role. Only supply the single session value on a trusted host. It grants account access. Never send cookies or secrets to chat. Credentials are encrypted locally per route. Remove the local authorization to stop sync and sign out of Bilibili to invalidate the session.

This experimental read-only connector uses the website inbox protocol, which may change. It polls new direct messages, likes, replies and mentions every minute from authorization onward. It never marks items read, sends replies or imports old conversations. Aggregated likes lack individual timestamps. Incomplete pages retain their cursor and uncertain deliveries are deduplicated. Use Bilibili Live for danmaku.

[Community DM reference](https://github.com/xrr2016/bilibili-API-collect-backup/blob/master/docs/message/private_msg.md) · [Interactions](https://github.com/pskdje/bilibili-API-collect/blob/main/docs/message/msg.md)
