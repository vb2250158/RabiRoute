import { isWebPageRouteActive, type WebPageCatalogState } from "./pluginPages";

export const roleServicesTitle = "角色服务";
export const roleServicesTabs = [
  { id: "roles", routeId: "route.overview", title: "角色列表", icon: "mdi-view-dashboard-outline" },
  { id: "chat", routeId: "route.overview", title: "聊天", icon: "mdi-message-text-outline" },
  { id: "voice", routeId: "global.voice-assistant", title: "语音助手", icon: "mdi-microphone-message" },
  { id: "config", routeId: "route.persona", title: "角色配置", icon: "mdi-account-heart-outline" },
  { id: "knowledge", routeId: "route.knowledge", title: "计划与记忆", icon: "mdi-notebook-check-outline" }
] as const;

const [roleList] = roleServicesTabs;

/** Only the shell groups Voice. Older plugins keep the existing navigation contract. */
export function overviewServices(catalog: WebPageCatalogState) {
  const local = catalog.mode === "catalog" && catalog.pages.some(page =>
    page.routeId === "route.persona" || page.routeId === "route.knowledge" || page.routeId === "role.message-history");
  const groupVoice = local && isWebPageRouteActive(catalog, roleList.routeId);
  return {
    local,
    title: local ? roleServicesTitle : "连接概览",
    groupVoice,
    tabs: roleServicesTabs.filter(tab => tab.id !== "voice" || groupVoice)
      .map(tab => !local && tab.id === "roles" ? { ...tab, title: "连接" } : tab)
  };
}
