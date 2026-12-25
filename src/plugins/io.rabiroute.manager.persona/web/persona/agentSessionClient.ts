import { agentMessagePreview } from '@shared/agentSessionMessages';
import { agentHistoryEvents, agentHistoryMessages, agentHistoryNextCursor } from '../../../../../ribiwebgui/src/agentSessionHistory';
import type { GatewayDefinition } from '@shared/gatewayConfigModel';
import { normalizeRouteAgentTargets, type RouteAgentTarget } from '@shared/routeAgentTargets';
import { normalizeAgentInstanceBinding } from '@shared/agentInstance';
import { postRouteAgentThreadAction } from '../../../../../ribiwebgui/src/routeAgentThreadClient';
import { peerManagerPath } from '../../../../../ribiwebgui/src/peerManagerTarget';
import { parseWebPluginCatalogResponse, type WebPluginCatalog } from '../../../../../ribiwebgui/src/pluginCatalogClient';
import type { AgentAdapterCapabilities, AgentAdapterManifest } from '@shared/agentAdapterCapabilities';
import { hasManualChat } from '../agentSessionSupport';
import { chatImageData } from '../../../../../ribiwebgui/src/chatMarkdown';

export type AgentNodeKind = 'local' | 'peer' | 'instance';
/** One selectable session source, taken from the shared computer directory. */
export type AgentNode = {
  id: string; kind: AgentNodeKind; name: string; online: boolean;
  /** Directory status keeps `unknown` distinguishable from a confirmed offline PC. */
  status?: string;
  platform?: string; deviceKind?: string;
  deviceId?: string; instanceId?: string; detail?: string; latencyMs?: number | null;
  agents?: ReadonlyArray<{ agentId: string; name: string; provider: string; enabled?: boolean; routeId?: string; workspace?: string }>;
};
export type PersonaSessionAgent = RouteAgentTarget & {
  key: string; dshBaseUrl?: string; routes: string[]; label?: string; nodeId?: string; nodeName?: string; nodeKind?: AgentNodeKind;
  services?: AgentAdapterCapabilities['agentServices']; usesOwnerDirectory?: boolean; manualHandoff?: boolean; acceptsImages?: boolean;
};
export type PersonaAgentTask = { id: string; title: string; cwd?: string; updatedAt?: string; archived?: boolean; readOnly?: boolean; parentThreadId?:string; agentNickname?:string; agentRole?:string; preview?:string; previewUnavailable?:boolean; lastMessageTime?:string; active?:boolean; state?:string; status?:{type?:string} };

/** Only the session owner can confirm a running turn. */
export function agentSessionRunning(task: PersonaAgentTask): boolean {
  return !task.archived && (task.active ?? (task.status?.type === 'active'));
}

export function agentSessionMembersAvailable(agent:PersonaSessionAgent|undefined):boolean {
  return Boolean(agent?.services?.viewSubagents && agent.provider !== 'codex'
    || agent?.provider === 'codex' && !agent.binding && agent.nodeKind !== 'instance');
}

/** Remote nodes keep the same session layout, so only genuinely executable providers become tabs. */
export const remoteAgentProviders = ['codex', 'dsh', 'grokBot', 'workbuddy', 'antigravity', 'copilotCli'] as const;
/** Session owners recognized by older Managers that do not publish service capabilities. */
export const historyCapableProviders = ['codex', 'dsh', 'grokBot', 'workbuddy', 'antigravity'] as const;
/** One page covers a node's first screen; older sessions stay available through continuation. */
export const SESSION_PAGE_SIZE = 30;
type OverviewSource = {
  sourceId: string; host?: boolean; deviceId?: string; instanceId: string; agentId: string; provider: string;
  computer: string; label: string; state: string; observedAt?: number | null;
  items?: DirectoryTask[]; threadCount?: number; hasMore?: boolean; complete?: boolean;
};
type DirectoryTask = PersonaAgentTask & { state?: string; rootSession?: boolean; sourceId?: string };
const directoryPath = '/api/agent/thread-directory';
export function displayTask(row: DirectoryTask): PersonaAgentTask {
  return { ...row, active: row.state ? row.state === 'running' : undefined };
}
async function directoryData(request: typeof fetch, params: URLSearchParams, signal: AbortSignal) {
  const response = await request(directoryPath + '?' + params, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  });
  if (!response.ok) throw Object.assign(new Error(response.status === 401 || response.status === 403
    ? 'Agent 会话目录访问受限。' : 'Agent 会话目录暂时不可用。'), { status: response.status });
  const body = await response.json();
  if (body.code !== 0 || !Array.isArray(body.data?.sources)) throw new Error('Agent 会话目录暂时不可用。');
  return body.data as { ready: boolean; peerReady: boolean; sources: OverviewSource[]; threads?: DirectoryTask[]; nextOffset?: number | null };
}

/** Same snapshot as list_threads. Expanding a node only projects rows already returned. */
export async function readSessionDirectory(request: typeof fetch, signal: AbortSignal) {
  const data = await directoryData(request, new URLSearchParams({ view: 'overview', limit: String(SESSION_PAGE_SIZE) }), signal);
  const groups = new Map<string, { node: AgentNode; sources: OverviewSource[] }>();
  for (const source of data.sources) {
    const peer = source.deviceId;
    const host = source.host === true || !source.agentId;
    const id = host ? peer ? 'peer:' + peer : 'local'
      : peer ? 'peer-node:' + JSON.stringify([peer, source.instanceId]) : 'node:' + source.instanceId;
    let group = groups.get(id);
    if (!group) {
      group = { node: { id, name: source.computer || source.instanceId,
        kind: host ? peer ? 'peer' : 'local' : 'instance', instanceId: source.instanceId,
        deviceId: peer, online: false, status: 'offline' }, sources: [] };
      groups.set(id, group);
    }
    if (source.state !== 'offline') {
      group.node.online = true;
      group.node.status = 'online';
    }
    if (source.provider && source.agentId) group.sources.push(source);
  }
  return { groups, ready: data.ready, peerReady: data.peerReady };
}
export type SessionDirectory = Awaited<ReturnType<typeof readSessionDirectory>>;

export function directoryAgent(node: AgentNode, source: OverviewSource, manifests: readonly AgentAdapterManifest[]): PersonaSessionAgent | undefined {
  const { provider, agentId, instanceId } = source;
  const bound = node.kind === 'instance';
  if (bound && !bindableInstanceAgent(agentId)) return;
  if (!bound && agentId !== 'local:' + provider && !(provider === 'dsh' && agentId.startsWith('local:dsh:'))) return;
  const key = bound ? 'instance:' + node.id + ':' + agentId : node.id + ':' + provider;
  const manifest = node.kind === 'local' ? manifests.find(item => item.type === provider) : undefined;
  return { key, id: bound ? key : node.kind + ':' + key, provider, routes: [], nodeId: node.id,
    nodeKind: node.kind, nodeName: node.name, label: source.label, ...sessionProviderDetails(manifest),
    ...(bound ? { binding: { instanceId, agentId, ...(node.deviceId ? { ownerDeviceId: node.deviceId } : {}) } } : {}) };
}

/** Ranked pages and provider-ordered previews have different offsets. Deduplicate by ID at the caller. */
export async function moreDirectoryTasks(request: typeof fetch, node: AgentNode, provider: string, sourceId: string,
  offset: number, signal: AbortSignal) {
  const params = new URLSearchParams({ provider, deviceId: node.deviceId || node.instanceId!, limit: '200', offset: String(offset) });
  if (!node.deviceId) params.set('scope', 'local');
  const data = await directoryData(request, params, signal);
  if (!Array.isArray(data.threads)) throw new Error('Agent 会话目录暂时不可用。');
  const roots = node.kind !== 'instance' && provider === 'codex';
  const items = data.threads.filter(row => row.sourceId === sourceId && (!roots || row.rootSession)).map(displayTask);
  return { items, nextOffset: data.nextOffset ?? null };
}

/** Single-owner lookup for the endpoint picker, also backed by the directory. */
export async function sessionOverview(request: typeof fetch, node: AgentNode, signal: AbortSignal) {
  const params = new URLSearchParams({ view: 'overview', limit: String(SESSION_PAGE_SIZE) });
  if (node.deviceId) params.set('deviceId', node.deviceId);
  else params.set('scope', 'local');
  const { sources, ready: scanned } = await directoryData(request, params, signal);
  return (agent: PersonaSessionAgent) => {
    if (agent.dshBaseUrl) return;
    const matches = sources.filter(source => source?.deviceId === node.deviceId && source?.provider === agent.provider &&
      (agent.binding ? source.host === false && source.instanceId === agent.binding.instanceId && source.agentId === agent.binding.agentId
        : source.host === true && (source.agentId === 'local:' + agent.provider || agent.provider === 'dsh' && source.agentId.startsWith('local:dsh:')) && (!node.instanceId || node.instanceId === source.instanceId)));
    const source = matches.length === 1 ? matches[0] : undefined;
    // A completed scan already tried these owners. Avoid filling the browser's
    // connection pool with retries for adapters which have never returned a row.
    if (scanned && node.kind === 'local' && source?.state === 'unavailable' && source.threadCount === 0 &&
        agent.provider !== 'codex' && agent.provider !== 'dsh') return null;
    if (!source || source.state !== 'ready' && source.observedAt == null || !Array.isArray(source.items) || (!source.items.length && source.hasMore)) return;
    return { items: source.items.map((row): PersonaAgentTask => ({ ...row, ...(['running', 'waiting', 'idle'].includes(row.state ?? '') ? { active: row.state === 'running' } : {}) })),
      nextOffset: source.hasMore ? source.items.length : null };
  };
}
/** Adapters that answer by calling a remote vendor are slower than a local file read, but a
 * provider stuck in its own retry loop must still not hold the list open. */
export const PROBE_TIMEOUT_REMOTE_MS = 4000;

export function agentNodeLabel(node: AgentNode): string {
  return node.name || node.deviceId || node.instanceId || node.id;
}

/** Instance Agent IDs must satisfy the shared binding contract before they can be selected. */
function bindableInstanceAgent(agentId: string): boolean {
  try { normalizeAgentInstanceBinding({ instanceId: 'instance', agentId }); return true; } catch { return false; }
}

/** Project identity follows the owner's working directory, including Windows extended paths. */
export function agentSessionProject(cwd = ''): { key: string; title: string; path: string } {
  let path = cwd.trim().replaceAll('\\', '/');
  if (path.toLowerCase().startsWith('//?/unc/')) path = '//' + path.slice(8);
  else if (path.startsWith('//?/')) path = path.slice(4);
  if (path !== '/' && !/^[a-z]:\/$/i.test(path)) path = path.replace(/\/+$/, '');
  const windowsPath = /^[a-z]:\//i.test(path) || path.startsWith('//');
  return { key: windowsPath ? path.toLowerCase() : path, title: path.split('/').filter(Boolean).at(-1) || path, path };
}

/** Use the selected persona owner's configured Routes, including disconnected saved targets. */
export function personaSessionAgents(routes: readonly GatewayDefinition[], roleId: string): PersonaSessionAgent[] {
  const agents = new Map<string, PersonaSessionAgent>();
  for (const route of routes) {
    if (route.agentRoleDeviceId || route.agentRoleId !== roleId) continue;
    const configured = normalizeRouteAgentTargets(route);
    const targets: RouteAgentTarget[] = [
      ...configured.agentAdapters.map(provider => ({ id: `local:${provider}`, provider })),
      ...configured.remoteAgentTargets.map(target => ({ ...target, binding: normalizeAgentInstanceBinding(target) }))
    ];
    for (const target of targets) {
      const dshBaseUrl = target.provider === 'dsh' && !target.binding ? route.dshBaseUrl : undefined;
      const key = JSON.stringify([target.id, target.provider, dshBaseUrl ?? '']);
      const previous = agents.get(key);
      const name = route.routeName || route.name || route.id;
      if (previous) previous.routes = [...new Set([...previous.routes, name])];
      else agents.set(key, { ...target, key, dshBaseUrl, routes: [name] });
    }
  }
  return [...agents.values()];
}

export type AgentSessionClientOptions = {
  node?: () => AgentNode | undefined;
  candidates?: () => readonly string[];
  localManifests?: () => readonly AgentAdapterManifest[];
};

export function publishedSessionManifests(catalog: WebPluginCatalog | null): AgentAdapterManifest[] {
  if (!catalog) return [];
  const owners = new Map(catalog.plugins.filter(plugin => plugin.status === 'active').map(plugin => [plugin.instanceId, plugin]));
  const manifests = catalog.contributions.flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const provider = value as { kind?: string; instanceId?: string; pluginId?: string; type?: string; capability?: string; manifest?: AgentAdapterManifest };
    const owner = provider.instanceId && owners.get(provider.instanceId);
    return provider.kind === 'agent-adapter' && owner && owner.pluginId === provider.pluginId && owner.manifest.id === provider.pluginId && provider.capability
      && owner.manifest.capabilities.includes(provider.capability) && provider.manifest && provider.manifest.type === provider.type
      ? [provider.manifest] : [];
  });
  return manifests.filter(manifest => manifests.filter(other => other.type === manifest.type).length === 1);
}

function sessionProviderDetails(manifest?: AgentAdapterManifest) {
  return manifest ? { label: manifest.label, services: manifest.capabilities?.agentServices,
    ...(hasManualChat(manifest) && { manualHandoff: true }),
    ...(manifest.capabilities?.agentServices?.sendMessages && { acceptsImages: manifest.capabilities.managedTasks?.imageAttachments === true }),
    usesOwnerDirectory: manifest.capabilities?.sessionOperations?.workspace !== 'none' } : {};
}

export function createAgentSessionClient(request: typeof fetch, sourceDeviceId = '', options: AgentSessionClientOptions = {}) {
  const node = () => options.node?.();
  const peerDevice = () => {
    const current = node();
    return current?.kind === 'peer' || current?.kind === 'instance' ? current.deviceId || '' : '';
  };
  /** Resolution order keeps an explicit peer/owner ahead of the persona source, never mixing them. */
  const targetPath = (owner: string | undefined, path: string) => peerManagerPath(peerDevice() || owner || sourceDeviceId || '', path);
  const peerFetch: typeof fetch = (input, init) => typeof input === 'string' ? request(targetPath(undefined, input), init) : request(input, init);
  /** Enrolled LAN instances keep their instance binding, but the peer Manager resolves it on its own computer. */
  async function postPeerThread(deviceId: string, payload: Record<string, unknown>, signal?: AbortSignal) {
    const response = await request(peerManagerPath(deviceId, '/api/agent/threads'), {
      method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
    });
    const body = await response.json();
    if (!response.ok || body.code === -1) throw Object.assign(new Error(body.message || '远端 Agent 会话操作失败。'), { status: response.status });
    return body as Record<string, any>;
  }
  /** A local instance binding reaches the same thread operation this Manager already serves. */
  async function postLocalThread(payload: Record<string, unknown>, signal?: AbortSignal) {
    const response = await request('/api/agent/threads', {
      method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
    });
    const body = await response.json();
    if (!response.ok || body.code === -1) throw Object.assign(new Error(body.message || 'Agent 会话操作失败。'), { status: response.status });
    return body as Record<string, any>;
  }
  const execute = (agent: PersonaSessionAgent, payload: Record<string, unknown>, signal?: AbortSignal) => {
    const remote = Boolean(peerDevice());
    // An independent node posts to this Manager; a relay host's instance posts on that computer.
    if (agent.nodeKind === 'instance' && agent.binding) {
      const instanceBinding = { instanceId: agent.binding.instanceId, agentId: agent.binding.agentId };
      if (remote) return postPeerThread(peerDevice(), { ...payload, agentAdapter: agent.provider, instanceBinding }, signal);
      return postLocalThread({ ...payload, agentAdapter: agent.provider, instanceBinding }, signal);
    }
    return postRouteAgentThreadAction(
      { ...payload, ...((!remote && agent.dshBaseUrl) ? { dshBaseUrl: agent.dshBaseUrl } : {}) },
      agent,
      { fetch: remote ? peerFetch : request, accessToken: () => '', signal }
    );
  };
  const previewCache = new Map<string,{preview:string;lastMessageTime?:string}>();
  async function readHistory(agent: PersonaSessionAgent, taskId: string, cursor?: string, signal?: AbortSignal, newestFirst = false, recentOnly = false, includeProgress = false) {

      // Native provider history applies to an unbound endpoint; a bound instance keeps its instance operation.
      const nativeProvider = !agent.binding && (agent.provider === 'codex' || agent.provider === 'dsh' && !agent.dshBaseUrl);
      if (nativeProvider) {
        const query = agent.provider === 'codex'
          ? new URLSearchParams({ view:'messages', limit: '200', maxBytes: '2097152', ...(cursor ? { cursor } : {}) })
          : new URLSearchParams({ maxMessages: recentOnly && !includeProgress ? '4' : '200', ...(cursor ? { beforeSeq: cursor } : {}) });
        if (includeProgress && agent.provider === 'codex') query.set('includeProgress', '1');
        const path = `/api/agent/providers/${agent.provider}/sessions/${encodeURIComponent(taskId)}/history`;
        const load = () => request(targetPath(agent.binding?.ownerDeviceId, path + '?' + query), { signal });
        const newest = newestFirst && agent.provider === 'codex';
        if (newest) { query.set('direction', 'older'); query.set('limit', '40'); }
        let response = await load();
        if (response.status === 400 && query.has('includeProgress')) {
          // Older peers reject the extra field. Keep their ordinary filtered history readable.
          await response.body?.cancel();
          query.delete('includeProgress');
          response = await load();
        }
        if (newest && response.status === 400) {
          await response.body?.cancel();
          query.delete('direction'); query.set('limit', '200');
          response = await load();
        }
        const body = await response.json();
        if (!response.ok || body.code !== 0 || !body.data) {
          throw Object.assign(new Error(body.message || body.error?.message || 'Agent 会话历史读取失败。'), { status: response.status });
        }
        return body.data as Record<string, any>;
      }
      const body = await execute(agent, { action: 'read', threadId: taskId, history: { limit: 200, ...(cursor ? { cursor } : {}) } }, signal);
      if (!body.history) throw new Error('该 Agent 端尚未提供会话历史读取能力。');
      return body.history as Record<string, any>;
  }
  async function taskPreview(agent:PersonaSessionAgent,task:PersonaAgentTask,signal?:AbortSignal) {
        const key = JSON.stringify([agent.key,task.id,task.updatedAt]);
        const cached = task.updatedAt ? previewCache.get(key) : undefined;
        if (cached) return {...task,...cached};
        try {
          let cursor:string|undefined, latest:ReturnType<typeof agentHistoryMessages>[number]|undefined;
          for (;;) {
            const page = await readHistory(agent,task.id,cursor,signal);
            latest = agentHistoryMessages(agent.provider,agentHistoryEvents(agent.provider,page)).at(-1) || latest;
            const next = agentHistoryNextCursor(agent.provider,page);
            if (agent.provider === 'dsh' && latest || next === null) break;
            if (next === cursor) throw new Error('历史分页位置未前进。');
            cursor = next;
          }
          if (!latest) return task;
          const summary = {preview:agentMessagePreview(latest.text),lastMessageTime:latest.time};
          if (task.updatedAt) previewCache.set(key,summary);
          if (previewCache.size>256) previewCache.delete(previewCache.keys().next().value!);
          return {...task,...summary};
        } catch {
          signal?.throwIfAborted();
          return {...task,previewUnavailable:true};
        }
  }
  function providerPath(deviceId: string, path: string) {
    return deviceId ? peerManagerPath(deviceId, path) : path;
  }
  /**
   * Every known provider is yielded at once. A provider with no sessions simply returns an
   * empty page, so the probe round is unnecessary: the first page read doubles as the probe
   * and the first paint, and one slow adapter never delays the others.
   */
  function agentForProvider(current: AgentNode, provider: string, manifest?: AgentAdapterManifest): PersonaSessionAgent {
    return { id: `${current.kind}:${current.id}:${provider}`, provider, key: `${current.id}:${provider}`, routes: [],
      nodeId: current.id, nodeName: current.name, nodeKind: current.kind, ...sessionProviderDetails(manifest) };
  }
  async function providerCandidates(current: AgentNode, signal?: AbortSignal) {
    const known = historyCapableProviders as readonly string[];
    let manifests = current.kind === 'local' ? options.localManifests?.() ?? [] : [];
    if (current.kind === 'peer' && current.deviceId && options.localManifests) {
      try {
        const deadline = AbortSignal.timeout(PROBE_TIMEOUT_REMOTE_MS);
        const response = await request(providerPath(current.deviceId, '/api/plugins/catalog?host=web'), {
          signal: signal ? AbortSignal.any([signal, deadline]) : deadline
        });
        if (response.ok) manifests = publishedSessionManifests(parseWebPluginCatalogResponse(await response.json()));
      } catch { signal?.throwIfAborted(); }
    }
    const available = new Map<string, AgentAdapterManifest | undefined>();
    const fallback = current.kind === 'local' || options.localManifests ? known : (options.candidates?.() ?? known).filter(provider => known.includes(provider));
    for (const provider of fallback) available.set(provider, undefined);
    for (const manifest of manifests) {
      const services = manifest.capabilities?.agentServices;
      if (services?.listSessions === true) available.set(manifest.type, manifest);
      else if (services) available.delete(manifest.type);
    }
    return available;
  }
  async function listedDeviceAgents(current: AgentNode, signal?: AbortSignal): Promise<PersonaSessionAgent[]> {
    const listed = (current.agents ?? []).filter(agent => agent.enabled !== false && (current.deviceId || bindableInstanceAgent(agent.agentId)));
    if (!listed.length) return [];
    const available = (current.kind === 'local' || current.deviceId) && options.localManifests
      ? await providerCandidates(current, signal) : new Map<string, AgentAdapterManifest>();
    const agents = listed.map<PersonaSessionAgent>(agent => {
      const provider = agent.provider === 'codex-desktop' ? 'codex' : agent.provider;
      return { id: `${current.kind}:${current.id}:${agent.agentId}`, key: `${current.kind}:${current.id}:${agent.agentId}`,
        provider, binding: current.kind === 'local' || current.deviceId ? undefined : { instanceId: current.instanceId || current.id, agentId: agent.agentId },
        routes: [], nodeId: current.id, nodeName: current.name, nodeKind: current.kind,
        label: agent.name, ...sessionProviderDetails(available.get(provider)) };
    });
    for (const [provider, manifest] of available) {
      if (manifest && !agents.some(agent => agent.provider === provider)) agents.push(agentForProvider(current, provider, manifest));
    }
    return agents;
  }
  /** A blocking list of providers, for callers that need the whole set before rendering. */
  async function cachedAgents(current: AgentNode, signal?: AbortSignal): Promise<PersonaSessionAgent[]> {
    const overview = await sessionOverview(request, current, signal ?? new AbortController().signal);
    return [...await providerCandidates(current, signal)].map(([provider, services]) => agentForProvider(current, provider, services))
      .filter(agent => overview(agent)?.items.length);
  }
  function instanceAgents(current: AgentNode): PersonaSessionAgent[] {
    const instanceId = current.instanceId || current.id;
    return (current.agents ?? []).filter(agent => agent.enabled !== false && bindableInstanceAgent(agent.agentId)).map(agent => {
      const provider = agent.provider === 'codex-desktop' ? 'codex' : agent.provider;
      return {
        id: `instance:${current.id}:${agent.agentId}`, key: `instance:${current.id}:${agent.agentId}`, provider,
        // A relay host resolves the instance on its own computer; an independent node resolves it here.
        binding: { instanceId, agentId: agent.agentId, ...(current.deviceId ? { ownerDeviceId: current.deviceId } : {}) },
        routes: [], label: agent.name || provider, nodeId: current.id, nodeName: current.name, nodeKind: 'instance'
      };
    });
  }
  return {
    /**
     * Yields each Agent endpoint as soon as it is known. A directory entry lists its endpoints,
     * so those arrive immediately; a probed computer streams them in probe-completion order.
     */
    async *agentsStream(_roleId: string, signal?: AbortSignal): AsyncGenerator<PersonaSessionAgent> {
      const current = node();
      if (!current) { for (const agent of await this.agents(_roleId, signal)) yield agent; return; }
      if (current.status === 'offline') return;
      if (current.kind === 'instance') { for (const agent of instanceAgents(current)) yield agent; return; }
      const listed = await listedDeviceAgents(current, signal);
      if (listed.length) {
        yield* listed;
        return;
      }
      // No probe round: every provider is offered at once, and the caller's first page read is
      // both the probe and the first paint. An adapter with nothing returns an empty page.
      for (const [provider, services] of await providerCandidates(current, signal)) yield agentForProvider(current, provider, services);
    },
    async agents(_roleId: string, signal?: AbortSignal) {
      const current = node();
      if (!current) {
        const response = await request(peerManagerPath(sourceDeviceId, '/gateways?summary=1&includeConfig=1'), { signal });
        const body = await response.json();
        if (!response.ok || body.code !== 0 || !Array.isArray(body.data?.config?.gateways)) {
          throw new Error(body.message || '角色 Agent 端配置读取失败。');
        }
        return personaSessionAgents(body.data.config.gateways, _roleId);
      }
      // A directory entry already names its Agent endpoints, so it is trusted before probing.
      // An offline computer keeps its row but reports no readable endpoints.
      if (current.status === 'offline') return [];
      if (current.kind === 'instance') return instanceAgents(current);
      const listed = await listedDeviceAgents(current, signal);
      if (listed.length) return listed;
      return cachedAgents(current, signal);
    },
    async tasks(agent: PersonaSessionAgent, query: string, offset = 0, signal?: AbortSignal, includeActivity = true) {
      // Only a native provider with a known owner reads the provider history; everything else is a binding.
      if (!agent.binding && agent.provider === 'codex' && agentSessionMembersAvailable(agent)) {
        // `previews=1` makes the owner scan every transcript on each page; the compact list shows
        // only a title and a time, so the listing is read without previews.
        const queryString = new URLSearchParams({view:'roots',query,offset:String(offset),limit:String(SESSION_PAGE_SIZE)});
        const list = () => request(targetPath(undefined, '/api/agent/providers/codex/sessions?'+queryString), {signal});
        if (includeActivity) queryString.set('activity', '1');
        let response = await list();
        // Older Managers validate the query strictly and may reject the optional activity field.
        if (includeActivity && response.status === 400) {
          await response.body?.cancel();
          queryString.delete('activity');
          response = await list();
        }
        const body = await response.json();
        if (!response.ok || body.code !== 0 || !Array.isArray(body.data?.items)) {
          throw Object.assign(new Error(body.message || 'Agent 端未返回会话列表。'), { status: response.status });
        }
        return {items:body.data.items as PersonaAgentTask[],nextOffset:body.data.nextOffset as number|null ?? null};
      }
      if (!agent.binding && agent.provider === 'dsh' && !agent.dshBaseUrl) {
        const params = new URLSearchParams({ query, offset: String(offset), limit: String(SESSION_PAGE_SIZE) });
        const response = await request(targetPath(undefined, '/api/agent/providers/dsh/sessions?' + params), { signal });
        const body = await response.json().catch(() => ({}));
        if (response.ok && body.code === 0 && Array.isArray(body.data?.items)) {
          return { items: body.data.items as PersonaAgentTask[], nextOffset: body.data.nextOffset as number | null ?? null };
        }
        if (response.status === 401 || response.status === 403) {
          throw Object.assign(new Error(body.message || 'Agent 端拒绝读取会话列表。'), { status: response.status });
        }
      }
      const body = await execute(agent, { action: 'list', query, offset, limit: SESSION_PAGE_SIZE }, signal);
      if (!Array.isArray(body.threads)) throw new Error('Agent 端未返回会话列表。');
      const items = body.threads as PersonaAgentTask[];
      return { items, nextOffset: body.nextOffset as number | null ?? null };
    },
    async session(agent: PersonaSessionAgent, taskId: string, signal: AbortSignal): Promise<PersonaAgentTask | undefined> {
      let task: Partial<PersonaAgentTask> | undefined;
      if (!agent.binding && (agent.provider === 'codex' || agent.provider === 'dsh' && !agent.dshBaseUrl)) {
        const path = `/api/agent/providers/${agent.provider}/sessions/${encodeURIComponent(taskId)}`;
        const response = await request(targetPath(undefined, path), { signal });
        const body = await response.json();
        if (!response.ok || body.code !== 0) return undefined;
        task = body.data;
      } else {
        const body = await execute(agent, { action: 'read', threadId: taskId }, signal);
        task = body.thread;
      }
      if (task?.id !== taskId) return undefined;
      return { ...task, id: taskId, title: typeof task.title === 'string' ? task.title : '' };
    },
    async previews(agent:PersonaSessionAgent,items:PersonaAgentTask[],onPreview:(task:PersonaAgentTask)=>void,signal?:AbortSignal) {
      if (!['dsh','workbuddy'].includes(agent.provider)) return;
      let index=0;
      await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{
        while(index<items.length) {
          signal?.throwIfAborted();
          const task=items[index++];
          const summary=await taskPreview(agent,task,signal);
          signal?.throwIfAborted();
          onPreview(summary);
        }
      }));
    },
    async members(agent:PersonaSessionAgent,parentSessionId:string,offset=0,signal?:AbortSignal) {
      if (!agentSessionMembersAvailable(agent)) return {items:[] as PersonaAgentTask[],nextOffset:null};
      if (agent.provider !== 'codex') {
        const body = await execute(agent, { action: 'list', parentThreadId: parentSessionId, offset, limit: 50 }, signal);
        if (!Array.isArray(body.threads)) throw new Error('子 Agent 列表读取失败。');
        return { items: body.threads as PersonaAgentTask[], nextOffset: typeof body.nextOffset === 'number' ? body.nextOffset : null };
      }
      const query = new URLSearchParams({parentSessionId,previews:'1',offset:String(offset),limit:'50'});
      const response = await request(targetPath(agent.binding?.ownerDeviceId, '/api/agent/providers/codex/sessions?'+query), {signal});
      const body = await response.json();
      if (!response.ok || body.code !== 0 || !Array.isArray(body.data?.items)) throw new Error(body.message || '子 Agent 列表读取失败。');
      return {items:body.data.items as PersonaAgentTask[],nextOffset:body.data.nextOffset as number|null ?? null};
    },
    history:readHistory,
    async historyImage(agent: PersonaSessionAgent, taskId: string, imageId: string, signal: AbortSignal) {
      const path = '/api/agent/providers/codex/sessions/' + encodeURIComponent(taskId) + '/history?image=' + encodeURIComponent(imageId);
      const response = await request(targetPath(agent.binding?.ownerDeviceId, path), { signal });
      if (!response.ok) throw new Error('Image unavailable');
      const body = await response.json();
      if (body.code !== 0 || typeof body.data?.image !== 'string' || !chatImageData(body.data.image)) throw new Error('Invalid image');
      return body.data.image as string;
    },
    /**
     * The computer directory is the single source of devices, so this list matches the
     * Device control page: hosts, LAN nodes and phones share its identity, status and platform.
     */
    async nodes(signal?: AbortSignal, scope: 'local' | 'all' = 'all'): Promise<AgentNode[]> {
      const url = scope === 'local' ? '/api/computers?scope=local' : '/api/computers';
      const response = await request(url, { signal });
      const body = await response.json();
      if (!response.ok || body.code !== 0 || !Array.isArray(body.data?.computers)) {
        throw Object.assign(new Error(body.message || '电脑目录读取失败。'), { status: response.status });
      }
      return (body.data.computers as Array<Record<string, any>>).flatMap((computer): AgentNode[] => {
        const kind = computer.kind === 'host' ? 'host' : 'node';
        const instanceId = typeof computer.instanceId === 'string' ? computer.instanceId : '';
        const ownerDeviceId = typeof computer.ownerDeviceId === 'string' ? computer.ownerDeviceId : '';
        const local = computer.local === true;
        const id = local ? 'local' : kind === 'host' && ownerDeviceId ? `peer:${ownerDeviceId}` : `node:${instanceId}`;
        if (!local && !ownerDeviceId && !instanceId) return [];
        const agents = (Array.isArray(computer.agents) ? computer.agents : []).flatMap((agent: Record<string, unknown>) => {
          const agentId = typeof agent.agentId === 'string' ? agent.agentId : '';
          const agentKind = typeof agent.provider === 'string' ? agent.provider : '';
          if (!agentId || !agentKind) return [];
          // A node's own Agent is an instance binding; a relay host reads its providers natively.
          const bindable = kind === 'node' ? bindableInstanceAgent(agentId) : true;
          return bindable ? [{ agentId, name: typeof agent.name === 'string' ? agent.name : agentId,
            provider: agentKind, enabled: agent.enabled !== false }] : [];
        });
        return [{
          id, kind: local ? 'local' : kind === 'host' ? 'peer' : 'instance',
          name: String(computer.name || computer.hostname || instanceId || ownerDeviceId),
          platform: typeof computer.platform === 'string' ? computer.platform : undefined,
          deviceKind: typeof computer.deviceKind === 'string' ? computer.deviceKind : undefined,
          status: typeof computer.status === 'string' ? computer.status : 'unknown',
          online: local || computer.status === 'online',
          instanceId: instanceId || undefined,
          deviceId: ownerDeviceId || undefined,
          agents
        }];
      });
    }
  };
}
