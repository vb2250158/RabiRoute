import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { registerMessageEndpointRenderer, type EndpointWebModuleApi } from "../../../../ribiwebgui/src/messageEndpoints/registerMessageEndpointRenderer";
import { pluginTranslations } from "./translations";

export function activate(api: EndpointWebModuleApi & WebTranslationModuleApi): () => void {
  const disposers = [api.registerTranslations(pluginTranslations)];
  for (const instanceId of api.instanceIds) {
    disposers.push(registerMessageEndpointRenderer(api.forInstance(instanceId), "wechat-official-account",
      () => import("./messageEndpoints/WechatOfficialAccountCard.vue")));
  }
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}
