<script setup lang="ts">
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import ArchivedRoles from "../components/ArchivedRoles.vue";
import { useRoute, useRouter } from "vue-router";
const currentSettingsRoute = useRoute();
const router = useRouter();
import TimeoutSettings from "../components/TimeoutSettings.vue";
import ResourceCacheSettings from "../components/ResourceCacheSettings.vue";
import SelectionSpeechSettings from "../components/SelectionSpeechSettings.vue";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { routeScopedKnowledgeUrl, routeScopedOverviewUrl } from "../../../../../ribiwebgui/src/routeScopedNavigation";
import { configNameFor } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import { redirectCurrentWebguiToLan } from "../../../../../ribiwebgui/src/webguiLanRedirect";
import { copyTextToClipboard } from "../../../../../ribiwebgui/src/clipboard";
import { registerPageSaveAction } from "../../../../../ribiwebgui/src/pageSaveAction";
import { previewAccessDenied, readPersistentPreview, readPreview, writePersistentPreview, writePreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import TrustedWebRendererHost from "../../../../../ribiwebgui/src/components/TrustedWebRendererHost.vue";
import { confirmDialog } from "../../../../../ribiwebgui/src/components/ui/confirmDialog";
import { webRenderersAt } from "../../../../../ribiwebgui/src/pluginRenderers";
import {
  chatComposerKeys, readChatComposerShortcuts, saveChatComposerShortcuts, validChatComposerShortcuts,
  type ChatComposerShortcuts
} from "../../../../../ribiwebgui/src/chatComposerShortcuts";

const store = useGatewayStore();
const groups = [
  { id: "desktop", label: "桌面" },
  { id: "appearance", label: "外观" },
  { id: "workshop", label: "主题工坊" },
  { id: "widgets", label: "桌面小组件" },
  { id: "interaction", label: "交互" },
  { id: "system", label: "系统" },
  { id: "archived", label: "已归档角色" }
] as const;
type Group = typeof groups[number]["id"];
const tabPreviewKey = ["settings", "tab"];
const saved = readPersistentPreview(tabPreviewKey);
const previousGroups: Record<string, Group> = {
  selection: "interaction", chat: "interaction", storage: "system", lan: "system", timeouts: "system"
};
const group = ref<Group>(groups.find(item => item.id === saved)?.id ??
  (typeof saved === "string" && Object.hasOwn(previousGroups, saved) ? previousGroups[saved] : "desktop"));
const settingsRenderers = computed(() => webRenderersAt(pluginCatalogStore.settingsRenderers.value, "global.settings.sections"));
const desktopRenderers = computed(() => settingsRenderers.value.filter(item => item.slot !== "desktop-widgets"));
const widgetRenderers = computed(() => settingsRenderers.value.filter(item => item.slot === "desktop-widgets"));
// A previous Desktop bundle still owns its picker and dialog. Only offer inline tabs when it opts in.
const appearanceOwner = ref("");
const visibleGroups = computed(() => groups.filter(item =>
  appearanceOwner.value || (item.id !== "appearance" && item.id !== "workshop")));
const active = computed(() => visibleGroups.value.some(item => item.id === group.value) ? group.value : "desktop");
const desktopSection = computed(() => ["desktop", "appearance", "workshop"].includes(active.value));
const desktopSections = computed(() => desktopRenderers.value.map(renderer => ({
  renderer,
  context: renderer.slot === "desktop" ? {
    get view() { return active.value; },
    open: openTab,
    registerAppearance() {
      appearanceOwner.value = renderer.key;
      return () => { if (appearanceOwner.value === renderer.key) appearanceOwner.value = ""; };
    }
  } : undefined
})));
const widgetsVisited = ref(false);
const interactionVisited = ref(false);
const systemVisited = ref(false);
watch(active, tab => { if (tab === "widgets") widgetsVisited.value = true; }, { immediate: true });

const content = ref<HTMLElement>();
const navigation = ref<HTMLElement>();
const current = ref("");
const anchors = shallowRef<HTMLElement[]>([]);
const showAnchors = computed(() => anchors.value.length > 1 &&
  (!appearanceOwner.value || !desktopSection.value || desktopRenderers.value.length > 1));
const remembered = new Map<Group, string>();
if (typeof saved === "string" && Object.hasOwn(previousGroups, saved)) remembered.set(group.value, saved);

function offset() {
  const nav = navigation.value;
  return nav && window.matchMedia("(max-width: 860px)").matches ? nav.offsetHeight + 64 : 60;
}

// Short sections near the end cannot always reach the sticky header.
let clickedAt: number | undefined;
function navigate(anchor: HTMLElement) {
  current.value = anchor.dataset.settingsAnchor!;
  anchor.scrollIntoView({ block: "start", behavior: "instant" });
  clickedAt = window.scrollY;
}

let frame = 0;
function trackScroll() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const list = anchors.value;
    if (!list.length) return;
    if (clickedAt === window.scrollY) return;
    clickedAt = undefined;
    const top = offset();
    const active = list.filter(item => item.getBoundingClientRect().top <= top + 8).pop();
    const last = list[list.length - 1];
    const bottom = last.getBoundingClientRect().bottom;
    const firstTop = list[0].getBoundingClientRect().top;
    if (firstTop < top - 8 && bottom <= window.innerHeight + 4) current.value = last.dataset.settingsAnchor!;
    else current.value = (active ?? list[0]).dataset.settingsAnchor!;
  });
}

// A plugin can contribute anchors after its lazy renderer mounts.
function collectAnchors() {
  if (!content.value) return;
  const list = Array.from(content.value.querySelectorAll<HTMLElement>("[data-settings-anchor]"))
    .filter(item => item.closest("[data-group]")?.getAttribute("data-group") === group.value);
  if (list.length === anchors.value.length && list.every((item, index) => item === anchors.value[index])) return;
  clickedAt = undefined;
  anchors.value = list;
  const target = list.find(item => item.dataset.settingsAnchor === remembered.get(group.value));
  current.value = (target ?? list[0])?.dataset.settingsAnchor ?? "";
  if (target && target !== list[0]) navigate(target);
}

function selectGroup(next: Group) {
  if (next === group.value) return;
  remembered.set(group.value, current.value);
  group.value = next;
  writePersistentPreview(tabPreviewKey, next);
  nextTick(() => {
    collectAnchors();
    if (!anchors.value.length || anchors.value[0].dataset.settingsAnchor === current.value) {
      if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
    }
  });
}

function openTab(next: Group) {
  if (!visibleGroups.value.some(item => item.id === next)) return;
  const { workshop: _oldDialog, ...query } = currentSettingsRoute.query;
  void router.replace({ path: currentSettingsRoute.path, query: { ...query, tab: next }, hash: currentSettingsRoute.hash });
}

watch(() => currentSettingsRoute.query.tab, tab => {
  if (typeof tab !== "string") return;
  const found = groups.find(item => item.id === tab);
  if (found) selectGroup(found.id);
  else if (Object.hasOwn(previousGroups, tab)) {
    const next = previousGroups[tab];
    remembered.set(next, tab);
    if (group.value !== next) selectGroup(next);
    else {
      const target = anchors.value.find(item => item.dataset.settingsAnchor === tab);
      if (target) navigate(target);
    }
  }
}, { immediate: true });

watch(content, (element, _, cleanup) => {
  if (!element) return;
  const observer = new MutationObserver(collectAnchors);
  observer.observe(element, { childList: true, subtree: true });
  window.addEventListener("scroll", trackScroll, true);
  window.addEventListener("resize", trackScroll);
  collectAnchors();
  cleanup(() => {
    observer.disconnect();
    window.removeEventListener("scroll", trackScroll, true);
    window.removeEventListener("resize", trackScroll);
    cancelAnimationFrame(frame);
    frame = 0;
  });
}, { flush: "post" });
const chatShortcuts = ref(readChatComposerShortcuts());
const chatShortcutError = ref(false);

function updateChatShortcut(action: keyof ChatComposerShortcuts, key: unknown) {
  const next = { ...chatShortcuts.value, [action]: key };
  if (!validChatComposerShortcuts(next)) return;
  try {
    saveChatComposerShortcuts(next);
    chatShortcuts.value = next;
    chatShortcutError.value = false;
  } catch { chatShortcutError.value = true; }
}

const directoryPreviewKey = ["settings", "directories"];
const directoryPreview = readPreview<{ routeDir: string; rolesDir: string }>(directoryPreviewKey);
const routeDir = ref(directoryPreview?.routeDir ?? "");
const rolesDir = ref(directoryPreview?.rolesDir ?? "");
const dirSaving = ref(false);
const dirReading = ref(false);
const dirError = ref("");
const directoriesLoaded = ref(false);
const readDirectories = () => ({ routeDir: routeDir.value, rolesDir: rolesDir.value });
const requestedDirectories = ref(readDirectories());
const savedDirectories = ref(JSON.stringify(requestedDirectories.value));
const directorySnapshot = computed(() => JSON.stringify(requestedDirectories.value));
const directoryDirty = computed(() => directorySnapshot.value !== savedDirectories.value);
type WebguiLanUrl = { name?: string; address: string; cidr?: string; url: string };
type WebguiLanAccess = {
  enabled: boolean;
  tokenConfigured: boolean;
  token: string;
  canManage: boolean;
  managerHost: string;
  managerPort: number;
  listeningOnLan: boolean;
  restartRequired: boolean;
  hostManagedByEnvironment: boolean;
  urls: WebguiLanUrl[];
};
const emptyLanAccess = (): WebguiLanAccess => ({
  enabled: false,
  tokenConfigured: false,
  token: "",
  canManage: false,
  managerHost: "127.0.0.1",
  managerPort: 0,
  listeningOnLan: false,
  restartRequired: false,
  hostManagedByEnvironment: false,
  urls: []
});
const webguiLanAccess = ref<WebguiLanAccess>(emptyLanAccess());
const webguiLanSaving = ref(false);
const lanLoaded = ref(false);
const lanPage = new AbortController();
let lanReading = false;
const tokenReady = computed(() => lanLoaded.value && webguiLanAccess.value.canManage && !webguiLanSaving.value);
const requestedLan = ref<boolean | null>(null);
const lanDirty = computed(() => requestedLan.value !== null && requestedLan.value !== webguiLanAccess.value.enabled);
const lanReady = computed(() => lanLoaded.value && webguiLanAccess.value.canManage && !webguiLanAccess.value.hostManagedByEnvironment);
const webguiLanError = ref("");
const webguiLanNotice = ref("");

function checkedLanAccess(ok: boolean, body: { code?: number; data?: WebguiLanAccess; message?: string } | null): WebguiLanAccess {
  const access = body?.data;
  if (!ok || body?.code !== 0 || typeof access?.canManage !== "boolean" ||
      typeof access.tokenConfigured !== "boolean" || typeof access.token !== "string" ||
      (!access.tokenConfigured && access.token) || typeof access.enabled !== "boolean" ||
      typeof access.hostManagedByEnvironment !== "boolean" || !Array.isArray(access.urls) ||
      access.urls.some(row => typeof row?.url !== "string" || typeof row.address !== "string")) {
    throw new Error(body?.message || "读取局域网 WebGUI 配置失败");
  }
  return access;
}

async function loadDirConfig() {
  if (dirReading.value || directoriesLoaded.value || lanPage.signal.aborted) return;
  dirReading.value = true;
  dirError.value = "";
  try {
    const signal = AbortSignal.any([lanPage.signal, AbortSignal.timeout(15_000)]);
    const res = await fetch("/manager-config", { cache: "no-store", signal });
    signal.throwIfAborted();
    if (previewAccessDenied(res.status)) {
      writePreview(directoryPreviewKey, undefined);
      routeDir.value = "";
      rolesDir.value = "";
      requestedDirectories.value = readDirectories();
      savedDirectories.value = directorySnapshot.value;
      throw new Error("读取目录配置失败");
    }
    const data = await res.json();
    signal.throwIfAborted();
    if (!res.ok || data?.code !== 0 || typeof (data.routeDir ?? "") !== "string" ||
        typeof (data.rolesDir ?? "") !== "string") {
      throw new Error(data?.message || "读取目录配置失败");
    }
    routeDir.value = data.routeDir ?? "";
    rolesDir.value = data.rolesDir ?? "";
    requestedDirectories.value = readDirectories();
    savedDirectories.value = directorySnapshot.value;
    directoriesLoaded.value = true;
    writePreview(directoryPreviewKey, requestedDirectories.value);
  } catch (error) {
    if (!lanPage.signal.aborted) dirError.value = userFacingError(error);
  } finally {
    dirReading.value = false;
  }
}

async function loadWebguiLanAccess(): Promise<void> {
  if (lanReading || lanLoaded.value || lanPage.signal.aborted) return;
  lanReading = true;
  webguiLanError.value = "";
  try {
    const signal = AbortSignal.any([lanPage.signal, AbortSignal.timeout(15_000)]);
    const response = await fetch("/api/webgui-access", { signal, cache: "no-store" });
    const body = await response.json();
    signal.throwIfAborted();
    webguiLanAccess.value = checkedLanAccess(response.ok, body);
    lanLoaded.value = true;
  } catch (error) {
    if (!lanPage.signal.aborted) webguiLanError.value = userFacingError(error);
  } finally {
    lanReading = false;
  }
}

async function updateWebguiLanAccess(
  patch: { enabled?: boolean; regenerateToken?: boolean },
  redirectCurrent = true
): Promise<void> {
  if (lanPage.signal.aborted || !lanLoaded.value || webguiLanSaving.value || !webguiLanAccess.value.canManage) throw new Error("局域网 WebGUI 配置当前无法保存。");
  webguiLanSaving.value = true;
  webguiLanError.value = "";
  webguiLanNotice.value = "";
  try {
    const response = await fetch("/api/webgui-access", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch)
    });
    const body = await response.json();
    const access = checkedLanAccess(response.ok, body);
    if (lanPage.signal.aborted) return;
    webguiLanAccess.value = access;
    if (redirectCurrent && redirectCurrentWebguiToLan(webguiLanAccess.value)) return;
    webguiLanNotice.value = webguiLanAccess.value.restartRequired
      ? "配置已保存；重启 Manager 后监听范围才会改变。"
      : "局域网 WebGUI 配置已更新。";
  } catch (error) {
    // Even a lost response can mean the key changed. Only a fresh GET can enable another edit.
    lanLoaded.value = false;
    webguiLanAccess.value = emptyLanAccess();
    if (!lanPage.signal.aborted) webguiLanError.value = userFacingError(error);
    throw error;
  } finally {
    webguiLanSaving.value = false;
  }
}

function toggleWebguiLanAccess(enabled: boolean | null): void {
  if (typeof enabled !== "boolean") return;
  requestedLan.value = enabled;
}

async function regenerateWebguiLanToken(): Promise<void> {
  if (!tokenReady.value || lanPage.signal.aborted) return;
  const access = webguiLanAccess.value;
  if (access.tokenConfigured && !(await confirmDialog({
    tone: "danger",
    title: translateText("轮换访问密钥？"),
    message: translateText("轮换访问密钥会立即使旧链接失效。确定继续吗？"),
    confirmText: translateText("轮换密钥"),
    cancelText: translateText("取消")
  }))) return;
  if (lanPage.signal.aborted || !tokenReady.value || access !== webguiLanAccess.value) return;
  try {
    await updateWebguiLanAccess({ regenerateToken: true });
  } catch {
    // The card shows the actionable error.
  }
}

const primaryWebguiLanUrl = computed(() => webguiLanAccess.value.urls[0]?.url || "");
const selectedRouteOverviewLanUrl = computed(() => {
  const gateway = store.selectedGateway;
  return gateway
    ? routeScopedOverviewUrl(primaryWebguiLanUrl.value, configNameFor(gateway))
    : primaryWebguiLanUrl.value;
});
const selectedRouteKnowledgeLanUrl = computed(() => {
  const gateway = store.selectedGateway;
  return gateway
    ? routeScopedKnowledgeUrl(primaryWebguiLanUrl.value, configNameFor(gateway))
    : "";
});
const webguiLanStatusText = computed(() => {
  const access = webguiLanAccess.value;
  if (access.hostManagedByEnvironment) return `监听地址由 GATEWAY_MANAGER_HOST=${access.managerHost} 管理。`;
  if (access.restartRequired) return access.enabled
    ? "已允许局域网访问；重启 Manager 后开始监听局域网。"
    : "已关闭局域网访问；重启 Manager 后恢复为仅本机监听。";
  if (access.listeningOnLan) return "Manager 正在监听局域网；非本机请求必须携带访问密钥。";
  return "Manager 当前只监听本机回环地址，局域网设备无法连接。";
});

async function copyWebguiLanText(value: string, successMessage: string): Promise<void> {
  if (!value) {
    webguiLanError.value = "当前没有可复制的局域网地址。";
    return;
  }
  try {
    await copyTextToClipboard(value);
    webguiLanNotice.value = successMessage;
    webguiLanError.value = "";
  } catch (error) {
    webguiLanError.value = `复制失败：${userFacingError(error)}`;
  }
}

async function saveDirConfig(): Promise<void> {
  dirSaving.value = true;
  dirError.value = "";
  try {
    const submitted = requestedDirectories.value;
    const res = await fetch("/manager-config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ routeDir: submitted.routeDir || undefined, rolesDir: submitted.rolesDir || undefined })
    });
    const data = await res.json();
    if (data.code !== 0) throw new Error(data.message || "保存失败");
    const committed = { routeDir: data.routeDir ?? "", rolesDir: data.rolesDir ?? "" };
    if (routeDir.value === submitted.routeDir) routeDir.value = committed.routeDir;
    if (rolesDir.value === submitted.rolesDir) rolesDir.value = committed.rolesDir;
    if (requestedDirectories.value === submitted) requestedDirectories.value = committed;
    savedDirectories.value = JSON.stringify(committed);
    writePreview(directoryPreviewKey, committed);
  } catch (e) {
    dirError.value = userFacingError(e);
    throw e;
  } finally {
    dirSaving.value = false;
  }
}

const stopDirectorySave = registerPageSaveAction({
  dirty: directoryDirty, ready: directoriesLoaded, saving: dirSaving, save: saveDirConfig
}, 0, directorySnapshot);
const stopLanSave = registerPageSaveAction({
  dirty: lanDirty, ready: lanReady, saving: webguiLanSaving,
  save: async () => {
    const enabled = requestedLan.value;
    if (enabled !== null) await updateWebguiLanAccess({ enabled });
    if (requestedLan.value === enabled) requestedLan.value = null;
  }
}, 0, requestedLan);

// First visits start only the selected group. Hidden sections retain their pending drafts.
watch([active, () => currentSettingsRoute.path], ([tab, path]) => {
  if (path === "/settings/archived-roles") return;
  if (tab === "interaction") interactionVisited.value = true;
  if (tab !== "system" || systemVisited.value) return;
  systemVisited.value = true;
  void loadDirConfig();
  void loadWebguiLanAccess();
}, { immediate: true });
onBeforeUnmount(() => { lanPage.abort(); stopDirectorySave(); stopLanSave(); });
</script>

<template>
  <ArchivedRoles v-if="currentSettingsRoute.path === '/settings/archived-roles'" />
  <div v-else class="page-shell settings-page">
    <header class="page-header settings-heading">
      <div>
        <h1 class="page-title">{{ translateText('设置') }}</h1>
        <div class="page-subtitle">{{ translateText('按功能分类管理桌面、朗读、存储与网络设置。') }}</div>
      </div>
    </header>

    <v-tabs :model-value="active" class="settings-groups" color="primary" show-arrows height="44"
      :aria-label="translateText('设置分类')" @update:model-value="openTab">
      <v-tab v-for="item in visibleGroups" :key="item.id" :value="item.id">{{ translateText(item.label) }}</v-tab>
    </v-tabs>
    <div class="settings-layout">
      <nav v-show="showAnchors" ref="navigation" class="settings-nav" :aria-label="translateText('页内导航')">
        <button v-for="item in anchors" :key="item.dataset.settingsAnchor" type="button" class="settings-nav-item"
          :class="{ active: current === item.dataset.settingsAnchor }"
          :aria-current="current === item.dataset.settingsAnchor ? 'location' : undefined" @click="navigate(item)">
          <v-icon :icon="item.dataset.icon" size="20" />
          <span class="settings-nav-copy">
            <strong>{{ translateText(item.dataset.label!) }}</strong>
            <small v-if="item.dataset.note">{{ translateText(item.dataset.note) }}</small>
          </span>
        </button>
      </nav>
      <div ref="content" class="settings-content" :class="{ 'settings-empty': !showAnchors }">
        <section v-show="desktopSection" data-group="desktop" id="settings-panel-desktop" class="settings-stack">
          <div v-for="{ renderer, context } in desktopSections" :key="renderer.key"
            v-show="active === 'desktop' || renderer.key === appearanceOwner">
            <TrustedWebRendererHost :renderers="[renderer]" :context="context" />
          </div>
          <v-alert v-if="!desktopRenderers.length" type="info" variant="tonal">{{ translateText('桌面设置暂不可用') }}</v-alert>
        </section>
        <section v-if="widgetsVisited" v-show="group === 'widgets'" data-group="widgets" class="settings-stack">
          <TrustedWebRendererHost :renderers="widgetRenderers" />
          <v-alert v-if="!widgetRenderers.length" type="info" variant="tonal">{{ translateText('暂无可用的桌面小组件') }}</v-alert>
        </section>
        <section v-if="group === 'archived'" data-group="archived" class="settings-archived">
          <ArchivedRoles />
        </section>
        <section v-show="group === 'interaction'" data-group="interaction" id="settings-panel-selection"
          data-settings-anchor="selection" data-label="划词与朗读" data-icon="mdi-format-color-highlight">
          <SelectionSpeechSettings v-if="interactionVisited" />
        </section>

        <section v-show="group === 'interaction'" data-group="interaction" id="settings-panel-chat"
          data-settings-anchor="chat" data-label="聊天与输入" data-icon="mdi-keyboard-outline">
          <v-card class="app-card glass-card section-card app-card--flat">
            <div class="section-title-row">
              <div>
                <div class="section-title">{{ translateText('聊天快捷键') }}</div>
                <div class="section-note">{{ translateText('适用于 Agent 会话。修改后立即生效，保存在当前浏览器。') }}</div>
              </div>
            </div>
            <v-alert v-if="chatShortcutError" type="error" variant="tonal" density="compact" class="mb-3">{{ translateText('无法保存聊天快捷键。') }}</v-alert>
            <div class="form-grid">
              <v-autocomplete :model-value="chatShortcuts.send" :items="chatComposerKeys.filter(key => key !== chatShortcuts.newline)" :label="translateText('发送快捷键')" density="compact" hide-details @update:model-value="updateChatShortcut('send', $event)" />
              <v-autocomplete :model-value="chatShortcuts.newline" :items="chatComposerKeys.filter(key => key !== chatShortcuts.send)" :label="translateText('换行快捷键')" density="compact" hide-details @update:model-value="updateChatShortcut('newline', $event)" />
            </div>
          </v-card>
        </section>

        <section v-show="group === 'system'" data-group="system" id="settings-panel-storage"
          data-settings-anchor="storage" data-label="存储与目录" data-icon="mdi-folder-cog-outline">
          <div class="settings-stack">
            <ResourceCacheSettings v-if="systemVisited" />
            <v-card class="app-card glass-card section-card app-card--flat">
              <div class="section-title-row">
                <div>
                  <div class="section-title">{{ translateText('目录配置') }}</div>
                  <div class="section-note">{{ translateText('全局目录设置，影响所有路由。修改后重启 Manager 生效。') }}</div>
                </div>
              </div>
              <v-alert v-if="dirError" type="error" variant="tonal" density="compact" class="mb-3">
                {{ dirError }}
                <v-btn v-if="!directoriesLoaded" variant="text" size="small" @click="loadDirConfig">{{ translateText('重试') }}</v-btn>
              </v-alert>
              <div v-else-if="dirReading" role="status" class="section-note">{{ translateText('正在读取设置…') }}</div>
              <div class="form-grid">
                <v-text-field v-model="routeDir" :disabled="!directoriesLoaded" @blur="requestedDirectories = readDirectories()" :label="translateText('路由数据目录')" placeholder="data/route" density="compact" hide-details />
                <v-text-field v-model="rolesDir" :disabled="!directoriesLoaded" @blur="requestedDirectories = readDirectories()" :label="translateText('角色目录')" placeholder="data/roles" density="compact" hide-details />
              </div>
            </v-card>
          </div>
        </section>

        <section v-show="group === 'system'" data-group="system" id="settings-panel-lan"
          data-settings-anchor="lan" data-label="局域网访问" data-icon="mdi-lan">
          <v-card class="app-card glass-card section-card app-card--flat">
            <div class="section-title-row compact-row mb-2">
              <div>
                <div class="section-title">{{ translateText('局域网访问 WebGUI') }}</div>
                <div class="section-note">{{ translateText('让同一局域网中的手机或电脑直接访问这台 Rabi PC；访问密钥由 Manager 统一校验。') }}</div>
              </div>
              <v-switch v-if="lanLoaded"
                :model-value="requestedLan ?? webguiLanAccess.enabled"
                :label="translateText('允许局域网访问')"
                color="success"
                density="compact"
                inset
                hide-details
                :loading="webguiLanSaving"
                :disabled="webguiLanSaving || !lanReady"
                @update:model-value="toggleWebguiLanAccess"
              />
            </div>
            <v-alert v-if="webguiLanError" type="error" variant="tonal" density="compact" class="mb-3">
              {{ webguiLanError }}
              <v-btn v-if="!lanLoaded" variant="text" size="small" @click="loadWebguiLanAccess">{{ translateText('重试') }}</v-btn>
            </v-alert>
            <div v-else-if="!lanLoaded" role="status" class="section-note">{{ translateText('正在读取设置…') }}</div>
            <template v-if="lanLoaded">
            <v-alert v-if="webguiLanNotice" type="success" variant="tonal" density="compact" class="mb-3">{{ webguiLanNotice }}</v-alert>
            <v-alert
              :type="webguiLanAccess.restartRequired ? 'warning' : webguiLanAccess.listeningOnLan ? 'success' : 'info'"
              variant="tonal"
              density="compact"
              class="mb-3"
            >
              {{ webguiLanStatusText }}
            </v-alert>
            <v-alert v-if="!webguiLanAccess.canManage" type="info" variant="tonal" density="compact" class="mb-3">
              {{ translateText('开关和密钥只能在运行 Manager 的 Rabi PC 本机管理。') }}
            </v-alert>
            <div class="form-grid">
              <v-text-field
                :model-value="webguiLanAccess.token"
                :label="translateText('WebGUI 局域网访问密钥')"
                :placeholder="webguiLanAccess.tokenConfigured ? translateText('已配置；仅本机显示明文') : translateText('点击生成访问密钥')"
                type="password"
                density="compact"
                readonly
                hide-details
              />
              <v-text-field
                :model-value="selectedRouteOverviewLanUrl"
                :label="store.selectedGateway ? `${translateText('当前 Route 控制台链接')} · ${configNameFor(store.selectedGateway)}` : translateText('局域网访问链接')"
                :placeholder="translateText('启用并生成密钥后显示')"
                density="compact"
                readonly
                hide-details
              />
              <v-text-field v-if="store.selectedGateway"
                :model-value="selectedRouteKnowledgeLanUrl"
                :label="`${translateText('当前 Route 知识库链接')} · ${configNameFor(store.selectedGateway)}`"
                :placeholder="translateText('启用并生成密钥后显示')"
                density="compact"
                readonly
                hide-details
              />
            </div>
            <div class="hero-actions mt-3">
              <v-btn
                prepend-icon="mdi-key-plus"
                variant="tonal"
                color="primary"
                :loading="webguiLanSaving"
                :disabled="!tokenReady"
                @click="regenerateWebguiLanToken"
              >
                {{ webguiLanAccess.tokenConfigured ? translateText("轮换访问密钥") : translateText("生成访问密钥") }}
              </v-btn>
              <v-btn
                prepend-icon="mdi-link-variant"
                variant="tonal"
                :disabled="!selectedRouteOverviewLanUrl || !webguiLanAccess.token"
                @click="copyWebguiLanText(selectedRouteOverviewLanUrl, translateText('已复制局域网访问链接'))"
              >
                {{ translateText("复制访问链接") }}
              </v-btn>
              <v-btn
                prepend-icon="mdi-content-copy"
                variant="text"
                :disabled="!webguiLanAccess.token"
                @click="copyWebguiLanText(webguiLanAccess.token, translateText('已复制 WebGUI 访问密钥'))"
              >
                {{ translateText("复制密钥") }}
              </v-btn>
              <v-btn v-if="store.selectedGateway"
                prepend-icon="mdi-notebook-check-outline"
                variant="tonal"
                :disabled="!selectedRouteKnowledgeLanUrl || !webguiLanAccess.token"
                @click="copyWebguiLanText(selectedRouteKnowledgeLanUrl, translateText('已复制当前 Route 知识库链接'))"
              >
                {{ translateText("复制 Route 知识库链接") }}
              </v-btn>
            </div>
            <div class="section-note mt-3">
              {{ translateText('其他设备必须使用这台 Rabi PC 的局域网 IP，不能使用 127.0.0.1。若重启后仍无法连接，请确认 RabiRouteHost.exe 正在运行，并按 Host READY 当前发布的动态 Manager 地址检查 Windows 防火墙。') }}
            </div>
            </template>
          </v-card>
        </section>

        <section v-show="group === 'system'" data-group="system" id="settings-panel-timeouts"
          data-settings-anchor="timeouts" data-label="超时设置" data-icon="mdi-timer-sand">
          <TimeoutSettings v-if="systemVisited" />
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shell-main:not(.is-embedded) .settings-heading {
  display: none;
}

.settings-page {
  gap: 24px;
}

.settings-archived :deep(.page-shell) { padding: 0; }
.settings-archived :deep(.page-header) { display: none; }

.settings-groups {
  position: sticky;
  top: 0;
  z-index: 4;
  background: var(--rr-surface);
  border-bottom: 1px solid var(--rr-border);
}

.settings-groups :deep(.v-slide-group__content) { gap: 26px; }
.settings-groups :deep(.v-tab) {
  min-width: auto;
  padding-inline: 2px;
  font-weight: var(--rr-weight-regular, 400);
  color: var(--rr-muted);
  text-transform: none;
}
.settings-groups :deep(.v-tab--selected) { font-weight: 650; color: var(--rr-accent-text); }

.settings-content, .settings-content :deep([data-settings-anchor]) {
  scroll-margin-top: 60px;
}

.settings-layout {
  display: grid;
  grid-template-columns: minmax(200px, 236px) minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  min-width: 0;
}

.settings-nav {
  position: sticky;
  top: 60px;
  max-height: calc(100dvh - 76px);
  overflow-y: auto;
  display: grid;
  gap: 2px;
  min-width: 0;
  border: 1px solid var(--rr-border-soft);
  border-radius: var(--rr-card-radius, 10px);
  padding: 6px;
  background: var(--rr-surface);
}

.settings-nav-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  min-width: 0;
  border: 0;
  border-radius: var(--rr-radius-m);
  padding: 10px 12px;
  background: transparent;
  color: var(--rr-text);
  text-align: left;
  cursor: pointer;
  transition: background var(--rr-duration-fast, .15s) var(--rr-ease-out, ease), color var(--rr-duration-fast, .15s) var(--rr-ease-out, ease);
}

.settings-nav-item :deep(.v-icon) {
  margin-top: 1px;
  color: var(--rr-muted);
}

.settings-nav-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.settings-nav-copy strong {
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.settings-nav-copy small {
  color: var(--rr-muted-soft);
  font-size: 11px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.settings-nav-item:hover {
  background: var(--rr-subtle);
}

.settings-nav-item.active {
  background: var(--rr-accent-surface);
  color: var(--rr-accent-text);
  box-shadow: inset 2px 0 0 var(--rr-accent);
}

.settings-nav-item.active :deep(.v-icon) {
  color: var(--rr-accent-text);
}

.settings-nav-item:focus-visible {
  outline: 2px solid var(--rr-accent);
  outline-offset: 1px;
}

.settings-content {
  display: grid;
  gap: 16px;
  min-width: 0;
}

.settings-empty { grid-column: 1 / -1; }

.settings-stack {
  display: grid;
  gap: 16px;
  min-width: 0;
}

@media (max-width: 860px) {
  .settings-page { gap: 14px; }
  .settings-groups :deep(.v-slide-group__content) { gap: 18px; }
  .settings-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }

  .settings-nav {
    top: 48px;
    z-index: 3;
    grid-auto-flow: column;
    grid-auto-columns: minmax(150px, 1fr);
    overflow-x: auto;
    padding: 6px;
  }

  .settings-content, .settings-content :deep([data-settings-anchor]) { scroll-margin-top: 124px; }

  .settings-nav-copy small {
    display: none;
  }
}
</style>
