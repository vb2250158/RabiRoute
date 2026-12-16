<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch, shallowRef } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import WidgetFace from "./WidgetFace.vue";
import WidgetEditor from "./WidgetEditor.vue";
import {
  desktopWidgets, downloadWidget, filterWidgets, isBuiltin, kindDetails, newWidget, parseWidgetText, templates,
  widgetIndex, widgetName, WIDGET_LIMIT, type EditorInput, type WidgetBehavior, type WidgetClient,
  type WidgetEntry, type WidgetLibrary, type WidgetListing, type WidgetPack, type WidgetUpdate
} from "./widgetClient";
import "./widgets.css";

const props = defineProps<{ client?: WidgetClient }>();
const service = props.client ?? desktopWidgets;
const { t } = useI18n();
const library = ref<WidgetLibrary>({ widgets: [], revision: "" });
const fetching = ref(false);
const saving = ref(false);
const error = ref("");
const editError = ref("");
const notice = ref<{ text: string; id?: string }>();
const pendingId = ref("");
const editor = shallowRef<EditorInput>();
const mode = ref<"" | "templates" | "import" | "gallery">("");
const file = ref<HTMLInputElement>();
const link = ref("");
const catalog = ref<WidgetListing[]>([]);
const browserError = ref("");
const waiting = ref(false);
const gallerySearch = ref("");
const kind = ref("all");
const query = ref("");
const limit = ref(18);
const justAdded = ref("");
let resetNotice: number;
let controller: AbortController | undefined;
let generation = 0;
const items = computed(() => library.value.widgets);
const filters = computed(() => [
  { id: "all", title: "全部组件", count: items.value.length },
  { id: "enabled", title: "已启用", count: items.value.filter(v => v.enabled).length },
  { id: "pinned", title: "已置顶", count: items.value.filter(v => v.pinned).length },
  { id: "custom", title: "自建与导入", count: items.value.filter(v => !isBuiltin(v.id)).length }
]);
const componentType = ref("");
const displayKey = "rabiroute:widgets:display";
function initialDisplay() {
  try { return localStorage.getItem(displayKey) === "list"; }
  catch { return false; }
}
const compact = ref(initialDisplay());
watch(compact, list => {
  try { localStorage.setItem(displayKey, list ? "list" : "grid"); }
  catch { /* The view preference stays in memory. */ }
});
const types = computed(() => [{ title: t("全部类型"), value: "" }, ...[...new Set(items.value.map(item => item.pack.kind))]
  .map(key => ({ title: t(newWidget(key).name), value: key }))]);
watch(types, available => {
  if (!available.some(item => item.value === componentType.value)) componentType.value = "";
});
const matches = computed(() => filterWidgets(items.value, kind.value, query.value, t)
  .filter(item => !componentType.value || componentType.value === item.pack.kind));
const rows = computed(() => {
  const page = matches.value.slice(0, limit.value);
  // Keep new designs in view without loading every photo in a large library.
  const added = justAdded.value && matches.value.find(row => row.id === justAdded.value);
  if (added && !page.includes(added)) page[page.length - 1] = added;
  return page;
});
const listing = computed(() => catalog.value.filter(row => [row.name, row.author, row.kind, t(newWidget(row.kind).name)].some(s => s.toLowerCase().includes(gallerySearch.value.trim().toLowerCase()))));
const panelTitle = computed(() => mode.value === "import" ? "导入组件" : mode.value === "gallery" ? "发现组件" : "新建组件");
const visiblePhotos = computed(() => compact.value ? [] : rows.value.filter(i => i.pack.kind === "photo" && !i.pack.content.photo));
const busy = computed(() => fetching.value || saving.value || !!editor.value);
const editKey = ref(0);

function say(text: string, id?: string) {
  notice.value = { text, id };
  clearTimeout(resetNotice);
  resetNotice = window.setTimeout(() => { notice.value = undefined; }, 3800);
}
async function load() {
  if (fetching.value || saving.value) return;
  fetching.value = true;
  error.value = "";
  try { library.value = await service.read(); }
  catch (e) { error.value = userFacingError(e); }
  finally { fetching.value = false; }
}
async function hydrate(row: WidgetEntry) {
  if (row.pack.kind !== "photo" || row.pack.content.photo) return;
  const result = await service.photo(row.id);
  if (result.revision !== library.value.revision) throw new Error("组件库已在其他窗口更新，请刷新后重试。");
  row.pack.content.photo = result.photo;
}
// A bounded batch of thumbnails, independent of the number of saved cards.
watch([() => library.value.revision, kind, query, componentType, limit, items, compact], async () => {
  const token = ++generation;
  const queue = [...visiblePhotos.value];
  const worker = async () => {
    while (queue.length && token === generation) {
      try { await hydrate(queue.shift()!); }
      catch (e) { if (token === generation) error.value = userFacingError(e); }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}, { flush: "post" });
watch([kind, query, componentType], () => { limit.value = 18; justAdded.value = ""; }, { flush: "sync" });
async function update(payload: Omit<WidgetUpdate, "previous">) {
  const before = new Map(items.value.map(row => [row.id, row.pack.content.photo]));
  const result = await service.change({ previous: library.value.revision, ...payload });
  for (const row of result.widgets) {
    if (row.pack.kind === "photo") row.pack.content.photo = row.id === payload.id && payload.pack
      ? payload.pack.content.photo : before.get(row.id);
  }
  library.value = result;
  return result.widgets.find(item => !before.has(item.id))?.id;
}
async function quick(row: WidgetEntry, pin = false) {
  if (busy.value) return;
  const control = document.activeElement;
  const pane = control?.matches(":focus-visible") && control.closest(".ws-card") ? control.closest(".ws-library") : null;
  pendingId.value = row.id;
  notice.value = undefined;
  saving.value = true;
  error.value = "";
  try {
    if (pin) await update({ id: row.id, pinned: !row.pinned });
    else if (isBuiltin(row.id)) row.enabled = (await service.behavior(row.id, { enabled: !row.enabled })).enabled;
    else await update({ id: row.id, enabled: !row.enabled });
    const saved = items.value.find(item => item.id === row.id);
    if (saved) {
      const state = pin ? (saved.pinned ? "已置顶" : "取消置顶") : (saved.enabled ? "已启用" : "已关闭");
      say(widgetName(saved.pack, t) + " · " + t(state), row.id);
    }
  } catch (e) { error.value = userFacingError(e); }
  finally {
    saving.value = false;
    pendingId.value = "";
    await nextTick();
    // A pin can reorder the list, and an active filter can remove the row.
    if (pane?.isConnected && control instanceof HTMLElement && document.activeElement === document.body) {
      const target = control.isConnected ? control : pane.querySelector<HTMLElement>('.ws-tabs [aria-pressed="true"]');
      target?.focus();
    }
  }
}
function closeEditor() { editor.value = undefined; editError.value = ""; }
function closeBrowser() {
  controller?.abort();
  mode.value = "";
  browserError.value = link.value = gallerySearch.value = "";
  waiting.value = false;
}
async function edit(pack: WidgetPack, item?: WidgetEntry, imported = false) {
  if (saving.value) return;
  const selected = item ?? (isBuiltin(pack.kind) ? items.value.find(row => row.id === pack.kind) : undefined);
  error.value = editError.value = "";
  saving.value = true;
  try {
    if (selected && !imported) await hydrate(selected);
    const behavior = isBuiltin(pack.kind) ? await service.behavior(pack.kind) : undefined;
    if (behavior && selected) selected.enabled = behavior.enabled;
    if (imported || mode.value) closeBrowser();
    editKey.value++;
    editor.value = { pack, item: selected, behavior, imported };
  } catch (e) {
    if (mode.value) browserError.value = userFacingError(e);
    else error.value = userFacingError(e);
  } finally { saving.value = false; }
}
async function commit(pack: WidgetPack, enabled: boolean, anchor?: number, behavior?: WidgetBehavior) {
  const start = editor.value;
  if (!start || saving.value) return;
  saving.value = true;
  editError.value = "";
  let designSaved = false;
  try {
    const builtin = isBuiltin(pack.kind);
    const addedId = await update({ id: start.item?.id, pack, anchor, ...(!builtin ? { enabled } : {}) });
    designSaved = true;
    if (isBuiltin(pack.kind) && behavior && JSON.stringify(behavior) !== JSON.stringify(start.behavior)) {
      const current = await service.behavior(pack.kind, behavior);
      const row = items.value.find(v => v.id === pack.kind);
      if (row) row.enabled = current.enabled;
    }
    if (!start.item) {
      query.value = "";
      componentType.value = "";
      kind.value = "custom";
      limit.value = 18;
      justAdded.value = addedId ?? "";
    }
    closeEditor();
    say(t(start.item ? "组件已保存" : "已添加到组件库"), start.item?.id ?? addedId);
  } catch (e) {
    editError.value = (designSaved ? t("设计已保存，请重新读取并确认点击行为和开关。") + " " : "") + userFacingError(e);
  } finally { saving.value = false; }
}
async function remove() {
  const id = editor.value?.item?.id;
  if (!id || saving.value || isBuiltin(id)) return;
  saving.value = true;
  try { await update({ id, remove: true }); closeEditor(); say(t("已移除组件")); }
  catch (e) { editError.value = userFacingError(e); }
  finally { saving.value = false; }
}
async function refreshEdit() {
  const id = editor.value?.item?.id;
  await load();
  if (error.value) { editError.value = error.value; return; }
  const item = items.value.find(row => row.id === id);
  closeEditor();
  if (item) await edit(item.pack, item);
}
async function browse(view: "templates" | "import" | "gallery") {
  closeBrowser();
  mode.value = view;
  if (view !== "gallery") return;
  const owner = controller = new AbortController();
  waiting.value = true;
  try {
    const data = await widgetIndex(owner.signal);
    if (!owner.signal.aborted) catalog.value = data;
  } catch (e) { if (!owner.signal.aborted) browserError.value = userFacingError(e); }
  finally { if (!owner.signal.aborted) waiting.value = false; }
}
async function receive(source: File | string | WidgetListing) {
  if (waiting.value) return;
  const owner = controller = new AbortController();
  browserError.value = "";
  waiting.value = true;
  try {
    let pack: WidgetPack;
    if (source instanceof File) {
      if (source.size > WIDGET_LIMIT) throw new Error("组件包不能超过 420 KB。");
      const text = await source.text();
      pack = parseWidgetText(text);
    } else pack = (await downloadWidget(source, owner.signal)).pack;
    if (!owner.signal.aborted) await edit(pack, undefined, true);
  } catch (e) { if (!owner.signal.aborted) browserError.value = userFacingError(e); }
  finally {
    if (file.value) file.value.value = "";
    if (!owner.signal.aborted) waiting.value = false;
  }
}
onMounted(() => { void load(); });
onBeforeUnmount(() => {
  ++generation;
  controller?.abort();
  clearTimeout(resetNotice);
});
</script>

<template>
  <section class="ws-library" data-settings-anchor="widgets" data-label="桌面小组件" data-icon="mdi-widgets-outline">
    <header class="ws-bar">
      <div>
        <h2>{{ t("组件库") }}<v-btn icon="mdi-refresh" :loading="fetching" size="small" variant="text"
          :aria-label="t('刷新')" :disabled="saving" @click="load" /></h2>
        <p class="ws-sub">{{ t("组件默认跟随外观主题，也可以单独设置。") }}</p>
      </div>
      <div class="ws-tools">
        <v-btn variant="text" prepend-icon="mdi-compass-outline" :disabled="busy || !library.revision" @click="browse('gallery')">{{ t("发现组件") }}</v-btn>
        <v-btn variant="outlined" prepend-icon="mdi-tray-arrow-down" :disabled="busy || !library.revision" @click="browse('import')">{{ t("导入") }}</v-btn>
        <v-btn color="primary" prepend-icon="mdi-plus" :disabled="busy || !library.revision" @click="browse('templates')">{{ t("新建组件") }}</v-btn>
      </div>
    </header>
    <div class="ws-filters">
      <div class="ws-tabs">
        <button v-for="filter in filters" :key="filter.id" type="button" :aria-pressed="kind === filter.id" @click="kind = filter.id">
          {{ t(filter.title) }}<small>{{ filter.count }}</small>
        </button>
      </div>
      <div class="ws-find">
        <v-autocomplete :model-value="componentType" :items="types" density="compact" hide-details
          :aria-label="t('组件类型')" :no-data-text="t('没有匹配结果')" @update:model-value="componentType = $event || ''" />
        <v-text-field v-model="query" :placeholder="t('搜索名称、类型或作者')" prepend-inner-icon="mdi-magnify"
          :aria-label="t('搜索组件')" type="search" density="compact" hide-details variant="outlined" />
        <div class="ws-display" role="group" :aria-label="t('显示方式')">
          <button v-for="list in [false, true]" :key="String(list)" type="button" :aria-pressed="compact === list"
            :title="t(list ? '紧凑列表' : '卡片视图')" :aria-label="t(list ? '紧凑列表' : '卡片视图')" @click="compact = list">
            <v-icon :icon="list ? 'mdi-format-list-bulleted' : 'mdi-view-grid-outline'" size="19" />
          </button>
        </div>
      </div>
    </div>
    <v-alert v-if="error" type="error" variant="tonal" role="alert">{{ error }}<v-btn size="small" variant="text" @click="load">{{ t("重试") }}</v-btn></v-alert>
    <div v-if="rows.length" class="ws-grid" :class="{ 'ws-list': compact }">
      <article class="ws-card" v-for="row in rows" :key="row.id" :data-widget-id="row.id"
        :aria-busy="pendingId === row.id" :class="{ 'ws-confirmed': notice?.id === row.id }">
        <button class="ws-demo" type="button" :aria-label="t('编辑组件') + ' ' + widgetName(row.pack, t)" :disabled="busy" @click="edit(row.pack, row)">
          <v-icon v-if="compact" :icon="kindDetails[row.pack.kind].icon" />
          <WidgetFace v-else :pack="row.pack" :paused="!!editor || !!mode" compact />
        </button>
        <v-btn :icon="row.pinned ? 'mdi-pin' : 'mdi-pin-outline'" class="ws-pin" variant="flat" size="x-small"
          :aria-label="t(row.pinned ? '取消置顶' : '置顶组件')" :aria-pressed="row.pinned" :disabled="busy" @click="quick(row, true)" />
        <div class="ws-card-content">
          <div class="ws-inline">
            <h3 :title="widgetName(row.pack, t)" data-no-i18n>{{ widgetName(row.pack, t) }}</h3>
            <v-switch color="primary" density="compact" inset hide-details :model-value="row.enabled" :disabled="busy"
              :aria-label="t('在桌面显示') + ' ' + widgetName(row.pack, t)" @update:model-value="quick(row)" />
          </div>
          <p class="ws-sub">{{ t(kindDetails[row.pack.kind].note) }}</p>
          <div class="ws-inline">
            <small><v-icon :icon="kindDetails[row.pack.kind].icon" /> {{ t(row.pack.style.theme === 'follow' ? '跟随主题' : row.pack.style.theme === 'accent' ? '自选强调色' : '独立配色') }}</small>
            <v-btn color="primary" size="small" variant="text" prepend-icon="mdi-pencil-outline" :disabled="busy" @click="edit(row.pack, row)">{{ t("编辑") }}</v-btn>
          </div>
        </div>
      </article>
    </div>
    <p v-else-if="!fetching && !error" class="ws-empty">
      <v-icon size="32" icon="mdi-widgets-outline" />
      {{ t(query || componentType ? "没有匹配的组件" : kind === "enabled" ? "暂未启用组件" : kind === "pinned" ? "点击组件右上角的图钉，常用组件会出现在这里。" : "从一个模板开始，制作自己的组件。") }}
      <v-btn variant="tonal" color="primary" @click="kind === 'custom' && !query ? browse('templates') : (kind = 'all', query = '', componentType = '')">{{ t(kind === "custom" && !query ? "新建组件" : "查看全部") }}</v-btn>
    </p>
    <v-btn v-if="limit < matches.length" variant="text" block @click="limit += 18">{{ t("加载更多") }}</v-btn>
    <Transition name="rr-fade">
      <div v-if="notice" class="ws-notice" role="status"><v-icon icon="mdi-check-circle-outline" /><span data-no-i18n>{{ notice.text }}</span></div>
    </Transition>
  </section>

  <v-dialog :model-value="!!mode" :aria-label="t(panelTitle)" :max-width="mode === 'import' ? 520 : 750" scrollable @update:model-value="!$event && closeBrowser()">
    <v-card class="ws-browser">
      <div class="ws-bar"><h2>{{ t(panelTitle) }}</h2><v-btn variant="text" icon="mdi-close" size="small" :aria-label="t('关闭')" @click="closeBrowser" /></div>
      <div class="ws-browser-body">
        <div v-if="mode === 'templates'" class="ws-template-grid">
          <button v-for="type in templates" :key="type" type="button" @click="edit(newWidget(type))">
            <v-icon :icon="kindDetails[type].icon" /><strong>{{ t(newWidget(type).name) }}</strong>
            <span>{{ t(kindDetails[type].note) }}</span>
          </button>
        </div>
        <template v-if="mode === 'import'">
          <input ref="file" hidden type="file" accept=".json,application/json" @change="file?.files?.[0] && receive(file.files[0])" />
          <button class="ws-file" type="button" :disabled="waiting" @click="file?.click()">
            <v-icon icon="mdi-file-upload-outline" size="30" /> {{ t("选择本地组件包") }}<small>JSON · 420 KB</small>
          </button>
          <v-text-field v-model="link" :label="t('GitHub 文件链接')" prepend-inner-icon="mdi-github" placeholder="https://github.com/…" hide-details @keyup.enter="link && receive(link)" />
          <v-btn block color="primary" :disabled="!link.trim()" :loading="waiting" @click="receive(link)">{{ t("下载并预览") }}</v-btn>
        </template>
        <template v-if="mode === 'gallery'">
          <div class="ws-inline"><span class="ws-sub"><v-icon icon="mdi-github" /> {{ t("GitHub 组件目录") }}</span>
            <v-btn size="small" variant="text" :loading="waiting" @click="browse('gallery')">{{ t("刷新") }}</v-btn></div>
          <v-text-field v-model="gallerySearch" :label="t('搜索名称、类型或作者')" prepend-inner-icon="mdi-magnify" density="compact" hide-details />
          <div class="ws-template-grid">
            <button v-for="entry in listing" :key="entry.sha256" :disabled="waiting" type="button" @click="receive(entry)">
              <v-icon :icon="kindDetails[entry.kind].icon" /><strong data-no-i18n>{{ entry.name }}</strong>
              <span data-no-i18n>{{ t(newWidget(entry.kind).name) }} · {{ entry.author }} · v{{ entry.version }}</span>
              <small>{{ t("下载并预览") }} <v-icon icon="mdi-chevron-right" /></small>
            </button>
          </div>
          <p v-if="!waiting && !listing.length && !browserError">{{ t("没有匹配的组件") }}</p>
          <v-btn variant="outlined" @click="browse('import')">{{ t("从文件或链接导入") }}</v-btn>
        </template>
        <v-alert v-if="browserError" type="error" variant="tonal" role="alert">{{ browserError }}</v-alert>
      </div>
    </v-card>
  </v-dialog>
  <WidgetEditor v-if="editor" :key="editKey" :input="editor" :busy="saving" :error="editError"
    @save="commit" @remove="remove" @close="closeEditor" @refresh="refreshEdit"
    @copy="edit({ ...$event, name: $event.name.slice(0, 30) + ' · ' + t('副本') })" />
</template>
