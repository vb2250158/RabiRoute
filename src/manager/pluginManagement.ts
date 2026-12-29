import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { parsePluginManifest } from "../plugin-kernel/manifest.js";
import { parsePluginProfile, type PluginPackageCatalog } from "../plugin-kernel/profile.js";
import type { PluginPackageStore } from "./pluginPackageStore.js";
import type { PluginManifest } from "../plugin-kernel/types.js";
import { PluginSettingsConflict, type PluginProfileSettings } from "../plugin-runtime-host/profileSettings.js";
import type { PluginCatalogApiContext, PluginCatalogInvocation } from "./pluginCatalogRoutes.js";
import type { InstalledSourceChoice } from "./updates/installedSource.js";
import type { ManualChange } from "./updates/changeGuard.js";

/** Listing an inactive package needs its manifest, never executable package preparation. */
export async function readPluginManagementManifest(catalog: Pick<PluginPackageCatalog, "resolve">, packageId: string, version: string): Promise<PluginManifest> {
  const source = await catalog.resolve(packageId, version);
  const text = await fs.readFile(path.join(source.sourceRoot, "rabi.plugin.json"), "utf8");
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error("Installed plugin manifest is invalid JSON.");
    throw error;
  }
  const manifest = parsePluginManifest(parsed);
  if (manifest.id !== packageId || manifest.version !== version) throw new Error("Installed plugin manifest identity does not match its configured instance.");
  return manifest;
}

export function createPluginManagement(options: {
  runtime: PluginCatalogApiContext["runtime"];
  settings: PluginProfileSettings;
  manifest(packageId: string, version: string): Promise<PluginManifest>;
  /** A committed settings change remains owned after the requesting HTTP client leaves. */
  reconcile(): Promise<void>;
  packages?: PluginPackageStore;
  guard?(change: ManualChange): Promise<void>;
  selectSource?(id: string, revision: string, input: InstalledSourceChoice, check: () => void): Promise<void>;
  packageSource?(packageId: string, version: string): Promise<string>;
  /** Schedules only actual presentation work, never joins plugin initialization. */
  changed?(): void;
}): NonNullable<PluginCatalogApiContext["management"]> {
  const list = async (invocation: PluginCatalogInvocation) => {
    invocation.assertCurrent();
    const snapshot = await options.settings.snapshot();
    invocation.assertCurrent();
    let published = options.runtime.current().records;
    let records = new Map(published.map(record => [record.identity.instanceId, record]));
    // Background initialization can replace the records without advancing the generation.
    const refresh = (latest: typeof published) => {
      if (latest === published) return;
      published = latest;
      records = new Map(latest.map(record => [record.identity.instanceId, record]));
    };
    const initialRetirements = options.runtime.pendingRetirements();
    const initialRetiringIds = new Set(initialRetirements.map(row => row.identity.instanceId));
    const instances = [...snapshot.profile.instances, ...snapshot.removedInstances.filter(instance =>
      records.has(instance.id) || initialRetiringIds.has(instance.id))];
    const installedIds = new Set(snapshot.profile.instances.map(instance => instance.id));
    const pinned = new Set(snapshot.pinnedInstances), bundled = new Set(snapshot.bundledPackages);
    const metadata: { manifest?: PluginManifest; error?: string }[] = new Array(instances.length);
    const listedManifest = (instance: typeof instances[number]) => {
      const manifest = records.get(instance.id)?.manifest;
      return manifest?.id === instance.package && manifest.version === instance.version ? manifest : undefined;
    };
    let next = 0;
    // Stop handing out work on revocation, but retain the operation until both readers settle.
    const readers = await Promise.allSettled(Array.from({ length: Math.min(2, instances.length) }, async () => {
      while (next < instances.length) {
        const index = next++, instance = instances[index]!;
        const manifest = listedManifest(instance);
        if (manifest) { metadata[index] = { manifest }; continue; }
        try { invocation.assertCurrent(); }
        catch (error) { next = instances.length; throw error; }
        try { metadata[index] = { manifest: await options.manifest(instance.package, instance.version) }; }
        catch (error) { metadata[index] = { error: error instanceof Error ? error.message : String(error) }; }
        refresh(options.runtime.current().records);
      }
    }));
    for (const reader of readers) if (reader.status === "rejected") throw reader.reason;
    invocation.assertCurrent();
    const generation = options.runtime.current();
    refresh(generation.records);
    const retirements = options.runtime.pendingRetirements();
    const retiringById = new Map<string, (typeof retirements)[number][]>();
    for (const retirement of retirements) {
      const rows = retiringById.get(retirement.identity.instanceId) ?? [];
      rows.push(retirement); retiringById.set(retirement.identity.instanceId, rows);
    }
    const unconfirmed = new Map(generation.cleanupDiagnostics.filter(row => !row.lateConfirmed).map(row => [row.instanceId, row.message]));
    const settingErrors = new Map(snapshot.diagnostics.map(row => [row.instanceId, row.message]));
    return {
      applicationGenerationId: generation.applicationGenerationId,
      managerInstanceId: generation.managerInstanceId,
      revision: snapshot.revision,
      removedInstances: snapshot.removedInstances.map(instance => ({ instanceId: instance.id, pluginId: instance.package, version: instance.version })),
      profileMigrations: snapshot.profile.migrations ?? [],
      profileDiagnostics: snapshot.profile.diagnostics ?? [],
      instances: instances.flatMap((instance, index) => {
        if (!installedIds.has(instance.id) && !records.has(instance.id) && !retiringById.has(instance.id)) return [];
        const active = records.get(instance.id), manifest = listedManifest(instance);
        const approvedPackageHash = snapshot.approvedPackages?.[instance.package + "@" + instance.version];
        const loaded: typeof metadata[number] = manifest ? { manifest } : metadata[index]!;
        const retiring = retiringById.get(instance.id) ?? [];
        const retirementStatus = retiring.some(row => row.status === "retirement_unconfirmed") ? "retirement_unconfirmed" : retiring.length ? "stopping" : undefined;
        const failure = settingErrors.get(instance.id) ?? active?.error
          ?? (retirementStatus === "retirement_unconfirmed" ? unconfirmed.get(instance.id) : undefined) ?? loaded.error;
        const error = failure && typeof failure === "object" && "message" in failure ? String(failure.message) : failure;
        return [{
          instanceId: instance.id, pluginId: instance.package, version: instance.version, enabled: installedIds.has(instance.id) && instance.enabled, installed: installedIds.has(instance.id),
          pinned: pinned.has(instance.id),
          ...(approvedPackageHash && { approvedPackageHash }),
          packagePreference: bundled.has(instance.package + "@" + instance.version) ? "bundled" : approvedPackageHash ? "managed" : "default",
          ...(active?.status === "active" && active.identity.pluginId === instance.package ? {
            runningVersion: active.identity.version,
            runningPackageHash: active.identity.revision,
            runningActivationId: active.identity.activationId
          } : {}),
          status: active?.status === "active" ? "active" : retirementStatus ?? active?.status ?? (settingErrors.has(instance.id) ? "settings_error" : !instance.enabled ? "disabled" : loaded.error ? "failed" : "inactive"),
          ...(retiring.length ? { retiringActivations: retiring } : {}),
          retirementDiagnostics: generation.cleanupDiagnostics.filter(row => row.instanceId === instance.id),
          ...(active?.initialization ? { initialization: active.initialization } : {}),
          missingCapabilities: active?.missingCapabilities ?? [],
          ...(loaded.manifest ? { manifest: loaded.manifest } : {}), ...(error ? { error } : {})
        }];
      })
    };
  };
  return {
    list,
    async packages(invocation) {
      invocation.assertCurrent();
      const [available, snapshot] = await Promise.all([options.packages?.listResult(invocation.signal) ?? { packages: [], diagnostics: [], partial: false }, options.settings.snapshot()]);
      invocation.assertCurrent();
      return { packages: available.packages.map(item => ({ ...item, instanceIds: snapshot.profile.instances.filter(instance => instance.package === item.pluginId && instance.version === item.version).map(instance => instance.id) })), partial: available.partial, diagnostics: available.diagnostics };
    },
    async importPackage(sourceDirectory, invocation) {
      if (!options.packages) throw new Error("Local plugin package imports are unavailable.");
      const importedPackage = await options.packages.importDirectory(sourceDirectory, invocation.assertCurrent);
      return { ...await this.packages!(invocation) as Record<string, unknown>, importedPackage };
    },
    async inspectUrl(url, invocation, subdirectory) {
      if (!options.packages) throw new Error("Remote plugin package imports are unavailable.");
      invocation.assertCurrent();
      const inspected = await options.packages.inspectUrl(url, undefined, subdirectory);
      invocation.assertCurrent();
      return inspected;
    },
    async importUrl(url, expectedArchiveSha256, invocation, subdirectory) {
      if (!options.packages) throw new Error("Remote plugin package imports are unavailable.");
      const importedPackage = await options.packages.importUrl(url, invocation.assertCurrent, expectedArchiveSha256, subdirectory);
      return { ...await this.packages!(invocation) as Record<string, unknown>, importedPackage };
    },
    async install(input, invocation) {
      invocation.assertCurrent();
      const manifest = await options.manifest(input.pluginId, input.version);
      if (options.packages && options.packageSource) {
        await options.packages.importDirectory(await options.packageSource(manifest.id, manifest.version), invocation.assertCurrent,
          { id: manifest.id, version: manifest.version, useManagedSelection: true });
      }
      const before = await options.settings.snapshot();
      const prior = input.instanceId
        ? [...before.profile.instances, ...before.removedInstances].find(instance => instance.id === input.instanceId)
        : before.removedInstances.find(instance => instance.package === manifest.id && instance.version === manifest.version);
      const instanceId = input.instanceId ?? prior?.id ?? `plugin:${randomUUID()}`;
      const definition = parsePluginProfile({ schemaVersion: 2, readyRequires: [], instances: [{
        ...(prior ?? {}), id: instanceId, package: manifest.id, version: manifest.version, enabled: true,
        config: prior?.config ?? {}, grants: prior?.grants ?? []
      }] }).instances[0];
      if (!definition) throw Object.assign(new Error("Plugin instance definition is invalid."), { status: 400 });
      await options.guard?.({ instanceId, manifest, enabled: true, expectedRevision: input.expectedRevision });
      await options.settings.install(definition, input.expectedRevision, invocation.assertCurrent);
      await options.reconcile();
      options.changed?.();
      invocation.assertCurrent();
      return list(invocation);
    },
    async uninstall(instanceId, expectedRevision, invocation) {
      invocation.assertCurrent();
      await options.guard?.({ instanceId, expectedRevision, remove: true });
      await options.settings.uninstall(instanceId, expectedRevision, invocation.assertCurrent);
      // The original Kernel owns cancellation and late resources. Stored user data is retained.
      await options.reconcile();
      options.changed?.();
      invocation.assertCurrent();
      return list(invocation);
    },
    async update(instanceId, input, invocation) {
      if (input.installedSource) {
        invocation.assertCurrent();
        if (!options.selectSource) throw Object.assign(new Error("当前宿主不支持切换已安装包来源"), { status: 409 });
        await options.selectSource(instanceId, input.expectedRevision, input.installedSource, invocation.assertCurrent);
        invocation.assertCurrent();
        return list(invocation);
      }
      let selectedManifest: PluginManifest | undefined;
      if (input.version !== undefined) {
        invocation.assertCurrent();
        const before = await options.settings.snapshot();
        invocation.assertCurrent();
        if (before.revision !== input.expectedRevision) throw new PluginSettingsConflict();
        const instance = before.profile.instances.find(item => item.id === instanceId);
        if (!instance) throw Object.assign(new Error("Plugin instance was not found."), { status: 404, code: "PLUGIN_INSTANCE_NOT_FOUND" });
        const selection = parsePluginProfile({ schemaVersion: 2, readyRequires: [], instances: [{ ...instance, version: input.version }] }).instances[0];
        if (!selection) throw Object.assign(new Error("Plugin version is invalid."), { status: 400 });
        const manifest = await options.manifest(selection.package, selection.version);
        if (instance.version !== selection.version) selectedManifest = manifest;
        if (options.packages && options.packageSource &&
            !(await options.settings.selections()).bundled?.includes(manifest.id + "@" + manifest.version)) {
          await options.packages.importDirectory(await options.packageSource(manifest.id, manifest.version), invocation.assertCurrent,
            { id: manifest.id, version: manifest.version, useManagedSelection: true });
        }
        input = { ...input, version: selection.version };
      }
      if (selectedManifest || input.enabled !== undefined) {
        invocation.assertCurrent();
        await options.guard?.({ instanceId, expectedRevision: input.expectedRevision, manifest: selectedManifest, enabled: input.enabled });
      }
      await options.settings.update(instanceId, input, invocation.assertCurrent);
      await options.reconcile();
      options.changed?.();
      invocation.assertCurrent();
      return list(invocation);
    }
  };
}
