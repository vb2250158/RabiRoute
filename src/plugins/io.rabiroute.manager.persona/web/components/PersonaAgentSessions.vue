<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch, type VNodeRef } from 'vue';
import { createAgentSessionClient, agentSessionProject, agentSessionMembersAvailable, agentNodeLabel, agentSessionRunning, publishedSessionManifests, type AgentNode, type PersonaSessionAgent, type PersonaAgentTask } from '../persona/agentSessionClient';
import { readAgentSessionOverview, readAgentSessionSelection, writeAgentSessionOverview, writeAgentSessionSelection, type SessionSelection } from '../persona/agentSessionCache';
import { usePersonaService } from '../persona/personaServiceClient';
import { sessionOverview } from '../persona/agentSessionClient';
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
import { deviceSystemIcon } from '../../../../../ribiwebgui/src/deviceSystem';
import AgentAvatar from '../../../../../ribiwebgui/src/components/AgentAvatar.vue';
import HistoryConversationLayout from './HistoryConversationLayout.vue';
import PersonaAgentSessionComposer from './PersonaAgentSessionComposer.vue';
import ChatMessageBody from './ChatMessageBody.vue';
import LoadOlderHistory from './LoadOlderHistory.vue';

const props = defineProps<{ roleId: string; active: boolean }>();
// Resolved per call so the ambient fetch (and any later replacement) is always the one used.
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
  loading: boolean; error: string; readAt: number; live: boolean };
const SEPARATOR = '\u0000';
const entryKey = (nodeId: string, agentKey: string) => nodeId + SEPARATOR + agentKey;

const localNode: AgentNode = { id: 'local', kind: 'local', name: '本机', online: true };
const nodes = ref<AgentNode[]>([localNode]);
const nodeLoading = ref(false), nodeError = ref('');
const entries = reactive(new Map<string, SessionEntry>());
const deviceLoading = reactive(new Set<string>());
const deviceErrors = reactive(new Map<string, string>());
const deviceResults = reactive(new Map<string, 'ready' | 'no-agents' | 'partial'>());
/** Every node keeps its own client so a read can never borrow another computer's owner. */
const clients = new Map<string, ReturnType<typeof createAgentSessionClient>>();
const deviceRequests = new Map<string, AbortController>();
const activitySources = new Map<string, EventSource>();
const activityRequests = new Map<string, AbortController>();
const directoryClient = createAgentSessionClient(rawFetch);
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

function isNativeCodex(agent: PersonaSessionAgent) {
  return agent.provider === 'codex' && agentSessionMembersAvailable(agent);
}

function readActivityEvent(event: Event): { threadId: string | null; active: boolean } | undefined {
  try {
    const { threadId, active } = JSON.parse((event as MessageEvent).data);
    if ((typeof threadId === 'string' || threadId === null) && typeof active === 'boolean') return { threadId, active };
  } catch { /* A malformed notification leaves the current rows intact. */ }
}

function activitySource(node: AgentNode) {
  let source = activitySources.get(node.id);
  if (source) return source;
  source = managerEventSource(peerManagerPath(node.kind === 'peer' ? node.deviceId || '' : '', '/api/events'));
  activitySources.set(node.id, source);
  function update(threadId: string | null, active: boolean) {
    for (const entry of entries.values()) {
      if (entry.node.id !== node.id || !isNativeCodex(entry.agent)) continue;
      for (const task of entry.tasks) {
        if ((threadId === null || task.id === threadId) && agentSessionRunning(task) !== active) task.active = active;
      }
    }
  }
  source.addEventListener('codex_session_activity', event => {
    const change = readActivityEvent(event);
    if (change) update(change.threadId, change.active);
  });
  return source;
}

async function readTaskPage(node: AgentNode, agent: PersonaSessionAgent, offset: number, signal: AbortSignal) {
  const client = clientFor(node);
  if (!isNativeCodex(agent)) return client.tasks(agent, '', offset, signal);
  const source = activitySource(node);
  const changes = new Map<string, boolean>();
  let disconnected = false;
  const observe = (event: Event) => {
    const change = readActivityEvent(event);
    if (!change) return;
    if (change.threadId !== null) changes.set(change.threadId, change.active);
    else disconnect();
  };
  const disconnect = () => { disconnected = true; changes.clear(); };
  source.addEventListener('codex_session_activity', observe);
  try {
    const page = await client.tasks(agent, '', offset, signal, false);
    for (const task of page.items) {
      const change = changes.get(task.id);
      if (change !== undefined || disconnected) task.active = change ?? false;
    }
    return page;
  } finally {
    source.removeEventListener('codex_session_activity', observe);
  }
}

async function refreshDeviceActivity(node: AgentNode, signal: AbortSignal) {
  activityRequests.get(node.id)?.abort();
  const request = new AbortController();
  activityRequests.set(node.id, request);
  const source = activitySource(node);
  const changed = new Set<string>();
  let disconnected = false;
  const observe = (event: Event) => {
    const update = readActivityEvent(event);
    if (update?.threadId) changed.add(update.threadId);
    else if (update) disconnected = true;
  };
  source.addEventListener('codex_session_activity', observe);
  try {
    const active = await clientFor(node).activeCodexSessions(AbortSignal.any([signal, request.signal, AbortSignal.timeout(10000)]));
    if (!active || disconnected || signal.aborted || request.signal.aborted || !props.active) return;
    for (const entry of entries.values()) {
      if (entry.node.id !== node.id || !isNativeCodex(entry.agent) || !entry.live) continue;
      for (const task of entry.tasks) if (!changed.has(task.id)) task.active = active.has(task.id);
    }
  } catch { /* An activity refresh must not delay or erase the session list. */ }
  finally {
    source.removeEventListener('codex_session_activity', observe);
    if (activityRequests.get(node.id) === request) activityRequests.delete(node.id);
  }
}

const devices = computed<HistoryConversationDevice[]>(() => nodes.value.map(node => ({
  key: node.id,
  title: node.kind === 'instance' && !node.deviceId ? node.name : agentNodeLabel(node),
  // The same operating-system icon the Device control page uses for this computer.
  icon: deviceSystemIcon({ platform: node.platform, deviceKind: node.deviceKind, name: node.name, id: node.instanceId || node.deviceId || node.id }),
  online: node.kind === 'local' || node.online,
  status: node.status,
  path: node.kind === 'peer' ? node.deviceId : node.kind === 'instance' ? node.instanceId : undefined,
  // This Manager opens by default; every other node loads when the user opens it.
  defaultOpen: node.kind === 'local'
})));

const query = ref('');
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
    for (const task of entry.tasks) {
      const project = projectFor(task.cwd || '');
      rows.push({
        key: entryKey(entry.node.id, entry.agent.key) + SEPARATOR + task.id,
        // An untitled session falls back to its id so every row stays selectable and searchable.
        title: task.title || task.id, preview: '', time: task.lastMessageTime || task.updatedAt || '',
        agentProvider: entry.agent.provider, device,
        get running() { return agentSessionRunning(task); },
        group: { ...project, title: project.title || t('未指定项目') }
      });
    }
  }
  return rows;
});
/** A search needle is matched once per row, and only changed rows rebuild. */
const searchNeedle = computed(() => query.value.trim().toLowerCase());
const visibleItems = computed(() => {
  const needle = searchNeedle.value;
  if (!needle) return items.value;
  // A session may arrive without a title; the fallback keeps one untitled row from breaking search.
  return items.value.filter(item => (item.title || '').toLowerCase().includes(needle) || (item.group?.title || '').toLowerCase().includes(needle));
});
const deviceStatus = computed(() => {
  const withSessions = new Set(items.value.map(item => item.device?.key));
  const status = new Map<string, string>();
  for (const { id, online } of nodes.value) {
    if (!online) continue;
    const result = deviceResults.get(id);
    if (deviceLoading.has(id)) status.set(id, '正在读取会话…');
    else if (deviceErrors.has(id) || result === 'partial') status.set(id, '会话读取未完成');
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
const loadingHistory = ref(false), loadingTasks = computed(() => !entries.size && (nodeLoading.value || deviceLoading.has('local')));
const taskError = ref(''), historyError = ref(''), partialHistory = ref(false);

const composerTarget = computed(() => props.active && selectedEntry.value?.live && agent.value && currentSession.value && !currentSession.value.archived && !currentSession.value.readOnly
  && (!agent.value.services || agent.value.services.sendMessages === true)
  ? { key: JSON.stringify([selectedEntry.value?.node.id, agent.value.key, currentSessionId.value]), agent: agent.value, threadId: currentSessionId.value }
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
let directoryReady = false;

function storeOverview() {
  // Until discovery finishes, persist only pages confirmed by this Manager.
  const pages = [...entries.values()];
  if (!directoryReady && !pages.some(page => page.live && page.node.kind === 'local')) return;
  writeAgentSessionOverview(personaSource, loadedRole, {
    nodes: directoryReady ? nodes.value : [localNode],
    pages: directoryReady ? pages : pages.filter(page => page.live)
  });
}

function restoreOverview(roleId: string) {
  const saved = readAgentSessionOverview(personaSource, roleId);
  selection.value = readAgentSessionSelection(personaSource, roleId, saved?.selection);
  if (saved?.selection && selection.value) writeAgentSessionSelection(personaSource, roleId, selection.value);
  if (!saved) return;
  nodes.value = [...saved.nodes];
  for (const page of saved.pages) entries.set(page.key, { ...page, tasks: [...page.tasks], loading: false, error: '', live: false });
}

async function loadNodes() {
  nodeRequest?.abort(); const request = new AbortController(); nodeRequest = request;
  nodeLoading.value = true; nodeError.value = '';
  try {
    const result = await directoryClient.nodes(request.signal);
    if (request.signal.aborted) return;
    nodes.value = result;
    directoryReady = true;
    const currentNodes = new Set(result.map(node => node.id));
    for (const [key, entry] of entries) if (!currentNodes.has(entry.node.id)) entries.delete(key);
    // The local Manager already started reading. Only a remembered remote needs discovery.
    if (props.active) void prefetchDevices(result.filter(node => node.kind !== 'local'));
    storeOverview();
  } catch (error) {
    if (!request.signal.aborted) {
      if (previewAccessDenied((error as { status?: number })?.status)) {
        directoryReady = false;
        for (const read of deviceRequests.values()) read.abort();
        deviceFlights.clear(); deviceResults.clear();
        entries.clear(); nodes.value = [localNode]; selection.value = undefined;
        writeAgentSessionOverview(personaSource, loadedRole, undefined);
        if ((error as { status?: number })?.status !== 404) writeAgentSessionSelection(personaSource, loadedRole, null);
      }
      nodeError.value = userFacingError(error);
    }
  }
  finally { if (nodeRequest === request) nodeLoading.value = false; }
}

/**
 * This Manager reads on first paint. Every other computer waits for the user to open it,
 * because a closed device only needs its name, status and icon — reading a dozen endpoints
 * on nine idle computers would spend the user's bandwidth for rows nobody has opened.
 */
async function prefetchDevices(list: readonly AgentNode[], force = false) {
  const selectedNode = selection.value?.entry.split(SEPARATOR, 1)[0];
  await Promise.all(list.filter(node => node.kind === 'local' || node.id === selectedNode).map(node => loadDevice(node, force)));
}

/** Reading a node loads its Agent endpoints once and their first session page. */
const deviceFlights = new Map<string, Promise<void>>();
function loadDevice(node: AgentNode, force = false): Promise<void> {
  // A forced refresh supersedes an in-flight read instead of joining it, so the rows it
  // returns are always the ones produced after the caller cleared the list.
  const running = force ? undefined : deviceFlights.get(node.id);
  if (running) return running;
  const result = deviceResults.get(node.id);
  if (!force && (result === 'ready' || result === 'no-agents')) return Promise.resolve();
  if (node.online === false) return Promise.resolve();
  const flight = readDevice(node, force).finally(() => { if (deviceFlights.get(node.id) === flight) deviceFlights.delete(node.id); });
  deviceFlights.set(node.id, flight);
  return flight;
}
async function readDevice(node: AgentNode, force: boolean): Promise<void> {
  deviceRequests.get(node.id)?.abort();
  const request = new AbortController();
  deviceRequests.set(node.id, request);
  activityRequests.get(node.id)?.abort();
  deviceResults.delete(node.id);
  deviceLoading.add(node.id); deviceErrors.delete(node.id);
  try {
    const client = clientFor(node);
    const overview = force ? undefined : await sessionOverview(rawFetch, node, request.signal);
    if (request.signal.aborted || !props.active) return;
    const pages: Promise<void>[] = [];
    let savedFirstPage = false;
    const currentKeys = new Set<string>();
    const issues: { key: string; provider: string; message: string }[] = [];
    // Only misses need an owner read. Explicit refresh bypasses the cached first pages.
    for await (const item of client.agentsStream(props.roleId, request.signal)) {
      if (request.signal.aborted || !props.active) return;
      const key = entryKey(node.id, item.key);
      currentKeys.add(key);
      const cached = entries.get(key);
      if (!force && cached?.live && !cached.error) continue;
      const first = overview?.(item);
      if (first === null && !cached && selection.value?.entry !== key) {
        issues.push({ key: item.key, provider: item.label || item.provider, message: '会话读取未完成' });
        continue;
      }
      if (cached) cached.loading = true;
      pages.push((first ? Promise.resolve(first) : readTaskPage(node, item, 0, request.signal)).then(async page => {
        if (request.signal.aborted) return;
        const remembered = selection.value;
        const restore = remembered?.entry === key && !page.items.some(task => task.id === remembered.taskId);
        if (!page.items.length && !restore) { entries.delete(key); return; }
        entries.set(key, { key, node, agent: item, tasks: page.items, nextOffset: page.nextOffset, loading: false, error: '', readAt: Date.now(), live: true });
        // A slow adapter must not prevent the next visit from showing the first page.
        if (node.kind === 'local' && page.items.length && !savedFirstPage) {
          savedFirstPage = true;
          storeOverview();
        }
        if (isNativeCodex(item)) void refreshDeviceActivity(node, request.signal);
        // Looking up an older selection must not hold back the new first page.
        if (restore && remembered) {
          const entry = entries.get(key)!;
          const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
          const task = await client.session(item, remembered.taskId, signal).catch(() => undefined);
          if (request.signal.aborted || entries.get(key) !== entry) return;
          if (task && selection.value === remembered && !entry.tasks.some(row => row.id === task.id)) entry.tasks.push(task);
          if (!entry.tasks.length) entries.delete(key);
        }
      }, error => {
        if (request.signal.aborted) return;
        const message = userFacingError(error);
        issues.push({ key: item.key, provider: item.label || item.provider, message });
        if (!cached || previewAccessDenied((error as { status?: number })?.status)) { entries.delete(key); return; }
        entries.set(key, { ...cached, node, agent: item, live: false, loading: false, error: message });
      }));
    }
    await Promise.all(pages);
    if (!request.signal.aborted) {
      for (const [key, entry] of entries) if (entry.node.id === node.id && !currentKeys.has(key)) entries.delete(key);
      deviceResults.set(node.id, issues.length ? 'partial' : currentKeys.size ? 'ready' : 'no-agents');
      storeOverview();
    }
  } catch (error) {
    if (!request.signal.aborted) {
      if (previewAccessDenied((error as { status?: number })?.status)) {
        for (const [key, entry] of entries) if (entry.node.id === node.id) entries.delete(key);
        if (node.kind === 'local') writeAgentSessionOverview(personaSource, loadedRole, undefined);
      }
      deviceErrors.set(node.id, userFacingError(error));
    }
  } finally {
    if (deviceRequests.get(node.id) === request) {
      deviceRequests.delete(node.id);
      deviceLoading.delete(node.id);
    }
  }
}
function expandDevice(id: string) {
  const node = nodes.value.find(item => item.id === id);
  if (node) void loadDevice(node);
}
watch(() => localSessionManifests.value.map(item => {
  const services = item.capabilities.agentServices;
  return services?.listSessions ? `${item.type}:${Object.keys(services).sort().join(',')}` : '';
}).filter(Boolean).sort().join('|'), () => {
  if (props.active) void loadDevice(nodes.value.find(node => node.kind === 'local') ?? localNode, true);
});

async function loadMore(entry: SessionEntry) {
  if (entry.loading || entry.nextOffset === null) return;
  entry.loading = true; entry.error = '';
  const key = entry.key, offset = entry.nextOffset;
  const request = new AbortController();
  moreRequests.set(key, request);
  try {
    const page = await readTaskPage(entry.node, entry.agent, offset, request.signal);
    // A refresh, a role change or a newer page read replaces the entry; late rows must not land there.
    if (request.signal.aborted || entries.get(key) !== entry) return;
    entry.tasks = [...new Map([...entry.tasks, ...page.items].map(task => [task.id, task])).values()];
    entry.nextOffset = page.nextOffset;
  } catch (error) { if (!request.signal.aborted) entry.error = userFacingError(error); }
  finally {
    if (moreRequests.get(key) === request) moreRequests.delete(key);
    entry.loading = false;
  }
}
async function refreshAll() {
  taskError.value = '';
  const previouslyRead = new Set([...deviceResults.keys(), ...deviceRequests.keys(), ...deviceErrors.keys()]);
  // Cancel every in-flight node read first: a superseded flight must not write rows after
  // the lists below are cleared.
  for (const request of deviceRequests.values()) request.abort();
  deviceRequests.clear();
  deviceFlights.clear();
  deviceLoading.clear();
  for (const request of moreRequests.values()) request.abort();
  moreRequests.clear();
  deviceResults.clear(); deviceErrors.clear();
  const selectedNode = selection.value?.entry.split(SEPARATOR, 1)[0];
  await Promise.all(nodes.value.filter(node => node.kind === 'local' || node.id === selectedNode || previouslyRead.has(node.id))
    .map(node => loadDevice(node, true)));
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

watch(() => [props.roleId, props.active], () => {
  if (!props.active) { nodeRequest?.abort(); historyRequest?.abort(); memberRequest?.abort();
    for (const request of deviceRequests.values()) request.abort();
    for (const request of activityRequests.values()) request.abort();
    deviceRequests.clear(); deviceFlights.clear(); deviceLoading.clear(); return;
  }
  if (loadedRole !== props.roleId) {
    for (const request of deviceRequests.values()) request.abort();
    for (const request of activityRequests.values()) request.abort();
    deviceRequests.clear(); deviceFlights.clear();
    deviceLoading.clear();
    entries.clear(); deviceResults.clear(); deviceErrors.clear();
    selection.value = undefined; events.value = []; members.value = [];
    loadedRole = props.roleId;
    directoryReady = false;
    nodes.value = [localNode];
    restoreOverview(loadedRole);
    // Local providers come from the Manager's plugin catalog. Peer discovery can take
    // a full network timeout and supplies no local Agent bindings.
    void loadDevice(localNode);
    void loadNodes();
  } else if (!directoryReady) {
    void loadDevice(localNode);
    void loadNodes();
  } else if ([...entries.values()].some(entry => entry.error) || !entries.size) {
    // A cancelled or failed read resumes; a completed one is left alone.
    void prefetchDevices(nodes.value);
    if (currentSessionId.value && !events.value.length) void loadHistory();
  } else if (currentSessionId.value && !events.value.length) {
    void loadHistory();
  }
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
  nodeRequest?.abort(); historyRequest?.abort(); memberRequest?.abort();
  for (const request of deviceRequests.values()) request.abort();
  for (const request of activityRequests.values()) request.abort();
  for (const request of moreRequests.values()) request.abort();
  deviceRequests.clear(); moreRequests.clear(); deviceFlights.clear();
  for (const source of activitySources.values()) source.close();
  activitySources.clear();
});
</script>

<template>
  <section class="agent-session-history">
    <HistoryConversationLayout :items="visibleItems" :devices="devices" :device-loading="deviceLoading" :device-status="deviceStatus"
      :compact="true" :project-preview-limit="5" reveal-selected :selected="selection ? selection.entry + '\u0000' + selection.taskId : ''"
      v-model:search="query" :loading="loadingTasks" :detail-open="Boolean(selected)" :has-details="membersAvailable&&Boolean(selected)"
      details-title="子 Agent" v-model:info-open="membersOpen" @details-visible="membersVisible=$event" @select="chooseRoot" @back="back" @expand-device="expandDevice">
      <template #list-actions>
        <v-btn icon="mdi-refresh" variant="text" size="small" :loading="nodeLoading" :aria-label="t('刷新节点')" :title="t('刷新节点')" @click="nodeLoading || (loadNodes(), refreshAll())" />
      </template>
      <template #list-notice>
        <v-alert v-if="nodeError" type="warning" variant="tonal" density="compact" class="mx-2 mb-1">{{ nodeError }}</v-alert>
        <v-alert v-for="[deviceId, message] in [...deviceErrors]" :key="deviceId" type="error" variant="tonal" density="compact" class="mx-2 mb-1">{{ message }}</v-alert>
        <v-alert v-if="taskError" type="error" variant="tonal" density="compact" class="mx-2 mb-1">{{ taskError }}</v-alert>
      </template>
      <template #list-footer>
        <v-btn v-if="selectedEntry?.nextOffset !== null && selectedEntry" block variant="text" size="small" :loading="selectedEntry?.loading" @click="loadMore(selectedEntry!)">{{ t('加载更多会话') }}</v-btn>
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
            <article v-else class="session-message" :class="{ 'session-user': message.role === 'user', 'joins-previous': grouping.joinsPrevious.has(message.id), 'joins-next': grouping.joinsNext.has(message.id) }" :style="{ '--message-index': Math.min(index, 10) }" :data-message-role="message.role" :data-entry-id="message.id">
              <AgentAvatar v-if="!grouping.joinsPrevious.has(message.id)" :provider="agent?.provider" :kind="message.role === 'user' ? 'user' : 'agent'" :size="40" />
              <span v-else class="session-avatar-spacer" aria-hidden="true" />
              <div class="session-message-content">
                <div v-if="!grouping.joinsPrevious.has(message.id)" class="session-sender">{{ message.role === 'user' ? t('用户') : t('最终回复') }}<time v-if="message.time" :datetime="message.time">{{ new Date(message.time).toLocaleString(locale) }}</time></div>
                <div class="session-bubble" :title="grouping.joinsPrevious.has(message.id) ? new Date(message.time).toLocaleString(locale) : undefined"><ChatMessageBody :expanded="expanded.has(message.id)" @toggle="toggle(message.id)"><div class="markdown-preview" data-no-i18n v-html="renderMarkdownPreview(message.text)" /></ChatMessageBody></div>
              </div>
            </article>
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
.session-message{display:flex;gap:12px;margin-bottom:24px;min-width:0;animation:session-rise var(--rr-duration-base) var(--rr-ease-out) both;animation-delay:calc(var(--message-index,0) * var(--rr-stagger));}
@keyframes session-rise{from{opacity:0;transform:translateY(var(--rr-motion-distance));}}
.session-day{display:flex;align-items:center;gap:12px;margin:4px 0 20px;font-size:11px;color:rgba(var(--v-theme-on-surface),.5);}
.session-day::before,.session-day::after{content:'';flex:1;height:1px;background:var(--rr-border-faint);}
.session-day>span{flex:none;}
.session-message-content{min-width:0;max-width:92%;}
.session-sender{display:flex;align-items:center;gap:10px;margin-bottom:6px;font-size:12px;font-weight:600;color:rgba(var(--v-theme-on-surface),.78);}
.session-sender time{font-size:11px;font-weight:400;color:rgba(var(--v-theme-on-surface),.5);}
.session-bubble{padding:12px 16px;border:1px solid var(--rr-border-faint);border-radius:4px 16px 16px 16px;background:rgba(var(--v-theme-on-surface),.045);overflow-wrap:anywhere;transition:border-color var(--rr-duration-fast) var(--rr-ease-out);}
.session-bubble:hover{border-color:var(--rr-border);}
.session-user{flex-direction:row-reverse;}
.session-user .session-sender{justify-content:flex-end;}
.session-user .session-bubble{border-radius:16px 4px 16px 16px;border-color:transparent;background:color-mix(in srgb, rgb(var(--v-theme-secondary)) 13%, transparent);}
.session-avatar-spacer{flex:0 0 40px;}
.session-message.joins-next{margin-bottom:3px;}
.session-message.joins-next:not(.session-user) .session-bubble{border-end-start-radius:3px;}
.session-user.joins-next .session-bubble{border-end-end-radius:3px;}
.session-bubble .markdown-preview{max-inline-size:900px;}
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
.session-instruction{display:grid;justify-items:center;gap:8px;margin-bottom:20px;animation:session-rise var(--rr-duration-base) var(--rr-ease-out) both;animation-delay:calc(var(--message-index,0) * var(--rr-stagger));}
.session-instruction-toggle{display:flex;align-items:center;gap:4px;max-width:100%;min-height:32px;padding:0 10px;color:rgba(var(--v-theme-on-surface),.64);font-size:12px;border:1px solid var(--rr-border-faint);border-radius:16px;transition:background-color var(--rr-duration-fast) var(--rr-ease-out),border-color var(--rr-duration-fast) var(--rr-ease-out);}
.session-instruction-toggle:hover,.session-instruction-toggle:focus-visible{background:rgba(var(--v-theme-on-surface),.08);border-color:var(--rr-border);}
.session-instruction-toggle .v-icon{flex:none;transition:transform var(--rr-duration-base) var(--rr-ease-out);}
.session-instruction-toggle.is-open .v-icon{transform:rotate(180deg);}
.session-instruction-toggle>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.session-instruction-body{width:100%;min-width:0;padding:12px 16px;background:rgba(var(--v-theme-on-surface),.045);border-radius:8px;overflow-wrap:anywhere;overflow-x:auto;}
@media(max-width:760px){.session-messages{padding:0 4px;}.session-message-content{max-width:calc(100% - 52px);}.session-sender{flex-wrap:wrap;gap:4px 10px;}}
</style>
