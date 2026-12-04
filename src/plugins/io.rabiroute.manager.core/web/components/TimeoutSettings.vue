<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { loadTimeoutSettings, saveTimeoutSettings, type TimeoutCatalogEntry, type TimeoutSettings } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { copyTextToClipboard } from "../../../../../ribiwebgui/src/clipboard";

// Match the catalog's operation namespaces. The first matching module owns the display group.
const modules: { label: string; key: RegExp }[] = [
  { label: "Agent 与会话", key: /^(?:agent|legacyAgent|api\.agent\.(?:adapters|providers)|worker\.agentCatalog)\.|^(?:backend|deadline)\.(?:agentAdapters|agentRequests|antigravity|codexDesktopBridge|dshOwnerRecovery|messageAgentPool|workbuddySessionBridge|manager\.agent(?:Adapter|Provider))/i },
  { label: "角色、计划与记忆", key: /^(?:persona|memory|api\.manager\.personas|backend\.plan-storage|webgui\.(?:persona|role|plan|knowledge)|desktop\.plan|startup\.(?:planStorage|storageBatch|storageItem)|worker\.(?:knowledgeIndex|knowledgePage|memoryCatalog))\.|^(?:backend|deadline)\.manager\.(?:plan|progressivePlan|remotePersona|storageStartup|controlPlaneRoutes\..*?(?:planFeedback|memoryConsolidation|roleKnowledge|planSecretary))/i },
  { label: "消息、路由与投递", key: /^(?:delivery|history|webgui\.(?:route|gateway|delivery)|worker\.(?:messageIndex|messageSearch)|startup\.route\w+)\.|^(?:backend|deadline)\.(?:routing|outbox|feishu|weixinOpenClaw|messageProcessing|messageContextStore|messageHistoryIndexLifecycle|messageEndpoints\.(?!napcat)|manager\.(?:gateway|agentDelivery|agentCompletionDelivery|durableDelivery|messageAdapterControl))/i },
  { label: "QQ 操作接口", key: /^api\.agent\.qq\./ },
  { label: "QQ 机器人管理", key: /^(?:qq|napcat|api\.manager\.qqbot)\.|^(?:backend|deadline)\.(?:napcat|messageEndpoints\.napcat|manager\.(?:napcat|controlPlaneRoutes\.napcat))/i },
  { label: "语音与模型", key: /^(?:speech|aiui|api\.manager\.(?:model-services|voice-assistant)|android\.voice|desktop\.voice)\.|^backend\.manager\.(?:speech|controlPlaneRoutes\.(?:speak|cancelSpeech))/i },
  { label: "录像与视频", key: /^(?:video|api\.manager\.video|webgui\.(?:recording|video)|android\.(?:recording|preview)|desktop\.media)\.|^(?:backend|deadline)\.manager\.(?:allDayRecording|recordingArchive|videoRuntime)/i },
  { label: "设备控制与智能家居", key: /^(?:home|xiaoai|api\.manager\.device-control|webgui\.(?:device|vacuum|companion)|(?:backend|deadline)\.integrations|desktop\.observation|android\.(?:device|glass|location))\.|^(?:backend|deadline)\.manager\.(?:wearable|companion|controlPlaneRoutes\.(?:xiaomiHome|requestDeviceAgentPeerApi))/i },
  { label: "RabiLink 与网络", key: /^(?:relay|peer|http|backend\.(?:peerTunnel|rabiPeer\w+|rabilinkConversationLedger|adapters\.rabilinkRelayWorker)|android\.(?:relay|tunnel|discovery)|scripts\.relay)\.|^(?:backend|deadline)\.manager\.(?:rabiLink|managerLanDiscovery|controlPlaneRoutes\.rabiLink)/i },
  { label: "桌面与手机", key: /^(?:desktop|android)\./ },
  { label: "插件与接口目录", key: /^(?:plugin|mcp|patch|backend\.(?:plugin-kernel|plugin-runtime-host)|webgui\.(?:plugins|apiReference))\.|^(?:backend|deadline)\.manager\.managerPlugin|^api\.contractCompile$/i },
  { label: "宿主与系统", key: /^/ },
];

const settings = ref<TimeoutSettings>({ overrides: {}, catalog: [] });
const draft = ref<Record<string, number>>({});
const busy = ref(false);
const ready = ref(false);
const error = ref("");
const notice = ref("");
const search = ref("");
const preferredModule = ref("");
const page = ref(1);
const pageSize = 12;
const query = computed(() => search.value?.trim().toLowerCase() ?? "");
const groupedEntries = computed(() => {
  const groups = modules.map(module => ({ ...module, entries: [] as TimeoutCatalogEntry[] }));
  for (const item of settings.value.catalog) {
    groups.find(group => group.key.test(item.key))?.entries.push(item);
  }
  return groups;
});
const visibleModules = computed(() => groupedEntries.value.map(group => ({
  ...group,
  entries: group.label.toLowerCase().includes(query.value) ? group.entries : group.entries.filter(item =>
    [item.label, item.key, item.scope].some(value => value.toLowerCase().includes(query.value))),
})).filter(group => group.entries.length > 0));
const activeModule = computed(() => visibleModules.value.find(group => group.label === preferredModule.value) ?? visibleModules.value[0]);
const activeModuleLabel = computed(() => activeModule.value?.label);
const pageCount = computed(() => Math.max(1, Math.ceil((activeModule.value?.entries.length ?? 0) / pageSize)));
const pageEntries = computed(() => activeModule.value?.entries.slice((page.value - 1) * pageSize, page.value * pageSize) ?? []);
watch([query, activeModuleLabel], () => { page.value = 1; });
watch(pageCount, count => { page.value = Math.min(page.value, count); });
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(settings.value.overrides));
const valid = computed(() => Object.values(draft.value).every(value => Number.isSafeInteger(value) && value >= 1 && value <= 2147483647));
const exportJson = computed(() => JSON.stringify(Object.fromEntries(Object.entries(settings.value.overrides)
  .filter(([, value]) => Number.isSafeInteger(value) && value >= 1 && value <= 2147483647)), null, 2));
async function exportSettings() {
  error.value = ""; notice.value = "";
  try { await copyTextToClipboard(exportJson.value); notice.value = "独立服务超时设置已复制，仅包含已加载的已保存设置。"; }
  catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason); }
}
function effectLabel(effect: string): string {
  if (/[\u3400-\u9fff]/.test(effect)) return effect;
  if (effect.includes("owner-initialization")) return "新操作或重新启动对应模块后生效";
  if (effect.includes("next-connection")) return "下次连接生效";
  if (effect.includes("next-close")) return "下次关闭对应模块时生效";
  if (/-start|startup|restart/.test(effect)) return "重启对应模块后生效";
  if (/request|operation|admission|next-use/.test(effect)) return "新操作生效";
  return "按对应模块说明生效";
}
function adopt(value: TimeoutSettings) { settings.value = value; draft.value = { ...value.overrides }; ready.value = true; }
async function load() {
  busy.value = true; error.value = "";
  try { adopt(await loadTimeoutSettings()); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason); }
  finally { busy.value = false; }
}
async function save() {
  busy.value = true; error.value = ""; notice.value = "";
  try { adopt(await saveTimeoutSettings(settings.value.overrides, draft.value)); notice.value = "超时设置已保存并回读确认。新操作采用新设置；启动阶段设置按对应说明生效。"; }
  catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason); }
  finally { busy.value = false; }
}
function change(key: string, value: unknown) {
  if (value === "" || value === null) delete draft.value[key];
  else draft.value[key] = Number(value);
}
onMounted(load);
</script>
<template>
  <v-card class="app-card glass-card section-card">
    <div class="section-title">超时设置</div>
    <div class="section-note mb-4">按操作设置等待时间，单位为毫秒。留空恢复默认；已开始的操作继续使用开始时的设置。</div>
    <v-text-field v-model="search" label="搜索操作或模块" density="compact" clearable hide-details class="mb-4" />
    <v-alert v-if="error" type="error" variant="tonal" class="mb-3">{{ error }}</v-alert>
    <v-alert v-if="notice" type="success" variant="tonal" class="mb-3">{{ notice }}</v-alert>
    <template v-if="activeModule">
      <div class="timeout-module-list" role="group" aria-label="超时模块">
        <v-btn v-for="group in visibleModules" :key="group.label"
          :color="activeModule.label === group.label ? 'primary' : undefined"
          :variant="activeModule.label === group.label ? 'tonal' : 'outlined'"
          :aria-pressed="activeModule.label === group.label"
          aria-controls="timeout-module-settings" @click="preferredModule = group.label">
          {{ group.label }} <span class="timeout-module-count">{{ group.entries.length }} 项</span>
        </v-btn>
      </div>
      <section id="timeout-module-settings" class="timeout-module-settings" aria-labelledby="timeout-module-heading">
        <h3 id="timeout-module-heading" class="section-title mb-3">{{ activeModule.label }}</h3>
        <div class="form-grid">
          <v-text-field v-for="item in pageEntries" :key="item.key" :model-value="draft[item.key] ?? ''"
            :label="item.label" :placeholder="String(item.defaultMs)" :hint="'默认 ' + item.defaultMs + ' 毫秒 · ' + effectLabel(item.effect)" :title="item.scope + ' · ' + item.key"
            type="number" min="1" max="2147483647" step="1" density="compact" persistent-hint :disabled="busy || !ready"
            @update:model-value="change(item.key, $event)" />
        </div>
        <v-pagination v-if="pageCount > 1" v-model="page" :length="pageCount" :total-visible="5" density="compact" class="mt-3" />
      </section>
    </template>
    <div v-else-if="ready" class="section-note" role="status">{{ query ? "没有匹配的操作或模块。" : "暂无超时设置。" }}</div>
    <v-alert v-if="!valid" type="error" variant="tonal" class="mt-3">请输入 1 到 2147483647 之间的整数毫秒。</v-alert>
    <div class="hero-actions mt-4">
      <v-btn color="primary" :loading="busy" :disabled="!ready || busy || !dirty || !valid" @click="save">保存超时设置</v-btn>
      <v-btn variant="text" :disabled="busy" @click="load">重新加载</v-btn>
    </div>
    <details class="mt-4">
      <summary>高级：独立服务设置</summary>
      <div class="section-note my-3">独立 Relay / 语音客户端需将此快照作为 RABIROUTE_TIMEOUT_OVERRIDES 环境变量用于对应服务启动；本机保存不会直接更新远程服务。只导出已加载的已保存设置，不包含未保存草稿、完整配置或凭据。</div>
      <v-btn variant="outlined" :disabled="busy || !ready" @click="exportSettings">导出独立服务设置</v-btn>
      <v-textarea :model-value="exportJson" label="超时快照 JSON（可手动复制）" readonly rows="4" class="mt-3" />
    </details>
  </v-card>
</template>

<style scoped>
.timeout-module-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.timeout-module-list :deep(.v-btn--variant-outlined) {
  border-color: var(--rr-border-soft);
}

.timeout-module-count {
  margin-inline-start: 8px;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}

.timeout-module-settings {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--rr-border-soft);
}
</style>
