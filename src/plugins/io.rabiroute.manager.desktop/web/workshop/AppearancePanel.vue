<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { translateText as t } from "../../../../../ribiwebgui/src/i18n";
import { confirmDialog } from "../../../../../ribiwebgui/src/components/ui/confirmDialog";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { themeResourceId, type ThemeLibrary, type ThemePack, type VerifiedTheme } from "./market";
import ThemeDesigner from "./ThemeDesigner.vue";

const props = defineProps<{ library: ThemeLibrary; active: boolean; saving: boolean }>();
const emit = defineEmits<{ installed: []; workshop: [] }>();
const initial = shallowRef<ThemePack | null>();
const dirty = ref(false);
const busy = ref(false);
const success = ref(false);
const error = ref("");
let generation = 0;
let source: string | undefined;
const editor = ref(0);
const designer = ref<InstanceType<typeof ThemeDesigner>>();
function reset(pack: ThemePack | null) {
  source = props.library.current();
  initial.value = pack;
  dirty.value = success.value = false;
  error.value = "";
  editor.value++;
}
async function load() {
  if (busy.value || !props.active || dirty.value || source === props.library.current()) return;
  const request = ++generation;
  try {
    const pack = await props.library.draft();
    if (request === generation && !dirty.value) reset(pack);
  } catch (reason) {
    if (request === generation) error.value = userFacingError(reason);
  }
}
watch(() => [props.active, props.library.current()], load, { immediate: true });
onBeforeUnmount(() => { ++generation; });
async function customize(pack: ThemePack) {
  if (busy.value) return false;
  if (dirty.value && !await confirmDialog({
    title: t("放弃未保存的主题修改？"), message: t("在外观编辑器中打开"),
    confirmText: t("放弃修改"), cancelText: t("取消")
  })) return false;
  ++generation;
  reset(pack);
  return true;
}
defineExpose({ customize });
async function apply(file: VerifiedTheme) {
  if (busy.value || props.saving) return;
  busy.value = true;
  error.value = "";
  success.value = false;
  try {
    await props.library.install(file);
    const installed = (await props.library.list()).find(item => item.sha256 === file.entry.sha256);
    if (!installed) throw new Error(t("请刷新主题库确认安装结果。"));
    emit("installed");
    await props.library.apply(await props.library.read(installed));
    if (props.library.current() !== themeResourceId(installed.sha256)) throw new Error(t("请刷新页面确认当前主题。"));
    source = props.library.current();
    dirty.value = !designer.value?.advance(installed);
    success.value = !dirty.value;
  } catch (reason) {
    error.value = userFacingError(reason);
  } finally { busy.value = false; }
}
</script>

<template>
  <section class="rr-workshop tw-standalone rr-appearance">
    <header class="tw-line">
      <h2 class="tw-heading tw-grow">{{ t('实时预览') }}</h2>
      <button class="tw-btn" type="button" @click="emit('workshop')">{{ t('主题工坊') }}</button>
    </header>
    <div v-if="error" role="alert" class="tw-alert tw-error">
      {{ error }}
      <button v-if="initial === undefined" class="tw-link" type="button" @click="load">{{ t('重试') }}</button>
    </div>
    <div v-if="success" role="status" class="tw-alert tw-toast">{{ t('主题已应用') }}</div>
    <fieldset v-if="initial !== undefined" :disabled="busy">
      <ThemeDesigner ref="designer" :key="editor" :initial="initial" :busy="busy || saving" :applied="success" :t="t" apply-on-save
        @dirty="dirty = true; success = false" @save="apply" />
    </fieldset>
    <v-progress-linear v-else-if="!error" indeterminate color="primary" />
  </section>
</template>

<style scoped>
.rr-appearance .tw-heading { font-size: 18px; }
.rr-appearance fieldset { min-inline-size: 0; padding: 0; border: 0; }
.rr-appearance :deep(.tw-form) {
  padding: clamp(14px, 2cqw, 22px);
  background: var(--rr-surface);
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
}
.rr-appearance :deep(.tw-stage) { top: 58px; }
.rr-appearance :deep(.tw-slider) { grid-template-columns: minmax(0, 1fr) minmax(52px, 1.45fr) auto; }
.rr-appearance :deep(.tw-slider span) { overflow-wrap: anywhere; }
@container workshop (min-width: 960px) {
  .rr-appearance :deep(.tw-split) { grid-template-columns: minmax(0, 1.8fr) minmax(350px, 1fr); }
}
</style>
