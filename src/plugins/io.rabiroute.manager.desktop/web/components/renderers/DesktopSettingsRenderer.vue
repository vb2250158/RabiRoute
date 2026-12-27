<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
import { translateText } from "../../../../../../ribiwebgui/src/i18n/index";
import { confirmDialog } from "../../../../../../ribiwebgui/src/components/ui/confirmDialog";
import { browserUuid } from "../../../../../../ribiwebgui/src/browserUuid";
import { userFacingError } from "../../../../../../ribiwebgui/src/userFacingError";
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { DesktopSettings, DesktopTheme } from "@shared/desktopSettingsContract";
import DesktopThemePicker from "./DesktopThemePicker.vue";
import ThemeWorkshop from "../../workshop/ThemeWorkshop.vue";
import { screenshotTextPreview } from "../../workshop/visual";
import AppearancePanel from "../../workshop/AppearancePanel.vue";
import type { ThemePack } from "../../workshop/market";
import { desktopLibrary } from "../../workshop/client";
import { WORKSHOP_PREFIX } from "../../../src/themePackage";
import {
  cloneBuiltinInterfaceTheme,
  interfaceThemeContrastFailures,
  INTERFACE_THEME_COLOR_KEYS,
  isInterfaceThemeHexColor,
  readableInterfaceThemeForeground,
  type CustomInterfaceTheme,
  type InterfaceThemeBase,
  type InterfaceThemeColorKey
} from "@shared/interfaceThemeContract";
import { desktopSettingsClient } from "../../../../../../ribiwebgui/src/desktopSettingsClient";
import { publishInterfaceTheme } from "../../../../../../ribiwebgui/src/interfaceTheme";
import { registerPageSaveAction } from "../../../../../../ribiwebgui/src/pageSaveAction";
import { pluginCatalogStore } from "../../../../../../ribiwebgui/src/pluginCatalogStore";
import {
  replaceCustomWebThemeResources,
  resolveWebThemeResource,
  type WebThemeId
} from "../../../../../../ribiwebgui/src/pluginThemes";

import { DEFAULT_SCREENSHOT_TEXT_STYLE, normalizeScreenshotTextStyle } from "@shared/desktopSettingsContract";

const screenshotText = ref({ ...DEFAULT_SCREENSHOT_TEXT_STYLE });
const textFlags = [{ id: "bold", label: "加粗" }, { id: "outline", label: "对比色描边" }, { id: "shadow", label: "投影" }] as const;
const textPreview = computed(() => {
  const { fontSize, color, bold, outline, shadow } = screenshotText.value;
  const edge = readableInterfaceThemeForeground(color);
  return {
    color, fontSize: String(fontSize) + "px", fontWeight: bold ? 700 : 400,
    WebkitTextStroke: outline ? String(Math.min(4, fontSize * .15)) + "px " + edge : "0 transparent",
    paintOrder: "stroke fill", textShadow: shadow ? screenshotTextPreview.shadow : "none"
  };
});

type SettingsContext = {
  view: string;
  open: (tab: "appearance" | "workshop") => void;
  registerAppearance: () => () => void;
};
const props = defineProps<{ context?: SettingsContext }>();
const tabs = typeof props.context?.registerAppearance === "function" ? props.context : undefined;
const layout = inject<{
  loading: boolean;
  editHome(): void;
  editMenu(): void;
  collapsed: boolean | undefined;
  collapse(value: boolean): void;
} | null>("rr-workspace-settings", null);
const view = computed(() => tabs?.view ?? "desktop");
const visited = ref({ appearance: false, workshop: false });
watch(view, tab => {
  if (tab === "appearance" || tab === "workshop") visited.value[tab] = true;
}, { immediate: true });
const appearance = ref<InstanceType<typeof AppearancePanel>>();
const libraryView = ref<InstanceType<typeof ThemeWorkshop>>();
async function customize(pack: ThemePack) {
  visited.value.appearance = true;
  await nextTick();
  if (await appearance.value?.customize(pack)) tabs?.open("appearance");
}

const desktopScreenshotEnabled = ref(false);
const desktopScreenshotShortcut = ref("Ctrl+Shift+S");
const desktopScreenshotShortcutCapturing = ref(false);
const desktopScreenshotClipboardShortcut = ref("F3");
const desktopScreenshotClipboardShortcutCapturing = ref(false);
const desktopScreenshotAutoCopy = ref(true);
const desktopAutostart = ref(false);
const desktopTheme = ref<WebThemeId>("system");
const persistedDesktopTheme = ref<DesktopTheme>("system");
const persistedWebTheme = ref<WebThemeId>("system");
const customThemes = ref<CustomInterfaceTheme[]>([]);
const customThemeDialog = ref(false);
const customThemeSaving = ref(false);
const customThemeError = ref("");
const customThemeDraft = ref<CustomInterfaceTheme | null>(null);
const customThemeBaseline = ref("");
const customThemeColorErrors = ref<Partial<Record<InterfaceThemeColorKey, string>>>({});
const customThemeOpenColorGroups = ref<number[]>([0, 1]);
const loaded = ref(false);
const hydrating = ref(true);
const saving = ref(false);
const desktopDirty = ref(false);
const dirty = desktopDirty;
const error = ref("");
const themeOptions = computed(() => pluginCatalogStore.themes.value.options);
const selectedCustomTheme = computed(() => customThemes.value.find(item => item.id === desktopTheme.value));
const previewColors = computed(() => [...new Set([
  selectedCustomTheme.value?.colors.accent ?? cloneBuiltinInterfaceTheme("light").colors.accent,
  cloneBuiltinInterfaceTheme("dark").colors.surface, "var(--rr-accent-strong)"
])]);
const workshopOpen = ref(false);
const workshopLocked = ref(false);
const route = useRoute();
const router = useRouter();
watch([() => route?.query.workshop, loaded], ([value, ready]) => {
  if (ready && value === "open" && route?.query.tab === "desktop") workshopOpen.value = true;
}, { immediate: true });
watch(workshopOpen, open => {
  workshopLocked.value = false;
  if (!open && route?.query.workshop === "open") {
    const { workshop: _workshop, ...query } = route.query;
    void router.replace({ path: route.path, query });
  }
});
const workshop = desktopLibrary(() => persistedWebTheme.value, async (settings: DesktopSettings) => {
  const wasDirty = desktopDirty.value;
  hydrating.value = true;
  try {
    customThemes.value = [...replaceCustomWebThemeResources(settings.customThemes)];
    persistedDesktopTheme.value = settings.theme;
    persistedWebTheme.value = settings.webTheme;
    desktopTheme.value = settings.webTheme;
    publishInterfaceTheme(settings.webTheme);
    await nextTick();
    desktopDirty.value = wasDirty;
  } finally {
    hydrating.value = false;
  }
});
const themeColorFields: readonly { key: InterfaceThemeColorKey; label: string }[] = INTERFACE_THEME_COLOR_KEYS.map(key => ({
  key,
  label: ({
    pageCanvas: "页面底色", canvas: "内容底色", surface: "卡片表面", subtle: "次级表面", input: "输入框",
    border: "边框", borderStrong: "强调边框", text: "正文", heading: "标题", muted: "次要文字",
    accent: "强调色", accentStrong: "强调深色", success: "成功 / 开启", warning: "警告", error: "错误",
    info: "信息", switchTrack: "关闭轨道", switchThumb: "开关圆点"
  } satisfies Record<InterfaceThemeColorKey, string>)[key]
}));
const themeColorGroups = [
  { title: "表面与边框", keys: ["pageCanvas", "canvas", "surface", "subtle", "input", "border", "borderStrong"] },
  { title: "文字", keys: ["text", "heading", "muted"] },
  { title: "强调与状态", keys: ["accent", "accentStrong", "success", "warning", "error", "info"] },
  { title: "开关", keys: ["switchTrack", "switchThumb"] }
].map(group => ({
  title: group.title,
  fields: group.keys.map(key => themeColorFields.find(field => field.key === key)!)
}));
const customThemePreviewStyle = computed(() => {
  const draft = customThemeDraft.value;
  if (!draft) return {};
  return {
    background: draft.colors.surface,
    color: draft.colors.text,
    borderColor: draft.colors.border,
    borderRadius: `${draft.styles.cornerRadius}px`,
    boxShadow: draft.styles.shadow === "none"
      ? "none"
      : draft.styles.shadow === "strong"
        ? `0 14px 30px color-mix(in srgb, ${draft.colors.text} 28%, transparent)`
        : `0 8px 20px color-mix(in srgb, ${draft.colors.text} 14%, transparent)`
  };
});
const customThemePreviewButtonStyle = computed(() => {
  const accent = customThemeDraft.value?.colors.accent;
  if (!accent) return {};
  return { background: accent, color: readableInterfaceThemeForeground(accent) };
});
const ready = computed(() => loaded.value);
let unregisterSaveAction: (() => void) | undefined;

async function loadDesktopSettings(): Promise<void> {
  try {
    const settings = await desktopSettingsClient.read();
    desktopScreenshotEnabled.value = settings.screenshot.enabled;
    desktopScreenshotShortcut.value = settings.screenshot.shortcut;
    desktopScreenshotClipboardShortcut.value = settings.screenshot.clipboardShortcut;
    desktopScreenshotAutoCopy.value = settings.screenshot.autoCopy;
    screenshotText.value = normalizeScreenshotTextStyle(settings.screenshot.textStyle);
    desktopAutostart.value = settings.autostart;
    persistedDesktopTheme.value = settings.theme;
    persistedWebTheme.value = settings.webTheme;
    customThemes.value = [...replaceCustomWebThemeResources(settings.customThemes)];
    desktopTheme.value = resolveWebThemeResource(pluginCatalogStore.themes.value, settings.webTheme).themeId;
    loaded.value = true;
    error.value = "";
  } catch (cause) {
    error.value = userFacingError(cause);
  }
}

async function load(): Promise<void> {
  hydrating.value = true;
  try {
    await loadDesktopSettings();
    await nextTick();
    desktopDirty.value = false;
  } finally {
    hydrating.value = false;
  }
}

const desktopChanges = computed(() => JSON.stringify([
  desktopScreenshotEnabled.value, desktopScreenshotShortcut.value, desktopScreenshotClipboardShortcut.value,
  desktopScreenshotAutoCopy.value, screenshotText.value, desktopAutostart.value, desktopTheme.value
]));
const settingsChanges = desktopChanges;

async function saveDesktopSettings(): Promise<void> {
  const submitted = desktopChanges.value;
  const selectedTheme = resolveWebThemeResource(pluginCatalogStore.themes.value, desktopTheme.value);
  const nextDesktopTheme = selectedTheme.desktopTheme ?? persistedDesktopTheme.value;
  try {
    const settings = await desktopSettingsClient.update({
      screenshot: {
        enabled: desktopScreenshotEnabled.value,
        shortcut: desktopScreenshotShortcut.value,
        clipboardShortcut: desktopScreenshotClipboardShortcut.value,
        autoCopy: desktopScreenshotAutoCopy.value,
        textStyle: { ...screenshotText.value }
      },
      autostart: desktopAutostart.value,
      theme: nextDesktopTheme,
      webTheme: selectedTheme.themeId,
      customThemes: customThemes.value
    });
    persistedDesktopTheme.value = settings.theme;
    persistedWebTheme.value = settings.webTheme;
    if (desktopChanges.value === submitted) {
      hydrating.value = true;
      try {
        desktopScreenshotEnabled.value = settings.screenshot.enabled;
        desktopScreenshotShortcut.value = settings.screenshot.shortcut;
        desktopScreenshotClipboardShortcut.value = settings.screenshot.clipboardShortcut;
        desktopScreenshotAutoCopy.value = settings.screenshot.autoCopy;
        screenshotText.value = normalizeScreenshotTextStyle(settings.screenshot.textStyle);
        desktopAutostart.value = settings.autostart;
        customThemes.value = [...replaceCustomWebThemeResources(settings.customThemes)];
        desktopTheme.value = resolveWebThemeResource(pluginCatalogStore.themes.value, settings.webTheme).themeId;
        publishInterfaceTheme(desktopTheme.value);
        await nextTick();
        desktopDirty.value = false;
      } finally { hydrating.value = false; }
    }
    error.value = "";
  } catch (cause) {
    error.value = userFacingError(cause);
    throw cause;
  }
}

function customThemeId(): CustomInterfaceTheme["id"] {
  return `custom:${browserUuid()}`;
}

function clonedTheme(baseTheme: InterfaceThemeBase): Pick<CustomInterfaceTheme, "baseTheme" | "colors" | "styles"> {
  return cloneBuiltinInterfaceTheme(baseTheme);
}

function openCustomThemeEditor(mode: "clone" | "edit"): void {
  const selected = resolveWebThemeResource(pluginCatalogStore.themes.value, desktopTheme.value);
  if (mode === "edit" && selected.customTheme) {
    customThemeDraft.value = structuredClone(selected.customTheme);
  } else {
    const base = selected.customTheme
      ? structuredClone(selected.customTheme)
      : clonedTheme(selected.apply(window.matchMedia("(prefers-color-scheme: dark)").matches));
    customThemeDraft.value = {
      id: customThemeId(),
      name: `${selected.label} 副本`.slice(0, 40),
      baseTheme: base.baseTheme,
      colors: { ...base.colors },
      styles: { ...base.styles }
    };
  }
  customThemeError.value = "";
  customThemeColorErrors.value = {};
  customThemeDialog.value = true;
  customThemeBaseline.value = JSON.stringify(customThemeDraft.value);
}

function collectCustomThemeColorErrors(): Partial<Record<InterfaceThemeColorKey, string>> {
  const draft = customThemeDraft.value;
  if (!draft) return {};
  const errors: Partial<Record<InterfaceThemeColorKey, string>> = {};
  for (const key of INTERFACE_THEME_COLOR_KEYS) {
    if (!isInterfaceThemeHexColor(draft.colors[key])) errors[key] = "请输入 #RRGGBB 六位色值。";
  }
  if (Object.keys(errors).length) return errors;
  for (const failure of interfaceThemeContrastFailures(draft)) {
    const key = failure.foreground as InterfaceThemeColorKey;
    if (errors[key]) continue;
    errors[key] = failure.kind === "base"
      ? "该表面颜色的亮暗与所选浅色或深色基底不一致，请调整颜色或切换基底。"
      : failure.kind === "semantic"
        ? "该状态色无法在状态底色和组件色调底色上生成清晰文字，请调整颜色。"
        : "该文字颜色在页面、卡片、输入区或状态底色上的对比度需至少 4.5:1。";
  }
  return errors;
}

function validateCustomThemeColors(): boolean {
  customThemeColorErrors.value = collectCustomThemeColorErrors();
  return Object.keys(customThemeColorErrors.value).length === 0;
}

async function closeCustomThemeEditor(): Promise<void> {
  if (customThemeSaving.value) return;
  const changed = JSON.stringify(customThemeDraft.value) !== customThemeBaseline.value;
  if (changed) {
    const confirmed = await confirmDialog({
      title: translateText("放弃未保存的主题修改？"),
      message: translateText("当前主题有未保存修改，确定放弃吗？")
    });
    if (!confirmed) return;
  }
  customThemeDialog.value = false;
}

async function saveCustomTheme(): Promise<void> {
  const draft = customThemeDraft.value;
  if (!draft || customThemeSaving.value) return;
  draft.name = draft.name.trim();
  if (!draft.name) {
    customThemeError.value = "请先填写主题名称。";
    return;
  }
  const duplicate = customThemes.value.some(item => item.id !== draft.id && item.name.toLocaleLowerCase() === draft.name.toLocaleLowerCase());
  if (duplicate) {
    customThemeError.value = "主题名称已存在，请换一个名称。";
    return;
  }
  if (!validateCustomThemeColors()) {
    customThemeError.value = "请修正颜色格式或对比度后再保存。";
    void nextTick(() => document.querySelector<HTMLElement>(".custom-theme-color-field .v-input--error input")?.focus());
    return;
  }
  customThemeSaving.value = true;
  const wasDirty = desktopDirty.value;
  hydrating.value = true;
  try {
    const savedDraft: CustomInterfaceTheme = {
      id: draft.id,
      name: draft.name,
      baseTheme: draft.baseTheme,
      colors: { ...draft.colors },
      styles: { ...draft.styles }
    };
    const nextThemes = [...customThemes.value.filter(item => item.id !== draft.id), savedDraft];
    const settings = await desktopSettingsClient.update({ customThemes: nextThemes, theme: draft.id, webTheme: draft.id });
    customThemes.value = [...replaceCustomWebThemeResources(settings.customThemes)];
    persistedDesktopTheme.value = settings.theme;
    persistedWebTheme.value = settings.webTheme;
    desktopTheme.value = settings.webTheme;
    publishInterfaceTheme(settings.webTheme);
    customThemeDialog.value = false;
    customThemeError.value = "";
    await nextTick();
    desktopDirty.value = wasDirty;
  } catch (cause) {
    customThemeError.value = userFacingError(cause);
  } finally {
    hydrating.value = false;
    customThemeSaving.value = false;
  }
}

async function save(): Promise<void> {
  if (!ready.value || saving.value) throw new Error("桌面设置尚未加载完成。");
  if (!desktopDirty.value) return;
  saving.value = true;
  try {
    await saveDesktopSettings();
  } finally {
    saving.value = false;
  }
}

function normalizeScreenshotShortcut(): void {
  desktopScreenshotShortcut.value = desktopScreenshotShortcut.value.trim().replace(/\s*\+\s*/g, "+");
}

function normalizeScreenshotClipboardShortcut(): void {
  desktopScreenshotClipboardShortcut.value = desktopScreenshotClipboardShortcut.value.trim().replace(/\s*\+\s*/g, "+");
}

function screenshotShortcutFromKeyEvent(event: KeyboardEvent): string | null {
  const key = event.key === " " ? "SPACE" : event.key.toUpperCase();
  const functionKey = /^(F[1-9]|F1[0-2])$/.test(key);
  const validKey = /^[A-Z0-9]$/.test(key) || functionKey || /^(SPACE|TAB|ENTER|ESCAPE)$/.test(key);
  if (!validKey) return null;
  const modifiers = [
    event.ctrlKey ? "Ctrl" : "",
    event.altKey ? "Alt" : "",
    event.shiftKey ? "Shift" : "",
    event.metaKey ? "Win" : ""
  ].filter(Boolean);
  if (!modifiers.length && !functionKey) return null;
  return [...modifiers, key === "ESCAPE" ? "Esc" : key[0] + key.slice(1).toLowerCase()].join("+");
}

function captureShortcut(event: KeyboardEvent, target: "capture" | "clipboard"): void {
  const shortcut = screenshotShortcutFromKeyEvent(event);
  if (!shortcut) return;
  event.preventDefault();
  event.stopPropagation();
  if (target === "capture") {
    desktopScreenshotShortcut.value = shortcut;
    desktopScreenshotShortcutCapturing.value = false;
  } else {
    desktopScreenshotClipboardShortcut.value = shortcut;
    desktopScreenshotClipboardShortcutCapturing.value = false;
  }
}

watch(desktopChanges, () => {
  if (!hydrating.value) desktopDirty.value = true;
});
watch(desktopTheme, theme => {
  if (!hydrating.value && loaded.value) publishInterfaceTheme(theme);
});

watch(themeOptions, options => {
  if (!loaded.value || options.some(option => option.themeId === desktopTheme.value)) return;
  desktopTheme.value = resolveWebThemeResource(pluginCatalogStore.themes.value, persistedWebTheme.value).themeId;
  if (!options.some(option => option.themeId === desktopTheme.value)) {
    desktopTheme.value = resolveWebThemeResource(pluginCatalogStore.themes.value, persistedDesktopTheme.value).themeId;
  }
  publishInterfaceTheme(desktopTheme.value);
});

const stopAppearance = tabs?.registerAppearance();
onMounted(() => {
  unregisterSaveAction = registerPageSaveAction({ dirty, ready, saving, save }, 350, settingsChanges);
  void load();
});

onBeforeUnmount(() => {
  stopAppearance?.();
  unregisterSaveAction?.();
  unregisterSaveAction = undefined;
});
</script>

<template>
  <div class="desktop-sections">
    <v-alert v-if="error" type="error" variant="tonal" density="compact">{{ error }}</v-alert>
    <button v-if="tabs && view !== 'appearance'" class="appearance-link" type="button" @click="tabs.open('appearance')">
      <span class="appearance-stacks" aria-hidden="true">
        <i v-for="color in previewColors" :key="color" :style="{ backgroundColor: color }"></i>
      </span>
      <strong>{{ translateText('查看换肤效果') }}</strong>
      <span>{{ translateText('界面与启动画面') }}</span>
      <v-icon icon="mdi-chevron-right" size="20" />
    </button>
    <AppearancePanel v-if="visited.appearance && loaded" v-show="view === 'appearance'" ref="appearance"
      :active="view === 'appearance'" :library="workshop" :saving="saving || desktopDirty"
      @installed="libraryView?.reloadLibrary()" @workshop="tabs?.open('workshop')" />
    <ThemeWorkshop v-if="visited.workshop && loaded" v-show="view === 'workshop'" ref="libraryView"
      :library="workshop" :translate="translateText" standalone @customize="customize" />
    <v-progress-linear v-if="!loaded && !error" indeterminate color="primary" />
    <div v-show="view === 'desktop'" class="desktop-overview">
      <section v-if="tabs" class="desktop-card wallpaper-card">
        <span class="wallpaper-icon"><v-icon icon="mdi-image-outline" size="20" /></span>
        <div>
          <h2>{{ translateText('全局壁纸与配色') }}</h2>
          <small>{{ translateText('选择图片或 HTML，让界面配色跟随背景') }}</small>
        </div>
        <v-btn variant="outlined" @click="tabs.open('appearance')">{{ translateText('编辑外观') }}</v-btn>
      </section>
      <section data-settings-anchor="desktop" data-label="界面主题" data-icon="mdi-palette-outline" class="desktop-card appearance-panel">
        <header class="theme-actions">
          <h2>{{ translateText('界面主题') }}</h2>
          <v-btn v-if="selectedCustomTheme && !selectedCustomTheme.id.startsWith(WORKSHOP_PREFIX)" prepend-icon="mdi-pencil-outline"
            size="small" variant="text" color="primary" :disabled="saving" @click="openCustomThemeEditor('edit')">
            {{ translateText('编辑当前自定义主题') }}
          </v-btn>
          <v-btn prepend-icon="mdi-palette-plus-outline" size="small" variant="text" color="primary" :disabled="!loaded || saving" @click="openCustomThemeEditor('clone')">
            {{ translateText('添加自定义主题') }}
          </v-btn>
          <v-btn append-icon="mdi-chevron-right" size="small" variant="text" color="primary" :disabled="!loaded || saving"
            @click="tabs ? tabs.open('workshop') : workshopOpen = true">{{ translateText('主题工坊') }}</v-btn>
        </header>
        <DesktopThemePicker v-model="desktopTheme" :options="themeOptions" :disabled="!loaded || saving" />
      </section>
      <div class="desktop-preferences">
        <section data-settings-anchor="screenshots" data-label="系统级截图" data-icon="mdi-crop-free" class="desktop-card">
          <h2>{{ translateText('系统级截图') }}</h2>
          <div class="desktop-row">
            <div>
              <strong>{{ translateText('启用截图') }}</strong>
              <small>{{ translateText('框选截图后可复制到剪贴板、贴到屏幕或发送给已激活角色；在截图窗口按 F2 发送，按 < / > 切换上一张和下一张。') }}</small>
            </div>
            <v-switch v-model="desktopScreenshotEnabled" :aria-label="translateText('启用截图')" color="primary" density="compact" inset hide-details :disabled="!loaded" />
          </div>
          <v-text-field
            v-model="desktopScreenshotShortcut"
            label="截图快捷键"
            placeholder="Ctrl+Shift+S"
            :hint="desktopScreenshotShortcutCapturing ? '正在录入，按下要绑定的按键。' : '点击输入框后按下快捷键；可单独使用 F1-F12，或搭配 Ctrl、Alt、Shift、Win。'"
            persistent-hint density="compact" readonly
            :disabled="!loaded || !desktopScreenshotEnabled"
            @click="desktopScreenshotShortcutCapturing = true"
            @focus="desktopScreenshotShortcutCapturing = true"
            @keydown="captureShortcut($event, 'capture')"
            @blur="desktopScreenshotShortcutCapturing = false; normalizeScreenshotShortcut()"
          />
          <div class="desktop-row">
            <div>
              <strong>{{ translateText('自动复制选区') }}</strong>
              <small>{{ translateText('确认选区时自动复制到剪贴板；关闭后可按 Ctrl+C 或点击“复制”。') }}</small>
            </div>
            <v-switch v-model="desktopScreenshotAutoCopy" :aria-label="translateText('自动复制')" color="primary" density="compact" inset hide-details :disabled="!loaded || !desktopScreenshotEnabled" />
          </div>
          <div class="section-title-row compact-row">
            <div class="section-title small-title">{{ translateText("文字标注") }}</div>
            <v-btn variant="text" size="small" :disabled="!loaded" @click="screenshotText = { ...DEFAULT_SCREENSHOT_TEXT_STYLE }">{{ translateText("恢复推荐") }}</v-btn>
          </div>
          <div class="d-flex align-center flex-wrap ga-4 mb-2">
            <label class="d-flex align-center ga-2">{{ translateText("文字颜色") }}
              <input v-model="screenshotText.color" type="color" :disabled="!loaded" />
            </label>
            <v-slider v-model="screenshotText.fontSize" class="text-default-size" color="accent" track-color="primary" :min="14" :max="28" :step="1"
              :label="translateText('字号') + ' ' + screenshotText.fontSize + ' px'" :disabled="!loaded" density="compact" hide-details />
            <v-checkbox v-for="key in textFlags" :key="key.id" v-model="screenshotText[key.id]" :label="translateText(key.label)"
              color="primary" :disabled="!loaded" density="compact" hide-details />
          </div>
          <div class="annotation-previews mb-4">
            <span v-for="sample in screenshotTextPreview.samples" :key="sample.kind" :class="sample.kind"
              :style="{ backgroundColor: sample.background, color: sample.color }">
              <strong :style="textPreview">{{ translateText("检查签名失败原因") }}</strong>
            </span>
          </div>
          <v-text-field
            v-model="desktopScreenshotClipboardShortcut"
            label="贴图快捷键"
            placeholder="Ctrl+Alt+V"
            :hint="desktopScreenshotClipboardShortcutCapturing ? '正在录入，按下要绑定的按键。' : '截图窗口打开时，直接贴出框选区域；其他时候贴出剪贴板图片。默认 Ctrl+Alt+V；也可以明确设置 F3。可单独使用 F1-F12，或搭配 Ctrl、Alt、Shift、Win。'"
            persistent-hint density="compact" readonly
            :disabled="!loaded || !desktopScreenshotEnabled"
            @click="desktopScreenshotClipboardShortcutCapturing = true"
            @focus="desktopScreenshotClipboardShortcutCapturing = true"
            @keydown="captureShortcut($event, 'clipboard')"
            @blur="desktopScreenshotClipboardShortcutCapturing = false; normalizeScreenshotClipboardShortcut()"
          />
        </section>
        <div class="desktop-additional">
          <section v-if="layout" class="desktop-card layout-settings">
            <h2>{{ translateText('界面布局') }}</h2>
            <div v-if="layout.collapsed !== undefined" class="layout-preview" :class="{ 'layout-preview--folded': layout.collapsed }" aria-hidden="true">
              <div class="preview-sidebar"><i v-for="index in 4" :key="index" /></div>
              <div class="preview-widgets"><i v-for="index in 5" :key="index" /></div>
            </div>
            <div class="desktop-row">
              <div><strong>{{ translateText('首页') }}</strong><small>{{ translateText('卡片、背景与模块布局') }}</small></div>
              <v-btn :loading="layout.loading" variant="text" color="primary" append-icon="mdi-chevron-right" @click="layout.editHome()">
                {{ translateText('自定义首页') }}
              </v-btn>
            </div>
            <div class="desktop-row">
              <div><strong>{{ translateText('侧栏') }}</strong><small>{{ translateText('分组、顺序与常用入口') }}</small></div>
              <v-btn variant="text" color="primary" append-icon="mdi-chevron-right" @click="layout.editMenu()">
                {{ translateText('自定义菜单') }}
              </v-btn>
            </div>
            <div v-if="layout.collapsed !== undefined" class="desktop-row">
              <div><strong>{{ translateText('默认收起侧栏') }}</strong><small>{{ translateText('在这台电脑上生效') }}</small></div>
              <v-switch :model-value="layout.collapsed" :aria-label="translateText('默认收起侧栏')" color="primary"
                density="compact" inset hide-details @update:model-value="layout.collapse(!!$event)" />
            </div>
          </section>
          <section data-settings-anchor="startup" data-label="Windows 登录启动" data-icon="mdi-power" class="desktop-card">
            <div class="desktop-row">
              <div>
                <strong>{{ translateText('Windows 登录启动') }}</strong>
                <small>{{ translateText('登录 Windows 后自动启动 RabiRoute Desktop；后台运行时保留系统托盘入口。') }}</small>
              </div>
              <v-switch v-model="desktopAutostart" :aria-label="translateText('登录后启动')" color="primary" density="compact" inset hide-details :disabled="!loaded" />
            </div>
          </section>
        </div>
      </div>
    </div>
    <v-dialog v-model="workshopOpen" max-width="1120" scrollable :persistent="workshopLocked">
      <v-card>
        <ThemeWorkshop v-if="workshopOpen" :library="workshop" :translate="translateText" @lock="workshopLocked = $event" @close="workshopOpen = false" />
      </v-card>
    </v-dialog>
    <v-dialog v-model="customThemeDialog" max-width="980" persistent scrollable>
      <v-card v-if="customThemeDraft" class="custom-theme-dialog">
        <v-card-title>编辑自定义主题</v-card-title>
        <v-card-subtitle>已复制当前主题参数；保存后会立即应用，并保留在主题选项中。</v-card-subtitle>
        <v-card-text>
          <v-alert v-if="customThemeError" role="alert" type="error" variant="tonal" density="compact" class="mb-4">{{ customThemeError }}</v-alert>
          <div class="custom-theme-heading-grid">
            <v-text-field v-model="customThemeDraft.name" label="主题名称" maxlength="40" counter="40" autofocus />
            <v-autocomplete
              v-model="customThemeDraft.baseTheme"
              label="界面基底"
              :items="[{ title: '浅色', value: 'light' }, { title: '深色', value: 'dark' }]"
              hint="决定系统控件和未单独配置区域采用浅色还是深色语义。"
              persistent-hint
            />
          </div>
          <div class="section-title small-title mb-2">颜色</div>
          <v-expansion-panels v-model="customThemeOpenColorGroups" multiple variant="accordion" class="custom-theme-color-groups">
            <v-expansion-panel v-for="group in themeColorGroups" :key="group.title">
              <v-expansion-panel-title>{{ group.title }}</v-expansion-panel-title>
              <v-expansion-panel-text>
                <div class="custom-theme-color-grid">
                  <label v-for="field in group.fields" :key="field.key" class="custom-theme-color-field">
                    <span>{{ field.label }}</span>
                    <div>
                      <input
                        v-model="customThemeDraft.colors[field.key]"
                        type="color"
                        :aria-label="`${field.label}颜色`"
                        @change="validateCustomThemeColors"
                      >
                      <v-text-field
                        v-model="customThemeDraft.colors[field.key]"
                        density="compact"
                        maxlength="7"
                        :aria-label="`${field.label}十六进制色值`"
                        :error-messages="customThemeColorErrors[field.key]"
                        hide-details="auto"
                        @blur="validateCustomThemeColors"
                      />
                    </div>
                  </label>
                </div>
              </v-expansion-panel-text>
            </v-expansion-panel>
          </v-expansion-panels>
          <v-divider class="my-5" />
          <div class="section-title small-title mb-2">样式</div>
          <div class="custom-theme-style-grid">
            <div>
              <div class="custom-theme-field-label">卡片圆角：{{ customThemeDraft.styles.cornerRadius }}px</div>
              <v-slider v-model="customThemeDraft.styles.cornerRadius" :min="0" :max="24" :step="1" color="secondary" hide-details />
            </div>
            <div>
              <div class="custom-theme-field-label">表面透明度：{{ customThemeDraft.styles.glassOpacity }}%</div>
              <v-slider v-model="customThemeDraft.styles.glassOpacity" :min="70" :max="100" :step="1" color="secondary" hide-details />
            </div>
            <div>
              <div class="custom-theme-field-label mb-2">卡片阴影</div>
              <v-btn-toggle v-model="customThemeDraft.styles.shadow" mandatory divided density="compact" color="secondary">
                <v-btn value="none">无</v-btn>
                <v-btn value="soft">柔和</v-btn>
                <v-btn value="strong">明显</v-btn>
              </v-btn-toggle>
            </div>
          </div>
          <div class="custom-theme-preview" :style="customThemePreviewStyle">
            <div :style="{ color: customThemeDraft.colors.heading }">主题预览</div>
            <p :style="{ color: customThemeDraft.colors.muted }">标题、正文、边框、强调色和开关会使用这套主题参数。</p>
            <div class="custom-theme-preview-row">
              <span :style="customThemePreviewButtonStyle">强调按钮</span>
              <i :style="{ background: customThemeDraft.colors.success }" />
            </div>
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" :disabled="customThemeSaving" @click="closeCustomThemeEditor">取消</v-btn>
          <v-btn color="secondary" variant="flat" :loading="customThemeSaving" @click="saveCustomTheme">保存并应用</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.desktop-sections, .desktop-overview, .desktop-additional { display: grid; gap: 18px; min-width: 0; grid-template-columns: minmax(0, 1fr); }
.desktop-sections { container-type: inline-size; gap: 16px; }
.desktop-card {
  background: var(--rr-surface); border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l);
  padding: 20px; min-width: 0; color: var(--rr-text); font-size: var(--rr-text-sm);
}
.desktop-card h2 { color: var(--rr-heading); font-size: 16px; line-height: 1.5; font-weight: 650; }
.desktop-card small { display: block; font-size: 13px; color: var(--rr-muted); line-height: 1.55; margin-top: 4px; overflow-wrap: anywhere; }
.appearance-link, .wallpaper-card, .theme-actions, .desktop-row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.appearance-link {
  padding: 12px 16px; text-align: start; background: var(--rr-accent-surface); border: 1px solid var(--rr-accent-border);
  border-radius: var(--rr-radius-l); color: var(--rr-accent-text); font-size: 13px; min-height: 52px;
}
.appearance-link strong { color: var(--rr-heading); }
.appearance-link:hover { border-color: var(--rr-accent-text); }
.appearance-link:focus-visible { outline: 2px solid var(--rr-accent-text); outline-offset: 2px; }
.appearance-stacks { display: inline-flex; padding-left: 6px; }
.appearance-stacks i { margin-left: -6px; width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--rr-surface); }
.appearance-link .v-icon, .wallpaper-card .v-btn { margin-inline-start: auto; }
.wallpaper-card { padding-block: 17px; }
.wallpaper-card .v-btn { border-color: var(--rr-border); }
.wallpaper-icon { display: grid; place-items: center; background: var(--rr-accent-surface); color: var(--rr-accent-text); border-radius: var(--rr-radius-m); width: 36px; height: 36px; }
.wallpaper-card > div { flex: 1 1 200px; }
.wallpaper-card h2 { font-size: 14px; }
.wallpaper-card small { margin-top: 0; }
.theme-actions { margin-bottom: 14px; gap: 6px; }
.theme-actions h2 { margin-inline-end: auto; }
.desktop-preferences { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; align-items: start; }
.layout-preview {
  display: grid;
  grid-template-columns: 26% minmax(0, 1fr);
  margin-block-start: 14px;
  border-radius: var(--rr-radius-m);
  overflow: hidden;
  border: 1px solid var(--rr-border);
  background: var(--rr-surface);
}
.layout-preview--folded { grid-template-columns: 36px minmax(0, 1fr); }
.preview-sidebar { display: grid; padding: 18px 10px; gap: 14px; background: var(--rr-subtle); }
.preview-sidebar i { border-radius: var(--rr-radius-s); background: var(--rr-border); height: 6px; }
.preview-sidebar i:first-child { background: var(--rr-accent); }
.preview-widgets { display: grid; padding: 10px; gap: 6px; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: 2fr 1fr 1fr; }
.preview-widgets i { border: 1px solid var(--rr-border); border-radius: var(--rr-radius-s); }
.preview-widgets i:first-child { grid-column: 1 / -1; background: var(--rr-accent-surface); border-color: var(--rr-accent-border); }
@container (min-width: 700px) {
  .layout-settings:has(.layout-preview) { display: grid; grid-template-columns: minmax(0, 1fr) 32%; column-gap: 24px; }
  .layout-settings h2 { grid-column: 1 / -1; }
  .layout-preview { grid-column: 2; grid-row: 2 / span 3; align-self: center; }
}
.desktop-row { padding-block: 16px; justify-content: space-between; }
.desktop-row:first-child { padding-top: 0; }
.desktop-row:last-child { padding-bottom: 0; }
.desktop-row + .desktop-row { border-top: 1px solid var(--rr-border-soft); }
.desktop-row > div:first-child { flex: 1 1 140px; }
.desktop-row .v-switch { flex: none; }
@container (max-width: 760px) {
  .desktop-preferences { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .desktop-sections, .desktop-overview, .desktop-additional { gap: 14px; }
  .desktop-card { padding: 14px; }
}
@container (max-width: 480px) {
  .appearance-link { gap: 7px; padding: 10px; }
  .appearance-link > span:nth-child(3) { display: none; }
  .theme-actions h2 { width: 100%; }
  .desktop-row { gap: 6px; }
  .desktop-card :deep(.v-btn) { max-width: 100%; min-height: 36px; height: auto; }
  .desktop-card :deep(.v-btn__content) { white-space: normal; overflow-wrap: anywhere; }
}

.custom-theme-dialog {
  border: 1px solid var(--rr-border-soft);
  background: var(--rr-surface) !important;
}

.custom-theme-heading-grid,
.custom-theme-style-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.custom-theme-color-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px 14px;
}

.custom-theme-color-groups {
  border: 1px solid var(--rr-border-soft);
  border-radius: var(--rr-card-radius, 8px);
  overflow: hidden;
}

.custom-theme-color-groups :deep(.v-expansion-panel) {
  background: var(--rr-subtle);
  color: var(--rr-text);
}

.custom-theme-color-field > span,
.custom-theme-field-label {
  display: block;
  margin-bottom: 5px;
  color: var(--rr-muted);
  font-size: 12px;
  font-weight: 800;
}

.custom-theme-color-field > div {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
}

.custom-theme-color-field input[type="color"] {
  width: 44px;
  height: 44px;
  border: 1px solid var(--rr-border);
  border-radius: 8px;
  padding: 3px;
  background: var(--rr-input);
  cursor: pointer;
}

.custom-theme-preview {
  margin-top: 20px;
  border: 1px solid;
  padding: 18px;
}

.custom-theme-preview > div:first-child {
  font-size: 16px;
  font-weight: 900;
}

.custom-theme-preview p {
  margin: 5px 0 14px;
  font-size: 13px;
}

.custom-theme-preview-row {
  display: flex;
  align-items: center;
  gap: 14px;
}

.custom-theme-preview-row span {
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 900;
}

.custom-theme-preview-row i {
  display: block;
  width: 48px;
  height: 26px;
  border-radius: 999px;
}

@media (max-width: 760px) {
  .custom-theme-heading-grid,
  .custom-theme-style-grid,
  .custom-theme-color-grid {
    grid-template-columns: 1fr;
  }
}
</style>

<style scoped>
.text-default-size { flex: 1 1 210px; }
.annotation-previews { display: flex; flex-wrap: wrap; overflow: hidden; border: 1px solid var(--rr-border); border-radius: var(--rr-radius, 8px); }
.annotation-previews span { flex: 1 1 220px; min-width: 0; min-height: 72px; display: grid; place-items: center; isolation: isolate; position: relative; overflow: hidden; font-family: "Microsoft YaHei UI", sans-serif; }
.annotation-previews strong { text-align: center; text-wrap: balance; }
.annotation-previews .busy::before { content: "13:49  ERROR   release / Android   13:50  build / retry   13:51  signing / retry"; position: absolute; inset: 4px; color: inherit; font: 14px/21px monospace; z-index: -1; }
</style>
