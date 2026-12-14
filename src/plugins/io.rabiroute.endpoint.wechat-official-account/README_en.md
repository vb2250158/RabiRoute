English | [简体中文](README.md)

# WeChat Official Account endpoint

Add the account under **Message services → Add endpoint → Social platforms → WeChat Official Account**, then link it to a role. The endpoint accepts secure-mode callbacks and sends role replies from the same Official Account to the original user conversation. An Official Account uses different credentials from a personal WeChat account.

## Setup

1. Enter the Official Account AppID and callback port in the card. Port 0 selects an available port and the card shows the resulting address.
2. Supply the secrets through the host's protected environment for the RabiRoute process. Replace `WX0123456789ABCDEF` with the upper-case AppID in the variable names. The route and front end store or show only the public AppID and callback settings.
   - `RABI_WECHAT_OA_WX0123456789ABCDEF_TOKEN` matches the token in the Official Account console.
   - `RABI_WECHAT_OA_WX0123456789ABCDEF_AES_KEY` is the 43-character EncodingAESKey from the Official Account console.
   - `RABI_WECHAT_OA_WX0123456789ABCDEF_APP_SECRET` enables fetching the customer-service access token.
3. Save and enable the endpoint. Forward the configured HTTPS proxy to the local callback address shown in the card. Register that URL in secure mode in the Official Account console and check the verified state in RabiRoute. Callback verification confirms the inbound configuration. WeChat enforces customer-service permissions, IP allowlisting, and the user interaction window.
4. Send a message from an authorized test user, confirm the original conversation in Rabi's message history, and check the recipient's reply in WeChat.

## Capabilities and verification

- Receives text, image, voice, video, location, and link messages from callbacks. Non-text messages carry their event type and WeChat MediaId when present. Direct media downloads are pending.
- Text replies use the customer-service API. Its success response acknowledges acceptance without a message ID. Check the original receipt after an ambiguous connection failure.
- Article publishing uses separate Official Account permissions. The upstream APIs include `/cgi-bin/draft/add`, `/cgi-bin/freepublish/submit`, and `/cgi-bin/freepublish/get`. WeChat also offers account and article analytics APIs. This endpoint has no article publishing or analytics operations yet. Publishing to WeChat Channels belongs to a separate platform.
- Callback and reply behavior is verified with isolated fixtures. Live verification needs an authorized account and public HTTPS callback.

[WeChat Official Account developer documentation](https://developers.weixin.qq.com/doc/service/guide/) · [Secure callback configuration](https://developer.cloud.tencent.cn/article/1182260)
