import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { registerMessageEndpointRenderer, type EndpointWebModuleApi } from "../../../../ribiwebgui/src/messageEndpoints/registerMessageEndpointRenderer";
import { pluginTranslations } from "./translations";

export function activate(api: EndpointWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerMessageEndpointRenderer(
    api.forInstance(instanceId), "bilibili", () => import("./BilibiliEndpointCard.vue")
  ));
  return () => {
    for (const dispose of disposers.reverse()) dispose();
    disposeTranslations();
  };
}
