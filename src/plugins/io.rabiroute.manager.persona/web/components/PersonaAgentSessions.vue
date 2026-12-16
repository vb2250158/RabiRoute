<script setup lang="ts">
import { useRoute } from 'vue-router';
import ChatRow from '../../../../../ribiwebgui/src/components/ChatRow.vue';
import ChatContent from '../../../../../ribiwebgui/src/components/ChatContent.vue';
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch, type VNodeRef } from 'vue';
import { createAgentSessionClient, agentSessionProject, agentSessionMembersAvailable, agentNodeLabel, agentSessionRunning, publishedSessionManifests, type AgentNode, type PersonaSessionAgent, type PersonaAgentTask } from '../persona/agentSessionClient';
import { readAgentSessionOverview, readAgentSessionSelection, writeAgentSessionOverview, writeAgentSessionSelection, type SessionSelection } from '../persona/agentSessionCache';
import { usePersonaService } from '../persona/personaServiceClient';
import { readSessionDirectory, directoryAgent, displayTask, moreDirectoryTasks, type SessionDirectory } from '../persona/agentSessionClient';
import { previewAccessDenied } from '../../../../../ribiwebgui/src/readPreviewCache';
import type { HistoryConversationDevice, HistoryConversationItem } from '../../../../../ribiwebgui/src/historyConversationPresentation';
import { groupAdjacentMessages, sameMessageGroupTime } from '../../../../../ribiwebgui/src/historyConversationPresentation';
import { agentHistoryMessages, latestAgentConversationPage, type AgentHistoryEvent, type AgentSessionMessage, type LoadOlderAgentHistory } from '../../../../../ribiwebgui/src/agentSessionHistory';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { pluginCatalogStore } from '../../../../../ribiwebgui/src/pluginCatalogStore';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';
import { chatHistoryScroller, chatHistoryViewport, waitForChatHistoryFrame } from '../../../../../ribiwebgui/src/personaChatHistoryLayout';
import { renderMarkdownPreview } from '../../../../../ribiwebgui/src/markdownPreview';
import { peerManagerPath } from '../../../../../ribiwebgui/src/peerManagerTarget';
import { managerEventSource } from '../../../../../ribiwebgui/src/managerApi';
import { agentAvatarPresentation } from '../../../../../ribiwebgui/src/agentAdapters/agentAvatarPresentation';
import { historyTimeValue } from '../../../../../ribiwebgui/src/historyConversationPresentation';
import { sessionState, sessionLabels, type SessionStatus } from '../../../../../ribiwebgui/src/historySessionState';
import { deviceSystemIcon } from '../../../../../ribiwebgui/src/deviceSystem';
import AgentAvatar from '../../../../../ribiwebgui/src/components/AgentAvatar.vue';
import HistoryConversationLayout from './HistoryConversationLayout.vue';
import PersonaAgentSessionComposer from './PersonaAgentSessionComposer.vue';
import { agentSessionDraftKey } from '../persona/agentWebChatDrafts';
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
  for (const entry of entries.values()) {
    const device = deviceIndex.get(entry.node.id) ?? { key: entry.node.id, title: agentNodeLabel(entry.node), online: entry.node.online };
    const provider = providerLabel(entry.agent.provider);
    for (const task of entry.tasks) {
      const project = projectFor(task.cwd || '');
      rows.push({
        key: entryKey(entry.node.id, entry.agent.key) + SEPARATOR + task.id,
        // An untitled session falls back to its id so every row stays selectable and searchable.
        title: task.title || task.id, preview: '', time: task.lastMessageTime || task.updatedAt || '',
        agentProvider: entry.agent.provider, device,
        subtitle: [device.title, task.cwd ? project.title : '', provider].filter(Boolean).join(' · '),
        state: sessionState(task, entry.live, device.online !== false),
        get running() { return agentSessionRunning(task); },
        group: { ...project, title: project.title || t('未指定项目') }
      });
    }
  }
  const times = new Map(rows.map(item => [item.key, historyTimeValue(item.time)]));
  return rows.sort((a,b) => times.get(b.key)! - times.get(a.key)!);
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
const filters = computed(() => (['all','running','waiting','idle','done','offline','stale'] as const).filter(
  key => ['all','running','waiting'].includes(key) || key === statusFilter.value || matchingText.value.some(row => row.state === key)));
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
/** Stable per selected session, so the detail pane cross-fades only when another session opens. */
const sessionKey = computed(() => selection.value ? selection.value.entry + SEPARATOR + selection.value.taskId : 'none');
function dayKey(time: string) { const date = new Date(time); return Number.isFinite(date.getTime()) ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : ''; }
/** A date rule appears whenever the calendar day changes between two messages. */
function dayBreak(index: number) {
  const message = messages.value[index];
  if (!message?.time) return false;
  const key = dayKey(message.time);
  return !!key && (index === 0 || dayKey(messages.value[index - 1]?.time || '') !== key);
}
function dayLabel(time: string) {
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.toLocaleDateString(locale.value, { year: 'numeric', month: 'long', day: 'numeric' })} ${date.toLocaleDateString(locale.value, { weekday: 'short' })}`;
}

const events = ref<AgentHistoryEvent[]>([]), expanded = ref(new Set<string>());
const listElement = ref<HTMLElement>(), virtualList = ref<{scrollToIndex(index:number):void}>();
const messages = computed(() => agentHistoryMessages(agent.value?.provider || '', events.value));
const grouping = computed(() => groupAdjacentMessages(messages.value, message => message.id, (previous, next) =>
  !previous.instructionHeading && !next.instructionHeading && previous.role === next.role
    && sameMessageGroupTime(Date.parse(previous.time) / 1000, Date.parse(next.time) / 1000)));
const offset = ref<number | null>(null), olderHistory = ref<LoadOlderAgentHistory | null>(null);
const loadingHistory = ref(false), loadingTasks = computed(() => !entries.size && nodeLoading.value);
const historyError = ref(''), partialHistory = ref(false);

const composerTarget = computed(() => props.active && selectedEntry.value?.live && agent.value && currentSession.value && !currentSession.value.archived && !currentSession.value.readOnly
  && (!agent.value.services || agent.value.services.sendMessages === true)
  ? { key: agentSessionDraftKey(selectedEntry.value, currentSessionId.value), agent: agent.value, threadId: currentSessionId.value }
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
function refreshAfterSend(key: string) { if (composerTarget.value?.key === key) void loadHistory(); }

let nodeRequest: AbortController | undefined, historyRequest: AbortController | undefined, memberRequest: AbortController | undefined;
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

async function loadHistory(more = false) {
  const owner = agent.value, sessionId = currentSessionId.value, loadOlder = olderHistory.value, node = selectedEntry.value?.node;
  if (!owner || !sessionId || !node || !selectedEntry.value?.live || (more && (loadingHistory.value || !loadOlder))) return;
  if (owner.services && owner.services.readMessageHistory !== true) {
    historyError.value = '该 Agent 端尚未提供会话历史读取能力。';
    return;
  }
  historyRequest?.abort(); const request = new AbortController(); historyRequest = request;
  loadingHistory.value = true; historyError.value = '';
  try {
    const client = clientFor(node);
    const page = more && loadOlder ? await loadOlder(request.signal)
      : await latestAgentConversationPage(owner.provider, (cursor, signal) => client.history(owner, sessionId, cursor, signal, true), request.signal);
    if (request.signal.aborted) return;
    const scroller = chatHistoryScroller(listElement.value), viewport = chatHistoryViewport(scroller);
    const anchor = [...(listElement.value?.querySelectorAll<HTMLElement>('.session-message') ?? [])]
      .find(element => element.getBoundingClientRect().bottom > viewport.top && element.getBoundingClientRect().top < viewport.bottom);
    const anchorId = anchor?.dataset.entryId, anchorTop = anchor?.getBoundingClientRect().top ?? 0;
    const followBottom = !more;
    events.value = [...new Map([...page.events, ...(more ? events.value : [])].map(event => [event.id, event])).values()];
    olderHistory.value = page.older;
    partialHistory.value = page.partial || more && partialHistory.value;
    await nextTick();
    const interrupt = () => request.abort(), interruptionEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const event of interruptionEvents) scroller.addEventListener(event, interrupt, {passive:true});
    try {
      if (followBottom && messages.value.length) virtualList.value?.scrollToIndex(messages.value.length - 1);
      let requestedAnchor = false;
      for (let frame = 0; frame < 12; frame++) {
        if (!await waitForChatHistoryFrame(request.signal)) break;
        if (followBottom) scroller.scrollTop = scroller.scrollHeight;
        else if (anchorId) {
          const restored = [...(listElement.value?.querySelectorAll<HTMLElement>('.session-message') ?? [])]
            .find(element => element.dataset.entryId === anchorId);
          if (restored) scroller.scrollTop += restored.getBoundingClientRect().top - anchorTop;
          else if (!requestedAnchor) {
            virtualList.value?.scrollToIndex(messages.value.findIndex(message => message.id === anchorId));
            requestedAnchor = true;
          }
        }
      }
    } finally {
      for (const event of interruptionEvents) scroller.removeEventListener(event, interrupt);
    }
  } catch (error) { if (!request.signal.aborted) historyError.value = userFacingError(error); }
  finally { if (historyRequest === request) loadingHistory.value = false; }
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
watch([() => selection.value?.entry, currentSessionId, () => selectedEntry.value?.live], () => {
  historyRequest?.abort();
  events.value = []; olderHistory.value = null; historyError.value = ''; partialHistory.value = false; expanded.value = new Set();
  if (currentSessionId.value && selectedEntry.value?.live) void loadHistory();
});
onBeforeUnmount(() => {
  closeDirectory();
  historyRequest?.abort(); memberRequest?.abort();
});
</script>

<template>
  <section class="agent-session-history">
    <HistoryConversationLayout :items="visibleItems" flat-sessions
      reveal-selected :selected="selection ? selection.entry + '\u0000' + selection.taskId : ''"
      v-model:search="query" :loading="loadingTasks" :detail-open="Boolean(selected)" :has-details="membersAvailable&&Boolean(selected)"
      details-title="子 Agent" v-model:info-open="membersOpen" @details-visible="membersVisible=$event" @select="chooseRoot" @back="back" @search="visibleItems.length === 1 && chooseRoot(visibleItems[0].key)">
      <template #list-actions>
        <v-btn variant="text" size="small" icon="mdi-filter-variant" :aria-label="t('筛选设备')" :aria-expanded="filtersOpen"
          :color="sourceFilter || filtersOpen ? 'primary' : undefined" @click="filtersOpen = !filtersOpen" />
        <v-btn icon="mdi-refresh" variant="text" size="small" :loading="nodeLoading" :aria-label="t('刷新节点')" :title="t('刷新节点')" @click="syncDirectory()" />
      </template>
      <template #list-notice>
        <div class="flat-filters">
          <button type="button" v-for="key in filters" :key="key" :aria-pressed="statusFilter === key" @click="statusFilter = key">
            {{ t(key === 'all' ? '全部' : sessionLabels[key]) }}
          </button>
        </div>
        <div class="flat-source" v-if="filtersOpen || sourceFilter">
          <v-autocomplete :model-value="sourceFilter || null" :items="deviceItems" :label="t('全部设备')" clearable
            density="compact" hide-details @update:model-value="sourceFilter = $event || ''" />
          <span v-if="sourceFilter && deviceStatus.get(sourceFilter) && (!items.length || deviceResults.get(sourceFilter) !== 'ready')">{{ t(deviceStatus.get(sourceFilter) || '') }}</span>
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
      <Transition name="session-swap" mode="out-in">
        <div v-if="currentSession" :key="sessionKey" class="session-body">
        <v-btn v-if="selectedMember" variant="text" prepend-icon="mdi-arrow-left" class="session-parent-link" :title="selected ? sessionTitle(selected) : ''" @click="selectedMember=undefined">{{t('返回主会话')}}</v-btn>
        <header class="session-heading">
          <AgentAvatar v-if="agent?.provider" :provider="agent.provider" :size="30" />
          <div class="session-heading-text"><h3 data-no-i18n>{{ sessionTitle(currentSession) }}</h3><div v-if="currentSession.cwd" class="session-cwd" data-no-i18n><v-icon icon="mdi-folder-outline" size="13" />{{ currentSession.cwd }}</div></div>
          <v-spacer />
          <v-btn icon="mdi-refresh" variant="text" size="small" :loading="loadingHistory" :aria-label="t('刷新会话历史')" @click="loadHistory()" />
        </header>
        <v-progress-linear v-if="loadingHistory && messages.length" indeterminate class="session-loading" :aria-label="t('正在加载历史记录')" />
        <v-alert v-if="selectedEntry && selectedEntry.node.kind !== 'local'" type="info" variant="tonal" density="compact" class="session-remote-note">
          {{ t('该会话位于远端节点') }} {{ agentNodeLabel(selectedEntry.node) }}，{{ t('发送会投递到远端电脑。') }}
        </v-alert>
        <v-alert v-if="historyError" type="error" variant="tonal" density="compact" class="mb-4">{{ historyError }}</v-alert>
        <v-alert v-else-if="partialHistory" type="info" variant="tonal" density="compact" class="mb-4">{{ t('已读取最近一部分历史，可继续加载更早消息。') }}</v-alert>
        <div class="session-messages">
          <v-btn v-if="olderHistory" variant="text" size="small" class="mb-4" block :loading="loadingHistory" @click="loadHistory(true)">{{ t('加载更早的消息') }}</v-btn>
          <template v-for="(message, index) in messages" :key="message.id">
            <div v-if="dayBreak(index)" class="session-day"><span>{{ dayLabel(message.time) }}</span></div>
            <div v-if="message.instructionHeading" class="session-instruction" :style="{ '--message-index': Math.min(index, 10) }">
              <button type="button" class="session-instruction-toggle" :class="{ 'is-open': expanded.has(message.id) }" :aria-expanded="expanded.has(message.id)" @click="toggle(message.id)">
                <v-icon icon="mdi-chevron-down" size="14" />
                <span>{{ t('已注入的指令') }} · {{ message.instructionHeading }}</span>
              </button>
              <Transition name="rr-rise"><div v-if="expanded.has(message.id)" class="session-instruction-body markdown-preview" data-no-i18n v-html="renderInstructionMarkdown(message.text)" /></Transition>
            </div>
            <ChatRow v-else class="session-message" :style="{ '--message-index': Math.min(index, 10) }"
              :data-message-role="message.role" :data-entry-id="message.id"
              :mine="message.role === 'user'" :self="message.role === 'user'"
              :name="message.role === 'assistant' ? agent?.label || agent?.provider : undefined"
              :provider="agent?.provider" :time="message.time ? new Date(message.time).toLocaleTimeString(locale, {hour:'2-digit',minute:'2-digit'}) : undefined"
              :previous="grouping.joinsPrevious.has(message.id)" :next="grouping.joinsNext.has(message.id)">
              <ChatMessageBody :expanded="expanded.has(message.id)" @toggle="toggle(message.id)">
                <ChatContent :text="message.text" :attachments="message.attachments" />
              </ChatMessageBody>
            </ChatRow>
          </template>
          <p v-if="selectedEntry?.live && !loadingHistory && !messages.length && !historyError" class="text-center text-body-2 text-medium-emphasis pa-8">{{ t('这段会话还没有可显示的正文。') }}</p>
        </div>
        </div>
        <div v-else key="empty" class="session-placeholder"><span class="session-placeholder-icon"><v-icon icon="mdi-forum-outline" size="34" /></span><p>{{ t('选择会话查看用户输入和最终回复。') }}</p></div>
      </Transition>
      <template #composer><PersonaAgentSessionComposer :target="composerTarget" :request="composerRequest" @sent="refreshAfterSend" /></template>
      <template v-if="membersAvailable" #details>
        <div class="session-members-heading"><span>{{ t('子 Agent') }}</span><v-btn icon="mdi-refresh" variant="text" size="x-small" :loading="loadingMembers" :aria-label="t('刷新子 Agent')" @click="loadMembers()" /></div>
        <v-alert v-if="memberError" type="error" variant="tonal" density="compact">{{ memberError }}</v-alert>
        <v-list v-else density="compact" class="session-member-list">
          <v-virtual-scroll :items="members" :item-height="64" renderless><template #default="{item,itemRef}:{item:PersonaAgentTask;itemRef?:VNodeRef}">
            <v-list-item data-no-i18n :ref="itemRef" :key="item.id" :active="selectedMember?.id===item.id" :title="sessionTitle(item)" :subtitle="item.preview||item.agentRole||''" @click="chooseMember(item)">
              <template #prepend><AgentAvatar :provider="agent?.provider" :size="32" /></template>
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
.session-members-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 6px;font-size:13px;}
.session-member-list :deep(.v-list-item){min-height:64px;padding-inline:6px;}
.session-member-list :deep(.agent-avatar){margin-right:8px;}
.session-member-list :deep(.v-list-item-title),.session-member-list :deep(.v-list-item-subtitle){font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
/* Session switch: the old pane leaves fast, the new one rises in. */
.session-swap-enter-active{transition:opacity var(--rr-duration-base) var(--rr-ease-out),transform var(--rr-duration-base) var(--rr-ease-out);}
.session-swap-leave-active{transition:opacity var(--rr-duration-exit) var(--rr-ease-in);}
.session-swap-enter-from{opacity:0;transform:translateY(var(--rr-motion-distance));}
.session-swap-leave-to{opacity:0;}
.session-body{min-width:0;}
.session-parent-link{align-self:flex-start;margin-bottom:4px;}
.session-remote-note{margin:-8px 0 16px;}
/* The heading floats over the messages: content scrolls beneath a blurred bar. */
.session-heading{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:12px;padding:10px 16px 12px;margin-bottom:16px;background:color-mix(in srgb, rgb(var(--v-theme-background)) 90%, transparent);backdrop-filter:blur(14px) saturate(1.4);border-bottom:1px solid var(--rr-border-faint);}
.session-heading-text{min-width:0;}
.session-heading h3{font-size:17px;font-weight:600;line-height:1.35;overflow-wrap:anywhere;}
.session-cwd{display:flex;align-items:center;gap:4px;margin-top:2px;font-size:12px;color:rgba(var(--v-theme-on-surface),.6);}
.session-cwd .v-icon{flex:none;opacity:.7;}
.session-loading{margin:-16px 0 16px;height:2px;}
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
@media(max-width:760px){.session-messages{padding:0 4px;}}
.flat-filters{display:flex;gap:15px;align-items:center;overflow-x:auto;scrollbar-width:thin;padding:0 12px;border-bottom:1px solid var(--rr-border);flex:none;}
.flat-filters button{white-space:nowrap;padding:7px 0 9px;color:var(--rr-muted);border-bottom:2px solid transparent;font-size:var(--rr-text-sm);}
.flat-filters button[aria-pressed=true]{color:var(--rr-accent-text);font-weight:var(--rr-weight-strong);border-color:var(--rr-accent-strong);}
.flat-source{display:grid;gap:6px;padding:10px 8px;color:var(--rr-muted);font-size:var(--rr-text-xs);}
</style>
