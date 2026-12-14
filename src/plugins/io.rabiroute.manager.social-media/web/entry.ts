import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import type { TrustedWebPageRegistration } from "../../../../ribiwebgui/src/pluginPages";
import { pluginTranslations } from "./translations";

type Api = {
  instanceIds: readonly string[];
  forInstance(id: string): { registerPage(input: Omit<TrustedWebPageRegistration, "instanceId" | "pluginId">): () => void };
};

/** One page for every platform the publishing tool actually serves. */
export function activate(api: Api & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(id => api.forInstance(id).registerPage({
    routeId: "global.social-publish", rendererId: "builtin.web-page.social-publish.v1",
    loader: () => import("./pages/SocialPublishPage.vue"),
    paths: [{ path: "/social-publish", title: "社媒投稿" }],
    navigation: { resolvePath: () => "/social-publish", allowedSlots: ["utility"], allowedIcons: ["mdi-share-variant"] }
  }));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}
