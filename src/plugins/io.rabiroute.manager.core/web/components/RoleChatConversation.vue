<script setup lang="ts">
import ChatRow from '../../../../../ribiwebgui/src/components/ChatRow.vue';
import ChatContent from '../../../../../ribiwebgui/src/components/ChatContent.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute } from "vue-router";
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import { groupAdjacentMessages, sameMessageGroupTime } from "../../../../../ribiwebgui/src/historyConversationPresentation";
import RoleChatComposer from "./RoleChatComposer.vue";
import { createRoleChatDraft, type RoleChatDraft } from "./roleChatDraft";
import { copyTextToClipboard } from "../../../../../ribiwebgui/src/clipboard";
import { notify } from "../../../../../ribiwebgui/src/components/ui/toast";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { roleConfigLocation, roleMessageHistoryPath } from "../../../../../ribiwebgui/src/roleScopedNavigation";
import PersonaChatHistory from "../../../io.rabiroute.manager.persona/web/components/PersonaChatHistory.vue";
import ChatMessageBody from "../../../io.rabiroute.manager.persona/web/components/ChatMessageBody.vue";
import SessionProgressGroup from "../../../io.rabiroute.manager.persona/web/components/SessionProgressGroup.vue";
import { useRoleChatProgress, type RoleProgressSource } from "./roleChatProgress";
import { providePersonaService } from "../../../io.rabiroute.manager.persona/web/persona/personaServiceClient";
import type { RoleChatAttachment, RoleChatRow } from "../../../../roleChatLedger";
import { formatRoleChatTime } from "./roleChatPreview";
import RrSkeleton from "../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue";

const props = defineProps<{ roleId: string; source: string; device?: string; title: string; avatarUrl?: string; draft?: RoleChatDraft }>();
const draft = props.draft ?? createRoleChatDraft();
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
const older = ref(false);
const loading = ref(true);
const loadingOlder = ref(false);
const loadError = ref("");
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

// A POST can finish while another conversation is open. Only the mounted role reads the receipt.
watch(() => draft.state.receipt, receipt => {
  if (!receipt) return;
  requested = true;
  void sync();
});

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
  if (!props.draft) draft.discard();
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
        <div class="role-chat-name" data-no-i18n>
          <strong :title="title">{{ title }}</strong>
          <span v-if="device" :title="device">{{ device }}</span>
        </div>
        <v-btn :to="roleConfigLocation(roleId, source)" icon="mdi-account-cog-outline" variant="text"
          density="comfortable" :title="t('角色配置')" :aria-label="t('角色配置')" />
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
      @dragover.prevent @drop.prevent="(event: DragEvent) => event.dataTransfer && draft.addFiles(event.dataTransfer.files)">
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
              <ChatContent v-if="message.attachments.length" :attachments="message.attachments.map((file: RoleChatAttachment) => ({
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
      <RoleChatComposer :draft="draft" @send="draft.send(api)" />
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
.role-chat { container: role-chat / inline-size; }
.role-chat-header { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); align-items:center; gap:10px 16px; padding:12px 18px; border-bottom:1px solid var(--rr-border); background:var(--rr-surface); }
.role-chat-title { display:contents; }
.role-chat-name { grid-area:1/1; display:flex; align-items:baseline; gap:8px; min-width:0; }
.role-chat-name > * { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.role-chat-name strong { font-size:16px; color:var(--rr-heading); }
.role-chat-name span { max-width:50%; font-size:12px; color:var(--rr-muted); }
.role-chat-title > .v-btn { grid-area:1/3; justify-self:end; color:var(--rr-accent-text); }
.role-chat-title .role-progress-switch { grid-area:1/3; justify-self:end; margin-inline-end:54px; }
.role-chat-header :deep(.v-tabs) { grid-area:1/2; background:var(--rr-subtle); padding:3px; border-radius:var(--rr-radius-m); }
.role-chat-header :deep(.v-tab) { min-width:0; padding-inline:12px; border-radius:var(--rr-radius-s); }
.role-chat-header :deep(.v-tab--selected) { background:var(--rr-accent-surface); color:var(--rr-accent-text); }
.role-chat-header :deep(.v-tab__slider) { display:none; }
.role-progress-note { grid-column:1/-1; }
@container role-chat (max-width: 780px) {
  .role-chat-header { grid-template-columns:minmax(0,1fr) auto; gap:6px; padding:8px 12px; }
  .role-chat-title > .v-btn { grid-area:1/2; }
  .role-chat-title .role-progress-switch { grid-area:2/2; margin:0; }
  .role-chat-header :deep(.v-tabs) { grid-area:2/1; justify-self:start; max-width:100%; }
}
@container role-chat (max-width: 425px) {
  .role-chat-title .role-progress-switch { grid-area:1/2; margin-inline-end:45px; }
  .role-chat-header :deep(.v-tabs) { grid-column:1/-1; }
  .role-chat-name { display:grid; gap:0; }
  .role-chat-name span { max-width:100%; }
}
.role-progress-switch { flex:none; font-weight:var(--rr-weight-regular); }
.role-progress-switch :deep(.v-label) { font-size:var(--rr-text-sm); color:var(--rr-heading); opacity:1; white-space:nowrap; }
.role-progress-note { font-size:var(--rr-text-sm); font-weight:var(--rr-weight-regular); color:var(--rr-muted); }
.role-with-progress :deep(.bubble) { padding:0; background:transparent; }
.role-with-progress .role-chat-body { width:fit-content; max-width:100%; margin-block-start:7px; padding:9px 13px; border-radius:inherit; background:var(--rr-surface); border:1px solid var(--rr-border); }
@container role-chat (max-width: 760px) { .role-with-progress .role-chat-body { padding-inline:11px; } }
.role-chat-current { display: grid; grid-template-rows: minmax(0, 1fr) auto; min-height: 0; }
.role-chat-archive { min-height: 0; overflow-y: auto; }
.role-chat-original-link { display: flex; justify-content: flex-end; padding: 4px 12px; }
.role-chat-messages { min-height:0; overflow:auto; padding:18px clamp(12px, 3cqi, 22px) 0; background:var(--rr-canvas); }
.role-chat-messages :deep(.rr-chat-row:not(.role-with-progress) .bubble) {
  background:var(--rr-surface); border:1px solid var(--rr-border); max-width:42em;
  border-radius:var(--rr-radius-l); border-start-start-radius:var(--rr-radius-s);
}
.role-chat-messages :deep(.rr-chat-row.mine:not(.role-with-progress) .bubble) {
  background:var(--rr-accent-surface); border-color:var(--rr-accent-border);
  border-start-start-radius:var(--rr-radius-l); border-start-end-radius:var(--rr-radius-s);
}
.role-chat-messages :deep(.rr-chat-row:not(.next)) { padding-bottom:16px; }
.role-chat, .role-chat-current { grid-template-columns:minmax(0,1fr); }
</style>
