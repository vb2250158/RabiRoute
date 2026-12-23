<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';

type Folder = { id: string; name: string };
type Header = { uid: number; subject: string; from: string; to: string; date?: number; dateLabel?: string; unread: boolean };
type Message = Header & { text: string; truncated?: boolean; previewOnly?: boolean };
type Page = { folder: string; uidValidity: number; total: number; items: Header[]; nextBeforeUid?: number; partial?: boolean };

const props = defineProps<{ routeId: string; account: string }>();
const emit = defineEmits<{ close: [] }>();
const { t, locale } = useI18n();
const folders = ref<Folder[]>([]);
const folder = ref('INBOX');
const showSearch = ref(false);
const draft = ref('');
const keyword = ref('');
const page = ref<Page>();
const cursors = ref<number[]>([]);
let requestedCursors: number[] = [];
const selected = ref<Header>();
const message = ref<Message>();
const current = computed(() => message.value ?? selected.value);
const list = ref<HTMLElement>();
const options = computed(() => {
  const items = folders.value.map(({ id, name }) => ({
    value: id, title: id === 'INBOX' && name === 'INBOX' ? t('收件箱') : name || id
  }));
  if (!items.some(item => item.value === 'INBOX')) items.unshift({ value: 'INBOX', title: t('收件箱') });
  return items;
});
const dateFormat = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'short' }));
function formatTime(seconds?: number) {
  if (seconds == null) return '';
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? dateFormat.value.format(date) : '';
}

// Folder discovery may fail or finish after the inbox has already opened.
function mailboxRequest() {
  let pending: AbortController | undefined;
  const state = reactive({ busy: false, error: '' });
  function cancel() {
    pending?.abort();
    state.busy = false;
    state.error = '';
  }
  async function load<T>(body: object, failure: string, accept: (data: T) => void) {
    cancel();
    if (!props.routeId || !props.account) {
      state.error = t('请先登录邮箱。');
      return;
    }
    pending = new AbortController();
    const { signal } = pending;
    state.busy = true;
    try {
      const response = await fetch('/api/message/email/mailbox', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ routeId: props.routeId, account: props.account, ...body })
      });
      const result = await response.json();
      if (signal.aborted) return;
      if (!response.ok || result.code !== 0 || !result.data) {
        state.error = result.message || failure;
        return;
      }
      accept(result.data);
    } catch {
      if (!signal.aborted) state.error = failure;
    } finally {
      if (!signal.aborted) state.busy = false;
    }
  }
  return { state, load, cancel };
}
const directory = mailboxRequest();
const content = mailboxRequest();

function loadFolders() {
  void directory.load<{ folders: Folder[] }>({ action: 'folders' }, t('无法加载文件夹'), result => {
    folders.value = result.folders;
  });
}
function loadPage(trail: number[] = []) {
  // Keep the current page on screen until its replacement succeeds.
  requestedCursors = trail;
  const beforeUid = trail.at(-1);
  const uidValidity = beforeUid == null ? undefined : page.value?.uidValidity;
  const mode = keyword.value ? { action: 'search', q: keyword.value } : { action: 'list' };
  void content.load<Page>({ ...mode, folder: folder.value, beforeUid, uidValidity, limit: 20 },
    t('无法加载邮件列表'), result => {
      if (result.folder !== folder.value || (uidValidity != null && uidValidity !== result.uidValidity)) {
        content.state.error = t('文件夹已更改，请刷新邮件列表。');
        return;
      }
      page.value = result;
      cursors.value = trail;
      if (list.value) list.value.scrollTop = 0;
    });
}
function submitSearch() {
  const term = draft.value.trim();
  if (term !== keyword.value) {
    page.value = undefined;
    cursors.value = [];
    keyword.value = term;
  }
  loadPage();
}
function toggleSearch() {
  showSearch.value = !showSearch.value;
  if (!showSearch.value) {
    draft.value = '';
    if (keyword.value) submitSearch();
  }
}
function nextPage() {
  if (page.value?.nextBeforeUid) loadPage([...cursors.value, page.value.nextBeforeUid]);
}
function chooseFolder(id: string | null) {
  if (!id || id === folder.value) return;
  folder.value = id;
  page.value = undefined;
  cursors.value = [];
  loadPage();
}
function refresh() {
  loadFolders();
  loadPage();
}
function read(item: Header) {
  if (!page.value) return;
  selected.value = item;
  const { folder, uidValidity } = page.value;
  void content.load<{ folder: string; uidValidity: number; message: Message }>(
    { action: 'read', folder, uidValidity, uid: item.uid }, t('无法加载邮件正文'), result => {
      if (result.folder !== folder || result.uidValidity !== uidValidity || result.message.uid !== item.uid) {
        content.state.error = t('文件夹已更改，请刷新邮件列表。');
        return;
      }
      message.value = result.message;
    });
}
function back() {
  content.cancel();
  if (!selected.value) {
    directory.cancel();
    emit('close');
    return;
  }
  selected.value = undefined;
  message.value = undefined;
}
watch([() => props.routeId, () => props.account], (_, __, cleanup) => {
  cleanup(() => { directory.cancel(); content.cancel(); });
  selected.value = undefined;
  message.value = undefined;
  page.value = undefined;
  cursors.value = [];
  folders.value = [];
  showSearch.value = false;
  draft.value = keyword.value = '';
  folder.value = 'INBOX';
  refresh();
}, { immediate: true });
</script>

<template>
  <section class="mailbox" data-no-i18n :aria-label="account">
    <div class="d-flex align-center ga-2">
      <v-btn icon="mdi-arrow-left" variant="text" size="small" :title="t(current ? '返回邮件列表' : '返回邮箱账号')"
        :aria-label="t(current ? '返回邮件列表' : '返回邮箱账号')" @click="back" />
      <strong v-if="current" class="text-truncate text-body-2" :title="account">{{ account }}</strong>
      <template v-else>
        <v-autocomplete class="folder" :model-value="folder" :items="options" :label="t('邮件文件夹')"
          density="compact" hide-details :loading="directory.state.busy" :no-data-text="t('没有匹配的文件夹')"
          @update:model-value="chooseFolder" />
        <v-btn :icon="showSearch ? 'mdi-close' : 'mdi-magnify'" variant="text" size="small"
          :title="t(showSearch ? '退出搜索' : '搜索此文件夹')" :aria-label="t(showSearch ? '退出搜索' : '搜索此文件夹')"
          :aria-expanded="showSearch" @click="toggleSearch" />
        <v-btn v-if="!showSearch" icon="mdi-refresh" variant="text" size="small" :title="t('刷新邮件')" :aria-label="t('刷新邮件')"
          :disabled="content.state.busy" @click="refresh" />
      </template>
    </div>
    <form v-if="!current && showSearch" class="d-flex align-center ga-2" role="search" @submit.prevent="submitSearch">
      <v-text-field v-model="draft" :label="t('搜索此文件夹')" density="compact" hide-details autofocus
        maxlength="256" autocomplete="off" @keydown.esc.prevent="toggleSearch" />
      <v-btn type="submit" variant="tonal" color="primary" :disabled="!draft.trim() || content.state.busy">
        {{ t('搜索') }}
      </v-btn>
    </form>
    <span v-if="!current && page?.partial" class="text-caption" role="status">{{ t('部分正文未能完整搜索') }}</span>
    <div v-if="!current && directory.state.error && directory.state.error !== content.state.error"
      class="notice text-caption" role="alert">
      <span>{{ directory.state.error }}</span>
      <v-btn size="small" variant="text" @click="loadFolders">{{ t('重试') }}</v-btn>
    </div>
    <div v-if="content.state.error" class="notice text-body-2" role="alert">
      <span>{{ content.state.error }}</span>
      <v-btn size="small" variant="text" @click="selected ? read(selected) : loadPage(requestedCursors)">{{ t('重试') }}</v-btn>
    </div>
    <v-progress-linear v-if="content.state.busy" indeterminate color="primary" :aria-label="t(current ? '邮件正文' : '邮件列表')" />

    <article v-if="current" class="reader text-body-2" :aria-label="t('邮件正文')" tabindex="0">
      <h4 class="text-subtitle-1 font-weight-bold" dir="auto">{{ current.subject || t('无主题') }}</h4>
      <dl class="metadata text-caption">
        <dt>{{ t('发件人') }}</dt><dd dir="auto">{{ current.from || t('未知发件人') }}</dd>
        <template v-if="current.to">
          <dt>{{ t('收件人') }}</dt><dd dir="auto">{{ current.to }}</dd>
        </template>
        <template v-if="current.dateLabel || formatTime(current.date)">
          <dt>{{ t('时间') }}</dt><dd>{{ current.dateLabel || formatTime(current.date) }}</dd>
        </template>
      </dl>
      <template v-if="message">
        <p v-if="message.previewOnly" class="text-caption text-medium-emphasis mb-2">{{ t('网页摘要，全文可在 QQ 邮箱窗口查看。') }}</p>
        <p class="body" dir="auto">{{ message.text || t(message.previewOnly ? '没有可显示的摘要' : '没有可显示的正文') }}</p>
        <p v-if="!message.previewOnly && message.truncated" class="text-caption text-medium-emphasis mt-3">{{ t('仅显示部分正文，请在邮箱中查看全文。') }}</p>
      </template>
    </article>
    <div v-show="!current" ref="list" class="messages" :aria-label="t('邮件列表')">
      <button v-for="item in page?.items" :key="item.uid" type="button" class="message" @click="read(item)">
        <span class="marker">
          <v-icon v-if="item.unread" icon="mdi-circle" size="8" role="img" aria-hidden="false" :aria-label="t('未读')" />
        </span>
        <span class="text-truncate text-body-2" :class="{ 'font-weight-bold': item.unread }" dir="auto">{{ item.subject || t('无主题') }}</span>
        <span class="sender text-truncate text-caption" dir="auto">{{ item.from || t('未知发件人') }}</span>
        <time class="text-caption">{{ item.dateLabel || formatTime(item.date) }}</time>
      </button>
      <div v-if="page && !page.items.length" class="empty text-body-2" role="status">
        <v-icon icon="mdi-email-outline" size="32" />
        <span>{{ t(page.total ? '本页暂无邮件' : keyword ? '没有匹配的邮件' : '此文件夹暂无邮件') }}</span>
      </div>
    </div>
    <footer v-if="!current && page" class="d-flex align-center justify-space-between ga-1">
      <v-btn icon="mdi-chevron-left" variant="text" size="small" :title="t('上一页')" :aria-label="t('上一页')"
        :disabled="!cursors.length || content.state.busy" @click="loadPage(cursors.slice(0, -1))" />
      <span class="text-caption text-center" role="status">{{ t('第 {page} 页 · 共 {total} 封')
        .replace('{page}', String(cursors.length + 1)).replace('{total}', page.total.toLocaleString(locale)) }}</span>
      <v-btn icon="mdi-chevron-right" variant="text" size="small" :title="t('下一页')" :aria-label="t('下一页')"
        :disabled="!page.nextBeforeUid || content.state.busy" @click="nextPage" />
    </footer>
  </section>
</template>

<style scoped>
.mailbox { display: flex; flex-direction: column; gap: 8px; width: 100%; min-width: 0; height: clamp(220px, 100dvh - 212px, 384px); color: var(--rr-text); }
.folder { min-width: 0; }
.notice { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--rr-error-text); overflow-wrap: anywhere; }
.notice span { max-height: 5em; overflow: auto; }
.reader, .messages { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; border-block: thin solid var(--rr-border); }
.message {
  display: grid; grid-template-columns: 10px minmax(0, 1fr) auto; column-gap: 6px; align-items: center;
  width: 100%; padding: 9px 4px; text-align: start; color: inherit;
}
.message + .message { border-top: thin solid var(--rr-border-soft); }
.message:hover, .message:focus-visible { background: var(--rr-accent-surface); }
.message:focus-visible { outline: 2px solid var(--rr-accent-strong); outline-offset: -2px; }
.marker { display: flex; color: var(--rr-accent-text); }
.marker + span { grid-column: 2 / -1; }
.sender { grid-column: 2; }
.sender, time, .metadata, .empty, footer { color: var(--rr-muted); }
.empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; height: 100%; }
.reader { padding: 10px 4px; user-select: text; overflow-wrap: anywhere; }
.metadata { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 10px; margin: 8px 0 12px; padding-bottom: 12px; border-bottom: thin solid var(--rr-border); }
.metadata dd { margin: 0; }
.body { white-space: pre-wrap; }
</style>
