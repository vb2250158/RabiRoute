<script setup lang="ts">
import { translateText } from "./i18n/index";
import { userFacingError } from "./userFacingError";
import { computed, defineAsyncComponent, provide, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import DataUpgradeDialog from "./components/DataUpgradeDialog.vue";
import RrConfirmDialog from "./components/ui/RrConfirmDialog.vue";
import RrToastHost from "./components/ui/RrToastHost.vue";
import { dismissToast, notify } from "./components/ui/toast";
import { confirmDialog } from "./components/ui/confirmDialog";
import { createDataUpgradeController, type DataUpgradeView } from "./dataUpgradeClient";
import { DATA_UPGRADE_STATUS_EVENT, type DataUpgradeStatus } from "../../src/shared/dataUpgradeContract";
import { useDisplay, useTheme } from "vuetify";
import { useRoute, useRouter } from "vue-router";
import { findFirstAvailableRole, useRoleStore } from "./stores/roleStore";
import { isRolePage, rolePathForSelection } from "./roleScopedNavigation";
import { personaMessagesLocation } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/personaMessageRoutes";
import LocaleSwitcher from "./components/LocaleSwitcher.vue";
import DiagnosticsTabs from "./components/DiagnosticsTabs.vue";
import PluginPageHost from "./components/PluginPageHost.vue";
import RouteLoadingPage from "./components/RouteLoadingPage.vue";
import QuickSetupDialog from "./components/QuickSetupDialog.vue";
import RoleSourcePicker from "./components/RoleSourcePicker.vue";
import RoleManagementActions from "./components/RoleManagementActions.vue";
import RabiAccountDock from "./components/RabiAccountDock.vue";
import { useI18n } from "./i18n/index";
import { routeScopedPageFromPath, routeScopedPathForCurrentPage, routeKeyFromWebguiHash, showsRouteSwitcher } from "./routeScopedNavigation";
import { isRoleServicesChatPath, roleServicesChatPath } from "./roleServicesNavigation";
import { pluginCatalogStore } from "./pluginCatalogStore";
import { resolveNavigationPath } from "./resolveNavigationPath";
import { agentSessionRoute } from "./agentSessionNavigation";
import { serviceMenuKey } from "./serviceNavigation";
import { buildWebNavigation } from "./pluginNavigation";
import { roleServicesTabs, overviewServices } from "./overviewServices";
import { useGatewayStore } from "./stores/gatewayStore";
import { configNameFor } from "./utils/gatewayHelpers";
import { pageSaveAction, pageSaveFailure } from "./pageSaveAction";
import { desktopSettingsClient } from "./desktopSettingsClient";
import { useReportTheme } from "./components/documentTheme";
import { applyCatalogInterfaceTheme, applyVuetifyInterfaceTheme, INTERFACE_THEME_CHANGED } from "./interfaceTheme";
import {
  clearStoredWebThemePreference,
  initialWebThemePreference,
  storedWebThemePreference,
  replaceCustomWebThemeResources,
  resolveWebThemeResource,
  type WebThemeId
} from "./pluginThemes";
import { isWebPageRouteActive, webPageDataRequirements, webPageRenderer } from "./pluginPages";
import { PLUGIN_RECOVERY_ROUTE_NAME } from "./router";
import { managerEventSource } from "./managerApi";
import { requestPageRefresh } from "./pageRefreshEvent";
import { API_REFERENCE_CHANGED } from "./docs/apiReferenceClient";
import { catalogRecovery, disposeWebPluginCatalog, refreshWebPluginCatalog, webPluginPageLoading } from "./pluginModuleBootstrap";
import { webBrandIconUrl } from "./webRelease";
import { monitorSummary, refreshSummary, summary as updateSummary, updateLocation } from "./updates/client";
import {
  webCommandForHandler,
  webCommandsInSlot,
  type WebCommandContext,
  type WebCommandContribution,
  type WebCommandState
} from "./pluginCommands";

import { arrangeMenu, menuKey, readMenu, workspaceKey, type MenuPreferences, type NavLink, type WorkspacePanel } from "./workspace/navigation";

const WorkspaceDialog = defineAsyncComponent(() => import("./workspace/WorkspaceDialog.vue"));
const HomeEditor = defineAsyncComponent(() => import("./workspace/HomeEditor.vue"));
const store = useGatewayStore();
provide("rr-chat-profile", reactive({ name: "", avatar: "", accountId: undefined as string | null | undefined }));
const route = useRoute();
const router = useRouter();
const roles = useRoleStore();
const roleCreation = ref<InstanceType<typeof RoleManagementActions> | null>(null);
const isAgentServices = computed(() => /\/agent-sessions\/?$/i.test(route.path));
function independentAgentSessions(path: string): boolean {
  if (/^\/agent-sessions\/?$/i.test(path)) return true;
  // A bookmarked role ID scopes history and configuration links. Only a pinned
  // registration that declares role scope can require a live role selection.
  return /^\/roles\/(?:[^/]+\/)?agent-sessions\/?$/i.test(path)
    && (!isWebPageRouteActive(pluginCatalogStore.pages.value, "role.agent-sessions")
      || webPageRenderer("role.agent-sessions").navigation?.scope !== "role");
}
const independentSessions = computed(() => independentAgentSessions(route.path));
const needsRole = computed(() => isRolePage(route.path, !independentSessions.value));
const showRoleSwitcher = computed(() => needsRole.value && !route.path.endsWith("/message-services"));
function roleNavigationTarget(path: string) {
  if (!isRolePage(path, !independentAgentSessions(path))) return path;
  return { path, query: roles.sourceDeviceId ? { source: roles.sourceDeviceId } : {} };
}
// The overview refreshes its own computers. Only a role page needs the previously selected source.
watch(showRoleSwitcher, active => { roles.reloadSelectedCatalogOnReconnect = active; }, { immediate: true, flush: "sync" });
const embeddedPlanView = computed(() => Boolean(route.params.planId) && window.self !== window.top);
const managerConnected = computed(() => store.managerConnected);
const dataUpgradeView = reactive<DataUpgradeView>({ status: null, open: false, pending: false, error: "", uncertain: false });
const dataUpgradeController = createDataUpgradeController(dataUpgradeView);
watch(managerConnected, ready => {
  if (ready) void dataUpgradeController.ready();
}, { immediate: true });
const { t } = useI18n();
const vuetifyTheme = useTheme();
const interfaceThemePreference = ref<WebThemeId>("system");
useReportTheme();
const systemThemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
let managerEvents: EventSource | null = null;

let shellClosed = false;
async function handlePluginCatalogChanged(): Promise<void> {
  if (shellClosed) return;
  await refreshWebPluginCatalog(true);
  if (shellClosed) return;
  if (!webCommandForHandler(pluginCatalogStore.commands.value, "web.quick-setup")) store.quickSetupDialogOpen = false;
  const routeId = typeof route.meta.pluginRouteId === "string" ? route.meta.pluginRouteId : "";
  if (routeId && !isWebPageRouteActive(pluginCatalogStore.pages.value, routeId)) {
    await router.replace({ name: PLUGIN_RECOVERY_ROUTE_NAME, query: { from: route.fullPath } });
  }
}

function refreshInterfaceTheme(): void {
  const selected = resolveWebThemeResource(pluginCatalogStore.themes.value, interfaceThemePreference.value);
  const resolved = applyCatalogInterfaceTheme(pluginCatalogStore.themes.value, interfaceThemePreference.value, systemThemeQuery.matches);
  applyVuetifyInterfaceTheme(vuetifyTheme, resolved, selected.customTheme);
}

function onSystemThemeChanged(): void {
  refreshInterfaceTheme();
}

function onInterfaceThemeChanged(event: Event): void {
  const preference = (event as CustomEvent<WebThemeId>).detail;
  if (typeof preference !== "string" || !preference.trim()) return;
  interfaceThemePreference.value = resolveWebThemeResource(pluginCatalogStore.themes.value, preference).themeId;
  refreshInterfaceTheme();
}

async function loadInterfaceTheme(): Promise<void> {
  let preference: WebThemeId = "system";
  try {
    let settings = await desktopSettingsClient.read();
    replaceCustomWebThemeResources(settings.customThemes);
    const initial = initialWebThemePreference(settings.webTheme, storedWebThemePreference());
    if (initial.migrateToManager) {
      settings = await desktopSettingsClient.update({ webTheme: initial.themeId });
      replaceCustomWebThemeResources(settings.customThemes);
      preference = initialWebThemePreference(settings.webTheme, "").themeId;
    } else {
      preference = initial.themeId;
    }
    clearStoredWebThemePreference();
  } catch {
    preference = "system";
  }
  interfaceThemePreference.value = preference;
  refreshInterfaceTheme();
}

const DRAWER_PREFERENCES_KEY = "rabiroute:webgui:drawer-preferences";
type DrawerPreferences = { default: boolean; docs: boolean };

function readDrawerPreferences(): DrawerPreferences {
  const fallback = { default: window.innerWidth >= 960, docs: false };
  try {
    const stored = JSON.parse(window.localStorage.getItem(DRAWER_PREFERENCES_KEY) || "null") as Partial<DrawerPreferences> | null;
    return {
      default: typeof stored?.default === "boolean" ? stored.default : fallback.default,
      docs: typeof stored?.docs === "boolean" ? stored.docs : fallback.docs
    };
  } catch {
    return fallback;
  }
}

function writeDrawerPreferences(preferences: DrawerPreferences): void {
  try {
    window.localStorage.setItem(DRAWER_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // 浏览器禁用本地存储时仍保留当前会话内的抽屉状态。
  }
}

function ensurePageDiagnostics(force = false): Promise<void> {
  const routeId = typeof route.meta.pluginRouteId === "string" ? route.meta.pluginRouteId : "";
  return routeId && webPageDataRequirements(routeId).includes("gateway.diagnostics")
    ? store.ensureDiagnostics(force)
    : Promise.resolve();
}

const drawerPreferences = readDrawerPreferences();
const sidebarDesktop = window.matchMedia("(min-width: 960px)");
const { width: viewportWidth } = useDisplay();
const compactNavigation = computed(() => viewportWidth.value >= 960 && viewportWidth.value <= 1230);
const drawerWidth = computed(() => viewportWidth.value < 960 ? 236 : compactNavigation.value ? 201 : 224);
const drawer = ref(sidebarDesktop.matches && (route.path === "/docs" ? drawerPreferences.docs : drawerPreferences.default));
function syncDrawerSize() {
  drawer.value = sidebarDesktop.matches && (route.path === "/docs" ? drawerPreferences.docs : drawerPreferences.default);
}
type ToastKind = "success" | "info" | "warning" | "error" | "progress";
let progressToastId = 0;
function showToast(message: string, kind: ToastKind = "success"): void {
  if (kind === "progress") {
    progressToastId = notify(message, "progress");
    return;
  }
  dismissToast(progressToastId);
  progressToastId = 0;
  notify(message, kind);
}
const routeSaveInProgress = computed(() => store.saving && (store.saveState === "saving" || store.saveState === "confirming"));
watch([() => store.saveState, () => store.saveMessage, routeSaveInProgress], ([state, message, inProgress], _, onCleanup) => {
  if (inProgress && message) {
    const timer = window.setTimeout(() => showToast(message, "progress"), 350);
    onCleanup(() => window.clearTimeout(timer));
    return;
  }
  dismissToast(progressToastId);
  progressToastId = 0;
  if (!message) return;
  if (state === "saved") showToast(message, "info");
  if (state === "confirming") showToast(message, "warning");
  if (state === "conflict" || state === "error") showToast(message, "error");
});
watch(() => pageSaveFailure.value?.failure.value, message => {
  if (message && message !== store.error) showToast(message, "error");
});
watch(() => dataUpgradeView.open ? "" : dataUpgradeView.error, message => {
  if (message) showToast(message, "warning");
});
const pageHeader = ref<HTMLElement | null>(null);
const pageHeaderHeight = ref(88);
const pageHeaderObserver = new ResizeObserver(entries => {
  pageHeaderHeight.value = entries[0]?.borderBoxSize[0]?.blockSize ?? pageHeader.value?.offsetHeight ?? 0;
});
watch(pageHeader, element => {
  pageHeaderObserver.disconnect();
  pageHeaderHeight.value = element?.offsetHeight ?? 0;
  if (element) pageHeaderObserver.observe(element);
}, { flush: "post" });
const showRouteSwitcher = computed(() => showsRouteSwitcher(route.path));
const selectedRouteKey = computed(() => store.requestedRouteKey || (store.selectedGateway ? configNameFor(store.selectedGateway) : ""));
watch(() => route.fullPath, path => store.syncRouteSelection(`#${path}`), { immediate: true, flush: "sync" });
const pluginCatalogDiagnosticLabels = computed(() => pluginCatalogStore.diagnostics.value.map((value) => {
  if (!value || typeof value !== "object") return "";
  const item = value as Record<string, unknown>;
  return [item.code, item.instanceId, item.pluginId, item.id, typeof item.index === "number" ? `#${item.index}` : undefined]
    .filter((entry): entry is string => typeof entry === "string").join(" · ");
}).filter(Boolean));
const navigationGroups = computed(() => buildWebNavigation(pluginCatalogStore.contributions.value, selectedRouteKey.value, roles.selectedRoleId));
const navItems = computed(() => navigationGroups.value.routePrimary.map(item => ({ ...item, title: t(item.title), to: roleNavigationTarget(item.to) })));
const activePluginRouteId = computed(() => String(route.meta.pluginRouteId ?? ""));
// Old overview and chat bookmarks stay usable after the referenced gateway is removed.
const missingPageRoute = computed(() => store.routeSelectionMissing && !showRoleSwitcher.value && !independentSessions.value
  && !!activePluginRouteId.value && activePluginRouteId.value !== "route.overview" && activePluginRouteId.value !== "route.speech");
// These URLs carry a gateway ID. Resolve it before mounting any role editor.
const legacyRoleLink = computed(() => route.path.match(/^\/routes\/([^/]+)\/(persona(?:\/document)?|knowledge|plan\/([^/]+))\/?$/)
  || route.path.match(/^\/persona\/([^/]+)\/?$/));
const legacyRoleIssue = ref<{ message: string; settings?: string }>();
const showDiagnosticsHistoryTabs = computed(() => activePluginRouteId.value === "role.message-history"
  && route.path.endsWith("/message-history")
  && isWebPageRouteActive(pluginCatalogStore.pages.value, "route.runtime"));
const overviewMenu = computed(() => overviewServices(pluginCatalogStore.pages.value));
const roleServicesActive = computed(() => overviewMenu.value.tabs.some(tab => tab.routeId === activePluginRouteId.value));
const roleServicesTabLinks = computed(() => overviewMenu.value.tabs
  .filter(tab => isWebPageRouteActive(pluginCatalogStore.pages.value, tab.routeId))
  .filter(tab => tab.id !== "chat" || webPageRenderer(tab.routeId)?.paths.some(entry => isRoleServicesChatPath(entry.path)))
  .map(tab => {
    const path = resolveNavigationPath(tab.routeId, selectedRouteKey.value, roles.selectedRoleId);
    const value = tab.id === "chat" ? roleServicesChatPath(path) : path;
    return { ...tab, to: roleNavigationTarget(value) };
  }));
const activeRoleServicesTab = computed(() => activePluginRouteId.value === "route.overview"
  ? (isRoleServicesChatPath(route.path) ? "chat" : "roles")
  : roleServicesTabLinks.value.find(tab => tab.routeId === activePluginRouteId.value)?.id);
const showRoleServicesTabs = computed(() => roleServicesActive.value && roleServicesTabLinks.value.length > 1);
const workspacePanel = ref<WorkspacePanel>("");
const menu = ref(readSavedMenu());
function readSavedMenu() {
  try { return readMenu(window.localStorage.getItem(menuKey)); }
  catch { return readMenu(null); }
}
function saveMenu(value: MenuPreferences) {
  menu.value = value;
  try {
    window.localStorage.setItem(menuKey, JSON.stringify(value));
    showToast(t("菜单已保存"));
  } catch { showToast(t("无法保存到浏览器，本次打开期间仍可使用。"), "warning"); }
}
const allNavItems = computed<NavLink[]>(() => {
  const groups = navigationGroups.value;
  const contributed = [...navItems.value, ...groups.interconnection.map(item => ({
    ...item, title: t(item.title),
    to: roleNavigationTarget(item.to)
  })), ...groups.utility.map(item => ({ ...item, title: t(item.title) }))];
  const navigationIcons = new Map([
    ["route.overview", overviewMenu.value.local ? "mdi-account-group-outline" : "mdi-view-dashboard-outline"], ["role.agent-sessions", "mdi-robot-outline"],
    ["global.device-link", "mdi-devices"], ["route.runtime", "mdi-chart-box-outline"]
  ]);
  const overview = contributed.some(item => item.routeId === "route.overview");
  const children = new Set<string>(roleServicesTabLinks.value.filter(item => item.id === "knowledge" || item.id === "config").map(item => item.routeId));
  return [
    { routeId: "home", title: t("首页"), icon: "mdi-home-outline", to: "/home" },
    ...contributed.filter(item => !overview || !children.has(item.routeId))
      .map(item => {
        const routeId = serviceMenuKey(item.routeId);
        return { ...item, routeId, icon: navigationIcons.get(routeId) || item.icon };
      }),
    { routeId: "plugins", title: t("插件"), icon: "mdi-puzzle-outline", to: "/plugins" }
  ];
});
const sidebarGroups = computed(() => arrangeMenu(allNavItems.value, menu.value).filter(group => group.items.length));
const footerNavItems = computed(() => navigationGroups.value.footer.map(item => ({ ...item, title: t(item.title) })));
const workspaceLinks = computed(() => new Map<string, NavLink>([
  ...allNavItems.value, ...footerNavItems.value, ...roleServicesTabLinks.value.filter(tab => tab.id !== "roles")
    .map(tab => ({ ...tab, routeId: tab.id === "chat" ? "role.chat" : tab.routeId, title: t(tab.title) }))
].map(link => [link.routeId, link])));
provide(workspaceKey, { links: workspaceLinks, panel: workspacePanel, drawer, refresh });
// Settings plugins are built separately. Keep user data and the actual editors in the shell.
const homeSettings = ref<import("./workspace/homeLayout").HomeLayout>();
const openingHome = ref(false);
provide("rr-workspace-settings", {
  get loading() { return openingHome.value; },
  async editHome() {
    if (openingHome.value) return;
    openingHome.value = true;
    const page = route.path;
    try {
      const { readHome } = await import("./workspace/homeLayout");
      const layout = await readHome();
      if (route.path === page) homeSettings.value = layout;
    } catch (error) { showToast(userFacingError(error), "error"); }
    finally { openingHome.value = false; }
  },
  editMenu() { workspacePanel.value = "menu"; },
  get collapsed() { return viewportWidth.value >= 960 ? !drawer.value : undefined; },
  collapse(value: boolean) { if (sidebarDesktop.matches) drawer.value = !value; }
});
function onWorkspaceKey(event: KeyboardEvent): void {
  if (event.defaultPrevented || embeddedPlanView.value || event.isComposing || event.altKey || event.shiftKey
      || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
  if (!workspacePanel.value && document.querySelector(".v-dialog.v-overlay--active, dialog[open], [aria-modal=true]")) return;
  event.preventDefault();
  workspacePanel.value = workspacePanel.value ? "" : "search";
}
// Role creation still arrives in the route-control package's original primary slot; the host renders it on the role list page instead of the sidebar footer.
const roleServicesCommands = computed(() => roleServicesActive.value && activeRoleServicesTab.value === "roles"
  ? webCommandsInSlot(pluginCatalogStore.commands.value, "sidebar-footer-primary", route.path)
    .filter(command => command.handlerId !== "web.create-role"
      || (!!store.meta.managerInstanceId && isWebPageRouteActive(pluginCatalogStore.pages.value, "route.persona")))
  : []);
const createRoleCommand = computed(() => webCommandForHandler(roleServicesCommands.value, "web.create-role"));
const sidebarCommands = computed(() => webCommandsInSlot(pluginCatalogStore.commands.value, "sidebar-footer"));
const showStaleCatalog = computed(() => route.name !== PLUGIN_RECOVERY_ROUTE_NAME && !!pluginCatalogStore.lastRefreshError.value);
const connectionLabel = computed(() => {
  if (!managerConnected.value) return "离线";
  if (catalogRecovery.recovering.value) return "正在重连";
  if (pluginCatalogStore.status.value === "unavailable" || pluginCatalogStore.lastRefreshError.value || catalogRecovery.denied.value) return "目录不可用";
  if (route.name === PLUGIN_RECOVERY_ROUTE_NAME) {
    return webPluginPageLoading(pluginCatalogStore.status.value) ? "正在加载" : "页面不可用";
  }
  return "已连接";
});
const activePageSaveAction = computed(() => pageSaveAction.value);
const hasUnsavedChanges = computed(() => store.dirty || roles.dirty || activePageSaveAction.value?.dirty.value === true);
const pageCommands = computed(() => webCommandsInSlot(pluginCatalogStore.commands.value, "topbar-primary", route.path)
  .filter(command => command.handlerId !== "web.save-page"));
const pageTitle = computed(() => t(route.name === PLUGIN_RECOVERY_ROUTE_NAME && webPluginPageLoading(pluginCatalogStore.status.value)
  ? "页面已切换，正在加载内容"
  : showRoleServicesTabs.value || activePluginRouteId.value === roleServicesTabs[0].routeId
    ? overviewMenu.value.title : showDiagnosticsHistoryTabs.value ? "日志诊断" : String(route.meta.title || "RibiWebGUI")));
const pageContext = computed(() => {
  if (showRoleSwitcher.value) return roles.catalog.find(role => role.roleId === roles.selectedRoleId)?.title || roles.selectedRoleId;
  const gateway = showRouteSwitcher.value ? store.selectedGateway : undefined;
  return gateway ? String(gateway.routeName || gateway.name || gateway.id) : "";
});
// Served by the Manager at runtime; a bound URL keeps the bundler from importing it.
const brandIconUrl = webBrandIconUrl();
const isHome = computed(() => route.name === "home");
const routeOptions = computed(() => store.gateways.map(gateway => {
  const title = String(gateway.routeName || gateway.name || gateway.id);
  return { title, value: gateway.id };
}));

function commandContext(command?: WebCommandContribution): WebCommandContext {
  return {
    createRole: async () => {
      if (!command || command !== createRoleCommand.value) return;
      const source = roles.sourceDeviceId, manager = store.meta.managerInstanceId;
      if (await canLeaveDirtyState() && command === createRoleCommand.value
          && source === roles.sourceDeviceId && manager === store.meta.managerInstanceId) {
        roleCreation.value?.openCreate();
      }
    },
    openQuickSetup: () => store.openQuickSetup(),
    openManagerConfig: () => store.openConfigFile("manager"),
    savePage: async () => { await activePageSaveAction.value?.save(); },
    pageSaveState: () => ({ enabled: false }),
    notify: message => showToast(message)
  };
}

function commandState(command: WebCommandContribution): WebCommandState {
  return command.state?.(commandContext()) ?? {};
}

async function executeCommand(command: WebCommandContribution): Promise<void> {
  if (commandState(command).enabled === false) return;
  try {
    await command.execute(commandContext(command));
  } catch (error) {
    showToast(userFacingError(error), "error");
  }
}

const pageNeedsRouteConfig = computed(() => {
  if (legacyRoleLink.value || /^\/roles\/[^/]+\/config\/?$/.test(route.path)) return true;
  const page = routeScopedPageFromPath(route.path.replace(/\/$/, ""));
  // Old unscoped role links and speech diagnostics redirect without selecting a connection.
  return page === "adapters" || page === "overview" || page === "runtime";
});

watch(() => (pageNeedsRouteConfig.value || store.quickSetupDialogOpen) ? store.error : "", message => {
  if (message && message !== store.saveMessage && store.saveState !== "confirming") showToast(message, "error");
});

async function reloadConflictingRoute(): Promise<void> {
  try {
    await store.reloadSelectedGateway();
  } catch (error) {
    showToast(userFacingError(error), "error");
  }
}

async function loadGatewayEditorInBackground(force = false): Promise<void> {
  const path = route.path;
  const detailed = needsCombinedDiagnostics(route.meta.pluginRouteId);
  if (detailed) await store.ensureDiagnostics(force, true);
  else await (force ? store.load() : store.ensureRouteConfig());
  if (route.path !== path) return;
  if (!store.error && (store.quickSetupDialogOpen || routeScopedPageFromPath(path) === "adapters")) {
    void store.loadNetworkOptions();
  }
  if ((path === "/routes" || path === "/runtime")
    && selectedRouteKey.value && !routeKeyFromWebguiHash(`#${route.fullPath}`)) {
    const scopedPath = routeScopedPathForCurrentPage(selectedRouteKey.value, route.path);
    if (scopedPath && scopedPath !== route.path) await router.replace({ path: scopedPath, query: route.query, hash: route.hash });
  }
  if (force && legacyRoleLink.value && !store.error) await syncRolePage();
  if (!force && !detailed) void ensurePageDiagnostics();
}

function needsCombinedDiagnostics(id: unknown): boolean {
  // The connection editor can render its compact configuration before diagnostics arrive.
  return typeof id === "string" && id !== "route.adapters" && webPageDataRequirements(id).includes("gateway.diagnostics");
}

async function refreshManagementMetadata(): Promise<boolean> {
  return Boolean(await store.loadMeta());
}

let roleNavigationVersion = 0;
const invalidRoleSource = computed(() => {
  if (!needsRole.value && !independentSessions.value) return false;
  const value = route.query.source;
  return value !== undefined && (typeof value !== "string" || value !== value.trim());
});
const findingRole = ref(false);
const roleLookupError = ref("");
const blockRoleEditor = computed(() => invalidRoleSource.value || findingRole.value || !!roleLookupError.value);
let roleSelectionRead: AbortController | undefined;
let roleSelectionWrite: Promise<void> = Promise.resolve();
let lastSavedRoleSelection = "";
function persistRoleSelection(roleId: string, sourceDeviceId: string): void {
  const selection = { roleId, sourceDeviceId };
  const key = JSON.stringify(selection);
  roleSelectionWrite = roleSelectionWrite.catch(() => {}).then(async () => {
    if (key === lastSavedRoleSelection) return;
    try {
      const saved = await desktopSettingsClient.update({ lastRoleSelection: selection });
      if (JSON.stringify(saved.lastRoleSelection) !== key) throw new Error("角色选择未保存。");
    } catch (error) {
      // An interrupted settings write may have committed; inspect the owning store once.
      const current = await desktopSettingsClient.read().catch(() => null);
      if (JSON.stringify(current?.lastRoleSelection) !== key) throw error;
    }
    lastSavedRoleSelection = key;
  });
  void roleSelectionWrite.catch(error => { roles.error = `角色选择保存失败：${userFacingError(error)}`; });
}
function legacyRoleQuery() {
  // The original binding owns the source, including a local binding with no source key.
  const { source: _source, ...query } = route.query;
  return query;
}

async function syncRolePage(): Promise<void> {
  const version = ++roleNavigationVersion;
  roleSelectionRead?.abort();
  roleSelectionRead = undefined;
  findingRole.value = false;
  roleLookupError.value = "";
  if (route.path === "/routes" || /^\/routes\/[^/]+(?:\/adapters)?$/.test(route.path)) {
    await store.ensureRouteConfig();
    if (version !== roleNavigationVersion) return;
    const key = String(route.params.id || "");
    const original = key ? store.gateways.find(item => item.id === key || configNameFor(item) === key) : store.selectedGateway;
    // A stored reference alone cannot activate a retired or unavailable editor.
    if (original?.agentRoleId && isWebPageRouteActive(pluginCatalogStore.pages.value, "route.persona")) {
      const destination = personaMessagesLocation(original);
      await router.replace({ ...destination, query: { ...legacyRoleQuery(), ...destination.query }, hash: route.hash });
    }
    return;
  }
  const legacy = legacyRoleLink.value;
  if (legacy) {
    legacyRoleIssue.value = undefined;
    try {
      await store.ensureRouteConfig();
      if (version !== roleNavigationVersion) return;
      const key = decodeURIComponent(legacy[1]);
      const original = store.gateways.find(item => item.id === key || configNameFor(item) === key);
      if (!original?.agentRoleId) {
        legacyRoleIssue.value = original
          ? { message: t("未绑定角色"), settings: routeScopedPathForCurrentPage(configNameFor(original), "/routes") }
          : { message: store.error || t("未找到当前路由") };
        return;
      }
      const suffix = legacy[2] === "knowledge" ? "knowledge" : legacy[2]?.startsWith("plan/") ? `plan/${legacy[3]}` : legacy[2]?.endsWith("document") ? "document" : "config";
      const failure = await router.replace({
        path: `/roles/${encodeURIComponent(original.agentRoleId)}/${suffix}`,
        query: { ...legacyRoleQuery(), ...(original.agentRoleDeviceId ? { source: original.agentRoleDeviceId } : {}) },
        hash: route.hash
      });
      if (failure && version === roleNavigationVersion) legacyRoleIssue.value = { message: t("页面加载失败") };
    } catch (error) {
      if (version === roleNavigationVersion) legacyRoleIssue.value = { message: userFacingError(error) };
    }
    return;
  }
  if (/^\/(?:persona|knowledge)\/?$/.test(route.path)) {
    await router.replace({ path: route.path.startsWith("/knowledge") ? "/roles/knowledge" : "/roles",
      query: route.query, hash: route.hash });
    return;
  }
  if (!needsRole.value || invalidRoleSource.value) return;
  const source = typeof route.query.source === "string" ? route.query.source : "";
  const id = String(route.params.roleId || "");
  if (!id) {
    const lookup = new AbortController();
    roleSelectionRead = lookup;
    findingRole.value = true;
    try {
      let first: { roleId: string; sourceDeviceId?: string } | null | undefined;
      if (!("source" in route.query)) {
        first = (await desktopSettingsClient.read()).lastRoleSelection;
        if (version !== roleNavigationVersion) return;
        if (first?.roleId) lastSavedRoleSelection = JSON.stringify(first);
      }
      if (!first?.roleId) {
        // Only select() may change the source paired with a draft. The first role
        // on another computer can have the same ID as the current one.
        const result = await findFirstAvailableRole(source, lookup.signal);
        if (version !== roleNavigationVersion) return;
        first = result && { roleId: result.roleId, sourceDeviceId: source };
      }
      if (!first?.roleId) {
        await roles.select("", source);
        return;
      }
      const failure = await router.replace({ path: rolePathForSelection(route.path, first.roleId, needsRole.value),
        query: { ...(isAgentServices.value ? agentServiceQuery() : legacyRoleQuery()),
          ...(first.sourceDeviceId ? { source: first.sourceDeviceId } : {}) }, hash: route.hash });
      if (failure && version === roleNavigationVersion) roleLookupError.value = t("页面加载失败");
    } catch (failure) {
      if (version === roleNavigationVersion) roleLookupError.value = userFacingError(failure) || t("页面加载失败");
    } finally {
      if (roleSelectionRead === lookup) {
        roleSelectionRead = undefined;
        findingRole.value = false;
      }
    }
    return;
  }
  await roles.select(id, source);
  if (version !== roleNavigationVersion) return;
  if (roles.detail?.roleId === id && !roles.detail.archivedAt) persistRoleSelection(id, source);
  void roles.ensureCatalog().catch(() => {});
}
watch([() => route.path, () => route.query.source, independentSessions], () => {
  void syncRolePage().catch(error => { roles.error = userFacingError(error); });
}, { immediate: true });
function agentServiceQuery() {
  if (!isAgentServices.value) return {};
  return { tab: route.query.tab, agent: route.query.agent, sessionSource: route.query.sessionSource, thread: route.query.thread,
    space: route.query.space, sharedThread: route.query.sharedThread };
}
function selectRole(id: string, source = roles.sourceDeviceId): void {
  if (independentSessions.value || !id || (!blockRoleEditor.value && id === roles.selectedRoleId && source === roles.sourceDeviceId)) return;
  void router.push({ path: rolePathForSelection(route.path, id, needsRole.value), query: { ...(source ? { source } : {}), ...agentServiceQuery(), ...(route.query.tab === "messages" ? { tab: "messages" } : {}) } });
}
const releaseRoleGuard = router.beforeEach(async to => {
  if (!roles.dirty || (!isRolePage(to.path, true) && to.meta.pluginRouteId !== agentSessionRoute)) return true;
  if (String(to.params.roleId || "") === roles.selectedRoleId && String(to.query.source || "") === roles.sourceDeviceId) return true;
  await roles.flushConfig();
  if (!roles.dirty) return true;
  return confirmDialog({
    title: translateText("离开当前角色？"),
    message: translateText("当前角色有未保存修改，确定离开？"),
    confirmText: translateText("离开"),
    cancelText: translateText("留在本页")
  });
});

let stopUpdateSummary: (() => void) | undefined;
onMounted(() => {
  catalogRecovery.start(() => { void handlePluginCatalogChanged(); });
  window.addEventListener("keydown", onWorkspaceKey);
  sidebarDesktop.addEventListener("change", syncDrawerSize);
  void loadInterfaceTheme();
  window.addEventListener("beforeunload", beforeUnload);
  window.addEventListener(INTERFACE_THEME_CHANGED, onInterfaceThemeChanged);
  systemThemeQuery.addEventListener("change", onSystemThemeChanged);
  managerEvents = managerEventSource("/api/events");
  if (!embeddedPlanView.value) {
    stopUpdateSummary = monitorSummary();
    managerEvents.addEventListener("update_catalog_changed", () => { void refreshSummary(); });
  }
  managerEvents.addEventListener(DATA_UPGRADE_STATUS_EVENT, event => {
    try { dataUpgradeController.event(JSON.parse((event as MessageEvent<string>).data) as DataUpgradeStatus); }
    catch { /* Ignore an incomplete event; the next server status remains authoritative. */ }
  });
  managerEvents.addEventListener("api.catalog.changed", () => { window.dispatchEvent(new Event(API_REFERENCE_CHANGED)); });
  managerEvents.addEventListener("open", () => {
    window.dispatchEvent(new Event(API_REFERENCE_CHANGED));
    void dataUpgradeController.reconnected();
  });
  managerEvents.addEventListener("ready", async () => {
    void refreshManagementMetadata();
    void store.refreshRouteActivation();
    void store.refreshGatewayRuntimeStates();
    // Subscribe before rereading so recovery between page boot and SSE readiness is visible.
    if (pluginCatalogStore.status.value === "loading" || pluginCatalogStore.status.value === "idle") {
      await refreshWebPluginCatalog();
      return;
    }
    if (!catalogRecovery.recovering.value && !catalogRecovery.denied.value
      && pluginCatalogStore.lastReadFailure()?.temporary) {
      await handlePluginCatalogChanged();
    }
  });
  managerEvents.addEventListener("gateway_runtime_changed", event => {
    try { store.applyGatewayRuntimeState(JSON.parse((event as MessageEvent<string>).data)); }
    catch { /* A malformed observation cannot replace the last confirmed state. */ }
  });
  managerEvents.addEventListener("route_catalog_activation_changed", event => {
    if (route.path === "/home") void refreshManagementMetadata();
    try {
      const { operationId } = JSON.parse((event as MessageEvent<string>).data);
      if (typeof operationId === "string") void store.refreshRouteActivation(operationId);
    } catch { /* Malformed events cannot advance the original receipt. */ }
  });
  managerEvents.addEventListener("plugin_catalog_changed", () => { void handlePluginCatalogChanged(); });
  managerEvents.addEventListener("role_catalog_changed", raw => {
    if (!showRoleSwitcher.value && (activePluginRouteId.value !== "route.overview"
        || !pluginCatalogStore.hasActivePlugin("io.rabiroute.manager.persona"))) {
      roles.invalidateCatalog("");
      return;
    }
    if (!roles.sourceDeviceId || activePluginRouteId.value === "route.overview") void roles.loadCatalog("").catch(() => {});
    if (roles.sourceDeviceId) return;
    try {
      const { roleId } = JSON.parse((raw as MessageEvent<string>).data);
      if (roleId === roles.selectedRoleId && !roles.dirty && showRoleSwitcher.value) void roles.load();
    } catch { /* An incomplete event can only invalidate the catalog. */ }
  });
  managerEvents.addEventListener("desktop_settings_changed", raw => {
    try {
      if (JSON.parse((raw as MessageEvent<string>).data).scope === "desktop-pet") return;
    } catch { /* Refresh on older event payloads. */ }
    desktopSettingsClient.invalidateRead();
    void loadInterfaceTheme();
  });
  void refreshManagementMetadata();
});

watch(
  () => pluginCatalogStore.themes.value.options.map(option => option.webResourceId).join("|"),
  () => refreshInterfaceTheme()
);

watch(
  [() => route.path, pageNeedsRouteConfig, () => store.quickSetupDialogOpen,
    () => store.meta.applicationGenerationId, () => store.meta.managerInstanceId],
  () => {
    if (pageNeedsRouteConfig.value || store.quickSetupDialogOpen) void loadGatewayEditorInBackground();
  },
  { immediate: true }
);

watch(
  () => route.path,
  path => {
    if (path === "/docs") {
      drawer.value = false;
      return;
    }
    drawer.value = sidebarDesktop.matches && drawerPreferences.default;
  }
);

watch(drawer, value => {
  if (!sidebarDesktop.matches) return;
  if (route.path === "/docs") drawerPreferences.docs = value;
  else drawerPreferences.default = value;
  writeDrawerPreferences(drawerPreferences);
});

onBeforeUnmount(() => {
  ++roleNavigationVersion;
  roleSelectionRead?.abort();
  roles.reloadSelectedCatalogOnReconnect = true;
  shellClosed = true;
  catalogRecovery.stop();
  stopUpdateSummary?.();
  pageHeaderObserver.disconnect();
  dataUpgradeController.dispose();
  window.removeEventListener("keydown", onWorkspaceKey);
  sidebarDesktop.removeEventListener("change", syncDrawerSize);
  releaseRoleGuard();
  window.removeEventListener("beforeunload", beforeUnload);
  window.removeEventListener(INTERFACE_THEME_CHANGED, onInterfaceThemeChanged);
  systemThemeQuery.removeEventListener("change", onSystemThemeChanged);
  managerEvents?.close();
  managerEvents = null;
  void disposeWebPluginCatalog().catch(error => console.error("Web plugin retirement did not finish.", error));
});

const refreshing = ref(false);
watch(router.currentRoute, () => { refreshing.value = false; }, { flush: "sync" });

async function refresh(): Promise<void> {
  if (refreshing.value) return;
  const page = router.currentRoute.value;
  const current = () => router.currentRoute.value === page;
  refreshing.value = true;
  try {
    if (page.meta.pluginRouteId === "route.overview") roles.requestCatalogRefresh();
    const [results, metadata, roleCatalog] = await Promise.all([
      requestPageRefresh(window),
      refreshManagementMetadata(),
      showRoleSwitcher.value ? roles.loadCatalog().then(() => true, () => false) : true,
      refreshWebPluginCatalog(),
      pageNeedsRouteConfig.value ? loadGatewayEditorInBackground(true) : undefined
    ]);
    if (!current()) return;
    const routeId = typeof page.meta.pluginRouteId === "string" ? page.meta.pluginRouteId : "";
    if (routeId && !isWebPageRouteActive(pluginCatalogStore.pages.value, routeId)) {
      await router.replace({ name: PLUGIN_RECOVERY_ROUTE_NAME, query: { from: page.fullPath } });
      return;
    }
    if (showRoleSwitcher.value) {
      await roles.flushConfig();
      if (!current()) return;
      if (!roles.dirty) await roles.load();
      if (!current()) return;
    }
    if (!pageNeedsRouteConfig.value || !needsCombinedDiagnostics(routeId)) await ensurePageDiagnostics(true);
    if (!current()) return;
    const failed = !metadata || !roleCatalog || pluginCatalogStore.status.value !== "ready"
      || pluginCatalogStore.lastRefreshError.value || (showRoleSwitcher.value && roles.error)
      || (pageNeedsRouteConfig.value && store.error)
      || (routeId && webPageDataRequirements(routeId).includes("gateway.diagnostics") && store.managerError);
    const failure = results.find(result => !result.updated);
    if (failed || failure) showToast(failure?.message || t("部分状态未能刷新，请重试。"), "warning");
    else for (const result of results) showToast(result.message);
  } catch (error) {
    if (current()) showToast(userFacingError(error), "error");
  } finally {
    if (current()) refreshing.value = false;
  }
}

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!hasUnsavedChanges.value) return;
  event.preventDefault();
  event.returnValue = "";
}

async function canLeaveDirtyState(): Promise<boolean> {
  if (!hasUnsavedChanges.value) return true;
  return confirmDialog({
    title: t("切换配置？"),
    message: t("当前配置有未保存修改。确定要切换吗？"),
    confirmText: t("切换"),
    cancelText: t("保留修改")
  });
}

async function selectGateway(id: string): Promise<void> {
  if (!(await canLeaveDirtyState())) return;
  const gateway = store.gateways.find(candidate => candidate.id === id);
  const name = gateway ? configNameFor(gateway) : id;
  const scopedPath = routeScopedPathForCurrentPage(name, route.path);
  if (scopedPath && scopedPath !== route.path) {
    void router.push({ path: scopedPath, query: route.query, hash: route.hash });
  } else if (!scopedPath) {
    store.selectGateway(id);
  }
}
</script>

<template>
  <v-app :class="{ 'compact-navigation': compactNavigation }">
    <v-navigation-drawer v-if="!embeddedPlanView" v-model="drawer" :width="drawerWidth" :mobile-breakpoint="960" class="app-sidebar">
      <div class="sidebar-brand">
        <img :src="brandIconUrl" alt="" />
        <div class="sidebar-identity" data-no-i18n>
          <span class="sidebar-brand-name">RabiRoute</span>
          <div v-if="store.meta.version" class="sidebar-brand-version">v{{ store.meta.version }}</div>
        </div>
        <v-btn class="sidebar-close" variant="text" size="small" icon="mdi-dock-left" :aria-label="t('收起导航')" v-rr-tip="t('收起导航')" @click="drawer = false" />
      </div>
      <button type="button" class="sidebar-search" aria-keyshortcuts="Control+k Meta+k"
        :aria-label="t('全局搜索')" @click="workspacePanel = 'search'">
        <v-icon icon="mdi-magnify" size="18" />
        <span class="text-truncate" :title="t('全局搜索')">{{ t("全局搜索") }}</span>
        <kbd class="text-no-wrap">Ctrl K</kbd>
      </button>
      <div v-if="showRoleSwitcher || showRouteSwitcher" class="sidebar-context">
        <RoleSourcePicker v-if="showRoleSwitcher" @select="selectRole" />
        <v-autocomplete
          v-if="showRouteSwitcher && !showRoleSwitcher"
          class="context-route-picker mt-2"
          :model-value="store.selectedGatewayId"
          :items="routeOptions"
          aria-label="选择路由"
          density="compact"
          hide-details
          prepend-inner-icon="mdi-source-branch"
          @update:model-value="value => selectGateway(String(value || ''))"
        >
          <template #item="{ props: itemProps }">
            <v-list-item v-bind="itemProps" />
          </template>
          <template #selection="{ item }">
            <span class="text-truncate">{{ item.raw.title }}</span>
          </template>
        </v-autocomplete>
      </div>

      <nav class="sidebar-scroll" :aria-label="t('导航')">
        <div v-for="group in sidebarGroups" :key="group.key" class="sidebar-group">
          <div class="sidebar-group-label" data-no-i18n>{{ menu.labels[group.key] || t(group.title) }}</div>
          <router-link v-for="item in group.items" :key="item.routeId" :to="item.routeId === 'plugins' && updateSummary.count ? updateLocation : item.to" class="sidebar-link" active-class="is-active"
            :class="{ 'is-active': (item.routeId === 'route.overview' && roleServicesActive)
              || (item.routeId === 'role.agent-sessions' && isAgentServices)
              || (item.routeId === 'route.runtime' && showDiagnosticsHistoryTabs) }">
            <v-icon :icon="item.icon" />
            <span class="sidebar-link-label">{{ item.title }}</span>
            <v-chip v-if="item.routeId === 'plugins' && updateSummary.count" color="primary" size="x-small" class="ml-auto" :aria-label="t('待更新') + ' ' + updateSummary.count">{{ updateSummary.count }}</v-chip>
          </router-link>
        </div>
      </nav>

      <div class="sidebar-footer">
        <div class="sidebar-extra">
          <button type="button" class="sidebar-link" @click="workspacePanel = 'all'">
            <v-icon icon="mdi-view-grid-outline" /><span class="sidebar-link-label">{{ t("全部功能") }}</span>
          </button>
          <v-btn variant="text" icon="mdi-tune-variant" size="small" :aria-label="t('自定义菜单')" v-rr-tip="t('自定义菜单')" @click="workspacePanel = 'menu'" />
        </div>
        <div class="sidebar-dock">
          <div class="sidebar-status" role="status" :title='t(!managerConnected ? "服务未连接" : connectionLabel === "已连接" ? "服务已连接" : connectionLabel)'>
            <span class="connection-dot" :class="{ 'is-online': connectionLabel === '已连接', 'bg-warning': managerConnected && connectionLabel !== '已连接' }" aria-hidden="true" />
            <Transition name="sidebar-status" mode="out-in">
              <span :key="connectionLabel" class="sidebar-status-text" :class="{ 'is-offline': !managerConnected }">{{ t(connectionLabel) }}</span>
            </Transition>
            <div class="sidebar-tools">
              <LocaleSwitcher compact />
              <v-btn
                v-for="item in footerNavItems"
                :key="item.key"
                :to="item.to"
                :icon="item.icon"
                :aria-label="item.title"
                v-rr-tip="item.title"
                size="small"
                variant="text"
              />
              <v-btn icon="mdi-github" aria-label="GitHub" title="GitHub" v-rr-tip="'GitHub'" :href="store.meta.githubUrl" target="_blank" size="small" variant="text" />
              <v-menu v-if="sidebarCommands.length" location="top end" transition="slide-y-reverse-transition" :offset="6">
                <template #activator="{ props }">
                  <v-btn v-bind="props" icon="mdi-dots-horizontal" :aria-label="t('更多')" v-rr-tip="t('更多')" size="small" variant="text" />
                </template>
                <v-list class="sidebar-more-menu" density="compact">
                  <v-list-item
                    v-for="command in sidebarCommands"
                    :key="command.key"
                    :prepend-icon="command.icon"
                    :title="t(command.label)"
                    :disabled="commandState(command).enabled === false"
                    @click="executeCommand(command)"
                  />
                </v-list>
              </v-menu>
            </div>
          </div>
          <RabiAccountDock />
        </div>
      </div>
    </v-navigation-drawer>

    <WorkspaceDialog v-if="workspacePanel" v-model="workspacePanel" :menu="menu" :items="allNavItems"
      @save="saveMenu" @setup="store.openQuickSetup()" />
    <HomeEditor v-if="homeSettings" :layout="homeSettings" start="modules" @close="homeSettings = undefined"
      @save="homeSettings = undefined; notify(t('首页已保存'))" />
    <v-main class="shell-main" :style="{ '--rr-content-height': `calc(100dvh - ${embeddedPlanView ? 0 : pageHeaderHeight}px)` }"
      :class="{ 'is-home': isHome, 'navigation-collapsed': !drawer, 'is-embedded': embeddedPlanView, 'has-role-services-tabs': showRoleServicesTabs }">
    <div v-if="!embeddedPlanView && !isHome" ref="pageHeader">
    <header class="page-bar">
      <v-btn v-if="!drawer || viewportWidth < 960" class="page-bar-navigation" icon="mdi-menu" variant="text"
        :aria-label="t('导航')" v-rr-tip="t('导航')" :aria-expanded="drawer" @click="drawer = !drawer" />
      <div class="page-bar-heading">
        <div v-if="pageContext" class="page-bar-context" data-no-i18n>{{ pageContext }}</div>
        <Transition name="page-bar-title" mode="out-in">
          <h1 :key="pageTitle" class="page-bar-title">{{ pageTitle }}</h1>
        </Transition>
      </div>
      <div class="page-tabs-slot">
        <div v-if="showRoleServicesTabs" class="role-services-tabs">
          <v-tabs :model-value="activeRoleServicesTab" :aria-label="t(overviewMenu.title)" color="primary" show-arrows>
            <v-tab v-for="tab in roleServicesTabLinks" :key="tab.id" :id="`role-services-tab-${tab.id}`"
              :value="tab.id" :to="tab.to" :prepend-icon="tab.icon" aria-controls="role-services-panel">
              {{ t(tab.title) }}
            </v-tab>
          </v-tabs>
        </div>
        <div v-if="showDiagnosticsHistoryTabs" class="diagnostics-history-tabs">
          <DiagnosticsTabs active-tab="messages" />
        </div>
      </div>
      <div id="page-topbar-controls" class="topbar-page-controls" />
      <div class="page-bar-actions">
        <v-btn v-if="pageSaveFailure" variant="text" color="error" prepend-icon="mdi-alert-circle-outline"
          :title="pageSaveFailure.failure.value" @click="pageSaveFailure.flush()">{{ t('保存失败，重试') }}</v-btn>
        <v-btn v-if="store.saveState === 'conflict' && pageNeedsRouteConfig" variant="text" color="error"
          icon="mdi-file-refresh-outline" :aria-label="t('重新加载当前路线')" v-rr-tip="t('重新加载当前路线')"
          @click="reloadConflictingRoute" />
        <v-btn icon="mdi-refresh" variant="text" :loading="store.loading || refreshing" :aria-label="t('刷新状态')" v-rr-tip="t('刷新状态')" @click="refresh" />
        <template v-for="command in pageCommands" :key="command.key">
          <v-btn
            class="desktop-action"
            :color="command.appearance === 'primary' ? 'secondary' : undefined"
            :prepend-icon="command.icon"
            :variant="command.appearance === 'primary' ? 'flat' : 'tonal'"
            :loading="commandState(command).loading"
            :disabled="commandState(command).enabled === false"
            @click="executeCommand(command)"
          >
            {{ t(command.label) }}
          </v-btn>
          <v-btn
            class="mobile-action"
            :color="command.appearance === 'primary' ? 'secondary' : undefined"
            :icon="command.icon"
            :variant="command.appearance === 'primary' ? 'flat' : 'tonal'"
            :loading="commandState(command).loading"
            :disabled="commandState(command).enabled === false"
            :aria-label="t(command.label)"
            v-rr-tip="t(command.label)"
            @click="executeCommand(command)"
          />
        </template>
        <template v-for="command in roleServicesCommands" :key="command.key">
          <v-btn
            class="desktop-action"
            :color="command.appearance === 'primary' ? 'secondary' : undefined"
            :prepend-icon="command.icon"
            :variant="command.appearance === 'primary' ? 'flat' : 'tonal'"
            :loading="commandState(command).loading"
            :disabled="commandState(command).enabled === false"
            @click="executeCommand(command)"
          >
            {{ t(command.label) }}
          </v-btn>
          <v-btn
            class="mobile-action"
            :color="command.appearance === 'primary' ? 'secondary' : undefined"
            :icon="command.icon"
            :variant="command.appearance === 'primary' ? 'flat' : 'tonal'"
            :aria-label="t(command.label)"
            v-rr-tip="t(command.label)"
            :loading="commandState(command).loading"
            :disabled="commandState(command).enabled === false"
            @click="executeCommand(command)"
          />
        </template>
        <v-btn class="desktop-action" icon="mdi-magnify" variant="text"
          :aria-label="t('全局搜索')" v-rr-tip="t('全局搜索')" @click="workspacePanel = 'search'" />
      </div>
    </header>
    </div>
      <v-alert v-if="showStaleCatalog || pluginCatalogStore.partial.value" type="warning" variant="tonal" class="ma-4" role="status">
        <div v-if="showStaleCatalog">{{ t(pluginCatalogStore.lastRefreshError.value) }}</div>
        <div v-if="pluginCatalogStore.partial.value">{{ t("部分插件目录项暂不可用，其余功能可继续使用。") }}</div>
        <details v-if="pluginCatalogDiagnosticLabels.length">
          <summary>{{ t("查看详情") }}</summary>
          <div v-for="(label, index) in pluginCatalogDiagnosticLabels" :key="index" data-no-i18n>{{ label }}</div>
        </details>
      </v-alert>
      <v-alert v-if="missingPageRoute" type="error" variant="tonal" class="ma-4">
        {{ t("未找到当前路由") }}：<span data-no-i18n>{{ store.requestedRouteKey }}</span>
      </v-alert>
      <v-alert v-else-if="legacyRoleLink && legacyRoleIssue" type="warning" variant="tonal" class="ma-4">
        {{ legacyRoleIssue.message }}
        <v-btn v-if="legacyRoleIssue.settings && isWebPageRouteActive(pluginCatalogStore.pages.value, 'route.adapters')"
          variant="text" :to="legacyRoleIssue.settings">{{ t("打开路由配置") }}</v-btn>
      </v-alert>
      <v-alert v-else-if="invalidRoleSource" type="warning" variant="tonal" class="ma-4">
        {{ t("请重新选择来源电脑。") }}
      </v-alert>
      <v-alert v-else-if="roleLookupError" type="error" variant="tonal" class="ma-4">
        {{ roleLookupError }}
        <v-btn variant="text" @click="syncRolePage()">{{ t("重试") }}</v-btn>
      </v-alert>
      <RouteLoadingPage v-else-if="legacyRoleLink || findingRole" />
      <router-view v-if="!missingPageRoute && !legacyRoleLink && !blockRoleEditor" v-slot="{ Component, route: activeRoute }">
        <KeepAlive>
          <PluginPageHost
            restore-view
            :component="Component"
            :route-id="String(activeRoute.meta.pluginRouteId || '')"
            :id="showRoleServicesTabs ? 'role-services-panel' : undefined"
            :role="showRoleServicesTabs ? 'tabpanel' : undefined"
            :aria-labelledby="showRoleServicesTabs ? `role-services-tab-${activeRoleServicesTab}` : undefined"
            v-if="activeRoute.meta.keepAlive"
            :key="`${String(activeRoute.meta.pluginRouteId || activeRoute.name || activeRoute.path)}:${String(activeRoute.params.roleId || activeRoute.params.id || '')}:${String(activeRoute.query.source || '')}`"
          />
        </KeepAlive>
        <PluginPageHost :component="Component" :route-id="String(activeRoute.meta.pluginRouteId || '')" v-if="!activeRoute.meta.keepAlive"
          :id="showRoleServicesTabs ? 'role-services-panel' : undefined"
          :role="showRoleServicesTabs ? 'tabpanel' : undefined"
          :aria-labelledby="showRoleServicesTabs ? `role-services-tab-${activeRoleServicesTab}` : undefined"
          :key="`${String(activeRoute.meta.pluginRouteId || activeRoute.name || activeRoute.path)}:${String(activeRoute.params.roleId || activeRoute.params.id || '')}:${String(activeRoute.query.source || '')}`" />
      </router-view>
    </v-main>

    <QuickSetupDialog v-model="store.quickSetupDialogOpen" />
    <DataUpgradeDialog :view="dataUpgradeView" @close="dataUpgradeController.close" @confirm="dataUpgradeController.confirm" />
    <RrConfirmDialog />
    <RoleManagementActions ref="roleCreation" create-only :create-unavailable="!createRoleCommand" />
    <RrToastHost />
  </v-app>
</template>
