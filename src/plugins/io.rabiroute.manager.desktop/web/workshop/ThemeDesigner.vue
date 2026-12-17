<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { parseThemePack, parseThemeText, THEME_FORMAT, validateWallpaperCode, verifyTheme, type ThemeData, type ThemePack, type VerifiedTheme } from "./market";
import { sampleCode, sampleImage } from "./visual";
import { localTemplates } from "./featured";
import ThemePreview from "./ThemePreview.vue";
import StartupEditor from "./StartupEditor.vue";
import StartupPreview from "./StartupPreview.vue";
import Icon from "./WorkshopIcon.vue";

const props = defineProps<{ t: (value: string) => string; initial?: ThemePack | null; busy: boolean; applyOnSave?: boolean; applied?: boolean }>();
const emit = defineEmits<{ dirty: []; save: [file: VerifiedTheme] }>();
const initial = props.initial;
const original = initial?.theme;
const title = ref(initial?.name.slice(0, 35) || props.t("我的主题"));
const author = ref(initial && initial.author !== "RabiRoute" ? initial.author : "");
const id = ref("local.design-" + Math.random().toString(36).slice(2, 9));
const version = ref("1.0.0");
const description = ref(initial?.description ?? "");
const advanced = ref(false);
const problem = ref("");
const waiting = ref(false);
const plain = ref(false);
const startupTab = ref(false);
const loadingIcon = ref(false);
const base = parseThemeText(Object.values(localTemplates)[0]);
const d = ref<ThemeData>({
  ...base.theme, x: .5, y: .5, zoom: 1, blur: 0, sat: 100, shade: 9, manual: original?.colors[0] ?? base.theme.colors[0],
  auto: true, strength: 1, motion: true, scope: "all", opacity: 88,
  ...original
});
watch(() => [d.value.mode, d.value.manual, d.value.source, d.value.auto], () => {
  // Preserve a native custom palette until the author changes its color model.
  if (d.value.native) d.value.native = undefined;
}, { flush: "sync" });
type Version = Pick<ThemePack, "themeId" | "version">;
let saved: Version | undefined;
let revision = 0;
let submitted = -1;
let advancing = false;
function nextVersion() {
  const source = saved ?? initial;
  if (!source) return;
  id.value = source.themeId;
  const parts = source.version.split(".").map(Number);
  version.value = [parts[0], parts[1], parts[2] + 1].join(".");
}
const color = computed(() => d.value.auto ? d.value.colors[0] : d.value.manual);
const code = ref(d.value.code ?? base.theme.code!);
const preview = computed<ThemePack>(() => ({
  type: THEME_FORMAT, name: title.value || props.t("我的主题"), author: author.value || props.t("匿名作者"), themeId: id.value, version: version.value,
  description: description.value, theme: d.value
}));
watch([preview, code], () => {
  if (advancing) return;
  revision++;
  emit("dirty");
}, { deep: true, flush: "sync" });
// Keep the live draft intact. Only a confirmed application reserves its version.
function advance(pack: Version) {
  if (id.value !== pack.themeId || version.value !== pack.version) return false;
  saved = pack;
  advancing = true;
  try { nextVersion(); } finally { advancing = false; }
  return revision === submitted;
}
defineExpose({ advance });
const modes = [{ key: "light", label: "浅色" }, { key: "dark", label: "深色" }, { key: "auto", label: "跟随系统" }] as const;
const settings = [
  { key: "zoom", label: "缩放", min: 1, max: 4, step: .05, unit: "×" },
  { key: "blur", label: "模糊", min: 0, max: 26, step: 1, unit: " px" },
  { key: "shade", label: "压暗", min: 0, max: 75, step: 1, unit: "%" },
  { key: "sat", label: "饱和度", min: 0, max: 175, step: 1, unit: "%" },
  { key: "opacity", label: "面板不透明度", min: 70, max: 100, step: 1, unit: "%" }
] as const;
const shownSettings = computed(() => settings.filter(item => d.value.source !== "off" && (item.key !== "zoom" || d.value.source === "image")));
let sequence = 0;
function report(error: unknown) { problem.value = props.t(error instanceof Error ? error.message : String(error)); }
async function pickImage(file: File) {
  if (file.size > 8.9 * 1024 * 1024) throw new Error("请使用小于 9 MB 的图片。");
  const token = ++sequence;
  const image = await new Promise<string>((ok, bad) => {
    const reader = new FileReader();
    reader.onload = () => ok(String(reader.result));
    reader.onerror = () => bad(new Error("无法读取图片。"));
    reader.readAsDataURL(file);
  });
  const next = parseThemePack({ ...preview.value, themeId: "local.preview", version: "1.0.0",
    theme: { ...d.value, source: "image", native: undefined, auto: d.value.source === "off" ? true : d.value.auto, image, x: .5, y: .5, zoom: 1, scope: "all" } }).theme;
  const colors = await sampleImage(image, next);
  if (token !== sequence) return;
  if (colors.length) next.colors = colors;
  d.value = next;
}
function applyCode() {
  try {
    const safe = validateWallpaperCode(code.value);
    const colors = sampleCode(safe);
    d.value = { ...d.value, source: "html", native: undefined, auto: d.value.source === "off" ? true : d.value.auto, code: safe, image: undefined, zoom: 1, x: .5, y: .5, scope: "all", colors: colors.length ? colors : base.theme.colors };
    problem.value = "";
  } catch (error) { report(error); }
}
async function loadFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  problem.value = "";
  waiting.value = true;
  try {
    if (/\.html?$/i.test(file.name)) {
      if (file.size > 96 * 1024) throw new Error("HTML 文件不能超过 96 KB。");
      code.value = await file.text();
      applyCode();
    } else await pickImage(file);
  } catch (error) { report(error); }
  finally { waiting.value = false; }
}
function solid() {
  d.value = { ...d.value, source: "off", image: undefined, code: undefined, scope: "color", zoom: 1, auto: false, manual: color.value };
  problem.value = "";
}
async function resample() {
  const image = d.value.image;
  if (!image) return;
  const token = ++sequence;
  try {
    const colors = await sampleImage(image, d.value);
    if (colors.length && token === sequence) d.value.colors = colors;
  } catch (error) { if (token === sequence) report(error); }
}
let drag: { clientX: number; clientY: number; x: number; y: number } | undefined;
function start(event: PointerEvent) {
  if (!d.value.image) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  drag = { clientX: event.clientX, clientY: event.clientY, x: d.value.x ?? .5, y: d.value.y ?? .5 };
}
function move(event: PointerEvent) {
  if (!drag) return;
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  d.value.x = clamp(drag.x + (drag.clientX - event.clientX) / box.width);
  d.value.y = clamp(drag.y + (drag.clientY - event.clientY) / box.height);
}
function end() {
  if (!drag) return;
  drag = undefined;
  void resample();
}
async function save() {
  if (loadingIcon.value || waiting.value || props.busy || props.applied) return;
  waiting.value = true;
  problem.value = "";
  try {
    if (d.value.source === "html" && code.value !== d.value.code) {
      applyCode();
      if (problem.value) return;
    }
    await resample();
    submitted = revision;
    const pack = parseThemePack(preview.value);
    const record = await verifyTheme(JSON.stringify(pack, null, 2) + "\n");
    emit("save", record);
  } catch (error) { report(error); }
  finally { waiting.value = false; }
}
onBeforeUnmount(() => { sequence++; });
</script>

<template>
  <div class="tw-split">
    <div class="tw-stage">
      <div class="tw-segment">
        <button type="button" :aria-pressed="!startupTab" @click="startupTab = false">{{ t('界面预览') }}</button>
        <button type="button" :aria-pressed="startupTab" @click="startupTab = true">{{ t('启动画面') }}</button>
      </div>
      <StartupPreview v-if="startupTab" choose-scene :t="t" :design="d.startup" :pack="preview" />
      <template v-else>
      <div class="tw-big" :class="{ 'tw-drag': !!d.image }" @pointerdown="start" @pointermove="move" @pointerup="end" @pointercancel="end" @lostpointercapture="end">
        <ThemePreview :pack="preview" :plain="plain" :t="t" />
      </div>
      <div class="tw-line tw-between">
        <div class="tw-colors tw-swatches">
          <button v-for="(value, i) in d.colors" :key="i" type="button" :style="{ background: value }" :aria-label="value" :aria-pressed="value === color"
            @click="d.auto = false; d.manual = value"></button>
        </div>
        <button class="tw-link" @click="plain = !plain"><Icon name="eye" />{{ t(plain ? '显示界面' : '只看背景') }}</button>
      </div>
      <p v-if="d.image" class="tw-meta">{{ t('拖动图片调整构图，松开后重新取色。') }}</p>
      <div class="tw-line tw-wrap">
        <label class="tw-btn tw-upload"><Icon name="image" />{{ t('选择图片') }}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" @change="loadFile"></label>
        <label class="tw-btn tw-upload"><Icon name="code" />{{ t('导入 HTML') }}<input type="file" accept=".html,.htm,text/html" @change="loadFile"></label>
        <button class="tw-btn" @click="solid">{{ t('只用配色') }}</button>
      </div>
      <details v-if="d.source === 'html'" class="tw-codebox">
        <summary>{{ t('编辑 HTML 与 CSS') }}</summary>
        <p class="tw-meta">{{ t('支持内联样式与 CSS 动画，不支持脚本和外部内容。') }}</p>
        <textarea v-model="code" class="tw-input tw-code" :aria-label="t('背景代码')" rows="6" spellcheck="false"></textarea>
        <button class="tw-link" @click="applyCode">{{ t('更新预览') }}</button>
      </details>
      </template>
    </div>
    <form class="tw-form" @submit.prevent="save">
      <label>{{ t('主题名称') }}<input v-model.trim="title" maxlength="40" class="tw-input" required></label>
      <StartupEditor v-if="startupTab" embedded :t="t" :model-value="d.startup" :busy="busy || waiting"
        @update:model-value="d.startup = $event ?? undefined" @loading="loadingIcon = $event" />
      <template v-else>
      <label>{{ t('作者') }}<input v-model.trim="author" class="tw-input" maxlength="60" :placeholder="t('匿名作者')"></label>
      <div class="tw-segment">
        <button v-for="item in modes" :key="item.key" type="button" :aria-pressed="d.mode === item.key" @click="d.mode = item.key">
          {{ t(item.label) }}
        </button>
      </div>
      <label v-if="d.source !== 'off'" class="tw-check"><input v-model="d.auto" type="checkbox">{{ t('根据壁纸自动取色') }}</label>
      <label v-if="!d.auto" class="tw-check">{{ t('主题色') }}<input v-model="d.manual" type="color">{{ d.manual }}</label>
      <div v-if="d.auto" class="tw-segment">
        <button v-for="(label, i) in ['克制','均衡','鲜明']" :key="label" type="button" :aria-pressed="d.strength === i" @click="d.strength = i">{{ t(label) }}</button>
      </div>
      <label v-for="item in shownSettings" :key="item.key" class="tw-slider">
        <span>{{ t(item.label) }}</span>
        <input v-model.number="d[item.key]" type="range" :min="item.min" :max="item.max" :step="item.step" @change="item.key === 'zoom' && resample()">
        <output>{{ d[item.key] }}{{ item.unit }}</output>
      </label>
      <label v-if="d.source === 'html'" class="tw-check"><input v-model="d.motion" type="checkbox">{{ t('播放背景动效') }}</label>
      </template>
      <details :open="advanced" @toggle="advanced = ($event.target as HTMLDetailsElement).open">
        <summary>{{ t('发布信息与版本') }}</summary>
        <button v-if="initial && !initial.themeId.startsWith('rabi.')" class="tw-link" type="button" @click="nextVersion">{{ t('沿用主题 ID 并递增版本') }}</button>
        <label>{{ t('主题 ID') }}<input v-model.trim="id" class="tw-input" maxlength="100" placeholder="lin.morning" required></label>
        <label>{{ t('版本') }}<input v-model.trim="version" class="tw-input" maxlength="20" required></label>
        <label>{{ t('简介') }}<input v-model.trim="description" class="tw-input" maxlength="200"></label>
      </details>
      <p v-if="problem" role="alert" class="tw-danger">{{ problem }}</p>
      <button class="tw-btn tw-primary" type="submit" :disabled="busy || waiting || loadingIcon || applied">{{ t(applyOnSave ? '应用主题' : '保存到已安装') }}</button>
    </form>
  </div>
</template>
