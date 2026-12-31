<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router';
import { sharedDirectoryKey, sharedItem, sharedQuery, type SharedSession } from '../state/sharedAgentWorkspaces';
import ChatRow from '../../components/ChatRow.vue';
import ChatContent from '../../components/ChatContent.vue';
import { computed, inject, nextTick, onBeforeUnmount, reactive, ref, shallowRef, watch, type VNodeRef } from 'vue';
import { createAgentSessionClient, agentSessionProject, agentSessionMembersAvailable, agentNodeLabel, publishedSessionManifests, type AgentNode, type PersonaSessionAgent, type PersonaAgentTask } from '../state/agentSessionClient';
import { readAgentSessionOverview, readAgentSessionPins, readAgentSessionSelection, writeAgentSessionOverview, writeAgentSessionPins, writeAgentSessionSelection, type SessionSelection } from '../state/agentSessionCache';
import { readSessionProgress, sessionProgressKey, writeSessionProgress } from '../state/agentSessionCache';
import { readSessionDirectory, directoryReadSignal, directoryAgent, displayTask, moreDirectoryTasks, type SessionDirectory } from '../state/agentSessionClient';
import { previewAccessDenied } from '../../readPreviewCache';
import type { HistoryConversationDevice, HistoryConversationItem } from '../../historyConversationPresentation';
import { groupAdjacentMessages, sameMessageGroupTime } from '../../historyConversationPresentation';
import { latestAgentConversationPage, type AgentHistoryEvent, type LoadOlderAgentHistory } from '../../agentSessionHistory';
import { useI18n } from '../../i18n/index';
import { pluginCatalogStore } from '../../pluginCatalogStore';
import { userFacingError } from '../../userFacingError';
import { chatHistoryViewport } from '../../personaChatHistoryLayout';
import { renderMarkdownPreview } from '../../markdownPreview';
import { peerManagerPath } from '../../peerManagerTarget';
import { managerEventSource } from '../../managerApi';
import { agentAvatarPresentation } from '../../agentAdapters/agentAvatarPresentation';
import { sortAgentSessions } from '../state/agentSessionList';
import { sessionState, sessionLabels, type SessionStatus } from '../../historySessionState';
import { deviceSystemIcon } from '../../deviceSystem';
import AgentAvatar from '../../components/AgentAvatar.vue';
import HistoryConversationLayout from './HistoryConversationLayout.vue';
import AgentSessionComposer from './AgentSessionComposer.vue';
import { agentSessionDraftKey, useAgentSessionDrafts, useAgentSessionOutbox } from '../state/agentWebChatDrafts';
import { dshWebChatEvents, mergeBySequence, sessionProgressRows, webChatHistory, webChatTimeline } from '../state/agentWebChatHistory';
import type { WebChatTarget } from '../state/agentWebChatClient';
import AgentWebChatReceipt from './AgentWebChatReceipt.vue';
import ChatMessageBody from './ChatMessageBody.vue';
import SessionProgressGroup from './SessionProgressGroup.vue';
import SessionQuestionReply from './SessionQuestionReply.vue';
import SessionImages from './SessionImages.vue';
import RrSkeleton from '../../components/ui/RrSkeleton.vue';
import LoadOlderHistory from './LoadOlderHistory.vue';

const props = defineProps<{ roleId: string; sourceDeviceId: string; active: boolean }>();
// Resolved per call so the ambient fetch (and any later replacement) is always the one used.
const route = useRoute();
const router = useRouter();
const shared = inject(sharedDirectoryKey, undefined);
function openShared(row: SharedSession) {
  void router.push({ query: { ...route.query, ...sharedQuery(row) } });
}
const rawFetch: typeof fetch = (input, init) => fetch(input as RequestInfo, init);
const { t, locale } = useI18n();
// Keep late reads, drafts and selections scoped to the original page instance.
const sourceDeviceId = props.sourceDeviceId;

function renderInstructionMarkdown(text: string): string {
  // Separate the envelope from the Markdown so the opening tag cannot consume the first heading.
  const source = text
    .replace(/^(# AGENTS\.md instructions for [^\r\n]+\r?\n\s*<INSTRUCTIONS>)(?=\r?\n)/, '$1\n')
    .replace(/\r?\n(?=<\/INSTRUCTIONS>(?:\s*<environment_context>|\s*$))/, '\n\n');
  return renderMarkdownPreview(source);
}

/** One loaded Agent endpoint: its page of sessions and continuation offset. */
type SessionEntry = { key: string; node: AgentNode; agent: PersonaSessionAgent; tasks: PersonaAgentTask[]; nextOffset: number | null;
  loading: boolean; error: string; readAt: number; live: boolean; sourceId?: string; paged?: boolean };
const SEPARATOR = '\u0000';
const entryKey = (nodeId: string, agentKey: string) => nodeId + SEPARATOR + agentKey;

const localNode: AgentNode = { id: 'local', kind: 'local', name: '本机', online: true };
const nodes = ref<AgentNode[]>([localNode]);
const nodeLoading = ref(false), nodeError = ref('');
const entries = reactive(new Map<string, SessionEntry>());
const deviceResults = reactive(new Map<string, 'ready' | 'no-agents' | 'partial'>());
/** Every node keeps its own client so a read can never borrow another computer's owner. */
const clients = new Map<string, ReturnType<typeof createAgentSessionClient>>();
const localSessionManifests = computed(() => publishedSessionManifests(pluginCatalogStore.currentCatalog()));
function clientFor(node: AgentNode) {
  let client = clients.get(node.id);
  if (!client) {
    client = createAgentSessionClient(rawFetch, '', {
      node: () => nodes.value.find(current => current.id === node.id) ?? node,
      localManifests: () => localSessionManifests.value
    });
    clients.set(node.id, client);
  }
  return client;
}

const devices = computed<HistoryConversationDevice[]>(() => nodes.value.map(node => ({
  key: node.id,
  title: node.kind === 'instance' && !node.deviceId ? node.name : agentNodeLabel(node),
  // The same operating-system icon the Device control page uses for this computer.
  icon: deviceSystemIcon({ platform: node.platform, deviceKind: node.deviceKind, name: node.name, id: node.instanceId || node.deviceId || node.id }),
  online: node.kind === 'local' || node.online,
  status: node.status,
  path: node.kind === 'peer' ? node.deviceId : node.kind === 'instance' ? node.instanceId : undefined,

})));

const query = ref('');
const statusFilter = ref<SessionStatus | 'all'>('all');
const sourceFilter = ref('');
const filtersOpen = ref(false);
const mainFilters = ['all', 'running', 'waiting', 'done'] as const;
const additionalFilters = ['idle', 'offline', 'stale'] as const;
const statusOptions = computed(() => [...mainFilters, ...additionalFilters].map(value => ({
  value, title: t(value === 'all' ? '全部' : sessionLabels[value])
})));
const secondaryStatus = computed(() => additionalFilters.some(value => value === statusFilter.value));
const sessionPins = ref(new Set<string>());
const pinIdentity = (entry: SessionEntry, id: string) => JSON.stringify([entry.sourceId, entry.key, id]);
const nextSource = ref<string>();
function resetFilters() {
  sourceFilter.value = '';
  statusFilter.value = 'all';
  query.value = '';
}
const providerLabel = (type: string) => agentAvatarPresentation(type, pluginCatalogStore.agentAdapters.value).label || type;
/** Project identity is cached per working directory; the same cwd repeats across sessions. */
const projectCache = new Map<string, ReturnType<typeof agentSessionProject>>();
function projectFor(cwd: string) {
  let project = projectCache.get(cwd);
  if (!project) {
    project = agentSessionProject(cwd);
    if (projectCache.size > 512) projectCache.clear();
    projectCache.set(cwd, project);
  }
  return project;
}
const items = computed<HistoryConversationItem[]>(() => {
  const deviceIndex = new Map(devices.value.map(device => [device.key, device]));
  const rows: HistoryConversationItem[] = [];
  const sharedRows = new Map(shared?.byKey.value);
  const pinned = new Set<string>();
  for (const entry of entries.values()) {
    const device = deviceIndex.get(entry.node.id) ?? { key: entry.node.id, title: agentNodeLabel(entry.node), online: entry.node.online };
    const provider = providerLabel(entry.agent.provider);
    for (const task of entry.tasks) {
      const project = projectFor(task.cwd || '');
      const key = entry.key + SEPARATOR + task.id;
      const sharedRow = entry.sourceId && shared?.byNative.value.get(entry.sourceId + SEPARATOR + task.id);
      if (sharedRow) sharedRows.delete('shared:' + sharedRow.key);
      const isPinned = sessionPins.value.size > 0 && sessionPins.value.has(pinIdentity(entry, task.id));
      if (isPinned) pinned.add(key);
      const state = sessionState(task, entry.live, device.online !== false);
      rows.push({
        key,
        // An untitled session falls back to its id so every row stays selectable and searchable.
        title: task.title || task.id, preview: '', time: task.lastMessageTime || task.updatedAt || '',
        agentProvider: entry.agent.provider, device,
        subtitle: [isPinned && t('已置顶'), sharedRow && t('共享') + ' · ' + sharedRow.access.map(a => a.name).join(' / '), device.title, task.cwd ? project.title : '', provider].filter(Boolean).join(' · '),
        state, running: state === 'running',
        group: { ...project, title: project.title || t('未指定项目') }
      });
    }
  }
  for (const row of sharedRows.values()) rows.push(sharedItem(row));
  return sortAgentSessions(rows, pinned);
});
const searchNeedle = computed(() => query.value.trim().toLowerCase());
// Built lazily for the current directory only. Typing another character or
// switching devices reuses the normalized text without rebuilding each row.
const searchLines = computed(() => items.value.map(item =>
  [item.title, item.subtitle, item.agentProvider, item.group?.path].join(' ').toLowerCase()));
const deviceItems = computed(() => devices.value.map(({ key, title, online }) => ({
  title: online ? title : title + ' · ' + t('离线'), value: key
})));
const matchingText = computed(() => {
  const needle = searchNeedle.value;
  const source = sourceFilter.value;
  if (!needle && !source) return items.value;
  const words = needle ? needle.split(/\s+/) : [];
  const lines = needle ? searchLines.value : undefined;
  return items.value.filter((item, index) => (!source || item.device?.key === source)
    && (!lines || words.every(word => lines[index]!.includes(word))));
});
const visibleItems = computed(() => statusFilter.value === 'all' ? matchingText.value
  : matchingText.value.filter(item => item.state === statusFilter.value));
const moreSources = computed(() => [...entries.values()].filter(entry => entry.live && entry.nextOffset !== null
  && (!sourceFilter.value || sourceFilter.value === entry.node.id)));
const moreOptions = computed(() => moreSources.value.map(entry => ({
  title: entry.node.name + ' · ' + providerLabel(entry.agent.provider), value: entry.key
})));
const moreEntry = computed(() => moreSources.value.find(entry => entry.key === nextSource.value)
  || moreSources.value.find(entry => entry.key === selection.value?.entry) || moreSources.value[0]);
const deviceStatus = computed(() => {
  const withSessions = new Set(items.value.map(item => item.device?.key));
  const status = new Map<string, string>();
  for (const { id, online } of nodes.value) {
    if (!online) continue;
    const result = deviceResults.get(id);
    if (result === 'partial') status.set(id, '会话读取未完成');
    else if (result === 'no-agents') status.set(id, '暂无可读取的 Agent');
    else if (result === 'ready') status.set(id, withSessions.has(id) ? '没有匹配的会话。' : '暂无会话。');
  }
  return status;
});

const selection = ref<SessionSelection>();
const selectedEntry = computed(() => selection.value ? entries.get(selection.value.entry) : undefined);
const agent = computed(() => selectedEntry.value?.agent);
const selected = computed(() => selectedEntry.value?.tasks.find(task => task.id === selection.value?.taskId));
const membersAvailable = computed(() => agentSessionMembersAvailable(agent.value));

const memberOffset = ref<number|null>(null), memberError = ref(''), membersOpen = ref(false);
const memberRead = ref<'initial' | 'refresh' | 'more' | ''>('');
const loadingMembers = computed(() => Boolean(memberRead.value));
const membersVisible = ref(false);
const members = ref<PersonaAgentTask[]>([]), selectedMember = ref<PersonaAgentTask>();
const currentSession = computed(() => selectedMember.value || selected.value);
const alsoShared = computed(() => selectedEntry.value?.sourceId && !selectedMember.value && selected.value
  ? shared?.byNative.value.get(selectedEntry.value.sourceId + SEPARATOR + selected.value.id) : undefined);
const currentSessionId = computed(() => currentSession.value?.id || '');
const sessionTitle = (task:PersonaAgentTask) => task.agentNickname || task.title || task.id;
const sessionOrigin = computed(() => selectedEntry.value && agentNodeLabel(selectedEntry.value.node));
const sessionSubtitle = computed(() => [currentSession.value?.cwd, sessionOrigin.value].filter(Boolean).join(' · '));
const destinationLabel = computed(() => {
  const cwd = currentSession.value?.cwd || selected.value?.cwd;
  return [sessionOrigin.value, cwd && projectFor(cwd).title, agent.value?.label || (agent.value && providerLabel(agent.value.provider))]
    .filter(Boolean).join(' / ');
});
const activePin = computed(() => selectedEntry.value && selected.value && pinIdentity(selectedEntry.value, selected.value.id));
const isPinned = computed(() => !!activePin.value && sessionPins.value.has(activePin.value));
function togglePin() {
  const id = activePin.value;
  if (!id || selectedMember.value) return;
  if (sessionPins.value.has(id)) sessionPins.value.delete(id);
  else sessionPins.value.add(id);
  writeAgentSessionPins(sourceDeviceId, props.roleId, sessionPins.value);
}
function taskState(task: PersonaAgentTask) {
  const entry = selectedEntry.value;
  return sessionState(task, Boolean(entry?.live), entry?.node.kind === 'local' || Boolean(entry?.node.online));
}
// Match the existing responsive history layout, including its resizable desktop panes.
const wideScreen = typeof window !== 'undefined' ? window.matchMedia?.('(min-width: 1201px)') : undefined;
const sidebar = ref(Boolean(wideScreen?.matches));
const membersCollapsed = ref(false);
const membersExpanded = computed(() => sidebar.value ? !membersCollapsed.value : membersOpen.value);
const showMembers = computed(() => membersAvailable.value && Boolean(selected.value) && (!sidebar.value || !membersCollapsed.value));
const memberToggle = ref<{ $el: HTMLElement }>();
function toggleMembers() {
  if (sidebar.value) {
    membersCollapsed.value = !membersCollapsed.value;
    if (membersCollapsed.value) memberToggle.value?.$el.focus();
  } else membersOpen.value = !membersOpen.value;
}
function updateLayout() {
  sidebar.value = Boolean(wideScreen?.matches);
  membersOpen.value = false;
}
wideScreen?.addEventListener('change', updateLayout);

const events = shallowRef<AgentHistoryEvent[]>([]), expanded = ref(new Set<string>());
const listElement = ref<HTMLElement>();
const layout = ref<{ scrollElement?: HTMLElement; restoreScroll(top: number): void }>();
const outbox = useAgentSessionOutbox();
const drafts = useAgentSessionDrafts();
const sessionOwner = computed(() => selectedEntry.value && currentSessionId.value
  ? JSON.stringify([sourceDeviceId, props.roleId, agentSessionDraftKey(selectedEntry.value, currentSessionId.value)]) : '');
const progressAvailable = computed(() => agent.value?.provider === 'dsh'
  || (agent.value?.provider === 'codex' && !agent.value.binding));
const progressEnabled = ref(readSessionProgress());
const showProgress = computed(() => progressEnabled.value && !!sessionOwner.value && progressAvailable.value);
const progressUnavailable = ref(false);
function toggleProgress(enabled: boolean | null) {
  progressEnabled.value = !!enabled;
  writeSessionProgress(progressEnabled.value);
}
// Don't rebuild a hidden tab's conversation for a preference change in another tab.
function syncProgress() {
  if (document.hidden) return;
  document.removeEventListener('visibilitychange', syncProgress);
  progressEnabled.value = readSessionProgress();
}
function progressChanged(event: StorageEvent) {
  if (event.key !== sessionProgressKey && event.key !== null) return;
  if (document.hidden) document.addEventListener('visibilitychange', syncProgress);
  else syncProgress();
}
if (typeof window !== 'undefined') window.addEventListener('storage', progressChanged);
type HistoryQueue = ReturnType<typeof dshWebChatEvents>;
const queue = shallowRef<HistoryQueue>([]);
const pending = computed(() => sessionOwner.value ? outbox.rows(sessionOwner.value) : []);
const historyProvider = computed(() => agent.value?.provider || '');
const history = computed(() => webChatHistory(historyProvider.value, events.value, queue.value, showProgress.value));
const messages = computed(() => webChatTimeline(history.value, pending.value).messages);
const followProgress = computed(() => showProgress.value && !progressUnavailable.value && currentSession.value
  && (taskState(currentSession.value) === 'running' || currentSession.value.active === undefined && !currentSession.value.state));
const displayRows = computed(() => sessionProgressRows(messages.value, !!followProgress.value));
// An earlier page can prepend updates, and a final reply replaces the pending row.
// Remember an update inside the group rather than its changing position or final ID.
function progressKey(updates: readonly { id: string }[]) {
  const anchor = expanded.value.size ? updates.find(update => expanded.value.has('progress:' + update.id)) : undefined;
  return 'progress:' + (anchor ?? updates[0]!).id;
}
// Format once per timeline or locale change, including when a progress group expands.
const dateFormats = computed(() => ({
  time: new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }),
  date: new Intl.DateTimeFormat(locale.value, { year: 'numeric', month: 'long', day: 'numeric' }),
  weekday: new Intl.DateTimeFormat(locale.value, { weekday: 'short' })
}));
const rowTimes = computed(() => {
  const formats = dateFormats.value;
  let previous = '';
  return displayRows.value.map(({ time }) => {
    const date = new Date(time);
    if (!Number.isFinite(date.getTime())) {
      previous = '';
      return {};
    }
    const day = date.toDateString();
    const heading = day !== previous ? formats.date.format(date) + ' ' + formats.weekday.format(date) : undefined;
    previous = day;
    return { heading, time: formats.time.format(date) };
  });
});
const unread = ref(false);
const awayFromLatest = ref(false);
const refreshing = ref(false);
const nearBottom = (pane: HTMLElement) => pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 28;
function showLatest() {
  const pane = layout.value?.scrollElement;
  if (pane) layout.value?.restoreScroll(pane.scrollHeight);
  unread.value = false;
  awayFromLatest.value = false;
}
watch(() => layout.value?.scrollElement, (pane, _, onCleanup) => {
  if (!pane) return;
  const update = () => {
    const distance = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
    if (distance <= 28) unread.value = false;
    awayFromLatest.value = distance > pane.clientHeight * .75;
  };
  pane.addEventListener('scroll', update, { passive: true });
  onCleanup(() => pane.removeEventListener('scroll', update));
}, { flush: 'post' });
const grouping = computed(() => groupAdjacentMessages(displayRows.value, message => message.id, (previous, next) =>
  !previous.instructionHeading && !next.instructionHeading && previous.role === next.role && !previous.updates && !next.updates
    && sameMessageGroupTime(Date.parse(previous.time) / 1000, Date.parse(next.time) / 1000)));
const olderHistory = ref<LoadOlderAgentHistory | null>(null);
const loadingTasks = computed(() => !entries.size && nodeLoading.value);
const readingHistory = ref<'latest' | 'older'>(), openingHistory = shallowRef<symbol>();
const loadingOlder = computed(() => readingHistory.value === 'older');
// A short first page may consist entirely of hidden progress. Keep the empty
// state out of the gap between that response and the first visible message.
const loadingHistory = computed(() => !!readingHistory.value || (!!openingHistory.value && !messages.value.length));
const historyError = ref(''), partialHistory = ref(false);

const canCompose = computed(() => props.active && selectedEntry.value?.live && currentSession.value && !currentSession.value.archived);
const manualKey = computed(() => canCompose.value && agent.value?.manualHandoff && sessionOwner.value
  ? 'copy:' + sessionOwner.value : undefined);
const composerTarget = computed(() => canCompose.value && agent.value && !manualKey.value && !currentSession.value?.readOnly
  && (!agent.value.services || agent.value.services.sendMessages === true)
  ? { key: sessionOwner.value, agent: agent.value, threadId: currentSessionId.value }
  : undefined);
/** Remote sessions are sent through the owning computer, never through this Manager. */
const composerRequest = computed<typeof fetch>(() => {
  const node = selectedEntry.value?.node;
  if ((node?.kind === 'peer' || node?.kind === 'instance') && node.deviceId) {
    const deviceId = node.deviceId;
    return (input, init) => typeof input === 'string' ? rawFetch(peerManagerPath(deviceId, input), init) : rawFetch(input, init);
  }
  return rawFetch;
});
function enqueue(target: WebChatTarget, text: string, files: File[]) {
  void outbox.enqueue(target, text, files, composerRequest.value, messages.value.at(-1)?.id);
  void nextTick(() => { if (sessionOwner.value === target.key) showLatest(); });
}

function actOnMessage(id: string) {
  const target = composerTarget.value;
  if (target) void outbox.act(target, id, composerRequest.value);
}
function editUndelivered(id: string) {
  const key = composerTarget.value?.key;
  if (!key) return;
  const row = outbox.rows(key).find(item => item.deliveryId === id);
  if (!row || !['retry', 'failed'].includes(row.state)) return;
  const draft = drafts.get(key);
  if (draft?.text || draft?.files.length) {
    draft.message = '请先处理输入框中的草稿。';
    return;
  }
  drafts.set(key, { text: row.text, files: [], message: '请重新选择附件后发送。' });
  outbox.remove(key, new Set([id]));
}

// When a delayed receipt gains a second line, keep a reader at the bottom only if already there.
watch(() => pending.value.map(row => row.state).join(), () => {
  const pane = layout.value?.scrollElement, key = sessionOwner.value;
  if (pane && nearBottom(pane)) void nextTick(() => { if (key === sessionOwner.value) showLatest(); });
});

// One passive lookup for a missing response, including after a reload. Never retry here.
watch([() => composerTarget.value?.key, () => pending.value.filter(row => row.state === 'uncertain').map(row => row.deliveryId).join(',')],
  ([, ids], _, cleanup) => {
  const target = composerTarget.value;
  if (!target || !ids || typeof document === 'undefined') return;
  const check = () => {
    if (document.hidden || composerTarget.value?.key !== target.key) return;
    document.removeEventListener('visibilitychange', check);
    for (const id of ids.split(',')) void outbox.check(target, id, composerRequest.value);
  };
  const timer = setTimeout(() => {
    if (document.hidden) document.addEventListener('visibilitychange', check);
    else check();
  }, 3000);
  cleanup(() => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', check);
  });
}, { immediate: true });

// Follow the visible conversation only. Receipt checks and public progress share one reader.
const followKey = computed(() => {
  if (!props.active || !selectedEntry.value?.live || agent.value?.services && !agent.value.services.readMessageHistory) return '';
  if (followProgress.value) return JSON.stringify([sessionOwner.value, 'progress']);
  const ids = messages.value.flatMap(({ progress }) => progress &&
    (progress.state === 'processing' || progress.state === 'queued' ||
      progress.state === 'accepted' && !history.value.confirmed.has(progress.deliveryId))
    ? [progress.deliveryId] : []);
  return ids.length ? JSON.stringify([sessionOwner.value, ...ids]) : '';
});
watch(followKey, (key, _, onCleanup) => {
  if (!key || typeof document === 'undefined') return;
  const progress = followProgress.value;
  const delays = [650, 1800, 4000, 8000, 16000, 30000, 60000];
  let timer: ReturnType<typeof setTimeout>, index = 0, disposed = false, reading = false;
  const schedule = () => {
    if (disposed || reading || (!progress && index === delays.length) || document.hidden) return;
    timer = setTimeout(async () => {
      if (disposed || document.hidden) return;
      if (!historyRequest) {
        reading = true;
        const previous = events.value;
        const ok = await loadHistory(false, true);
        reading = false;
        // Idle progress checks back off to 12 s. Directory events still refresh immediately.
        if (progress && ok) index = previous === events.value ? Math.min(index + 1, 2) : 0;
        else index++;
      }
      schedule();
    }, progress ? Math.min(3000 * 2 ** index, 30000) : delays[index]);
  };
  const visibility = () => { clearTimeout(timer); if (!document.hidden) schedule(); };
  document.addEventListener('visibilitychange', visibility);
  onCleanup(() => { disposed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', visibility); });
  schedule();
}, { immediate: true });
let nodeRequest: AbortController | undefined, memberRequest: AbortController | undefined;
let historyRequest: (AbortController & { queue: HistoryQueue; includeProgress: boolean; polling: boolean; more: boolean }) | undefined;
let hasProgressPage = false;

// A final reply can be the only change after an empty snapshot. Keep one
// invalidation while this owner is hidden or already reading, including paging.
let historyDirty = false;
function refreshChangedHistory() {
  if (!historyDirty || historyRequest || !props.active || !selectedEntry.value?.live) return;
  if (document.hidden) {
    document.addEventListener('visibilitychange', refreshChangedHistory, { once: true });
    return;
  }
  historyDirty = false;
  void loadHistory(false, true);
}
watch([sessionOwner, () => selectedEntry.value?.live, () => props.active,
  () => currentSession.value?.updatedAt, () => currentSession.value?.active, () => currentSession.value?.lastMessageTime],
([key, live, active], [previous, wasLive, wasActive]) => {
  if (!key || key !== previous || !active || !wasActive || !live || !wasLive || typeof document === 'undefined') return;
  historyDirty = true;
  refreshChangedHistory();
}, { flush: 'post' });
function cancelHistory() {
  historyRequest?.abort();
  historyRequest = undefined;
  historyDirty = false;
  openingHistory.value = readingHistory.value = undefined;
  refreshing.value = false;
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', refreshChangedHistory);
}

// A short-lived preview of the latest page only. Never retain a reader, an older
// page, or outbox state. The first live response replaces this preview in full.
const previews = new Map<string, { events: AgentHistoryEvent[]; queue: HistoryQueue; progress: boolean; expires: number }>();
let previewing = false;
function rememberPage(key: string, page: AgentHistoryEvent[], pendingQueue: HistoryQueue, progress: boolean) {
  previews.delete(key);
  if (!page.length || page.length > 200 || pendingQueue.length > 200) return;
  // Skip large inline media and transcripts. Image handles are inexpensive.
  let characters = 0;
  for (const row of page) {
    characters += row.text.length;
    if (characters > 256_000 || row.attachments?.some(file => file.url?.startsWith('data:'))) return;
  }
  if (previews.size >= 5) previews.delete(previews.keys().next().value!);
  previews.set(key, { events: page, queue: pendingQueue, progress, expires: Date.now() + 60_000 });
}
/** One continuation per Agent endpoint; a refresh or a newer page cancels the previous one. */
const moreRequests = new Map<string, AbortController>();
// An empty role is the standalone Agent page and has its own pins, selection and cached overview.
let scopeInitialized = false;
let loadedRole = '';
function storeOverview() {
  writeAgentSessionOverview(sourceDeviceId, loadedRole, { nodes: nodes.value, pages: [...entries.values()] });
}

function restoreOverview(roleId: string) {
  const saved = readAgentSessionOverview(sourceDeviceId, roleId);
  selection.value = readAgentSessionSelection(sourceDeviceId, roleId, saved?.selection);
  if (selection.value) {
    if (saved?.selection) writeAgentSessionSelection(sourceDeviceId, roleId, selection.value);
  }
  if (!saved) return;
  nodes.value = [...saved.nodes];
  for (const page of saved.pages) entries.set(page.key, { ...page, tasks: [...page.tasks], loading: false, error: '', live: false });
}

let directory: SessionDirectory | undefined;
let wake: ReturnType<typeof setTimeout> | undefined;
let dirty = false;
let subscription: EventSource | undefined;

function directoryChanged() {
  if (!props.active) return;
  if (nodeRequest) { dirty = true; return; }
  clearTimeout(wake);
  wake = setTimeout(() => { wake = undefined; void syncDirectory(); }, 70);
}
function stopDirectoryReads() {
  clearTimeout(wake);
  wake = undefined;
  dirty = false;
  nodeRequest?.abort();
  nodeRequest = undefined;
  nodeLoading.value = false;
  for (const request of moreRequests.values()) request.abort();
  moreRequests.clear();
}
function closeDirectory() {
  stopDirectoryReads();
  subscription?.close();
  subscription = undefined;
}
function discardDeniedDirectory(status: unknown) {
  if (!previewAccessDenied(status)) return false;
  // A late overview or page must not restore a preview after access was withdrawn.
  stopDirectoryReads();
  directory = undefined;
  previews.clear();
  entries.clear(); nodes.value = [localNode]; deviceResults.clear(); selection.value = undefined;
  writeAgentSessionOverview(sourceDeviceId, loadedRole, undefined);
  if (status !== 404) writeAgentSessionSelection(sourceDeviceId, loadedRole, null);
  return true;
}

function projectDevice(id: string) {
  const group = directory?.groups.get(id);
  if (!group) return;
  const { node, sources } = group;
  const retained = new Set<string>();
  let partial = false;
  for (const source of sources) {
    const agent = directoryAgent(node, source, localSessionManifests.value);
    if (!agent || source.state === 'unsupported') continue;
    // A host provider can only be addressed directly when its binding is unique.
    if (node.kind !== 'instance' && sources.some(other => other !== source && other.provider === source.provider)) continue;
    const key = entryKey(id, agent.key);
    retained.add(key);
    const previous = entries.get(key);
    const replaced = previous && (previous.agent.provider !== agent.provider ||
      (previous.sourceId !== undefined && previous.sourceId !== source.sourceId));
    if (replaced && selection.value?.entry === key) selection.value = undefined;
    const cached = replaced ? undefined : previous;
    if (!Array.isArray(source.items) || (!source.items.length && source.hasMore)) {
      partial = true;
      if (cached) cached.live = false;
      else entries.delete(key);
      continue;
    }
    const tasks = source.items.map(displayTask);
    let nextOffset = source.hasMore ? 0 : null;
    if (cached && source.hasMore) {
      const ids = new Set(tasks.map(row => row.id));
      const selectedId = selection.value?.entry === key ? selection.value.taskId : undefined;
      for (const row of cached.tasks) {
        if (!ids.has(row.id) && (cached.paged || row.id === selectedId)) tasks.push(row);
      }
      if (cached.paged) nextOffset = cached.nextOffset;
    }
    if (!tasks.length) { entries.delete(key); continue; }
    const live = source.state === 'ready';
    partial ||= !live;
    entries.set(key, { key, agent, node, tasks, sourceId: source.sourceId, live,
      paged: cached?.paged && source.hasMore, nextOffset, readAt: source.observedAt ?? 0, loading: false, error: '' });
  }
  const complete = node.deviceId ? directory?.peerReady : directory?.ready;
  for (const [key, entry] of entries) {
    if (entry.node.id !== id || retained.has(key)) continue;
    if (complete) entries.delete(key);
    else entry.live = false;
  }
  deviceResults.set(id, partial || !complete ? 'partial' : retained.size ? 'ready' : 'no-agents');
}

function applyDirectory(snapshot: SessionDirectory) {
  directory = snapshot;
  const fresh = [...snapshot.groups.values()].map(group => group.node);
  if (!snapshot.groups.has('local')) fresh.unshift(localNode);
  for (const old of nodes.value) {
    if (old.id === 'local' || snapshot.groups.has(old.id)) continue;
    if (!(old.deviceId ? snapshot.peerReady : snapshot.ready)) fresh.push(old);
    else deviceResults.delete(old.id);
  }
  nodes.value = fresh;
  const visible = new Set(fresh.map(node => node.id));
  for (const [key, entry] of entries) {
    if (!visible.has(entry.node.id)) entries.delete(key);
    else if (!snapshot.groups.has(entry.node.id)) entry.live = false;
  }
  // One overview already contains all devices. Project it locally, without per-device requests.
  for (const id of snapshot.groups.keys()) projectDevice(id);
  if (sourceFilter.value && !visible.has(sourceFilter.value)) sourceFilter.value = '';
  storeOverview();
}
// A completion links to an owner and a thread, not the last session cached by the browser.
function requestedSession() {
  const { sessionSource, thread } = route?.query ?? {};
  return typeof sessionSource === 'string' && sessionSource && typeof thread === 'string' && thread
    ? { source: sessionSource, thread } : undefined;
}
let pendingSession = requestedSession();
async function followCompletion(snapshot: SessionDirectory, signal: AbortSignal) {
  const link = pendingSession;
  if (!link) return;
  const owner = [...snapshot.groups.values()].find(group => group.sources.some(source => source.sourceId === link.source));
  if (owner) {
    resetFilters();
    const entry = [...entries.values()].find(item => item.sourceId === link.source && item.node.id === owner.node.id);
    if (entry?.live) {
      if (entry.nextOffset !== null && !entry.tasks.some(task => task.id === link.thread)) {
        const query = new URLSearchParams({ q: link.thread, provider: entry.agent.provider });
        // The overview is already usable. A stalled completion lookup must release the refresh slot.
        const lookup = directoryReadSignal(signal);
        let response: Response, body;
        try {
          response = await rawFetch('/api/agent/thread-directory?' + query, { signal: lookup });
          body = response.ok ? await response.json() : undefined;
        } catch (error) {
          if (signal.aborted || pendingSession !== link) return;
          if (!lookup.aborted) throw error;
          nodeError.value = t('会话更新超时，请刷新重试。');
          return;
        }
        if (signal.aborted || pendingSession !== link) return;
        if (discardDeniedDirectory(response.status)) {
          nodeError.value = t(response.status === 404 ? "Agent 会话目录暂时不可用。" : "Agent 会话目录访问受限。");
          return;
        }
        const row = body?.data?.threads?.find((item: PersonaAgentTask & { sourceId: string }) =>
          item.sourceId === link.source && item.id === link.thread);
        if (row && !entry.tasks.some(task => task.id === row.id)) entry.tasks.push(displayTask(row));
      }
      if (entry.tasks.some(task => task.id === link.thread)) {
        chooseRoot(entry.key + SEPARATOR + link.thread);
        return;
      }
    }
  }
  nodeError.value = '原会话暂不可用，请检查设备连接。';
}

async function syncDirectory() {
  if (!props.active || nodeRequest) return;
  clearTimeout(wake); wake = undefined;
  const request = new AbortController();
  nodeRequest = request;
  nodeLoading.value = !entries.size;
  try {
    const snapshot = await readSessionDirectory(rawFetch, request.signal);
    if (request.signal.aborted) return;
    nodeError.value = '';
    applyDirectory(snapshot);
    if (pendingSession) await followCompletion(snapshot, request.signal);
  } catch (error) {
    if (request.signal.aborted) return;
    const status = (error as { status?: number })?.status;
    discardDeniedDirectory(status);
    if (status !== 401 && status !== 403) {
      // A missed invalidation must recover even if the next snapshot stays unchanged.
      wake = setTimeout(() => { wake = undefined; void syncDirectory(); }, 5000);
    }
    if (!entries.size) nodeError.value = error instanceof DOMException && error.name === 'TimeoutError'
      ? t('会话更新超时，请刷新重试。') : userFacingError(error);
  } finally {
    if (nodeRequest === request) {
      nodeRequest = undefined;
      nodeLoading.value = false;
      if (dirty) { dirty = false; directoryChanged(); }
    }
  }
}
watch(localSessionManifests, () => {
  if (props.active && directory) projectDevice('local');
});

async function loadMore(entry: SessionEntry) {
  if (!entry.sourceId || entry.loading || entry.nextOffset === null) return;
  entry.loading = true; entry.error = '';
  const key = entry.key, offset = entry.nextOffset;
  const request = new AbortController();
  moreRequests.set(key, request);
  try {
    const page = await moreDirectoryTasks(rawFetch, entry.node, entry.agent.provider, entry.sourceId, offset, request.signal);
    // A refresh, a role change or a newer page read replaces the entry; late rows must not land there.
    if (request.signal.aborted || entries.get(key) !== entry) return;
    entry.tasks = [...new Map([...entry.tasks, ...page.items].map(task => [task.id, task])).values()];
    entry.paged = true;
    entry.nextOffset = page.nextOffset;
  } catch (error) {
    if (request.signal.aborted || entries.get(key) !== entry) return;
    if (discardDeniedDirectory((error as { status?: number })?.status)) nodeError.value = userFacingError(error);
    else entry.error = userFacingError(error);
  } finally {
    if (moreRequests.get(key) === request) moreRequests.delete(key);
    entry.loading = false;
  }
}
async function loadMembers(mode: 'initial' | 'refresh' | 'more' = 'refresh') {
  const owner = agent.value, sessionId = selection.value?.taskId;
  if (!owner || !sessionId || !membersAvailable.value || !selectedEntry.value?.live) return;
  const more = mode === 'more';
  if (more && memberOffset.value === null) return;
  memberRequest?.abort(); const request = new AbortController(); memberRequest = request;
  memberRead.value = mode; memberError.value = '';
  try {
    const page = await clientFor(selectedEntry.value!.node).members(owner, sessionId, more ? memberOffset.value ?? 0 : 0, request.signal);
    if (request.signal.aborted) return;
    members.value = [...new Map([...(more ? members.value : []), ...page.items].map(item => [item.id, item])).values()];
    memberOffset.value = page.nextOffset;
    if (selectedMember.value) selectedMember.value = members.value.find(item => item.id === selectedMember.value!.id) || selectedMember.value;
  } catch (error) { if (!request.signal.aborted) memberError.value = userFacingError(error); }
  finally {
    if (memberRequest === request) {
      memberRequest = undefined;
      memberRead.value = '';
    }
  }
}

function chooseRoot(key: string) {
  const sharedRow = shared?.byKey.value.get(key);
  if (sharedRow) { openShared(sharedRow); return; }
  pendingSession = undefined;
  const at = key.lastIndexOf(SEPARATOR);
  const entry = key.slice(0, at), taskId = key.slice(at + 1);
  if (!entries.has(entry)) return;
  selectedMember.value = undefined;
  membersOpen.value = false;
  selection.value = { entry, taskId };
  writeAgentSessionSelection(sourceDeviceId, loadedRole, selection.value);
}
function chooseMember(task: PersonaAgentTask) { selectedMember.value = task; membersOpen.value = false; }
function back() { if (selectedMember.value) selectedMember.value = undefined; else selection.value = undefined; }
function toggle(id: string) {
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  expanded.value = next;
}

// Keep the visible text below the sticky heading when history or progress changes.
function captureReadingPosition(more = false) {
  const pane = layout.value?.scrollElement;
  if (!pane || (!more && nearBottom(pane))) return showLatest;
  const list = listElement.value;
  if (!list) return;
  const top = list.closest('.session-body')?.querySelector('.session-heading')?.getBoundingClientRect().bottom
    ?? chatHistoryViewport(pane).top;
  // Search direct children in reading order. A full selector scan here would
  // visit every Markdown node on each poll, including offscreen code blocks.
  function firstVisible(parent: Element) {
    const rows = parent.children;
    let low = 0, high = rows.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (rows[mid]!.getBoundingClientRect().bottom <= top) low = mid + 1;
      else high = mid;
    }
    return rows.item(low);
  }
  let row = firstVisible(list);
  while (row && !row.matches('.session-message, .session-instruction')) row = row.nextElementSibling;
  const bubble = row?.querySelector('.bubble');
  const content = (bubble && firstVisible(bubble)) ?? row;
  // Anchor the update the reader sees even if an earlier page extends the same group.
  const body = content?.matches('.session-progress-group') ? firstVisible(content) ?? content : content;
  if (!body) return;
  const before = body.getBoundingClientRect().top;
  return () => {
    if (!body.isConnected) return;
    const delta = body.getBoundingClientRect().top - before;
    if (delta) layout.value?.restoreScroll(pane.scrollTop + delta);
  };
}

function loadSessionImage(id: string, signal: AbortSignal) {
  const node = selectedEntry.value?.node, owner = agent.value, task = currentSessionId.value;
  if (!node || owner?.provider !== 'codex' || !task) throw new Error('Session unavailable');
  return clientFor(node).historyImage(owner, task, id, signal);
}

async function loadHistory(more = false, background = false) {
  const owner = agent.value, sessionId = currentSessionId.value, loadOlder = olderHistory.value, node = selectedEntry.value?.node;
  if (!props.active || !owner || !sessionId || !node || !selectedEntry.value?.live || (more && (!loadOlder || (historyRequest && !historyRequest.polling)))) return;
  if (owner.services && owner.services.readMessageHistory !== true) {
    historyError.value = '该 Agent 端尚未提供会话历史读取能力。';
    return;
  }
  const includeProgress = showProgress.value;
  if (!more && historyRequest && !historyRequest.more && !historyRequest.polling && historyRequest.includeProgress === includeProgress) return;
  if (more && historyRequest?.polling) historyDirty = true;
  historyRequest?.abort();
  const polling = background && !more && !previewing && !!events.value.length;
  const request = Object.assign(new AbortController(), { queue: [] as HistoryQueue, includeProgress, polling, more }), key = sessionOwner.value;
  let unsupported = false;
  historyRequest = request;
  readingHistory.value = more ? 'older' : background && messages.value.length ? undefined : 'latest';
  refreshing.value = !background || !!pending.value.length;
  try {
    const client = clientFor(node);
    const page = more && loadOlder ? await loadOlder(request.signal)
      : await latestAgentConversationPage(owner.provider, async (cursor, signal) => {
        // A previous page's reader can outlive a change of the global display preference.
        signal.throwIfAborted();
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
        const raw = await client.history(owner, sessionId, cursor, deadline, true, polling && !cursor,
          historyRequest?.includeProgress ?? includeProgress);
        deadline.throwIfAborted();
        if (includeProgress && owner.provider === 'codex' && !raw.includesProgress) unsupported = true;
        // An older page uses its own signal, even though its reader was created on the first request.
        if (historyRequest?.signal === signal && !signal.aborted && owner.provider === 'dsh') {
          historyRequest.queue.push(...dshWebChatEvents(raw));
        }
        return raw;
      }, request.signal);
    if (request.signal.aborted || key !== sessionOwner.value) return;
    const replacing = previewing;
    previewing = false;
    const merged = mergeBySequence(events.value, page.events, replacing);
    const nextQueue = mergeBySequence(queue.value, request.queue, replacing);
    const initial = !events.value.length && !queue.value.length;
    // Share the normalized initial arrays with the preview. Later snapshots
    // retain only the new page, never the accumulated scrollback.
    if (!more && (initial || replacing)) rememberPage(key, merged, nextQueue, includeProgress);
    else if (!more && !(polling && owner.provider === 'dsh' && !includeProgress)) {
      rememberPage(key, page.events, request.queue, includeProgress);
    }
    const progressPage = !more && includeProgress && owner.provider === 'codex';
    const firstProgressPage = progressPage && !hasProgressPage;
    if (progressPage) {
      progressUnavailable.value = unsupported;
      hasProgressPage = !unsupported;
    } else if (!includeProgress && merged !== events.value) hasProgressPage = false;
    const unchanged = merged === events.value && nextQueue === queue.value;
    if (polling && unchanged && !firstProgressPage && !historyError.value && !page.partial && !pending.value.length) return true;
    const restore = initial ? showLatest : captureReadingPosition(more && !background);
    const prior = messages.value.at(-1)?.id;
    queue.value = nextQueue;
    events.value = merged;
    if (initial || replacing || more || firstProgressPage) olderHistory.value = page.older;
    partialHistory.value = page.partial || (more || background) && partialHistory.value;
    historyError.value = '';
    outbox.reconcile(key, history.value);
    await nextTick();
    if (request.signal.aborted || key !== sessionOwner.value) return;
    restore?.();
    if (restore !== showLatest && !more && !firstProgressPage && prior !== messages.value.at(-1)?.id) unread.value = true;
    return true;
  } catch (error) {
    if (request.signal.aborted || key !== sessionOwner.value) return;
    const status = (error as { status?: number })?.status;
    if (status === 401 || status === 403 || status === 404) {
      historyDirty = false;
      if (status === 404) previews.delete(key);
      else previews.clear();
      previewing = false;
      hasProgressPage = false;
      events.value = []; queue.value = []; olderHistory.value = null;
      if (status !== 404) outbox.remove(key, new Set(pending.value.map(row => row.deliveryId)));
    }
    if (!background || previewing || !messages.value.length) historyError.value = userFacingError(error);
  } finally {
    if (historyRequest === request) {
      historyRequest = undefined;
      readingHistory.value = undefined;
      refreshing.value = false;
      refreshChangedHistory();
    }
  }
}

async function openConversation(key: string) {
  const opening = Symbol();
  openingHistory.value = opening;
  try {
    if (!(await loadHistory(false, previewing && !!messages.value.length))) return;
    // A native page can contain only a single collapsed group of updates. Paint
    // that first, then fill a short pane without scanning the whole transcript.
    for (let count = 0; count < 2; count++) {
      const pane = layout.value?.scrollElement;
      if (opening !== openingHistory.value || key !== sessionOwner.value || !pane?.clientHeight || pane.scrollHeight > pane.clientHeight
        || !olderHistory.value || historyRequest || document.hidden) break;
      if (!(await loadHistory(true, true))) break;
    }
  } finally {
    if (openingHistory.value === opening) openingHistory.value = undefined;
  }
}

watch([() => route?.query.sessionSource, () => route?.query.thread], () => {
  pendingSession = requestedSession();
  if (!pendingSession || !props.active) return;
  selection.value = undefined;
  directoryChanged();
});
watch(() => [props.roleId, props.active], () => {
  closeDirectory();
  cancelHistory(); memberRequest?.abort();
  if (!props.active) return;
  if (!scopeInitialized || loadedRole !== props.roleId) {
    directory = undefined;
    previews.clear();
    sessionPins.value = readAgentSessionPins(sourceDeviceId, props.roleId);
    resetFilters(); nextSource.value = undefined;
    entries.clear(); deviceResults.clear(); nodeError.value = '';
    selection.value = undefined; events.value = []; members.value = [];
    loadedRole = props.roleId;
    scopeInitialized = true;
    nodes.value = [localNode];
    if (!pendingSession) restoreOverview(loadedRole);
  } else if (currentSessionId.value && selectedEntry.value?.live) {
    if (events.value.length && !previewing) void loadHistory(false, true);
    else void openConversation(sessionOwner.value);
  }
  subscription = managerEventSource('/api/events');
  subscription.addEventListener('agent_thread_directory_changed', directoryChanged);
  subscription.addEventListener('ready', directoryChanged);
  void syncDirectory();
}, { immediate: true });
watch([() => selection.value?.entry, () => selection.value?.taskId, () => selectedEntry.value?.live], () => {
  memberRequest?.abort();
  selectedMember.value = undefined; members.value = []; memberOffset.value = null; memberError.value = '';
});
watch([() => props.active, membersVisible, () => selection.value?.entry, () => selection.value?.taskId, () => selectedEntry.value?.live, membersAvailable], (_, __, cleanup) => {
  if (!props.active || !membersVisible.value || !membersAvailable.value || !selectedEntry.value?.live) return;
  // Keep a rapid pass through the list from scanning every thread's children.
  memberRead.value = 'initial';
  const timer = setTimeout(() => { void loadMembers('initial'); }, 140);
  cleanup(() => {
    clearTimeout(timer);
    memberRequest?.abort();
    memberRequest = undefined;
    memberRead.value = '';
  });
}, { flush: 'post' });
watch([sessionOwner, () => selectedEntry.value?.live], ([key], [previous]) => {
  cancelHistory();
  progressUnavailable.value = false;
  if (key !== previous) {
    hasProgressPage = false;
    const saved = previews.get(key);
    const preview = saved && saved.expires > Date.now() && saved.progress === showProgress.value
      && selectedEntry.value?.live && (!agent.value?.services || agent.value.services.readMessageHistory) ? saved : undefined;
    previewing = !!preview;
    events.value = preview?.events ?? []; queue.value = preview?.queue ?? [];
    unread.value = awayFromLatest.value = false; olderHistory.value = null;
    if (preview) void nextTick(() => { if (key === sessionOwner.value) showLatest(); });
  }
  historyError.value = ''; partialHistory.value = false; expanded.value = new Set();
  if (props.active && currentSessionId.value && selectedEntry.value?.live) void openConversation(key);
});
watch([sessionOwner, showProgress], ([key, enabled], [previous, wasEnabled], cleanup) => {
  if (!key || key !== previous || enabled === wasEnabled || !props.active) return;
  const restore = captureReadingPosition();
  void nextTick(() => { if (key === sessionOwner.value && enabled === showProgress.value) restore?.(); });
  // DSH already supplies complete turns. Hiding updates and reopening a loaded
  // Codex page are local operations. Coalesce rapid clicks before fetching a missing page.
  if (!enabled || historyProvider.value !== 'codex' || hasProgressPage || historyRequest?.includeProgress) return;
  const reveal = () => {
    if (document.hidden) {
      document.addEventListener('visibilitychange', reveal, { once: true });
      return;
    }
    if (!hasProgressPage && !historyRequest?.includeProgress && props.active && selectedEntry.value?.live) void loadHistory();
  };
  const timer = setTimeout(reveal, 120);
  cleanup(() => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', reveal);
  });
});
onBeforeUnmount(() => {
  window.removeEventListener('storage', progressChanged);
  document.removeEventListener('visibilitychange', syncProgress);
  wideScreen?.removeEventListener('change', updateLayout);
  closeDirectory();
  cancelHistory(); memberRequest?.abort();
});
</script>

<template>
  <section class="agent-session-history">
    <HistoryConversationLayout :items="visibleItems" flat-sessions ref="layout" search-label="搜索会话或任务"
      reveal-selected :selected="selection ? selection.entry + '\u0000' + selection.taskId : ''"
      v-model:search="query" :loading="loadingTasks" :detail-open="Boolean(selected)" :has-details="showMembers"
      details-title="子 Agent" v-model:info-open="membersOpen" @details-visible="membersVisible=$event" @select="chooseRoot" @back="back" @search="visibleItems.length === 1 && chooseRoot(visibleItems[0].key)">
      <template #list-actions>
        <v-btn variant="text" size="small" icon="mdi-filter-variant" :aria-label="t('筛选会话')" :title="t('筛选会话')" :aria-expanded="filtersOpen"
          :color="sourceFilter || secondaryStatus || filtersOpen ? 'primary' : undefined" @click="filtersOpen = !filtersOpen" />
        <v-btn icon="mdi-refresh" variant="text" size="small" :loading="nodeLoading" :aria-label="t('刷新节点')" :title="t('刷新节点')" @click="syncDirectory(); shared?.refresh(true)" />
      </template>
      <template #list-notice>
        <div class="flat-filters" role="group" :aria-label="t('会话状态')">
          <button type="button" v-for="key in mainFilters" :key="key" :aria-pressed="statusFilter === key" @click="statusFilter = key">
            {{ t(key === 'all' ? '全部' : sessionLabels[key]) }}
          </button>
        </div>
        <div class="flat-source" v-if="filtersOpen">
          <v-autocomplete :model-value="sourceFilter || null" :items="deviceItems" :label="t('全部设备')" clearable
            density="compact" hide-details @update:model-value="sourceFilter = $event || ''" />
          <v-autocomplete v-model="statusFilter" :items="statusOptions" :label="t('会话状态')" density="compact" hide-details />
          <span v-if="sourceFilter && deviceStatus.get(sourceFilter) && (!items.length || deviceResults.get(sourceFilter) !== 'ready')">{{ t(deviceStatus.get(sourceFilter) || '') }}</span>
        </div>
        <div v-else-if="sourceFilter || secondaryStatus" class="active-session-filters">
          <v-chip v-if="sourceFilter" size="small" closable :close-label="t('清除筛选')" @click:close="sourceFilter = ''">
            <span data-no-i18n>{{ deviceItems.find(item => item.value === sourceFilter)?.title }}</span>
          </v-chip>
          <v-chip v-if="secondaryStatus && statusFilter !== 'all'" size="small" closable :close-label="t('清除筛选')" @click:close="statusFilter = 'all'">{{ t(sessionLabels[statusFilter]) }}</v-chip>
        </div>
        <v-btn v-if="!visibleItems.length && (sourceFilter || statusFilter !== 'all')" variant="text" size="small" @click="resetFilters">{{ t('清除筛选') }}</v-btn>
        <div v-if="nodeError" class="session-notices">
          <v-alert type="warning" variant="tonal" density="compact" class="mx-2 mb-1">{{ nodeError }}</v-alert>
        </div>
      </template>
      <template #list-footer>
        <div v-if="moreEntry" class="flat-source">
          <v-autocomplete v-if="moreOptions.length > 1" :label="t('加载来源')" :items="moreOptions" :model-value="moreEntry.key"
            density="compact" hide-details @update:model-value="nextSource = $event" />
          <v-btn block variant="text" size="small" :loading="moreEntry.loading" @click="loadMore(moreEntry)">{{ t('加载更多会话') }}</v-btn>
          <span v-if="moreEntry.error" role="alert">{{ moreEntry.error }}</span>
        </div>
      </template>
      <div v-if="currentSession" :key="sessionOwner" class="session-body">
        <header class="session-heading">
          <v-btn class="session-list-back" icon="mdi-arrow-left" size="small" variant="text" :aria-label="t('返回会话')" @click="back" />
          <AgentAvatar v-if="agent?.provider" :provider="agent.provider" :size="26" />
          <div class="session-heading-text">
            <div class="session-heading-title">
              <h3 data-no-i18n :title="sessionTitle(currentSession)">{{ sessionTitle(currentSession) }}</h3>
              <span class="session-member-state" :class="taskState(currentSession)" :title="t('Agent 状态')">
                {{ t(sessionLabels[taskState(currentSession)]) }}
              </span>
            </div>
            <div class="session-cwd" data-no-i18n :title="sessionSubtitle">{{ destinationLabel }}</div>
          </div>
          <div class="session-tools">
            <v-switch v-if="progressAvailable" class="session-progress" :model-value="showProgress"
              :label="t('查看过程')" :title="t('适用于此浏览器中所有支持查看过程的会话')"
              :aria-description="t('适用于此浏览器中所有支持查看过程的会话')" color="primary" density="compact" hide-details inset
              :disabled="!selectedEntry?.live || !!agent?.services && !agent.services.readMessageHistory"
              @update:model-value="toggleProgress" />
            <v-btn v-if="alsoShared" variant="tonal" color="primary" size="small" prepend-icon="mdi-account-group-outline"
              :title="t('查看共享会话和成员发言')" @click="openShared(alsoShared)">{{ t('共享') }}</v-btn>
            <v-btn v-if="!selectedMember" :icon="isPinned ? 'mdi-pin' : 'mdi-pin-outline'" variant="text" size="small"
              :color="isPinned ? 'primary' : undefined" :aria-pressed="isPinned" :disabled="!activePin"
              :aria-label="t(isPinned ? '取消置顶' : '置顶会话')" :title="t(isPinned ? '取消置顶' : '置顶会话')" @click="togglePin" />
            <v-dialog max-width="460" scrollable :aria-label="t('会话信息')">
              <template #activator="{ props: activator }">
                <v-btn v-bind="activator" icon="mdi-information-outline" variant="text" size="small" :aria-label="t('会话信息')" :title="t('会话信息')" />
              </template>
              <template #default="{ isActive }">
                <v-card class="session-info">
                  <v-card-title class="session-info-title">
                    {{ t('会话信息') }}
                    <v-btn variant="text" size="small" icon="mdi-close" :aria-label="t('关闭')" @click="isActive.value = false" />
                  </v-card-title>
                  <v-card-text>
                    <strong data-no-i18n>{{ sessionTitle(currentSession) }}</strong>
                    <dl>
                      <dt>{{ t('来源') }}</dt><dd data-no-i18n>{{ sessionOrigin }}</dd>
                      <dt>{{ t('Agent 端') }}</dt><dd data-no-i18n>{{ agent?.label || (agent && providerLabel(agent.provider)) }}</dd>
                      <dt>{{ t('状态') }}</dt><dd>{{ t(sessionLabels[taskState(currentSession)]) }}</dd>
                      <template v-if="currentSession.cwd"><dt>{{ t('工作目录') }}</dt><dd data-no-i18n>{{ currentSession.cwd }}</dd></template>
                      <dt>{{ t('会话标识') }}</dt><dd data-no-i18n>{{ currentSession.id }}</dd>
                    </dl>
                  </v-card-text>
                </v-card>
              </template>
            </v-dialog>
            <v-btn icon="mdi-refresh" variant="text" size="small" :disabled="loadingHistory"
              :loading="loadingHistory && !loadingOlder && !!messages.length"
              :aria-label="t('刷新会话历史')" :title="t('刷新会话历史')" @click="loadHistory()" />
            <v-btn v-if="membersAvailable" ref="memberToggle" icon="mdi-source-branch" variant="text" size="small"
              :aria-label="t(membersExpanded ? '收起子 Agent' : '查看子 Agent')" :title="t(membersExpanded ? '收起子 Agent' : '查看子 Agent')"
              :aria-expanded="membersExpanded" @click="toggleMembers" />
          </div>
        </header>
        <div v-if="selectedMember && selected" class="session-parent-link">
          <v-btn variant="text" color="primary" size="small" prepend-icon="mdi-arrow-left" @click="selectedMember=undefined">{{ t('返回主会话') }}</v-btn>
          <span data-no-i18n>{{ sessionTitle(selected) }}</span>
        </div>
        <v-alert v-if="selectedEntry && selectedEntry.node.kind !== 'local'" type="info" variant="tonal" density="compact" class="session-remote-note">
          {{ t('该会话位于远端节点') }} {{ agentNodeLabel(selectedEntry.node) }}，{{ t('发送会投递到远端电脑。') }}
        </v-alert>
        <v-alert v-if="historyError" type="error" variant="tonal" density="compact" class="mb-4">{{ historyError }}</v-alert>
        <v-alert v-else-if="showProgress && progressUnavailable" type="info" variant="tonal" density="compact">{{ t('这台电脑上的 Codex 插件暂不支持查看过程。') }}</v-alert>
        <v-alert v-else-if="partialHistory" type="info" variant="tonal" density="compact" class="mb-4">{{ t('已读取最近一部分历史，可继续加载更早消息。') }}</v-alert>
        <div class="session-messages" :aria-busy="loadingHistory">
          <div v-if="loadingHistory && !messages.length" class="session-skeleton" role="status" :aria-label="t('正在加载历史记录')"><RrSkeleton variant="text" :lines="4" /></div>
          <LoadOlderHistory v-if="olderHistory" class="text-center" prefetch :active="props.active && !!selectedEntry?.live" :loading="loadingHistory" :show-loader="loadingOlder" @load="loadHistory(true)" />
          <!-- List searches, side panel reads and loading states leave the conversation intact. -->
          <div ref="listElement" v-memo="[sessionOwner, displayRows, expanded, locale, agent?.label, historyProvider, !!composerTarget, refreshing]">
          <template v-for="(message, index) in displayRows" :key="message.id">
            <div v-if="rowTimes[index]?.heading" class="session-day"><span>{{ rowTimes[index]?.heading }}</span></div>
            <div v-if="message.instructionHeading" class="session-instruction">
              <button type="button" class="session-instruction-toggle" :class="{ 'is-open': expanded.has(message.id) }" :aria-expanded="expanded.has(message.id)" @click="toggle(message.id)">
                <v-icon icon="mdi-chevron-down" size="14" />
                <span>{{ t('已注入的指令') }} · {{ message.instructionHeading }}</span>
              </button>
              <Transition name="rr-rise"><div v-if="expanded.has(message.id)" class="session-instruction-body markdown-preview" data-no-i18n v-html="renderInstructionMarkdown(message.text)" /></Transition>
            </div>
            <ChatRow v-else class="session-message" :class="{ 'has-receipt': message.progress, 'has-updates': message.updates }" :data-message-id="message.id"
              :data-message-role="message.role" :data-entry-id="message.id"
              :mine="message.role === 'user'" :self="message.role === 'user'"
              :name="message.role === 'assistant' ? agent?.label || agent?.provider : t('我')"
              :provider="agent?.provider" :time="rowTimes[index]?.time"
              :previous="grouping.joinsPrevious.has(message.id)" :next="grouping.joinsNext.has(message.id)">
              <SessionProgressGroup v-if="message.updates" :updates="message.updates" :running="message.running"
                :load-image="loadSessionImage"
                :open="expanded.has(progressKey(message.updates))" :expanded="expanded"
                @toggle="toggle(progressKey(message.updates))" @body="toggle" />
              <ChatMessageBody v-if="!message.commentary" :class="{ 'session-progress-final': message.updates }" :expanded="expanded.has(message.id)" @toggle="toggle(message.id)">
                <SessionQuestionReply v-if="message.replies" :replies="message.replies" />
                <ChatContent v-if="!message.replies || message.attachments?.length" :text="message.replies ? undefined : message.text" :attachments="message.attachments" />
                <SessionImages v-if="message.images" :images="message.images" :load-image="loadSessionImage" />
              </ChatMessageBody>
              <template v-if="message.progress" #actions>
                <AgentWebChatReceipt :progress="message.progress" :enabled="!!composerTarget" :refreshing="refreshing"
                  @act="actOnMessage(message.id)" @edit="editUndelivered(message.id)" :check-progress="loadHistory" />
              </template>
            </ChatRow>
          </template>
          </div>
          <p v-if="selectedEntry?.live && !loadingHistory && !messages.length && !historyError" class="text-center text-body-2 text-medium-emphasis pa-8">{{ t('这段会话还没有可显示的正文。') }}</p>
        </div>
      </div>
      <div v-else key="empty" class="session-placeholder"><span class="session-placeholder-icon"><v-icon icon="mdi-forum-outline" size="34" /></span><p>{{ t('选择会话查看用户输入和最终回复。') }}</p></div>
      <template #composer>
        <div v-if="unread || awayFromLatest" class="new-messages">
          <v-btn v-if="unread" size="small" color="secondary" variant="flat" prepend-icon="mdi-arrow-down" @click="showLatest">{{ t('回到最新消息') }}</v-btn>
          <v-btn v-else size="small" icon="mdi-arrow-down" variant="flat" :title="t('回到最新消息')" :aria-label="t('回到最新消息')" @click="showLatest" />
        </div>
        <p v-if="manualKey && currentSession" class="session-manual-note">{{ t('请在原会话粘贴并发送') }}</p>
        <AgentSessionComposer :target="composerTarget" :manual-key="manualKey" :enqueue="enqueue" />
      </template>
      <template v-if="membersAvailable" #details>
        <div class="session-members-heading"><strong>{{ t('子 Agent') }}</strong>
          <v-btn icon="mdi-refresh" variant="text" size="small" :disabled="loadingMembers" :loading="memberRead === 'refresh'" :aria-label="t('刷新子 Agent')" @click="loadMembers()" />
          <v-btn v-if="sidebar" icon="mdi-chevron-right" variant="text" size="small" :aria-label="t('收起子 Agent')" @click="toggleMembers" />
        </div>
        <v-alert v-if="memberError" type="error" variant="tonal" density="compact">{{ memberError }}</v-alert>
        <div v-if="memberRead === 'initial' && !members.length" class="session-member-skeleton" role="status" :aria-label="t('正在加载')">
          <RrSkeleton variant="text" :lines="2" />
        </div>
        <v-list v-if="members.length" density="compact" class="session-member-list">
          <v-virtual-scroll :items="members" :item-height="62" renderless><template #default="{item,itemRef}:{item:PersonaAgentTask;itemRef?:VNodeRef}">
            <v-list-item :ref="itemRef" :key="item.id" :active="selectedMember?.id===item.id" class="session-member" @click="chooseMember(item)">
              <div class="session-member-top">
                <AgentAvatar :provider="agent?.provider" :size="18" />
                <strong data-no-i18n :title="sessionTitle(item)">{{ sessionTitle(item) }}</strong>
                <span class="session-member-state" :class="taskState(item)">{{ t(sessionLabels[taskState(item)]) }}</span>
              </div>
              <div v-if="item.preview || item.agentRole" class="session-member-note" data-no-i18n :title="item.preview || item.agentRole">{{ item.preview || item.agentRole }}</div>
            </v-list-item>
          </template></v-virtual-scroll>
        </v-list>
        <p v-if="!members.length&&!loadingMembers&&!memberError" class="pa-3 text-caption text-medium-emphasis">{{t('此会话暂无子 Agent。')}}</p>
        <v-btn v-if="memberOffset!==null" block variant="text" :disabled="loadingMembers" :loading="memberRead === 'more'" @click="loadMembers('more')">{{t('加载更多子 Agent')}}</v-btn>
      </template>
    </HistoryConversationLayout>
  </section>
</template>

<style scoped>
.session-notices{flex:none;max-height:25%;overflow:auto;overflow-wrap:anywhere;}
/* Motion constants of this panel. They live here so the plugin does not depend on a newer Web shell. */
.agent-session-history{container:agent-history / inline-size;display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;}
/* Scope these differences to the flat Agent view. Other histories keep their own layout. */
.agent-session-history :deep(.history-list){background:transparent;padding-inline-end:6px;}
.agent-session-history :deep(.history-search){padding:6px 0 4px;}
.agent-session-history :deep(.history-search .v-text-field){min-width:0;}
.agent-session-history :deep(.history-search .v-field){background:var(--rr-surface);box-shadow:inset 0 0 0 1px var(--rr-border);}
.agent-session-history :deep(.history-search .v-field--focused){box-shadow:inset 0 0 0 1px var(--rr-accent-strong);}
.agent-session-history :deep(.history-list-meta:not(:has(.history-list-state))){position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%);}
.agent-session-history :deep(.history-list-meta){padding-inline:4px;color:var(--rr-muted);}
.agent-session-history :deep(.history-session-scroll){background:transparent;scrollbar-gutter:auto;}
.agent-session-history :deep(.history-session-scroll .history-session-row.v-list-item){border-radius:0;border-bottom:1px solid var(--rr-border-faint);}
.agent-session-history :deep(.history-session-row .agent-avatar){margin-inline-end:0;}
.agent-session-history :deep(.history-session-scroll .history-session-row.v-list-item--active),
.agent-session-history :deep(.history-session-scroll .history-session-row:is(:hover,:focus-visible)){
  border-color:transparent;border-radius:var(--rr-radius-m);background:var(--rr-subtle);
}
.agent-session-history :deep(.history-session-scroll .history-session-row.v-list-item.v-list-item--active){
  border-color:transparent;border-radius:var(--rr-radius-m);
  background:var(--rr-accent-surface);box-shadow:inset 3px 0 var(--rr-accent-strong);
}
.agent-session-history :deep(.history-session-row.v-list-item--active::before){display:none;}
.agent-session-history :deep(.history-mobile-actions){display:none;}
.agent-session-history :deep(.history-info){padding:0 0 0 6px;}
.session-members-heading,.session-info-title,.session-member-top,.session-parent-link,.session-tools{display:flex;align-items:center;}
.session-members-heading{padding:6px 0;gap:2px;color:var(--rr-heading);font-size:var(--rr-text-md);}
.session-members-heading strong{flex:1;min-width:0;overflow-wrap:anywhere;}
.session-member-list.v-list{background:transparent;padding:0;}
.session-member-list .session-member.v-list-item{
  min-height:62px;padding:7px 8px;border-bottom:1px solid var(--rr-border-faint);
  border-radius:var(--rr-radius-m);color:var(--rr-text);font-size:var(--rr-text-sm);
}
.session-member-list .session-member.v-list-item--active{box-shadow:inset 0 0 0 1px var(--rr-accent-strong);}
.session-member-top{gap:6px;}
.session-member-top strong{flex:1;}
.session-member-note{margin-top:4px;font-size:var(--rr-text-xs);color:var(--rr-muted);}
.session-member strong,.session-member-note,.session-parent-link span{display:block;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.session-member-state{flex:none;white-space:nowrap;padding:2px 7px;border-radius:var(--rr-radius-s);font-size:12px;line-height:1.4;background:var(--rr-subtle);color:var(--rr-muted);}
.session-member-state.running{background:var(--rr-accent-surface);color:var(--rr-accent-text);}
.session-member-state.waiting{background:var(--rr-warning-surface);color:var(--rr-warning-text);}
.session-member-state.done{background:var(--rr-success-surface);color:var(--rr-success-text);}
/* Session switch: the old pane leaves fast, the new one rises in. */
.agent-session-history :deep(.history-detail) { border:1px solid var(--rr-border-faint); border-radius:var(--rr-radius-l); overflow:hidden; }
.session-body{min-width:0;container:session-body / inline-size;}
.session-message:not(.has-updates) :deep(.bubble) { border:1px solid var(--rr-border); background:var(--rr-surface); border-radius:var(--rr-radius-l); border-start-start-radius:var(--rr-radius-s); }
.session-message.mine:not(.has-updates) :deep(.bubble) { background:var(--rr-accent-surface); border-color:var(--rr-accent-border); border-start-start-radius:var(--rr-radius-l); border-start-end-radius:var(--rr-radius-s); }
.session-message.has-receipt :deep(.line){flex-direction:column;align-items:flex-end;gap:3px;}
.session-message.has-receipt :deep(.bubble){max-width:100%;background:var(--rr-accent-surface);}
.new-messages{position:relative;display:flex;justify-content:center;z-index:1;height:0;}
.new-messages .v-btn{position:absolute;bottom:8px;box-shadow:var(--rr-shadow-card);}
.session-parent-link{gap:6px;margin:6px 12px 12px;color:var(--rr-muted);font-size:var(--rr-text-xs);}
.session-remote-note{margin:0 12px 14px;}
/* Keep the destination and state visible while reading earlier messages. */
.session-heading{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:clamp(6px, .7vw, 10px);padding:12px clamp(10px,1.4vw,18px);margin-bottom:12px;background:var(--rr-surface);border-bottom:1px solid var(--rr-border);}
.session-heading-title{display:flex;align-items:center;gap:8px;min-width:0;}
.session-heading-text{min-width:0;flex:1 1 128px;}
.session-heading{flex-wrap:wrap;row-gap:0;}
.session-tools{margin-inline-start:auto;}
.session-progress{flex:none;margin-inline-end:8px;}
.session-progress :deep(.v-label){font-size:var(--rr-text-sm);white-space:nowrap;color:var(--rr-heading);opacity:1;}
.has-updates :deep(.bubble){padding:0;background:transparent;}
.session-progress-final{width:fit-content;max-width:100%;margin-block-start:7px;padding:9px 13px;border-radius:inherit;background:rgba(var(--v-theme-on-surface),.07);}
.session-heading h3,.session-cwd{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.session-heading h3{font-size:clamp(var(--rr-text-md), 1.2vw, 17px);font-weight:var(--rr-weight-strong);line-height:1.35;color:var(--rr-heading);}
.session-cwd{margin-top:2px;font-size:var(--rr-text-xs);color:var(--rr-muted);}
.session-manual-note{margin-inline:12px;color:var(--rr-accent-text);font-size:var(--rr-text-xs);}
.session-skeleton{padding:18px 0;max-width:38rem;}
.session-member-skeleton{padding:4px 8px;}
/* Keep fast reads quiet. A slow read shows one placeholder in its own pane. */
@media(prefers-reduced-motion:no-preference){
  .session-skeleton,.session-member-skeleton{animation:session-reveal var(--rr-duration-fast) var(--rr-ease-out) var(--rr-duration-fast) backwards;}
  .session-member-skeleton{animation-delay:var(--rr-duration-slow);}
}
@keyframes session-reveal{from{opacity:0;}to{opacity:1;}}
.session-list-back.v-btn{display:none;}
.session-info-title{justify-content:space-between;}
.session-info{overflow-wrap:anywhere;}
.session-info dl{display:grid;grid-template-columns:fit-content(38%) minmax(0,1fr);gap:12px 16px;margin-top:18px;font-size:var(--rr-text-sm);}
.session-info dt{color:var(--rr-muted);}
.session-info dd{margin:0;user-select:text;}
.session-placeholder{display:flex;flex-direction:column;align-items:center;gap:10px;padding:80px 16px;color:rgba(var(--v-theme-on-surface),.45);}
.session-placeholder p{margin:0;font-size:13px;}
.session-placeholder-icon{display:inline-flex;animation:session-float var(--rr-duration-pulse) var(--rr-ease-in-out) infinite alternate;}
@keyframes session-float{from{transform:translateY(-3px);}to{transform:translateY(3px);}}
.session-messages{padding:4px clamp(10px, 3cqi, 18px) 0;min-width:0;}
.session-message.rr-chat-row:not(.next){padding-bottom:10px;}
.session-message:not(.has-updates) :deep(.bubble){padding-block:6px;}
.session-day{display:flex;align-items:center;gap:12px;margin:4px 0 10px;font-size:var(--rr-text-xs);color:var(--rr-muted);}
.session-day::before,.session-day::after{content:'';flex:1;height:1px;background:var(--rr-border-faint);}
.session-day>span{flex:none;}
.markdown-preview{font-size:.9375rem;line-height:1.5;}
.markdown-preview :deep(> * + *){margin-block-start:.75rem;}
.markdown-preview :deep(h1),.markdown-preview :deep(h2),.markdown-preview :deep(h3),
.markdown-preview :deep(h4),.markdown-preview :deep(h5),.markdown-preview :deep(h6){font-weight:650;line-height:1.4;}
.markdown-preview :deep(h1){font-size:1.3em;}
.markdown-preview :deep(h2){font-size:1.2em;}
.markdown-preview :deep(h3){font-size:1.12em;}
.markdown-preview :deep(h4),.markdown-preview :deep(h5),.markdown-preview :deep(h6){font-size:1em;}
.markdown-preview :deep(> * + :is(h1, h2, h3, h4, h5, h6)){margin-block-start:1.15em;}
.markdown-preview :deep(ol),.markdown-preview :deep(ul){padding-inline-start:1.7em;}
.markdown-preview :deep(li + li),.markdown-preview :deep(li > * + *){margin-block-start:.25rem;}
.markdown-preview :deep(:not(pre) > code){padding:.08em .3em;border-radius:4px;background:rgba(var(--v-theme-on-surface),.09);font-size:.9em;}
.markdown-preview :deep(pre){padding:.7em .85em;border-radius:6px;background:rgba(var(--v-theme-on-surface),.07);font-size:.9em;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;}
.session-instruction{display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;gap:8px;margin-bottom:20px;}
.session-instruction-toggle{display:flex;min-width:0;align-items:center;gap:4px;max-width:100%;min-height:32px;padding:0 10px;color:rgba(var(--v-theme-on-surface),.64);font-size:12px;border:1px solid var(--rr-border-faint);border-radius:16px;transition:background-color var(--rr-duration-fast) var(--rr-ease-out),border-color var(--rr-duration-fast) var(--rr-ease-out);}
.session-instruction-toggle:hover,.session-instruction-toggle:focus-visible{background:rgba(var(--v-theme-on-surface),.08);border-color:var(--rr-border);}
.session-instruction-toggle .v-icon{flex:none;transition:transform var(--rr-duration-base) var(--rr-ease-out);}
.session-instruction-toggle.is-open .v-icon{transform:rotate(180deg);}
.session-instruction-toggle>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.session-instruction-body{width:100%;min-width:0;padding:12px 16px;background:rgba(var(--v-theme-on-surface),.045);border-radius:8px;overflow-wrap:anywhere;overflow-x:auto;}
.flat-filters{margin:4px 0 6px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0 6px;border-bottom:1px solid var(--rr-border);flex:none;}
.flat-filters button{white-space:nowrap;padding:7px 3px;min-height:39px;color:var(--rr-muted);border-bottom:2px solid transparent;font-size:14px;}
.flat-filters button:hover{color:var(--rr-accent-text);}
.flat-filters button:focus-visible,.session-member:focus-visible{outline:2px solid var(--rr-accent-text);outline-offset:-2px;}
.flat-filters button[aria-pressed=true]{color:var(--rr-accent-text);font-weight:var(--rr-weight-strong);border-color:var(--rr-accent-strong);}
.flat-source{display:grid;gap:6px;padding:10px 8px;color:var(--rr-muted);font-size:var(--rr-text-xs);}
.active-session-filters{display:flex;gap:4px;padding:6px 0;flex-wrap:wrap;}
.active-session-filters :deep(.v-chip__content){min-width:0;}
.active-session-filters span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
@container session-body (max-width: 560px) {
  .session-heading{padding:4px;column-gap:5px;}
  .session-heading-title{gap:4px;}
  .session-heading .v-btn{width:34px;height:36px;}
  .session-progress{margin-inline-end:2px;}
}
@container agent-history (max-width: 760px) {
  .agent-session-history :deep(.history-list){padding-inline-end:0;}
  .session-messages{padding:0 4px;}
  .session-progress-final{padding-inline:11px;}
  .session-list-back.v-btn{display:inline-grid;}
  .session-heading{padding:4px 0;gap:2px 4px;}
  .session-heading .v-btn{width:clamp(32px, 9vw, 36px);height:36px;}
  .agent-session-history :deep(.session-composer){padding-inline:0;}
}
@media(prefers-reduced-motion:reduce){
  .session-placeholder-icon{animation:none;}
}
</style>
