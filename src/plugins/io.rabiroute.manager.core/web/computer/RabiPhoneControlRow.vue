<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { requestPhoneFileOperation, type AndroidDisplayDirectoryEntry } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";
import AndroidDisplayRow from "./AndroidDisplayRow.vue";
import DeviceSettingsDialog from "./DeviceSettingsDialog.vue";
import DeviceControlCard from "./DeviceControlCard.vue";
import RabiPhoneFilesDialog from "../components/RabiPhoneFilesDialog.vue";
import RabiPhoneLocationControl from "./RabiPhoneLocationControl.vue";
import RabiPhoneRemoteControl from "./RabiPhoneRemoteControl.vue";
import RabiPhoneScreenControl from "./RabiPhoneScreenControl.vue";
import { deviceSystemIcon, deviceSystemName } from "./deviceSystem";
import type { PhoneDevice } from "./phoneDevice";

const props = defineProps<{ phone: PhoneDevice; settingsOpen: boolean; active: boolean; pinned?: boolean; adbBridges?: AndroidDisplayDirectoryEntry[] }>();
const emit = defineEmits<{ "update:settingsOpen": [open: boolean]; refreshAdb: []; "toggle-pin": [] }>();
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
const detailsVisible = computed(() => props.active && props.settingsOpen);
let fileStatusRequest: AbortController | undefined;
onBeforeUnmount(() => fileStatusRequest?.abort());

async function updateStatus(enabled?: boolean, openFiles = false) {
  if (!props.active || (!detailsVisible.value && !openFiles) || !props.phone.online || !supportsFiles()) return;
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
  if (openFiles && !controller.signal.aborted && fileStatusRequest === controller) {
    if (status.value?.permissionGranted && status.value.enabled) showFiles.value = true;
    else emit("update:settingsOpen", true);
  }
}

function resetFileAccess() {
  fileStatusRequest?.abort();
  status.value = undefined;
  busy.value = false;
  error.value = false;
  showFiles.value = false;
}
watch([() => props.active, () => props.phone.id, () => props.phone.guid, () => props.phone.online, supportsFiles], () => {
  resetFileAccess();
  if (detailsVisible.value) void updateStatus();
}, { flush: "sync" });
watch(detailsVisible, open => {
  if (!open) resetFileAccess();
  // A file shortcut can reveal the settings after it has already checked permission.
  else if (!busy.value && !status.value && !error.value) void updateStatus();
}, { immediate: true });
</script>

<template>
  <DeviceControlCard kind="phone" :data-phone-id="phone.id" :name="phone.displayName"
    :icon="systemIcon" :system="systemLabel" :status="phone.online ? 'online' : 'offline'"
    :last-seen-at="phone.lastSeenAt" :pinned="pinned" configurable
    @toggle-pin="emit('toggle-pin')" @open-settings="emit('update:settingsOpen', true)">
    <template #deviceInfo><slot name="deviceInfo" /></template>
    <template #label>
      <span>{{ t('手机') }}</span>
      <span v-if="phone.labels?.tags?.length" data-no-i18n>{{ phone.labels.tags[0] }}</span>
    </template>
    <template #tags>
      <span v-if="adbBridges?.length" class="phone-adb-status">
        ADB · {{ t(adbBridges.some(bridge => bridge.online) ? '在线' : '离线') }}
      </span>
    </template>
    <template #actions>
      <v-btn class="device-card-file" variant="outlined" prepend-icon="mdi-folder-outline"
        :disabled="!active || !phone.online || !supportsFiles() || busy" :loading="busy && !detailsVisible"
        @click="updateStatus(undefined, true)">{{ t('文件') }}</v-btn>
      <v-btn v-if="phone.online && supportsScreen" class="device-card-primary" prepend-icon="mdi-remote"
        variant="flat" :disabled="!active" @click="showRemoteControl = true">{{ t('远程控制') }}</v-btn>
      <v-btn v-else variant="outlined" prepend-icon="mdi-connection" @click="emit('update:settingsOpen', true)">
        {{ t(phone.online ? '查看设置' : '查看连接') }}
      </v-btn>
    </template>
    <template #settings>
      <DeviceSettingsDialog :open="detailsVisible" :eager="!!adbBridges?.length" :name="phone.displayName" :icon="systemIcon"
      @update:open="emit('update:settingsOpen', $event)">
    <div v-if="detailsVisible" class="phone-details">
      <v-btn v-if="phone.online && supportsFiles()" class="phone-refresh" size="small" variant="text" prepend-icon="mdi-refresh"
        :loading="busy" @click="updateStatus()">{{ t('刷新状态') }}</v-btn>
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
    <div v-if="adbBridges?.length" class="phone-adb">
      <AndroidDisplayRow v-for="entry in adbBridges" :key="JSON.stringify([entry.target.ownerDeviceId, entry.target.bridgeId])"
        :entry="entry" :active="detailsVisible" embedded @refresh="emit('refreshAdb')" />
    </div>
      </DeviceSettingsDialog>
    </template>
    <RabiPhoneFilesDialog v-if="showFiles" :device="phone" :title="phone.displayName" @close="showFiles = false" />
    <RabiPhoneRemoteControl v-if="showRemoteControl && props.active" :phone="phone" @close="showRemoteControl = false" />
  </DeviceControlCard>
</template>

<style scoped>
.phone-adb-status {
  background: var(--rr-surface); color: var(--rr-text); border-radius: 100vmax;
  font-size: var(--rr-text-xs); line-height: 17px; padding: 4px 10px;
}
.phone-details, .phone-adb { min-width: 0; display: grid; gap: 14px; }
.phone-details + .phone-adb { margin-top: 14px; }
.phone-refresh { justify-self: end; }
.phone-note { color: var(--rr-muted); font-size: .85rem; margin: 4px 0; line-height: 1.6; }
.phone-card { border: 1px solid var(--rr-border-soft); border-radius: 12px; background: var(--rr-surface); padding: 12px 16px; display: grid; gap: 8px; }
.phone-card-head { display: flex; align-items: center; gap: 8px; }
.phone-card-head strong { font-size: .95rem; font-weight: 600; }
.phone-file-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.phone-file-description { flex: 1 1 210px; display: grid; gap: 4px; min-width: 0; }
</style>
