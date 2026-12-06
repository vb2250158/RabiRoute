import { normalizeDsBotConnectionOrigin } from "@rabiroute/host-api/shared/agentDeliveryTarget";
import { apiDigest, type ApiOperationDefinition, type ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import type { SearchBatch, SearchItem, SearchLane } from "../../../../manager/unifiedSearch.js";
import { DshSessionNotFoundError, dshRpc, listDshSessions, readAllDshSessions, readDshSession, requestDshBotAutomation, type DshSessionSummary } from "../dshSessionBridge.js";
import { discoverLocalDsh, resolveDshBaseUrl } from "../dshDiscovery.js";

type NativeRpc = (method: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
export async function readDshNativeHistory(sessionId: string, options: {
  baseUrl?: string; beforeSeq?: number; throughSeq?: number; maxMessages?: number;
  parentSessionId?: string; mode?: string; rpc?: NativeRpc;
  signal?: AbortSignal; assertAuthorized?: () => void;
}) {
  if (options.beforeSeq !== undefined && (!Number.isSafeInteger(options.beforeSeq) || options.beforeSeq < 0)
    || options.throughSeq !== undefined && (!Number.isSafeInteger(options.throughSeq) || options.throughSeq < 0)
    || options.maxMessages !== undefined && (!Number.isSafeInteger(options.maxMessages) || options.maxMessages < 1)) {
    throw new Error("History cursor and page limit must be valid native integers.");
  }
  const rpc: NativeRpc = options.rpc ?? (async (method, args, signal) => {
    const result = await dshRpc<unknown>(resolveDshBaseUrl(options.baseUrl), method, args, options.assertAuthorized, signal);
    if (!result.ok) throw new Error(result.error.message || "DSH history is unavailable.");
    return result.value;
  });
  options.assertAuthorized?.();
  const page = await rpc("session/events", {
    request: { address: options.parentSessionId
      ? { kind: "subagent", parentSessionId: options.parentSessionId, childSessionId: sessionId, mode: options.mode ?? "unknown" }
      : { kind: "session", sessionId },
      ...(options.beforeSeq === undefined ? {} : { beforeSeq: options.beforeSeq }),
      ...(options.throughSeq === undefined ? {} : { throughSeq: options.throughSeq }),
      ...(options.maxMessages === undefined ? {} : { maxMessages: options.maxMessages }) }
  }, options.signal) as { records: unknown[]; cursor: number; hasMore: boolean };
  options.assertAuthorized?.();
  if (!Array.isArray(page?.records) || typeof page.hasMore !== "boolean" || !Number.isSafeInteger(page.cursor)) {
    throw new DshNativeError(503, "DSH_HISTORY_RESPONSE_INVALID", "The DSH native history page is incomplete.");
  }
  return { ...page, provider: "dsh", sessionId, source: "dsh-session-events", coverage: {
    throughSeq: page.cursor, ...(options.beforeSeq === undefined ? {} : { beforeSeq: options.beforeSeq }),
    direction: "backward", nativeCursorPreserved: true
  } };
}
export type DshNativeOperationDependencies = { baseUrl?: string; rpc?: NativeRpc; botRequest?: typeof requestDshBotAutomation; configuredTargets?: () => { localBaseUrls: string[]; remoteTargetIds: string[] }; catalogTtlMs?: number; readAllSessions?: DshSessionCatalogRead };
class DshNativeError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
/**
 * One owner `session/list` costs a full authenticated round trip — measured between 0.8 s and
 * 5.5 s on this host for a few hundred sessions — and every unified search page would otherwise
 * pay it again. The catalog is a listing, not a transcript, so it is served stale-while-
 * revalidate: any cached snapshot answers immediately and a background refresh replaces it.
 * A caller only waits on the very first read, or after `maxStaleMs` when the previous snapshot is
 * too old to describe the owner honestly.
 *
 * The shared read is intentionally NOT bound to any one caller's abort signal — otherwise the
 * first cancelled search would reject the promise other searches are already awaiting. Each
 * caller races the shared read against its own signal instead.
 */
const DSH_SESSION_CATALOG_TTL_MS = 10_000;
const DSH_SESSION_CATALOG_MAX_STALE_MS = 5 * 60_000;
type DshSessionCatalogRead = (options: { baseUrl: string; signal?: AbortSignal }) => Promise<DshSessionSummary[]>;
function createDshSessionCatalogReader(readAll: DshSessionCatalogRead, baseUrl: () => string, ttlMs: number) {
  let rows: DshSessionSummary[] | undefined;
  let readAt = 0;
  let inFlight: Promise<DshSessionSummary[]> | undefined;
  const start = () => {
    inFlight = readAll({ baseUrl: baseUrl() }).then(value => {
      rows = value; readAt = Date.now(); inFlight = undefined;
      return value;
    }, error => {
      // A failed owner read must never be served from cache as an empty catalog, and must not
      // leave a rejected promise cached for the next caller.
      inFlight = undefined;
      throw error;
    });
    return inFlight;
  };
  const age = () => (rows ? Date.now() - readAt : Infinity);
  return {
    async read(signal?: AbortSignal): Promise<DshSessionSummary[]> {
      const current = rows;
      // Fresh or acceptably stale: answer from the snapshot and refresh silently.
      if (current && age() < ttlMs) return current;
      if (current && age() < DSH_SESSION_CATALOG_MAX_STALE_MS) {
        inFlight ??= start().catch(() => { /* Previous snapshot stays authoritative. */ return current; });
        return current;
      }
      const pending = inFlight ?? start();
      if (!signal) return pending;
      if (signal.aborted) throw signal.reason;
      return new Promise<DshSessionSummary[]>((resolve, reject) => {
        const stop = () => reject(signal.reason);
        signal.addEventListener("abort", stop, { once: true });
        pending.then(value => { signal.removeEventListener("abort", stop); resolve(value); },
          error => { signal.removeEventListener("abort", stop); reject(error); });
      });
    }
  };
}
function dshSessionSearchLane(readCatalog: (signal?: AbortSignal) => Promise<DshSessionSummary[]>, baseUrl: () => string): SearchLane {
  return {
    key: "sessions",
    source: "sessions",
    agent: null,
    async read({ signal }) {
      let rows: DshSessionSummary[];
      try {
        rows = await readCatalog(signal);
      } catch (error) {
        signal.throwIfAborted();
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
          statusCode: 503, code: "DSH_SESSION_CATALOG_UNAVAILABLE"
        });
      }
      const gaps: NonNullable<SearchBatch["gaps"]> = [], items: SearchItem[] = [];
      const origin = (() => { try { return baseUrl(); } catch { return ""; } })();
      for (const row of rows) {
        if (!row?.id || !row.title) {
          gaps.push({ code: "SEARCH_ITEM_UNAVAILABLE", message: "A DSH session lacks its native id or title." });
          continue;
        }
        const detailUrl = "/api/agent/providers/dsh/sessions/" + encodeURIComponent(row.id);
        const observedAt = typeof row.updatedAt === "string" && Number.isFinite(Date.parse(row.updatedAt)) ? row.updatedAt : null;
        items.push({
          source: "sessions", kind: "session", agent: null,
          label: row.title, excerpt: [row.cwd, row.agentPreset, row.active ? "运行中" : undefined].filter(Boolean).join(" · "),
          origin: { owner: "dsh", sessionId: row.id, ...(row.cwd ? { cwd: row.cwd } : {}), ...(origin ? { baseUrl: origin } : {}) },
          detailUrl,
          handle: { detailUrl, operationId: "agent.providers.dsh.sessions.read",
            contractUrl: "/api/agent/operations/agent.providers.dsh.sessions.read?view=input", sessionId: row.id },
          ...(observedAt ? { updatedAt: observedAt } : {}),
          searchText: [row.title, row.id, row.cwd, row.agentPreset, row.source, "dsh session 会话"].filter(Boolean).join(" "),
          evidence: { state: "confirmed", evidenceRefs: [detailUrl], observedAt }
        });
      }
      return { items, gaps, complete: gaps.length === 0, version: apiDigest(items.map(item => item.origin)) };
    }
  };
}
function nativeInteger(input: ApiOperationInput, field: string): number | undefined {
  const value = input.url.searchParams.get(field);
  if (value === null) return undefined;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < (field === "maxMessages" || field === "limit" ? 1 : 0)) throw new DshNativeError(400, "DSH_NATIVE_PARAMETER_INVALID", `query.${field} must be a supported native integer.`);
  return number;
}
function requestBody(input: ApiOperationInput): Record<string, unknown> { return input.body as Record<string, unknown>; }

/** Every RPC executes through the configured DSH authentication owner and retains its native result. */
export function createDshNativeOperations(dependencies: DshNativeOperationDependencies = {}): ApiOperationDefinition[] {
  const baseUrl = () => resolveDshBaseUrl(dependencies.baseUrl);
  const sessionCatalog = createDshSessionCatalogReader(
    dependencies.readAllSessions ?? readAllDshSessions,
    baseUrl,
    Number.isFinite(dependencies.catalogTtlMs) && (dependencies.catalogTtlMs ?? -1) >= 0 ? dependencies.catalogTtlMs! : DSH_SESSION_CATALOG_TTL_MS);
  const rpc: NativeRpc = dependencies.rpc ?? (async (method, args, signal) => {
    const result = await dshRpc<unknown>(baseUrl(), method, args, undefined, signal);
    if (!result.ok) throw new DshNativeError(400, result.error.code ?? "DSH_NATIVE_REJECTED", result.error.message ?? "The DSH owner rejected this operation.");
    return result.value;
  });
  const selfDestination = async (input: ApiOperationInput) => {
    const required = (key: string) => {
      const value = input.url.searchParams.get(key);
      if (!value?.trim() || value !== value.trim() || value.length > 4096 || /[\0\r\n]/.test(value)) throw new DshNativeError(400, "DS_BOT_DESTINATION_PARAMETER_INVALID", `query.${key} requires the exact native identity.`);
      return value;
    };
    const botScopeId = required("botScopeId"), botId = required("botId"), runtimeId = required("runtimeId");
    const configured = dependencies.configuredTargets?.() ?? { localBaseUrls: [], remoteTargetIds: [] };
    const selected = input.url.searchParams.get("agentTargetId");
    if (selected && selected !== "local:dsh") {
      if (!configured.remoteTargetIds.includes(selected)) throw new DshNativeError(404, "DS_BOT_TARGET_NOT_CONFIGURED", "The selected DSH reference is not configured.");
      throw new DshNativeError(503, "DS_BOT_REMOTE_DISCOVERY_UNAVAILABLE", "This resolver currently supports local:dsh only. Use the selected remote owner's DSBot catalog; no local destination was substituted.");
    }
    const preferredOrigin = dependencies.baseUrl?.trim() || discoverLocalDsh().discoveredBaseUrls[0];
    const localBaseUrls = preferredOrigin ? [preferredOrigin, ...configured.localBaseUrls] : configured.localBaseUrls;
    const urls = [...new Set(localBaseUrls.map(value => normalizeDsBotConnectionOrigin(value)))];
    const selectedOrigin = input.url.searchParams.get("dshBaseUrl");
    if (selectedOrigin && !urls.includes(normalizeDsBotConnectionOrigin(selectedOrigin))) throw new DshNativeError(404, "DS_BOT_TARGET_NOT_CONFIGURED", "The DSH connection origin is not in the actual configured or discovered catalog.");
    const candidates = selectedOrigin ? [normalizeDsBotConnectionOrigin(selectedOrigin)] : urls;
    const matches: Array<{ origin: string; botName: string }> = [];
    let failures = 0;
    for (let start = 0; start < candidates.length; start += 4) {
      input.signal?.throwIfAborted();
      const results = await Promise.allSettled(candidates.slice(start, start + 4).map(async origin => {
        const catalog = await (dependencies.botRequest ?? requestDshBotAutomation)("rabi-automation-catalog", { schemaVersion: 1 }, { baseUrl: origin, signal: input.signal });
        if (!("bots" in catalog) || catalog.botScopeId !== botScopeId || catalog.runtimeId !== runtimeId) return;
        const bots = catalog.bots.filter(bot => bot.botId === botId);
        if (bots.length > 1) throw new DshNativeError(409, "DS_BOT_DESTINATION_AMBIGUOUS", "The native Bot catalog contains duplicate identities.");
        if (bots.length) matches.push({ origin, botName: bots[0].botName });
      }));
      input.signal?.throwIfAborted();
      failures += results.filter(result => result.status === "rejected").length;
    }
    if (matches.length > 1) throw new DshNativeError(409, "DS_BOT_DESTINATION_AMBIGUOUS", "Multiple DSH connection origins match this live Bot. Select its exact configured connection origin.");
    if (!matches.length) {
      if (!selected && configured.remoteTargetIds.length) throw new DshNativeError(503, "DS_BOT_REMOTE_DISCOVERY_UNAVAILABLE", "No exact local DSBot destination was confirmed. Query the selected remote owner; no local destination was substituted.");
      if (!candidates.length) throw new DshNativeError(503, "DSH_NATIVE_UNAVAILABLE", "Configure the DSH owner URL or start the existing DSH owner.");
      throw new DshNativeError(failures ? 503 : 404, failures ? "DS_BOT_CATALOG_UNAVAILABLE" : "DS_BOT_SELF_NOT_FOUND", "The exact live DSBot was not found in the selected DSH connection catalog. Refresh its connection and preserve the original destination.");
    }
    return { target: { kind: "ds_bot" as const, agentAdapter: "dsh" as const, agentTargetId: "local:dsh", dshBaseUrl: matches[0].origin, botScopeId, botId, botName: matches[0].botName } };
  };
  const integer = { type: "string", pattern: "^[0-9]+$" }, text = { type: "string", minLength: 1 }, object = { type: "object", additionalProperties: true };
  const specs = [
    { id: "ds-bot-destination.read", path: "/ds-bot-destination", method: "GET", title: "Resolve this DSBot on the local DSH target", query: { botScopeId: text, botId: text, runtimeId: text, agentTargetId: text, dshBaseUrl: text }, run: selfDestination },
    { id: "ds-bots.list", path: "/ds-bots", method: "GET", title: "List native DSBot destinations", query: {},
      run: (input: ApiOperationInput) => (dependencies.botRequest ?? requestDshBotAutomation)("rabi-automation-catalog", { schemaVersion: 1 }, { baseUrl: baseUrl(), signal: input.signal }) },
    {
      id: "sessions.list",
      path: "/sessions",
      method: "GET",
      title: "List DSH sessions",
      query: { query: { type: "string" }, limit: integer, offset: integer },
      // Unified search treats an Agent session as a first-class record: its title is the
      // primary thing a person remembers, and the native session id stays the stable handle.
      searchable: { scope: "sessions", legend: "DSH Agent 会话标题与工作区 / native Agent session titles and workspaces", kinds: ["session"] },
      searchLanes: () => [dshSessionSearchLane(sessionCatalog.read, baseUrl)],
      run: async (input: ApiOperationInput) => {
        const limit = nativeInteger(input, "limit") ?? 50, offset = nativeInteger(input, "offset") ?? 0;
        const rows = await listDshSessions({
          baseUrl: baseUrl(),
          limit: Math.min(limit + 1, Number.MAX_SAFE_INTEGER),
          offset,
          query: input.url.searchParams.get("query") ?? undefined,
          signal: input.signal
        });
        return { provider: "dsh", items: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
      }
    },
    {
      id: "sessions.read",
      path: "/sessions/:sessionId",
      method: "GET",
      title: "Read DSH session metadata",
      query: {},
      run: (input: ApiOperationInput) => readDshSession(input.path.sessionId!, baseUrl(), undefined, input.signal)
    },
    {
      id: "sessions.history.read",
      path: "/sessions/:sessionId/history",
      method: "GET",
      title: "Read native DSH session events",
      query: {
        beforeSeq: integer,
        throughSeq: integer,
        maxMessages: integer,
        parentSessionId: text,
        mode: { type: "string", enum: ["one-shot", "continuable", "unknown"] }
      },
      run: async (input: ApiOperationInput) => {
        return readDshNativeHistory(input.path.sessionId!, {
          rpc, beforeSeq: nativeInteger(input, "beforeSeq"), throughSeq: nativeInteger(input, "throughSeq"),
          maxMessages: nativeInteger(input, "maxMessages"), parentSessionId: input.url.searchParams.get("parentSessionId") ?? undefined,
          mode: input.url.searchParams.get("mode") ?? undefined, signal: input.signal
        });
      }
    },
    {
      id: "plugins.list",
      path: "/plugins",
      method: "GET",
      title: "List native DSH runtime plugins",
      query: {},
      rpc: "pluginManager/listPlugins",
      args: () => ({})
    },
    {
      id: "bundles.list",
      path: "/bundles",
      method: "GET",
      title: "List installed DSH plugin bundles",
      query: {},
      rpc: "pluginManager/listBundles",
      args: () => ({})
    },
    {
      id: "market.indexes.list",
      path: "/plugin-market",
      method: "GET",
      title: "List DSH plugin market indexes",
      query: {},
      rpc: "pluginMarket/listIndexes",
      args: () => ({})
    },
    {
      id: "market.search",
      path: "/plugin-market/search",
      method: "POST",
      title: "Search the DSH plugin market",
      query: {},
      rpc: "pluginMarket/search",
      schema: {
        type: "object",
        properties: { url: text, query: object },
        required: ["url", "query"],
        additionalProperties: false
      },
      args: (input: ApiOperationInput) => requestBody(input)
    },
    {
      id: "plugins.install",
      path: "/plugins/install",
      method: "POST",
      title: "Install a DSH plugin bundle",
      query: {},
      mutation: true,
      rpc: "pluginManager/installBundle",
      schema: {
        type: "object",
        properties: { spec: text, options: object },
        required: ["spec"],
        additionalProperties: false
      },
      args: (input: ApiOperationInput) => requestBody(input)
    },
    {
      id: "plugins.update",
      path: "/plugins/:name/update",
      method: "POST",
      title: "Update a DSH plugin bundle",
      query: {},
      mutation: true,
      rpc: "pluginManager/updateBundle",
      schema: {
        type: "object",
        properties: { version: text, options: object },
        required: ["version"],
        additionalProperties: false
      },
      args: (input: ApiOperationInput) => ({ name: input.path.name!, ...requestBody(input) })
    },
    {
      id: "plugins.remove",
      path: "/plugins/:name",
      method: "DELETE",
      title: "Remove a DSH plugin bundle",
      query: {},
      mutation: true,
      rpc: "pluginManager/removeBundle",
      args: (input: ApiOperationInput) => ({ name: input.path.name! })
    }
  ] as const;
  const sources: Record<string, Array<{ field: string; operationId: string; resultPath: string; valuePath: string }>> = {
    "sessions.read": [{
      field: "path.sessionId",
      operationId: "agent.providers.dsh.sessions.list",
      resultPath: "/data/items",
      valuePath: "/id"
    }],
    "sessions.history.read": [{
      field: "path.sessionId",
      operationId: "agent.providers.dsh.sessions.list",
      resultPath: "/data/items",
      valuePath: "/id"
    }],
    "plugins.update": [{
      field: "path.name",
      operationId: "agent.providers.dsh.bundles.list",
      resultPath: "/data",
      valuePath: "/name"
    }],
    "plugins.remove": [{
      field: "path.name",
      operationId: "agent.providers.dsh.bundles.list",
      resultPath: "/data",
      valuePath: "/name"
    }],
    "market.search": [{
      field: "body.url",
      operationId: "agent.providers.dsh.market.indexes.list",
      resultPath: "/data",
      valuePath: "/url"
    }]
  };
  return specs.map(spec => {
    const mutation = "mutation" in spec && spec.mutation === true;
    const schema = "schema" in spec ? spec.schema : undefined;
    const params = spec.path.includes(":sessionId") ? { sessionId: text } : spec.path.includes(":name") ? { name: text } : {};
    const searchable = "searchable" in spec ? spec.searchable : undefined;
    const searchLanes = "searchLanes" in spec ? spec.searchLanes : undefined;
    return {
      discovery: {
        title: spec.title,
        summary: spec.title,
        category: { id: "native.dsh", title: "DSH native capabilities", parentId: "agents" },
        provider: "dsh",
        inputSources: sources[spec.id] ?? [],
        tags: ["dsh", "native", spec.id.startsWith("sessions") ? "sessions" : "plugins", ...(spec.id === "sessions.history.read" ? ["history", "messages", "tool-events"] : [])]
      },
      contract: {
        operationId: `agent.providers.dsh.${spec.id}`,
        contractVersion: "1.0.0",
        method: spec.method,
        pathTemplate: `/api/agent/providers/dsh${spec.path}`,
        exposure: "public",
        transport: "http",
        description: `${spec.title}. This is DSH-owned native data or functionality. Native event IDs, sequence and cursors are preserved; Rabi delivery records and Rabi plugin packages have separate owners.`,
        ...(searchable ? { searchable } : {}),
        request: {
          path: { type: "object", properties: params, required: Object.keys(params), additionalProperties: false },
          query: { type: "object", properties: spec.query, additionalProperties: false },
          headers: { type: "object" },
          body: schema ? { kind: "json", schema, maxBytes: 0 } : { kind: "none" }
        },
        responses: {
          ...Object.fromEntries([400, 404, 409, 503].map(status => [String(status), { mediaType: "application/json", schema: { type: "object", additionalProperties: true } }])),
          "200": {
            mediaType: "application/json",
            schema: {
              type: "object",
              required: ["code", "data"],
              properties: {
                code: { const: 0 },
                data: spec.id === "sessions.history.read" ? {
                  type: "object",
                  required: ["records", "cursor", "hasMore", "provider", "sessionId", "source", "coverage"],
                  properties: {
                    records: {
                      type: "array",
                      items: { description: "Original DSH Session event, retaining seq and native message/tool IDs." }
                    },
                    cursor: { type: "integer" },
                    hasMore: { type: "boolean" },
                    provider: { const: "dsh" },
                    sessionId: { type: "string" },
                    source: { const: "dsh-session-events" },
                    coverage: { type: "object", additionalProperties: true }
                  },
                  additionalProperties: true
                } : {
                  description: "Original DSH owner result. Session listings contain items and nextOffset; plugin and bundle listings retain the native rows, and mutations retain the original ChangeResult."
                }
              },
              additionalProperties: false
            }
          }
        },
        effects: {
          mode: mutation ? "native-mutation" : "read",
          description: mutation ? "DSH PluginManager executes its original install/update/remove operation and owns configuration, dependencies, activation and receipts." : "Reads native DSH data without creating sessions or dispatching prompts."
        },
        recovery: {
          strategy: "native-owner",
          description: mutation ? "Preserve native options/requestId and the original result. Inspect DSH plugin state before any manual retry; a lost response may follow partial installation." : "Continue with the returned native cursor and original session address."
        },
        validators: []
      },
      ...(searchable && searchLanes ? { searchLanes } : {}),
      async handler(input: ApiOperationInput) {
        try {
          input.signal?.throwIfAborted();
          const data = "run" in spec ? await spec.run(input) : await rpc(spec.rpc, spec.args(input), input.signal);
          input.signal?.throwIfAborted();
          return { status: 200, body: { code: 0, data } };
        } catch (error) {
          if (input.signal?.aborted) throw error;
          const failure = error instanceof DshSessionNotFoundError
            ? new DshNativeError(404, "DSH_SESSION_NOT_FOUND", "The session was not found in the selected DSH connection.")
            : error;
          return {
            status: failure instanceof DshNativeError ? failure.status : 503,
            ...(mutation ? { mutationOutcome: "unknown" as const } : {}),
            body: {
              code: -1,
              errorCode: failure instanceof DshNativeError ? failure.code : "DSH_NATIVE_UNAVAILABLE",
              message: failure instanceof DshNativeError ? failure.message : "The DSH native operation did not return a confirmed result.",
              ...(mutation ? { uncertain: true, mutationOutcome: "unknown" } : {}),
              repair: `Read the current contract for agent.providers.dsh.${spec.id}; preserve the original target and native request identifiers.`
            }
          };
        }
      }
    };
  });
}
