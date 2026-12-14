import { registerMessageEndpointRenderer, type EndpointWebModuleApi } from "../../../../ribiwebgui/src/messageEndpoints/registerMessageEndpointRenderer";

import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
export function activate(api: EndpointWebModuleApi & WebTranslationModuleApi): () => void {
  const unregister = api.registerTranslations({
    en: { "哔哩哔哩消息": "Bilibili Inbox", "接收 B 站新私信、收到的赞、回复和 @ 消息（只读）": "Bilibili direct messages, likes, replies and mentions (read only)", "仅接收新私信、赞、回复和 @。请在本机或 HTTPS 页面授权，登录凭据仅在本机加密保存。": "Receive new direct messages, likes, replies and mentions. Connect via localhost or HTTPS. Credentials are encrypted locally." },
    ja: { "哔哩哔哩消息": "Bilibili メッセージ", "接收 B 站新私信、收到的赞、回复和 @ 消息（只读）": "Bilibili の新着 DM、いいね、返信、メンションを受信（読み取り専用）", "仅接收新私信、赞、回复和 @。请在本机或 HTTPS 页面授权，登录凭据仅在本机加密保存。": "新着 DM、いいね、返信、メンションを受信します。localhost または HTTPS で認証してください。認証情報はローカルで暗号化されます。" }
  });
  const disposers = api.instanceIds.map(instanceId => registerMessageEndpointRenderer(
    api.forInstance(instanceId), "bilibili-inbox", () => import("./BilibiliInboxEndpointCard.vue")
  ));
  return () => { for (const dispose of disposers.reverse()) dispose(); unregister(); };
}
