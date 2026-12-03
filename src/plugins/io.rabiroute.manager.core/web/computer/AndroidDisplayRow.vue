<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { managerAccessToken } from "../../../../../ribiwebgui/src/managerApi";
import { requestDeviceScreenOperation, type AndroidDisplayDirectoryEntry } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";
import AndroidAdbPanel from "./AndroidAdbPanel.vue";
import RabiPhoneScreenControl from "./RabiPhoneScreenControl.vue";

const props = defineProps<{ entry: AndroidDisplayDirectoryEntry; active?: boolean }>();
const emit = defineEmits<{ refresh: [] }>();
const { t } = useI18n();
const expanded = ref(false);
const adbExpanded = ref(false);
const adbMounted = ref(false);
const busy = ref(false);
const message = ref("");
let requestController: AbortController | undefined;
let openId: string | undefined;
onBeforeUnmount(() => requestController?.abort());

function toggleAdb() {
  adbMounted.value = true;
  adbExpanded.value = !adbExpanded.value;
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
  <article class="android-display">
    <div class="display-header">
      <v-icon icon="mdi-android" size="18" />
      <strong>{{ entry.name }}</strong>
      <v-chip v-if="entry.target.surfaceId || entry.capabilities.includes('display.open')" size="x-small" variant="outlined">{{ t('Android 独立屏') }}</v-chip>
      <v-chip size="x-small" :color="entry.online ? 'success' : 'default'" :variant="entry.online ? 'flat' : 'tonal'">{{ t(entry.online ? '在线' : '离线') }}</v-chip>
      <div class="display-actions">
        <v-btn v-if="entry.target.surfaceId" size="small" variant="text" :aria-expanded="expanded" @click="expanded = !expanded">
          {{ t(expanded ? '收起' : '展开') }}
        </v-btn>
        <v-btn v-if="entry.capabilities.includes('adb.status')" size="small" variant="tonal" prepend-icon="mdi-android-debug-bridge"
          :aria-expanded="adbExpanded" @click="toggleAdb">{{ t('ADB 调试') }}</v-btn>
        <v-btn v-if="entry.target.surfaceId || entry.capabilities.includes('display.open')" size="small" variant="tonal" :loading="busy" :disabled="!entry.online" @click="action">
          {{ t(entry.target.surfaceId ? '关闭独立屏' : '开启独立屏') }}
        </v-btn>
      </div>
    </div>
    <p v-if="message" role="status" class="display-message">{{ t(message) }}</p>
    <AndroidAdbPanel v-if="adbMounted && entry.capabilities.includes('adb.status')" v-show="active !== false && adbExpanded" :entry="entry" />
    <RabiPhoneScreenControl v-if="active !== false && expanded && entry.target.surfaceId && entry.online" :display="entry.target" />
  </article>
</template>

<style scoped>
.android-display { display: grid; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--rr-border); min-width: 0; }
.display-header { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.display-header strong { flex: 1 1 160px; overflow-wrap: anywhere; font-size: 1.02rem; color: var(--rr-heading); }
.display-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-inline-start: auto; }
.display-message { color: var(--rr-muted); font-size: .85rem; }
</style>
