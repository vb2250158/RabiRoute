<script setup lang="ts">
import { useRoute } from 'vue-router';
import ChatRow from '../../../../../ribiwebgui/src/components/ChatRow.vue';
import ChatContent from '../../../../../ribiwebgui/src/components/ChatContent.vue';
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef, watch, type VNodeRef } from 'vue';
import { createAgentSessionClient, agentSessionProject, agentSessionMembersAvailable, agentNodeLabel, publishedSessionManifests, type AgentNode, type PersonaSessionAgent, type PersonaAgentTask } from '../persona/agentSessionClient';
import { readAgentSessionOverview, readAgentSessionPins, readAgentSessionSelection, writeAgentSessionOverview, writeAgentSessionPins, writeAgentSessionSelection, type SessionSelection } from '../persona/agentSessionCache';
import { readSessionProgress, sessionProgressKey, writeSessionProgress } from '../persona/agentSessionCache';
import { usePersonaService } from '../persona/personaServiceClient';
import { readSessionDirectory, directoryAgent, displayTask, moreDirectoryTasks, type SessionDirectory } from '../persona/agentSessionClient';
import { previewAccessDenied } from '../../../../../ribiwebgui/src/readPreviewCache';
import type { HistoryConversationDevice, HistoryConversationItem } from '../../../../../ribiwebgui/src/historyConversationPresentation';
import { groupAdjacentMessages, sameMessageGroupTime } from '../../../../../ribiwebgui/src/historyConversationPresentation';
import { latestAgentConversationPage, type AgentHistoryEvent, type LoadOlderAgentHistory } from '../../../../../ribiwebgui/src/agentSessionHistory';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { pluginCatalogStore } from '../../../../../ribiwebgui/src/pluginCatalogStore';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';
import { chatHistoryViewport } from '../../../../../ribiwebgui/src/personaChatHistoryLayout';
import { renderMarkdownPreview } from '../../../../../ribiwebgui/src/markdownPreview';
import { peerManagerPath } from '../../../../../ribiwebgui/src/peerManagerTarget';
import { managerEventSource } from '../../../../../ribiwebgui/src/managerApi';
import { agentAvatarPresentation } from '../../../../../ribiwebgui/src/agentAdapters/agentAvatarPresentation';
import { sortAgentSessions } from '../persona/agentSessionList';
import { sessionState, sessionLabels, type SessionStatus } from '../../../../../ribiwebgui/src/historySessionState';
import { deviceSystemIcon } from '../../../../../ribiwebgui/src/deviceSystem';
import AgentAvatar from '../../../../../ribiwebgui/src/components/AgentAvatar.vue';
import HistoryConversationLayout from './HistoryConversationLayout.vue';
import PersonaAgentSessionComposer from './PersonaAgentSessionComposer.vue';
import { agentSessionDraftKey, useAgentSessionDrafts, useAgentSessionOutbox } from '../persona/agentWebChatDrafts';
import { dshWebChatEvents, mergeBySequence, sessionProgressRows, webChatHistory, webChatTimeline } from '../persona/agentWebChatHistory';
import type { WebChatTarget } from '../persona/agentWebChatClient';
import AgentWebChatReceipt from './AgentWebChatReceipt.vue';
import ChatMessageBody from './ChatMessageBody.vue';
import LoadOlderHistory from './LoadOlderHistory.vue';

const props = defineProps<{ roleId: string; active: boolean }>();
// Resolved per call so the ambient fetch (and any later replacement) is always the one used.
const route = useRoute();
const rawFetch: typeof fetch = (input, init) => fetch(input as RequestInfo, init);
const { t, locale } = useI18n();
const { deviceId: personaSource } = usePersonaService();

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
  const pinned = new Set<string>();
  for (const entry of entries.values()) {
    const device = deviceIndex.get(entry.node.id) ?? { key: entry.node.id, title: agentNodeLabel(entry.node), online: entry.node.online };
    const provider = providerLabel(entry.agent.provider);
    for (const task of entry.tasks) {
      const project = projectFor(task.cwd || '');
      const key = entryKey(entry.node.id, entry.agent.key) + SEPARATOR + task.id;
      const isPinned = sessionPins.value.size > 0 && sessionPins.value.has(pinIdentity(entry, task.id));
      if (isPinned) pinned.add(key);
      const state = sessionState(task, entry.live, device.online !== false);
      rows.push({
        key,
        // An untitled session falls back to its id so every row stays selectable and searchable.
        title: task.title || task.id, preview: '', time: task.lastMessageTime || task.updatedAt || '',
        agentProvider: entry.agent.provider, device,
        subtitle: [isPinned && t('已置顶'), device.title, task.cwd ? project.title : '', provider].filter(Boolean).join(' · '),
        state, running: state === 'running',
        group: { ...project, title: project.title || t('未指定项目') }
      });
    }
  }
  return sortAgentSessions(rows, pinned);
});
const searchNeedle = computed(() => query.value.trim().toLowerCase());
const deviceItems = computed(() => devices.value.map(({ key, title, online }) => ({
  title: online ? title : title + ' · ' + t('离线'), value: key
})));
const matchingText = computed(() => {
  const needle = searchNeedle.value;
  const words = needle.split(/\s+/);
  if (!needle && !sourceFilter.value) return items.value;
  return items.value.filter(item => {
    if (sourceFilter.value && item.device?.key !== sourceFilter.value) return false;
    if (!needle) return true;
    const line = [(item.title || '').toLowerCase(), item.subtitle, item.agentProvider, item.group?.path].join(' ').toLowerCase();
    return words.every(word => line.includes(word));
  });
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

const memberOffset = ref<number|null>(null), loadingMembers = ref(false), memberError = ref(''), membersOpen = ref(false);
const membersVisible = ref(false);
const members = ref<PersonaAgentTask[]>([]), selectedMember = ref<PersonaAgentTask>();
const currentSession = computed(() => selectedMember.value || selected.value);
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
  writeAgentSessionPins(personaSource, props.roleId, sessionPins.value);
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
/** Stable per selected session, so the detail pane cross-fades only when another session opens. */
const sessionKey = computed(() => selection.value ? selection.value.entry + SEPARATOR + selection.value.taskId : 'none');
function dayKey(time: string) { const date = new Date(time); return Number.isFinite(date.getTime()) ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : ''; }
/** A date rule appears whenever the calendar day changes between two messages. */
function dayBreak(index: number) {
  const message = displayRows.value[index];
  if (!message?.time) return false;
  const key = dayKey(message.time);
  return !!key && (index === 0 || dayKey(displayRows.value[index - 1]?.time || '') !== key);
}
function dayLabel(time: string) {
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.toLocaleDateString(locale.value, { year: 'numeric', month: 'long', day: 'numeric' })} ${date.toLocaleDateString(locale.value, { weekday: 'short' })}`;
}

const events = shallowRef<AgentHistoryEvent[]>([]), expanded = ref(new Set<string>());
const listElement = ref<HTMLElement>();
const layout = ref<{ scrollElement?: HTMLElement; restoreScroll(top: number): void }>();
const outbox = useAgentSessionOutbox();
const drafts = useAgentSessionDrafts();
const sessionOwner = computed(() => selectedEntry.value && currentSessionId.value
  ? JSON.stringify([personaSource, props.roleId, agentSessionDraftKey(selectedEntry.value, currentSessionId.value)]) : '');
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
function progressLabel(count: number) {
  return count === 1 ? t('1 条进展') : t('{count} 条进展').replace('{count}', String(count));
}
const timeFormat = computed(() => new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }));
const unread = ref(false);
const refreshing = ref(false);
const nearBottom = (pane: HTMLElement) => pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 28;
function showLatest() {
  const pane = layout.value?.scrollElement;
  if (pane) layout.value?.restoreScroll(pane.scrollHeight);
  unread.value = false;
}
watch(() => layout.value?.scrollElement, (pane, _, onCleanup) => {
  if (!pane) return;
  const clear = () => { if (nearBottom(pane)) unread.value = false; };
  pane.addEventListener('scroll', clear, { passive: true });
  onCleanup(() => pane.removeEventListener('scroll', clear));
}, { flush: 'post' });
const grouping = computed(() => groupAdjacentMessages(displayRows.value, message => message.id, (previous, next) =>
  !previous.instructionHeading && !next.instructionHeading && previous.role === next.role && !previous.updates && !next.updates
    && sameMessageGroupTime(Date.parse(previous.time) / 1000, Date.parse(next.time) / 1000)));
const olderHistory = ref<LoadOlderAgentHistory | null>(null);
const loadingHistory = ref(false), loadingTasks = computed(() => !entries.size && nodeLoading.value);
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
watch(() => [currentSession.value?.updatedAt, currentSession.value?.active, currentSession.value?.lastMessageTime].join(':'),
  (value, previous) => {
    if (props.active && value && previous && !historyRequest && (messages.value.length || showProgress.value) && typeof document !== 'undefined' && !document.hidden) void loadHistory(false, true);
  }, { flush: 'post' });

let nodeRequest: AbortController | undefined, memberRequest: AbortController | undefined;
let historyRequest: (AbortController & { queue: HistoryQueue; includeProgress: boolean }) | undefined;
let hasProgressPage = false;
/** One continuation per Agent endpoint; a refresh or a newer page cancels the previous one. */
const moreRequests = new Map<string, AbortController>();
let loadedRole = '';
function storeOverview() {
  writeAgentSessionOverview(personaSource, loadedRole, { nodes: nodes.value, pages: [...entries.values()] });
}

function restoreOverview(roleId: string) {
  const saved = readAgentSessionOverview(personaSource, roleId);
  selection.value = readAgentSessionSelection(personaSource, roleId, saved?.selection);
  if (selection.value) {
    if (saved?.selection) writeAgentSessionSelection(personaSource, roleId, selection.value);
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
function closeDirectory() {
  clearTimeout(wake);
  wake = undefined;
  dirty = false;
  nodeRequest?.abort();
  nodeRequest = undefined;
  nodeLoading.value = false;
  subscription?.close();
  subscription = undefined;
  for (const request of moreRequests.values()) request.abort();
  moreRequests.clear();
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
        const response = await rawFetch('/api/agent/thread-directory?' + query, { signal });
        const body = response.ok ? await response.json() : undefined;
        if (signal.aborted || pendingSession !== link) return;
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
    if (previewAccessDenied(status)) {
      directory = undefined;
      entries.clear(); nodes.value = [localNode]; deviceResults.clear(); selection.value = undefined;
      writeAgentSessionOverview(personaSource, loadedRole, undefined);
      if (status !== 404) writeAgentSessionSelection(personaSource, loadedRole, null);
    }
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
  } catch (error) { if (!request.signal.aborted) entry.error = userFacingError(error); }
  finally {
    if (moreRequests.get(key) === request) moreRequests.delete(key);
    entry.loading = false;
  }
}
async function loadMembers(more = false) {
  const owner = agent.value, sessionId = selection.value?.taskId;
  if (!owner || !sessionId || !membersAvailable.value || !selectedEntry.value?.live) return;
  memberRequest?.abort(); const request = new AbortController(); memberRequest = request;
  loadingMembers.value = true; memberError.value = '';
  try {
    const page = await clientFor(selectedEntry.value!.node).members(owner, sessionId, more ? memberOffset.value ?? 0 : 0, request.signal);
    if (request.signal.aborted) return;
    members.value = [...new Map([...(more ? members.value : []), ...page.items].map(item => [item.id, item])).values()];
    memberOffset.value = page.nextOffset;
    if (selectedMember.value) selectedMember.value = members.value.find(item => item.id === selectedMember.value!.id) || selectedMember.value;
  } catch (error) { if (!request.signal.aborted) memberError.value = userFacingError(error); }
  finally { if (memberRequest === request) loadingMembers.value = false; }
}

function chooseRoot(key: string) {
  pendingSession = undefined;
  const at = key.lastIndexOf(SEPARATOR);
  const entry = key.slice(0, at), taskId = key.slice(at + 1);
  if (!entries.has(entry)) return;
  selectedMember.value = undefined;
  membersOpen.value = false;
  selection.value = { entry, taskId };
  writeAgentSessionSelection(personaSource, loadedRole, selection.value);
}
function chooseMember(task: PersonaAgentTask) { selectedMember.value = task; membersOpen.value = false; }
function back() { if (selectedMember.value) selectedMember.value = undefined; else selection.value = undefined; }
function toggle(id: string) {
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  expanded.value = next;
}

// The final bubble stays mounted when the progress list above it changes height.
// Ignore padding and progress rows, whose heights change with the preference.
function captureReadingPosition(more = false) {
  const pane = layout.value?.scrollElement;
  if (!pane || (!more && nearBottom(pane))) return showLatest;
  const list = listElement.value;
  if (!list) return;
  const top = list.parentElement?.querySelector('.session-heading')?.getBoundingClientRect().bottom
    ?? chatHistoryViewport(pane).top;
  const bodies = list.querySelectorAll<HTMLElement>('.session-message .bubble > .chat-message-body');
  // Messages are in reading order. Avoid measuring the whole loaded history.
  let low = 0, high = bodies.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (bodies[mid]!.getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  const body = bodies[low];
  if (!body) return;
  const before = body.getBoundingClientRect().top;
  return () => {
    if (body.isConnected) layout.value?.restoreScroll(pane.scrollTop + body.getBoundingClientRect().top - before);
  };
}

async function loadHistory(more = false, background = false) {
  const owner = agent.value, sessionId = currentSessionId.value, loadOlder = olderHistory.value, node = selectedEntry.value?.node;
  if (!owner || !sessionId || !node || !selectedEntry.value?.live || (more && (historyRequest || !loadOlder))) return;
  if (owner.services && owner.services.readMessageHistory !== true) {
    historyError.value = '该 Agent 端尚未提供会话历史读取能力。';
    return;
  }
  historyRequest?.abort();
  const includeProgress = showProgress.value;
  const request = Object.assign(new AbortController(), { queue: [] as HistoryQueue, includeProgress }), key = sessionOwner.value;
  let unsupported = false;
  historyRequest = request;
  loadingHistory.value = !background;
  refreshing.value = !background || !!pending.value.length;
  try {
    const client = clientFor(node);
    const page = more && loadOlder ? await loadOlder(request.signal)
      : await latestAgentConversationPage(owner.provider, async (cursor, signal) => {
        // A previous page's reader can outlive a change of the global display preference.
        signal.throwIfAborted();
        const raw = await client.history(owner, sessionId, cursor, signal, true, background && !cursor,
          historyRequest?.includeProgress ?? includeProgress);
        if (includeProgress && owner.provider === 'codex' && !raw.includesProgress) unsupported = true;
        // An older page uses its own signal, even though its reader was created on the first request.
        if (historyRequest?.signal === signal && !signal.aborted && owner.provider === 'dsh') {
          historyRequest.queue.push(...dshWebChatEvents(raw));
        }
        return raw;
      }, request.signal);
    if (request.signal.aborted || key !== sessionOwner.value) return;
    const merged = mergeBySequence(events.value, page.events);
    const nextQueue = mergeBySequence(queue.value, request.queue);
    const initial = !events.value.length && !queue.value.length;
    const progressPage = !more && includeProgress && owner.provider === 'codex';
    const firstProgressPage = progressPage && !hasProgressPage;
    if (progressPage) {
      progressUnavailable.value = unsupported;
      hasProgressPage = !unsupported;
    } else if (!includeProgress && merged !== events.value) hasProgressPage = false;
    const unchanged = merged === events.value && nextQueue === queue.value;
    if (background && unchanged && !initial && !firstProgressPage && !historyError.value && !page.partial && !pending.value.length) return true;
    const restore = initial ? showLatest : captureReadingPosition(more);
    const prior = messages.value.at(-1)?.id;
    queue.value = nextQueue;
    events.value = merged;
    if (initial || more || firstProgressPage) olderHistory.value = page.older;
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
    if (status === 401 || status === 403) {
      hasProgressPage = false;
      events.value = []; queue.value = []; olderHistory.value = null;
      outbox.remove(key, new Set(pending.value.map(row => row.deliveryId)));
    }
    if (!background || !messages.value.length) historyError.value = userFacingError(error);
  } finally {
    if (historyRequest === request) { historyRequest = undefined; loadingHistory.value = refreshing.value = false; }
  }
}

watch(() => [route?.query.sessionSource, route?.query.thread], () => {
  pendingSession = requestedSession();
  if (!pendingSession || !props.active) return;
  selection.value = undefined;
  directoryChanged();
});
watch(() => [props.roleId, props.active], () => {
  closeDirectory();
  historyRequest?.abort(); memberRequest?.abort();
  if (!props.active) return;
  if (loadedRole !== props.roleId) {
    directory = undefined;
    sessionPins.value = readAgentSessionPins(personaSource, props.roleId);
    resetFilters(); nextSource.value = undefined;
    entries.clear(); deviceResults.clear(); nodeError.value = '';
    selection.value = undefined; events.value = []; members.value = [];
    loadedRole = props.roleId;
    nodes.value = [localNode];
    if (!pendingSession) restoreOverview(loadedRole);
  } else if (currentSessionId.value && !events.value.length) void loadHistory();
  subscription = managerEventSource('/api/events');
  subscription.addEventListener('agent_thread_directory_changed', directoryChanged);
  subscription.addEventListener('ready', directoryChanged);
  void syncDirectory();
}, { immediate: true });
watch([() => selection.value?.entry, () => selection.value?.taskId, () => selectedEntry.value?.live], () => {
  memberRequest?.abort();
  selectedMember.value = undefined; members.value = []; memberOffset.value = null; memberError.value = '';
});
watch([() => props.active, membersVisible, () => selection.value?.entry, () => selection.value?.taskId, () => selectedEntry.value?.live, membersAvailable], () => {
  if (props.active && membersVisible.value) void loadMembers();
}, { flush: 'post' });
watch([sessionOwner, () => selectedEntry.value?.live], ([key], [previous]) => {
  historyRequest?.abort();
  progressUnavailable.value = false;
  if (key !== previous) {
    hasProgressPage = false;
    events.value = []; queue.value = []; unread.value = false; olderHistory.value = null;
  }
  historyError.value = ''; partialHistory.value = false; expanded.value = new Set();
  if (props.active && currentSessionId.value && selectedEntry.value?.live) void loadHistory();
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
  historyRequest?.abort(); memberRequest?.abort();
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
        <v-btn icon="mdi-refresh" variant="text" size="small" :loading="nodeLoading" :aria-label="t('刷新节点')" :title="t('刷新节点')" @click="syncDirectory()" />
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
      <Transition name="session-swap" mode="out-in" @after-enter="showLatest">
        <div v-if="currentSession" :key="sessionKey" class="session-body">
        <header class="session-heading">
          <v-btn class="session-list-back" icon="mdi-arrow-left" size="small" variant="text" :aria-label="t('返回会话')" @click="back" />
          <AgentAvatar v-if="agent?.provider" :provider="agent.provider" :size="26" />
          <div class="session-heading-text" data-no-i18n>
            <h3 :title="sessionTitle(currentSession)">{{ sessionTitle(currentSession) }}</h3>
            <div class="session-cwd" :title="sessionSubtitle">{{ sessionSubtitle }}</div>
          </div>
          <div class="session-tools">
            <v-switch v-if="progressAvailable" class="session-progress" :model-value="showProgress"
              :label="t('查看过程')" :title="t('适用于此浏览器中所有支持查看过程的会话')"
              :aria-description="t('适用于此浏览器中所有支持查看过程的会话')" color="primary" density="compact" hide-details inset
              :disabled="!selectedEntry?.live || !!agent?.services && !agent.services.readMessageHistory"
              @update:model-value="toggleProgress" />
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
            <v-btn icon="mdi-refresh" variant="text" size="small" :loading="loadingHistory" :aria-label="t('刷新会话历史')" :title="t('刷新会话历史')" @click="loadHistory()" />
            <v-btn v-if="membersAvailable" ref="memberToggle" icon="mdi-source-branch" variant="text" size="small"
              :aria-label="t(membersExpanded ? '收起子 Agent' : '查看子 Agent')" :title="t(membersExpanded ? '收起子 Agent' : '查看子 Agent')"
              :aria-expanded="membersExpanded" @click="toggleMembers" />
          </div>
        </header>
        <div v-if="selectedMember && selected" class="session-parent-link">
          <v-btn variant="text" color="primary" size="small" prepend-icon="mdi-arrow-left" @click="selectedMember=undefined">{{ t('返回主会话') }}</v-btn>
          <span data-no-i18n>{{ sessionTitle(selected) }}</span>
        </div>
        <v-progress-linear v-if="loadingHistory && messages.length" indeterminate class="session-loading" :aria-label="t('正在加载历史记录')" />
        <v-alert v-if="selectedEntry && selectedEntry.node.kind !== 'local'" type="info" variant="tonal" density="compact" class="session-remote-note">
          {{ t('该会话位于远端节点') }} {{ agentNodeLabel(selectedEntry.node) }}，{{ t('发送会投递到远端电脑。') }}
        </v-alert>
        <v-alert v-if="historyError" type="error" variant="tonal" density="compact" class="mb-4">{{ historyError }}</v-alert>
        <v-alert v-else-if="showProgress && progressUnavailable" type="info" variant="tonal" density="compact">{{ t('这台电脑上的 Codex 插件暂不支持查看过程。') }}</v-alert>
        <v-alert v-else-if="partialHistory" type="info" variant="tonal" density="compact" class="mb-4">{{ t('已读取最近一部分历史，可继续加载更早消息。') }}</v-alert>
        <div ref="listElement" class="session-messages">
          <v-btn v-if="olderHistory" variant="text" size="small" class="mb-4" block :loading="loadingHistory" @click="loadHistory(true)">{{ t('加载更早的消息') }}</v-btn>
          <template v-for="(message, index) in displayRows" :key="message.id">
            <div v-if="dayBreak(index)" class="session-day"><span>{{ dayLabel(message.time) }}</span></div>
            <div v-if="message.instructionHeading" class="session-instruction" :style="{ '--message-index': Math.min(index, 10) }">
              <button type="button" class="session-instruction-toggle" :class="{ 'is-open': expanded.has(message.id) }" :aria-expanded="expanded.has(message.id)" @click="toggle(message.id)">
                <v-icon icon="mdi-chevron-down" size="14" />
                <span>{{ t('已注入的指令') }} · {{ message.instructionHeading }}</span>
              </button>
              <Transition name="rr-rise"><div v-if="expanded.has(message.id)" class="session-instruction-body markdown-preview" data-no-i18n v-html="renderInstructionMarkdown(message.text)" /></Transition>
            </div>
            <ChatRow v-else class="session-message" :class="{ 'has-receipt': message.progress, 'has-updates': message.updates }" :data-message-id="message.id" :style="{ '--message-index': Math.min(index, 10) }"
              :data-message-role="message.role" :data-entry-id="message.id"
              :mine="message.role === 'user'" :self="message.role === 'user'"
              :name="message.role === 'assistant' ? agent?.label || agent?.provider : t('我')"
              :provider="agent?.provider" :time="message.time ? timeFormat.format(new Date(message.time)) : undefined"
              :previous="grouping.joinsPrevious.has(message.id)" :next="grouping.joinsNext.has(message.id)">
              <div v-if="message.updates" class="session-progress-group" :class="{ 'is-running': message.running }">
                <button type="button" class="session-progress-toggle" :aria-expanded="expanded.has(progressKey(message.updates))"
                  @click="toggle(progressKey(message.updates))">
                  <v-icon icon="mdi-chevron-right" size="16" aria-hidden="true" />
                  <span v-if="message.running">{{ t('进行中') }} · </span>{{ progressLabel(message.updates.length) }}
                </button>
                <div v-for="update in expanded.has(progressKey(message.updates)) ? message.updates : message.running ? message.updates.slice(-1) : []"
                  :key="update.id" class="session-progress-item" :data-entry-id="update.id"
                  :title="update.time ? timeFormat.format(new Date(update.time)) : undefined">
                  <ChatMessageBody :expanded="expanded.has(update.id)" @toggle="toggle(update.id)">
                    <ChatContent :text="update.text" :attachments="update.attachments" />
                  </ChatMessageBody>
                </div>
              </div>
              <ChatMessageBody v-if="!message.commentary" :class="{ 'session-progress-final': message.updates }" :expanded="expanded.has(message.id)" @toggle="toggle(message.id)">
                <ChatContent :text="message.text" :attachments="message.attachments" />
              </ChatMessageBody>
              <template v-if="message.progress" #actions>
                <AgentWebChatReceipt :progress="message.progress" :enabled="!!composerTarget" :refreshing="refreshing"
                  @act="actOnMessage(message.id)" @edit="editUndelivered(message.id)" :check-progress="loadHistory" />
              </template>
            </ChatRow>
          </template>
          <p v-if="selectedEntry?.live && !loadingHistory && !messages.length && !historyError" class="text-center text-body-2 text-medium-emphasis pa-8">{{ t('这段会话还没有可显示的正文。') }}</p>
        </div>
        </div>
        <div v-else key="empty" class="session-placeholder"><span class="session-placeholder-icon"><v-icon icon="mdi-forum-outline" size="34" /></span><p>{{ t('选择会话查看用户输入和最终回复。') }}</p></div>
      </Transition>
      <template #composer>
        <div v-if="unread" class="new-messages">
          <v-btn size="small" color="secondary" variant="flat" prepend-icon="mdi-arrow-down" @click="showLatest">{{ t('回到最新消息') }}</v-btn>
        </div>
        <div v-if="(composerTarget || manualKey) && currentSession" class="session-destination">
          <v-icon icon="mdi-monitor" size="17" aria-hidden="true" />
          <span :title="destinationLabel" data-no-i18n>{{ destinationLabel }}</span>
          <span v-if="manualKey">{{ t('请在原会话粘贴并发送') }}</span>
          <span v-else>{{ t('Agent 状态') }} · {{ t(sessionLabels[taskState(currentSession)]) }}</span>
        </div>
        <PersonaAgentSessionComposer :target="composerTarget" :manual-key="manualKey" :enqueue="enqueue" />
      </template>
      <template v-if="membersAvailable" #details>
        <div class="session-members-heading"><strong>{{ t('子 Agent') }}</strong>
          <v-btn icon="mdi-refresh" variant="text" size="small" :loading="loadingMembers" :aria-label="t('刷新子 Agent')" @click="loadMembers()" />
          <v-btn v-if="sidebar" icon="mdi-chevron-right" variant="text" size="small" :aria-label="t('收起子 Agent')" @click="toggleMembers" />
        </div>
        <v-alert v-if="memberError" type="error" variant="tonal" density="compact">{{ memberError }}</v-alert>
        <v-list v-else density="compact" class="session-member-list">
          <v-virtual-scroll :items="members" :item-height="104" renderless><template #default="{item,itemRef}:{item:PersonaAgentTask;itemRef?:VNodeRef}">
            <v-list-item :ref="itemRef" :key="item.id" :active="selectedMember?.id===item.id" class="session-member" @click="chooseMember(item)">
              <div class="session-member-top">
                <AgentAvatar :provider="agent?.provider" :size="20" />
                <span data-no-i18n>{{ agent?.label || (agent && providerLabel(agent.provider)) }}</span>
              </div>
              <strong data-no-i18n :title="sessionTitle(item)">{{ sessionTitle(item) }}</strong>
              <div v-if="item.preview || item.agentRole" class="session-member-note" data-no-i18n :title="item.preview || item.agentRole">{{ item.preview || item.agentRole }}</div>
              <span class="session-member-state" :class="taskState(item)">{{ t(sessionLabels[taskState(item)]) }}</span>
            </v-list-item>
          </template></v-virtual-scroll>
        </v-list>
        <p v-if="!members.length&&!loadingMembers&&!memberError" class="pa-3 text-caption text-medium-emphasis">{{t('此会话暂无子 Agent。')}}</p>
        <v-btn v-if="memberOffset!==null" block variant="text" :loading="loadingMembers" @click="loadMembers(true)">{{t('加载更多子 Agent')}}</v-btn>
      </template>
    </HistoryConversationLayout>
  </section>
</template>

<style scoped>
.session-notices{flex:none;max-height:25%;overflow:auto;overflow-wrap:anywhere;}
/* Motion constants of this panel. They live here so the plugin does not depend on a newer Web shell. */
.agent-session-history{--rr-ease-spring:cubic-bezier(.34,1.56,.64,1);--rr-stagger:24ms;display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;}
/* Scope these differences to the flat Agent view. Other histories keep their own layout. */
.agent-session-history :deep(.history-list){background:transparent;padding-inline-end:6px;}
.agent-session-history :deep(.history-search){padding:12px 0 8px;}
.agent-session-history :deep(.history-search .v-text-field){min-width:0;}
.agent-session-history :deep(.history-search .v-field){background:var(--rr-surface);box-shadow:inset 0 0 0 1px var(--rr-border);}
.agent-session-history :deep(.history-search .v-field--focused){box-shadow:inset 0 0 0 1px var(--rr-accent-strong);}
.agent-session-history :deep(.history-list-meta:not(:has(.history-list-state))){position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%);}
.agent-session-history :deep(.history-list-meta){padding-inline:4px;color:var(--rr-muted);}
.agent-session-history :deep(.history-session-scroll){background:transparent;scrollbar-gutter:auto;}
.agent-session-history :deep(.history-session-scroll .history-session-row.v-list-item){margin:0;padding:10px 9px;min-height:72px;border-radius:0;border-bottom:1px solid var(--rr-border-faint);}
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
.agent-session-history :deep(.history-info){padding:8px 0 0 6px;}
.session-members-heading,.session-info-title,.session-member-top,.session-parent-link,.session-tools{display:flex;align-items:center;}
.session-members-heading{padding:2px 0 8px;gap:2px;color:var(--rr-heading);font-size:var(--rr-text-md);}
.session-members-heading strong{flex:1;min-width:0;overflow-wrap:anywhere;}
.session-member-list.v-list{background:transparent;padding:0;}
.session-member-list .session-member.v-list-item{
  min-height:104px;padding:10px 12px;margin-bottom:10px;background:var(--rr-subtle);border:1px solid var(--rr-border-faint);
  border-radius:var(--rr-radius-m);color:var(--rr-text);font-size:var(--rr-text-sm);
}
.session-member-list .session-member.v-list-item--active{box-shadow:inset 0 0 0 1px var(--rr-accent-strong);}
.session-member-top{gap:7px;margin-bottom:6px;}
.session-member-top,.session-member-note{font-size:var(--rr-text-xs);color:var(--rr-muted);}
.session-member strong,.session-member-note,.session-member-top span,.session-parent-link span{display:block;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.session-member-state{display:inline-block;margin-top:6px;padding:1px 7px;border-radius:var(--rr-radius-l);font-size:var(--rr-text-xs);background:var(--rr-surface);color:var(--rr-muted);}
.session-member-state.running{background:var(--rr-accent-surface);color:var(--rr-accent-text);}
.session-member-state.waiting{background:var(--rr-warning-surface);color:var(--rr-warning-text);}
.session-member-state.done{background:var(--rr-success-surface);color:var(--rr-success-text);}
/* Session switch: the old pane leaves fast, the new one rises in. */
.session-swap-enter-active{transition:opacity var(--rr-duration-base) var(--rr-ease-out),transform var(--rr-duration-base) var(--rr-ease-out);}
.session-swap-leave-active{transition:opacity var(--rr-duration-exit) var(--rr-ease-in);}
.session-swap-enter-from{opacity:0;transform:translateY(var(--rr-motion-distance));}
.session-swap-leave-to{opacity:0;}
.session-body{min-width:0;}
.session-message.has-receipt{animation:none;}
.session-message.has-receipt :deep(.line){flex-direction:column;align-items:flex-end;gap:3px;}
.session-message.has-receipt :deep(.bubble){max-width:100%;background:var(--rr-accent-surface);}
.new-messages{position:relative;display:flex;justify-content:center;z-index:1;height:0;}
.new-messages .v-btn{position:absolute;bottom:8px;box-shadow:var(--rr-shadow-card);}
.session-parent-link{gap:6px;margin:6px 12px 12px;color:var(--rr-muted);font-size:var(--rr-text-xs);}
.session-remote-note{margin:0 12px 14px;}
/* The heading floats over the messages: content scrolls beneath a blurred bar. */
.session-heading{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:clamp(6px, .7vw, 10px);padding:14px clamp(6px, .8vw, 12px);margin-bottom:8px;background:var(--rr-canvas);}
.session-heading-text{min-width:0;flex:1 1 128px;}
.session-heading{flex-wrap:wrap;}
.session-tools{margin-inline-start:auto;}
.session-progress{flex:none;margin-inline-end:8px;}
.session-progress :deep(.v-label){font-size:var(--rr-text-sm);white-space:nowrap;color:var(--rr-heading);opacity:1;}
.has-updates :deep(.bubble){padding:0;background:transparent;}
.session-progress-final{width:fit-content;max-width:100%;margin-block-start:7px;padding:9px 13px;border-radius:inherit;background:rgba(var(--v-theme-on-surface),.07);}
.session-progress-toggle{display:inline-flex;align-items:center;gap:5px;min-height:30px;margin-inline-start:-6px;padding:3px 7px 3px 4px;border-radius:var(--rr-radius-s);font-size:var(--rr-text-sm);color:var(--rr-muted);}
.is-running .session-progress-toggle,.session-progress-toggle:hover{color:var(--rr-accent-text);}
.session-progress-toggle:hover{background:var(--rr-subtle);}
.session-progress-toggle:focus-visible{outline:2px solid var(--rr-accent-text);outline-offset:1px;}
.session-progress-toggle .v-icon{transition:transform var(--rr-duration-fast) var(--rr-ease-out);}
.session-progress-toggle[aria-expanded=true] .v-icon{transform:rotate(90deg);}
.session-progress-item{position:relative;padding:0 0 10px 23px;font-size:var(--rr-text-md);line-height:1.65;color:var(--rr-muted);}
.session-progress-toggle+.session-progress-item{margin-block-start:4px;}
.session-progress-item:last-child{padding-bottom:4px;}
.session-progress-item:not(:last-child)::before{content:'';position:absolute;left:5.5px;top:.83em;height:100%;width:1px;background:var(--rr-accent-border);}
.session-progress-item::after{content:'';position:absolute;left:2px;top:calc(.83em - 4px);width:8px;height:8px;border-radius:50%;background:var(--rr-surface);border:1px solid var(--rr-accent-text);box-shadow:0 0 0 3px var(--rr-surface);}
.is-running .session-progress-item:last-child{color:var(--rr-text);}
.is-running .session-progress-item:last-child::after{background:var(--rr-accent);border-color:var(--rr-accent);box-shadow:var(--rr-ring-accent);}
.session-heading h3,.session-cwd{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.session-heading h3{font-size:clamp(var(--rr-text-md), 1.2vw, 17px);font-weight:var(--rr-weight-strong);line-height:1.35;color:var(--rr-heading);}
.session-cwd{margin-top:2px;font-size:var(--rr-text-xs);color:var(--rr-muted);}
.session-destination{display:flex;flex:none;min-width:0;align-items:center;gap:8px;padding:9px 12px;margin:0 16px;border-radius:var(--rr-radius-m);background:var(--rr-subtle);color:var(--rr-muted);font-size:var(--rr-text-xs);}
.session-destination>span:first-of-type{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.session-destination>span:last-child{color:var(--rr-accent-text);}
.session-loading{margin:-8px 0 8px;height:2px;}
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
.session-messages{padding:0 16px 8px;min-width:0;}
/* Messages rise in sequence when a session opens; later ones share the last step. */
.session-message{animation:session-rise var(--rr-duration-base) var(--rr-ease-out) both;animation-delay:calc(var(--message-index,0) * var(--rr-stagger));}
@keyframes session-rise{from{opacity:0;transform:translateY(var(--rr-motion-distance));}}
.session-day{display:flex;align-items:center;gap:12px;margin:4px 0 20px;font-size:11px;color:rgba(var(--v-theme-on-surface),.5);}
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
.session-instruction{display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;gap:8px;margin-bottom:20px;animation:session-rise var(--rr-duration-base) var(--rr-ease-out) both;animation-delay:calc(var(--message-index,0) * var(--rr-stagger));}
.session-instruction-toggle{display:flex;min-width:0;align-items:center;gap:4px;max-width:100%;min-height:32px;padding:0 10px;color:rgba(var(--v-theme-on-surface),.64);font-size:12px;border:1px solid var(--rr-border-faint);border-radius:16px;transition:background-color var(--rr-duration-fast) var(--rr-ease-out),border-color var(--rr-duration-fast) var(--rr-ease-out);}
.session-instruction-toggle:hover,.session-instruction-toggle:focus-visible{background:rgba(var(--v-theme-on-surface),.08);border-color:var(--rr-border);}
.session-instruction-toggle .v-icon{flex:none;transition:transform var(--rr-duration-base) var(--rr-ease-out);}
.session-instruction-toggle.is-open .v-icon{transform:rotate(180deg);}
.session-instruction-toggle>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.session-instruction-body{width:100%;min-width:0;padding:12px 16px;background:rgba(var(--v-theme-on-surface),.045);border-radius:8px;overflow-wrap:anywhere;overflow-x:auto;}
.flat-filters{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0 6px;border-bottom:1px solid var(--rr-border);flex:none;}
.flat-filters button{white-space:nowrap;padding:7px 3px;min-height:36px;color:var(--rr-muted);border-bottom:2px solid transparent;font-size:var(--rr-text-sm);}
.flat-filters button:hover{color:var(--rr-accent-text);}
.flat-filters button:focus-visible,.session-member:focus-visible{outline:2px solid var(--rr-accent-text);outline-offset:-2px;}
.flat-filters button[aria-pressed=true]{color:var(--rr-accent-text);font-weight:var(--rr-weight-strong);border-color:var(--rr-accent-strong);}
.flat-source{display:grid;gap:6px;padding:10px 8px;color:var(--rr-muted);font-size:var(--rr-text-xs);}
.active-session-filters{display:flex;gap:4px;padding:6px 0;flex-wrap:wrap;}
.active-session-filters :deep(.v-chip__content){min-width:0;}
.active-session-filters span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
@media(max-width:760px){
  .agent-session-history :deep(.history-list){padding-inline-end:0;}
  .session-messages{padding:0 4px;}
  .session-progress-toggle{min-height:36px;}
  .session-progress-item{padding-inline-start:19px;}
  .session-progress-final{padding-inline:11px;}
  .session-list-back.v-btn{display:inline-grid;}
  .session-heading{padding:8px 0;gap:4px;}
  .session-heading .v-btn{width:clamp(32px, 9vw, 36px);height:36px;}
  .session-destination{margin-inline:0;padding:5px 8px;}
  .agent-session-history :deep(.session-composer){padding-inline:0;}
}
@media(prefers-reduced-motion:reduce){
  .session-message,.session-instruction,.session-placeholder-icon{animation:none;}
  .session-swap-enter-active,.session-swap-leave-active{transition:none;}
}
</style>
