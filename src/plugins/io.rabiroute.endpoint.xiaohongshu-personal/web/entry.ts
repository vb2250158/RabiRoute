import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { registerMessageEndpointRenderer, type EndpointWebModuleApi } from "../../../../ribiwebgui/src/messageEndpoints/registerMessageEndpointRenderer";
import { personalTranslations } from "../../../../ribiwebgui/src/messageEndpoints/personalTranslations";

export function activate(api: EndpointWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(personalTranslations);
  const disposers = api.instanceIds.map(id => registerMessageEndpointRenderer(
    api.forInstance(id), "xiaohongshu-personal", () => import("./AccountCard.vue")
  ));
  return () => {
    disposers.reverse().forEach(dispose => dispose());
    disposeTranslations();
  };
}
