<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { readableInterfaceThemeForeground } from "@shared/interfaceThemeContract";
import { nativeTheme, wallpaperDocument, wallpaperStyle } from "./visual";
import { parseThemeText, type ThemeEntry, type ThemeLibrary, type ThemePack } from "./market";
import { covers, localTemplates } from "./featured";

const props = defineProps<{ entry?: ThemeEntry; library?: ThemeLibrary; pack?: ThemePack; plain?: boolean; mini?: boolean; t: (s: string) => string }>();
const scene = ref<HTMLElement>();
const local = shallowRef<ThemePack>();
let observer: IntersectionObserver | undefined;
let revision = 0;
onMounted(() => {
  const { entry, library } = props;
  if (!library || !entry || !scene.value || covers[entry.sha256] || localTemplates[entry.sha256]) return;
  // The index contains no private artwork. Fetch a local file only while its card is visible.
  observer = new IntersectionObserver(([item]) => {
    const requested = ++revision;
    if (!item.isIntersecting) { local.value = undefined; return; }
    void library.read(entry).then(file => {
      if (revision !== requested) return;
      nativeTheme(file.pack, entry.sha256, matchMedia("(prefers-color-scheme:dark)").matches);
      local.value = file.pack;
    }).catch(() => { /* Retain the palette preview if the local file needs repair. */ });
  });
  observer.observe(scene.value);
});
onBeforeUnmount(() => { revision++; observer?.disconnect(); });
const resolved = computed<ThemePack>(() => {
  if (props.pack) return props.pack;
  if (local.value) return local.value;
  const item = props.entry!;
  const bundled = localTemplates[item.sha256];
  if (bundled) return parseThemeText(bundled);
  const image = covers[item.sha256];
  return { ...item, type: "rabiroute-theme-v1", theme: {
    mode: item.mode, colors: item.colors, source: image ? "image" : "off", image, shade: 0
  } };
});
const design = computed(() => resolved.value.theme);
const colors = computed(() => {
  const p = nativeTheme(resolved.value, props.entry?.sha256 ?? "0".repeat(64), matchMedia("(prefers-color-scheme:dark)").matches);
  const c = p.colors;
  return {
    "--tw-p-surface": c.surface, "--tw-p-glass": p.styles.glassOpacity + "%", "--tw-p-ink": c.heading,
    "--tw-p-mark": c.accentStrong, "--tw-p-button": readableInterfaceThemeForeground(c.accentStrong),
    "--tw-p-muted": c.muted, "--tw-p-border": c.border,
    background: "linear-gradient(128deg," + design.value.colors.concat(c.pageCanvas).join(",") + ")"
  };
});
const html = computed(() => design.value.source === "html" ? wallpaperDocument(design.value, props.mini) : "");
</script>
<template>
  <div ref="scene" class="tw-scene" :class="{ 'tw-mini': mini }" :style="colors" aria-hidden="true">
    <img v-if="design.image && design.scope !== 'color'" :src="design.image" alt="" class="tw-paper" draggable="false" :style="wallpaperStyle(design)">
    <iframe v-else-if="html && design.scope !== 'color'" sandbox="" tabindex="-1" title="Wallpaper" referrerpolicy="no-referrer" :srcdoc="html" class="tw-paper" :style="wallpaperStyle(design)" />
    <div v-if="!plain" class="tw-sample">
      <div class="tw-sample-nav"><i></i><i></i><i></i><i></i></div>
      <div class="tw-sample-body">
        <b>{{ mini ? 'RabiRoute' : t('最近会话') }}</b>
        <span class="tw-sample-title">{{ mini ? '' : t('远程连接测试') }}</span>
        <span class="tw-sample-meta">{{ mini ? '' : 'Codex · RabiRoute' }}</span>
        <span class="tw-sample-reply">{{ mini ? '' : t('继续会话') }}</span>
      </div>
    </div>
  </div>
</template>
<style scoped>
.tw-scene{position:relative;isolation:isolate;width:100%;height:100%;display:grid;place-items:center;overflow:hidden;container-type:inline-size;user-select:none}
.tw-paper{position:absolute;width:100%;height:100%;object-fit:cover;inset:0;border:0;pointer-events:none;z-index:-1}
.tw-sample{display:flex;width:75%;height:68%;max-height:340px;border:1px solid color-mix(in srgb,var(--tw-p-border) 56%,transparent);border-radius:clamp(8px,2.5cqw,18px);overflow:hidden;color:var(--tw-p-ink);background:color-mix(in srgb,var(--tw-p-surface) var(--tw-p-glass),transparent);box-shadow:var(--rr-shadow-raised);backdrop-filter:blur(6px);text-align:left}
.tw-sample-nav{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:min(3.3cqw,22px);width:22%;background:color-mix(in srgb,var(--tw-p-mark) 7%,transparent)}
.tw-sample-nav i{border-radius:1cqw;width:62%;height:1.3cqw;background:var(--tw-p-muted);opacity:.32}
.tw-sample-nav i:first-child{align-self:start;width:3.6cqw;height:3.6cqw;margin-left:18%;background:var(--tw-p-mark);opacity:1}
.tw-sample-nav i:nth-child(2){background:var(--tw-p-mark);opacity:.96}
.tw-sample-body{flex:1;display:flex;flex-direction:column;padding:4cqw;justify-content:center;align-items:flex-start;font-size:clamp(11px,2.8cqw,18px);line-height:1.3;gap:min(1.5cqw,10px)}
.tw-sample-body b{font-size:1.2em;margin-bottom:1cqw;line-height:1.3;color:inherit}
.tw-sample-meta{font-size:.85em;color:var(--tw-p-muted)}
.tw-sample-reply{background:var(--tw-p-mark);color:var(--tw-p-button);margin-top:1cqw;padding:.45em 1em;border-radius:.5em;font-size:.87em}
.tw-mini .tw-sample{width:55%;height:64%;transform:translate(-19%,7%)}
.tw-mini .tw-sample-nav{gap:2.6cqw}
.tw-mini .tw-sample-body{padding:2.7cqw;font-size:clamp(8px,2.9cqw,13px);gap:1.7cqw}
.tw-mini .tw-sample-body b{margin:0}
.tw-mini .tw-sample-title,.tw-mini .tw-sample-meta{width:87%;height:1.3cqw;background:var(--tw-p-muted);opacity:.36;border-radius:2cqw}
.tw-mini .tw-sample-meta{width:61%}
.tw-mini .tw-sample-reply{width:35%;height:3.7cqw;padding:0;border-radius:1cqw}
</style>
