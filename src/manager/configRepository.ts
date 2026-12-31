import fs from "node:fs";
import { createHash } from "node:crypto";
import { atomicWriteFileSync, withFileLockSync } from "../shared/filePersistence.js";
import {BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION, type ComputerSettingsDefinition, type ComputerSettingsRead, type ComputerFeature, type ComputerFeaturePolicy} from "../../apps/rabi-agent/lib/computer-control-contract.mjs";
import { migrateAgentDeliveryFiles } from "./agentDeliveryMigrationFiles.js";
import { normalizeAgentDeliveryTarget, validateAgentDeliveryTarget } from "../shared/agentDeliveryTarget.js";
import path from "node:path";
import {
  autoAssignGatewayPorts,
  gatewayAdapterTypes,
  ensureDefaultPersonaRules,
  ensureDefaultPersonaAutomations,
  normalizeGatewayDefinition,
  validateGatewayPortConflicts,
  type GatewayConfigFile,
  type GatewayDefinition
} from "../shared/gatewayConfigModel.js";
import { hasUnresolvedRoleProjection } from "../shared/legacyRoleProjection.js";
import { ROLE_CONFIGURATION_KEYS, type RoleConfiguration } from "../shared/roleConfiguration.js";
import { toPersistedProjectPath } from "../shared/projectPaths.js";
import {
  resolveRouteIdentity,
  sanitizeConfigName,
  sanitizeRoleId
} from "../shared/routeIdentity.js";
import {
  adapterConfigPath as resolveAdapterConfigPath,
  personaConfigPath as resolvePersonaConfigPath,
  roleConnectionConfigPath,
  routeFolderPath
} from "../shared/routePaths.js";
import { normalizeAgentAdapters } from "../agentAdapters/types.js";
import { normalizePipelineDefinition } from "../pipelines.js";
import {
  mergeNotificationRules,
  migrateLegacyConfigs,
  readPersonaConfigFragment,
  readPersonaConfigFragmentAsync,
  writePersonaConfig as writePersonaConfigFile
} from "./configMigration.js";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";
import { normalizeRemotePersonaReference, removePersonaOwnedGatewayConfig } from "../shared/remotePersonaReference.js";

export type ManagerConfig = {
  computerSettings?: unknown;
  [key: string]: unknown;
  routeDir?: string;
  rolesDir?: string;
};


export type ManagerDataDomain = "roles" | "route";
export type ManagerDomainRoot = Readonly<{ value?: string; rawValue?: unknown; error?: Readonly<{ code: "MANAGER_DIRECTORY_INVALID"; field: "rolesDir" | "routeDir"; message: string }> }>;

export type ManagerConfigRepositoryOptions = {
  rootDir: string;
  managerPort: number;
  resolveComputerDefinition?: () => ComputerSettingsDefinition | undefined;
  routeRoot?: string;
  rolesRoot?: string;
};

export function migrateLegacyCopilotThreadName(
  definition: Partial<GatewayDefinition>
): Partial<GatewayDefinition> {
  const adapters = normalizeAgentAdapters(definition.agentAdapters);
  const legacyThreadName = definition.codexThreadName?.trim();
  if (adapters.length !== 1 || adapters[0] !== "copilotCli" || definition.copilotThreadName?.trim() || !legacyThreadName) {
    return definition;
  }

  const migrated = {
    ...definition,
    copilotThreadName: legacyThreadName
  };
  delete migrated.codexThreadName;
  return migrated;
}

// A normalized empty draft carries generated role views. An explicit [] on
// an input command is different, even before the first adapter is connected.
function hasDraftViews(value: GatewayDefinition): boolean {
  return Array.isArray(value.routeProfiles) && value.roleNotificationRules !== undefined && value.roleRouteNames !== undefined;
}

export function connectorWriteDefinition(input: GatewayDefinition, normalized: GatewayDefinition): GatewayDefinition {
  if (!normalized.messageServiceConnection || normalized.agentRoleId || normalized.agentRoleDeviceId
    || normalized.automationRules?.length || gatewayAdapterTypes(normalized).length
    || hasUnresolvedRoleProjection(input)) return normalized;
  if (Array.isArray(input.automationRules) && !input.automationRules.length && !hasDraftViews(input)) {
    if (normalized.messageAdapters?.length) return normalized;
    // Do not attach generated role views to an explicitly muted, empty connector.
    const { routeProfiles, roleNotificationRules, roleRouteNames, ...muted } = normalized;
    return muted;
  }
  const { automationRules: _generated, ...draft } = normalized;
  return draft;
}

type StoredConnector = Partial<GatewayDefinition & RoleConfiguration>;
const accountLists = ["automationRules", "notificationRules", "speechTriggerKeywords", "automationDeliveryTemplates"] as const;
const accountFields = [...accountLists, "defaultMessageDeliveryTemplate", "automationScheduleSchemaVersion"] as const;
const legacyRoleFields = [...ROLE_CONFIGURATION_KEYS, "routeProfiles", "roleNotificationRules", "roleRouteNames"] as const;

function hasAccountContent(saved: StoredConnector): boolean {
  return (saved.defaultMessageDeliveryTemplate !== undefined && saved.defaultMessageDeliveryTemplate !== "")
    || accountLists.some(key => {
      const value = saved[key];
      return value !== undefined && (!Array.isArray(value) || value.length > 0);
    });
}

const partialRoleFields = [
  "speechTriggerKeywords", "languageStyle", "recentMessageLimit", "recentMessageLimits", "codexHooks",
  "automationDeliveryTemplates", "defaultMessageDeliveryTemplate", "automationScheduleSchemaVersion"
] as const;

function embeddedFields(saved: StoredConnector, role: StoredConnector) {
  if (role.automationRules === undefined) return legacyRoleFields.filter(key => Object.hasOwn(saved, key));
  // A role may already own the rule list while an older connector still supplies
  // a keyword or a hook. Retire only values whose owner actually took over.
  return partialRoleFields.filter(key => Object.hasOwn(saved, key)
    && role[key] === undefined
    && !(key === "recentMessageLimit" && role.recentMessageLimits !== undefined));
}

function bindingConstraint(saved: StoredConnector, role: StoredConnector): GatewayDefinition["roleBindingConstraint"] {
  const owner = normalizeRemotePersonaReference(saved);
  if (owner.agentRoleDeviceId) return;
  if (owner.agentRoleId) return embeddedFields(saved, role).length ? "legacy" : undefined;
  return hasAccountContent(saved) ? "account" : undefined;
}

/** Report a known, non-committing conflict before acquiring a role lock or starting a session. */
export function assertConnectorRoleChange(
  current: Pick<GatewayDefinition, "id" | "roleBindingConstraint" | "agentRoleId" | "agentRoleDeviceId"> | undefined,
  next: GatewayDefinition
): void {
  if (!current?.roleBindingConstraint || (current.agentRoleId || "") === (next.agentRoleId || "")
    && (current.agentRoleDeviceId || "") === (next.agentRoleDeviceId || "")) return;
  const legacy = current.roleBindingConstraint === "legacy";
  throw Object.assign(new Error(legacy
    ? `Cannot change the role binding of ${current.id} before migrating its legacy role settings.`
    : `Cannot bind a role to ${current.id} without losing saved account automation, templates or speech keywords. Review the account settings first.`), {
    statusCode: 409,
    code: legacy ? "legacy_role_settings" : "account_settings"
  });
}

// A connection file has one durable owner. On Windows a change of case alone
// still targets the same directory, even if the logical identifiers differ.
function storageKey(name: string): string {
  return process.platform === "win32" ? name.toLowerCase() : name;
}

function connectionOwnerConflict(): never {
  throw Object.assign(new Error("This connection name conflicts with an existing connection. Keep the original name or choose a different one."), {
    statusCode: 409, code: "connection_owner_conflict"
  });
}

export function assertConnectorRoleChanges(
  current: readonly GatewayDefinition[], next: readonly GatewayDefinition[], previousId?: string
): void {
  const byId = new Map(current.map(item => [item.id, item]));
  const files = new Map<string, string>();
  const roles = new Map<string, string>();
  for (const item of current) {
    const name = resolveRouteIdentity(item).configName;
    files.set(storageKey(name), name);
    if (item.roleConnection && item.agentRoleId) roles.set(storageKey(item.agentRoleId), name);
  }
  for (const item of next) {
    const target = resolveRouteIdentity(item).configName;
    const key = storageKey(target);
    const occupied = files.get(key);
    if (occupied && occupied !== target) connectionOwnerConflict();
    files.set(key, target);
    if (item.roleConnection && item.agentRoleId) {
      const roleKey = storageKey(item.agentRoleId);
      const owner = roles.get(roleKey);
      if (owner && owner !== target) connectionOwnerConflict();
      roles.set(roleKey, target);
    }
    const previous = byId.get(previousId || item.id);
    const existing = byId.get(target);
    if (existing && previous && existing !== previous) connectionOwnerConflict();
    assertConnectorRoleChange(previous ?? existing, item);
  }
}

export class ManagerConfigRepository {
  readonly rootDir: string;
  private currentManagerPort: number;
  private readonly computerFeaturePolicyCache = new Map<ComputerFeature,ComputerFeaturePolicy>();
  private computerSettingsRawCache?: { value: unknown };
  private computerSettingsCache?: ComputerSettingsRead;
  private computerExecutionSettingsCache?: {value:unknown};
  private currentComputerDefinition=BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION;
  private readonly resolveComputerDefinition?:()=>ComputerSettingsDefinition|undefined;
  private routeRootResolution!: ManagerDomainRoot;
  private rolesRootResolution!: ManagerDomainRoot;
  get routeRoot(): string { return this.requireDomainRoot("route"); }
  set routeRoot(value: string) { this.routeRootResolution = this.resolveDomainRoot("route", value); }
  get rolesRoot(): string { return this.requireDomainRoot("roles"); }
  set rolesRoot(value: string) { this.rolesRootResolution = this.resolveDomainRoot("roles", value); }
  domainRoot(domain: ManagerDataDomain): ManagerDomainRoot { return domain === "roles" ? this.rolesRootResolution : this.routeRootResolution; }
  requireDomainRoot(domain: ManagerDataDomain): string {
    const result = this.domainRoot(domain);
    if (result.error) throw Object.assign(new Error(result.error.message), result.error, { status: 503 });
    return result.value!;
  }
  private resolveDomainRoot(domain: ManagerDataDomain, value: unknown): ManagerDomainRoot {
    const field = domain === "roles" ? "rolesDir" : "routeDir";
    if (typeof value !== "string" || !value.trim() || value.includes(String.fromCharCode(0))) return Object.freeze({ rawValue: value, error: Object.freeze({ code: "MANAGER_DIRECTORY_INVALID" as const, field, message: `Invalid manager.json ${field}; repair this directory setting. The original value was preserved.` }) });
    return Object.freeze({ value: path.resolve(this.rootDir, value), rawValue: value });
  }

  constructor(options: ManagerConfigRepositoryOptions) {
    this.rootDir = options.rootDir;
    this.resolveComputerDefinition=options.resolveComputerDefinition;
    this.currentManagerPort = options.managerPort;
    const cfg = options.routeRoot == null || options.rolesRoot == null ? this.readManagerConfig() : {};
    this.routeRoot = options.routeRoot ?? cfg.routeDir ?? process.env.ROUTE_DIR ?? path.join("data", "route");
    this.rolesRoot = options.rolesRoot ?? cfg.rolesDir ?? process.env.ROLES_DIR ?? path.join("data", "roles");
  }

  get managerConfigPath(): string {
    return path.join(this.rootDir, "data", "manager.json");
  }

  readManagerConfig(strict = false): ManagerConfig {
    if (!fs.existsSync(this.managerConfigPath)) return {};
    try {
      const value = JSON.parse(fs.readFileSync(this.managerConfigPath, "utf8"));
      if (strict && (!value || typeof value !== "object" || Array.isArray(value))) throw new Error("Invalid Manager configuration object.");
      return value as ManagerConfig;
    } catch (error) {
      if (strict) throw Object.assign(new Error("The original data/manager.json configuration is invalid or unavailable; its bytes were not changed."),{code:"COMPUTER_SETTINGS_INVALID",field:"computerSettings"});
      return {};
    }
  }

    readComputerFeaturePolicy(feature:ComputerFeature, refresh=false): ComputerFeaturePolicy {
    const definition=this.getComputerSettingsDefinition();
    if(refresh)this.computerFeaturePolicyCache.delete(feature);
    const cached=this.computerFeaturePolicyCache.get(feature);if(cached)return cached;
    const policy=definition.projectFeaturePolicy(this.readComputerSettingsRaw(refresh),feature);
    this.computerFeaturePolicyCache.set(feature,policy);return policy;
  }

  getComputerSettingsDefinition():ComputerSettingsDefinition {
    const value=this.resolveComputerDefinition?.()??this.currentComputerDefinition;
    if(value!==this.currentComputerDefinition){this.currentComputerDefinition=value;this.computerSettingsCache=undefined;this.computerExecutionSettingsCache=undefined;this.computerFeaturePolicyCache.clear();}
    return value;
  }
  readComputerExecutionSettings():unknown {
    const definition=this.getComputerSettingsDefinition();
    if(!this.computerExecutionSettingsCache)this.computerExecutionSettingsCache={value:definition.materialize(this.readComputerSettingsRaw())};
    return this.computerExecutionSettingsCache.value;
  }
  readComputerSettingsRaw(refresh = false): unknown {
    if (refresh) this.computerSettingsRawCache = undefined;
    if (!this.computerSettingsRawCache) this.computerSettingsRawCache = { value: this.readManagerConfig(true).computerSettings };
    return this.computerSettingsRawCache.value;
  }

    readComputerSettings(refresh = false): ComputerSettingsRead {
    const definition=this.getComputerSettingsDefinition();
    if(refresh){this.computerSettingsCache=undefined;this.computerSettingsRawCache=undefined;this.computerExecutionSettingsCache=undefined;this.computerFeaturePolicyCache.clear();}
    if(this.computerSettingsCache)return this.computerSettingsCache;
    const rawSettings=this.readComputerSettingsRaw(),settings=this.readComputerExecutionSettings();
    const revision='"sha256:'+createHash("sha256").update(JSON.stringify([definition.digest,rawSettings===undefined?{absent:true}:{present:true,value:rawSettings}])).digest("hex")+'"';
    return this.computerSettingsCache={settings,rawSettings,revision,schema:definition.schema,defaults:definition.defaults,definitionDigest:definition.digest,diagnostics:definition.diagnose(settings)};
  }

    patchComputerSettings(patch: unknown, expectedRevision: string, restorePaths: readonly string[] = []): ComputerSettingsRead {
    withFileLockSync(`${this.managerConfigPath}.lock`,()=>{
      const definition=this.getComputerSettingsDefinition(),current=this.readComputerSettings(true);
      if(current.revision!==expectedRevision)throw Object.assign(new Error("Computer settings revision conflict. Read the original computer-settings before merging."),{code:"COMPUTER_SETTINGS_CONFLICT"});
      const config=this.readManagerConfig(true);
      this.writeManagerConfig({...config,computerSettings:definition.patchRaw(this.readComputerSettingsRaw(),patch,restorePaths)});
    });
    return this.readComputerSettings();
  }

  refreshManagerConfig(): ManagerConfig {
    this.computerSettingsCache = undefined;this.computerSettingsRawCache = undefined;this.computerExecutionSettingsCache = undefined;
    this.computerFeaturePolicyCache.clear();
    const cfg = this.readManagerConfig();
    this.routeRoot = cfg.routeDir ?? process.env.ROUTE_DIR ?? path.join("data", "route");
    this.rolesRoot = cfg.rolesDir ?? process.env.ROLES_DIR ?? path.join("data", "roles");
    return cfg;
  }

  writeManagerConfig(cfg: ManagerConfig): void {
    if (!Object.hasOwn(cfg,"computerSettings")) {
      const saved = this.readManagerConfig().computerSettings;
      if (saved !== undefined) cfg = {...cfg,computerSettings:saved};
    }
    this.computerSettingsCache = undefined;this.computerSettingsRawCache = undefined;this.computerExecutionSettingsCache = undefined;
    this.computerFeaturePolicyCache.clear();
    const existed = fs.existsSync(this.managerConfigPath);
    try {
      fs.mkdirSync(path.dirname(this.managerConfigPath), { recursive: true });
      fs.writeFileSync(this.managerConfigPath, JSON.stringify(cfg, null, 2), "utf8");
    } catch (error) {
      recordDataMutationAudit({
        level: "error",
        group: "config",
        event: "manager_config_write_failed",
        owner: "config-repository",
        action: existed ? "replace" : "create",
        target: { type: "manager-config", id: "manager" },
        dataSource: { kind: "file", id: "data/manager.json" },
        outcome: "failed",
        error
      });
      throw error;
    }
    recordDataMutationAudit({
      group: "config",
      event: "manager_config_written",
      owner: "config-repository",
      action: existed ? "replace" : "create",
      target: { type: "manager-config", id: "manager" },
      dataSource: { kind: "file", id: "data/manager.json" },
      outcome: "committed",
      changes: Object.keys(cfg).sort().map(field => ({ field }))
    });
    this.routeRoot = cfg.routeDir ?? process.env.ROUTE_DIR ?? path.join("data", "route");
    this.rolesRoot = cfg.rolesDir ?? process.env.ROLES_DIR ?? path.join("data", "roles");
  }

  ensureDataDirs(): void {
    const exampleDataDir = path.join(this.rootDir, "examples", "data");
    const exampleManagerConfig = path.join(exampleDataDir, "manager.json");
    if (!fs.existsSync(this.managerConfigPath) && fs.existsSync(exampleManagerConfig)) {
      fs.mkdirSync(path.dirname(this.managerConfigPath), { recursive: true });
      fs.copyFileSync(exampleManagerConfig, this.managerConfigPath, fs.constants.COPYFILE_EXCL);
      recordDataMutationAudit({
        group: "config",
        event: "default_manager_config_installed",
        owner: "config-repository",
        action: "install-default",
        target: { type: "manager-config", id: "manager" },
        dataSource: { kind: "file", id: "data/manager.json" },
        outcome: "committed"
      });
      this.refreshManagerConfig();
    }
    if (this.domainRoot("roles").value && !fs.existsSync(this.rolesRoot) && fs.existsSync(path.join(exampleDataDir, "roles"))) {
      fs.mkdirSync(path.dirname(this.rolesRoot), { recursive: true });
      fs.cpSync(path.join(exampleDataDir, "roles"), this.rolesRoot, { recursive: true, force: false, errorOnExist: false });
      recordDataMutationAudit({
        group: "persona",
        event: "default_roles_installed",
        owner: "config-repository",
        action: "install-default",
        target: { type: "role-catalog", id: "roles" },
        dataSource: { kind: "file", id: "data/roles" },
        outcome: "committed"
      });
    }
    if (this.domainRoot("route").value && !fs.existsSync(this.routeRoot) && fs.existsSync(path.join(exampleDataDir, "route"))) {
      fs.mkdirSync(path.dirname(this.routeRoot), { recursive: true });
      fs.cpSync(path.join(exampleDataDir, "route"), this.routeRoot, { recursive: true, force: false, errorOnExist: false });
      recordDataMutationAudit({
        group: "route",
        event: "default_routes_installed",
        owner: "config-repository",
        action: "install-default",
        target: { type: "route-catalog", id: "routes" },
        dataSource: { kind: "file", id: "data/route" },
        outcome: "committed"
      });
    }
    if (this.domainRoot("roles").value) fs.mkdirSync(this.rolesRoot, { recursive: true });
    if (this.domainRoot("route").value) fs.mkdirSync(this.routeRoot, { recursive: true });
    // Do not synchronously traverse and rewrite every role on Manager startup.
    // rolesRoot may be NAS-backed; a broad legacy migration here can prevent the
    // local control-plane listener from ever coming up. Call migrateLegacyConfigs
    // only from an explicit maintenance/migration workflow.
  }

  async ensureDataDirsAsync(): Promise<void> {
    const exists = async (target: string): Promise<boolean> => {
      try {
        await fs.promises.access(target);
        return true;
      } catch {
        return false;
      }
    };
    const exampleDataDir = path.join(this.rootDir, "examples", "data");
    const exampleManagerConfig = path.join(exampleDataDir, "manager.json");
    if (!await exists(this.managerConfigPath) && await exists(exampleManagerConfig)) {
      await fs.promises.mkdir(path.dirname(this.managerConfigPath), { recursive: true });
      let copied = false;
      try {
        await fs.promises.copyFile(exampleManagerConfig, this.managerConfigPath, fs.constants.COPYFILE_EXCL);
        copied = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      if (copied) {
        recordDataMutationAudit({
          group: "config",
          event: "default_manager_config_installed",
          owner: "config-repository",
          action: "install-default",
          target: { type: "manager-config", id: "manager" },
          dataSource: { kind: "file", id: "data/manager.json" },
          outcome: "committed"
        });
      }
      this.refreshManagerConfig();
    }
    if (this.domainRoot("roles").value && !await exists(this.rolesRoot) && await exists(path.join(exampleDataDir, "roles"))) {
      await fs.promises.mkdir(path.dirname(this.rolesRoot), { recursive: true });
      await fs.promises.cp(path.join(exampleDataDir, "roles"), this.rolesRoot, {
        recursive: true,
        force: false,
        errorOnExist: false
      });
      recordDataMutationAudit({
        group: "persona",
        event: "default_roles_installed",
        owner: "config-repository",
        action: "install-default",
        target: { type: "role-catalog", id: "roles" },
        dataSource: { kind: "file", id: "data/roles" },
        outcome: "committed"
      });
    }
    if (this.domainRoot("route").value && !await exists(this.routeRoot) && await exists(path.join(exampleDataDir, "route"))) {
      await fs.promises.mkdir(path.dirname(this.routeRoot), { recursive: true });
      await fs.promises.cp(path.join(exampleDataDir, "route"), this.routeRoot, {
        recursive: true,
        force: false,
        errorOnExist: false
      });
      recordDataMutationAudit({
        group: "route",
        event: "default_routes_installed",
        owner: "config-repository",
        action: "install-default",
        target: { type: "route-catalog", id: "routes" },
        dataSource: { kind: "file", id: "data/route" },
        outcome: "committed"
      });
    }
    await Promise.all([
      ...(this.domainRoot("roles").value ? [fs.promises.mkdir(this.rolesRoot, { recursive: true })] : []),
      ...(this.domainRoot("route").value ? [fs.promises.mkdir(this.routeRoot, { recursive: true })] : [])
    ]);
  }

  get managerPort(): number {
    return this.currentManagerPort;
  }

  setManagerPort(port: number): void {
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
      throw new Error(`Manager port must be an integer from 1 to 65535; received ${port}.`);
    }
    this.currentManagerPort = port;
  }

  adapterConfigPath(configName: string): string {
    return resolveAdapterConfigPath(this.routeRoot, configName);
  }

  readRoleMessageConfig(roleId: string | undefined, agentRoleDeviceId?: string): Partial<GatewayDefinition> {
    if (normalizeRemotePersonaReference({ agentRoleId: roleId, agentRoleDeviceId }).agentRoleDeviceId) return {};
    const safeRoleId = sanitizeRoleId(roleId);
    if (!safeRoleId) return {};
    return readPersonaConfigFragment(this.personaConfigPath(safeRoleId), { gatewayProjection: true });
  }

  async readRoleMessageConfigAsync(roleId: string | undefined, agentRoleDeviceId?: string): Promise<Partial<GatewayDefinition>> {
    if (normalizeRemotePersonaReference({ agentRoleId: roleId, agentRoleDeviceId }).agentRoleDeviceId) return {};
    const safeRoleId = sanitizeRoleId(roleId);
    if (!safeRoleId) return {};
    return readPersonaConfigFragmentAsync(this.personaConfigPath(safeRoleId), { gatewayProjection: true });
  }

  personaConfigPath(roleId: string): string {
    return resolvePersonaConfigPath(this.rolesRoot, roleId);
  }

  writePersonaConfig(
    roleId: string,
    fragment: Pick<
      GatewayDefinition,
      "automationRules" | "notificationRules" | "recentMessageLimit" | "recentMessageLimits" | "speechTriggerKeywords" | "languageStyle" | "codexHooks"
    >
  ): void {
    for (const rule of fragment.automationRules ?? []) {
      if (rule.action.type === "deliver_agent") {
        if (!rule.action.target) throw new Error("Agent delivery target is required; migrate legacy rules before saving.");
        validateAgentDeliveryTarget(normalizeAgentDeliveryTarget(rule.action.target));
      }
    }
    writePersonaConfigFile(this.personaConfigPath(roleId), {
      ...fragment,
      automationRules: fragment.automationRules === undefined
        ? undefined
        : ensureDefaultPersonaAutomations(fragment.automationRules),
      notificationRules: fragment.notificationRules === undefined
        ? undefined
        : ensureDefaultPersonaRules(mergeNotificationRules(fragment.notificationRules))
    });
  }

  private configPathValue(value: unknown): string | undefined {
    return toPersistedProjectPath(value, this.rootDir);
  }

  migrateLegacyConfigs(embeddedConnections?: ReadonlyMap<string, string>): void {
    const explicitTargets = new Map<string, Set<string>>();
    if (fs.existsSync(this.rolesRoot)) for (const entry of fs.readdirSync(this.rolesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = this.personaConfigPath(entry.name);
      if (!fs.existsSync(file)) continue;
      const persona = JSON.parse(fs.readFileSync(file, "utf8"));
      const key = Object.hasOwn(persona, "automationRules") ? "automationRules" : "notificationRules";
      if (Object.hasOwn(persona, key) && !Array.isArray(persona[key])) {
        throw new Error(`Invalid ${key} in personaConfig.json for ${entry.name}. Repair the rule list before upgrading.`);
      }
      explicitTargets.set(entry.name, new Set((persona.automationRules ?? []).filter((rule: any) => rule.action?.target !== undefined).map((rule: any) => rule.id)));
    }
    migrateLegacyConfigs({
      routeRoot: this.routeRoot, rolesRoot: this.rolesRoot,
      onImportedTarget(roleId, ruleId, sources) {
        // A moved connection can be the only owner before personaConfig.json exists.
        // Match its original source after rule selection and ID disambiguation.
        const source = embeddedConnections?.get(roleId);
        if (!source || !sources.includes(source)) return;
        const ids = explicitTargets.get(roleId) ?? new Set<string>();
        ids.add(ruleId);
        explicitTargets.set(roleId, ids);
      }
    });
    const routesByRole = new Map<string, string[]>();
    if (fs.existsSync(this.routeRoot)) for (const entry of fs.readdirSync(this.routeRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = this.adapterConfigPath(entry.name);
      if (!fs.existsSync(file)) continue;
      const route = JSON.parse(fs.readFileSync(file, "utf8"));
      const roleId = sanitizeRoleId(route.agentRoleId);
      if (!roleId || route.agentRoleDeviceId || !fs.existsSync(this.personaConfigPath(roleId))) continue;
      routesByRole.set(roleId, [...routesByRole.get(roleId) ?? [], file]);
    }
    for (const [roleId, routePaths] of routesByRole) migrateAgentDeliveryFiles({
      personaPath: this.personaConfigPath(roleId), routePaths, apply: true,
      explicitTargetRuleIds: explicitTargets.get(roleId) ?? new Set()
    });
  }

  normalize(definition: GatewayDefinition): GatewayDefinition {
    const { agentRoleDeviceId } = normalizeRemotePersonaReference(definition);
    const localDefinition = agentRoleDeviceId
      ? this.adapterConfigItem(definition) as GatewayDefinition
      : definition;
    return normalizeGatewayDefinition(localDefinition, {
      managerPort: this.managerPort,
      routeDataDir: (configName) => path.relative(this.rootDir, routeFolderPath(this.routeRoot, configName)).replace(/\\/g, "/"),
      rolesDir: path.relative(this.rootDir, this.rolesRoot).replace(/\\/g, "/"),
      normalizeAgentAdapters,
      normalizePipeline: (pipeline) => normalizePipelineDefinition(pipeline) as GatewayDefinition["pipeline"]
    });
  }

  private readAdapterFile(file: string): (Partial<GatewayDefinition> & { runtimeId?: string }) | null {
    try {
      return migrateLegacyCopilotThreadName(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  private projectAdapter(raw: Partial<GatewayDefinition>, configName: string): GatewayDefinition {
    const { agentRoleDeviceId } = normalizeRemotePersonaReference(raw);
    const role = this.readRoleMessageConfig(raw.agentRoleId, agentRoleDeviceId);
    const projected = this.normalize({
      ...raw, ...role, id: configName, configName, agentRoleDeviceId
    } as GatewayDefinition);
    const constraint = bindingConstraint(raw, role);
    if (constraint) projected.roleBindingConstraint = constraint;
    else delete projected.roleBindingConstraint;
    return projected;
  }

  readLegacyConnection(configName: string): GatewayDefinition | null {
    const raw = this.readAdapterFile(this.adapterConfigPath(configName));
    return raw && this.projectAdapter({ ...raw, roleConnection: undefined }, configName);
  }

  readRoleConnection(roleId: string): GatewayDefinition | null {
    const raw = this.readAdapterFile(roleConnectionConfigPath(this.rolesRoot, roleId));
    if (!raw) return null;
    const { runtimeId = sanitizeConfigName(roleId), ...settings } = raw;
    if (!runtimeId || sanitizeConfigName(runtimeId) !== runtimeId) throw new Error("Invalid role connection runtime ID.");
    return this.projectAdapter({
      ...settings, agentRoleId: roleId, agentRoleDeviceId: undefined, roleConnection: true
    }, runtimeId);
  }

  readConfig({ createDirectories = true } = {}): GatewayConfigFile {
    if (createDirectories) this.ensureDataDirs();
    const directories = (root: string) => fs.existsSync(root)
      ? fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
      : [];
    const gateways = new Map<string, GatewayDefinition>();
    for (const name of directories(this.routeRoot)) {
      if (sanitizeConfigName(name) !== name) continue;
      const legacy = this.readLegacyConnection(name);
      if (legacy) gateways.set(legacy.id, legacy);
    }
    for (const roleId of directories(this.rolesRoot)) {
      if (sanitizeRoleId(roleId) !== roleId) continue;
      const connection = this.readRoleConnection(roleId);
      if (!connection) continue;
      const existing = gateways.get(connection.id);
      if (existing) throw new Error(`Duplicate connection runtime ID: ${connection.id}`);
      gateways.set(connection.id, connection);
    }
    return { gateways: [...gateways.values()] };
  }

  private removeConfigFilesMissingFrom(activeConfigNames: Set<string>): void {
    if (!fs.existsSync(this.routeRoot)) return;
    for (const routeEntry of fs.readdirSync(this.routeRoot, { withFileTypes: true })) {
      if (!routeEntry.isDirectory() || !sanitizeRoleId(routeEntry.name)) continue;
      const configName = sanitizeConfigName(routeEntry.name);
      if (!configName || activeConfigNames.has(configName)) continue;
      const configPath = this.adapterConfigPath(configName);
      if (fs.existsSync(configPath)) {
        try { fs.unlinkSync(configPath); } catch { /* non-fatal */ }
      }
    }
  }

  writeConfig(
    config: GatewayConfigFile,
    scope?: { configName: string; previousId: string },
    current: readonly GatewayDefinition[] = this.readConfig({ createDirectories: false }).gateways
  ): GatewayConfigFile {
    if (!Array.isArray(config.gateways)) throw new Error("routes must be an array");
    for (const gateway of config.gateways) {
      const configName = resolveRouteIdentity(gateway).configName;
      if (scope && configName !== scope.configName) continue;
      for (const rule of gateway.automationRules ?? []) {
        if (rule.action.type === "deliver_agent") {
          if (!rule.action.target) throw new Error("Agent delivery target is required; migrate legacy rules before saving.");
          validateAgentDeliveryTarget(normalizeAgentDeliveryTarget(rule.action.target));
        }
      }
    }
    const normalized = { gateways: config.gateways.map((definition) => this.normalize(definition)) };
    const selected = scope
      ? normalized.gateways.filter(item => resolveRouteIdentity(item).configName === scope.configName)
      : normalized.gateways;
    assertConnectorRoleChanges(current, selected, scope?.previousId);
    const ownedConnections = new Map(current.filter(item => item.roleConnection).map(item => [item.id, item]));
    if (scope && scope.previousId !== scope.configName && ownedConnections.has(scope.previousId)) {
      throw new Error("A role connection's runtime ID cannot be renamed.");
    }
    const roleCounts = new Map<string, number>();
    for (const item of normalized.gateways) {
      if (item.agentRoleId && !item.agentRoleDeviceId && !item.messageServiceConnection) {
        roleCounts.set(item.agentRoleId, (roleCounts.get(item.agentRoleId) ?? 0) + 1);
      }
    }
    for (const item of normalized.gateways) {
      const existing = ownedConnections.get(item.id);
      if (existing && (!item.roleConnection || existing.agentRoleId !== item.agentRoleId)) {
        throw new Error("Manage this connection in its role configuration.");
      }
      if (item.roleConnection && (item.messageServiceConnection || !item.agentRoleId || item.agentRoleDeviceId || roleCounts.get(item.agentRoleId) !== 1)) {
        throw new Error("A role connection must be the only connection for its local role.");
      }
    }
    autoAssignGatewayPorts(normalized.gateways, this.managerPort);
    validateGatewayPortConflicts(normalized.gateways);
    const savedById = new Map(current.map(item => [item.id, item]));
    const activeConfigNames = new Set<string>();
    // Read and validate each selected connector before writing any member of a batch.
    const pending: Array<{
      definition: GatewayDefinition;
      configName: string;
      oldConfigName?: string;
      adapter: Partial<GatewayDefinition>;
    }> = [];
    for (let i = 0; i < normalized.gateways.length; i += 1) {
      const definition = normalized.gateways[i];
      const raw = config.gateways[i];
      const previous = savedById.get(scope?.previousId || raw.id) ?? savedById.get(definition.id);
      const oldConfigName = previous && (sanitizeConfigName(previous.configName) || previous.id);
      const configName = sanitizeConfigName(definition.configName) || definition.id;
      activeConfigNames.add(configName);
      if (scope && configName !== scope.configName) continue;
      const settings = this.adapterConfigItem(definition);
      // There is no previous account on creation. Without this explicit empty
      // list the next read would generate a new delivery to the primary Agent.
      if (!previous && definition.messageServiceConnection && !definition.agentRoleId && !definition.agentRoleDeviceId
        && Array.isArray(raw.automationRules) && !raw.automationRules.length
        && (definition.messageAdapters?.length || !hasDraftViews(raw))) {
        settings.automationRules = [];
      }
      if (previous && oldConfigName && !previous.agentRoleDeviceId) {
        this.keepStoredConnectorSettings(previous, oldConfigName, definition, settings);
      }
      // Detachment removes the role's rules. An existing endpoint must not then
      // silently acquire the primary recipient of a brand-new account.
      if ((definition.messageServiceConnection || previous?.messageServiceConnection)
        && !definition.agentRoleId && !definition.agentRoleDeviceId
        && (previous?.agentRoleId || previous?.agentRoleDeviceId)
        && (previous.messageAdapters?.length || definition.messageAdapters?.length)) {
        settings.automationRules = [];
        normalized.gateways[i] = this.normalize({ ...definition, automationRules: [], speechTriggerKeywords: [] });
      }
      pending.push({ definition, configName, oldConfigName, adapter: settings });
    }
    for (const { definition, configName, oldConfigName, adapter } of pending) {
      if (definition.roleConnection) {
        const roleId = definition.agentRoleId!;
        const {
          id: _id, name: _name, routeName: _routeName, configName: _configName,
          agentRoleId: _roleId, agentRoleDeviceId: _device, roleConnection: _owner,
          ...settings
        } = adapter;
        const target = roleConnectionConfigPath(this.rolesRoot, roleId);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        atomicWriteFileSync(target, JSON.stringify({
          ...(configName !== sanitizeConfigName(roleId) ? { runtimeId: configName } : {}),
          ...settings
        }, null, 2));
        const legacy = this.adapterConfigPath(oldConfigName || configName);
        if (fs.existsSync(legacy)) fs.unlinkSync(legacy);
        continue;
      }
      const configPath = this.adapterConfigPath(configName);
      atomicWriteFileSync(configPath, JSON.stringify(adapter, null, 2));
      if (oldConfigName && oldConfigName !== configName) {
        const oldConfigPath = this.adapterConfigPath(oldConfigName);
        if (path.relative(configPath, oldConfigPath) && fs.existsSync(oldConfigPath)) fs.unlinkSync(oldConfigPath);
      }
    }
    // Role-owned data is committed only through the independent role configuration owner.
    if (!scope) {
      this.removeConfigFilesMissingFrom(activeConfigNames);
      for (const [id, item] of ownedConnections) {
        if (!activeConfigNames.has(id)) fs.unlinkSync(roleConnectionConfigPath(this.rolesRoot, item.agentRoleId!));
      }
    }
    return normalized;
  }

  // Check persisted ownership while preparing the whole batch. A normalized
  // draft may contain generated defaults, stale role views or no rules at all.
  private keepStoredConnectorSettings(
    previous: GatewayDefinition, name: string, next: GatewayDefinition, settings: Partial<GatewayDefinition>
  ): void {
    const roleId = previous.agentRoleId;
    const file = previous.roleConnection && roleId
      ? roleConnectionConfigPath(this.rolesRoot, roleId) : this.adapterConfigPath(name);
    const saved: StoredConnector | null = this.readAdapterFile(file);
    if (!saved) return;
    const storedOwner = normalizeRemotePersonaReference(saved);
    if (storedOwner.agentRoleDeviceId) return;
    // Recheck the original file even when a client omits or changes the read-only hint.
    let keep: readonly (keyof StoredConnector)[] = accountFields;
    if (roleId) {
      if (!legacyRoleFields.some(key => Object.hasOwn(saved, key))) return;
      keep = embeddedFields(saved, this.readRoleMessageConfig(roleId));
      if (!keep.length) return;
      assertConnectorRoleChange({ id: name, agentRoleId: roleId, roleBindingConstraint: "legacy" }, next);
    } else {
      if (storedOwner.agentRoleId) return;
      if (next.agentRoleId || next.agentRoleDeviceId) {
        assertConnectorRoleChange({ id: name, roleBindingConstraint: bindingConstraint(saved, {}) }, next);
        return;
      }
      // Removing a stale view must not activate a former role's rules.
      if (!Array.isArray(saved.automationRules) && hasUnresolvedRoleProjection(saved)) {
        if (saved.automationRules !== undefined) throw new Error("Review the invalid automation list before saving this account.");
        settings.automationRules = [];
      }
    }
    for (const key of keep) {
      if (Object.hasOwn(saved, key)) Object.assign(settings, { [key]: saved[key] });
    }
  }

  private adapterConfigItem(definition: GatewayDefinition): Partial<GatewayDefinition> {
    const {
      roleBindingConstraint: _derivedConstraint,
      routeProfiles: _routeProfiles,
      dataDir: _dataDir,
      rabiLinkRelayEnabled: _rabiLinkRelayEnabled,
      rabiLinkRelayUrl: _rabiLinkRelayUrl,
      rabiLinkRelayToken: _rabiLinkRelayToken,
      rabiLinkRelayDeviceId: _rabiLinkRelayDeviceId,
      rabiLinkRelayClaimWaitMs: _rabiLinkRelayClaimWaitMs,
      rabiLinkRelayReplyIdleTimeoutMs: _rabiLinkRelayReplyIdleTimeoutMs,
      ...adapterOnly
    } = removePersonaOwnedGatewayConfig(definition);
    return {
      ...adapterOnly,
      ...(!definition.agentRoleId ? { codexHooks: definition.codexHooks } : {}),
      remoteAgentDefaultCwd: this.configPathValue(adapterOnly.remoteAgentDefaultCwd),
      codexCwd: this.configPathValue(adapterOnly.codexCwd),
      copilotCwd: this.configPathValue(adapterOnly.copilotCwd),
      rolesDir: this.configPathValue(adapterOnly.rolesDir),
      routesDir: this.configPathValue(adapterOnly.routesDir),
      napcatInstances: Array.isArray(adapterOnly.napcatInstances)
        ? adapterOnly.napcatInstances.map((instance) => ({
            ...instance,
            workingDir: this.configPathValue(instance.workingDir)
          }))
        : adapterOnly.napcatInstances
    };
  }
}
