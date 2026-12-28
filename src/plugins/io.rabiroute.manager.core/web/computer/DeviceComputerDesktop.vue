<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import type { ComputerControlClient } from "./computerControlClient";
import { computerTargetKey, type ComputerTarget } from "./computerControlPresentation";

const props = defineProps<{
  target: ComputerTarget; client: ComputerControlClient;
  canView: boolean; canControl: boolean; closing: boolean;
}>();
const emit = defineEmits<{ control: [] }>();
const { t } = useI18n();
const open = ref(false);
const pending = ref(false);
const imageUrl = ref("");
const issue = ref("");
const identity = computed(() => computerTargetKey(props.target));
let request: AbortController | undefined;

function close() {
  request?.abort();
  request = undefined;
  open.value = pending.value = false;
  imageUrl.value = issue.value = "";
}
watch([identity, () => props.canView], close, { flush: "sync" });
onBeforeUnmount(close);

// A single frame is explicitly requested. Opening the menu never starts an input session.
async function view() {
  if (!props.canView || pending.value) return;
  open.value = pending.value = true;
  imageUrl.value = issue.value = "";
  const controller = request = new AbortController();
  try {
    const image = await props.client.action(props.target, { action: "screen.capture", maxWidth: 1600 }, controller.signal);
    if (controller.signal.aborted) return;
    if (typeof image.data === "string" && typeof image.mimeType === "string" && image.mimeType.startsWith("image/")) {
      imageUrl.value = `data:${image.mimeType};base64,${image.data}`;
    } else issue.value = t("未收到屏幕画面");
  } catch (error) {
    if (!controller.signal.aborted) issue.value = userFacingError(error);
  } finally {
    if (controller === request) { request = undefined; pending.value = false; }
  }
}
</script>

<template>
  <v-menu location="bottom start">
    <template #activator="{ props: menu }">
      <v-btn v-bind="menu" data-computer-desktop class="device-card-primary" prepend-icon="mdi-monitor"
        variant="flat" :loading="closing" :disabled="!canView && !canControl"
        :aria-label="t('桌面控制') + ' · ' + target.name">{{ t('桌面') }}</v-btn>
    </template>
    <v-list density="compact" :aria-label="t('桌面控制')">
      <v-list-item data-view-screen prepend-icon="mdi-eye-outline" :disabled="!canView"
        :title="t('查看屏幕')" :subtitle="t('仅获取一张截图')" @click="view" />
      <v-list-item data-remote-control prepend-icon="mdi-mouse" :disabled="!canControl"
        :title="t('远程控制')" :subtitle="t('进入共享键鼠控制')" @click="emit('control')" />
    </v-list>
  </v-menu>
  <v-dialog :model-value="open" max-width="1280" :aria-label="t('查看屏幕')" @update:model-value="!$event && close()">
    <v-card>
      <v-card-title class="d-flex align-center ga-2 flex-wrap">
        <v-icon icon="mdi-eye-outline" size="22" />
        <span>{{ t('查看屏幕') }}</span>
        <v-spacer />
        <v-btn variant="tonal" size="small" :loading="pending" prepend-icon="mdi-refresh" @click="view">{{ t('刷新截图') }}</v-btn>
        <v-btn icon="mdi-close" size="small" variant="text" :aria-label="t('关闭')" @click="close" />
      </v-card-title>
      <v-card-subtitle class="text-wrap" data-no-i18n>{{ target.name }}</v-card-subtitle>
      <v-card-text>
        <v-progress-linear v-if="pending" indeterminate :aria-label="t('正在获取画面')" />
        <v-alert v-else-if="issue" type="warning" variant="tonal">{{ issue }}</v-alert>
        <img v-else-if="imageUrl" :src="imageUrl" :alt="t('屏幕截图')" class="desktop-still" />
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.desktop-still { display: block; width: 100%; max-height: 70dvh; object-fit: contain; }
</style>
