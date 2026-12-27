<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { useI18n } from "../i18n";
import { userFacingError } from "../userFacingError";
import { lastVisibleBlock, resetHomeSection, saveHome, starterCode, validateMedia, type HeroKind, type HomeBlock, type HomeLayout } from "./homeLayout";
import { useWorkspace } from "./directory";
import { followMove } from "./sortFeedback";
import HomeBanner from "./HomeBanner.vue";

const props = defineProps<{ layout: HomeLayout; start: "card" | "modules"; lastTitle?: string }>();
const emit = defineEmits<{ close: []; save: [layout: HomeLayout] }>();
const { t } = useI18n();
const { links } = useWorkspace();
const tab = ref(props.start);
const draft = ref<HomeLayout>({ ...props.layout, order: [...props.layout.order], hidden: [...props.layout.hidden] });
const media = shallowRef<Partial<Record<HeroKind, Blob>>>({ [draft.value.type]: draft.value.media });
const issues = ref("");
const failed = ref(false);
const busy = ref(false);
const picker = ref<HTMLInputElement>();
const modes: { id: HeroKind; title: string; icon: string }[] = [
  { id: "courier", title: "星海投递员", icon: "mdi-email-fast-outline" },
  { id: "landscape", title: "山湖", icon: "mdi-image-filter-hdr" }, { id: "theme", title: "跟随主题", icon: "mdi-palette-outline" },
  { id: "image", title: "图片或动图", icon: "mdi-image-outline" }, { id: "video", title: "视频", icon: "mdi-video-outline" },
  { id: "html", title: "HTML", icon: "mdi-code-tags" }
];
const blocks: Record<HomeBlock, string> = { banner: "焦点卡片", recent: "最近会话", pending: "待处理", devices: "我的设备" };
const actions = computed(() => [{ title: t("继续上次会话"), value: "" }, ...[...links.value.values()]
  .filter(item => item.routeId !== "home").map(item => ({ title: item.title, value: item.routeId }))]);
function mode(type: HeroKind) {
  issues.value = "";
  draft.value.type = type;
  draft.value.media = media.value[type];
  if (type === "html" && !draft.value.code) draft.value.code = starterCode;
}
function changeFile() {
  const file = picker.value?.files?.[0];
  if (!file) return;
  try {
    validateMedia(file, draft.value.type);
    media.value[draft.value.type] = file;
    draft.value.media = file;
    issues.value = "";
  } catch (e) { issues.value = userFacingError(e); }
  finally { if (picker.value) picker.value.value = ""; }
}
function step(idx: number, diff: number, event: MouseEvent) {
  const order = draft.value.order;
  order.splice(idx + diff, 0, ...order.splice(idx, 1));
  followMove(event, order[idx + diff]);
}
function resetSection() {
  draft.value = resetHomeSection(draft.value, tab.value);
  if (tab.value === "card") {
    media.value = {};
    failed.value = false;
  }
  issues.value = "";
}
function toggle(id: HomeBlock) {
  if (lastVisibleBlock(draft.value, id)) return;
  const off = draft.value.hidden;
  draft.value.hidden = off.includes(id) ? off.filter(v => v !== id) : [...off, id];
}
async function save() {
  if (busy.value || failed.value) return;
  busy.value = true;
  try { emit("save", await saveHome(draft.value)); }
  catch (e) { issues.value = userFacingError(e); }
  finally { busy.value = false; }
}
</script>
<template>
  <v-dialog :model-value="true" :aria-label="t('自定义首页')" max-width="780" scrollable :persistent="busy" @update:model-value="!$event && emit('close')">
    <v-card class="workspace-dialog" :aria-busy="busy">
      <header class="workspace-dialog-head">
        <h2>{{ t("自定义首页") }}</h2><v-spacer />
        <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭')" :disabled="busy" @click="emit('close')" />
      </header>
      <v-tabs v-model="tab" class="home-editor-tabs" color="primary">
        <v-tab value="card">{{ t("焦点卡片") }}</v-tab><v-tab value="modules">{{ t("首页模块") }}</v-tab>
      </v-tabs>
      <div class="workspace-dialog-scroll home-editor" :inert="busy">
        <template v-if="tab === 'card'">
          <HomeBanner :layout="draft" preview @error="failed = $event">
            <div class="hero-caption"><span>{{ draft.caption || t("最近会话") }}</span>
              <h2 data-no-i18n>{{ draft.headline || lastTitle || t("开始新的会话") }}</h2>
              <span class="hero-action">{{ actions.find(item => item.value === draft.action)?.title || t("继续会话") }} <v-icon icon="mdi-arrow-right" size="small" /></span>
            </div>
          </HomeBanner>
          <div class="hero-choices">
            <button type="button" v-for="choice in modes" :key="choice.id" :aria-pressed="draft.type === choice.id" @click="mode(choice.id)">
              <v-icon :icon="choice.icon" />{{ t(choice.title) }}
            </button>
          </div>
          <template v-if="draft.type === 'image' || draft.type === 'video'">
            <input ref="picker" type="file" hidden :accept="draft.type === 'image' ? 'image/jpeg,image/png,image/webp,image/gif,image/avif' : 'video/mp4,video/webm,video/ogg'" @change="changeFile" />
            <div class="hero-file">
              <v-btn variant="outlined" prepend-icon="mdi-folder-open-outline" @click="picker?.click()">{{ t("选择文件") }}</v-btn>
              <small>{{ draft.type === "image" ? "JPEG · PNG · GIF · WebP · AVIF / 16 MB" : "MP4 · WebM · Ogg / 64 MB" }}</small>
            </div>
          </template>
          <template v-if="draft.type === 'html'">
            <v-textarea v-model="draft.code" label="HTML / CSS" rows="4" hide-details spellcheck="false" />
            <small>{{ t("支持静态 HTML 和 CSS 动画，最多 96 KB。脚本和外部资源不会加载。") }}</small>
          </template>
          <div class="hero-ranges" v-if="['image', 'video', 'html'].includes(draft.type)">
            <label>{{ t("水平位置") }} <input type="range" v-model.number="draft.x" /></label>
            <label>{{ t("垂直位置") }} <input type="range" v-model.number="draft.y" /></label>
            <label>{{ t("缩放") }} <input type="range" min="100" max="240" v-model.number="draft.zoom" /></label>
            <label>{{ t("压暗") }} <input type="range" max="80" v-model.number="draft.shade" /></label>
          </div>
          <v-text-field v-model="draft.headline" maxlength="70" :label="t('标题（留空显示会话名）')" hide-details density="comfortable" />
          <v-text-field v-model="draft.caption" maxlength="120" :label="t('说明（可选）')" hide-details density="comfortable" />
          <v-autocomplete v-model="draft.action" :label="t('点击卡片时')" :items="actions" hide-details density="comfortable" />
        </template>
        <template v-else>
          <p>{{ t("调整阅读顺序或隐藏模块。宽屏下，待处理和设备显示在右侧。") }}</p>
          <TransitionGroup name="rr-list">
            <div class="menu-item" v-for="(block, i) in draft.order" :key="block" :data-sort-id="block" :class="{ muted: draft.hidden.includes(block) }">
              <span>{{ t(blocks[block]) }}</span>
              <v-btn icon="mdi-arrow-up" data-move="up" size="small" variant="text" :disabled="i === 0" :aria-label="t('上移') + t(blocks[block])" @click="step(i, -1, $event)" />
              <v-btn icon="mdi-arrow-down" data-move="down" size="small" variant="text" :disabled="i === draft.order.length-1" :aria-label="t('下移') + t(blocks[block])" @click="step(i, 1, $event)" />
              <v-switch :aria-label="t(blocks[block])" :model-value="!draft.hidden.includes(block)"
                :disabled="lastVisibleBlock(draft, block)" hide-details inset color="primary" @update:model-value="toggle(block)" />
            </div>
          </TransitionGroup>
        </template>
        <small>{{ t("首页布局和媒体只保存在当前浏览器。") }}</small>
      </div>
      <v-alert v-if="failed || issues" class="home-editor-error" type="error" variant="tonal" density="compact">{{ failed ? t("文件无法播放，请选择其他格式。") : issues }}</v-alert>
      <footer class="workspace-dialog-head">
        <v-btn variant="text" :disabled="busy" @click="resetSection">{{ tab === "card" ? t("重置卡片") : t("重置布局") }}</v-btn>
        <v-spacer /><v-btn variant="text" :disabled="busy" @click="emit('close')">{{ t("取消") }}</v-btn>
        <v-btn color="primary" :loading="busy" :disabled="failed" @click="save">{{ t("保存更改") }}</v-btn>
      </footer>
    </v-card>
  </v-dialog>
</template>
