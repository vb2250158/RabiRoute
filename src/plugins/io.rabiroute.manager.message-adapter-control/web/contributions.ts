import { type WebContributionApi, registerContributionPages } from "../../../../ribiwebgui/src/pluginWebContributionApi";

export function activateMessageAdapterControl(api: WebContributionApi): readonly (() => void)[] {
  return registerContributionPages(api, [{
    routeId: "route.adapters", rendererId: "builtin.web-page.adapters.v1",
    loader: () => import("./pages/RouteConfigPage.vue"),
    // Compatibility entry for existing Route links and routes without a persona.
    paths: [{ path: "/routes/:id/adapters", title: "消息" }, { path: "/routes/:id?", title: "消息" }],
    requirements: ["gateway.diagnostics"],
  }, {
    routeId: "global.message-accounts", rendererId: "builtin.web-page.message-accounts.v1",
    loader: () => import("../../../../ribiwebgui/src/messageServices/pages/MessageServicesPage.vue"),
    paths: [{ path: "/message-accounts", title: "消息服务" }],
    navigation: { resolvePath: () => "/message-accounts", allowedSlots: ["route-primary"], allowedIcons: ["mdi-message-text-outline"] }
  }]);
}
