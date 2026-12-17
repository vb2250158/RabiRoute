<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import {
  THEME_INDEX, THEME_LIMIT, compareThemeVersion, downloadFile, downloadTheme, marketRows, readThemeIndex, shareUrl,
  themeResourceId, verifyTheme, type ThemeEntry, type ThemeLibrary, type ThemePack, type VerifiedTheme
} from "./market";
import { featured, localTemplates } from "./featured";
import { nativeTheme, sampleImage } from "./visual";
import Icon from "./WorkshopIcon.vue";
import ThemePreview from "./ThemePreview.vue";
import ThemeDesigner from "./ThemeDesigner.vue";
import StartupEditor from "./StartupEditor.vue";
import StartupPreview from "./StartupPreview.vue";
import type { StartupDesign, StartupSettings } from "./market";
import "./workshop.css";

const props = defineProps<{
  library: ThemeLibrary;
  translate?: (text: string) => string;
  embedded?: Record<string, string>;
  standalone?: boolean;
  start?: "browse" | "create";
}>();
const emit = defineEmits<{ close: []; lock: [locked: boolean]; customize: [pack: ThemePack] }>();
const t = (value: string) => props.translate?.(value) ?? value;
const pane = ref<"browse" | "import" | "detail" | "share" | "create" | "startup">("browse");
const startup = shallowRef<StartupSettings>();
const personal = ref<StartupDesign | null>(null);
const previewStartup = ref(false);
const section = ref<"discover" | "installed" | "updates">("discover");
const q = ref("");
const status = ref<"loading" | "online" | "offline">("loading");
const catalog = shallowRef<ThemeEntry[]>(featured);
const installed = shallowRef<ThemeEntry[]>([]);
const current = ref(props.library.current());
const selected = shallowRef<VerifiedTheme>();
const draft = shallowRef<ThemePack | null>(null);
const link = ref("");
const published = ref("");
const root = ref<HTMLElement>();
const body = ref<HTMLElement>();
const busy = ref("");
const message = ref("");
const problem = ref("");
const plain = ref(false);
const confirmRemove = ref(false);
const changed = ref(false);
const leaving = ref<"close" | "back">();
watch(() => !!busy.value || changed.value, locked => emit("lock", locked));
function leave(action: "close" | "back", confirmed = false) {
  if (busy.value) return;
  if (!confirmed && changed.value) { leaving.value = action; return; }
  changed.value = false;
  leaving.value = undefined;
  if (action === "close") emit("close");
  else back();
}
const controller = new AbortController();
let indexController: AbortController | undefined;
let feedback: ReturnType<typeof setTimeout> | undefined;
const title = computed(() => ({ browse: "主题工坊", import: "导入主题", detail: "主题预览", share: "分享主题", create: "制作主题", startup: "启动画面" })[pane.value]);
const rows = computed(() => marketRows(catalog.value, installed.value));
const updates = computed(() => rows.value.filter(item => item.update));
const tabs = computed(() => [
  { key: "discover", label: "发现主题", count: rows.value.length },
  { key: "installed", label: "已安装主题", count: installed.value.length },
  { key: "updates", label: "可更新", count: updates.value.length }
] as const);
const active = (item: ThemeEntry) => themeResourceId(item.sha256) === current.value;
const isInstalled = (item: ThemeEntry) => installed.value.some(row => row.sha256 === item.sha256);
const filtered = computed(() => {
  const list = section.value === "discover" ? rows.value : section.value === "updates" ? updates.value :
    [...installed.value].sort((a, b) => Number(active(b)) - Number(active(a)) || a.themeId.localeCompare(b.themeId)
      || compareThemeVersion(b.version, a.version)).map(entry => ({ entry, installed: true, update: false }));
  return list.filter(({ entry: e }) => [e.name, e.description, e.author, e.themeId, e.version, kind(e), mode(e)]
    .join(" ").toLowerCase().includes(q.value.trim().toLowerCase()));
});
const history = computed(() => installed.value.filter(e => e.themeId === selected.value?.entry.themeId)
  .sort((a, b) => compareThemeVersion(b.version, a.version)));
const sharedLink = computed(() => published.value || (selected.value && shareUrl(selected.value.entry)) || "");
const kind = (entry: ThemeEntry) => t(({ html: "HTML 动效", image: "图片", off: "纯色" })[entry.source]);
const mode = (entry: ThemeEntry) => t(({ dark: "深色", light: "浅色", auto: "跟随系统" })[entry.mode]);
const bytes = (n: number) => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB";
const home = "https://github.com/vb2250158/RabiRoute/tree/main/themes";

function notice(text: string) {
  clearTimeout(feedback);
  message.value = t(text);
  feedback = setTimeout(() => { message.value = ""; }, 4200);
}
function showError(error: unknown) {
  if (controller.signal.aborted) return;
  problem.value = error instanceof TypeError || error instanceof DOMException
    ? t("下载或读取失败，请检查网络和文件后重试。") : t(error instanceof Error ? error.message : String(error));
}
function open(view: typeof pane.value) {
  previewStartup.value = false;
  pane.value = view;
  changed.value = false;
  leaving.value = undefined;
  plain.value = confirmRemove.value = false;
  problem.value = message.value = link.value = published.value = "";
  if (view === "browse") selected.value = undefined;
  void nextTick(() => {
    if (body.value) body.value.scrollTop = 0;
    if (props.standalone) root.value?.scrollIntoView({ block: "nearest" });
    root.value?.querySelector<HTMLElement>(".tw-heading")?.focus({ preventScroll: true });
  });
}
function back() {
  if (busy.value) return;
  if (pane.value === "browse") emit("close");
  else open(pane.value === "share" || (pane.value === "create" && selected.value) ? "detail" : "browse");
}
async function act(task: () => Promise<void>, id = "action") {
  if (busy.value) return;
  busy.value = id;
  problem.value = message.value = "";
  try { await task(); }
  catch (error) { showError(error); }
  finally { busy.value = ""; }
}
defineExpose({ reloadLibrary: () => act(reloadLibrary) });
async function reloadLibrary() {
  installed.value = await props.library.list();
  current.value = props.library.current();
}
function editStartup() {
  return act(async () => {
    const [options, active] = await Promise.all([props.library.startup!(), props.library.draft()]);
    startup.value = options;
    personal.value = options.personal;
    draft.value = active;
    open("startup");
  });
}
function changeStartup(next: StartupDesign | null) {
  personal.value = next;
  changed.value = JSON.stringify(next) !== JSON.stringify(startup.value?.personal);
  leaving.value = undefined;
}
function saveStartup() {
  return act(async () => {
    if (!startup.value || !changed.value) return;
    const result = await props.library.customize!(personal.value, startup.value.revision);
    startup.value = result;
    personal.value = result.personal;
    changed.value = false;
    notice("已保存，下次启动或连接时生效。");
  });
}
async function refresh() {
  indexController?.abort();
  const request = new AbortController();
  indexController = request;
  status.value = "loading";
  try {
    const items = await readThemeIndex(request.signal);
    if (request.signal.aborted) return;
    catalog.value = items;
    status.value = "online";
  } catch { if (!request.signal.aborted) status.value = "offline"; }
}
function offlineCopy(entry: ThemeEntry) {
  return props.embedded?.[entry.sha256] || localTemplates[entry.sha256];
}
async function resolve(entry: ThemeEntry) {
  if (isInstalled(entry)) return props.library.read(entry);
  const bundled = offlineCopy(entry);
  if (bundled && (status.value !== "online" || props.embedded)) return verifyTheme(bundled, entry);
  try { return await downloadTheme(entry, controller.signal); }
  catch (error) {
    if (bundled && !controller.signal.aborted && (error instanceof TypeError || error instanceof DOMException)) return verifyTheme(bundled, entry);
    throw error;
  }
}
async function inspected(file: VerifiedTheme) {
  nativeTheme(file.pack, file.entry.sha256, matchMedia("(prefers-color-scheme: dark)").matches);
  if (file.pack.theme.image) await sampleImage(file.pack.theme.image, file.pack.theme);
  if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
  return file;
}
function preview(entry: ThemeEntry, sharing = false) {
  return act(async () => {
    selected.value = await inspected(await resolve(entry));
    open(sharing ? "share" : "detail");
  }, entry.sha256);
}
function fromLink() {
  return act(async () => {
    const file = await inspected(await downloadTheme(link.value, controller.signal));
    selected.value = file;
    const pinned = link.value.includes("#sha256=");
    open("detail");
    if (!pinned) notice("链接未附校验值，请先核对来源和预览。");
  });
}
function fromFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  return act(async () => {
    if (file.size > THEME_LIMIT) throw new Error("主题包不能超过 12 MB。");
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (parsed?.type === "rabiroute-wallpaper-v1") {
      const item = parsed.theme;
      const builtins: Record<string, string> = { dusk: "rabi.peach-lake", night: "rabi.blue-hour", mist: "rabi.mist", aurora: "rabi.aurora" };
      const base = featured.find(e => e.themeId === builtins[item?.source]);
      const source = base ? (await resolve(base)).pack.theme : undefined;
      draft.value = (await verifyTheme(JSON.stringify({
        type: "rabiroute-theme-v1", name: String(item.name || "我的主题").slice(0, 40),
        author: "Rabi", themeId: "local.theme-" + Date.now(), version: "1.0.0",
        theme: { ...item, ...(source ? { source: source.source, image: source.image, code: source.code } : {}), colors: source?.colors || item.colors?.slice(0, 5) || ["#168486"] }
      }))).pack;
      await inspected(await verifyTheme(JSON.stringify(draft.value)));
      open("create");
      return;
    }
    selected.value = await inspected(await verifyTheme(text));
    open("detail");
  });
}
function install(file: VerifiedTheme | ThemeEntry, detail = false) {
  return act(async () => {
    const record = "pack" in file ? file : await inspected(await resolve(file));
    if (controller.signal.aborted) return;
    await props.library.install(record);
    await reloadLibrary();
    if (!isInstalled(record.entry)) throw new Error("请刷新主题库确认安装结果。");
    if (detail) { selected.value = record; open("detail"); }
    notice("已安装，可以随时应用。");
  }, "pack" in file ? file.entry.sha256 : file.sha256);
}
function apply(entry: ThemeEntry) {
  return act(async () => {
    const file = await inspected(await props.library.read(entry));
    await props.library.apply(file);
    current.value = props.library.current();
    if (!active(entry)) throw new Error("请刷新页面确认当前主题。");
    open("browse");
    section.value = "installed";
    q.value = "";
    notice("主题已应用");
  }, entry.sha256);
}
function remove(entry: ThemeEntry) {
  if (!confirmRemove.value) { confirmRemove.value = true; return; }
  return act(async () => {
    await props.library.remove(entry);
    await reloadLibrary();
    open("browse");
    notice("已移除此版本");
  });
}
function reset() {
  return act(async () => {
    await props.library.reset();
    current.value = props.library.current();
    notice("已恢复系统主题");
  });
}
function create(copy?: ThemePack) {
  return act(async () => {
    draft.value = copy ?? await props.library.draft();
    open("create");
  });
}
async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    notice("已复制");
  } catch { problem.value = t("请选中上方内容，手动复制。"); }
}
function checkPublished() {
  return act(async () => {
    const file = await downloadTheme(link.value, controller.signal);
    if (file.entry.sha256 !== selected.value?.entry.sha256) throw new Error("GitHub 上的文件与导出的主题不同，请检查版本。");
    published.value = shareUrl(file.entry);
    notice("已核对 GitHub 文件");
  });
}
const indexRow = computed(() => selected.value && sharedLink.value ?
  JSON.stringify({ ...selected.value.entry, archive: sharedLink.value.split("#")[0] }, null, 2) : "");
watch(() => props.library.current(), value => { current.value = value; });
onMounted(async () => {
  void refresh();
  try {
    await reloadLibrary();
    if (props.start === "create") await create();
  } catch (e) { showError(e); }
});
onBeforeUnmount(() => { clearTimeout(feedback); controller.abort(); indexController?.abort(); });
</script>

<template>
  <section ref="root" class="rr-workshop" :class="{ 'tw-standalone': standalone, 'tw-startup-pane': pane === 'startup' }" :aria-label="t('主题工坊')" :aria-busy="!!busy">
    <header class="tw-bar">
      <div class="tw-line tw-grow">
        <button v-if="pane !== 'browse'" class="tw-icon" type="button" :aria-label="t('返回')" :disabled="!!busy" @click="leave('back')"><Icon name="back" /></button>
        <h2 tabindex="-1" class="tw-heading">{{ t(title) }}</h2>
        <button v-if="pane === 'browse'" class="tw-icon" type="button" :title="t('刷新主题目录')" :aria-label="t('刷新主题目录')" :class="{ 'tw-spin': status === 'loading' }" @click="refresh(); act(reloadLibrary)"><Icon name="refresh" /></button>
      </div>
      <div v-if="pane === 'browse'" class="tw-line tw-tools">
        <button v-if="library.startup && library.customize" type="button" class="tw-btn" :disabled="!!busy" @click="editStartup"><Icon name="pulse" />{{ t('启动画面') }}</button>
        <button class="tw-btn" :disabled="!!busy" @click="open('import')"><Icon name="download" />{{ t('导入主题') }}</button>
        <button class="tw-btn tw-primary" :disabled="!!busy" @click="create()"><Icon name="plus" />{{ t('制作主题') }}</button>
      </div>
      <button v-if="!standalone" class="tw-icon tw-x" :aria-label="t('关闭')" :disabled="!!busy" @click="leave('close')"><Icon name="close" /></button>
    </header>
    <div v-if="leaving" role="alert" class="tw-alert tw-wrap">
      <span class="tw-grow">{{ t(pane === 'startup' ? '放弃未保存的启动画面修改？' : '放弃未保存的主题修改？') }}</span>
      <button class="tw-btn" @click="leaving = undefined">{{ t('取消') }}</button>
      <button class="tw-btn tw-danger" @click="leave(leaving, true)">{{ t('放弃修改') }}</button>
    </div>
    <div v-else-if="problem" role="alert" class="tw-alert tw-error">{{ problem }}<button class="tw-icon" :aria-label="t('关闭提示')" @click="problem = ''"><Icon name="close" /></button></div>
    <div v-else-if="message" role="status" class="tw-alert tw-toast"><Icon name="check" />{{ message }}</div>
    <div ref="body" class="tw-body">
      <template v-if="pane === 'browse'">
        <div class="tw-filter">
          <div class="tw-tabs">
            <button v-for="tab in tabs" :key="tab.key" :aria-pressed="section === tab.key" @click="section = tab.key; q = ''">
              {{ t(tab.label) }}<small v-if="tab.count">{{ tab.count }}</small>
            </button>
          </div>
          <label class="tw-search"><Icon name="search" /><input v-model="q" type="search" :aria-label="t('搜索主题')" :placeholder="t('搜索主题或作者')"></label>
        </div>
        <div class="tw-source">
          <div v-if="section !== 'installed'" class="tw-line tw-source-status">
            <span class="tw-dot" :class="'tw-' + status"></span>
            <span>{{ t(status === 'online' ? 'GitHub 主题目录' : status === 'loading' ? '正在同步 GitHub 目录' : 'GitHub 暂不可用，显示本地目录') }}</span>
            <a :href="THEME_INDEX" target="_blank" rel="noopener noreferrer" :aria-label="t('打开 GitHub 主题目录')"><Icon name="external" /></a>
          </div>
          <span v-else>{{ t('安装新版本会保留旧版。') }}</span>
          <button v-if="installed.some(active)" class="tw-link" :disabled="!!busy" @click="reset">{{ t('恢复系统主题') }}</button>
        </div>
        <div v-if="filtered.length" class="tw-grid">
          <article v-for="row in filtered" :key="row.entry.sha256" class="tw-card" :class="{ 'tw-current': active(row.entry) }">
            <button class="tw-cover" :aria-label="t('预览') + ' ' + row.entry.name" :disabled="!!busy" @click="preview(row.entry)">
              <ThemePreview :entry="row.entry" :library="row.installed ? library : undefined" :t="t" mini />
              <span v-if="active(row.entry)" class="tw-badge tw-active"><Icon name="check" />{{ t('使用中') }}</span>
              <span v-else class="tw-badge">{{ kind(row.entry) }}</span>
            </button>
            <div class="tw-caption">
              <div class="tw-line">
                <button class="tw-name" :disabled="!!busy" @click="preview(row.entry)">{{ row.entry.name }}</button>
                <div class="tw-colors"><span v-for="(color, i) in row.entry.colors.slice(0, 4)" :key="i" :style="{ background: color }"></span></div>
              </div>
              <div class="tw-meta">{{ row.entry.author }} · v{{ row.entry.version }} · {{ mode(row.entry) }}</div>
              <div class="tw-line tw-actions">
                <button class="tw-link" :disabled="!!busy" @click="preview(row.entry)">{{ t('预览') }}</button>
                <button v-if="row.entry.archive || row.installed" class="tw-icon" :disabled="!!busy" :aria-label="t('分享') + ' ' + row.entry.name" @click="preview(row.entry, true)"><Icon name="share" /></button>
                <span class="tw-grow"></span>
                <span v-if="busy === row.entry.sha256" class="tw-note tw-spin"><Icon name="refresh" />{{ t('处理中') }}</span>
                <button v-else-if="!row.installed" class="tw-btn tw-tonal" :disabled="!!busy" @click="install(row.entry)">
                  <Icon name="download" />{{ t(row.update ? '更新' : '安装') }}
                </button>
                <button v-else-if="!active(row.entry)" class="tw-btn tw-tonal" :disabled="!!busy" @click="apply(row.entry)">{{ t('应用') }}</button>
                <button v-else class="tw-btn" :disabled="!!busy" @click="preview(row.entry)">{{ t('管理') }}</button>
              </div>
            </div>
          </article>
        </div>
        <div v-else class="tw-empty">
          <Icon :name="q ? 'search' : 'layers'" />
          <h3>{{ t(q ? '没有找到匹配的主题' : section === 'updates' ? '没有可用更新' : '还没有安装主题') }}</h3>
          <button class="tw-link" @click="q = ''; section = 'discover'">{{ t('浏览全部主题') }}</button>
        </div>
      </template>
      <div v-if="pane === 'import'" class="tw-form tw-import">
        <h3>{{ t('从 GitHub 安装') }}</h3>
        <p>{{ t('粘贴公开的主题文件链接，核对预览后再安装。') }}</p>
        <form class="tw-inline" @submit.prevent="fromLink">
          <input v-model.trim="link" class="tw-input tw-grow" type="url" placeholder="https://github.com/…/blob/main/theme.json" :aria-label="t('主题链接')" required>
          <button class="tw-btn tw-primary" :disabled="!!busy || !link">{{ t(busy ? '读取中' : '读取并预览') }}</button>
        </form>
        <button class="tw-link" @click="link = shareUrl(featured[2])">{{ t('填入示例链接') }}</button>
        <label class="tw-drop">
          <Icon name="upload" />
          <strong>{{ t('选择本地主题包') }}</strong>
          <span>{{ t('支持主题工坊和旧版外观导出的 JSON 文件，最大 12 MB。') }}</span>
          <input type="file" :disabled="!!busy" accept=".json,application/json" @change="fromFile">
        </label>
      </div>
      <StartupEditor v-else-if="pane === 'startup' && startup" :t="t" :busy="!!busy" :theme="current" :pack="draft"
        :model-value="personal" :inherited="startup.inherited" :dirty="changed" @update:model-value="changeStartup" @save="saveStartup" />
      <ThemeDesigner v-else-if="pane === 'create'" :initial="draft" :t="t" :busy="!!busy" @dirty="changed = true; leaving = undefined" @save="install($event, true)" />
      <div v-else-if="selected && (pane === 'detail' || pane === 'share')" class="tw-split">
        <div class="tw-stage">
          <div v-if="selected.pack.theme.startup" class="tw-segment">
            <button :aria-pressed="!previewStartup" @click="previewStartup = false">{{ t('界面预览') }}</button>
            <button :aria-pressed="previewStartup" @click="previewStartup = true">{{ t('启动画面') }}</button>
          </div>
          <StartupPreview v-if="previewStartup" :t="t" :design="selected.pack.theme.startup" :pack="selected.pack" />
          <div v-else class="tw-big"><ThemePreview :pack="selected.pack" :entry="selected.entry" :t="t" :plain="plain" /></div>
          <div class="tw-line tw-between">
            <div class="tw-colors tw-swatches"><span v-for="(color, i) in selected.entry.colors" :key="i" :title="color" :style="{ background: color }"></span></div>
            <button v-if="!previewStartup" class="tw-link" @click="plain = !plain"><Icon name="eye" />{{ t(plain ? '显示界面' : '只看背景') }}</button>
          </div>
        </div>
        <div class="tw-form">
          <h3>{{ selected.entry.name }}</h3>
          <p>{{ selected.entry.author }} · v{{ selected.entry.version }} · {{ mode(selected.entry) }}</p>
          <template v-if="pane === 'detail'">
            <p v-if="selected.entry.description">{{ selected.entry.description }}</p>
            <div class="tw-facts">
              <div>{{ kind(selected.entry) }} · {{ bytes(selected.entry.bytes) }}</div>
              <a v-if="selected.entry.archive" :href="selected.entry.archive" target="_blank" rel="noopener noreferrer">
                GitHub · {{ selected.entry.archive.split('/').slice(3,5).join('/') }} <Icon name="external" />
              </a>
              <span v-else>{{ t('本地主题包') }}</span>
              <details><summary>SHA-256</summary><code>{{ selected.entry.sha256 }}</code></details>
            </div>
            <div v-if="history.length > 1 || (history.length && !isInstalled(selected.entry))" class="tw-line tw-wrap">
              {{ t('已安装') }}
              <button v-for="item in history" :key="item.sha256" class="tw-btn" :disabled="!!busy" :aria-pressed="item.sha256 === selected.entry.sha256" @click="preview(item)">
                v{{ item.version }} <Icon v-if="active(item)" name="check" />
              </button>
            </div>
            <div class="tw-line tw-wrap">
              <button v-if="!isInstalled(selected.entry)" class="tw-btn tw-primary" :disabled="!!busy" @click="install(selected)">
                <Icon name="download" />{{ t(history.length ? '安装此版本' : '安装主题') }}
              </button>
              <button v-else-if="!active(selected.entry)" class="tw-btn tw-primary" :disabled="!!busy" @click="apply(selected.entry)"><Icon name="check" />{{ t('应用主题') }}</button>
              <button v-else class="tw-btn" :disabled="!!busy" @click="reset">{{ t('恢复系统主题') }}</button>
              <button class="tw-btn" @click="open('share')"><Icon name="share" />{{ t('分享') }}</button>
              <button class="tw-btn" @click="create(selected.pack)"><Icon name="edit" />{{ t('制作副本') }}</button>
            </div>
            <button v-if="standalone" class="tw-link" @click="emit('customize', selected.pack)">{{ t('在外观编辑器中打开') }}</button>
            <div v-if="isInstalled(selected.entry) && !active(selected.entry)" class="tw-line">
              <button class="tw-link tw-danger" :disabled="!!busy" @click="remove(selected.entry)"><Icon name="trash" />{{ t(confirmRemove ? '确认移除此版本' : '移除') }}</button>
              <button v-if="confirmRemove" class="tw-link" @click="confirmRemove = false">{{ t('取消') }}</button>
            </div>
          </template>
          <template v-else>
            <p>{{ t('分享内容') }} · {{ kind(selected.entry) }} · {{ bytes(selected.entry.bytes) }}</p>
            <p>{{ t('请检查原图、图片元数据和 HTML 内容。不会自动上传。') }}</p>
            <button class="tw-btn" @click="downloadFile(selected)"><Icon name="download" />{{ t('导出主题包') }}</button>
            <template v-if="sharedLink">
              <label>{{ t('主题链接') }}<textarea class="tw-input tw-code" rows="3" readonly :value="sharedLink" @focus="($event.target as HTMLTextAreaElement).select()"></textarea></label>
              <button class="tw-btn tw-primary" @click="copyText(sharedLink)"><Icon name="copy" />{{ t('复制分享链接') }}</button>
              <p>{{ t('对方在主题工坊选择「导入主题」，粘贴链接即可预览和安装。') }}</p>
              <details><summary>{{ t('提交到公共目录') }}</summary>
                <textarea class="tw-input tw-code" rows="4" readonly :value="indexRow"></textarea>
                <button class="tw-link" @click="copyText(indexRow)">{{ t('复制目录条目') }}</button>
                <a :href="home" target="_blank" rel="noopener noreferrer">{{ t('查看投稿说明') }} <Icon name="external" /></a>
              </details>
            </template>
            <template v-else>
              <h4>{{ t('通过 GitHub 分享') }}</h4>
              <p>{{ t('把导出的 JSON 原文件上传到自己的公开仓库，再把文件页面的链接粘贴到这里。') }}</p>
              <a href="https://github.com/new" rel="noopener noreferrer" target="_blank">{{ t('新建 GitHub 仓库') }} <Icon name="external" /></a>
              <input v-model.trim="link" type="url" class="tw-input" :aria-label="t('文件链接')" placeholder="https://github.com/…/blob/main/theme.json">
              <button class="tw-btn tw-primary" :disabled="!link || !!busy" @click="checkPublished">{{ t(busy ? '核对中' : '核对并生成分享链接') }}</button>
            </template>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.rr-workshop .tw-source .tw-source-status { flex-wrap: nowrap; }
@container workshop (max-width: 480px) {
  .rr-workshop .tw-tabs button { flex-shrink: 0; }
  .rr-workshop .tw-source { padding-block: 8px; }
}
</style>
