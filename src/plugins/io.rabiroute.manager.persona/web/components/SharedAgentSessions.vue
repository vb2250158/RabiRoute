<script setup lang="ts">
import { computed, inject, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { sessionLabels, sessionState, sessionTime } from '../../../../../ribiwebgui/src/historySessionState';
import AgentAvatar from '../../../../../ribiwebgui/src/components/AgentAvatar.vue';
import ChatRow from '../../../../../ribiwebgui/src/components/ChatRow.vue';
import ChatContent from '../../../../../ribiwebgui/src/components/ChatContent.vue';
import HistoryConversationLayout from './HistoryConversationLayout.vue';
import PersonaAgentSessionComposer from './PersonaAgentSessionComposer.vue';
import SharedWorkspaceToolbar from './SharedWorkspaceToolbar.vue';
import ChatMessageBody from './ChatMessageBody.vue';
import { sortAgentSessions } from '../persona/agentSessionList';
import type { WebChatTarget } from '../persona/agentWebChatClient';
import { sharedDirectoryKey, sharedError, sharedItem, workspaceRequest, type SharedHistory, type SharedMessage,
  type SharedReceipt } from '../persona/sharedAgentWorkspaces';

const route = useRoute(), router = useRouter();
const { t, locale } = useI18n();
const { accountId, list, sessions, unavailable, byKey, loading, loaded, error, refresh, revision } = inject(sharedDirectoryKey)!;
const toolbar = ref<InstanceType<typeof SharedWorkspaceToolbar>>();
const layout = ref<InstanceType<typeof HistoryConversationLayout>>();
const space = computed(() => list.value.spaces.find(item => item.id === route.query.space) || list.value.spaces[0]);
const current = computed(() => sessions.value.filter(row => row.access.some(a => a.spaceId === space.value?.id)));
const missing = computed(() => space.value?.grants.filter(g => unavailable.value.includes(g.id)).length || 0);
const query = ref('');
const filters = ['all', 'running', 'waiting', 'done'] as const;
const status = ref<typeof filters[number]>('all');
const rows = computed(() => sortAgentSessions(current.value.map(row => sharedItem(row, space.value?.id)), new Set()));
const visible = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/);
  return rows.value.filter(row => (status.value === 'all' || status.value === row.state)
    && words.every(word => [row.title, row.subtitle, row.agentProvider, space.value?.name].join(' ').toLowerCase().includes(word)));
});
const session = computed(() => current.value.find(row => row.key === route.query.sharedThread));
const access = computed(() => session.value?.access.find(a => a.spaceId === space.value?.id));
const selection = computed(() => session.value && access.value ? {
  spaceId: access.value.spaceId, grantId: access.value.grantId, threadKey: session.value.threadKey } : undefined);
// Two accounts can have the same grant and thread. Keep local drafts and receipts private to their author.
const memberId = computed(() => space.value?.members.find(member => member.mine)?.id ?? accountId.value);
const key = computed(() => selection.value && memberId.value && JSON.stringify([
  memberId.value, selection.value.spaceId, selection.value.grantId, selection.value.threadKey
]));
function navigate(spaceId?: string, thread?: string) {
  void router.replace({ query: { ...route.query, space: spaceId || undefined, sharedThread: thread, sessionSource: undefined, thread: undefined } });
}
function switchSpace(id: string) {
  query.value = ''; status.value = 'all'; navigate(id);
}
function choose(id: string) {
  const row = byKey.value.get(id);
  if (row) navigate(space.value?.id, row.key);
}

const messages = shallowRef<SharedMessage[]>([]), older = ref<string>();
const expanded = ref(new Set<string>());
const reading = ref(false), readError = ref(''), canSend = ref(false), more = ref(false), unread = ref(false);
type Outgoing = { key: string; requestId: string; text: string; time: string; deliveryId?: string; state: SharedReceipt['state'] | 'sending' };
const outgoing = ref<Outgoing[]>([]);
const pending = computed(() => outgoing.value.filter(row => row.key === key.value));
const composer = computed<WebChatTarget | undefined>(() => {
  const row = session.value;
  if (!row || !key.value || !canSend.value || !access.value?.canSend || !!readError.value) return;
  return { key: 'shared:' + key.value, threadId: row.threadKey,
    agent: { id: row.key, provider: row.provider, routes: [], key: row.key, label: row.label, acceptsImages: false } };
});
const receipts = { accepted: '已送达，等待会话更新', queued: '已排队', sending: '正在发送', uncertain: '送达待确认', unknown: '送达待确认', failed: '未送达' };
function bottom() {
  const el = layout.value?.scrollElement;
  if (el) el.scrollTop = el.scrollHeight;
  unread.value = false;
}
function toggle(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id); else expanded.value.add(id);
}
let requested: AbortController | undefined;
let readAgain = false;
async function read(history = false, initial = false) {
  if (!selection.value || (history && !older.value)) return;
  if (requested) { if (!history) readAgain = true; return; }
  const job = requested = new AbortController(), active = key.value;
  const scroll = layout.value?.scrollElement;
  const previous = scroll?.scrollHeight || 0, top = scroll?.scrollTop || 0;
  const atBottom = !scroll || previous - top - scroll.clientHeight < 72;
  reading.value = true; more.value = history;
  try {
    const result = await workspaceRequest<SharedHistory>('read', { ...selection.value, ...(history ? { cursor: older.value } : {}) }, job.signal);
    if (job.signal.aborted || key.value !== active) return;
    const old = messages.value;
    // Replace the overlapping native page. Keep previously loaded older pages and discard consumed queue entries.
    const first = result.messages[0]?.id;
    const index = first && old.findIndex(row => row.id === first);
    const merged = history ? [...result.messages, ...old] :
      [...(typeof index === 'number' && index > 0 ? old.slice(0, index).filter(row => !row.queued) : []), ...result.messages];
    const confirmed = new Set(merged.map(m => m.deliveryId).filter(Boolean));
    messages.value = [...new Map(merged.map(row => [row.id, row])).values()];
    outgoing.value = outgoing.value.filter(row => row.key !== active || !row.deliveryId || !confirmed.has(row.deliveryId));
    if (history || !old.length || !index || index === -1) older.value = result.nextCursor;
    canSend.value = result.canSend;
    readError.value = '';
    await nextTick();
    if (job.signal.aborted) return;
    if (history && scroll) scroll.scrollTop = top + scroll.scrollHeight - previous;
    else if (atBottom || initial) bottom();
    else if (old.at(-1)?.id !== messages.value.at(-1)?.id) unread.value = true;
  } catch (e) {
    if (job.signal.aborted || active !== key.value) return;
    readError.value = sharedError(e);
    if ([401, 403, 404].includes((e as { status?: number }).status || 0)) {
      messages.value = []; older.value = undefined; canSend.value = false;
      outgoing.value = outgoing.value.filter(row => row.key !== active);
      void refresh(true);
    }
  } finally {
    if (job === requested) {
      requested = undefined; reading.value = false; more.value = false;
      if (readAgain) { readAgain = false; void read(); }
    }
  }
}
async function check(item: Outgoing) {
  if (item.key !== key.value || !selection.value) return;
  try {
    const receipt = await workspaceRequest<SharedReceipt>('receipt', { ...selection.value, requestId: item.requestId });
    Object.assign(item, receipt);
    await read();
  } catch { item.state = 'uncertain'; }
}
async function enqueue(target: WebChatTarget, text: string) {
  const fields = selection.value, at = key.value;
  if (!fields || !at || target.key !== composer.value?.key || !text.trim()) return;
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  outgoing.value.push({ key: at, requestId, text, time: new Date().toISOString(), state: 'sending' });
  const row = outgoing.value.at(-1)!;
  await nextTick();
  if (key.value === at) bottom();
  try {
    const result = await workspaceRequest<SharedReceipt>('send', { ...fields, prompt: text, requestId });
    Object.assign(row, result);
  } catch (e) {
    row.state = [400, 413].includes((e as { status?: number }).status || 0) ? 'failed' : 'uncertain';
  }
  if (at === key.value) {
    if (row.state === 'uncertain') await check(row);
    else await read();
  }
}
watch(revision, () => { if (key.value) void read(); });
watch(key, value => {
  readAgain = false;
  requested?.abort(); requested = undefined; reading.value = false; more.value = false;
  messages.value = []; older.value = undefined; canSend.value = false; readError.value = ''; unread.value = false;
  expanded.value.clear();
  if (!value) return;
  void read(false, true);
}, { immediate: true });
onScopeDispose(() => requested?.abort());
</script>

<template>
  <section class="shared-sessions">
    <SharedWorkspaceToolbar ref="toolbar" :space="space" :count="current.length" @select="switchSpace" />
    <v-alert v-if="error" type="warning" variant="tonal" density="compact" class="ma-2">
      {{ t(error) }}<v-btn variant="text" size="small" @click="refresh(true)">{{ t('重试') }}</v-btn>
    </v-alert>
    <div v-if="!space" class="workspace-empty">
      <v-progress-circular v-if="!loaded" indeterminate color="primary" size="26" />
      <template v-else>
        <v-icon size="44" color="primary" icon="mdi-account-group-outline" />
        <h2>{{ t('与朋友共用 Agent 会话') }}</h2>
        <p>{{ t('把不同电脑上的工作区或指定会话放在一起，成员可以查看历史，也可以接着发言。') }}</p>
        <div class="start-actions">
          <v-btn color="primary" variant="flat" :disabled="!!error" @click="toolbar?.open('create')">{{ t('创建共享工作区') }}</v-btn>
          <v-btn variant="tonal" :disabled="!!error" @click="toolbar?.open('join')">{{ t('使用邀请码加入') }}</v-btn>
        </div>
      </template>
    </div>
    <HistoryConversationLayout v-else ref="layout" flat-sessions reveal-selected :items="visible" v-model:search="query"
      search-label="搜索会话或任务" :loading="loading && !rows.length" :selected="session ? 'shared:' + session.key : ''"
      :detail-open="!!session" @select="choose" @search="visible.length === 1 && choose(visible[0].key)" @back="navigate(space.id)">
      <template #list-actions>
        <v-btn icon="mdi-refresh" variant="text" size="small" :loading="loading" :aria-label="t('刷新共享会话')" @click="refresh(true); read()" />
      </template>
      <template #list-notice>
        <div class="session-filters" role="group" :aria-label="t('会话状态')">
          <button v-for="value in filters" :key="value" type="button" :aria-pressed="status === value" @click="status = value">
            {{ t(value === 'all' ? '全部' : sessionLabels[value]) }}
          </button>
        </div>
        <button v-if="missing" type="button" class="unavailable" @click="toolbar?.open('manage')">
          <v-icon icon="mdi-cloud-off-outline" size="16" /> {{ missing }} {{ t('个来源暂不可用，查看详情') }}
        </button>
      </template>
      <div v-if="session" class="shared-thread">
        <header>
          <v-btn class="back-list" icon="mdi-arrow-left" size="small" variant="text" :aria-label="t('返回会话')" @click="navigate(space.id)" />
          <AgentAvatar :provider="session.provider" :size="28" />
          <div class="destination" data-no-i18n>
            <strong>{{ session.title }}</strong>
            <small>{{ [session.owner, session.device, session.project, session.label].filter(Boolean).join(' · ') }}</small>
          </div>
          <v-chip size="small" variant="tonal" :color="session.state === 'running' ? 'primary' : undefined">{{ t(sessionLabels[sessionState(session, true, true)]) }}</v-chip>
          <v-btn variant="text" icon="mdi-refresh" size="small" :aria-label="t('刷新消息')" :disabled="reading" @click="read()" />
        </header>
        <div class="shared-audience">
          <v-icon size="16" icon="mdi-account-group-outline" aria-hidden="true" />
          {{ t('工作区成员可见') }}
        </div>
        <v-alert v-if="readError" type="warning" variant="tonal" density="compact">{{ t(readError) }}</v-alert>
        <div v-if="older" class="earlier"><v-btn variant="text" size="small" :loading="more" :disabled="reading" @click="read(true)">{{ t('加载更早消息') }}</v-btn></div>
        <v-progress-linear v-if="reading && !messages.length" indeterminate />
        <p v-else-if="!readError && !messages.length" class="earlier">{{ t('这条会话暂时没有可显示的消息。') }}</p>
        <div class="shared-messages" aria-live="polite">
          <ChatRow v-for="message in messages" :key="message.id" :mine="!!message.sender?.mine" :data-message-id="message.id"
            :name="message.role === 'assistant' ? session.label : (message.sender?.name || t('原会话用户')) + (message.sender?.mine ? ' · ' + t('我') : '')"
            :provider="message.role === 'assistant' ? session.provider : undefined" :time="sessionTime(message.time, locale)">
            <ChatMessageBody :expanded="expanded.has(message.id)" @toggle="toggle(message.id)"><ChatContent :text="message.text" /></ChatMessageBody>
            <small v-if="message.queued">{{ t('已排队') }}</small>
          </ChatRow>
          <ChatRow v-for="item in pending" :key="item.requestId" mine :name="list.me + ' · ' + t('我')" :time="sessionTime(item.time, locale)">
            <ChatContent :text="item.text" />
            <small>{{ t(receipts[item.state]) }}</small>
            <v-btn v-if="item.state === 'uncertain' || item.state === 'unknown'" size="x-small" variant="text" @click="check(item)">{{ t('查回执') }}</v-btn>
          </ChatRow>
        </div>
      </div>
      <div v-else class="workspace-empty">
        <v-icon :icon="space.grants.length ? 'mdi-forum-outline' : 'mdi-folder-plus-outline'" size="42" />
        <p>{{ t(!space.grants.length ? '还没有共享来源。可以添加多个工作区，或只分享一条会话。' :
          !loading && route.query.sharedThread ? '这条共享会话暂不可用，请查看来源状态。' : '选择会话查看成员发言和 Agent 回复。') }}</p>
        <v-btn v-if="!space.grants.length" variant="tonal" color="primary" @click="toolbar?.open('add')">{{ t('添加来源') }}</v-btn>
      </div>
      <template #composer>
        <div v-if="unread" class="jump"><v-btn size="small" color="primary" @click="bottom">{{ t('回到最新消息') }}</v-btn></div>
        <div v-if="composer" class="shared-write">
          <small><v-icon icon="mdi-account-group-outline" size="15" /> {{ t('工作区成员可见') }} · {{ t('发送到') }} <bdi data-no-i18n>{{ session?.device }} · {{ session?.label }}</bdi></small>
          <PersonaAgentSessionComposer :target="composer" :enqueue="enqueue" />
        </div>
        <p v-else-if="session && !readError && !reading" class="read-only"><v-icon icon="mdi-eye-outline" size="16" /> {{ t('仅可查看这条共享会话') }}</p>
      </template>
    </HistoryConversationLayout>
  </section>
</template>

<style scoped>
.shared-sessions{container:shared-history / inline-size;display:flex;flex-direction:column;min-height:0;min-width:0;height:100%}
.shared-sessions :deep(.history-conversations){min-height:0;flex:1;height:auto}
.shared-sessions :deep(.history-list){background:transparent;padding-inline-end:6px}
.shared-sessions :deep(.history-search){padding:6px 0 4px}
.shared-sessions :deep(.history-list-meta){display:none}
.shared-sessions :deep(.history-session-scroll){background:transparent}
.shared-sessions :deep(.history-session-scroll .history-session-row.v-list-item){border-radius:0;border-bottom:1px solid var(--rr-border-faint)}
.shared-sessions :deep(.history-session-scroll .v-list-item--active){box-shadow:inset 3px 0 var(--rr-accent-strong);background:var(--rr-accent-surface)}
.session-filters{display:flex;justify-content:space-between;border-bottom:1px solid var(--rr-border);gap:6px}
.session-filters button{padding:7px 4px;color:var(--rr-muted);font-size:.83rem;border-bottom:2px solid transparent}
.session-filters button[aria-pressed=true]{color:rgb(var(--v-theme-primary));border-color:currentColor;font-weight:600}
.unavailable{font-size:.79rem;text-align:start;color:rgb(var(--v-theme-warning));padding:7px}
.shared-thread{min-width:0;min-height:100%}
.shared-thread header{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--rr-border);background:var(--rr-surface)}
.destination{flex:1;min-width:0;display:grid;gap:2px}
.destination>*{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.destination strong{font-size:16px}
.destination small,.shared-write small,.read-only,.earlier,.shared-messages small{color:var(--rr-muted);font-size:12px}
.earlier,.read-only{text-align:center;margin:10px}
.shared-messages{padding:12px clamp(10px,2vw,26px)}
.shared-audience, .shared-write > small {
  display:flex; align-items:center; flex-wrap:wrap; gap:4px 7px; color:var(--rr-accent-text);
  background:var(--rr-accent-surface); font-size:13px; line-height:1.5; padding:8px 14px; overflow-wrap:anywhere;
}
.shared-write > small bdi { min-width:0; }
.shared-messages :deep(.bubble) { background:var(--rr-surface); border:1px solid var(--rr-border); }
.shared-messages :deep(.mine .bubble) { background:var(--rr-accent-surface); border-color:var(--rr-accent-border); }
.workspace-empty{min-height:100%;flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:14px;padding:18px;color:var(--rr-muted)}
.shared-sessions>.workspace-empty{min-height:0}
.workspace-empty h2{color:rgb(var(--v-theme-on-surface));font-size:19px}
.workspace-empty p{max-width:380px;font-size:14px;line-height:1.7}
.start-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:10px}
.jump{text-align:center;height:0;position:relative;top:-40px;z-index:1}
.back-list{display:none}
@container shared-history (max-width: 900px) {.back-list{display:inline-grid}.shared-thread header{padding-inline:4px}.shared-sessions :deep(.history-list){padding:0}}
</style>
