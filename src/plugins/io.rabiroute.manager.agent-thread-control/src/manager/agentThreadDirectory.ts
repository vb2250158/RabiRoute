import { desktopPetWorkSessionKey } from "@rabiroute/host-api/shared/desktopPetWorkIdentity";
import { createHash } from 'node:crypto';
import type { AgentThreadRequest, AgentThreadRequestOptions, AgentThreadRequestResult } from '@rabiroute/host-api/agentThreads';
import type { IncomingMessage } from 'node:http';
import type { ApiOperationDefinition } from '@rabiroute/host-api/manager/apiOperationContract';

type ThreadState = 'running' | 'idle' | 'waiting';
type SourceState = 'ready' | 'offline' | 'unsupported' | 'unavailable' | 'stale';
type Target = { instanceId: string; agentId: string; provider: string; computer: string; label: string;
  online: boolean; supported: boolean; local: boolean; dshBaseUrl?: string };
type Thread = { id: string; title: string; cwd?: string; updatedAt?: string; state?: ThreadState; archived?: true; rootSession?: boolean; readOnly?: true };
type Source = Omit<Target, 'online' | 'supported' | 'local' | 'dshBaseUrl'> & {
  deviceId?: string; host?: boolean; state: SourceState; observedAt: number | null; complete: boolean; activityComplete: boolean; threads: Thread[];
};
type Peer = { deviceId: string; name: string; online: boolean };
type History = { limit: number; cursor?: string };
type OwnerRead = { thread?: unknown; history?: unknown };
type Ports = {
  events?(): { frames: AsyncIterable<{ event?: string; data?: unknown }>; cancel(): void } | undefined;
  changed?(): void;
  targets(): Target[];
  list(target: Target, offset: number, signal: AbortSignal): Promise<{ threads: unknown[]; nextOffset?: unknown; complete?: boolean; activityComplete?: boolean }>;
  activeCodex(signal: AbortSignal): Promise<{ idleSessionIds?: string[]; activeSessions: { id: string; title: string }[] }>;
  peerScope(): string;
  peers(signal: AbortSignal): Promise<Peer[]>;
  peerRead(deviceId: string, path: string, signal: AbortSignal): Promise<unknown>;
  read(target: Target, id: string, history?: History, signal?: AbortSignal): Promise<OwnerRead>;
  authorize(request: IncomingMessage): boolean;
  peerRequest(request: IncomingMessage): boolean;
};

const root = '/api/agent/thread-directory';
const localPath = `${root}/local-snapshot`;
const reconcilePeriod = 15_000;
const maxAge = 60_000;
const sourceKey = ({ deviceId, instanceId, agentId }: Pick<Source, 'deviceId' | 'instanceId' | 'agentId'>) =>
  createHash('sha256').update(JSON.stringify([deviceId ?? null, instanceId, agentId])).digest('hex').slice(0, 32);
const str = (value: unknown, limit = 4096) => typeof value === 'string' && value.length <= limit ? value : undefined;

// Some owners expose a native list without advertising the full managed-task contract.
// Keep that distinction local to discovery. Writes, history and LAN routes retain their guards.
const inventoryProviders = new Set(['claudeCode', 'codebuddy', 'antigravityCli', 'opencode', 'iflow']);
type InventoryPorts = Pick<Ports, 'targets' | 'list'>;
export function providerInventory(base: InventoryPorts,
  resolve: (provider: string, signal: AbortSignal) => Pick<AgentThreadRequestOptions, 'invokeAgentOperation' | 'allowedWorkspaces'>
): InventoryPorts {
  return {
    targets: () => base.targets().map(target => target.local && inventoryProviders.has(target.provider)
      ? { ...target, supported: true } : target),
    async list(target, offset, signal) {
      const { provider } = target;
      if (!target.local || !inventoryProviders.has(provider) && provider !== 'antigravity' && provider !== 'qoder' && provider !== 'minimaxCode')
        return base.list(target, offset, signal);
      const { invokeAgentOperation: invoke, allowedWorkspaces } = resolve(provider, signal);
      if (!invoke) return base.list(target, offset, signal);
      const guard = { signal, assertCurrent: () => signal.throwIfAborted() };
      if (provider === 'antigravity') {
        if (allowedWorkspaces.length) return base.list(target, offset, signal);
        type Session = { id: string; title: string; updatedAt?: string; workspaceUris: string[]; status?: string };
        const page = await invoke<{ sessions: Session[]; hasMore: boolean }>(provider, 'native.listAntigravitySessions',
          {}, { ...guard, nativeArgs: [{ offset, limit: 200 }] });
        return { threads: page.sessions.map(({ id, title, updatedAt, workspaceUris, status }) =>
          ({ id, title, updatedAt, cwd: workspaceUris[0], status })),
          nextOffset: page.hasMore ? offset + page.sessions.length : null };
      }
      const input = { query: '', allowedWorkspaces, offset, limit: 800 };
      if (provider === 'claudeCode' || provider === 'codebuddy')
        return invoke<Awaited<ReturnType<Ports['list']>>>(provider, 'directory.list', input, guard);
      // These providers rebuild a native index on each request. Take one extra row to detect truncation.
      const rows = await invoke<unknown[]>(provider, 'threads.list', { ...input, limit: input.limit + 1 }, guard);
      return { threads: rows.slice(0, input.limit), complete: rows.length <= input.limit };
    }
  };
}

function executionState(value: unknown): ThreadState | undefined {
  if (typeof value !== 'string') return;
  switch (value.trim().toLowerCase().replace(/[- ]/g, '_')) {
    case 'running': case 'working': case 'in_progress': case 'cascade_run_status_running':
    case 'cascade_run_status_active': return 'running';
    case 'awaiting_user_input': case 'waiting_for_input': case 'waiting_for_approval': case 'waiting': return 'waiting';
    case 'idle': case 'finished': case 'completed': case 'stopped': case 'terminated':
    case 'failed': case 'error': case 'cancelled': case 'canceled': case 'interrupted':
    case 'cascade_run_status_idle': case 'cascade_run_status_completed': return 'idle';
  }
}

function thread(value: unknown, includeArchived = false): Thread | undefined {
  if (!value || typeof value !== 'object') return;
  const raw = value as Record<string, unknown>;
  const id = str(raw.id), title = str(raw.title, 2048);
  if (!id || (raw.archived === true && !includeArchived)) return;
  const type = (raw.status as { type?: unknown } | undefined)?.type;
  const flags = (raw.status as { activeFlags?: unknown } | undefined)?.activeFlags;
  const state = ['running', 'idle', 'waiting'].includes(String(raw.state)) ? raw.state as ThreadState
    : Array.isArray(flags) && flags.some(flag => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput') ? 'waiting'
    : raw.active === true || type === 'active' ? 'running'
    : executionState(type ?? raw.status) ?? (type == null && raw.active === false ? 'idle' : undefined);
  return { id, title: title || id, cwd: str(raw.cwd), updatedAt: str(raw.updatedAt, 64), ...(state ? { state } : {}),
    ...(typeof raw.rootSession === 'boolean' ? { rootSession: raw.rootSession } : {}),
    ...(raw.readOnly === true ? { readOnly: true } : {}),
    ...(raw.archived === true ? { archived: true } : {}) };
}

function retainKnown(rows: Thread[], previous?: Source) {
  if (!previous) return rows;
  const old = new Map(previous.threads.map(row => [row.id, row.state]));
  for (const row of rows) {
    const prior = old.get(row.id);
    if (!row.state && prior) row.state = prior;
  }
  return rows;
}

function unchecked(source: Source, state: SourceState): Source {
  return { ...source, state, complete: false, activityComplete: false };
}

async function boundedMap<T, U>(values: readonly T[], limit: number, run: (value: T) => Promise<U>): Promise<U[]> {
  let next = 0;
  const rows: U[] = [];
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      rows[index] = await run(values[index]!);
    }
  }));
  return rows;
}

/** One in-memory projection per Manager. Only explicit history reads consult the original owner. */
export function createAgentThreadDirectory(ports: Ports, options: { now?: () => number; interval?: number } = {}) {
  const now = options.now ?? Date.now;
  const stop = new AbortController();
  let local: Source[] = [], codex: Source[] = [];
  let peers = new Map<string, Source[]>();
  let scope: string | undefined;
  let localReady = false, codexReady = false, peerReady = false;

  // Some readers only poll their signal. Combining each timeout with the directory's
  // lifetime via AbortSignal.any can retain those reads until the directory is gone.
  const pendingReads = new Set<AbortController>();
  async function withReadSignal<T>(timeoutMs: number | undefined, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
    stop.signal.throwIfAborted();
    const controller = new AbortController();
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    }, timeoutMs).unref();
    pendingReads.add(controller);
    try { return await read(controller.signal); }
    finally {
      clearTimeout(timer);
      pendingReads.delete(controller);
    }
  }

  // Match only a locally indexed session of the same provider. Hooks never create rows.
  type Activity = { provider: string; sessionKey: string; turnKey: string; state: ThreadState; start?: boolean };
  const turns = new Map<string, Activity>();
  const keys = new WeakMap<Thread, string>();
  function activityKey(row: Thread) {
    let key = keys.get(row);
    if (!key) {
      key = desktopPetWorkSessionKey({ sessionId: row.id });
      keys.set(row, key);
    }
    return key;
  }
  function applyHook(data: unknown) {
    const event = data as Activity;
    if (!str(event?.provider, 128) || event.provider === 'codex' || event.provider === 'dsh' ||
        !str(event.sessionKey, 64) || !str(event.turnKey, 64) || !['idle', 'running', 'waiting'].includes(event.state)) return;
    const key = event.provider + ':' + event.sessionKey;
    const last = turns.get(key);
    if (last && !event.start && (last.turnKey !== event.turnKey && last.state !== 'idle' ||
        last.turnKey === event.turnKey && last.state === 'idle')) return;
    if (last?.turnKey === event.turnKey && last.state === event.state) return;
    turns.delete(key);
    turns.set(key, event);
    if (turns.size > 2048) turns.delete(turns.keys().next().value!);
    const source = local.find(item => item.host && item.provider === event.provider);
    const row = source?.threads.find(item => activityKey(item) === event.sessionKey);
    if (row && row.state !== event.state) {
      row.state = event.state;
      notify();
    }
  }

  async function refreshTarget(target: Target, prior?: Source): Promise<Source> {
    const { instanceId, agentId, provider, computer, label } = target;
    const base: Source = { instanceId, agentId, provider, computer, label, host: target.local, state: 'ready',
      observedAt: prior?.observedAt ?? null, complete: false, activityComplete: false, threads: prior?.threads ?? [] };
    if (!target.online) return unchecked(base, 'offline');
    if (!target.supported) return unchecked({ ...base, threads: [] }, 'unsupported');
    const useCodexActivity = target.local && provider === 'codex';
    // Allow each native ACP fallback its own deadline. Cache readers never wait for it.
    const timeout = target.local && provider === 'minimaxCode' ? 75_000
      : target.local && provider === 'antigravityCli' ? 45_000
      : useCodexActivity || provider === 'dsh' || provider === 'qoder' ? 30_000 : 8_000;
    try {
      const rows = new Map<string, Thread>();
      let offset = 0, complete = false, activityComplete = false;
      // The activity request has its own deadline. A missing page must not hide
      // confirmed running tasks, and an activity timeout must not discard the page.
      const activity = useCodexActivity
        ? withReadSignal(30_000, signal => ports.activeCodex(signal)).catch(() => undefined)
        : undefined;
      let listed = false;
      try {
        await withReadSignal(timeout, async signal => {
          for (let page = 0; page < (useCodexActivity ? 1 : 4); page++) {
            signal.throwIfAborted();
            const result = await ports.list(target, offset, signal);
            activityComplete ||= result.activityComplete === true;
            for (const raw of result.threads) {
              const row = thread(raw);
              if (row) rows.set(row.id, row);
            }
            if (result.nextOffset == null) { complete = result.complete !== false; break; }
            if (typeof result.nextOffset !== 'number' || !Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset) break;
            offset = result.nextOffset;
          }
          signal.throwIfAborted();
        });
        listed = true;
      } catch (error) {
        if (!useCodexActivity) throw error;
        rows.clear();
        complete = false;
      }
      if (activity) {
        const active = await activity;
        if (!listed && !active) return unchecked(base, 'unavailable');
        if (active) {
          activityComplete = true;
          // Activity already examined these rollouts. A missing ID is never proof of completion.
          const idle = new Set(active.idleSessionIds);
          if (idle.size) {
            for (const row of prior?.threads ?? []) {
              if (idle.has(row.id) && !rows.has(row.id) && row.state === 'running') {
                rows.set(row.id, { ...row, state: 'idle' });
              }
            }
            for (const [id, row] of rows) {
              if (!row.state && idle.has(id)) rows.set(id, { ...row, state: 'idle' });
            }
          }
          for (const record of active.activeSessions) {
            const row = rows.get(record.id) ?? thread(record);
            if (row) rows.set(row.id, { ...row, state: 'running' });
          }
        }
      }
      stop.signal.throwIfAborted();
      // Index pages and activity have different coverage. Missing IDs cannot end a turn.
      if (!complete || useCodexActivity) for (const row of prior?.threads ?? []) {
        if (!rows.has(row.id) && (row.state === 'running' || row.state === 'waiting')) rows.set(row.id, row);
      }
      if (target.local && !useCodexActivity && provider !== 'dsh' && turns.size) {
        for (const row of rows.values()) {
          const event = turns.get(provider + ':' + activityKey(row));
          if (!row.state && event) row.state = event.state;
        }
      }
      const threads = retainKnown([...rows.values()], prior);
      return { ...base, observedAt: now(), complete, threads,
        activityComplete: activityComplete || (!useCodexActivity && complete && threads.length > 0 && threads.every(row => row.state)) };
    } catch { return unchecked(base, 'unavailable'); }
  }

  // Only source owners refresh. API consumers never start work on a device.
  const changes = new Map<string, ThreadState>();
  let notification: ReturnType<typeof setTimeout> | undefined;
  let workspaceChange: (() => void) | undefined;
  function notify() {
    if (notification || !ports.changed || stop.signal.aborted) return;
    notification = setTimeout(() => { notification = undefined; ports.changed?.(); workspaceChange?.(); }, 40).unref();
  }
  function changed(a?: Source, b?: Source) {
    if (!a || !b || a.deviceId !== b.deviceId || a.instanceId !== b.instanceId ||
        a.agentId !== b.agentId || a.provider !== b.provider || a.host !== b.host ||
        a.state !== b.state || a.complete !== b.complete ||
        a.activityComplete !== b.activityComplete || a.computer !== b.computer || a.label !== b.label ||
        a.threads.length !== b.threads.length) return true;
    // A directory page can contain thousands of rows. Compare the normalized projection
    // in order, stopping at the first change without allocating two JSON documents.
    for (let i = 0; i < a.threads.length; i++) {
      const left = a.threads[i]!, right = b.threads[i]!;
      if (left === right) continue;
      if (left.id !== right.id || left.state !== right.state || left.updatedAt !== right.updatedAt ||
          left.title !== right.title || left.cwd !== right.cwd || left.rootSession !== right.rootSession ||
          left.archived !== right.archived || left.readOnly !== right.readOnly) return true;
    }
    return false;
  }

  function applyActivity(id: string, active: boolean) {
    const state = active ? 'running' : 'idle';
    changes.set(id, state);
    for (const source of codex) {
      const row = source.threads.find(thread => thread.id === id);
      if (row && row.state !== state) {
        row.state = state;
        notify();
      }
    }
  }

  async function refreshCodex() {
    const targets = ports.targets().filter(target => target.local && target.provider === 'codex');
    const previous = new Map(codex.map(source => [sourceKey(source), source]));
    const rows = await boundedMap(targets, 1, target => refreshTarget(target, previous.get(sourceKey(target))));
    if (stop.signal.aborted) return;
    // A read begun before an IPC transition cannot roll the turn back.
    for (const source of rows) for (const row of source.threads) {
      const state = changes.get(row.id);
      if (state) row.state = state;
    }
    changes.clear();
    if (!codexReady || rows.length !== codex.length || rows.some(row => changed(previous.get(sourceKey(row)), row))) notify();
    codex = rows;
    codexReady = true;
  }

  // A WAL change must not wait for unrelated providers or start a second ACP process.
  let miniMaxRead: Promise<void> | undefined, miniMaxDirty = false;
  function refreshMiniMax(changedIndex = false): Promise<void> {
    if (miniMaxRead) {
      miniMaxDirty ||= changedIndex;
      return miniMaxRead;
    }
    miniMaxRead = (async () => {
      do {
        miniMaxDirty = false;
        const target = ports.targets().find(item => item.local && item.provider === 'minimaxCode');
        if (!target) return;
        const key = sourceKey(target);
        const prior = local.find(item => sourceKey(item) === key);
        if (!prior) return;
        const result = await refreshTarget(target, prior);
        if (stop.signal.aborted) return;
        const index = local.indexOf(prior);
        if (index >= 0) {
          if (changed(prior, result)) notify();
          local[index] = result;
        }
      } while (miniMaxDirty);
    })().finally(() => { miniMaxRead = undefined; });
    return miniMaxRead;
  }

  async function refreshLocal() {
    const previous = new Map(local.map(source => [sourceKey(source), source]));
    const targets = ports.targets().filter(target => !target.local || target.provider !== 'codex');
    if (local.length !== targets.length) notify();
    local = targets.map(target => {
      const prior = previous.get(sourceKey(target));
      if (prior?.provider === target.provider && target.supported) {
        if (target.online) return prior;
        if (prior.state !== 'offline') notify();
        return unchecked(prior, 'offline');
      }
      const { instanceId, agentId, provider, computer, label } = target;
      return { instanceId, agentId, provider, computer, label, host: target.local,
        state: !target.online ? 'offline' : !target.supported ? 'unsupported' : 'unavailable',
        observedAt: null, complete: false, activityComplete: false, threads: [] };
    });
    const queue = targets.map((target, index) => ({ target, index }))
      .sort((a, b) => Number(b.target.provider === 'codex') - Number(a.target.provider === 'codex'));
    await boundedMap(queue, 4, async ({ target, index }) => {
      if (stop.signal.aborted) return;
      if (target.local && target.provider === 'minimaxCode') return refreshMiniMax();
      const prior = previous.get(sourceKey(target));
      const result = await refreshTarget(target, target.supported && prior?.provider === target.provider ? prior : undefined);
      if (!stop.signal.aborted) {
        if (changed(local[index], result)) notify();
        local[index] = result;
      }
    });
    if (!stop.signal.aborted && !localReady) { localReady = true; notify(); }
  }

  async function refreshPeers() {
    const current = ports.peerScope();
    if (current !== scope) { scope = current; peers.clear(); notify(); peerReady = false; }
    if (!current) { peerReady = true; return; }
    let devices: Peer[];
    try { devices = await withReadSignal(undefined, signal => ports.peers(signal)); }
    catch {
      if (peerReady) notify();
      peerReady = false;
      for (const [id, sources] of peers) peers.set(id, sources.map(source => unchecked(source, 'unavailable')));
      return;
    }
    if (stop.signal.aborted || ports.peerScope() !== current) return;
    const present = new Set(devices.map(peer => peer.deviceId));
    for (const id of peers.keys()) if (!present.has(id)) { peers.delete(id); notify(); }
    await boundedMap(devices, 4, async peer => {
      if (stop.signal.aborted || ports.peerScope() !== current) return;
      const previous = peers.get(peer.deviceId) ?? [];
      const absent = (): Source => ({ deviceId: peer.deviceId, instanceId: peer.deviceId, agentId: '', provider: '',
        label: peer.name, computer: peer.name, state: 'unavailable', observedAt: null, complete: false, activityComplete: false, threads: [] });
      const fallback = (state: SourceState) => (previous.length ? previous : [absent()]).map(source => unchecked(source, state));
      let rows: Source[];
      if (!peer.online) rows = fallback('offline');
      else {
        try {
          const remote = await withReadSignal(6_000, signal => ports.peerRead(peer.deviceId, localPath, signal)) as
            { ready?: boolean; sources?: Source[] };
          if (remote.ready !== true || !Array.isArray(remote.sources)) throw new Error('Peer snapshot unavailable.');
          if (!remote.sources.length) rows = [{ ...absent(), state: 'ready', complete: true, activityComplete: true, observedAt: now() }];
          else rows = remote.sources.map(source => {
            const age = source.observedAt;
            return { ...source, deviceId: peer.deviceId, observedAt: typeof age === 'number' && Number.isFinite(age) ? now() - Math.max(0, age) : null,
            threads: retainKnown(source.threads.map(row => thread(row)).filter((row): row is Thread => Boolean(row)),
              previous.find(item => item.instanceId === source.instanceId && item.agentId === source.agentId && item.provider === source.provider)) };
          });
        } catch { rows = fallback('unavailable'); }
      }
      if (!stop.signal.aborted && ports.peerScope() === current) {
        if (previous.length !== rows.length || rows.some((row, i) => changed(previous[i], row))) notify();
        peers.set(peer.deviceId, rows);
      }
    });
    if (!stop.signal.aborted && ports.peerScope() === current && !peerReady) { peerReady = true; notify(); }
  }

  function snapshot(localOnly = false) {
    const peerVisible = !localOnly && scope === ports.peerScope();
    const sources = [...codex, ...local, ...(peerVisible ? [...peers.values()].flat() : [])].map(source => {
      const verified = source.state === 'ready' && source.observedAt !== null && now() - source.observedAt < maxAge;
      return { ...(source.state === 'ready' && !verified ? unchecked(source, 'stale') : source), sourceId: sourceKey(source) };
    });
    return { ready: localReady && codexReady, peerReady: localOnly || (peerVisible && peerReady), sources };
  }

  function start() {
    function lane(refresh: () => void | Promise<void>, interval: number) {
      let pending: Promise<void> | undefined, again = false, cooling = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const run = () => {
        if (stop.signal.aborted || cooling) return;
        if (pending) { again = true; return; }
        clearTimeout(timer);
        const began = now();
        pending = Promise.resolve().then(refresh).catch(() => {}).finally(() => {
          pending = undefined;
          if (!stop.signal.aborted) {
            const elapsed = now() - began;
            // Slow scans already cover the polling interval. Let this lane rest before
            // retrying even if catalog notifications arrived while it was reading.
            cooling = elapsed >= interval;
            const delay = options.interval ?? (cooling ? interval : again ? 20 : Math.max(50, interval - elapsed));
            // event-driven-allow: reconcile providers without push and lost IPC/peer events.
            timer = setTimeout(() => { cooling = false; run(); }, delay).unref();
          }
          again = false;
        });
      };
      run();
      return { run, close: () => { clearTimeout(timer); return pending; } };
    }
    const desktop = lane(refreshCodex, reconcilePeriod);
    const inventory = lane(refreshLocal, reconcilePeriod);
    const remote = lane(refreshPeers, reconcilePeriod);
    let stream: ReturnType<NonNullable<Ports['events']>>;
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function listen() {
      if (!ports.events || stop.signal.aborted) return;
      try {
        stream = ports.events();
        if (!stream) return;
        for await (const { event, data } of stream.frames) {
          if (stop.signal.aborted) break;
          if (event === 'minimax_session_index_changed') void refreshMiniMax(true).catch(() => {});
          else if (event === 'agent_session_activity') applyHook(data);
          else if (event === 'codex_activity_snapshot') desktop.run();
          else if (event === 'codex_session_activity') {
            const value = data as { threadId?: string; active?: boolean };
            if (value?.threadId && typeof value.active === 'boolean') applyActivity(value.threadId, value.active);
            if (value?.threadId && !codex.some(source => source.threads.some(row => row.id === value.threadId))) desktop.run();
          } else if (event === 'plugin_catalog_changed' || event === 'route_catalog_startup_changed') {
            inventory.run(); desktop.run(); remote.run();
          }
        }
      } catch { /* Reattach after stream retirement. */ }
      finally {
        stream?.cancel();
        if (!stop.signal.aborted) retry = setTimeout(() => { void listen(); }, 3_000).unref();
      }
    }
    void listen();
    return async () => {
      stop.abort();
      for (const controller of pendingReads) controller.abort(stop.signal.reason);
      clearTimeout(retry);
      clearTimeout(notification);
      stream?.cancel();
      await Promise.allSettled([desktop.close(), inventory.close(), remote.close(), miniMaxRead]);
    };
  }

  // Only plain metadata requests share the inventory. Native member pages, receipts,
  // workspace restrictions and history keep their own owner contracts.
  function cachedRequest(body: AgentThreadRequest, options: AgentThreadRequestOptions): AgentThreadRequestResult | undefined {
    if (body.action !== 'list' && body.action !== 'read' || options.allowedWorkspaces.length ||
        Object.keys(body).some(key => !['action', 'agentAdapter', 'agentTargetId', 'instanceBinding', 'dshBaseUrl', 'query', 'limit', 'offset', 'threadId'].includes(key))) return;
    const provider = body.agentAdapter ?? 'codex';
    const binding = body.instanceBinding;
    if (body.agentTargetId && (binding || body.agentTargetId !== 'local:' + provider)) return;
    if (binding && ('ownerDeviceId' in binding && binding.ownerDeviceId || !binding.agentId || !binding.instanceId)) return;
    const origin = provider === 'dsh' ? (body.dshBaseUrl ?? options.dshBaseUrl)?.trim().replace(/\/+$/, '') : undefined;
    const agentId = binding?.agentId ?? (origin ? 'local:dsh:' + createHash('sha256').update(origin).digest('hex').slice(0, 20) : 'local:' + provider);
    const matches = snapshot(true).sources.filter(item => item.provider === provider &&
      (item.agentId === agentId || provider === 'dsh' && !binding && !origin && item.agentId.startsWith('local:dsh:')) &&
      (binding ? item.instanceId === binding.instanceId && !item.host : item.host));
    const source = matches.length === 1 ? matches[0] : undefined;
    if (!source || source.state === 'unsupported') return;
    options.requestAuthority?.();
    const project = (row: Thread) => ({ ...row, ...(row.state ? { active: row.state === 'running' } : {}) });
    const base = { action: body.action, agentAdapter: provider };
    if (body.action === 'read') {
      const match = source.threads.find(row => row.id === body.threadId);
      if (match) return { statusCode: 200, data: { ...base, threadId: match.id, thread: project(match) } };
      return;
    }
    if (body.query !== undefined && typeof body.query !== 'string') return;
    const query = body.query?.trim() ?? '';
    if (query.length > 500 || !Number.isSafeInteger(body.offset ?? 0) || !Number.isSafeInteger(body.limit ?? 100)) return;
    const offset = Math.max(0, Number(body.offset ?? 0)), limit = Math.max(1, Math.min(200, Number(body.limit ?? 100)));
    const rows = query ? source.threads.filter(row => [row.title, row.id, row.cwd].some(value =>
      value?.toLocaleLowerCase().includes(query.toLocaleLowerCase()))) : source.threads;
    if (!source.complete && !query && offset >= rows.length && offset > 0) return;
    if (source.observedAt === null) return { statusCode: 503, data: { ...base, message: 'Agent session cache unavailable.' } };
    const threads = rows.slice(offset, offset + limit).map(project);
    return { statusCode: 200, data: { ...base, query, offset, threads,
      nextOffset: offset + threads.length < rows.length || (!query && !source.complete && threads.length === limit) ? offset + threads.length : null } };
  }

  return { snapshot, start, cachedRequest, onWorkspaceChange: (listener: () => void) => { workspaceChange = listener; },
    target: (source: Source) => ports.targets().find(target => target.provider === source.provider && sourceKey(target) === sourceKey(source)),
    authorize: ports.authorize, peerRequest: ports.peerRequest, exportLocal: () => {
    const result = snapshot(true);
    return { ready: result.ready, sources: result.sources.map(({ sourceId: _id, ...source }) => ({ ...source,
      observedAt: source.observedAt === null ? null : now() - source.observedAt })) };
  }, async read(source: Source, id: string, history?: History, signal?: AbortSignal): Promise<OwnerRead> {
    if (source.deviceId) {
      const query = new URLSearchParams({ sourceId: sourceKey({ ...source, deviceId: undefined }), threadId: id,
        ...(history ? { historyLimit: String(history.limit), ...(history.cursor ? { historyCursor: history.cursor } : {}) } : {}) });
      const response = await ports.peerRead(source.deviceId, `${root}/read?${query}`, signal ?? AbortSignal.timeout(10_000));
      return response as OwnerRead;
    }
    const target = ports.targets().find(value => sourceKey(value) === sourceKey(source));
    if (!target?.online || !target.supported) throw new Error('Original Agent endpoint unavailable.');
    return ports.read(target, id, history, signal);
  } };
}

const listId = 'manager.agent.list_threads', readId = 'manager.agent.read_thread';
const empty = { type: 'object', additionalProperties: false };
const string = { type: 'string', minLength: 1, maxLength: 4096 };
const integer = { type: 'string', pattern: '^[0-9]{1,6}$' };
const json = { mediaType: 'application/json', schema: { type: 'object', required: ['code'], properties: {
  code: { type: 'integer' }, data: { type: 'object' }, errorCode: { type: 'string' }, message: { type: 'string' }
} } };
const headers = { 'cache-control': 'private, no-store' };
const ok = (data: object) => ({ status: 200, headers, body: { code: 0, data } });
const fail = (status: number, errorCode: string, message: string) => ({ status, headers, body: { code: -1, errorCode, message } });
const forbidden = () => fail(403, 'AGENT_THREAD_DIRECTORY_FORBIDDEN', 'An authorized Manager connection is required.');
const category = { id: 'agents', title: 'Agent 协作' };
const searchable = { scope: 'agent-threads', kinds: ['agent_thread'], legend: 'Rabi 各电脑的 Agent 会话与运行状态 / Agent sessions and activity across computers' };
const define = (operationId: string, pathTemplate: string, properties: object, description: string): ApiOperationDefinition['contract'] => ({
  operationId, contractVersion: '1.0.0', method: 'GET', pathTemplate, exposure: 'public', transport: 'http', description,
  request: { path: empty, query: { ...empty, properties }, headers: { type: 'object' }, body: { kind: 'none' } },
  responses: { '200': json, '400': json, '403': json, '404': json, '503': json },
  effects: { mode: 'read', description }, recovery: { strategy: 'repeatable-read', description: 'Retry using the same sourceId and threadId. Refresh happens asynchronously.' },
  validators: [{ id: 'agent-thread-directory-source', description: 'Read within the current Manager and authorized peers. Peer ingress can only read this Manager’s own sources.' }]
});

export function createAgentThreadDirectoryOperations(owner: ReturnType<typeof createAgentThreadDirectory>): ApiOperationDefinition[] {
  const list = define(listId, root, { q: string, provider: string, deviceId: string, state: { enum: ['running', 'waiting', 'idle'] },
    limit: integer, offset: integer, scope: { enum: ['local', 'all'] }, view: { enum: ['overview'] } },
  'List cached Agent tasks and source coverage across authorized computers, or only this Manager.');
  const sourceState = ({ threads, ...source }: ReturnType<typeof owner.snapshot>['sources'][number]) => ({ ...source, threadCount: threads.length });
  const buildRows = (sources: ReturnType<typeof owner.snapshot>['sources']) => sources.flatMap(source => source.threads.map(row => ({
    ...row, sourceId: source.sourceId, provider: source.provider, deviceId: source.deviceId, instanceId: source.instanceId,
    computer: source.computer, observedAt: source.observedAt, sourceState: source.state
  })));
  return [{
    contract: { ...list, searchable }, discovery: { category, title: '查询所有电脑 Agent 会话和运行状态',
      summary: '直接读取 Rabi 缓存，按电脑、Agent 端和状态筛选；来源覆盖区分离线、过期和不支持。',
      keywords: ['list_threads', '运行中', '哪些任务在运行', '跨电脑', 'Codex', 'DSH', 'Agent activity', 'running threads'],
      relatedOperations: [readId], examples: [{ title: '查看联网电脑上确认运行的 Agent 会话', input: { query: { state: 'running' } } }] },
    handler(input) {
      if (!owner.authorize(input.request)) return forbidden();
      const q = input.url.searchParams;
      const localOnly = owner.peerRequest(input.request) || q.get('scope') === 'local';
      const data = owner.snapshot(localOnly);
      const sources = data.sources.filter(source => (!q.has('provider') || source.provider === q.get('provider')) &&
        (!q.has('deviceId') || source.deviceId === q.get('deviceId') || source.instanceId === q.get('deviceId')));
      // First pages stay in provider order. The global MCP ranking cannot be used
      // as a continuation offset or to distinguish Codex roots from workers.
      if (q.get('view') === 'overview') {
        if (q.has('state') || q.has('q') || q.has('offset')) return fail(400, 'AGENT_OVERVIEW_FILTER', 'Use the default view for ranked search and pagination.');
        const limit = Math.min(30, Math.max(1, Number(q.get('limit') ?? '30')));
        return ok({ ready: data.ready, peerReady: data.peerReady, sources: sources.map(source => {
          const info = sourceState(source);
          if (source.observedAt === null) return info;
          const roots = source.host && source.provider === 'codex';
          if (roots && source.threads.length && !source.threads.some(row => row.rootSession === true)) return info;
          const rows = roots ? source.threads.filter(row => row.rootSession) : source.threads;
          const items = rows.slice(0, limit);
          return { ...info, items, hasMore: rows.length > limit || !source.complete };
        }) });
      }
      const terms = (q.get('q') ?? '').toLowerCase().split(/\s+/u).filter(Boolean);
      const rows = buildRows(sources).filter(row => (!q.has('state') || row.state === q.get('state')) &&
        terms.every(term => [row.id, row.title, row.cwd, row.provider, row.computer].some(value => value?.toLowerCase().includes(term))));
      rows.sort((a, b) => (b.state === 'running' ? 1 : 0) - (a.state === 'running' ? 1 : 0) ||
        (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.sourceId.localeCompare(b.sourceId) || a.id.localeCompare(b.id));
      const offset = Number(q.get('offset') ?? '0'), limit = Math.max(1, Math.min(200, Number(q.get('limit') ?? '50')));
      return ok({ threads: rows.slice(offset, offset + limit), sources: sources.map(sourceState),
        ready: data.ready, peerReady: data.peerReady,
        complete: data.ready && data.peerReady && sources.every(source => q.get('state') === 'running' ? source.activityComplete : source.complete),
        total: rows.length, nextOffset: offset + limit < rows.length ? offset + limit : null });
    },
    searchLanes: ({ request }) => !owner.authorize(request) ? [] : [{ key: 'rabi-agent-thread-directory', source: searchable.scope, agent: null, async read({ query }) {
      if (!owner.authorize(request)) return { items: [], complete: false, version: 'revoked' };
      const data = owner.snapshot(owner.peerRequest(request));
      const rows = query.agent ? [] : buildRows(data.sources);
      const items = rows.map(row => {
        const detailUrl = `${root}/read?${new URLSearchParams({ sourceId: row.sourceId, threadId: row.id })}`;
        const status = row.state && { running: '运行中 running active', waiting: '等待输入 waiting', idle: '空闲 idle' }[row.state];
        return { source: searchable.scope, kind: 'agent_thread', agent: null, label: row.title,
          excerpt: [row.computer, row.provider, status, row.cwd].filter(Boolean).join(' · '),
          origin: { sessionId: row.id, sourceId: row.sourceId, deviceId: row.deviceId ?? row.instanceId, provider: row.provider, threadState: row.state },
          detailUrl, handle: { operationId: readId, detailUrl, sourceId: row.sourceId, sessionId: row.id },
          searchText: [row.id, row.title, row.cwd, row.computer, row.provider, status].filter(Boolean).join(' '),
          ...(row.updatedAt && Number.isFinite(Date.parse(row.updatedAt)) ? { updatedAt: row.updatedAt } : {}),
          evidence: { state: !row.state || row.sourceState !== 'ready' ? 'unknown' as const : 'confirmed' as const,
            observedAt: row.observedAt === null ? null : new Date(row.observedAt).toISOString(), evidenceRefs: [detailUrl] } };
      });
      const complete = data.ready && data.peerReady && data.sources.every(source => source.complete);
      return { items, complete, version: createHash('sha256').update(JSON.stringify(items.map(item => [item.origin, item.updatedAt, item.label]))).digest('hex'),
        ...(complete ? {} : { gaps: [{ code: 'AGENT_THREAD_DIRECTORY_PARTIAL', message: 'Some Agent sources are warming, stale, unsupported, offline, or capped. Check list_threads coverage.' }] }) };
    } }]
  }, {
    contract: define(readId, `${root}/read`, { sourceId: { type: 'string', pattern: '^[a-f0-9]{32}$' }, threadId: string,
      historyLimit: integer, historyCursor: string }, 'Read one exact Rabi thread by sourceId and threadId; optional history uses only its original owner.'),
    discovery: { category, title: '读取指定电脑上的 Agent 会话', summary: '使用列表或搜索返回的来源 ID 和会话 ID；可按需读取原会话历史。',
      keywords: ['read_thread', '读取会话', '聊天历史', 'session details'], relatedOperations: [listId, 'manager.agent.threads.action'],
      inputSources: [
        { field: 'query.sourceId', operationId: listId, resultPath: '/data/threads', valuePath: '/sourceId' },
        { field: 'query.threadId', operationId: listId, resultPath: '/data/threads', valuePath: '/id' }
      ] },
    async handler(input) {
      if (!owner.authorize(input.request)) return forbidden();
      const q = input.url.searchParams;
      if (!q.has('sourceId') || !q.has('threadId')) return fail(400, 'AGENT_THREAD_ID_REQUIRED', 'Provide sourceId and threadId returned by Rabi.');
      const source = owner.snapshot(owner.peerRequest(input.request)).sources.find(row => row.sourceId === q.get('sourceId'));
      if (!source) return fail(404, 'AGENT_THREAD_SOURCE_NOT_FOUND', 'This Agent source is not in the current directory.');
      const id = q.get('threadId')!;
      const cached = source.threads.find(item => item.id === id);
      const history = q.has('historyLimit') || q.has('historyCursor') ? {
        limit: Math.max(1, Math.min(200, Number(q.get('historyLimit') ?? '20'))),
        ...(q.has('historyCursor') ? { cursor: q.get('historyCursor')! } : {})
      } : undefined;
      const coverage = sourceState(source);
      if (!history) return cached ? ok({ thread: cached, source: coverage, cached: true })
        : fail(404, 'AGENT_THREAD_NOT_FOUND', 'This thread is not in the current directory.');
      if (source.state !== 'ready' && source.state !== 'stale') return fail(503, 'AGENT_THREAD_OWNER_UNAVAILABLE', 'Original Agent source is unavailable.');
      try {
        const raw = await owner.read(source, id, history, input.signal);
        if (!owner.authorize(input.request)) return forbidden();
        if (!owner.snapshot(owner.peerRequest(input.request)).sources.some(item => item.sourceId === source.sourceId)) return forbidden();
        // Some exact history operations return only the messages. An explicitly
        // supplied identity must still match, including on the peer path.
        const result = raw.thread === undefined && raw.history !== undefined ? cached : thread(raw.thread, true);
        if (history && result?.id !== id) return fail(503, 'AGENT_THREAD_HISTORY_UNAVAILABLE', 'The original owner did not confirm the requested thread.');
        const row = cached ?? result;
        if (!row) return fail(404, 'AGENT_THREAD_NOT_FOUND', 'The original owner did not return this thread.');
        if (history && raw.history === undefined) return fail(503, 'AGENT_THREAD_HISTORY_UNAVAILABLE', 'Original Agent did not provide history.');
        return ok({ thread: row, source: coverage, cached: row === cached, ...(history ? { history: raw.history } : {}) });
      } catch (cause) {
        const status = (cause as { statusCode?: number })?.statusCode;
        return status === 404 ? fail(404, 'AGENT_THREAD_NOT_FOUND', 'The original owner did not return this thread.')
          : fail(503, 'AGENT_THREAD_OWNER_UNAVAILABLE', 'The original Agent did not answer this exact read.');
      }
    }
  }, {
    contract: define('manager.agent.thread-directory.local-snapshot', localPath, {}, 'Export only this Manager’s cached Agent inventory for authorized Rabi peers.'),
    handler: ({ request }) => owner.authorize(request) && owner.peerRequest(request) ? ok(owner.exportLocal()) : forbidden()
  }];
}
