import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { mailboxTranslations } from "./mailboxTranslations";
import { eventTranslations } from "./eventTranslations";
import { registerMessageEndpointRenderer, type EndpointWebModuleApi } from "../../../../ribiwebgui/src/messageEndpoints/registerMessageEndpointRenderer";

export function activate(api: EndpointWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations({
    en: { ...pluginTranslations.en, ...mailboxTranslations.en, ...eventTranslations.en },
    ja: { ...pluginTranslations.ja, ...mailboxTranslations.ja, ...eventTranslations.ja }
  });
  const disposers = api.instanceIds.map(instanceId => registerMessageEndpointRenderer(
    api.forInstance(instanceId), "email", () => import("./messageEndpoints/EmailEndpointCard.vue")
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}
