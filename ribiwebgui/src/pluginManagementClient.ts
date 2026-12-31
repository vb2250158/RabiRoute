import { getTimeoutMs } from "./timeoutSettingsClient";

export type ManagedPlugin = Readonly<{
  instanceId: string;
  pluginId: string;
  enabled: boolean;
  installed: boolean;
  initialization?: Readonly<{ state: "initializing"; identity: Readonly<{ version: string; activationId?: string }> }>;
  retiringActivations?: readonly Readonly<{ identity: Readonly<{ activationId: string; version: string }>; status: string }>[];
  runningVersion?: string;
  status: string;
  manifest: Readonly<{
    id: string;
    version: string;
    hosts: readonly string[];
    capabilities: readonly string[];
    name?: string;
    displayName?: string;
    description?: string;
    icon?: string;
  }>;
  missingCapabilities: readonly string[];
  error?: unknown;
}>;

export type RemovedPluginInstance = Readonly<{ instanceId: string; pluginId: string; version: string }>;

export type PluginManagementCatalog = Readonly<{
  revision: string;
  generation: string;
  plugins: readonly ManagedPlugin[];
  removedInstances: readonly RemovedPluginInstance[];
}>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** A malformed optional entry must not hide the other installed plugins. */
export function parsePluginManagementCatalog(value: unknown): PluginManagementCatalog {
  if (!record(value) || value.code !== 0 || !record(value.data) || value.data.schemaVersion !== 2 || !Array.isArray(value.data.plugins)) {
    throw new Error(record(value) && typeof value.message === "string" ? value.message : "Plugin catalog response is invalid.");
  }
  return {
    revision: "",
    removedInstances: [],
    generation: typeof value.data.generation === "string" ? value.data.generation : "",
    plugins: value.data.plugins.flatMap((item): ManagedPlugin[] => {
      if (!record(item) || typeof item.instanceId !== "string" || !item.instanceId || typeof item.pluginId !== "string"
        || !record(item.manifest) || typeof item.manifest.id !== "string" || typeof item.status !== "string") return [];
      return [{
        instanceId: item.instanceId, pluginId: item.pluginId, enabled: item.status !== "inactive", installed: true, status: item.status,
        ...(item.status === "active" && typeof item.manifest.version === "string" ? { runningVersion: item.manifest.version } : {}),
        manifest: {
          id: item.manifest.id, version: typeof item.manifest.version === "string" ? item.manifest.version : "",
          hosts: strings(item.manifest.hosts), capabilities: strings(item.manifest.capabilities),
          ...(typeof item.manifest.name === "string" ? { name: item.manifest.name } : {}),
          ...(typeof item.manifest.displayName === "string" ? { displayName: item.manifest.displayName } : {}),
          ...(typeof item.manifest.description === "string" ? { description: item.manifest.description } : {}),
          ...(typeof item.manifest.icon === "string" && /^mdi-[a-z0-9-]+$/.test(item.manifest.icon) ? { icon: item.manifest.icon } : {})
        },
        missingCapabilities: strings(item.missingCapabilities), ...(item.error ? { error: item.error } : {})
      }];
    })
  };
}

async function request(path: string, init: RequestInit = {}): Promise<unknown> {
  const deadline = AbortSignal.timeout(init.method && !["GET", "HEAD"].includes(init.method) ? getTimeoutMs("webgui.plugins.update", 45000) : getTimeoutMs("webgui.plugins.read", 15000));
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  const response = await fetch(path, { ...init, signal, headers: { accept: "application/json", ...init.headers } });
  // A proxy may send an empty body or HTML for a denied request. Preserve its status.
  const body: unknown = response.ok ? await response.json() : await response.json().catch(() => undefined);
  if (!response.ok) {
    throw Object.assign(new Error(record(body) && typeof body.message === "string" ? body.message : `HTTP ${response.status}`), { status: response.status });
  }
  return body;
}

export function parsePluginInstances(value: unknown, catalog?: PluginManagementCatalog): PluginManagementCatalog {
  if (!record(value) || value.code !== 0 || !record(value.data) || typeof value.data.revision !== "string" || !Array.isArray(value.data.instances)) {
    throw new Error(record(value) && typeof value.message === "string" ? value.message : "Plugin instances response is invalid.");
  }
  const native = new Map(catalog?.plugins.map(plugin => [plugin.instanceId, plugin]));
  return {
    revision: value.data.revision, generation: catalog?.generation || "",
    removedInstances: Array.isArray(value.data.removedInstances) ? value.data.removedInstances.flatMap((item): RemovedPluginInstance[] => {
      if (!record(item) || typeof item.instanceId !== "string" || !item.instanceId || typeof item.pluginId !== "string" || typeof item.version !== "string") return [];
      return [{ instanceId: item.instanceId, pluginId: item.pluginId, version: item.version }];
    }) : [],
    plugins: value.data.instances.flatMap((item): ManagedPlugin[] => {
      if (!record(item) || typeof item.instanceId !== "string" || !item.instanceId || typeof item.pluginId !== "string" || typeof item.enabled !== "boolean") return [];
      const existing = native.get(item.instanceId);
      const manifest = record(item.manifest) ? item.manifest : {};
      return [{
        instanceId: item.instanceId, pluginId: item.pluginId, enabled: item.enabled, installed: item.installed !== false,
        ...(typeof item.runningVersion === "string" ? { runningVersion: item.runningVersion } : {}),
        ...(record(item.initialization) && item.initialization.state === "initializing" && record(item.initialization.identity)
          && typeof item.initialization.identity.version === "string" ? { initialization: { state: "initializing" as const, identity: {
            version: item.initialization.identity.version,
            ...(typeof item.initialization.identity.activationId === "string" ? { activationId: item.initialization.identity.activationId } : {})
          } } } : {}),
        ...(Array.isArray(item.retiringActivations) ? { retiringActivations: item.retiringActivations.flatMap(row => {
          if (!record(row) || !record(row.identity) || typeof row.identity.activationId !== "string" || typeof row.status !== "string") return [];
          return [{ identity: { activationId: row.identity.activationId, version: typeof row.identity.version === "string" ? row.identity.version : "" }, status: row.status }];
        }) } : {}),
        status: typeof item.status === "string" ? item.status : existing?.status || (!item.enabled ? "disabled" : "inactive"),
        manifest: {
          id: item.pluginId, version: typeof item.version === "string" ? item.version : existing?.manifest.version || "",
          hosts: Array.isArray(manifest.hosts) ? strings(manifest.hosts) : record(manifest.entries) ? Object.keys(manifest.entries) : existing?.manifest.hosts || [],
          capabilities: Array.isArray(manifest.capabilities) ? strings(manifest.capabilities) : Array.isArray(manifest.provides) ? strings(manifest.provides) : existing?.manifest.capabilities || [],
          ...(typeof manifest.name === "string" ? { name: manifest.name } : existing?.manifest.name ? { name: existing.manifest.name } : {}),
          ...(typeof manifest.displayName === "string" ? { displayName: manifest.displayName } : existing?.manifest.displayName ? { displayName: existing.manifest.displayName } : {}),
          ...(typeof manifest.description === "string" ? { description: manifest.description } : existing?.manifest.description ? { description: existing.manifest.description } : {}),
          ...(typeof manifest.icon === "string" && /^mdi-[a-z0-9-]+$/.test(manifest.icon) ? { icon: manifest.icon } : existing?.manifest.icon ? { icon: existing.manifest.icon } : {})
        },
        missingCapabilities: strings(item.missingCapabilities), ...(item.error ? { error: item.error } : {})
      }];
    })
  };
}

export async function readPluginManagementCatalog(signal?: AbortSignal, presentation: "full" | "inline" = "full"): Promise<PluginManagementCatalog> {
  const instanceRead = request("/api/plugins/instances", { signal });
  // The management list already carries status, revision and the configured manifest.
  if (presentation === "inline") return parsePluginInstances(await instanceRead);
  const [instances, catalog] = await Promise.allSettled([
    instanceRead, request("/api/plugins/catalog", { signal }).then(parsePluginManagementCatalog)
  ]);
  if (instances.status === "rejected") throw instances.reason;
  return parsePluginInstances(instances.value, catalog.status === "fulfilled" ? catalog.value : undefined);
}

export async function updateManagedPlugin(instanceId: string, expectedRevision: string, change: boolean | { version: string }): Promise<PluginManagementCatalog> {
  return parsePluginInstances(await request(`/api/plugins/instances/${encodeURIComponent(instanceId)}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision, ...(typeof change === "boolean" ? { enabled: change } : change) })
  }));
}

export function pluginDisplayName(plugin: ManagedPlugin): string {
  return plugin.manifest.displayName || plugin.manifest.name || plugin.pluginId;
}

export function filterManagedPlugins(plugins: readonly ManagedPlugin[], query: string, status = "all"): ManagedPlugin[] {
  const term = query.trim().toLocaleLowerCase();
  return plugins.filter(plugin => (status === "all" || (status === "disabled" ? !plugin.enabled : plugin.status === status))
    && (!term || [pluginDisplayName(plugin), plugin.pluginId, plugin.instanceId, plugin.manifest.description || "", ...plugin.manifest.capabilities]
      .some(value => value.toLocaleLowerCase().includes(term))));
}

export type AvailablePluginPackage = Readonly<{
  pluginId: string; version: string; source: string; instanceIds: readonly string[];
  manifest: Readonly<{ displayName?: string; description?: string; icon?: string; hosts: readonly string[] }>;
}>;
export function parseAvailablePluginPackages(value: unknown): readonly AvailablePluginPackage[] {
  if (!record(value) || value.code !== 0 || !record(value.data) || !Array.isArray(value.data.packages)) {
    throw new Error(record(value) && typeof value.message === "string" ? value.message : "Available plugin packages are unavailable.");
  }
  return value.data.packages.flatMap((item): AvailablePluginPackage[] => {
    if (!record(item) || typeof item.pluginId !== "string" || typeof item.version !== "string" || !record(item.manifest)) return [];
    const manifest = item.manifest;
    return [{ pluginId: item.pluginId, version: item.version, source: typeof item.source === "string" ? item.source : "local",
      instanceIds: strings(item.instanceIds), manifest: {
        ...(typeof manifest.displayName === "string" ? { displayName: manifest.displayName } : {}),
        ...(typeof manifest.description === "string" ? { description: manifest.description } : {}),
        ...(typeof manifest.icon === "string" && /^mdi-[a-z0-9-]+$/.test(manifest.icon) ? { icon: manifest.icon } : {}),
        hosts: Array.isArray(manifest.hosts) ? strings(manifest.hosts) : record(manifest.entries) ? Object.keys(manifest.entries) : []
      } }];
  });
}
export async function readAvailablePluginPackages(signal?: AbortSignal): Promise<readonly AvailablePluginPackage[]> {
  return parseAvailablePluginPackages(await request("/api/plugins/packages", { signal }));
}
export async function importPluginPackage(sourceDirectory: string): Promise<readonly AvailablePluginPackage[]> {
  return parseAvailablePluginPackages(await request("/api/plugins/packages", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sourceDirectory })
  }));
}
/** A plugin archive read from a URL, before the user confirms installation. */
/** One plugin found inside a downloaded archive. */
export type InspectedPluginPackage = Readonly<{
  id: string;
  version: string;
  manifest: Readonly<{ name?: string; displayName?: string; description?: string; icon?: string; capabilities?: readonly string[] }>;
  packagePath: string;
  runnable: boolean;
  missingEntries: readonly string[];
}>;
export type RemoteArchiveInspection = Readonly<{
  archiveSha256: string;
  archiveBytes: number;
  sourceUrl: string;
  packages: readonly InspectedPluginPackage[];
}>;
export function pluginManifestSummary(manifest: unknown): InspectedPluginPackage["manifest"] {
  const source = record(manifest) ? manifest : {};
  return {
    ...(typeof source.name === "string" ? { name: source.name } : {}),
    ...(typeof source.displayName === "string" ? { displayName: source.displayName } : {}),
    ...(typeof source.description === "string" ? { description: source.description } : {}),
    ...(typeof source.icon === "string" && /^mdi-[a-z0-9-]+$/.test(source.icon) ? { icon: source.icon } : {}),
    ...(Array.isArray(source.capabilities) ? { capabilities: strings(source.capabilities) } : {})
  };
}
export async function inspectPluginPackageUrl(url: string, subdirectory?: string): Promise<RemoteArchiveInspection> {
  const payload: Record<string, string> = { url };
  if (subdirectory?.trim()) payload.subdirectory = subdirectory.trim();
  const value = await request("/api/plugins/packages/inspect", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
  });
  if (!record(value) || value.code !== 0 || !record(value.data)) {
    throw new Error(record(value) && typeof value.message === "string" ? value.message : "Plugin package preview failed.");
  }
  const data = value.data;
  if (typeof data.archiveSha256 !== "string" || !Array.isArray(data.packages)) {
    throw new Error("Plugin package preview is incomplete.");
  }
  return {
    archiveSha256: data.archiveSha256,
    archiveBytes: typeof data.archiveBytes === "number" ? data.archiveBytes : 0,
    sourceUrl: typeof data.sourceUrl === "string" ? data.sourceUrl : url,
    packages: data.packages.flatMap((item): InspectedPluginPackage[] => {
      if (!record(item) || typeof item.id !== "string" || typeof item.version !== "string") return [];
      return [{
        id: item.id,
        version: item.version,
        packagePath: typeof item.packagePath === "string" ? item.packagePath : "",
        runnable: item.runnable === true,
        missingEntries: strings(item.missingEntries),
        manifest: pluginManifestSummary(item.manifest)
      }];
    })
  };
}
export async function importPluginPackageUrl(url: string, expectedArchiveSha256: string, subdirectory?: string): Promise<readonly AvailablePluginPackage[]> {
  const payload: Record<string, string> = { url, expectedArchiveSha256 };
  if (subdirectory?.trim()) payload.subdirectory = subdirectory.trim();
  return parseAvailablePluginPackages(await request("/api/plugins/packages/from-url", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
  }));
}
export async function installManagedPlugin(plugin: Pick<AvailablePluginPackage, "pluginId" | "version">,
  expectedRevision: string, instanceId: string): Promise<PluginManagementCatalog> {
  return parsePluginInstances(await request("/api/plugins/instances", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedRevision, pluginId: plugin.pluginId, version: plugin.version, instanceId }) }));
}
export async function uninstallManagedPlugin(instanceId: string, expectedRevision: string): Promise<PluginManagementCatalog> {
  return parsePluginInstances(await request(`/api/plugins/instances/${encodeURIComponent(instanceId)}`, {
    method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision })
  }));
}
