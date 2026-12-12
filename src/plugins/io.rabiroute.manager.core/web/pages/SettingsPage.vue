<script setup lang="ts">
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import { useRoleStore } from "../../../../../ribiwebgui/src/stores/roleStore";
import ArchivedRoles from "../components/ArchivedRoles.vue";
import { useRoute } from "vue-router";
const currentSettingsRoute = useRoute();
const settingsRoleStore = useRoleStore();
import TimeoutSettings from "../components/TimeoutSettings.vue";
import ResourceCacheSettings from "../components/ResourceCacheSettings.vue";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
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
const settingsTabs = [
  { value: "desktop", label: "桌面与聊天" },
  { value: "storage", label: "存储与目录" },
  { value: "lan", label: "局域网访问" },
  { value: "timeouts", label: "超时设置" }
] as const;
const tabPreviewKey = ["settings", "tab"];
const savedTab = readPersistentPreview(tabPreviewKey);
const activeSettingsTab = ref(settingsTabs.find(tab => tab.value === savedTab)?.value ?? "desktop");
watch(activeSettingsTab, tab => writePersistentPreview(tabPreviewKey, tab));
const settingsRenderers = computed(() => webRenderersAt(pluginCatalogStore.settingsRenderers.value, "global.settings.sections"));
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
const webguiLanAccess = ref<WebguiLanAccess>({
  enabled: false,
  tokenConfigured: false,
  token: "",
  canManage: true,
  managerHost: "127.0.0.1",
  managerPort: 0,
  listeningOnLan: false,
  restartRequired: false,
  hostManagedByEnvironment: false,
  urls: []
});
const webguiLanSaving = ref(false);
const lanLoaded = ref(false);
const requestedLan = ref<boolean | null>(null);
const lanDirty = computed(() => requestedLan.value !== null && requestedLan.value !== webguiLanAccess.value.enabled);
const lanReady = computed(() => lanLoaded.value && webguiLanAccess.value.canManage && !webguiLanAccess.value.hostManagedByEnvironment);
const webguiLanError = ref("");
const webguiLanNotice = ref("");

async function loadDirConfig() {
  try {
    const res = await fetch("/manager-config");
    const data = await res.json();
    if (!res.ok || data.code !== 0) {
      if (previewAccessDenied(res.status)) {
        writePreview(directoryPreviewKey, undefined);
        routeDir.value = "";
        rolesDir.value = "";
        requestedDirectories.value = readDirectories();
        savedDirectories.value = directorySnapshot.value;
      }
      throw new Error(data.message || "读取目录配置失败");
    }
    routeDir.value = data.routeDir ?? "";
    rolesDir.value = data.rolesDir ?? "";
    requestedDirectories.value = readDirectories();
    savedDirectories.value = directorySnapshot.value;
    directoriesLoaded.value = true;
    writePreview(directoryPreviewKey, requestedDirectories.value);
  } catch (error) { dirError.value = userFacingError(error); }
}

async function loadWebguiLanAccess(): Promise<void> {
  try {
    const response = await fetch("/api/webgui-access");
    const body = await response.json();
    if (!response.ok || body.code !== 0 || !body.data) throw new Error(body.message || "读取局域网 WebGUI 配置失败");
    webguiLanAccess.value = body.data as WebguiLanAccess;
    lanLoaded.value = true;
    webguiLanError.value = "";
  } catch (error) {
    webguiLanError.value = userFacingError(error);
  }
}

async function updateWebguiLanAccess(
  patch: { enabled?: boolean; regenerateToken?: boolean },
  redirectCurrent = true
): Promise<void> {
  if (webguiLanSaving.value || !webguiLanAccess.value.canManage) throw new Error("局域网 WebGUI 配置当前无法保存。");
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
    if (!response.ok || body.code !== 0 || !body.data) throw new Error(body.message || "保存局域网 WebGUI 配置失败");
    webguiLanAccess.value = body.data as WebguiLanAccess;
    if (redirectCurrent && redirectCurrentWebguiToLan(webguiLanAccess.value)) return;
    webguiLanNotice.value = webguiLanAccess.value.restartRequired
      ? "配置已保存；重启 Manager 后监听范围才会改变。"
      : "局域网 WebGUI 配置已更新。";
  } catch (error) {
    webguiLanError.value = userFacingError(error);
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
  if (webguiLanAccess.value.tokenConfigured && !(await confirmDialog({
    tone: "danger",
    title: translateText("轮换访问密钥？"),
    message: translateText("轮换访问密钥会立即使旧链接失效。确定继续吗？"),
    confirmText: translateText("轮换密钥"),
    cancelText: translateText("取消")
  }))) return;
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

onMounted(() => { void Promise.all([loadDirConfig(), loadWebguiLanAccess()]); });
onBeforeUnmount(() => { stopDirectorySave(); stopLanSave(); });
</script>

<template>
  <ArchivedRoles v-if="currentSettingsRoute.path === '/settings/archived-roles'" />
  <div v-else class="page-shell">
    <header class="page-header settings-heading">
      <h1 class="page-title">{{ translateText('设置') }}</h1>
    </header>
    <div class="settings-toolbar">
      <v-tabs v-model="activeSettingsTab" color="primary" show-arrows class="settings-tabs"
        :aria-label="translateText('设置分类')">
        <v-tab v-for="tab in settingsTabs" :id="`settings-tab-${tab.value}`" :key="tab.value"
          :value="tab.value" :aria-controls="`settings-panel-${tab.value}`">
          {{ translateText(tab.label) }}
        </v-tab>
      </v-tabs>
      <v-btn :to="{ path: '/settings/archived-roles', query: settingsRoleStore.sourceDeviceId ? { source: settingsRoleStore.sourceDeviceId } : {} }"
        prepend-icon="mdi-archive-outline" variant="tonal" size="small">
        {{ translateText('已归档角色') }}
      </v-btn>
    </div>

    <section v-show="activeSettingsTab === 'desktop'" id="settings-panel-desktop" role="tabpanel"
      aria-labelledby="settings-tab-desktop" class="rr-panel-enter" :class="{ 'two-column': settingsRenderers.length }">
      <TrustedWebRendererHost :renderers="settingsRenderers" />
      <v-card class="app-card glass-card section-card">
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

    <section v-show="activeSettingsTab === 'storage'" id="settings-panel-storage" role="tabpanel"
      aria-labelledby="settings-tab-storage" class="two-column rr-panel-enter">
      <ResourceCacheSettings />
      <v-card class="app-card glass-card section-card">
        <div class="section-title-row">
          <div>
            <div class="section-title">目录配置</div>
            <div class="section-note">全局目录设置，影响所有路由。修改后重启 Manager 生效。</div>
          </div>
        </div>
        <v-alert v-if="dirError" type="error" variant="tonal" density="compact" class="mb-3">{{ dirError }}</v-alert>
        <div class="form-grid">
          <v-text-field v-model="routeDir" :disabled="!directoriesLoaded" @blur="requestedDirectories = readDirectories()" label="路由数据目录" placeholder="data/route" density="compact" hide-details />
          <v-text-field v-model="rolesDir" :disabled="!directoriesLoaded" @blur="requestedDirectories = readDirectories()" label="角色目录" placeholder="data/roles" density="compact" hide-details />
        </div>
      </v-card>
    </section>

    <section v-show="activeSettingsTab === 'lan'" id="settings-panel-lan" role="tabpanel"
      aria-labelledby="settings-tab-lan" class="rr-panel-enter">
      <v-card class="app-card glass-card section-card">
        <div class="section-title-row compact-row mb-2">
          <div>
            <div class="section-title">局域网访问 WebGUI</div>
            <div class="section-note">让同一局域网中的手机或电脑直接访问这台 Rabi PC；访问密钥由 Manager 统一校验。</div>
          </div>
          <v-switch
            :model-value="requestedLan ?? webguiLanAccess.enabled"
            label="允许局域网访问"
            color="success"
            density="compact"
            inset
            hide-details
            :loading="webguiLanSaving"
            :disabled="webguiLanSaving || !lanReady"
            @update:model-value="toggleWebguiLanAccess"
          />
        </div>
        <v-alert v-if="webguiLanError" type="error" variant="tonal" density="compact" class="mb-3">{{ webguiLanError }}</v-alert>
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
          开关和密钥只能在运行 Manager 的 Rabi PC 本机管理。
        </v-alert>
        <div class="form-grid">
          <v-text-field
            :model-value="webguiLanAccess.token"
            label="WebGUI 局域网访问密钥"
            :placeholder="webguiLanAccess.tokenConfigured ? '已配置；仅本机显示明文' : '点击生成访问密钥'"
            type="password"
            density="compact"
            readonly
            hide-details
          />
          <v-text-field
            :model-value="selectedRouteOverviewLanUrl"
            :label="store.selectedGateway ? `当前 Route 控制台链接 · ${configNameFor(store.selectedGateway)}` : '局域网访问链接'"
            placeholder="启用并生成密钥后显示"
            density="compact"
            readonly
            hide-details
          />
          <v-text-field
            :model-value="selectedRouteKnowledgeLanUrl"
            :label="store.selectedGateway ? `当前 Route 知识库链接 · ${configNameFor(store.selectedGateway)}` : '当前 Route 知识库链接'"
            placeholder="请先选择 Route"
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
            :disabled="!webguiLanAccess.canManage"
            @click="regenerateWebguiLanToken"
          >
            {{ webguiLanAccess.tokenConfigured ? "轮换访问密钥" : "生成访问密钥" }}
          </v-btn>
          <v-btn
            prepend-icon="mdi-link-variant"
            variant="tonal"
            :disabled="!selectedRouteOverviewLanUrl || !webguiLanAccess.token"
            @click="copyWebguiLanText(selectedRouteOverviewLanUrl, '已复制局域网访问链接')"
          >
            复制访问链接
          </v-btn>
          <v-btn
            prepend-icon="mdi-content-copy"
            variant="text"
            :disabled="!webguiLanAccess.token"
            @click="copyWebguiLanText(webguiLanAccess.token, '已复制 WebGUI 访问密钥')"
          >
            复制密钥
          </v-btn>
          <v-btn
            prepend-icon="mdi-notebook-check-outline"
            variant="tonal"
            :disabled="!selectedRouteKnowledgeLanUrl || !webguiLanAccess.token"
            @click="copyWebguiLanText(selectedRouteKnowledgeLanUrl, '已复制当前 Route 知识库链接')"
          >
            复制 Route 知识库链接
          </v-btn>
        </div>
        <div class="section-note mt-3">
          其他设备必须使用这台 Rabi PC 的局域网 IP，不能使用 127.0.0.1。若重启后仍无法连接，请确认 RabiRouteHost.exe 正在运行，并按 Host READY 当前发布的动态 Manager 地址检查 Windows 防火墙。
        </div>
      </v-card>
    </section>

    <section v-show="activeSettingsTab === 'timeouts'" id="settings-panel-timeouts" role="tabpanel"
      aria-labelledby="settings-tab-timeouts" class="rr-panel-enter">
      <TimeoutSettings />
    </section>
  </div>
</template>

<style scoped>
.shell-main:not(.is-embedded) .settings-heading {
  display: none;
}

.settings-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  border-bottom: 1px solid var(--rr-border);
}

.settings-tabs {
  flex: 1 1 30rem;
  min-width: 0;
}

.settings-toolbar > .v-btn {
  margin-block: 4px;
}

@media (max-width: 600px) {
  .settings-tabs {
    flex-basis: 100%;
    height: auto;
  }

  .settings-tabs :deep(.v-slide-group__content) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .settings-tabs :deep(.v-tab) {
    min-width: 0;
    padding-inline: 8px;
    letter-spacing: normal;
    font-size: var(--rr-text-sm);
  }
}
</style>
