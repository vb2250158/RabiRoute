<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, ref, shallowRef, watch } from "vue";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import {
  readProjectPins, visibleProjects, writeProjectPins,
  type NewProject, type ProjectCard, type ProjectCovers, type ProjectFilter,
} from "./workbenchProjectLibrary";

const props = defineProps<{
  projects: readonly ProjectCard[];
  covers: ProjectCovers;
  loaded: boolean;
  busy: boolean;
  error: string;
}>();
const emit = defineEmits<{
  open: [id: string];
  create: [project: NewProject];
  previewError: [id: string];
}>();
const query = defineModel<string>("query", { required: true });
const filter = defineModel<ProjectFilter>("filter", { required: true });
const { t, locale } = useI18n();
const filters = computed(() => [
  { id: "all", label: t("全部项目") },
  { id: "pinned", label: t("已置顶") },
  { id: "preview", label: t("有预览") },
] as const);
const pins = ref(readProjectPins());
const visible = computed(() => visibleProjects(props.projects, query.value, filter.value, pins.value, props.covers));
const dateFormat = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: "medium", timeStyle: "short" }));
function lastUpdate(date: string) {
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) ? dateFormat.value.format(timestamp) : "";
}
function projectSize(project: ProjectCard) {
  const nodes = project.version === 2 && !project.mediaEditor && project.cardCount;
  if (project.cardCount === 1) return nodes ? t("1 个节点") : t("1 张卡片");
  return project.cardCount + " " + (nodes ? t("个节点") : t("张卡片"));
}
function togglePin(id: string) {
  if (!pins.value.delete(id)) pins.value.add(id);
  writeProjectPins(pins.value);
}
function clearFilters() {
  query.value = "";
  filter.value = "all";
}

const active = ref(true);
const topbar = shallowRef<HTMLElement | null>(null);
function activate() {
  active.value = true;
  topbar.value = document.getElementById("page-topbar-controls");
}
onMounted(activate);
onActivated(activate);
onDeactivated(() => {
  active.value = false;
  topbar.value = null;
});

const opening = ref("");
watch(() => props.busy, busy => { if (!busy) opening.value = ""; });
function open(id: string) {
  if (props.busy) return;
  opening.value = id;
  emit("open", id);
}

const dialog = ref(false);
const title = ref("");
const submission = shallowRef<NewProject>();
function startProject() {
  title.value = "";
  submission.value = undefined;
  dialog.value = true;
}
function submitProject() {
  if (props.busy || !active.value || !dialog.value) return;
  // A lost POST response or a failed open can be retried with the same project ID.
  submission.value ??= { id: browserUuid(), title: title.value.trim() || t("未命名项目") };
  emit("create", submission.value);
}
</script>

<template>
  <div class="project-library">
    <div class="project-toolbar">
      <v-text-field class="project-search" :model-value="query" :placeholder="t('搜索项目')" :aria-label="t('搜索项目')"
        prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" clearable hide-details
        @update:model-value="query = $event ?? ''" />
      <div class="project-filters" role="group" :aria-label="t('筛选项目')">
        <button v-for="item in filters" :key="item.id" type="button" :aria-pressed="filter === item.id" @click="filter = item.id">
          {{ item.label }}
        </button>
      </div>
      <Teleport v-if="active" :to="topbar || 'body'" :disabled="!topbar">
        <v-btn class="project-new" color="primary" variant="flat" prepend-icon="mdi-plus" :disabled="busy" @click="startProject">
          {{ t("新建项目") }}
        </v-btn>
      </Teleport>
    </div>

    <div v-if="visible.length" class="project-grid">
      <article v-for="project in visible" :key="project.id" class="project-tile" :class="{ pinned: pins.has(project.id) }" :aria-busy="busy && opening === project.id">
        <div class="project-cover" aria-hidden="true">
          <img v-if="covers.get(project.id)?.kind === 'image'" :src="covers.get(project.id)?.url"
            alt="" loading="lazy" @error="emit('previewError', project.id)" />
          <video v-else-if="covers.get(project.id)?.kind === 'video'" :src="covers.get(project.id)?.url"
            muted playsinline preload="metadata" @error="emit('previewError', project.id)" />
          <svg v-else-if="project.version === 2 && !project.mediaEditor && project.cardCount" viewBox="0 0 400 168"
            preserveAspectRatio="xMidYMid meet" class="project-art project-art--nodes" fill="none">
            <g stroke="currentColor" stroke-width="2">
              <path d="M-8 36H56C113 36 105 84 150 84H211C251 84 240 47 290 47H410M58 127H85C136 127 113 84 155 84M211 84C260 84 239 123 290 123H410" opacity=".5" />
              <g fill="var(--rr-surface)">
                <rect x="23" y="19" width="67" height="34" rx="7" />
                <rect x="23" y="110" width="67" height="34" rx="7" />
                <rect x="277" y="30" width="94" height="34" rx="7" />
                <rect x="277" y="106" width="94" height="34" rx="7" />
              </g>
              <path d="M41 36H71M41 127H71M305 47H345M305 123H345" stroke-linecap="round" stroke-width="5" opacity=".35" />
            </g>
            <rect x="151" y="59" width="85" height="50" rx="10" fill="currentColor" />
            <path d="M187 72L206 84L187 96Z" fill="var(--rr-on-accent-strong)" />
          </svg>
          <svg v-else viewBox="0 0 400 168" preserveAspectRatio="xMidYMid slice" class="project-art" fill="currentColor">
            <circle cx="263" cy="66" r="47" fill="var(--rr-illustration-sun)" opacity=".22" />
            <circle cx="263" cy="66" r="33" fill="var(--rr-illustration-sun)" />
            <path d="M0 80L47 51L119 99L193 48L279 109L357 58L400 89V168H0Z" opacity=".16" />
            <path d="M0 60L92 111L153 74L225 112L302 81L348 95L400 65V168H0Z" opacity=".24" />
            <path d="M0 97Q65 79 163 127H265Q336 114 400 85V168H0Z" opacity=".44" />
            <path d="M0 118Q80 119 155 168H0ZM400 109Q356 140 251 168H400Z" opacity=".7" />
            <path d="M37 37H100Q97 31 86 31Q74 12 60 25Q50 27 50 32Q42 31 37 37ZM294 32H351Q347 27 338 27Q330 11 316 22Q309 21 305 27Q297 27 294 32Z" fill="var(--rr-illustration-cloud)" />
            <path d="M156 132H243M188 139H220M223 146H259M169 151H193" stroke="var(--rr-illustration-cloud)" stroke-width="2" stroke-linecap="round" />
          </svg>
        </div>
        <div class="project-name">
          <h3><button class="project-open" type="button" data-no-i18n :disabled="busy"
            :title="project.title" :aria-label="t('进入项目') + ' ' + project.title" @click="open(project.id)">
            {{ project.title }}
          </button></h3>
          <button class="project-pin" type="button" :aria-pressed="pins.has(project.id)"
            :title="pins.has(project.id) ? t('取消置顶') : t('置顶项目')"
            :aria-label="(pins.has(project.id) ? t('取消置顶') : t('置顶项目')) + ' ' + project.title" @click="togglePin(project.id)">
            <v-icon :icon="pins.has(project.id) ? 'mdi-pin' : 'mdi-pin-outline'" size="18" />
          </button>
        </div>
        <time v-if="lastUpdate(project.updatedAt)" :datetime="project.updatedAt">
          <v-icon icon="mdi-clock-outline" size="14" /> {{ lastUpdate(project.updatedAt) }}
        </time>
        <div class="project-summary">
          <span>{{ projectSize(project) }}</span>
          <span class="project-enter" aria-hidden="true">
            <template v-if="busy && opening === project.id">{{ t("正在打开…") }}</template>
            <template v-else>{{ t("进入项目") }} <v-icon icon="mdi-arrow-right" size="16" /></template>
          </span>
        </div>
      </article>
    </div>
    <div v-else-if="loaded" class="project-empty" role="status">
      <v-icon :icon="projects.length ? 'mdi-magnify' : 'mdi-movie-open-outline'" size="32" />
      <p>{{ projects.length ? t("没有匹配的项目") : t("还没有项目。") }}</p>
      <v-btn v-if="projects.length" color="primary" variant="text" @click="clearFilters">{{ t("清除筛选") }}</v-btn>
      <v-btn v-else color="primary" variant="tonal" :disabled="busy" @click="startProject">{{ t("新建项目") }}</v-btn>
    </div>

    <v-dialog v-if="active" v-model="dialog" max-width="440" :persistent="busy" :aria-label="t('新建项目')">
      <v-card>
        <form @submit.prevent="submitProject">
          <v-card-title>{{ t("新建项目") }}</v-card-title>
          <v-card-text>
            <v-text-field v-model="title" variant="outlined" :label="t('项目名称')" :placeholder="t('未命名项目')"
              maxlength="100" :counter="100" autofocus :readonly="!!submission" />
            <v-alert v-if="submission && error" type="error" variant="tonal" role="alert">{{ error }}</v-alert>
          </v-card-text>
          <v-card-actions>
            <v-btn type="button" variant="text" :disabled="busy" @click="dialog = false">{{ t("取消") }}</v-btn>
            <v-btn type="submit" color="primary" variant="flat" :loading="busy" :disabled="busy">
              {{ submission && error ? t("重试") : t("创建并打开") }}
            </v-btn>
          </v-card-actions>
        </form>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.project-library { container: project-library / inline-size; }
.project-toolbar, .project-filters, .project-name, .project-summary, .project-enter, time { display: flex; align-items: center; }
.project-toolbar { gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
.project-search { flex: 1 1 220px; min-width: 0; max-width: 360px; }
.project-filters { flex-wrap: wrap; gap: 5px; padding: 3px; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-m); background: var(--rr-surface); }
.project-filters button {
  flex: 1 0 auto;
  padding: 0 12px;
  min-height: 36px;
  color: var(--rr-muted);
  font-size: 13px;
  border-radius: var(--rr-radius-s);
}
.project-filters button[aria-pressed="true"] {
  background: var(--rr-accent-surface);
  color: var(--rr-accent-text);
  font-weight: 600;
}
.project-new { margin-inline-start: auto; }
.project-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.project-tile {
  display: flex;
  flex-direction: column;
  min-width: 0;
  position: relative;
  background: var(--rr-surface);
  color: var(--rr-muted);
  padding-bottom: 14px;
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
  font-size: 13px;
}
.project-tile.pinned { border-color:var(--rr-accent-border); }
.project-tile:focus-within { border-color:var(--rr-accent-text); }
.project-cover {
  width: 100%;
  aspect-ratio: 2.24;
  border-start-start-radius: var(--rr-radius-l);
  border-start-end-radius: var(--rr-radius-l);
  border-bottom: 1px solid var(--rr-border-faint);
  overflow: hidden;
  background: var(--rr-subtle);
}
.project-cover > * { display: block; width: 100%; height: 100%; object-fit: contain; object-position: center; }
.project-cover:has(img,video) { background:var(--rr-accent-surface); }
.project-art { color: var(--rr-accent-strong); background: var(--rr-accent-surface); }
.project-art--nodes {
  background: radial-gradient(circle, var(--rr-accent-border) 1px, transparent 1px) center / 16px 16px, var(--rr-accent-surface);
}
.project-name, .project-summary { justify-content: space-between; gap: 8px; }
.project-name, .project-tile time, .project-summary { padding-inline:16px; }
.project-tile time { font-size:12px; margin-top:0; font-variant-numeric:tabular-nums; }
.project-name { margin-top: 13px; }
.project-name h3 { min-width: 0; font-weight: 600; font-size: 16px; color: var(--rr-heading); }
.project-open { display: block; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: start; }
.project-open::after { content: ""; position: absolute; inset: 0; border-radius: var(--rr-radius-l); }
.project-open:disabled { cursor: wait; }
.project-open:focus-visible { outline: none; }
.project-open:focus-visible::after, .project-pin:focus-visible, .project-filters button:focus-visible {
  outline: 2px solid var(--rr-accent-strong);
  outline-offset: 2px;
}
.project-pin {
  position: relative;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: var(--rr-radius-m);
  color: var(--rr-muted);
}
.project-pin[aria-pressed="true"] { color: var(--rr-accent-text); background: var(--rr-accent-surface); }
time, .project-enter { gap: 6px; }
.project-summary { margin-top: auto; padding-top: 17px; flex-wrap: wrap; }
.project-enter { color: var(--rr-accent-text); font-size: 13px; font-weight: 600; }
.project-empty {
  display: grid;
  place-items: center;
  align-content: center;
  min-height: 220px;
  gap: 10px;
  color: var(--rr-muted);
}
@media (hover: hover) {
  .project-filters button:hover, .project-pin:hover { color: var(--rr-accent-text); background: var(--rr-accent-surface); }
  .project-tile:has(.project-open:enabled:hover) { border-color: var(--rr-accent-text); }
}
@media (prefers-reduced-motion: no-preference) {
  .project-tile, .project-pin, .project-filters button, .project-enter .v-icon {
    transition: background-color var(--rr-duration-fast), color var(--rr-duration-fast), border-color var(--rr-duration-fast),
      box-shadow var(--rr-duration-base), transform var(--rr-duration-base) var(--rr-ease-out);
  }
  .project-pin:active, .project-filters button:active { transform: scale(var(--rr-motion-scale)); }
  .project-tile:has(.project-open:enabled:active) { transform: scale(.99); }
  @media (hover: hover) {
    .project-tile:has(.project-open:enabled:hover) .project-enter .v-icon { transform: translateX(3px); }
  }
}
@container project-library (max-width: 960px) {
  .project-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
}
@container project-library (max-width: 620px) {
  .project-grid { grid-template-columns: minmax(0, 1fr); }
  .project-toolbar { gap: 10px; margin-bottom: 14px; }
  .project-search, .project-filters { flex: 1 1 100%; max-width: 100%; }
  .project-filters button { padding: 4px 6px; min-height:42px; }
  .project-name, .project-tile time, .project-summary { padding-inline:13px; }
  .project-summary { padding-top:12px; }
  .project-pin { width:42px; height:42px; }
}
</style>
