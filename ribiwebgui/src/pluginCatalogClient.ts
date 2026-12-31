import { isPluginCapabilityReference } from "../../src/plugin-kernel/capabilityReference.js";
import { parseRetryAfter } from "./planCatalogRetry";
import { getTimeoutMs } from "./timeoutSettingsClient";

export type WebPluginCatalogRevision = Readonly<{
  plugins: number;
  contributions: number;
}>;

export type WebPluginHost = "manager" | "gateway" | "web" | "desktop" | "worker";

export type WebPluginCatalogPlugin = Readonly<{
  instanceId: string;
  pluginId: string;
  status: "waiting_dependency" | "initializing" | "activating" | "active" | "failed" | "inactive";
  manifest: Readonly<{
    id: string;
    version?: string;
    hosts: readonly WebPluginHost[];
    capabilities: readonly string[];
  }>;
}>;

export type WebPluginCatalog = Readonly<{
  schemaVersion: 2;
  generation: string;
  host: "web";
  revision: WebPluginCatalogRevision;
  plugins: readonly WebPluginCatalogPlugin[];
  contributions: readonly unknown[];
  partial?: boolean;
  diagnostics?: readonly unknown[];
}>;

/** Only an actual HTTP authentication response invalidates an existing display snapshot. */
export class WebPluginCatalogRequestError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = "WebPluginCatalogRequestError";
  }

  get denied(): boolean { return this.status === 401 || this.status === 403; }

  get temporary(): boolean {
    return [0, 408, 429, 500, 502, 503, 504].includes(this.status);
  }
}

type JsonRecord = Record<string, unknown>;

const pluginStatuses = new Set<WebPluginCatalogPlugin["status"]>([
  "waiting_dependency",
  "initializing",
  "activating",
  "active",
  "failed",
  "inactive"
]);
const pluginHosts = new Set<WebPluginHost>(["manager", "gateway", "web", "desktop", "worker"]);

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonNegativeInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`Plugin catalog ${field} is invalid.`);
  }
  return value as number;
}

function controlledSymbol(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`Plugin catalog ${field} is invalid.`);
  const normalized = value.trim();
  if (!normalized || normalized !== value || normalized.length > 160 || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(normalized)) {
    throw new Error(`Plugin catalog ${field} is invalid.`);
  }
  return normalized;
}

function parseSymbols(value: unknown, field: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Plugin catalog ${field} is invalid.`);
  const symbols = value.map((entry, index) => controlledSymbol(entry, `${field}[${index}]`));
  if (new Set(symbols).size !== symbols.length) throw new Error(`Plugin catalog ${field} is invalid.`);
  return symbols;
}

function parseCapabilities(value: unknown, field: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Plugin catalog ${field} is invalid.`);
  const capabilities = value.map((entry, index) => {
    if (typeof entry !== "string") throw new Error(`Plugin catalog ${field}[${index}] is invalid.`);
    const normalized = entry.trim();
    if (
      normalized !== entry
      || !isPluginCapabilityReference(normalized)
    ) {
      throw new Error(`Plugin catalog ${field}[${index}] is invalid.`);
    }
    return normalized;
  });
  if (new Set(capabilities).size !== capabilities.length) throw new Error(`Plugin catalog ${field} is invalid.`);
  return capabilities;
}

function parseHosts(value: unknown, field: string): readonly WebPluginHost[] {
  const hosts = parseSymbols(value, field);
  if (!hosts.length || hosts.some(host => !pluginHosts.has(host as WebPluginHost))) {
    throw new Error(`Plugin catalog ${field} is invalid.`);
  }
  return hosts as WebPluginHost[];
}

function parsePlugin(value: unknown, index: number): WebPluginCatalogPlugin {
  if (!isRecord(value) || !isRecord(value.manifest)) {
    throw new Error(`Plugin catalog plugin[${index}] is invalid.`);
  }
  const status = value.status;
  if (typeof status !== "string" || !pluginStatuses.has(status as WebPluginCatalogPlugin["status"])) {
    throw new Error(`Plugin catalog plugin[${index}] status is invalid.`);
  }
  return {
    instanceId: controlledSymbol(value.instanceId, `plugin[${index}] instanceId`),
    pluginId: controlledSymbol(value.pluginId, `plugin[${index}] pluginId`),
    status: status as WebPluginCatalogPlugin["status"],
    manifest: {
      id: controlledSymbol(value.manifest.id, `plugin[${index}] manifest.id`),
      ...(typeof value.manifest.version === "string" ? { version: value.manifest.version } : {}),
      hosts: parseHosts(value.manifest.hosts, `plugin[${index}] manifest.hosts`),
      capabilities: parseCapabilities(value.manifest.capabilities, `plugin[${index}] manifest.capabilities`)
    }
  };
}

function responseMessage(value: unknown): string {
  if (!isRecord(value) || typeof value.message !== "string" || !value.message.trim()) return "";
  return value.message.trim();
}

export function parseWebPluginCatalogResponse(value: unknown): WebPluginCatalog {
  if (!isRecord(value) || value.code !== 0 || !isRecord(value.data)) {
    throw new Error(responseMessage(value) || "Plugin catalog response is invalid.");
  }

  const data = value.data;
  if (data.schemaVersion !== 2 || data.host !== "web") {
    throw new Error("Plugin catalog schema or host is unsupported.");
  }
  if (!isRecord(data.revision) || !Array.isArray(data.plugins) || !Array.isArray(data.contributions)) {
    throw new Error("Plugin catalog payload is incomplete.");
  }

  const plugins: WebPluginCatalogPlugin[] = [];
  const diagnostics: unknown[] = Array.isArray(data.diagnostics) ? [...data.diagnostics] : [];
  for (let index = 0; index < data.plugins.length; index++) {
    try { plugins.push(parsePlugin(data.plugins[index], index)); }
    catch {
      diagnostics.push({ code: "PLUGIN_CATALOG_ITEM_INVALID", index,
        message: "This plugin catalog entry could not be displayed; other entries remain available." });
    }
  }
  return {
    schemaVersion: 2,
    generation: data.generation === undefined ? "" : controlledSymbol(data.generation, "generation"),
    host: "web",
    revision: {
      plugins: nonNegativeInteger(data.revision.plugins, "plugin revision"),
      contributions: nonNegativeInteger(data.revision.contributions, "contribution revision")
    },
    plugins,
    contributions: [...data.contributions],
    ...(data.partial === true || diagnostics.length ? { partial: true, diagnostics } : {})
  };
}

/** Classify transport failures at the read boundary. A rejected payload or a cancelled owner is final. */
export async function readWebPluginJson(url: string, init: RequestInit): Promise<unknown> {
  const deadline = AbortSignal.timeout(getTimeoutMs("webgui.plugins.read", 15000));
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  let response: Response | undefined;
  try {
    response = await fetch(url, { ...init, signal });
    if (!response.ok) {
      // Authentication is settled at the headers. A stalled error page cannot retain access.
      if (response.status === 401 || response.status === 403) {
        void response.body?.cancel().catch(() => {});
        throw new WebPluginCatalogRequestError(response.status, `Plugin catalog request failed: HTTP ${response.status}`);
      }
      const delay = parseRetryAfter(response.headers?.get("retry-after") ?? null);
      const body: unknown = await response.json().catch(() => undefined);
      throw new WebPluginCatalogRequestError(response.status,
        responseMessage(body) || `Plugin catalog request failed: HTTP ${response.status}`, delay);
    }
    return await response.json();
  } catch (error) {
    if (error instanceof WebPluginCatalogRequestError || init.signal?.aborted) throw error;
    if (deadline.aborted || error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")) {
      throw new WebPluginCatalogRequestError(0, "Plugin catalog connection interrupted.");
    }
    if (response) throw new WebPluginCatalogRequestError(response.status, "Invalid plugin catalog response.");
    throw error;
  }
}

async function readWebPluginCatalog(signal?: AbortSignal): Promise<WebPluginCatalog> {
  const body = await readWebPluginJson("/api/plugins/catalog?host=web", {
    method: "GET", cache: "no-store", signal, headers: { accept: "application/json" }
  });
  return parseWebPluginCatalogResponse(body);
}

export const pluginCatalogClient = {
  readWeb: readWebPluginCatalog,
  // A held page can release its lease after the main catalog refresh has finished.
  onDeferredAccessDenied: undefined as ((failure: WebPluginCatalogRequestError) => void) | undefined
};
