<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, onMounted } from "vue";
import { useTheme } from "vuetify";
import dayArt from "../../../site/media/rabi-day.webp";
import nightArt from "../../../site/media/rabi-nightfall.webp";
import { useI18n } from "../i18n";
import { validateWallpaperCode } from "../../../src/plugins/io.rabiroute.manager.desktop/src/themePackage";
import { wallpaperDocument } from "../../../src/plugins/io.rabiroute.manager.desktop/web/workshop/visual";
import Landscape from "./Landscape.vue";
import type { HomeLayout } from "./homeLayout";

const props = defineProps<{ layout: HomeLayout; preview?: boolean }>();
const emit = defineEmits<{ error: [failed: boolean] }>();
const { t } = useI18n();
const theme = useTheme();
const illustration = computed(() => props.layout.type === "courier"
  ? (theme.global.current.value.dark ? nightArt : dayArt) : "");
const video = ref<HTMLVideoElement>();
const url = ref("");
const failed = ref(false);
const paused = ref(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
const html = computed(() => {
  if (props.layout.type !== "html") return "";
  try {
    return wallpaperDocument({ code: validateWallpaperCode(props.layout.code), source: "html", mode: "auto", colors: [], motion: !paused.value });
  } catch { return ""; }
});
const mediaStyle = computed(() => ({
  objectPosition: props.layout.x + "% " + props.layout.y + "%",
  transformOrigin: props.layout.x + "% " + props.layout.y + "%",
  transform: "scale(" + props.layout.zoom / 100 + ")", filter: "brightness(" + (100 - props.layout.shade) + "%)"
}));
watch([() => props.layout.type, () => props.layout.media, illustration], (_, __, cleanup) => {
  failed.value = false;
  emit("error", false);
  const blob = props.layout.media;
  const object = blob && (props.layout.type === "video" || props.layout.type === "image") ? URL.createObjectURL(blob) : "";
  url.value = object;
  cleanup(() => { if (object) URL.revokeObjectURL(object); });
}, { immediate: true });
function issue() { failed.value = true; emit("error", true); }
function activity() {
  if (paused.value || document.hidden) video.value?.pause();
  else void video.value?.play().catch(() => {});
}
function motionChanged() { paused.value = motion.matches; activity(); }
watch(video, activity);
onMounted(() => {
  document.addEventListener("visibilitychange", activity);
  motion.addEventListener("change", motionChanged);
});
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", activity);
  motion.removeEventListener("change", motionChanged);
});
</script>
<template>
  <div class="home-banner" :class="{ 'hero-courier': illustration && !failed, 'home-custom': !illustration && layout.type !== 'landscape', 'hero-theme': layout.type === 'theme', 'hero-preview': preview }">
    <div class="hero-visual" aria-hidden="true">
      <Landscape v-if="layout.type === 'landscape' || failed" />
      <img v-else-if="illustration" :key="illustration" :src="illustration" alt="" @error="failed = true" />
      <img v-else-if="layout.type === 'image' && url" :src="url" :style="mediaStyle" alt="" @error="issue" />
      <video v-else-if="layout.type === 'video' && url" ref="video" :src="url" muted loop playsinline :autoplay="!paused" :style="mediaStyle" @error="issue" />
      <iframe v-else-if="html" :srcdoc="html" sandbox="" tabindex="-1" referrerpolicy="no-referrer" :title="t('卡片背景')" :style="mediaStyle" />
    </div>
    <slot />
    <button v-if="!failed && (layout.type === 'video' && url || html)" type="button" class="hero-motion" :aria-label="t(paused ? '播放' : '暂停')"
      @click="paused = !paused; activity()"><v-icon :icon="paused ? 'mdi-play' : 'mdi-pause'" size="small" /></button>
  </div>
</template>
