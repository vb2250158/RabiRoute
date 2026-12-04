<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { requestPhoneFileOperation, type AndroidDisplayDirectoryEntry } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";
import AndroidDisplayRow from "./AndroidDisplayRow.vue";
import RabiPhoneFilesDialog from "../components/RabiPhoneFilesDialog.vue";
import RabiPhoneLocationControl from "./RabiPhoneLocationControl.vue";
import RabiPhoneRemoteControl from "./RabiPhoneRemoteControl.vue";
import RabiPhoneScreenControl from "./RabiPhoneScreenControl.vue";
import { deviceSystemIcon, deviceSystemName } from "./deviceSystem";
import type { PhoneDevice } from "./phoneDevice";

const props = defineProps<{ phone: PhoneDevice; expanded: boolean; active: boolean; adbBridges?: AndroidDisplayDirectoryEntry[] }>();
const emit = defineEmits<{ toggle: []; refreshAdb: [] }>();
const { t } = useI18n();
const status = ref<{ enabled: boolean; permissionGranted: boolean }>();
const busy = ref(false);
const error = ref(false);
const showFiles = ref(false);
const showRemoteControl = ref(false);
const supportsScreen = computed(() => props.phone.capabilities.includes("phone-screen-v1"));
watch([() => props.active, () => props.phone.id, () => props.phone.guid], () => { showRemoteControl.value = false; });
const systemHint = computed(() => ({
  deviceKind: "phone", platform: props.phone.platform, deviceModel: props.phone.deviceModel,
  name: props.phone.displayName, id: props.phone.id
}));
const systemIcon = computed(() => deviceSystemIcon(systemHint.value));
const systemLabel = computed(() => deviceSystemName(systemHint.value) || t("系统未提供"));
const supportsFiles = () => props.phone.capabilities.includes("phone-file-control-v1");
const detailsVisible = computed(() => props.active && props.expanded);
let fileStatusRequest: AbortController | undefined;
onBeforeUnmount(() => fileStatusRequest?.abort());

async function updateStatus(enabled?: boolean) {
  if (!detailsVisible.value || !props.phone.online || !supportsFiles()) return;
  fileStatusRequest?.abort();
  const controller = new AbortController();
  fileStatusRequest = controller;
  busy.value = true;
  error.value = false;
  try {
    const result = await requestPhoneFileOperation(props.phone, enabled === undefined
      ? { action: "file.settings.read" } : { action: "file.settings.update", enabled }, controller.signal);
    if (controller.signal.aborted) return;
    if (typeof result.enabled !== "boolean" || typeof result.permissionGranted !== "boolean") throw new Error("Invalid phone status");
    status.value = { enabled: result.enabled, permissionGranted: result.permissionGranted };
  } catch {
    if (!controller.signal.aborted) {
      error.value = true;
      status.value = undefined;
    }
  } finally {
    if (fileStatusRequest === controller) busy.value = false;
  }
}

watch(() => {
  const phone = props.phone;
  return detailsVisible.value ? JSON.stringify([phone.id, phone.guid, phone.online, supportsFiles()]) : "";
}, () => {
  fileStatusRequest?.abort();
  status.value = undefined;
  busy.value = false;
  error.value = false;
  showFiles.value = false;
  void updateStatus();
}, { immediate: true });
</script>

<template>
  <article class="phone-row" :data-phone-id="phone.id">
    <header class="phone-summary">
      <button type="button" class="phone-expand" :aria-expanded="expanded" @click="emit('toggle')">
        <v-icon :icon="expanded ? 'mdi-chevron-down' : 'mdi-chevron-right'" />
        <v-icon class="phone-system" :icon="systemIcon" :title="systemLabel" />
        <span class="phone-name">{{ phone.displayName }}</span>
      </button>
      <div class="phone-tags">
        <v-chip size="x-small" variant="outlined">{{ t('手机') }}</v-chip>
        <v-chip size="x-small" :color="phone.online ? 'success' : 'default'" :variant="phone.online ? 'flat' : 'tonal'">{{ t(phone.online ? '在线' : '离线') }}</v-chip>
        <v-chip v-if="adbBridges?.length" size="x-small" :color="adbBridges.some(bridge => bridge.online) ? 'success' : 'default'" variant="tonal">
          ADB · {{ t(adbBridges.some(bridge => bridge.online) ? '在线' : '离线') }}
        </v-chip>
      </div>
      <v-btn v-if="phone.online && supportsScreen" size="small" variant="tonal"
        @click="showRemoteControl = true">{{ t('远程控制') }}</v-btn>
      <v-btn v-if="expanded && phone.online && supportsFiles()" size="small" variant="text" prepend-icon="mdi-refresh"
        :loading="busy" @click="updateStatus()">{{ t('刷新状态') }}</v-btn>
    </header>
    <div v-if="detailsVisible" class="phone-details">
      <p v-if="!phone.online" class="phone-note">{{ t('手机当前离线。') }}</p>
      <p v-else-if="!supportsFiles()" class="phone-note">{{ t('更新手机端后即可使用文件操作。') }}</p>
      <v-alert v-else-if="error" type="error" variant="tonal">{{ t('无法确认手机文件操作状态，请刷新。') }}</v-alert>
      <section v-else class="phone-card">
        <div class="phone-card-head">
          <v-icon icon="mdi-folder-outline" size="18" />
          <strong>{{ t('文件操作') }}</strong>
          <v-chip v-if="status && !status.permissionGranted" size="x-small" color="warning" variant="tonal">{{ t('需要授权') }}</v-chip>
          <v-chip v-else-if="status && status.enabled" size="x-small" variant="tonal">{{ t('已开启') }}</v-chip>
          <v-progress-circular v-else-if="busy" indeterminate size="16" class="ms-auto" />
        </div>
        <div class="phone-file-row">
          <div class="phone-file-description">
            <span v-if="status && !status.permissionGranted" class="phone-note">
              {{ t('请在手机端「设置 → 文件操作」授予 Android 所有文件访问权限。') }}
            </span>
            <span v-else class="phone-note">{{ t('通过此电脑查看和管理手机上的文件。') }}</span>
          </div>
          <v-btn v-if="status?.permissionGranted && status.enabled" variant="tonal" size="small" :disabled="busy"
            @click="showFiles = true">{{ t('打开文件管理') }}</v-btn>
          <v-switch v-if="status" :model-value="status.enabled" :disabled="busy" :loading="busy"
            :aria-label="t('文件操作')" color="primary" hide-details density="compact"
            @update:model-value="value => updateStatus(value === true)" />
        </div>
      </section>
      <RabiPhoneLocationControl v-if="phone.online && phone.capabilities.includes('phone-location-v1')"
        :key="`${phone.id}:${phone.guid}`" :phone="phone" />
      <RabiPhoneScreenControl v-if="!showRemoteControl && phone.online && supportsScreen"
        :key="`screen:${phone.id}:${phone.guid}`" :phone="phone" />
    </div>
    <div v-if="adbBridges?.length" v-show="expanded" class="phone-adb">
      <AndroidDisplayRow v-for="entry in adbBridges" :key="JSON.stringify([entry.target.ownerDeviceId, entry.target.bridgeId])"
        :entry="entry" :active="expanded" @refresh="emit('refreshAdb')" />
    </div>
    <RabiPhoneFilesDialog v-if="showFiles" :device="phone" :title="phone.displayName" @close="showFiles = false" />
    <RabiPhoneRemoteControl v-if="showRemoteControl && props.active" :phone="phone" @close="showRemoteControl = false" />
  </article>
</template>

<style scoped>
.phone-row { border-top: 1px solid var(--rr-border); min-width: 0; padding: 2px 0 8px; }
.phone-summary { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 0 10px; }
.phone-expand { display: flex; align-items: center; gap: 8px; min-width: 0; text-align: left; color: var(--rr-heading); font: inherit; font-weight: 600; background: none; border: 0; padding: 4px; cursor: pointer; border-radius: 8px; }
.phone-expand span { overflow-wrap: anywhere; }
.phone-expand:focus-visible { outline: 2px solid var(--rr-accent-strong); outline-offset: 3px; }
.phone-name { font-size: 1.02rem; }
.phone-system { color: var(--rr-muted); }
.phone-tags { display: flex; gap: 8px; flex-wrap: wrap; }
.phone-details { padding: 4px 12px 24px 32px; min-width: 0; display: grid; gap: 14px; }
.phone-adb { padding-inline: 16px 0; min-width: 0; }
.phone-note { color: var(--rr-muted); font-size: .85rem; margin: 4px 0; line-height: 1.6; }
.phone-card { border: 1px solid var(--rr-border-soft); border-radius: 12px; background: var(--rr-surface); padding: 12px 16px; display: grid; gap: 8px; }
.phone-card-head { display: flex; align-items: center; gap: 8px; }
.phone-card-head strong { font-size: .95rem; font-weight: 600; }
.phone-file-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.phone-file-description { flex: 1 1 210px; display: grid; gap: 4px; min-width: 0; }
@media (max-width: 650px) { .phone-details { padding-left: 0; padding-right: 0; } .phone-tags { width: 100%; padding-left: 30px; } }
</style>
