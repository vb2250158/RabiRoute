<script setup lang="ts">
import ChatRow from '../../../../../ribiwebgui/src/components/ChatRow.vue';
import ChatContent from '../../../../../ribiwebgui/src/components/ChatContent.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute } from "vue-router";
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import { groupAdjacentMessages, sameMessageGroupTime } from "../../../../../ribiwebgui/src/historyConversationPresentation";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { copyTextToClipboard } from "../../../../../ribiwebgui/src/clipboard";
import { notify } from "../../../../../ribiwebgui/src/components/ui/toast";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { roleMessageHistoryPath } from "../../../../../ribiwebgui/src/roleScopedNavigation";
import PersonaChatHistory from "../../../io.rabiroute.manager.persona/web/components/PersonaChatHistory.vue";
import ChatMessageBody from "../../../io.rabiroute.manager.persona/web/components/ChatMessageBody.vue";
import SessionProgressGroup from "../../../io.rabiroute.manager.persona/web/components/SessionProgressGroup.vue";
import { useRoleChatProgress, type RoleProgressSource } from "./roleChatProgress";
import { providePersonaService } from "../../../io.rabiroute.manager.persona/web/persona/personaServiceClient";
import type { RoleChatRow } from "../../../../roleChatLedger";
import { formatRoleChatTime } from "./roleChatPreview";
import RrSkeleton from "../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue";

const props = defineProps<{ roleId: string; source: string; title: string; avatarUrl?: string }>();
const { t } = useI18n();
const service = providePersonaService(props.source);
const archiveLocation = { path: roleMessageHistoryPath(props.roleId), query: props.source ? { source: props.source } : {} };
// A link from the role overview can open the recorded history directly.
const route = useRoute();
const tab = ref<"chat" | "archive">(route.query.tab === "archive" ? "archive" : "chat");
const archiveVisited = ref(tab.value === "archive");
const archiveActive = ref(false);
const archiveVersion = ref(0);
const panel = ref<HTMLElement>();
let archiveStream: EventSource | undefined;
const path = `/api/roles/${encodeURIComponent(props.roleId)}/role-chat`;
const messages = shallowRef<RoleChatRow[]>([]);
const progress = useRoleChatProgress(messages, service.fetch, async signal =>
  (await api<{ progressSource?: RoleProgressSource | null }>("?progressSource=true", { signal })).progressSource ?? null);
const { enabled: showProgress, rows: displayRows, older: earlierProgress, status: progressStatus } = progress;
const grouping = computed(() => groupAdjacentMessages(displayRows.value, row => row.id, (a, b) =>
  !a.progress && !b.progress && a.direction === b.direction && sameMessageGroupTime(a.time / 1000, b.time / 1000)));
const viewport = ref<HTMLDivElement>();
const messageList = ref<HTMLDivElement>();
const expanded = ref(new Set<string>());
let followEnd = true;
let layout: ResizeObserver | undefined;
const filePicker = ref<HTMLInputElement>();
const draft = ref("");
const files = shallowRef<File[]>([]);
const older = ref(false);
const loading = ref(true);
const loadingOlder = ref(false);
const sending = ref(false);
const loadError = ref("");
const sendError = ref("");
const latestCursor = computed(() => messages.value.at(-1)?.cursor);
let stream: EventSource | undefined;
let read: AbortController | undefined;
let readOlder: AbortController | undefined;
let requested = false;
let disposed = false;
let visibility: IntersectionObserver | undefined;
let visible = false;

async function api<T>(suffix = "", init?: RequestInit): Promise<T> {
  const result = await service.fetch(path + suffix, init);
  const payload = await result.json() as { code: number; data: T; message?: string };
  if (!result.ok || payload.code !== 0) throw new Error(payload.message || `HTTP ${result.status}`);
  return payload.data;
}

type Page = { messages: RoleChatRow[]; hasMore: boolean };

function merge(rows: RoleChatRow[]) {
  if (!rows.length) return;
  const unique = new Map(messages.value.map(row => [row.cursor, row]));
  for (const row of rows) unique.set(row.cursor, row);
  messages.value = [...unique.values()].sort((left, right) => left.cursor - right.cursor);
}

function nearEnd() {
  const el = viewport.value;
  return !el || el.scrollHeight - el.clientHeight - el.scrollTop < 80;
}

function followLatest() {
  const el = viewport.value;
  if (followEnd && el?.clientHeight) el.scrollTop = el.scrollHeight;
}

// An update can appear above an older answer without moving the text being read.
watch(displayRows, () => {
  const pane = viewport.value, list = messageList.value;
  if (!pane || !list || !pane.clientHeight || loadingOlder.value) return;
  if (followEnd) { void nextTick(followLatest); return; }
  const top = pane.getBoundingClientRect().top;
  const bodies = list.querySelectorAll<HTMLElement>(".role-chat-body");
  let low = 0, high = bodies.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (bodies[mid]!.getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  const body = bodies[low];
  if (!body) return;
  const before = body.getBoundingClientRect().top;
  void nextTick(() => { if (body.isConnected) pane.scrollTop += body.getBoundingClientRect().top - before; });
});

function toggleBody(id: string) {
  if (expanded.value.delete(id)) return;
  // Keep the start of the newly revealed text in view, even on the last row.
  followEnd = false;
  expanded.value.add(id);
}

async function copyMessage(text: string) {
  try {
    await copyTextToClipboard(text);
    notify(t("已复制"));
  } catch {
    notify(t("当前浏览器不允许自动复制，请手动选择文本复制。"), "warning");
  }
}

async function sync() {
  if (read || !stream || disposed) return;
  const request = new AbortController();
  read = request;
  try {
    do {
      requested = false;
      const cursor = latestCursor.value;
      const page = await api<Page>(cursor === undefined ? "" : `?after=${cursor}`, { signal: request.signal });
      if (request.signal.aborted) return;
      followEnd = nearEnd();
      merge(page.messages);
      if (page.messages.length) progress.changed();
      if (cursor === undefined) older.value = page.hasMore;
      else if (page.hasMore) requested = true;
      loadError.value = "";
      loading.value = false;
      await nextTick();
      followLatest();
    } while (requested && !request.signal.aborted);
  } catch (error) {
    if (!request.signal.aborted) {
      loadError.value = error instanceof Error ? error.message : String(error);
      loading.value = false;
    }
  } finally {
    if (read === request) read = undefined;
  }
}

function syncArchiveSubscription(active: boolean) {
  archiveActive.value = active;
  // Remote role history uses the existing finite Manager read. A foreground
  // return refreshes that view through PersonaChatHistory's active prop.
  if (!active || props.source) {
    archiveStream?.close();
    archiveStream = undefined;
    return;
  }
  if (archiveStream) return;
  const subscription = service.events("/api/events");
  archiveStream = subscription;
  let ready = false;
  subscription.addEventListener("ready", () => {
    if (archiveStream !== subscription) return;
    if (ready) archiveVersion.value += 1;
    ready = true;
  });
  subscription.addEventListener("persona_chat_history_changed", event => {
    if (archiveStream !== subscription) return;
    try {
      if (JSON.parse((event as MessageEvent<string>).data)?.roleId === props.roleId) archiveVersion.value += 1;
    } catch { /* Invalid event data does not refresh a role. */ }
  });
}

function onActiveChange() {
  const active = visible && !document.hidden && document.hasFocus();
  progress.setActive(active && tab.value === "chat");
  syncArchiveSubscription(active && tab.value === "archive");
  if (!active || tab.value !== "chat") {
    stream?.close();
    stream = undefined;
    read?.abort();
    read = undefined;
    readOlder?.abort();
    return;
  }
  if (stream) return;
  const subscription = service.events("/api/events");
  stream = subscription;
  function refresh() {
    if (stream !== subscription) return;
    requested = true;
    void sync();
  }
  subscription.addEventListener("ready", refresh);
  subscription.addEventListener("role_chat_changed", event => {
    try {
      const change = JSON.parse((event as MessageEvent).data) as { roleId?: string; cursor?: number };
      if (change.roleId === props.roleId && (change.cursor ?? 0) > (latestCursor.value ?? 0)) refresh();
    } catch {
      // Event payloads from unrelated or older servers are ignored.
    }
  });
  refresh();
}

async function loadOlder() {
  const first = messages.value[0];
  if (!first || loadingOlder.value) return;
  const request = new AbortController();
  readOlder = request;
  loadingOlder.value = true;
  try {
    const result = await api<Page>(`?before=${first.cursor}`, { signal: request.signal });
    const el = viewport.value;
    // The first row may join the preceding sender and lose its name and avatar.
    const anchor = messageList.value?.querySelector("[data-entry-id]");
    const top = anchor?.getBoundingClientRect().top;
    followEnd = false;
    merge(result.messages);
    older.value = result.hasMore;
    loadError.value = "";
    await nextTick();
    // Measure after ChatMessageBody's first frame, when its fold controls are present.
    if (el && anchor && top !== undefined) requestAnimationFrame(() => {
      if (el.clientHeight && anchor.isConnected) el.scrollTop += anchor.getBoundingClientRect().top - top;
    });
  } catch (error) {
    if (!request.signal.aborted) loadError.value = error instanceof Error ? error.message : String(error);
  } finally {
    readOlder = undefined;
    loadingOlder.value = false;
  }
}

function selectFiles(selected: FileList | File[]) {
  files.value = [...files.value, ...Array.from(selected)].slice(0, 8);
  if (filePicker.value) filePicker.value.value = "";
}

let originalSend: { id: string; text: string; files: File[] } | undefined;

async function send() {
  const text = draft.value.trim();
  const readyFiles = files.value;
  if (sending.value || (!text && !readyFiles.length)) return;
  sending.value = true;
  sendError.value = "";
  if (!originalSend || originalSend.text !== text || originalSend.files !== readyFiles) {
    originalSend = { id: `web-${browserUuid()}`, text, files: readyFiles };
  }
  try {
    const attachments = [];
    for (const file of readyFiles) {
      const { id } = await api<{ id: string }>("/attachments", { method: "POST",
        headers: { "Content-Type": "application/octet-stream" }, body: file });
      attachments.push({ id, name: file.name, kind: file.type.startsWith("image/") ? "image" : file.type.startsWith("audio/") ? "voice" : "file" });
    }
    const result = await api<{ row: RoleChatRow; delivery: string }>("", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: originalSend.id, text, attachments }) });
    // A POST receipt can arrive ahead of the stream. Fetch any intervening rows in cursor order.
    requested = true;
    void sync();
    if (draft.value.trim() === text) draft.value = "";
    if (files.value === readyFiles) files.value = [];
    originalSend = undefined;
    if (result.delivery === "unconfirmed") sendError.value = t("消息已保存，Agent 接收状态未确认");
  } catch (error) {
    sendError.value = error instanceof Error ? error.message : String(error);
  } finally {
    sending.value = false;
  }
}

function onPaste(event: ClipboardEvent) {
  if (event.clipboardData?.files.length) selectFiles(event.clipboardData.files);
}

watch(tab, value => {
  if (value === "archive") archiveVisited.value = true;
  onActiveChange();
}, { flush: "post" });

onMounted(() => {
  document.addEventListener("visibilitychange", onActiveChange);
  window.addEventListener("focus", onActiveChange);
  window.addEventListener("blur", onActiveChange);
  visibility = new IntersectionObserver(([entry]) => {
    visible = Boolean(entry?.isIntersecting);
    onActiveChange();
  });
  if (panel.value) visibility.observe(panel.value);
  // The fold toggle and lazy images can change row height after the initial render.
  layout = new ResizeObserver(followLatest);
  if (messageList.value) layout.observe(messageList.value);
  if (viewport.value) layout.observe(viewport.value);
});
onBeforeUnmount(() => {
  disposed = true;
  document.removeEventListener("visibilitychange", onActiveChange);
  window.removeEventListener("focus", onActiveChange);
  window.removeEventListener("blur", onActiveChange);
  stream?.close();
  archiveStream?.close();
  visibility?.disconnect();
  layout?.disconnect();
  read?.abort();
  readOlder?.abort();
});
</script>

<template>
  <section ref="panel" class="role-chat">
    <header class="role-chat-header">
      <div class="role-chat-title">
        <span data-no-i18n :title="title">{{ title }}</span>
        <v-switch v-if="tab === 'chat'" class="role-progress-switch" :model-value="showProgress"
          :label="t('查看过程')" :title="t('仅在角色对话中共用，与 Agent 会话分开设置')"
          :aria-description="t('仅在角色对话中共用，与 Agent 会话分开设置')"
          color="primary" density="compact" hide-details inset @update:model-value="progress.setEnabled" />
      </div>
      <v-tabs v-model="tab" density="compact" :aria-label="t('聊天')">
        <v-tab id="role-chat-current-tab" value="chat" aria-controls="role-chat-current">{{ t("聊天") }}</v-tab>
        <v-tab id="role-chat-archive-tab" value="archive" aria-controls="role-chat-archive">{{ t("原有消息记录") }}</v-tab>
      </v-tabs>
      <div v-if="tab === 'chat' && showProgress && progressStatus" class="role-progress-note" role="status">
        {{ progressStatus === 'error' ? t('暂时无法读取进展') : t('此角色暂无可查看进展的会话') }}
        <v-btn variant="text" size="small" @click="progress.changed">{{ t('重试') }}</v-btn>
      </div>
    </header>
    <div v-show="tab === 'chat'" id="role-chat-current" class="role-chat-current rr-panel-enter" role="tabpanel" aria-labelledby="role-chat-current-tab"
      @dragover.prevent @drop.prevent="event => event.dataTransfer && selectFiles(event.dataTransfer.files)">
      <div ref="viewport" class="role-chat-messages" role="log" @scroll="followEnd = nearEnd()">
        <v-btn v-if="older" variant="text" class="align-self-center" :loading="loadingOlder" @click="loadOlder">{{ t("加载更早的消息") }}</v-btn>
        <v-btn v-if="showProgress && earlierProgress" variant="text" size="small" :loading="progress.loadingOlder.value"
          @click="progress.refresh(true)">{{ t("加载更早的进展") }}</v-btn>
        <div v-if="loading" role="status" :aria-label="t('正在读取聊天记录…')" class="pa-2"><RrSkeleton variant="text" :lines="3" /></div>
        <div v-else-if="!messages.length && !loadError" class="text-medium-emphasis pa-4">{{ t("暂无聊天记录") }}</div>
        <v-alert v-if="loadError" type="error" variant="tonal">
          {{ loadError }}
          <v-btn variant="text" @click="sync">{{ t("重试") }}</v-btn>
        </v-alert>
        <div ref="messageList">
          <ChatRow v-for="message in displayRows" :key="message.id" :entry-id="message.id"
            :class="{ 'role-with-progress': !!message.progress }"
            :mine="message.direction === 'user'" :self="message.direction === 'user'"
            :name="message.direction === 'assistant' ? title : undefined"
            :time="formatRoleChatTime(new Date(message.time).toISOString(), new Date(), t('昨天'))"
            :previous="grouping.joinsPrevious.has(message.id)" :next="grouping.joinsNext.has(message.id)">
            <template v-if="message.direction === 'assistant'" #avatar>
              <PersonaAvatar :role-id="title || roleId" :avatar-url="avatarUrl" :size="36" />
            </template>
            <SessionProgressGroup v-if="message.progress" :updates="message.progress.updates" :running="message.progress.running"
              :open="expanded.has('turn:' + message.replyToMessageId)" :expanded="expanded"
              @toggle="toggleBody('turn:' + message.replyToMessageId)" @body="toggleBody" />
            <div v-if="!message.progressOnly" class="role-chat-body">
              <ChatMessageBody v-if="message.text" :expanded="expanded.has(message.id)" @toggle="toggleBody(message.id)">
                <ChatContent :text="message.text" />
              </ChatMessageBody>
              <ChatContent v-if="message.attachments.length" :attachments="message.attachments.map(file => ({
                ...file, url: file.url?.startsWith('/api/') ? service.resource(file.url) : file.url
              }))" />
            </div>
            <template v-if="message.text" #actions>
              <v-btn class="chat-actions" icon="mdi-content-copy" size="x-small" variant="text"
                :aria-label="t('复制消息')" :title="t('复制消息')" @click="copyMessage(message.text)" />
            </template>
          </ChatRow>
        </div>
      </div>
      <form class="role-chat-composer" @submit.prevent="send">
        <v-alert v-if="sendError" density="compact" type="warning" variant="tonal">{{ sendError }}</v-alert>
        <div v-if="files.length" class="d-flex flex-wrap ga-2">
          <v-chip v-for="(file, index) in files" :key="index" :disabled="sending" closable @click:close="files = files.filter((_, i) => i !== index)">{{ file.name }}</v-chip>
        </div>
        <div class="d-flex align-end ga-2">
          <input ref="filePicker" type="file" multiple hidden @change="event => selectFiles((event.target as HTMLInputElement).files ?? [])" />
          <v-btn icon="mdi-paperclip" variant="text" :disabled="sending" :aria-label="t('添加附件')" @click="filePicker?.click()" />
          <v-textarea v-model="draft" :placeholder="t('输入消息')" rows="1" max-rows="5" auto-grow hide-details
            variant="outlined" density="compact" @paste="onPaste" @keydown.ctrl.enter.prevent="send" @keydown.meta.enter.prevent="send" />
          <v-btn type="submit" color="primary" :loading="sending" :disabled="!draft.trim() && !files.length">{{ t("发送") }}</v-btn>
        </div>
      </form>
    </div>
    <div v-show="tab === 'archive'" id="role-chat-archive" class="role-chat-archive rr-panel-enter" role="tabpanel" aria-labelledby="role-chat-archive-tab">
      <div class="role-chat-original-link">
        <v-btn :to="archiveLocation" variant="text" size="small" append-icon="mdi-arrow-top-right">{{ t("打开消息记录页") }}</v-btn>
      </div>
      <PersonaChatHistory v-if="archiveVisited" :role-id="roleId" :title="t('原有消息记录')" :active="archiveActive" :version="archiveVersion" conversation />
    </div>
  </section>
</template>

<style scoped>
.role-chat { display: grid; grid-template-rows: auto minmax(0, 1fr); min-height: 0; height: 100%; }
.role-chat-header { padding: 12px 16px 0; border-bottom: 1px solid var(--rr-border); font-weight: 600; }
.role-chat-title { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:40px; }
.role-chat-title > span { min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.role-progress-switch { flex:none; font-weight:var(--rr-weight-regular); }
.role-progress-switch :deep(.v-label) { font-size:var(--rr-text-sm); color:var(--rr-heading); opacity:1; white-space:nowrap; }
.role-progress-note { font-size:var(--rr-text-sm); font-weight:var(--rr-weight-regular); color:var(--rr-muted); }
.role-with-progress :deep(.bubble) { padding:0; background:transparent; }
.role-with-progress .role-chat-body { width:fit-content; max-width:100%; margin-block-start:7px; padding:9px 13px; border-radius:inherit; background:rgba(var(--v-theme-on-surface),.07); }
@media(max-width:760px){ .role-with-progress .role-chat-body { padding-inline:11px; } }
.role-chat-current { display: grid; grid-template-rows: minmax(0, 1fr) auto; min-height: 0; }
.role-chat-archive { min-height: 0; overflow-y: auto; }
.role-chat-original-link { display: flex; justify-content: flex-end; padding: 4px 12px; }
.role-chat-messages { min-height:0; overflow:auto; padding:16px; }
.role-chat, .role-chat-current { grid-template-columns:minmax(0,1fr); }
.role-chat-composer { display: grid; gap: 8px; border-top: 1px solid var(--rr-border); padding: 12px; }
</style>
