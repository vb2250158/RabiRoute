import { FsAwaitDiagnostics, traceFsAwait, type SlowFsReporter } from "../shared/fsAwaitDiagnostics.js";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { acquireFileLockSync, atomicWriteFile } from "../shared/filePersistence.js";
import { applicationRuntimeLayout } from "../shared/runtimeLayout.js";
import { parsePluginProfile, migratePluginProfile, type PluginProfile, type PluginProfileDiagnostic, type PluginProfileEntry, type PluginPackageCatalog } from "../plugin-kernel/profile.js";

type Override = { enabled?: boolean; config?: Record<string, unknown> };
export type PluginSelection = Pick<PluginProfileEntry, "id" | "package" | "version" | "enabled" | "grants">;
export type ReleaseSelections = { schemaVersion: 1; instances: PluginSelection[]; excluded: string[]; bundled?: string[];
  /** Both immutable hashes for an explicit, release-local source change. */
  managedRecovery?: Record<string, { instanceId: string; owner: string; managed: string; bundled: string }> };
function approved(selection: ReleaseSelections) {
  if (!selection.managedRecovery) return;
  const bundled = new Set(selection.bundled);
  return Object.fromEntries(Object.entries(selection.managedRecovery).map(([key, pair]) =>
    [key, bundled.has(key) ? pair.bundled : pair.managed]));
}
export type PluginProfileSettingsSnapshot = Readonly<{
  revision: string;
  profile: PluginProfile;
  /** Removed membership retains its original settings and storage identity for reinstall. */
  removedInstances: readonly PluginProfileEntry[];
  pinnedInstances?: readonly string[];
  bundledPackages?: readonly string[];
  approvedPackages?: Readonly<Record<string, string>>;
  diagnostics: readonly Readonly<{ instanceId?: string; message: string; rowIndex?: number; source?: PluginProfileDiagnostic["source"] }>[];
}>;
export type PluginInstanceSettingsUpdate = Override & { expectedRevision: string; version?: string; followPackageMigrations?: true };

export class PluginSettingsConflict extends Error {
  readonly status = 409;
  readonly code = "PLUGIN_SETTINGS_REVISION_CONFLICT";
  constructor() { super("Plugin settings changed. Refresh before saving this instance."); }
}

/** User settings overlay immutable package defaults; each instance owns its file. */
export class PluginProfileSettings {
  private omittedBundledPackages?: Promise<ReadonlySet<string>>;

  constructor(readonly options: Readonly<{ profilePath: string; settingsRoot: string; migrationsPath?: string;
    bundledComponentRoot?: string; packageRoots?: readonly string[]; onSlowFs?: SlowFsReporter }>) {}

  bundledPackageOmissions(): Promise<ReadonlySet<string>> {
    if (!this.options.bundledComponentRoot) return Promise.resolve(new Set());
    return this.omittedBundledPackages ??= this.readBundledPackageOmissions(this.options.bundledComponentRoot);
  }

  private async readBundledPackageOmissions(root: string): Promise<ReadonlySet<string>> {
    let source: string;
    try { source = await fs.readFile(path.join(root, "scripts", "windows-release-components.json"), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
      throw error;
    }
    const catalog = JSON.parse(source) as { components: Array<{ required: boolean; manifestPrefixes: string[] }> };
    const optionalPackages = catalog.components.filter(component => !component.required).flatMap(component =>
      component.manifestPrefixes.flatMap(prefix => {
        const match = /^dist\/plugins\/packages\/([a-z0-9._-]+)\/$/.exec(prefix);
        return match ? [match[1]!] : [];
      }));
    if (!optionalPackages.length) return new Set();
    const shipped = new Set(await fs.readdir(path.join(root, "dist", "plugins", "packages")));
    return new Set(optionalPackages.filter(id => !shipped.has(id)));
  }

  private settingsPath(instanceId: string): string {
    return path.join(this.options.settingsRoot, createHash("sha256").update(instanceId).digest("hex") + ".json");
  }

  /** A single atomic overlay owns the selected versions for one release.
   * A candidate can be prepared while its predecessor remains live. No user
   * config, credentials or activation state is copied into the overlay. */
  private selectionPath(release = path.basename(path.resolve(this.options.profilePath, "../../../.."))): string {
    const key = createHash("sha256").update(release).digest("hex");
    return path.join(this.options.settingsRoot, "selections", key + ".json");
  }

  /** Only Host-supplied roots can identify an installed package. A custom
   * profile is data and never grants its parent directory execution trust. */
  get catalogRoots() {
    const profiles = this.options.bundledComponentRoot
      ? path.join(this.options.bundledComponentRoot, "dist", "plugins", "profiles")
      : path.dirname(this.migrationsPath());
    const root = !this.options.bundledComponentRoot && !this.options.migrationsPath && this.options.packageRoots?.[1]
      || path.resolve(profiles, "../packages");
    return { root, managedRoot: path.resolve(this.options.settingsRoot, "../packages") };
  }

  /** Refresh the package choice before resolving descriptors or reusing candidates. */
  async snapshotForCatalog(catalog: Pick<PluginPackageCatalog, "selectBundled">) {
    const snapshot = await this.snapshot();
    catalog.selectBundled(snapshot.bundledPackages ?? [], snapshot.approvedPackages);
    return snapshot;
  }

  /** Compare the prepared handoff under the settings CAS. Never hold the lock across plugin calls. */
  async assertRevision(expectedRevision: string): Promise<void> {
    const unlock = acquireFileLockSync(path.join(this.options.settingsRoot, "profile-settings.lock"), { timeoutMs: 1 });
    try {
      if ((await this.snapshot()).revision !== expectedRevision) throw new PluginSettingsConflict();
    } finally {
      unlock();
    }
  }

  /** Every loader must resolve the same release, including the Gateway and storage checks. */
  async catalogRelease() {
    const selection = await this.selections(), { bundled } = selection;
    if (!bundled?.length && !selection.managedRecovery) return undefined;
    return { ...this.catalogRoots, bundled, approvedPackages: approved(selection) };
  }

  affectsProfile(name: string | null) {
    if (name === null) return true;
    if (path.basename(name) === name) return name.endsWith(".json");
    return path.resolve(this.options.settingsRoot, name) === path.resolve(this.selectionPath());
  }

  async selections(release?: string): Promise<ReleaseSelections> {
    let source: string;
    try { source = await fs.readFile(this.selectionPath(release), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, instances: [], excluded: [] };
      throw error;
    }
    const row = JSON.parse(source) as ReleaseSelections;
    if (row?.schemaVersion !== 1 || !Array.isArray(row.instances) || !Array.isArray(row.excluded) ||
      (row.bundled !== undefined && (!Array.isArray(row.bundled) || !row.bundled.every(x => typeof x === "string"))) ||
      (row.managedRecovery !== undefined && (!row.managedRecovery || typeof row.managedRecovery !== "object" ||
        Array.isArray(row.managedRecovery) || Object.entries(row.managedRecovery).some(([key, pair]) =>
          !key || !pair || !pair.instanceId || !/^[a-f0-9-]{36}$/.test(pair.owner) ||
          ![pair.managed, pair.bundled].every(hash => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash))))) ||
      !row.excluded.every(x => typeof x === "string")) throw new Error("Invalid update selection file.");
    return row;
  }

  async selectVersions(next: ReleaseSelections, expectedRevision: string, assertCurrent: () => void, release?: string) {
    await fs.mkdir(this.options.settingsRoot, { recursive: true });
    const unlock = acquireFileLockSync(path.join(this.options.settingsRoot, "profile-settings.lock"), { timeoutMs: 1 });
    try {
      const snapshot = await this.snapshot();
      if (snapshot.revision !== expectedRevision) throw new PluginSettingsConflict();
      const normalized = parsePluginProfile({ schemaVersion: 2, readyRequires: [], instances: next.instances.map(p => ({ ...p, config: {} })) });
      if (normalized.instances.length !== next.instances.length || normalized.diagnostics?.length) throw new Error("Invalid update selections.");
      assertCurrent();
      await atomicWriteFile(this.selectionPath(release), JSON.stringify(next) + "\n", { mode: 0o600, assertCurrent });
      return await this.snapshot();
    } finally { unlock(); }
  }

  private migrationsPath(): string {
    return this.options.migrationsPath
      ?? path.join(applicationRuntimeLayout().packageRoot, "dist", "plugins", "profiles", "package-migrations.json");
  }

  async snapshot(): Promise<PluginProfileSettingsSnapshot> {
    const trace = this.options.onSlowFs ? new FsAwaitDiagnostics("PluginProfileSettings", "snapshot", this.options.onSlowFs) : undefined;
    try { return await this.readSnapshot(trace); } finally { trace?.finish(); }
  }

  private async readSnapshot(trace?: FsAwaitDiagnostics): Promise<PluginProfileSettingsSnapshot> {
    let base: PluginProfile;
    try { base = parsePluginProfile(JSON.parse(await traceFsAwait(trace, "profile.readPluginProfile", fs.readFile(this.options.profilePath, "utf8")))); }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error("Plugin profile is invalid JSON.");
      throw error;
    }
    const diagnostics: Array<PluginProfileSettingsSnapshot["diagnostics"][number]> = [];
    const hash = createHash("sha256").update(JSON.stringify(base));
    const omittedPackages = await this.bundledPackageOmissions();
    const selections = await this.selections();
    const excluded = new Set(selections.excluded);
    const definitions = new Map(base.instances.filter(instance => !excluded.has(instance.id) && !omittedPackages.has(instance.package)).map(instance => [instance.id, instance]));
    const selected = new Map(selections.instances.map(p => [p.id, p]));
    if (selected.size || excluded.size || selections.bundled?.length || selections.managedRecovery) hash.update(JSON.stringify(selections));
    for (const [id, row] of selected) {
      const prior = definitions.get(id);
      if (prior && prior.package !== row.package) throw new Error("Selected package does not match this instance.");
      const definition = this.readDefinition({ ...prior, ...row, config: prior?.config ?? {} }, id);
      if (definition) definitions.set(id, definition);
    }
    const extraFiles = new Map<string, string>();
    let filenames: string[] = [];
    try { filenames = await traceFsAwait(trace, "settings.readdir", fs.readdir(this.options.settingsRoot)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const baseNames = new Set([...definitions.values()].map(instance => path.basename(this.settingsPath(instance.id))));
    const omittedIds = new Set(base.instances.filter(instance => omittedPackages.has(instance.package)).map(instance => instance.id));
    const extraNames = filenames.filter(name => /^[a-f0-9]{64}\.json$/.test(name) && !baseNames.has(name)).sort();
    for (const filename of extraNames) {
      let raw: string | undefined;
      try {
        raw = await traceFsAwait(trace, "settings.extra.readFile", fs.readFile(path.join(this.options.settingsRoot, filename), "utf8"));
        const saved = JSON.parse(raw);
        if (typeof saved?.instanceId !== "string" || path.basename(this.settingsPath(saved.instanceId)) !== filename) throw new Error("Plugin settings file identity does not match its name.");
        const definition = this.readDefinition(saved.definition, saved.instanceId);
        if (!definition && omittedIds.has(saved.instanceId)) continue;
        if (!definition) throw new Error("Installed plugin settings have no instance definition.");
        definitions.set(definition.id, definition);
        extraFiles.set(definition.id, raw);
      } catch (error) {
        hash.update(JSON.stringify([filename, raw ?? "unreadable"]));
        diagnostics.push({ message: error instanceof SyntaxError ? "Invalid JSON in an installed plugin settings file."
          : error instanceof Error ? error.message : "Cannot read installed plugin settings." });
      }
    }
    // A writer may have published an override while the additional definitions were read.
    // Keep direct lookups under a writer lock or when enumeration may hide inaccessible files.
    const absent = new Set(baseNames);
    const accountFor = (entries: string[]) => {
      for (const entry of entries) {
        const filename = entry.toLowerCase();
        if (filename === "profile-settings.lock") { absent.clear(); break; }
        absent.delete(filename);
      }
    };
    if (path.resolve(this.options.settingsRoot).startsWith("\\\\")) absent.clear();
    else accountFor(filenames);
    if (absent.size && extraNames.length) {
      try { accountFor(await traceFsAwait(trace, "settings.readdir", fs.readdir(this.options.settingsRoot))); }
      catch { absent.clear(); }
    }
    const rows: { instance: PluginProfileEntry; revision: string; error?: string; removed?: boolean; pinned?: boolean }[] = await Promise.all([...definitions.values()].map(async instance => {
      let raw: string | undefined;
      const file = this.settingsPath(instance.id);
      if (absent.has(path.basename(file))) return { instance, revision: "absent" };
      try { raw = extraFiles.get(instance.id) ?? await traceFsAwait(trace, "settings.instance.readFile", fs.readFile(file, "utf8")); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { instance, revision: "absent" };
        const message = `Cannot read settings: ${(error as NodeJS.ErrnoException).code ?? "IO_ERROR"}`;
        return { instance: { ...instance, enabled: false }, revision: message, error: message };
      }
      try {
        const saved = this.decodeSettings(raw, instance.id);
        let definition = this.readDefinition(saved.definition, instance.id) ?? instance;
        const pick = selected.get(instance.id);
        if (pick && pick.package === definition.package && saved.pinnedVersion !== definition.version && saved.installed !== false) {
          definition = { ...definition, version: pick.version, grants: pick.grants };
        }
        return { instance: { ...definition, ...(saved.enabled !== undefined ? { enabled: saved.enabled as boolean } : {}),
          ...(saved.config !== undefined ? { config: saved.config } : {}) }, revision: raw, removed: saved.installed === false,
          pinned: saved.pinnedVersion === definition.version };
      } catch (error) {
        return { instance: { ...instance, enabled: false }, revision: raw,
          error: error instanceof SyntaxError ? "Invalid JSON in this instance settings file."
            : error instanceof Error ? error.message : "Invalid instance settings." };
      }
    }));
    for (const row of rows) {
      hash.update(JSON.stringify([row.instance.id, row.revision]));
      if (row.error) diagnostics.push({ instanceId: row.instance.id, message: row.error });
    }
    // Saved instance definitions can pin an older package than the release profile.
    // Apply the same explicit migration rules after combining both sources.
    const profile = await traceFsAwait(trace, "profile.migrateEffective", migratePluginProfile(
      { ...base, instances: rows.filter(row => !row.removed).map(row => row.instance) }, this.migrationsPath(),
      new Set(rows.filter(row => row.pinned || selected.has(row.instance.id)).map(row => row.instance.id))));
    diagnostics.unshift(...(profile.diagnostics ?? []));
    hash.update(JSON.stringify(profile));
    return { revision: hash.digest("hex"), profile,
      ...((selections.bundled?.length || selections.managedRecovery) && { bundledPackages: selections.bundled, approvedPackages: approved(selections) }),
      pinnedInstances: rows.filter(row => row.pinned).map(row => row.instance.id),
      removedInstances: rows.filter(row => row.removed).map(row => row.instance), diagnostics };
  }

  private readDefinition(value: unknown, instanceId: string): PluginProfileEntry | undefined {
    if (value === undefined) return undefined;
    const parsed = parsePluginProfile({ schemaVersion: 2, readyRequires: [], instances: [value] });
    const definition = parsed.instances[0];
    if (!definition || definition.id !== instanceId) throw new Error("Installed plugin definition is invalid or belongs to another instance.");
    return definition;
  }

  private decodeSettings(raw: string, instanceId: string): Record<string, unknown> {
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("Settings must be an object.");
    const value = saved as Record<string, unknown>;
    if (value.schemaVersion !== 1 || value.instanceId !== instanceId) throw new Error("Settings identity or version does not match this instance.");
    if (value.installed !== undefined && typeof value.installed !== "boolean") throw new Error("installed must be boolean.");
    if (value.enabled !== undefined && typeof value.enabled !== "boolean") throw new Error("enabled must be boolean.");
    if (value.config !== undefined && (!value.config || typeof value.config !== "object" || Array.isArray(value.config))) throw new Error("config must be an object.");
    this.readDefinition(value.definition, instanceId);
    return value;
  }

  private async savedSettings(instanceId: string): Promise<Record<string, unknown>> {
    try { return this.decodeSettings(await fs.readFile(this.settingsPath(instanceId), "utf8"), instanceId); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw Object.assign(new Error("Repair this plugin instance settings file before changing it.", { cause: error }), { status: 409, code: "PLUGIN_INSTANCE_SETTINGS_INVALID" });
    }
  }

  /** Membership changes share the existing settings CAS, not the immutable release profile. */
  async install(definition: PluginProfileEntry, expectedRevision: string, assertCurrent: () => void = () => {}): Promise<PluginProfileSettingsSnapshot> {
    const normalized = this.readDefinition(definition, definition.id)!;
    return this.changeMembership(normalized.id, expectedRevision, normalized, assertCurrent);
  }

  async uninstall(instanceId: string, expectedRevision: string, assertCurrent: () => void = () => {}): Promise<PluginProfileSettingsSnapshot> {
    return this.changeMembership(instanceId, expectedRevision, undefined, assertCurrent);
  }

  private async changeMembership(instanceId: string, expectedRevision: string, definition: PluginProfileEntry | undefined,
    assertCurrent: () => void): Promise<PluginProfileSettingsSnapshot> {
    assertCurrent();
    await fs.mkdir(this.options.settingsRoot, { recursive: true });
    const release = acquireFileLockSync(path.join(this.options.settingsRoot, "profile-settings.lock"), { timeoutMs: 1 });
    try {
      const current = await this.snapshot();
      assertCurrent();
      if (current.revision !== expectedRevision) throw new PluginSettingsConflict();
      if (current.diagnostics.some(row => row.instanceId === instanceId)) throw Object.assign(new Error("Repair this plugin instance settings before changing its installation."), { status: 409, code: "PLUGIN_INSTANCE_SETTINGS_INVALID" });
      const prior = [...current.profile.instances, ...current.removedInstances].find(row => row.id === instanceId);
      if (!definition && !prior) throw Object.assign(new Error("Plugin instance was not found."), { status: 404, code: "PLUGIN_INSTANCE_NOT_FOUND" });
      if (definition && prior && prior.package !== definition.package) throw Object.assign(new Error("This instance belongs to another plugin. Choose a new instance ID."), { status: 409, code: "PLUGIN_INSTANCE_ID_CONFLICT" });
      const target = this.settingsPath(instanceId);
      const saved = await this.savedSettings(instanceId);
      const value = { ...saved, schemaVersion: 1, instanceId, definition: definition ?? prior,
        ...(definition && saved.pinnedVersion !== definition.version ? { pinnedVersion: undefined } : {}),
        installed: Boolean(definition), enabled: Boolean(definition) };
      assertCurrent();
      await atomicWriteFile(target, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, assertCurrent });
      return await this.snapshot();
    } finally { release(); }
  }

  async update(instanceId: string, input: PluginInstanceSettingsUpdate, assertCurrent: () => void = () => {}): Promise<PluginProfileSettingsSnapshot> {
    assertCurrent();
    if (typeof input.expectedRevision !== "string" || !input.expectedRevision) throw new Error("expectedRevision is required.");
    if (input.followPackageMigrations === true && input.version !== undefined) {
      throw Object.assign(new Error("Select a fixed version or follow package migrations."), { status: 400 });
    }
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw new Error("enabled must be boolean.");
    if (input.config !== undefined && (!input.config || typeof input.config !== "object" || Array.isArray(input.config))) throw new Error("config must be an object.");
    await fs.mkdir(this.options.settingsRoot, { recursive: true });
    assertCurrent();
    // Contention is local to a settings save; never wait on the Manager thread.
    const release = acquireFileLockSync(path.join(this.options.settingsRoot, "profile-settings.lock"), { timeoutMs: 1 });
    try {
      const current = await this.snapshot();
      assertCurrent();
      if (current.revision !== input.expectedRevision) throw new PluginSettingsConflict();
      if (current.diagnostics.some(row => row.instanceId === instanceId)) throw Object.assign(new Error("Repair this plugin instance settings file before changing its enabled state."), { status: 409, code: "PLUGIN_INSTANCE_SETTINGS_INVALID" });
      const instance = current.profile.instances.find(row => row.id === instanceId);
      if (!instance) throw Object.assign(new Error("Plugin instance was not found."), { status: 404, code: "PLUGIN_INSTANCE_NOT_FOUND" });
      const target = this.settingsPath(instanceId);
      const saved = await this.savedSettings(instanceId);
      if (input.followPackageMigrations === true && saved.pinnedVersion === instance.version) {
        const migrated = await migratePluginProfile({ ...current.profile, instances: [instance] }, this.migrationsPath());
        if (!migrated.instances.length) {
          throw Object.assign(new Error("The installed package migration has conflicting targets for this instance."), { status: 409 });
        }
      }
      const definition = input.version === undefined ? undefined : this.readDefinition({ ...instance, version: input.version }, instanceId);
      assertCurrent();
      const value = { ...saved, schemaVersion: 1, instanceId,
        ...(definition ? { definition, pinnedVersion: definition.version } : {}),
        ...(input.followPackageMigrations === true ? { pinnedVersion: undefined } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.config !== undefined ? { config: input.config } : {}) };
      await atomicWriteFile(target, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, assertCurrent });
      return await this.snapshot();
    } finally { release(); }
  }
}
