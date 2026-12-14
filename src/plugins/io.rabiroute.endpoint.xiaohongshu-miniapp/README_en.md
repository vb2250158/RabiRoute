English | [简体中文](README.md)

# Xiaohongshu Mini Program support endpoint

Add **Xiaohongshu Mini Program Support** under **Message services → Add endpoint → Social platforms** and link it to a role. The role replies via the original Mini Program and user OpenID when a user contacts support from the Mini Program.

1. Enter the Mini Program AppID and callback port. Port 0 selects an available port and the card shows the listening address.
2. Supply `RABI_XHS_MINIAPP_<UPPERCASE_APPID>_TOKEN`, `RABI_XHS_MINIAPP_<UPPERCASE_APPID>_AES_KEY`, and `RABI_XHS_MINIAPP_<UPPERCASE_APPID>_APP_SECRET` in the protected RabiRoute process environment. These values come from the Mini Program console. The route and Web state hold only non-sensitive callback settings.
3. Register an HTTPS callback in the Mini Program console and proxy it to the local callback address. Confirm the callback shows as verified after saving.
4. Send a support message from a test account and confirm the original conversation and reply. The platform allows replies within 48 hours of receiving a user message.

Inbound callbacks cover text, images, videos, products, and orders and preserve media and business references. Customer-service text replies return the platform's acknowledgement. General or creator-account DMs, note and video publishing, and note analytics use separate platform contracts.

The encrypted callback and mocked customer-service API have isolated fixture coverage. The official request body example omits public request parameters. The connector places `app_id` and `access_token` in the query string, which needs live verification against an authorized Mini Program sandbox.

[Message callbacks](https://miniapp.xiaohongshu.com/doc/DC577113) · [Message encryption](https://miniapp.xiaohongshu.com/doc/DC519884?path=/third/api-3rd-doc/msgCrypt) · [Customer-service messages](https://miniapp.xiaohongshu.com/doc/DC897608) · [Customer-service send API](https://miniapp.xiaohongshu.com/doc/DC234367)
