<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { parseStartupDesign, type StartupDesign, type ThemePack } from "./market";
import Icon from "./WorkshopIcon.vue";
import StartupPreview from "./StartupPreview.vue";

const props = defineProps<{
  t: (label: string) => string; modelValue?: StartupDesign | null; inherited?: StartupDesign | null;
  busy?: boolean; embedded?: boolean; pack?: ThemePack | null; theme?: string; dirty?: boolean;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: StartupDesign | null]; loading: [value: boolean]; save: [];
}>();
const choices = [
  { key: "orbit", text: "星轨", symbol: "orbit" },
  { key: "aurora", text: "极光", symbol: "waves" },
  { key: "breathe", text: "呼吸", symbol: "pulse" },
  { key: "none", text: "静止", symbol: "still" }
] as const;
const working = ref(false);
const error = ref("");
const disabled = computed(() => !!props.busy || working.value);
const design = computed<StartupDesign>(() => props.modelValue ?? props.inherited ?? { motion: "orbit" });
const input = ref<HTMLInputElement>();
let disposed = false;
function set(value: StartupDesign | null) {
  error.value = "";
  emit("update:modelValue", value);
}
async function readIcon(file?: File) {
  if (!file || disabled.value) return;
  working.value = true;
  emit("loading", true);
  let url: string | undefined;
  try {
    if (!/\.(png|jpe?g|webp|ico)$/i.test(file.name) || file.size > 9 * 1024 * 1024) throw new Error();
    const image = new Image();
    url = URL.createObjectURL(file);
    image.src = url;
    await image.decode();
    const w = image.naturalWidth, h = image.naturalHeight;
    if (!w || !h || w * h > 60000000) throw new Error();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    const scale = 256 / Math.max(w, h);
    ctx.drawImage(image, (256 - w * scale) / 2, (256 - h * scale) / 2, w * scale, h * scale);
    if (!disposed) set(parseStartupDesign({ motion: design.value.motion, icon: canvas.toDataURL("image/png") }));
  } catch {
    if (!disposed) error.value = props.t("请使用 9 MB 以内的 PNG、JPG、WebP 或 ICO 图片。");
  } finally {
    if (url) URL.revokeObjectURL(url);
    working.value = false;
    if (!disposed) emit("loading", false);
  }
}
onBeforeUnmount(() => { disposed = true; if (working.value) emit("loading", false); });
</script>

<template>
  <div class="launch-editor" :class="embedded ? 'launch-embedded' : 'tw-split'">
    <div v-if="!embedded" class="launch-canvas">
      <StartupPreview choose-scene :t="t" :design="design" :theme="theme" :pack="pack" />
    </div>
    <div class="tw-form launch-options">
      <div class="tw-line tw-between">
        <strong>{{ t('启动图标') }}</strong>
        <button type="button" class="tw-link" :disabled="disabled || !design.icon" @click="set({ motion: design.motion })">{{ t('恢复默认图标') }}</button>
      </div>
      <input ref="input" type="file" accept=".png,.jpg,.jpeg,.webp,.ico" hidden
        @change="readIcon(input?.files?.[0]); if (input) input.value = ''" />
      <button type="button" class="launch-upload" :disabled="disabled" @click="input?.click()" @dragover.prevent @drop.prevent="readIcon($event.dataTransfer?.files[0])">
        <img v-if="design.icon" alt="" :src="design.icon" />
        <Icon v-else name="image" />
        <span><b>{{ t(working ? '读取中' : design.icon ? '更换图片' : '选择图片') }}</b><small>PNG · JPG · WebP · ICO</small></span>
        <Icon name="upload" />
      </button>
      <p v-if="error" role="alert" class="tw-danger">{{ error }}</p>
      <strong>{{ t('启动特效') }}</strong>
      <div class="launch-effects" role="group" :aria-label="t('启动特效')">
        <button v-for="option in choices" :key="option.key" type="button" :disabled="disabled"
          :aria-pressed="design.motion === option.key" @click="set({ ...design, motion: option.key })">
          <Icon :name="option.symbol" /><span>{{ t(option.text) }}</span><Icon v-if="design.motion === option.key" name="check" />
        </button>
      </div>
      <p v-if="embedded" class="tw-meta">{{ t('启动图标和特效会随主题一起导出。') }}</p>
      <template v-else>
        <p class="tw-meta" role="status">{{ t(modelValue ? '本机设置优先，切换主题后仍保留。' : '当前跟随主题，未设置时使用 Rabi 星轨。') }}</p>
        <div class="tw-line tw-between tw-wrap">
          <button type="button" class="tw-link" :disabled="disabled || !modelValue" @click="set(null)">{{ t('跟随主题') }}</button>
          <button type="button" class="tw-btn tw-primary" :disabled="disabled || !dirty" @click="emit('save')">{{ t('保存到本机') }}</button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.launch-canvas,.launch-embedded { display:grid; gap:16px; min-width:0 }
.launch-options strong { font-size:14px; font-weight:630; color:var(--rr-heading) }
.launch-options .tw-meta { font-size:13px; margin:0; line-height:1.55 }
.launch-effects { container: startup / inline-size; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px }
.launch-upload,.launch-effects button { display:flex; align-items:center; gap:10px; padding:12px; text-align:left; background:var(--rr-surface); border:1px solid var(--rr-border); border-radius:11px; color:var(--rr-text); min-width:0 }
.launch-upload { border-style:dashed; padding:15px; gap:14px }
.launch-upload span,.launch-effects span { flex:1; font-size:14px }
.launch-upload img { width:40px; height:40px; object-fit:contain }
.launch-upload small { display:block; font-size:11px; color:var(--rr-muted); margin-top:3px }
.launch-upload b { font-weight:590 }
.launch-upload :deep(svg),.launch-effects :deep(svg) { width:20px; height:20px; flex:none; color:var(--tw-accent) }
.launch-effects button :deep(svg:last-child) { width:15px; height:15px }
.launch-effects button[aria-pressed="true"] { color:var(--tw-accent); border-color:var(--tw-accent); background:color-mix(in srgb,var(--tw-accent) 9%,var(--rr-surface)) }
.launch-options button:enabled:hover { border-color:var(--tw-accent) }
.launch-options button:disabled { opacity:.52 }
.launch-embedded { gap:12px }
@container startup (max-width:500px){ .launch-effects button { padding:9px; gap:6px } }
</style>
