<script setup lang="ts">
import { computed, ref, useId } from "vue";
import { useDisplay } from "vuetify";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { managerAccessToken } from "../../../../../ribiwebgui/src/managerApi";
import { defaultSettings, probeViewer, type ViewerStatus, frameRates, readRemoteSettings, saveRemoteSettings,
  screenWidths, shortcutFromEvent, shortcutLabel } from "./remoteDesktopSettings";

const { t } = useI18n();
const { xs } = useDisplay();
const titleId = useId();
const visible = ref(false);
const viewerStatus = ref<ViewerStatus>();
let check = 0;
const recording = ref(false);
const failed = ref(false);
const draft = ref({ ...defaultSettings });
const rates = computed(() => [{ title: t("自动"), value: 0 },
  ...frameRates.map(value => ({ title: String(value), value }))]);
const widths = computed(() => [{ title: t("自动"), value: 0 },
  ...screenWidths.map(value => ({ title: String(value), value }))]);
const modes = [
  { value: "auto", label: "自动", icon: "mdi-auto-fix" },
  { value: "desktop", label: "桌面渲染", icon: "mdi-monitor" },
  { value: "browser", label: "浏览器渲染", icon: "mdi-web" }
];
async function detectViewer() {
  const current = ++check;
  viewerStatus.value = undefined;
  const status = await probeViewer(managerAccessToken() ?? "");
  if (current === check) viewerStatus.value = status;
}
function toggle(open: boolean) {
  if (open) {
    draft.value = readRemoteSettings();
    void detectViewer();
    failed.value = false;
  } else check++;
  recording.value = false;
  visible.value = open;
}
function record(event: KeyboardEvent) {
  if (!recording.value) return;
  event.stopPropagation();
  const shortcut = shortcutFromEvent(event);
  if (shortcut) {
    draft.value.exitShortcut = shortcut;
    recording.value = false;
  }
}
function save() {
  failed.value = !saveRemoteSettings(draft.value);
  if (!failed.value) toggle(false);
}
</script>

<template>
  <v-dialog :model-value="visible" :aria-labelledby="titleId" max-width="540" scrollable @update:model-value="toggle">
    <template #activator="{ props }">
      <v-btn v-bind="props" prepend-icon="mdi-tune" variant="outlined" data-remote-settings
        :aria-label="t('远程控制设置')" :title="t('远程控制设置')">{{ t('远控设置') }}</v-btn>
    </template>
    <v-card>
      <v-card-title class="d-flex align-center">
        <span :id="titleId" class="settings-heading">{{ t('远程控制设置') }}</span>
        <v-spacer />
        <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('关闭')" @click="toggle(false)" />
      </v-card-title>
      <v-card-text class="remote-settings-options">
        <p class="text-body-2 text-medium-emphasis mb-5">{{ t('适用于当前浏览器连接的所有电脑。') }}</p>
        <div class="text-subtitle-2 mb-2">{{ t('渲染方式') }}</div>
        <v-btn-toggle v-model="draft.renderer" mandatory color="primary" variant="outlined" divided
          :direction="xs ? 'vertical' : 'horizontal'" class="render-modes" :aria-label="t('渲染方式')">
          <v-btn v-for="mode in modes" :key="mode.value" :value="mode.value" size="small"
            :aria-pressed="draft.renderer === mode.value"><v-icon :icon="mode.icon" start />{{ t(mode.label) }}</v-btn>
        </v-btn-toggle>
        <p class="text-body-2 text-medium-emphasis mt-2 mb-6" role="status">
          <template v-if="draft.renderer === 'browser'">{{ t('始终在浏览器中打开远程桌面。') }}</template>
          <template v-else-if="viewerStatus === undefined">{{ t('正在检测桌面渲染模块…') }}</template>
          <template v-else-if="viewerStatus === 'available'">{{ t('已检测到桌面渲染模块，将使用桌面渲染。') }}</template>
          <template v-else-if="viewerStatus === 'unconfirmed'">
            {{ t('暂时无法确认桌面渲染是否可用。连接时会重新检测。') }}
            <v-btn variant="text" size="small" color="primary" prepend-icon="mdi-refresh" @click="detectViewer">{{ t('重试') }}</v-btn>
          </template>
          <template v-else-if="viewerStatus === 'denied'">{{ t('当前页面无权使用桌面渲染。') }}</template>
          <template v-else-if="draft.renderer === 'auto'">{{ t('当前页面无法使用桌面渲染，将在浏览器中打开。') }}</template>
          <span v-else class="text-warning">{{ t('当前页面无法使用桌面渲染。请检查本机组件，或选择浏览器渲染。') }}</span>
        </p>
        <p v-if="draft.fps > 60" class="text-body-2 text-medium-emphasis mb-3">
          {{ t('高帧率需要桌面渲染和支持的远端节点。浏览器和旧节点最高 60 FPS，实际显示受屏幕刷新率限制。') }}
        </p>
        <p v-else-if="!draft.fps || !draft.maxWidth" class="text-body-2 text-medium-emphasis mb-3">
          {{ t('自动匹配屏幕和网络状况。手动选择的帧率和宽度为上限。') }}
        </p>
        <div class="quality-fields">
          <v-autocomplete :model-value="draft.fps" :items="rates" :label="t('目标帧率 (FPS)')" density="compact"
            variant="outlined" hide-details @update:model-value="(value: number | null) => { if (value != null) draft.fps = value }" />
          <v-autocomplete :model-value="draft.maxWidth" :items="widths" :label="t('画面最大宽度 (px)')" density="compact"
            variant="outlined" hide-details @update:model-value="(value: number | null) => { if (value != null) draft.maxWidth = value }" />
        </div>
        <div class="d-flex align-center flex-wrap justify-space-between ga-2 mt-5">
          <span class="text-subtitle-2">{{ t('退出快捷键') }}</span>
          <v-btn variant="tonal" size="small" :aria-pressed="recording" prepend-icon="mdi-keyboard-outline"
            @click="recording = !recording" @keydown="record" @blur="recording = false">
            {{ recording ? t('按下新的退出快捷键') : shortcutLabel(draft.exitShortcut) }}
          </v-btn>
        </div>
        <v-alert v-if="failed" class="mt-3" type="error" variant="tonal">{{ t('浏览器无法保存远程控制设置。') }}</v-alert>
      </v-card-text>
      <v-divider />
      <v-card-actions class="settings-actions px-4">
        <v-btn variant="text" @click="draft = { ...defaultSettings }">{{ t('恢复默认') }}</v-btn>
        <div class="d-flex ga-2 ms-auto">
          <v-btn variant="text" @click="toggle(false)">{{ t('取消') }}</v-btn>
          <v-btn variant="flat" color="primary" @click="save">{{ t('保存') }}</v-btn>
        </div>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.settings-heading { white-space: normal; line-height: 1.3; }
.settings-actions { flex-wrap: wrap; justify-content: flex-start; }
.settings-actions .v-btn {
  min-width: 0;
  padding-inline: clamp(8px, 3vw, 16px);
  text-transform: none;
  letter-spacing: normal;
}
.render-modes { display: flex; width: 100%; }
.render-modes .v-btn { flex: 1; padding-inline: 4px; min-width: 0; min-height: 36px; }
.quality-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 182px), 1fr)); gap: 16px; }
</style>
