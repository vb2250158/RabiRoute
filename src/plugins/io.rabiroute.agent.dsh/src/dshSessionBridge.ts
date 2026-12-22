import { normalizeDsBotConnectionOrigin } from "@rabiroute/host-api/shared/agentDeliveryTarget";
import {isDshSessionId} from "@rabiroute/host-api/shared/dshSessionIdentity";
export {isDshSessionId} from "@rabiroute/host-api/shared/dshSessionIdentity";
/**
 * DSH (DeepSeek Harness) session bridge — the DSH-side counterpart of the
 * Codex Desktop bridge. A route can bind its primary persona
 * (主角色) to a local DSH session; incoming RabiRoute deliveries are then
 * injected into that live session through the DSH apiproxy HTTP API
 * (`POST /api/session/prompt`, `POST /api/session/list`).
 *
 * The DSH binding lives in the route's adapterConfig.json (dshSessionId +
 * dshSessionName + dshCwd + dshBaseUrl). RabiRoute owns these bindings;
 * basic session operations use the DSH owner API and do not require a
 * separate Rabi tool or UI extension inside DSH.
 */

import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { applicationRuntimeLayout } from "@rabiroute/host-api/shared/runtimeLayout";
import { dshAuthenticatedFetch, fetchDshPluginInventory, movedDshOwner } from "./dshHttpAuth.js";
import { DEFAULT_DSH_BASE_URL, resolveDshBaseUrl } from "./dshDiscovery.js";

export { DEFAULT_DSH_BASE_URL };
export const DEFAULT_DSH_SESSION_NAME = "Rabi Agent";
export const DSH_IMAGE_MAX_BYTES = 5 * 1024 * 1024;





export type DshModelSelection = {
  provider: string;
  model: string;
  reasoningEffort?: string;
};

export type DshModelCatalogEntry = {
  provider: string;
  providerName: string;
  id: string;
  name: string;
  description?: string;
  defaultReasoningEffort?: string;
  reasoningEfforts: Array<{ id: string; description?: string }>;
};

export type DshPrimaryBinding = {
  sessionId: string;
  sessionName: string;
  cwd: string;
  baseUrl: string;
  modelSelection?: DshModelSelection;
  agentPreset?: string;
};

export function dshRouteConfigPath(): string {
  return process.env.RABI_DSH_ROUTE_CONFIG_PATH
    || path.join(applicationRuntimeLayout(process.env).stateRoot, "data", "route", "main", "adapterConfig.json");
}

/**
 * Read the DSH primary binding from the route adapterConfig.json. Returns null
 * when the route has no complete DSH primary binding (pure Codex deployment).
 */
export function readDshPrimaryBinding(routeConfigPath: string = dshRouteConfigPath()): DshPrimaryBinding | null {
  try {
    return parseDshPrimaryBinding(JSON.parse(fs.readFileSync(routeConfigPath, "utf8")) as Record<string, unknown>);
  } catch { return null; }
}

/** Shared configuration reads must not block the Manager event loop. */
export async function readDshPrimaryBindingAsync(routeConfigPath: string = dshRouteConfigPath()): Promise<DshPrimaryBinding | null> {
  let content: string;
  try { content = await fs.promises.readFile(routeConfigPath, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("Agent binding configuration is temporarily unreadable.");
  }
  try { return parseDshPrimaryBinding(JSON.parse(content) as Record<string, unknown>); }
  catch { throw new Error("Agent binding configuration is invalid."); }
}

function parseDshPrimaryBinding(parsed: Record<string, unknown>): DshPrimaryBinding | null {
    const sessionId = typeof parsed.dshSessionId === "string" ? parsed.dshSessionId.trim() : "";
    const cwd = typeof parsed.dshCwd === "string" ? parsed.dshCwd.trim() : "";
    if (!sessionId || !isDshSessionId(sessionId) || !cwd) return null;
    const baseUrl = resolveDshBaseUrl(
      process.env.RABI_DSH_LOCAL_OWNER_URL?.trim() || (typeof parsed.dshBaseUrl === "string" ? parsed.dshBaseUrl : undefined)
    );
    const sessionName = typeof parsed.dshSessionName === "string" && parsed.dshSessionName.trim()
      ? parsed.dshSessionName.trim()
      : DEFAULT_DSH_SESSION_NAME;
    const modelProvider = (typeof parsed.dshModelProvider === "string" ? parsed.dshModelProvider.trim() : "")
      || process.env.DSH_MODEL_PROVIDER?.trim()
      || "";
    const model = (typeof parsed.dshModel === "string" ? parsed.dshModel.trim() : "")
      || process.env.DSH_MODEL?.trim()
      || "";
    const reasoningEffort = (typeof parsed.dshReasoningEffort === "string" && parsed.dshReasoningEffort.trim()
      ? parsed.dshReasoningEffort.trim()
      : undefined)
      || process.env.DSH_REASONING_EFFORT?.trim()
      || undefined;
    return {
      sessionId,
      sessionName,
      cwd,
      baseUrl,
      ...(typeof parsed.dshAgentPreset === "string" && parsed.dshAgentPreset.trim() ? { agentPreset: parsed.dshAgentPreset.trim() } : {}),
      ...(modelProvider && model ? {
        modelSelection: {
          provider: modelProvider,
          model,
          ...(reasoningEffort ? { reasoningEffort } : {})
        }
      } : {})
    };
}

type DshRpcOk<T> = { ok: true; value: T };
type DshRpcError = { ok: false; error: { code?: string; message?: string } };

export type DshAgentPreset = { id: string; name?: string; description?: string; broken?: string; isDefault?: boolean };

export async function listDshAgentPresets(baseUrl?: string, assertAuthorized?: () => void | Promise<void>): Promise<DshAgentPreset[]> {
  const result = await dshRpc<{ presets: DshAgentPreset[] }>(resolveDshBaseUrl(baseUrl), "agentPresets/list", {}, assertAuthorized);
  if (!result.ok) throw new Error(`DSH mode catalog unavailable: ${result.error.message}`);
  if (!Array.isArray(result.value.presets)) throw new Error("Invalid DSH mode catalog.");
  return result.value.presets.filter(row => typeof row.id === "string" && row.id.trim());
}

/** DSH owns preset selection. Never replace a locked session or silently fall back. */
export async function ensureDshSessionPreset(baseUrl: string, session: DshSessionSummary, preset?: string, assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal): Promise<void> {
  await assertAuthorized?.();
  const wanted = preset?.trim();
  if (!wanted || session.agentPreset === wanted) return;
  const selected = await dshRpc<string>(baseUrl, "agentPresets/select", { agentId: session.id, agentPreset: wanted }, assertAuthorized, signal);
  if (!selected.ok) throw new Error(`无法应用 DSH 会话模式 ${wanted}：${selected.error.message}。已开始对话的会话请明确选择新会话。`);
  if (selected.value !== wanted) throw new Error("DSH returned an unexpected session mode.");
  const current = await readDshSessionAt(session.id, baseUrl, assertAuthorized, signal);
  if (current.agentPreset !== wanted) throw new Error("DSH mode selection could not be verified.");
  await assertAuthorized?.();
  session.agentPreset = wanted;
}

export async function dshRpc<T>(baseUrl: string, method: string, payload: unknown, assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal): Promise<DshRpcOk<T> | DshRpcError> {
  return readDshRpc(method, payload, body => dshAuthenticatedFetch(baseUrl, method, body, assertAuthorized, signal), assertAuthorized);
}

export async function readDshPluginInventory(baseUrl: string, assertAuthorized?: () => void, signal?: AbortSignal) {
  let assertSameCredential: (() => void) | undefined;
  return readDshRpc<unknown>("pluginManager/listPlugins", {}, async body => {
    const owner = await fetchDshPluginInventory(baseUrl, body, assertAuthorized, signal);
    assertSameCredential = owner.assertSameCredential;
    return owner.response;
  }, () => assertSameCredential?.());
}

async function readDshRpc<T>(method: string, payload: unknown, fetchResponse: (body: string) => Promise<Response>, assertAuthorized?: () => void | Promise<void>): Promise<DshRpcOk<T> | DshRpcError> {
  const rpcId = randomUUID();
  const response = await fetchResponse(JSON.stringify({ type: "client-request", rpcId, method, payload: { args: payload } }));
  if (!response.ok) {
    throw new Error(`DSH ${method} transport failed with HTTP ${response.status}.`);
  }
  let full: {
    rpcId?: unknown;
    result?: { ok?: boolean; value?: unknown; error?: unknown };
  };
  try { full = await response.json(); }
  catch (error) { await assertAuthorized?.(); throw error; }
  await assertAuthorized?.();
  if (full.rpcId !== rpcId) {
    throw new Error(`DSH ${method} rpcId mismatch (possible cross-talk).`);
  }
  const result = full.result;
  if (!result || result.ok !== true) {
    const error = result?.error && typeof result.error === "object"
      ? result.error as Record<string, unknown>
      : {};
    return {
      ok: false,
      error: {
        code: typeof error.code === "string" ? error.code : undefined,
        message: typeof error.message === "string" ? error.message : JSON.stringify(error)
      }
    };
  }
  return { ok: true, value: result.value as T };
}

type DshModelCatalogResponse = {
  groups?: unknown;
  failures?: unknown;
};

export function normalizeDshModelCatalogForTest(value: unknown): {
  models: DshModelCatalogEntry[];
  warnings: string[];
} {
  const response = value && typeof value === "object" ? value as DshModelCatalogResponse : {};
  const models = Array.isArray(response.groups)
    ? response.groups.flatMap((group): DshModelCatalogEntry[] => {
        if (!group || typeof group !== "object") return [];
        const provider = group as Record<string, unknown>;
        const providerId = typeof provider.id === "string" ? provider.id.trim() : "";
        if (!providerId || !Array.isArray(provider.models)) return [];
        const providerName = typeof provider.name === "string" && provider.name.trim()
          ? provider.name.trim()
          : providerId;
        return provider.models.flatMap((model): DshModelCatalogEntry[] => {
          if (!model || typeof model !== "object") return [];
          const raw = model as Record<string, unknown>;
          const id = typeof raw.id === "string" ? raw.id.trim() : "";
          if (!id) return [];
          const reasoning = raw.reasoning && typeof raw.reasoning === "object"
            ? raw.reasoning as Record<string, unknown>
            : {};
          const reasoningEfforts = Array.isArray(reasoning.efforts)
            ? reasoning.efforts.flatMap((effort): Array<{ id: string; description?: string }> => {
                if (!effort || typeof effort !== "object") return [];
                const option = effort as Record<string, unknown>;
                const effortId = typeof option.id === "string" ? option.id.trim() : "";
                if (!effortId) return [];
                const description = typeof option.description === "string" && option.description.trim()
                  ? option.description.trim()
                  : undefined;
                return [{ id: effortId, ...(description ? { description } : {}) }];
              })
            : [];
          const description = typeof raw.description === "string" && raw.description.trim()
            ? raw.description.trim()
            : undefined;
          const defaultReasoningEffort = typeof reasoning.defaultEffort === "string" && reasoning.defaultEffort.trim()
            ? reasoning.defaultEffort.trim()
            : undefined;
          return [{
            provider: providerId,
            providerName,
            id,
            name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
            ...(description ? { description } : {}),
            ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
            reasoningEfforts
          }];
        });
      })
    : [];
  const warnings = Array.isArray(response.failures)
    ? response.failures.flatMap((failure): string[] => {
        if (!failure || typeof failure !== "object") return [];
        const raw = failure as Record<string, unknown>;
        const name = typeof raw.name === "string" && raw.name.trim()
          ? raw.name.trim()
          : typeof raw.id === "string"
            ? raw.id.trim()
            : "DSH provider";
        const message = typeof raw.message === "string" && raw.message.trim() ? raw.message.trim() : "模型目录读取失败";
        return [`${name}：${message}`];
      })
    : [];
  return { models, warnings };
}

export async function listDshModels(baseUrl?: string): Promise<{
  models: DshModelCatalogEntry[];
  warnings: string[];
}> {
  const result = await dshRpc<DshModelCatalogResponse>(normalizedDshBaseUrl(baseUrl), "session/modelCatalog", {});
  if (!result.ok) {
    throw new Error(`DSH session/modelCatalog failed: ${result.error.message || result.error.code || "unknown error"}`);
  }
  return normalizeDshModelCatalogForTest(result.value);
}

async function applyDshSessionModel(
  baseUrl: string,
  sessionId: string,
  selection: DshModelSelection | undefined,
  assertAuthorized?: () => void | Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (!selection) return;
  const current = await findDshSessionRow(baseUrl, sessionId, assertAuthorized, signal);
  await assertAuthorized?.();
  if (!current) throw new Error(`DSH session was not found: ${sessionId}`);
  // The owner projects next (including its lastUsed fallback); session/models no longer exists.
  const active = current.projections?.values?.modelSelection?.next;
  const modelMatches = active?.provider === selection.provider && active?.model === selection.model;
  const reasoningMatches = !selection.reasoningEffort || active?.reasoningEffort === selection.reasoningEffort;
  if (modelMatches && reasoningMatches) return;
  // Owner also persists this as its deployment default; only invoke for an explicit binding change.
  const selected = await dshRpc<{ selected?: DshModelSelection }>(baseUrl, "session/selectModel", { request: {
    sessionId,
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {})
  } }, assertAuthorized, signal);
  await assertAuthorized?.();
  if (!selected.ok) {
    throw new Error(`DSH session.selectModel failed: ${selected.error.message || selected.error.code || "unknown error"}`);
  }
}

type DshSessionListItem = {
  sessionId?: string;
  updatedAt?: number;
  running?: boolean;
  blank?: boolean;
  origin?: string;
  cwd?: string;
  agentPreset?: string;
  archived?: boolean;
  projections?: { values?: { title?: string; agentPreset?: string; modelSelection?: { next: DshModelSelection | null; lastUsed: DshModelSelection | null } } };
};

export type DshSessionSummary = {
  id: string;
  title: string;
  updatedAt?: string;
  warnings?: string[];
  cwd?: string;
  archived: boolean;
  active: boolean;
  status: { type: "active" | "idle" };
  source: "DSH session (apiproxy)";
  agentPreset?: string;
};

export type DshSessionResolution =
  | { kind: "id" | "name" | "created"; thread: DshSessionSummary }
  | { kind: "missing" }
  | { kind: "ambiguous"; candidates: DshSessionSummary[] }
  | { kind: "workspace-mismatch"; thread: DshSessionSummary };

const recentDshCreationTtlMs = 60_000;
const dshCreations = new Map<string, { promise: Promise<DshSessionSummary>; settledAt?: number }>();

function normalizedDshBaseUrl(value: string | undefined): string {
  return resolveDshBaseUrl(value);
}

function canonicalDshWorkspace(value: string): string {
  let normalized = String(value || "").trim();
  if (!normalized) return "";
  normalized = normalized.replace(/^\\\\\?\\UNC\\/i, "//").replace(/^\\\\\?\\/i, "");
  normalized = normalized.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[a-z]:\//i.test(normalized) || normalized.startsWith("//")) {
    return normalized.toLocaleLowerCase();
  }
  return path.resolve(normalized).replace(/\\/g, "/").replace(/\/+$/, "");
}

function sameDshWorkspace(left: string | undefined, right: string | undefined): boolean {
  const leftKey = canonicalDshWorkspace(left || "");
  const rightKey = canonicalDshWorkspace(right || "");
  return Boolean(leftKey && rightKey && leftKey === rightKey);
}

function dshSessionSummary(item: DshSessionListItem): DshSessionSummary | null {
  if (!item || typeof item !== "object") return null;
  const id = typeof item.sessionId === "string" ? item.sessionId.trim() : "";
  if (!isDshSessionId(id)) return null;
  const validTime = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) && item.updatedAt >= 0 && item.updatedAt <= 8.64e15;
  const updatedAt = validTime ? new Date(item.updatedAt!).toISOString() : undefined;
  const warnings = !validTime && item.updatedAt !== undefined ? ["DSH session timestamp is invalid; the original session is retained without a timestamp."] : [];
  const title = typeof item.projections?.values?.title === "string" && item.projections.values.title.trim()
    ? item.projections.values.title.trim()
    : id;
  const cwd = typeof item.cwd === "string" && item.cwd.trim() ? item.cwd.trim() : undefined;
  const active = item.running === true;
  return {
    id,
    title,
    ...(item.projections?.values?.agentPreset || item.agentPreset ? { agentPreset: item.projections?.values?.agentPreset || item.agentPreset } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(warnings.length ? { warnings } : {}),
    cwd,
    archived: item.archived === true,
    active,
    status: { type: active ? "active" : "idle" },
    source: "DSH session (apiproxy)"
  };
}

async function readDshSessionRows(baseUrl: string, options: {
  sessionId?: string;
  assertAuthorized?: () => void | Promise<void>;
  signal?: AbortSignal;
  onWarning?: (warning: string) => void;
} = {}): Promise<DshSessionListItem[]> {
  const request = options.sessionId === undefined ? {} : { sessionIds: [options.sessionId] };
  const result = await dshRpc<{ items: DshSessionListItem[] }>(normalizedDshBaseUrl(baseUrl), "session/list", {
    _request: request
  }, options.assertAuthorized, options.signal);
  if (!result.ok) {
    throw new Error(`DSH session list failed: ${result.error.message || result.error.code || "unknown error"}`);
  }
  if (!Array.isArray(result.value?.items)) throw new Error("DSH session list returned an invalid catalog.");
  const rows: DshSessionListItem[] = [];
  let skipped = 0;
  for (const item of result.value.items) {
    // DSH exposes subagents through their parent session's history.
    if (options.sessionId === undefined && item?.origin === "subagent") continue;
    if (typeof item?.sessionId === "string" && isDshSessionId(item.sessionId)) {
      rows.push(item);
    } else {
      skipped++;
    }
  }
  if (skipped) options.onWarning?.(`DSH 返回了 ${skipped} 条无法绑定的会话，请在 DSH 中查看这些会话。`);
  return rows;
}

async function readDshSessionCatalog(baseUrl: string, assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal, onWarning?: (warning: string) => void): Promise<DshSessionSummary[]> {
  return (await readDshSessionRows(baseUrl, { assertAuthorized, signal, onWarning }))
    .map(item => dshSessionSummary(item))
    .filter((item): item is DshSessionSummary => item !== null);
}

async function findDshSessionRow(baseUrl: string, sessionId: string, assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal): Promise<DshSessionListItem | undefined> {
  if (!isDshSessionId(sessionId)) return undefined;
  // Older owners may ignore sessionIds and return a catalog. Keep the exact identity check.
  const rows = await readDshSessionRows(baseUrl, { sessionId, assertAuthorized, signal });
  return rows.find(row => row.sessionId === sessionId);
}

/**
 * Owner ordering plus workspace/query filtering, shared by the direct read and any
 * cached catalog projection. Kept here so both paths cannot drift.
 */
export function filterAndPageDshSessions(rows: readonly DshSessionSummary[], options: {
  query?: string;
  limit?: number;
  offset?: number;
  allowedWorkspaces?: string[];
} = {}): DshSessionSummary[] {
  const query = String(options.query || "").trim().toLocaleLowerCase();
  const workspaceKeys = new Set(
    (options.allowedWorkspaces || []).map(canonicalDshWorkspace).filter(Boolean)
  );
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const limit = Math.max(0, Math.trunc(options.limit ?? 100));
  return [...rows]
    .filter((item) => workspaceKeys.size === 0 || (item.cwd && workspaceKeys.has(canonicalDshWorkspace(item.cwd))))
    .filter((item) => !query || `${item.title}\n${item.id}\n${item.cwd || ""}`.toLocaleLowerCase().includes(query))
    .sort((left, right) => (Date.parse(right.updatedAt ?? "") || 0) - (Date.parse(left.updatedAt ?? "") || 0) || left.id.localeCompare(right.id))
    .slice(offset, offset + limit);
}

export type DshSessionCatalogRead = (options: { baseUrl: string; signal?: AbortSignal }) => Promise<DshSessionSummary[]>;

/** Keep transport ownership independent of callers. Readers share one refresh per origin and keep the previous snapshot. */
export function createDshSessionCatalogReader(readAll: DshSessionCatalogRead, ttlMs = 10_000) {
  type Entry = { at: number; rows?: DshSessionSummary[]; pending?: Promise<DshSessionSummary[]> };
  const entries = new Map<string, Entry>();
  return async ({ baseUrl, signal, refresh }: { baseUrl: string; signal?: AbortSignal; refresh?: boolean }) => {
    signal?.throwIfAborted();
    const now = performance.now();
    for (const [origin, entry] of entries) if (!entry.pending && origin !== baseUrl && now - entry.at > 300_000) entries.delete(origin);
    const entry: Entry = entries.get(baseUrl) ?? { at: 0 };
    if (!refresh && entry.rows && now - entry.at < ttlMs) return entry.rows;
    if (!entry.pending) {
      entries.set(baseUrl, entry);
      entry.pending = readAll({ baseUrl }).then(rows => {
        entry.rows = rows; entry.at = performance.now(); return rows;
      }, error => { entries.delete(baseUrl); throw error; }).finally(() => { entry.pending = undefined; });
    }
    const pending = entry.pending;
    if (entry.rows && !refresh) {
      void pending.catch(() => { /* Keep the last successful observation. */ });
      return entry.rows;
    }
    if (!signal) return pending;
    return new Promise<DshSessionSummary[]>((resolve, reject) => {
      const stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      pending.then(value => { signal.removeEventListener("abort", stop); resolve(value); },
        error => { signal.removeEventListener("abort", stop); reject(error); });
    });
  };
}

const sessionCatalog = createDshSessionCatalogReader(({ baseUrl }) => readDshSessionCatalog(baseUrl));

/** Native pages and search can reuse an observation while the inventory owner is refreshing. */
export function cachedDshSessions(options: { baseUrl: string; signal?: AbortSignal }) {
  return sessionCatalog({ ...options, baseUrl: normalizedDshBaseUrl(options.baseUrl) });
}

/** The complete catalog of DSH sessions that RabiRoute can bind. */
export async function readAllDshSessions(options: {
  baseUrl?: string;
  assertAuthorized?: () => void | Promise<void>;
  signal?: AbortSignal;
  onWarning?: (warning: string) => void;
} = {}): Promise<DshSessionSummary[]> {
  await options.assertAuthorized?.();
  const baseUrl = normalizedDshBaseUrl(options.baseUrl);
  const rows = options.onWarning || options.assertAuthorized
    ? await readDshSessionCatalog(baseUrl, options.assertAuthorized, options.signal, options.onWarning)
    : await sessionCatalog({ baseUrl, signal: options.signal, refresh: true });
  await options.assertAuthorized?.();
  return rows;
}

export async function listDshSessions(options: {
  baseUrl?: string;
  query?: string;
  limit?: number;
  offset?: number;
  allowedWorkspaces?: string[];
  assertAuthorized?: () => void | Promise<void>;
  signal?: AbortSignal;
  onWarning?: (warning: string) => void;
} = {}): Promise<DshSessionSummary[]> {
  const rows = await readAllDshSessions(options);
  return filterAndPageDshSessions(rows, options);
}

export async function renameDshSession(params: {
  sessionId: string;
  title: string;
  cwd: string;
  baseUrl?: string;
}): Promise<DshSessionSummary> {
  const sessionId = params.sessionId.trim();
  const title = params.title.trim();
  const cwd = params.cwd.trim();
  if (!isDshSessionId(sessionId)) throw new Error(`Invalid DSH session id: ${params.sessionId}`);
  if (!title) throw new Error("DSH session title is required.");
  if (!cwd) throw new Error("DSH session workspace is required.");
  const original = normalizedDshBaseUrl(params.baseUrl);
  const baseUrl = movedDshOwner(original) ?? original;
  const row = await findDshSessionRow(baseUrl, sessionId);
  if (baseUrl !== original && (row?.origin === "subagent" || row?.archived)) throw new Error("The original DSH session is unavailable.");
  const existing = row && dshSessionSummary(row);
  if (!existing) throw new Error(`DSH session was not found: ${sessionId}`);
  if (!existing.cwd || !sameDshWorkspace(existing.cwd, cwd)) {
    throw new Error(`DSH session workspace different from requested workspace: ${existing.cwd || "unknown"} != ${cwd}`);
  }
  const renamed = await dshRpc<{ title?: string }>(baseUrl, "session/rename", { request: { sessionId, title } });
  if (!renamed.ok) {
    throw new Error(`DSH session rename failed: ${renamed.error.message || renamed.error.code || "unknown error"}`);
  }
  return { ...existing, title, updatedAt: new Date().toISOString() };
}

export async function createDshSession(params: {
  title: string;
  cwd: string;
  baseUrl?: string;
  agentPreset?: string;
  sessionId?: string;
  resumeReserved?: boolean;
  assertAuthorized?: () => void | Promise<void>;
  signal?: AbortSignal;
}): Promise<DshSessionSummary> {
  const title = params.title.trim();
  const cwd = params.cwd.trim();
  const baseUrl = normalizedDshBaseUrl(params.baseUrl);
  if (!title) throw new Error("DSH session title is required.");
  if (!cwd) throw new Error("DSH session workspace is required.");
  if (params.sessionId && !isDshSessionId(params.sessionId)) {
    throw new Error(`Invalid DSH session id: ${params.sessionId}`);
  }
  const { assertAuthorized, signal } = params;
  const reservedId = params.sessionId?.trim();
  if (params.resumeReserved && !reservedId) throw new Error("A reserved DSH replacement session ID is required.");
  await assertAuthorized?.();
  signal?.throwIfAborted();
  const existingRow = params.resumeReserved && reservedId
    ? await findDshSessionRow(baseUrl, reservedId, assertAuthorized, signal)
    : undefined;
  const existing = existingRow && dshSessionSummary(existingRow);
  if (existing && (existing.archived || !sameDshWorkspace(existing.cwd, cwd))) {
    throw new Error("DSH reserved replacement is archived or belongs to a different workspace.");
  }
  const sessionId = existing?.id ?? await createDshSessionInWorkspace({
    baseUrl, cwd, agentPreset: params.agentPreset, reservedId, assertAuthorized, signal
  });
  if (existing) await ensureDshSessionPreset(baseUrl, existing, params.agentPreset, assertAuthorized, signal);
  if (existing?.title !== title) {
    const renamed = await dshRpc<{ title?: string }>(baseUrl, "session/rename", { request: { sessionId, title } }, assertAuthorized, signal);
    if (!renamed.ok) {
      throw new Error(`DSH session was created but rename failed: ${renamed.error.message || renamed.error.code || "unknown error"}`);
    }
  }
  const listed = params.resumeReserved
    ? await readDshSessionAt(sessionId, baseUrl, assertAuthorized, signal)
    : (await readDshSessionCatalog(baseUrl, assertAuthorized, signal)).find((item) => item.id === sessionId);
  if (!listed) throw new Error(`DSH session was created but is missing from the owner catalog: ${sessionId}`);
  if (!sameDshWorkspace(listed.cwd, cwd)) {
    throw new Error(`DSH session creation returned a workspace different from requested workspace: ${listed.cwd || "unknown"} != ${cwd}`);
  }
  if (params.resumeReserved && (listed.archived || listed.title !== title || (params.agentPreset?.trim() && listed.agentPreset !== params.agentPreset.trim()))) {
    throw new Error("DSH reserved replacement initialization could not be verified.");
  }
  return { ...listed, title };
}

async function createDshSessionInWorkspace(params: {
  baseUrl: string;
  cwd: string;
  agentPreset?: string;
  reservedId?: string;
  assertAuthorized?: () => void | Promise<void>;
  signal?: AbortSignal;
}): Promise<string> {
  const { baseUrl, cwd, reservedId, assertAuthorized, signal } = params;
  const registered = await dshRpc<{ workspace?: { workspaceId?: string; path?: string } }>(
    baseUrl,
    "workspace/create",
    { request: { path: cwd } },
    assertAuthorized, signal
  );
  if (!registered.ok) {
    throw new Error(`DSH workspace registration failed: ${registered.error.message || registered.error.code || "unknown error"}`);
  }
  const workspaceId = typeof registered.value.workspace?.workspaceId === "string"
    ? registered.value.workspace.workspaceId.trim()
    : "";
  const workspacePath = typeof registered.value.workspace?.path === "string"
    ? registered.value.workspace.path.trim()
    : "";
  if (!workspaceId || !workspacePath || !sameDshWorkspace(workspacePath, cwd)) {
    throw new Error(`DSH workspace registration returned an invalid workspace for requested path: ${workspacePath || "unknown"} != ${cwd}`);
  }
  const payload: Record<string, string> = { workspaceId };
  if (params.agentPreset?.trim()) payload.agentPreset = params.agentPreset.trim();
  if (reservedId) payload.sessionId = reservedId;
  const created = await dshRpc<{ sessionId?: string }>(baseUrl, "session/create", { request: payload }, assertAuthorized, signal);
  if (!created.ok) {
    throw new Error(`DSH session creation failed: ${created.error.message || created.error.code || "unknown error"}`);
  }
  const sessionId = typeof created.value.sessionId === "string" ? created.value.sessionId.trim() : "";
  if (!isDshSessionId(sessionId) || (reservedId && sessionId !== reservedId)) {
    throw new Error("DSH session creation returned a different or invalid sessionId.");
  }
  return sessionId;
}

function uniquelyLatestDshSession(matches: DshSessionSummary[]): DshSessionSummary | null {
  if (matches.length === 0) return null;
  const latestTime = Math.max(...matches.map((item) => (Date.parse(item.updatedAt ?? "") || 0)));
  const latest = matches.filter((item) => (Date.parse(item.updatedAt ?? "") || 0) === latestTime);
  return latest.length === 1 ? latest[0]! : null;
}

async function createDshSessionIdempotently(params: {
  title: string;
  cwd: string;
  baseUrl: string;
  agentPreset?: string;
}, replacementForSessionId = ""): Promise<DshSessionSummary> {
  const key = JSON.stringify([
    normalizedDshBaseUrl(params.baseUrl),
    canonicalDshWorkspace(params.cwd),
    params.title.trim(),
    params.agentPreset?.trim() || "",
    replacementForSessionId
  ]);
  const existing = dshCreations.get(key);
  if (existing && (existing.settledAt === undefined || Date.now() - existing.settledAt <= recentDshCreationTtlMs)) {
    return existing.promise;
  }
  if (existing) dshCreations.delete(key);
  const entry = { promise: createDshSession(params), settledAt: undefined as number | undefined };
  dshCreations.set(key, entry);
  entry.promise.then(
    () => { entry.settledAt = Date.now(); },
    () => { if (dshCreations.get(key) === entry) dshCreations.delete(key); }
  );
  return entry.promise;
}

export async function resolveDshSession(params: {
  sessionId?: string;
  title: string;
  cwd: string;
  createIfMissing: boolean;
  replaceMissingBinding?: boolean;
  baseUrl?: string;
  agentPreset?: string;
}): Promise<DshSessionResolution> {
  const title = params.title.trim();
  const cwd = params.cwd.trim();
  if (!title) throw new Error("DSH session title is required.");
  if (!cwd) throw new Error("DSH session workspace is required.");
  const sessionId = params.sessionId?.trim() || "";
  const original = normalizedDshBaseUrl(params.baseUrl);
  const baseUrl = isDshSessionId(sessionId) ? movedDshOwner(original) ?? original : original;
  if (isDshSessionId(sessionId)) {
    const row = await findDshSessionRow(baseUrl, sessionId);
    const exact = row && dshSessionSummary(row);
    if (baseUrl !== original && (!exact || exact.archived || row?.origin === "subagent")) return { kind: "missing" };
    if (exact && !exact.archived) {
      if (!exact.cwd || !sameDshWorkspace(exact.cwd, cwd)) {
        return { kind: "workspace-mismatch", thread: exact };
      }
      await ensureDshSessionPreset(baseUrl, exact, params.agentPreset);
      return { kind: "id", thread: exact };
    }
    if (exact?.archived || params.replaceMissingBinding) {
      if (!params.createIfMissing) return { kind: "missing" };
      return {
        kind: "created",
        thread: await createDshSessionIdempotently({ title, cwd, baseUrl, agentPreset: params.agentPreset }, sessionId)
      };
    }
  }
  const rows = await readDshSessionCatalog(baseUrl);
  const matches = rows
    .filter((item) => !item.archived && item.title === title)
    .filter((item) => item.cwd && sameDshWorkspace(item.cwd, cwd));
  if (matches.length > 1) {
    const latest = uniquelyLatestDshSession(matches);
    if (!latest) return { kind: "ambiguous", candidates: matches };
    await ensureDshSessionPreset(baseUrl, latest, params.agentPreset);
    return { kind: "name", thread: latest };
  }
  if (matches[0]) {
    await ensureDshSessionPreset(baseUrl, matches[0], params.agentPreset);
    return { kind: "name", thread: matches[0] };
  }
  if (!params.createIfMissing) return { kind: "missing" };
  return {
    kind: "created",
    thread: await createDshSessionIdempotently({ title, cwd, baseUrl, agentPreset: params.agentPreset })
  };
}

export class DshSessionNotFoundError extends Error {
  constructor(sessionId: string) {
    super(`DSH session was not found: ${sessionId}`);
    this.name = "DshSessionNotFoundError";
  }
}

/**
 * Read one DSH session through the apiproxy. The result shape mirrors
 * Codex thread reads so existing consumers (agentThreads read, thread
 * summaries, agent-to-agent source verification) work unchanged.
 */
export async function readDshSession(
  sessionId: string,
  baseUrl?: string,
  assertAuthorized?: () => void | Promise<void>,
  signal?: AbortSignal
): Promise<DshSessionSummary> {
  const original = normalizedDshBaseUrl(baseUrl);
  return readDshSessionAt(sessionId, movedDshOwner(original) ?? original, assertAuthorized, signal);
}

async function readDshSessionAt(sessionId: string, baseUrl: string, assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal) {
  const item = await findDshSessionRow(baseUrl, sessionId, assertAuthorized, signal);
  const summary = item ? dshSessionSummary(item) : null;
  if (!summary) throw new DshSessionNotFoundError(sessionId);
  return { ...summary, cwd: typeof item!.cwd === "string" && item!.cwd.trim() ? item!.cwd : undefined };
}

export type DshBindingInspection = {
  status: "ready" | "archived" | "missing" | "workspace_mismatch";
  baseUrl: string;
  sessionId: string;
  workspace?: string;
};

/** Only a successful reply from the exact owner can establish absence. */
export async function inspectDshBinding(
  baseUrl: string,
  sessionId: string,
  workspace: string,
  assertAuthorized?: () => void | Promise<void>,
  signal?: AbortSignal
): Promise<DshBindingInspection> {
  if (!isDshSessionId(sessionId) || !workspace.trim()) throw new Error("The original DSH session ID and workspace are required.");
  const row = await findDshSessionRow(baseUrl, sessionId, assertAuthorized, signal);
  if (!row) return { status: "missing", baseUrl, sessionId };
  if (row.origin === "subagent") throw new Error("DSH subagent sessions are recovered through their original parent session.");
  const status = !sameDshWorkspace(row.cwd, workspace) ? "workspace_mismatch" : row.archived === true ? "archived" : "ready";
  return { status, baseUrl, sessionId, workspace: row.cwd };
}

/** Verify a port change before any mutation. Keep the resulting origin for the entire operation. */
export async function resolveBoundDshAddress(
  sessionId: string, baseUrl?: string, workspace?: string,
  assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal
): Promise<string> {
  await assertAuthorized?.();
  signal?.throwIfAborted();
  const original = normalizedDshBaseUrl(baseUrl);
  const candidate = movedDshOwner(original);
  if (!candidate) return original;
  if (workspace === undefined) {
    await readDshSessionAt(sessionId, candidate, assertAuthorized, signal);
  } else {
    const binding = await inspectDshBinding(candidate, sessionId, workspace, assertAuthorized, signal);
    if (binding.status !== "ready") throw new Error(`The current DSH owner could not verify the original session and workspace (${binding.status}).`);
  }
  await assertAuthorized?.();
  signal?.throwIfAborted();
  return candidate;
}

/** Remote tasks carry a native session ID but no workspace. Require an active primary session at the new port. */
export async function sendMovedDshTask(baseUrl: string, sessionId: string, prompt: string,
  assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal) {
  const row = await findDshSessionRow(baseUrl, sessionId, assertAuthorized, signal);
  if (!row?.cwd?.trim() || row.archived || row.origin === "subagent") throw new Error("The original DSH session is unavailable.");
  await sendDshSessionMessageAt(baseUrl, { sessionId, prompt, cwd: row.cwd, assertAuthorized, signal });
}

/** URL understood by DSH Web to select one exact session without sending it a prompt. */
export function dshSessionFocusUrl(sessionId: string, baseUrl?: string): string {
  const id = sessionId.trim();
  if (!isDshSessionId(id)) throw new Error(`Invalid DSH session id: ${sessionId}`);
  const url = new URL(normalizedDshBaseUrl(baseUrl));
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`DSH session focus requires an HTTP(S) base URL: ${baseUrl}`);
  }
  url.searchParams.set("rabiSessionId", id);
  return url.toString();
}

/** Open the DSH Web owner with an exact session-selection request. */
export async function openDshSession(sessionId: string, baseUrl?: string): Promise<void> {
  const target = dshSessionFocusUrl(sessionId, await resolveBoundDshAddress(sessionId, baseUrl));
  const command = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [target], { detached: true, windowsHide: true, stdio: "ignore" });
  child.unref();
}

function imageContentPart(imagePath: string): { type: "image"; mediaType: string; data: string; name: string } {
  const stat = fs.statSync(imagePath, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`DSH delivery image does not exist: ${imagePath}`);
  if (stat.size > DSH_IMAGE_MAX_BYTES) {
    throw new Error(`DSH delivery image exceeds 5 MiB: ${imagePath}`);
  }
  const ext = path.extname(imagePath).toLowerCase();
  const mediaType = ext === ".png" ? "image/png"
    : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg"
      : ext === ".gif" ? "image/gif"
        : ext === ".webp" ? "image/webp"
          : ext === ".bmp" ? "image/bmp"
            : undefined;
  if (!mediaType) throw new Error(`Unsupported DSH delivery image type: ${imagePath}`);
  return {
    type: "image",
    mediaType,
    data: fs.readFileSync(imagePath).toString("base64"),
    name: path.basename(imagePath)
  };
}

export type DshSessionDelivery = {
  threadId: string;
  action: "started";
  openedThread: false;
  transport: "http";
  warning?: string;
};

/**
 * Deliver one prompt into a live DSH session through `session.prompt`
 * (mode=queue: the host appends a user message and the agent loop picks it up).
 *
 * Image handling: images are first attached as image content parts. When the
 * session's model rejects image input (e.g. DeepSeek V4 Flash is text-only),
 * the delivery degrades to a text part carrying the local image paths plus an
 * explicit instruction to inspect them with the `analyze_image` tool — the
 * DSH session runs on the same machine and can read those files.
 */
export async function sendDshSessionMessage(params: {
  assertAuthorized?: () => void | Promise<void>;
  signal?: AbortSignal;
  sessionId: string;
  prompt: string;
  cwd: string;
  baseUrl?: string;
  agentPreset?: string;
  imagePaths?: string[];
  modelSelection?: DshModelSelection;
  /** Automatic plan advancement queues behind a turn that starts after its idle check. */
  mode?: "queue" | "steer";
  /** Reuse across retries of the same delivery; persisted by the owner on the user message. */
  requestId?: string;
}): Promise<DshSessionDelivery> {
  const baseUrl = await resolveBoundDshAddress(params.sessionId, params.baseUrl, params.cwd, params.assertAuthorized, params.signal);
  return sendDshSessionMessageAt(baseUrl, params);
}

export async function sendDshSessionMessageAt(baseUrl: string, params: Parameters<typeof sendDshSessionMessage>[0]): Promise<DshSessionDelivery> {
  await params.assertAuthorized?.();
  if (params.agentPreset?.trim()) {
    const session = await readDshSessionAt(params.sessionId, baseUrl, params.assertAuthorized, params.signal);
    await ensureDshSessionPreset(baseUrl, session, params.agentPreset, params.assertAuthorized, params.signal);
  }
  await applyDshSessionModel(baseUrl, params.sessionId, params.modelSelection, params.assertAuthorized, params.signal);
  const imagePaths = params.imagePaths || [];
  const content: Array<{ type: "text"; text: string } | { type: "image"; mediaType: string; data: string; name: string }> = [
    { type: "text", text: params.prompt }
  ];
  for (const imagePath of imagePaths) {
    content.push(imageContentPart(imagePath));
  }
  const requestId = params.requestId ?? randomUUID();
  const result = await dshRpc<{ accepted?: boolean }>(baseUrl, "session/prompt", { request: {
    requestId,
    sessionId: params.sessionId,
    // Steer, not queue: DSH injects the message at the running turn's nearest
    // step boundary and opens a turn itself when the session is idle, so a
    // delivery never waits for the current turn to finish. This matches the
    // Codex desktop path, which steers first and only starts a turn when the
    // target has no active turn.
    mode: params.mode ?? "steer",
    content
  } }, params.assertAuthorized, params.signal);
  if (result.ok && result.value?.accepted !== true) throw new Error("DSH session delivery returned no acceptance receipt.");
  if (result.ok) {
    return {
      threadId: params.sessionId,
      action: "started",
      openedThread: false,
      transport: "http"
    };
  }
  const rejection = `${result.error.message || result.error.code || ""}`;
  if (imagePaths.length > 0 && /image input|image.*not support|not support.*image|image.*unsupported|unsupported.*image/i.test(rejection)) {
    const degraded = buildImagePathDegradedPrompt(params.prompt, imagePaths);
    const retried = await dshRpc<{ accepted?: boolean }>(baseUrl, "session/prompt", { request: {
      requestId,
      sessionId: params.sessionId,
      mode: params.mode ?? "steer",
      content: [{ type: "text", text: degraded }]
    } }, params.assertAuthorized, params.signal);
    if (retried.ok && retried.value?.accepted !== true) throw new Error("DSH session delivery returned no acceptance receipt.");
    if (retried.ok) {
      return {
        threadId: params.sessionId,
        action: "started",
        openedThread: false,
        transport: "http",
        warning: `DSH 会话模型不支持图片输入，已降级为文本投递并附 ${imagePaths.length} 张图片的本地路径（可用 analyze_image 查看）。`
      };
    }
    throw new Error(
      `DSH session delivery rejected: ${retried.error.message || retried.error.code || "unknown error"}`
    );
  }
  throw new Error(`DSH session delivery rejected: ${rejection}`);
}

function buildImagePathDegradedPrompt(prompt: string, imagePaths: string[]): string {
  const lines = imagePaths.map((imagePath, index) => `${index + 1}. ${imagePath}`);
  return [
    prompt,
    "",
    `[图片附件（共 ${imagePaths.length} 张）]`,
    "本会话模型不支持图片输入，图片未随消息上传；图片位于本机，请按需使用 analyze_image 工具（或直接读取文件）查看后再判断。",
    ...lines
  ].join("\n");
}

/**
 * Deliver a plain message to the route's bound DSH primary session. Used by
 * the agent-adapter fallback path (`createAgentAdapter("dsh").deliver`).
 */
export async function notifyDshSession(message: string, imagePaths: string[] = [], configuration?: Record<string, unknown>): Promise<{ sessionId: string }> {
  const binding = configuration ? parseDshPrimaryBinding(configuration) : readDshPrimaryBinding();
  if (!binding) throw new Error("The configured route has no DSH primary binding.");
  await sendDshSessionMessage({
    sessionId: binding.sessionId,
    prompt: message,
    cwd: binding.cwd,
    baseUrl: binding.baseUrl,
    agentPreset: binding.agentPreset,
    imagePaths,
    modelSelection: binding.modelSelection
  });
  return { sessionId: binding.sessionId };
}

export type DshBotCatalog = { dshBaseUrl?: string; schemaVersion: 1; botScopeId: string; runtimeId: string; bots: Array<{ botId: string; botName: string; roleId?: string; workspace?: string }> };
export type DshBotReceipt = { schemaVersion: 1; state: "accepted" | "not_found" | "uncertain" | "conflict"; botScopeId: string; botId: string; deliveryId: string; sessionId?: string; requestId?: string };

/** DSBot owns its stable identity and current conversation; this transport never prompts an ordinary Session. */
export async function requestDshBotAutomation(
  endpoint: "rabi-automation-catalog" | "rabi-automation-deliver" | "rabi-automation-reconcile",
  payload: { schemaVersion: 1; botScopeId?: string; botId?: string; deliveryId?: string; message?: string; scheduledAt?: string },
  options: { baseUrl?: string; assertAuthorized?: () => void | Promise<void>; signal?: AbortSignal; fetch?: typeof dshAuthenticatedFetch } = {}
): Promise<DshBotCatalog | DshBotReceipt> {
  try {
    const assert = options.assertAuthorized;
    await assert?.();
    const dshBaseUrl = normalizeDsBotConnectionOrigin(resolveDshBaseUrl(options.baseUrl));
    const response = await (options.fetch ?? dshAuthenticatedFetch)(dshBaseUrl, "bot", JSON.stringify({ endpoint, payload }), assert, options.signal);
    await assert?.();
    if (response.status === 404) throw Object.assign(new Error("The selected DSH does not expose DSBot automation. Update its DSBot plugin."), { code: "DS_BOT_UNSUPPORTED" });
    if (!response.ok) throw new Error(`DSBot native transport returned HTTP ${response.status}; reconcile the original delivery before retrying.`);
    const raw = await response.json() as { ok?: boolean; value?: unknown; error?: { code?: string; message?: string } };
    await assert?.();
    if (raw.ok !== true) throw Object.assign(new Error(raw.error?.message || "DSBot native operation was not confirmed."), { code: raw.error?.code || "DS_BOT_UNCONFIRMED" });
    const value = raw.value as DshBotCatalog & DshBotReceipt;
    const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim()) && value.length <= 4096 && !/[\0\r\n]/.test(value);
    if (!value || value.schemaVersion !== 1 || !text(value.botScopeId)) throw new Error("DSBot returned an invalid owner identity.");
    if (endpoint === "rabi-automation-catalog") {
      if (!text(value.runtimeId) || !Array.isArray(value.bots) || value.bots.some(bot => !text(bot?.botId) || !text(bot?.botName)) || new Set(value.bots.map(bot => bot.botId)).size !== value.bots.length) throw new Error("DSBot returned an invalid catalog.");
      return { ...value, dshBaseUrl };
    }
    if (value.botScopeId !== payload.botScopeId || value.botId !== payload.botId || value.deliveryId !== payload.deliveryId
      || !["accepted", "not_found", "uncertain", "conflict"].includes(value.state)) throw new Error("DSBot receipt does not match the original destination and delivery.");
    if (value.state === "accepted" && (!text(value.sessionId) || value.requestId !== payload.deliveryId)) throw new Error("DSBot returned no native admission receipt.");
    return value;
  } catch (error) {
    if (endpoint !== "rabi-automation-catalog" && error && typeof error === "object") Object.assign(error, { uncertain: true });
    throw error;
  }
}
