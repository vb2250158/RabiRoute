<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { managerAccessToken } from "../../../../../ribiwebgui/src/managerApi";
import { requestDeviceScreenOperation, type AndroidDisplayDirectoryEntry } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";
import AndroidAdbPanel from "./AndroidAdbPanel.vue";
import RabiPhoneScreenControl from "./RabiPhoneScreenControl.vue";
import DeviceSettingsDialog from "./DeviceSettingsDialog.vue";
import DeviceControlCard from "./DeviceControlCard.vue";

const props = defineProps<{ entry: AndroidDisplayDirectoryEntry; active?: boolean; embedded?: boolean; pinned?: boolean }>();
const emit = defineEmits<{ refresh: []; "toggle-pin": [] }>();
const { t } = useI18n();
const settingsOpen = ref(false);
const hasAdb = computed(() => props.entry.capabilities.includes("adb.status"));
const hasDisplay = computed(() => !!props.entry.target.surfaceId || props.entry.capabilities.includes("display.open"));
const adbMounted = ref(false);
const busy = ref(false);
const message = ref("");
let requestController: AbortController | undefined;
let openId: string | undefined;
onBeforeUnmount(() => requestController?.abort());

watch(() => props.active, active => { if (active === false) settingsOpen.value = false; });

function setSettings(open: boolean) {
  settingsOpen.value = open;
  if (open && hasAdb.value) adbMounted.value = true;
}

async function action() {
  if (busy.value || !props.entry.online) return;
  const controller = new AbortController();
  requestController = controller;
  busy.value = true;
  message.value = "";
  const target = props.entry.target;
  try {
    const input = target.surfaceId ? { action: "display.close" as const }
      : { action: "display.open" as const, requestId: openId ??= browserUuid() };
    const value = await requestDeviceScreenOperation(target, input, controller.signal, managerAccessToken());
    if (controller.signal.aborted) return;
    if (value.state !== "opened" && value.state !== "closed") throw new Error("ANDROID_DISPLAY_UNEXPECTED_STATE");
    openId = undefined;
    emit("refresh");
  } catch (error) {
    if (!controller.signal.aborted) {
      if (error instanceof Error && error.message === "ANDROID_DISPLAY_OPEN_FAILED") openId = undefined;
      message.value = "独立屏状态待确认，请刷新状态。";
    }
  } finally { if (requestController === controller) busy.value = false; }
}
</script>

<template>
  <DeviceControlCard kind="display" icon="mdi-android" :name="entry.name" :embedded="embedded"
    :status="entry.online ? 'online' : 'offline'" :pinned="pinned" @toggle-pin="emit('toggle-pin')"
    :system="hasDisplay ? t('Android 独立屏') : t('ADB 调试')"
    :configurable="hasAdb || !!entry.target.surfaceId" @open-settings="setSettings(true)">
    <template #label><span v-if="hasAdb && hasDisplay">{{ t('ADB 调试') }}</span></template>
    <template v-if="hasDisplay" #actions>
      <v-btn class="device-card-primary" variant="flat" prepend-icon="mdi-monitor-cellphone"
        :loading="busy" :disabled="!entry.online || active === false" @click="action">
        {{ t(entry.target.surfaceId ? '关闭独立屏' : '开启独立屏') }}
      </v-btn>
    </template>
    <template #settings>
      <DeviceSettingsDialog v-if="hasAdb || entry.target.surfaceId" :open="active !== false && settingsOpen" :eager="adbMounted"
        :name="entry.name" icon="mdi-android" @update:open="setSettings">
        <div class="display-details">
          <AndroidAdbPanel v-if="adbMounted && hasAdb" :entry="entry" />
          <RabiPhoneScreenControl v-if="active !== false && settingsOpen && entry.target.surfaceId && entry.online" :display="entry.target" />
        </div>
      </DeviceSettingsDialog>
    </template>
    <template v-if="message" #feedback><p role="status" class="display-message">{{ t(message) }}</p></template>
  </DeviceControlCard>
</template>

<style scoped>
.display-details { display: grid; gap: 16px; }
.display-message { color: var(--rr-muted); font-size: .85rem; }
</style>
