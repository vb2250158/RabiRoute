import { ref } from "vue";
import type { AgentAdapterType, AgentScanResult, GatewayDefinition } from "../types";
import type { AgentAdapterCatalogEntry } from "./agentAdapterCatalog";
import type { AgentCardScanOptions, AgentCardScanState } from "./agentAdapterCardContext";
import { userFacingError } from "../userFacingError";

type Observation = {
  owner: string; result: AgentScanResult; cwdOptions: string[];
  threadNames: string[]; copilotSessions: Array<{ name: string; cwd?: string; userNamed?: boolean }>;
  copilotBins: string[]; marvisAppIds: string[];
};
export function createAgentObservationCache() {
  return new Map<string, { observation: Observation; checkedAt: number }>();
}

type ScanRequest = {
  route: GatewayDefinition; provider: AgentAdapterCatalogEntry; options: AgentCardScanOptions;
  controller: AbortController; done: Promise<void>; finish: () => void;
};
function emptyState(): AgentCardScanState {
  return { threadNames: [], cwdOptions: [], copilotSessions: [], copilotBins: [], marvisAppIds: [], agents: {}, loading: false };
}

/** Page-owned read requests. Route saves and native provider lifetimes keep their original owners. */
export function createRouteAgentScanController(input: Readonly<{
  route(): GatewayDefinition | undefined;
  catalog(): readonly AgentAdapterCatalogEntry[];
  fetcher?: typeof fetch;
  cache?: ReturnType<typeof createAgentObservationCache>;
  runtimeIdentity?(): string | undefined;
}>) {
  const state = ref(emptyState());
  const loading = ref<Record<string, boolean>>({});
  const errors = ref<Record<string, string>>({});
  const retryable = ref<Record<string, boolean>>({});
  const enteredOwners = new Set<string>();
  const pending = new Map<AgentAdapterType, ScanRequest>();
  const observations = new Map<AgentAdapterType, Observation>();
  let routeId: string | undefined;
  let disposed = false;
  let active: ScanRequest | undefined;

  function cacheKey(route: GatewayDefinition, provider: AgentAdapterCatalogEntry, query: string): string {
    return JSON.stringify([route.id, input.runtimeIdentity?.(), provider.type, provider.renderer.key, query]);
  }

  function rebuild(): void {
    const all = [...observations.values()];
    state.value = {
      agents: Object.fromEntries([...observations].map(([type, value]) => [type, value.result])),
      cwdOptions: [...new Set(all.flatMap(value => value.cwdOptions))],
      threadNames: [...new Set(all.flatMap(value => value.threadNames))],
      copilotSessions: all.flatMap(value => value.copilotSessions),
      copilotBins: [...new Set(all.flatMap(value => value.copilotBins))],
      marvisAppIds: [...new Set(all.flatMap(value => value.marvisAppIds))],
      loading: pending.size > 0
    };
  }

  function synchronize(): void {
    const nextRouteId = input.route()?.id;
    if (nextRouteId !== routeId) {
      for (const request of pending.values()) cancel(request);
      pending.clear(); observations.clear(); enteredOwners.clear();
      loading.value = {}; errors.value = {}; retryable.value = {}; routeId = nextRouteId;
    }
    const owners = new Map(input.catalog().map(provider => [provider.type, provider.renderer.key]));
    for (const [type, request] of pending) {
      if (owners.get(type) === request.provider.renderer.key) continue;
      cancel(request); pending.delete(type); delete loading.value[type]; delete errors.value[type]; delete retryable.value[type];
      enteredOwners.delete(request.provider.renderer.key);
    }
    for (const [type, observation] of observations) {
      if (owners.get(type) === observation.owner) continue;
      observations.delete(type); delete errors.value[type]; delete retryable.value[type]; enteredOwners.delete(observation.owner);
    }
    rebuild();
  }

  function isCurrent(type: AgentAdapterType, request: ScanRequest): boolean {
    return !disposed && !request.controller.signal.aborted && pending.get(type) === request
      && input.route()?.id === request.route.id
      && input.catalog().find(provider => provider.type === type)?.renderer.key === request.provider.renderer.key;
  }

  function cancel(request: ScanRequest): void {
    if (active === request) active = undefined;
    request.controller.abort();
    request.finish();
  }

  // All providers share one Manager scan worker. Queue this page's work locally
  // so the first render cannot exhaust the Manager's admission queue.
  function advance(): void {
    if (active || disposed) return;
    const request = pending.values().next().value;
    if (!request) return;
    active = request;
    void read(request);
  }

  async function scan(type: AgentAdapterType, options: AgentCardScanOptions = {}): Promise<void> {
    if (disposed) return;
    synchronize();
    const route = input.route(), provider = input.catalog().find(item => item.type === type);
    if (!route) return;
    const existing = pending.get(type);
    if (existing) { advance(); return existing.done; }
    if (!provider) { errors.value[type] = "对应 Agent 插件未启用、未安装或加载失败，原配置与主控选择已保留。"; return; }
    let finish = () => {};
    const done = new Promise<void>(resolve => { finish = resolve; });
    const request: ScanRequest = { route, provider, options, controller: new AbortController(), done, finish };
    pending.set(type, request); loading.value[type] = true; rebuild(); advance();
    return request.done;
  }

  async function read(request: ScanRequest): Promise<void> {
    const { route, provider, options } = request;
    const type = provider.type;
    let temporaryFailure = false;
    try {
      if (!isCurrent(type, request)) return;
      const params = provider.renderer.agentScanQuery?.(route, options) ?? new URLSearchParams();
      const key = input.cache && !options.append && !options.offset && options.limit === undefined
        ? cacheKey(route, provider, params.toString()) : undefined;
      if (key) input.cache?.delete(key);
      const response = await (input.fetcher ?? fetch)(`/api/agent-adapters/scan/${encodeURIComponent(type)}${params.size ? `?${params}` : ""}`, { signal: request.controller.signal })
        .catch(error => { temporaryFailure = true; throw error; });
      temporaryFailure = response.status === 408 || response.status === 429 || response.status >= 500;
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || `Agent 扫描失败（HTTP ${response.status}）`);
      const result = data.agents?.[type] as AgentScanResult | undefined;
      if (!result || result.type !== type) throw new Error("未取得此 Agent 的扫描结果，请恢复对应插件后刷新。");
      if (!isCurrent(type, request)) return;
      errors.value[type] = "";
      retryable.value[type] = false;
      const previous = observations.get(type)?.result;
      const sessions = options.append ? [...(previous?.sessions ?? []), ...(result.sessions ?? [])] : result.sessions;
      const observation: Observation = {
        owner: provider.renderer.key,
        result: { ...result, ...(sessions ? { sessions: [...new Map(sessions.map(session => [session.id || `${session.name}:${session.projectPath || ""}:${session.updatedAt || ""}`, session])).values()] } : {}) },
        cwdOptions: data.cwdOptions ?? [], threadNames: data.threadNames ?? [], copilotSessions: data.copilotSessions ?? [],
        copilotBins: data.copilotBins ?? [], marvisAppIds: data.marvisAppIds ?? []
      };
      observations.set(type, observation);
      if (input.cache && key) {
        input.cache.set(key, { observation, checkedAt: Date.now() });
        if (input.cache.size > 64) input.cache.delete(input.cache.keys().next().value!);
      }
    } catch (error) {
      if (isCurrent(type, request)) {
        errors.value[type] = userFacingError(error);
        retryable.value[type] = temporaryFailure;
      }
    } finally {
      if (pending.get(type) === request) { pending.delete(type); loading.value[type] = false; rebuild(); }
      request.finish();
      if (active === request) { active = undefined; advance(); }
    }
  }

  async function scanAll(types?: readonly AgentAdapterType[]): Promise<void> {
    if (disposed) return;
    synchronize();
    const available = input.catalog().map(provider => provider.type);
    await Promise.allSettled((types ?? available).filter(type => available.includes(type)).map(type => scan(type)));
  }

  function enter(types?: readonly AgentAdapterType[]): void {
    if (disposed) return;
    synchronize();
    const route = input.route();
    if (!route) return;
    const providers = new Map(input.catalog().map(provider => [provider.type, provider]));
    for (const type of types ?? providers.keys()) {
      const provider = providers.get(type);
      if (!provider) continue;
      if (enteredOwners.has(provider.renderer.key)) continue;
      enteredOwners.add(provider.renderer.key);
      if (input.cache) {
        try {
          const query = provider.renderer.agentScanQuery?.(route, {})?.toString() ?? "";
          const cached = input.cache.get(cacheKey(route, provider, query));
          if (cached && Date.now() - cached.checkedAt < 300_000) {
            observations.set(type, cached.observation);
            rebuild();
            if (Date.now() - cached.checkedAt < 30_000) continue;
          }
        } catch { /* The scan reports a provider query error on its own card. */ }
      }
      void scan(provider.type);
    }
  }

  function dispose(): void {
    disposed = true;
    for (const request of pending.values()) cancel(request);
    pending.clear(); observations.clear(); enteredOwners.clear(); loading.value = {}; errors.value = {}; retryable.value = {}; state.value = emptyState();
  }

  return { state, loading, errors, retryable, scan, scanAll, enter, dispose };
}
