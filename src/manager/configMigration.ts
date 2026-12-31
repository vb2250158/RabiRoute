import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  ensureDefaultPersonaRules,
  normalizeGatewayDefinition,
  ensureDefaultPersonaAutomations,
  mergePersonaAutomationRules,
  normalizeOptionalTemplate,
  normalizePersonaAutomationRules,
  projectGatewayAutomationRules,
  normalizeCodexHookSettings,
  normalizeRecentMessageLimits,
  normalizeSpeechTriggerKeywords,
  notificationRulesFromPersonaAutomations,
  personaAutomationRulesFromNotificationRules,
  type GatewayDefinition,
  type NotificationRuleDefinition,
  type RecentMessageLimits,
  type PersonaAutomationRuleDefinition,
  gatewayAdapterTypes
} from "../shared/gatewayConfigModel.js";
import { normalizeLanguageStyleBinding } from "../shared/languageStyle.js";
import {
  sanitizeConfigName,
  sanitizeRoleId
} from "../shared/routeIdentity.js";
import {
  adapterConfigPath,
  personaConfigPath,
  roleMessageConfigPath,
  routesConfigPath
} from "../shared/routePaths.js";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";
import { normalizeAgentRoleDeviceId } from "../shared/remotePersonaReference.js";

export type ConfigMigrationOptions = {
  routeRoot: string;
  rolesRoot: string;
  onImportedTarget?(roleId: string, ruleId: string, sources: readonly string[]): void;
};

type JsonObject = Record<string, unknown>;

export type PersonaConfigFragment = Pick<
  GatewayDefinition,
  "automationRules" | "notificationRules" | "recentMessageLimit" | "recentMessageLimits" | "speechTriggerKeywords" | "languageStyle" | "codexHooks"
>;

function isJsonObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function readJsonFile(filePath: string): unknown {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

export async function readJsonFileAsync(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.promises.readFile(filePath, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

export function extractNotificationRules(value: unknown): NotificationRuleDefinition[] | undefined {
  if (!isJsonObject(value)) return undefined;
  // A top-level list, including [], supersedes old per-connection copies.
  if (value.notificationRules !== undefined) {
    return Array.isArray(value.notificationRules) ? value.notificationRules as NotificationRuleDefinition[] : [];
  }

  const configs = Array.isArray(value.configs) ? value.configs : [];
  const best = configs
    .filter(isJsonObject)
    .sort((a, b) => ((b.notificationRules as unknown[])?.length ?? 0) - ((a.notificationRules as unknown[])?.length ?? 0))[0];
  return Array.isArray(best?.notificationRules) && best.notificationRules.length > 0
    ? best.notificationRules as NotificationRuleDefinition[]
    : undefined;
}

export function mergeNotificationRules(...ruleSets: Array<NotificationRuleDefinition[] | undefined>): NotificationRuleDefinition[] {
  const merged: NotificationRuleDefinition[] = [];
  const seen = new Set<string>();
  for (const rules of ruleSets) {
    for (const rule of rules ?? []) {
      const key = rule.id || JSON.stringify([rule.routeKinds ?? [], rule.name ?? "", rule.regex ?? ""]);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(rule);
    }
  }
  return merged;
}

function defaultPersonaRules(rules: NotificationRuleDefinition[] | undefined): NotificationRuleDefinition[] {
  const next = ensureDefaultPersonaRules(rules);
  const rolePanelIndex = next.findIndex((rule) => rule.id === "role-panel-message");
  if (rolePanelIndex >= 0 && rolePanelIndex < next.length - 1) {
    const [rolePanelRule] = next.splice(rolePanelIndex, 1);
    next.push(rolePanelRule);
  }
  return next;
}

export function personaConfigFragmentFromValue(parsed: unknown, options: { gatewayProjection?: boolean } = {}): Partial<GatewayDefinition> {
  if (options.gatewayProjection && isJsonObject(parsed)) parsed = { ...parsed, automationRules: projectGatewayAutomationRules(parsed.automationRules) };
  const hasAutomations = isJsonObject(parsed) && parsed.automationRules !== undefined;
  const rules = hasAutomations ? undefined : extractNotificationRules(parsed);
  const fragment: Partial<GatewayDefinition> = {};
  const defaultMessageTemplate = options.gatewayProjection && isJsonObject(parsed)
    ? normalizeOptionalTemplate(parsed.defaultMessageDeliveryTemplate)?.trim()
    : undefined;
  if (isJsonObject(parsed)) {
    if (parsed.automationScheduleSchemaVersion === 1) fragment.automationScheduleSchemaVersion = 1;
    const configured = hasAutomations
      ? (Array.isArray(parsed.automationRules) ? parsed.automationRules : [])
      : personaAutomationRulesFromNotificationRules(rules);
    fragment.automationRules = ensureDefaultPersonaAutomations(configured);
    // Resolve inheritance only when building the gateway's executable rules.
    // Editable role rules keep their original (possibly empty) template.
    if (defaultMessageTemplate) {
      fragment.automationRules = fragment.automationRules.map(rule =>
        rule.trigger.type === "message" && rule.action.type === "deliver_agent" && !rule.action.template?.trim()
          ? { ...rule, action: { ...rule.action, template: defaultMessageTemplate } }
          : rule);
    }
    if (isJsonObject(parsed.recentMessageLimits) || parsed.recentMessageLimit != null) {
      fragment.recentMessageLimits = normalizeRecentMessageLimits(
        parsed.recentMessageLimits,
        parsed.recentMessageLimit
      );
    }
    if (Array.isArray(parsed.speechTriggerKeywords)) {
      fragment.speechTriggerKeywords = normalizeSpeechTriggerKeywords(parsed.speechTriggerKeywords);
    }
    if (parsed.codexHooks != null) {
      fragment.codexHooks = normalizeCodexHookSettings(parsed.codexHooks);
    }
    if (parsed.languageStyle != null) {
      fragment.languageStyle = normalizeLanguageStyleBinding(parsed.languageStyle);
    }
  }
  if (hasAutomations || rules) {
    fragment.notificationRules = !defaultMessageTemplate && rules?.length
      ? defaultPersonaRules(rules)
      : notificationRulesFromPersonaAutomations(fragment.automationRules);
  }
  return fragment;
}

export function readPersonaConfigFragment(personaConfigPath: string, options: { gatewayProjection?: boolean } = {}): Partial<GatewayDefinition> {
  return personaConfigFragmentFromValue(readJsonFile(personaConfigPath), options);
}

export async function readPersonaConfigFragmentAsync(personaConfigPath: string, options: { gatewayProjection?: boolean } = {}): Promise<Partial<GatewayDefinition>> {
  return personaConfigFragmentFromValue(await readJsonFileAsync(personaConfigPath), options);
}

function normalizedPersonaConfigValue(
  existing: unknown,
  fragment: PersonaConfigFragment,
  options: { materializeDefaults?: boolean; scheduleSchemaVersion?: 1 } = {}
): JsonObject {
  const raw = isJsonObject(existing) ? existing : {};
  const {
    configs: _configs,
    recentMessageLimit: legacyRecentMessageLimit,
    recentMessageLimits: existingRecentMessageLimits,
    speechTriggerKeywords: existingSpeechTriggerKeywords,
    languageStyle: existingLanguageStyle,
    codexHooks: existingHooks,
    automationRules: existingAutomationRules,
    notificationRules: existingNotificationRules,
    ...base
  } = raw;
  const rules = fragment.notificationRules
    ?? extractNotificationRules({ notificationRules: existingNotificationRules });
  const recentMessageLimits = fragment.recentMessageLimits ?? existingRecentMessageLimits;
  const recentMessageLimit = fragment.recentMessageLimit ?? legacyRecentMessageLimit;
  const speechTriggerKeywords = fragment.speechTriggerKeywords ?? existingSpeechTriggerKeywords;
  const languageStyle = fragment.languageStyle ?? existingLanguageStyle;
  const configuredAutomations = normalizePersonaAutomationRules(fragment.automationRules ?? existingAutomationRules);
  const automationRules = ensureDefaultPersonaAutomations(Array.isArray(fragment.automationRules ?? existingAutomationRules)
    ? configuredAutomations
    : personaAutomationRulesFromNotificationRules(rules));
  const materializeDefaults = options.materializeDefaults !== false;
  return {
    ...base,
    ...(options.scheduleSchemaVersion ? { automationScheduleSchemaVersion: options.scheduleSchemaVersion } : {}),
    ...((fragment.codexHooks ?? existingHooks) != null
      ? { codexHooks: normalizeCodexHookSettings(fragment.codexHooks ?? existingHooks) }
      : {}),
    ...(materializeDefaults || isJsonObject(recentMessageLimits) || recentMessageLimit != null
      ? { recentMessageLimits: normalizeRecentMessageLimits(recentMessageLimits, recentMessageLimit) }
      : {}),
    ...(materializeDefaults || Array.isArray(speechTriggerKeywords)
      ? { speechTriggerKeywords: normalizeSpeechTriggerKeywords(speechTriggerKeywords) }
      : {}),
    ...(languageStyle != null ? { languageStyle: normalizeLanguageStyleBinding(languageStyle) } : {}),
    automationRules
  };
}

function writePersonaConfigValue(
  personaConfigPath: string,
  fragment: PersonaConfigFragment,
  options: { materializeDefaults?: boolean; scheduleSchemaVersion?: 1 } = {}
): void {
  const existing = readJsonFile(personaConfigPath);
  const next = normalizedPersonaConfigValue(existing, fragment, options);
  const roleId = path.basename(path.dirname(personaConfigPath));
  if (sameJson(existing, next)) {
    recordDataMutationAudit({
      group: "config",
      event: "persona_config_migration_unchanged",
      owner: "config-migration",
      action: "migrate-persona-config",
      target: { type: "persona", id: roleId },
      dataSource: { kind: "file", id: `roles/${roleId}/${path.basename(personaConfigPath)}` },
      outcome: "no_change"
    });
    return;
  }
  try {
    fs.mkdirSync(path.dirname(personaConfigPath), { recursive: true });
    fs.writeFileSync(personaConfigPath, JSON.stringify(next, null, 2), "utf8");
    recordDataMutationAudit({
      group: "config",
      event: "persona_config_migration_committed",
      owner: "config-migration",
      action: "migrate-persona-config",
      target: { type: "persona", id: roleId },
      dataSource: { kind: "file", id: `roles/${roleId}/${path.basename(personaConfigPath)}` },
      outcome: "committed",
      changes: Object.keys(next).sort().map(field => ({ field }))
    });
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "config",
      event: "persona_config_migration_failed",
      owner: "config-migration",
      action: "migrate-persona-config",
      target: { type: "persona", id: roleId },
      dataSource: { kind: "file", id: `roles/${roleId}/${path.basename(personaConfigPath)}` },
      outcome: "failed",
      error
    });
    throw error;
  }
}

export function writePersonaConfig(
  personaConfigPath: string,
  fragment: PersonaConfigFragment,
  options: { scheduleSchemaVersion?: 1 } = {}
): void {
  writePersonaConfigValue(personaConfigPath, fragment, options);
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

// Use the same owner for the actual upgrade and for the earlier schedule
// capture. Once a role has its own list, older files are only backups.
function hasRoleRuleList(value: unknown): boolean {
  return isJsonObject(value) && (value.automationRules !== undefined || value.notificationRules !== undefined);
}

function legacyRoleRules(rolesRoot: string, roleId: string): NotificationRuleDefinition[] | undefined {
  return mergeNotificationRules(
    extractNotificationRules(readJsonFile(roleMessageConfigPath(rolesRoot, roleId))),
    extractNotificationRules(readJsonFile(routesConfigPath(rolesRoot, roleId)))
  );
}

function profileOwner(profile: JsonObject, fallback: string): string {
  if (normalizeAgentRoleDeviceId(profile.agentRoleDeviceId) || (profile.messageServiceConnection === true && !profile.agentRoleId)) return "";
  return typeof profile.agentRoleId === "string" ? sanitizeRoleId(profile.agentRoleId) : fallback;
}

type LegacyConnectorFragment = { roleId: string; fragment: PersonaConfigFragment };

function legacySchedulesEnabled(raw: JsonObject, source: string): boolean {
  return raw.automationScheduleSchemaVersion === 1
    || gatewayAdapterTypes({ ...raw, id: source } as GatewayDefinition).includes("heartbeat");
}

function assertConnectorRuleList(value: JsonObject, source: string): void {
  const key = value.automationRules !== undefined ? "automationRules" : "notificationRules";
  if (value[key] !== undefined && !Array.isArray(value[key])) {
    throw new Error(`Invalid ${key} in connection ${source}. Repair the rule list before upgrading.`);
  }
}

/** Read each connector once. Its old display maps do not establish ownership. */
function connectorFragments(raw: JsonObject, source: string) {
  const fallback = sanitizeRoleId(raw.agentRoleId);
  const interval = Number(raw.heartbeatIntervalSeconds) || 900;
  const result: LegacyConnectorFragment[] = [];
  const profiles = (Array.isArray(raw.routeProfiles) ? raw.routeProfiles : []).filter(isJsonObject).map(profile => {
    const owner = profileOwner(profile, fallback);
    const id = sanitizeConfigName(profile.id) || source;
    // Compare an exact configured ID first. A real account name may contain "__".
    const local = owner && id !== source && id.startsWith(owner + "__") ? id.slice(owner.length + 2) : id;
    const names = new Set([id, local]);
    if (owner) {
      names.add(owner + "__" + local);
      if (local === source) names.add(owner);
    }
    return { profile, owner, names, primary: owner === fallback && local === source };
  });
  // Flattening a local owner consumes the root and every embedded profile.
  // A malformed list must not fall back to a retired notification projection.
  if (fallback || profiles.some(({ owner }) => owner)) {
    assertConnectorRuleList(raw, source);
    for (const { profile } of profiles) assertConnectorRuleList(profile, `${source}.routeProfiles`);
  }
  const speech = legacyConnectorSpeech(raw, fallback, source, profiles);
  const rootExplicit = Array.isArray(raw.automationRules);
  const mirrorManaged = profiles.some(({ profile, primary }) => primary
    && (Array.isArray(profile.automationRules) || profile.enabled === false));
  const claimed = new Map<string, Set<string>>();
  let scheduleAllowed: boolean | undefined;
  function add(roleId: string, value: JsonObject, settings: PersonaConfigFragment,
    options: { disabled?: boolean; mirror?: boolean; skipLegacy?: boolean } = {}) {
    if (!roleId) return;
    const explicit = Array.isArray(value.automationRules);
    const rules = explicit ? normalizePersonaAutomationRules(value.automationRules)
      : options.skipLegacy || !Array.isArray(value.notificationRules) ? []
      : personaAutomationRulesFromNotificationRules(value.notificationRules as NotificationRuleDefinition[], interval);
    const ids = claimed.get(roleId) ?? new Set<string>();
    claimed.set(roleId, ids);
    const automationRules: PersonaAutomationRuleDefinition[] = [];
    for (const rule of rules) {
      if (ids.has(rule.id)) continue;
      const enabled = !options.disabled && rule.enabled !== false;
      // The root list owns this connection. Preserve an explicitly paused standalone
      // entry for editing, without reviving active copies of removed rules.
      if (options.mirror && rootExplicit && (!explicit || enabled)) continue;
      ids.add(rule.id);
      const matches = !rule.sourceRouteIds?.length || rule.sourceRouteIds.includes(source);
      const allowed = rule.trigger.type !== "schedule" || (scheduleAllowed ??= legacySchedulesEnabled(raw, source));
      automationRules.push({ ...rule, enabled: enabled && matches && allowed,
        sourceRouteIds: matches ? [source] : rule.sourceRouteIds });
    }
    result.push({ roleId, fragment: { ...settings, automationRules } });
  }
  add(fallback, raw, {
    languageStyle: raw.languageStyle != null ? normalizeLanguageStyleBinding(raw.languageStyle) : undefined,
    codexHooks: raw.codexHooks != null ? normalizeCodexHookSettings(raw.codexHooks) : undefined,
    ...connectorSettings(raw)
  }, { skipLegacy: mirrorManaged });
  for (const { profile, owner, primary } of profiles) {
    add(owner, profile, connectorSettings(profile), { disabled: profile.enabled === false, mirror: primary });
  }
  if (isJsonObject(raw.roleNotificationRules)) {
    for (const [key, value] of Object.entries(raw.roleNotificationRules)) {
      if (!Array.isArray(value)) continue;
      const matches = profiles.filter(p => p.names.has(key));
      if (matches.some(({ profile }) => profile.enabled === false || Array.isArray(profile.automationRules))) continue;
      if (matches.length && new Set(matches.map(p => p.owner)).size !== 1) continue;
      const owner = matches[0]?.owner ?? fallback;
      if (!owner || (owner === fallback && rootExplicit)) continue;
      if (!matches.length && key !== source && key !== owner && key !== owner + "__" + source) continue;
      add(owner, { notificationRules: value }, {});
    }
  }
  return { fragments: result, speech };
}

function connectorSettings(raw: JsonObject): PersonaConfigFragment {
  return {
    recentMessageLimit: raw.recentMessageLimit == null ? undefined : Number(raw.recentMessageLimit),
    recentMessageLimits: isJsonObject(raw.recentMessageLimits) ? raw.recentMessageLimits as RecentMessageLimits : undefined
  };
}

type LegacySpeech = { mode?: "hot" | "keyword"; keywordLists: string[][] };

function legacyConnectorSpeech(raw: JsonObject, owner: string, source: string,
  profiles: Array<{ profile: JsonObject; primary: boolean }>): LegacySpeech {
  if (raw.speechPushMode !== "keyword" && !Array.isArray(raw.speechTriggerKeywords) && !profiles.some(({ profile }) =>
    profile.speechPushMode != null || Array.isArray(profile.speechTriggerKeywords))) return { keywordLists: [] };

  // An unowned or disabled projection cannot switch an active connection to hot delivery.
  const active = owner && (raw.enabled == null || raw.enabled === true)
    && gatewayAdapterTypes({ ...raw, id: source } as GatewayDefinition).includes("speech");
  const local = active ? profiles.filter(({ profile, primary }) => primary && (profile.enabled == null || profile.enabled === true)
    && (profile.configName == null || profile.configName === source)
    && (profile.id === source || (profile.id == null && profile.configName === source)
      || (profile.messageServiceConnection !== true && profile.id === owner + "__" + source)))
    .map(({ profile }) => profile) : [];
  const modes = local.map(item => item.speechPushMode ?? (Array.isArray(item.speechTriggerKeywords) ? "keyword" : undefined))
    .filter(mode => mode != null);
  const mode = raw.speechPushMode === "hot" || raw.speechPushMode === "keyword" ? raw.speechPushMode
    : modes.length && modes.every(value => value === "hot") ? "hot" : "keyword";
  const lists = !active ? [] : Array.isArray(raw.speechTriggerKeywords) ? [raw.speechTriggerKeywords]
    : local.flatMap(item => (mode !== "keyword" || item.speechPushMode !== "hot") && Array.isArray(item.speechTriggerKeywords)
        ? [item.speechTriggerKeywords] : []);
  // A live keyword connector with no words is silent. A dormant hot-mode
  // list from another connector may not supply new trigger words.
  if (active && mode === "keyword" && !lists.length) lists.push([]);
  return { mode, keywordLists: lists.map(normalizeSpeechTriggerKeywords) };
}

function mergeIntoPersona(rolesRoot: string, roleId: string, fragment: PersonaConfigFragment): void {
  if (!roleId) return;
  const filePath = personaConfigPath(rolesRoot, roleId);
  const existing = readJsonFile(filePath);
  const current = personaConfigFragmentFromValue(existing);
  const raw = isJsonObject(existing) ? existing : {};
  const hasCurrentLimits = isJsonObject(raw.recentMessageLimits) || raw.recentMessageLimit != null;
  const hasCurrentKeywords = Array.isArray(raw.speechTriggerKeywords);
  writePersonaConfig(filePath, {
    automationRules: mergePersonaAutomationRules(
      current.automationRules,
      fragment.automationRules,
      existing === undefined ? ensureDefaultPersonaAutomations(undefined) : []
    ),
    codexHooks: current.codexHooks ?? fragment.codexHooks,
    languageStyle: current.languageStyle ?? fragment.languageStyle,
    recentMessageLimits: hasCurrentLimits ? current.recentMessageLimits : fragment.recentMessageLimits,
    recentMessageLimit: hasCurrentLimits ? undefined : fragment.recentMessageLimit,
    speechTriggerKeywords: hasCurrentKeywords ? current.speechTriggerKeywords : fragment.speechTriggerKeywords
  });
}

function migrateRoleConfig(rolesRoot: string, roleId: string, materializeDefaults: boolean): void {
  const filePath = personaConfigPath(rolesRoot, roleId);
  const raw = readJsonFile(filePath);
  const current = personaConfigFragmentFromValue(raw);
  const owned = hasRoleRuleList(raw);
  const legacy = owned ? undefined : legacyRoleRules(rolesRoot, roleId);
  // Earlier notification-only roles had a built-in panel entry. Keep it when
  // migrating a populated list, without seeding an explicitly empty owner.
  const includePanel = !owned || (isJsonObject(raw) && raw.automationRules === undefined
    && Array.isArray(raw.notificationRules) && raw.notificationRules.length > 0);
  writePersonaConfigValue(filePath, {
    ...current,
    automationRules: mergePersonaAutomationRules(
      current.automationRules,
      personaAutomationRulesFromNotificationRules(legacy),
      includePanel ? ensureDefaultPersonaAutomations(undefined) : []
    )
  }, { materializeDefaults });
  for (const legacyPath of [roleMessageConfigPath(rolesRoot, roleId), routesConfigPath(rolesRoot, roleId)]) {
    if (fs.existsSync(legacyPath)) {
      try {
        fs.unlinkSync(legacyPath);
        recordDataMutationAudit({
          group: "config",
          event: "legacy_role_config_removed",
          owner: "config-migration",
          action: "remove-legacy-role-config",
          target: { type: "persona", id: roleId },
          dataSource: { kind: "file", id: `roles/${roleId}/${path.basename(legacyPath)}` },
          outcome: "committed"
        });
      } catch (error) {
        recordDataMutationAudit({
          level: "warn",
          group: "config",
          event: "legacy_role_config_remove_failed",
          owner: "config-migration",
          action: "remove-legacy-role-config",
          target: { type: "persona", id: roleId },
          dataSource: { kind: "file", id: `roles/${roleId}/${path.basename(legacyPath)}` },
          outcome: "failed",
          error
        });
      }
    }
  }
}

type LegacyAdapter = {
  configName: string;
  parsed: JsonObject;
  fragments: LegacyConnectorFragment[];
  speechPushMode?: LegacySpeech["mode"];
};

function hasLegacyFields(parsed: JsonObject, fallbackRoleId: string): boolean {
  return (fallbackRoleId && parsed.codexHooks != null)
    || (fallbackRoleId && parsed.languageStyle != null)
    || Array.isArray(parsed.automationRules)
    || Array.isArray(parsed.notificationRules)
    || parsed.roleNotificationRules != null
    || parsed.roleRouteNames != null
    || Array.isArray(parsed.routeProfiles)
    || parsed.recentMessageLimit != null
    || parsed.recentMessageLimits != null
    || parsed.speechTriggerKeywords != null;
}

function migrateAdapterConfig(options: ConfigMigrationOptions, { configName, parsed, fragments, speechPushMode }: LegacyAdapter): void {
  const configPath = adapterConfigPath(options.routeRoot, configName);
  if (!sameJson(readJsonFile(configPath), parsed)) throw new Error("Connection changed during migration: " + configName);
  const fallbackRoleId = sanitizeRoleId(parsed.agentRoleId);
  for (const { roleId, fragment } of fragments) mergeIntoPersona(options.rolesRoot, roleId, fragment);

  const {
    automationRules: _automationRules,
    notificationRules: _notificationRules,
    roleNotificationRules: _roleNotificationRules,
    roleRouteNames: _roleRouteNames,
    routeProfiles: _routeProfiles,
    recentMessageLimit: _recentMessageLimit,
    recentMessageLimits: _recentMessageLimits,
    speechTriggerKeywords: _speechTriggerKeywords,
    ...adapterOnly
  } = parsed;
  if (fallbackRoleId) delete adapterOnly.codexHooks;
  if (fallbackRoleId) delete adapterOnly.languageStyle;
  if (speechPushMode !== undefined) adapterOnly.speechPushMode = speechPushMode;
  try {
    fs.writeFileSync(configPath, JSON.stringify(adapterOnly, null, 2), "utf8");
    recordDataMutationAudit({
      group: "config",
      event: "adapter_config_migration_committed",
      owner: "config-migration",
      action: "migrate-adapter-config",
      target: { type: "adapter-config", id: configName },
      dataSource: { kind: "file", id: `routes/${configName}/${path.basename(configPath)}` },
      outcome: "committed",
      changes: Object.keys(adapterOnly).sort().map(field => ({ field }))
    });
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "config",
      event: "adapter_config_migration_failed",
      owner: "config-migration",
      action: "migrate-adapter-config",
      target: { type: "adapter-config", id: configName },
      dataSource: { kind: "file", id: `routes/${configName}/${path.basename(configPath)}` },
      outcome: "failed",
      error
    });
    throw error;
  }
}

type LegacyScheduleRoute = { id: string; value: JsonObject; file: string };

/** Preserve the old connector's per-Route opt-in once, then let Automation own new schedules. */
export function migrateScheduledAutomationConnector(options: ConfigMigrationOptions): void {
  const routes: LegacyScheduleRoute[] = [];
  if (fs.existsSync(options.routeRoot)) for (const entry of fs.readdirSync(options.routeRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !sanitizeConfigName(entry.name)) continue;
    const file = adapterConfigPath(options.routeRoot, entry.name);
    const value = readJsonFile(file);
    if (isJsonObject(value)) routes.push({ id: sanitizeConfigName(entry.name), value, file });
  }
  // Keep the same opt-in as gatewayRuntimeAdapterTypes when the connector
  // already retired heartbeat before the role's schedule marker was written.
  const enabledRoutes = routes.filter(route => legacySchedulesEnabled(route.value, route.id));
  const knownRouteIds = new Set(routes.map(route => route.id));
  function migrateRules(value: JsonObject, candidates: LegacyScheduleRoute[]): JsonObject {
    if (value.automationScheduleSchemaVersion === 1) return value;
    const rules = Array.isArray(value.automationRules) ? normalizePersonaAutomationRules(value.automationRules)
      : personaAutomationRulesFromNotificationRules(value.notificationRules as NotificationRuleDefinition[] | undefined, Number(value.heartbeatIntervalSeconds) || 900);
    const automationRules = rules.map((rule, index) => {
      const original = Array.isArray(value.automationRules) && isJsonObject(value.automationRules[index])
        ? value.automationRules[index] : rule;
      if (rule.trigger.type !== "schedule") return original;
      const originalTrigger = isJsonObject(original.trigger) ? original.trigger : rule.trigger;
      const originalSchedule = isJsonObject(originalTrigger.schedule) ? originalTrigger.schedule : rule.trigger.schedule;
      const sources = candidates.filter(route => !rule.sourceRouteIds?.length || rule.sourceRouteIds.includes(route.id));
      const activeSourceIds = new Set(sources.map(route => route.id));
      const explicitSources = rule.sourceRouteIds?.length ? rule.sourceRouteIds : undefined;
      const unknownSources = explicitSources?.filter(id => !knownRouteIds.has(id)) ?? [];
      const retainedSources = explicitSources
        ? explicitSources.filter(id => !knownRouteIds.has(id) || activeSourceIds.has(id))
        : sources.map(route => route.id);
      const busyPolicies = new Set(sources.map(route => route.value.heartbeatSkipWhenAgentBusy === true));
      // An unavailable original source stays scoped and can be recovered later. A known
      // disabled-only scope remains nonempty and disabled; [] would mean every Route.
      // Only migration controls change; normalized action/target objects never replace
      // the originals or strip their nested extension fields.
      return { ...original, enabled: rule.enabled !== false && retainedSources.length > 0,
        sourceRouteIds: retainedSources.length ? retainedSources : explicitSources ?? rule.sourceRouteIds,
        trigger: { ...originalTrigger, schedule: { ...originalSchedule,
          ...(rule.trigger.schedule.skipWhenAgentBusy === undefined && !unknownSources.length && busyPolicies.size === 1
            ? { skipWhenAgentBusy: [...busyPolicies][0] } : {}) } } };
    });
    return { ...value, automationRules, automationScheduleSchemaVersion: 1 };
  }
  function commit(file: string, before: JsonObject, after: JsonObject): void {
    if (sameJson(before, after)) return;
    try {
      fs.writeFileSync(file, JSON.stringify(after, null, 2), "utf8");
      recordDataMutationAudit({ group: "config", event: "automation_schedule_migration_committed", owner: "config-migration",
        action: "migrate-scheduled-automation", target: { type: "config", id: path.basename(path.dirname(file)) },
        dataSource: { kind: "file", id: path.basename(file) }, outcome: "committed" });
    } catch (error) {
      recordDataMutationAudit({ level: "error", group: "config", event: "automation_schedule_migration_failed", owner: "config-migration",
        action: "migrate-scheduled-automation", target: { type: "config", id: path.basename(path.dirname(file)) },
        dataSource: { kind: "file", id: path.basename(file) }, outcome: "failed", error });
      throw error;
    }
  }
  // The explicit personaConfigUpgrade maintenance owner stages these changes and snapshots all originals before applying them.
  if (fs.existsSync(options.rolesRoot)) for (const entry of fs.readdirSync(options.rolesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !sanitizeRoleId(entry.name)) continue;
    const file = personaConfigPath(options.rolesRoot, entry.name);
    const value = readJsonFile(file);
    if (!isJsonObject(value)) continue;
    const migrated = migrateRules(value, enabledRoutes.filter(route => !normalizeAgentRoleDeviceId(route.value.agentRoleDeviceId) && (route.value.agentRoleId === entry.name
      || (Array.isArray(route.value.routeProfiles) && route.value.routeProfiles.some(profile => isJsonObject(profile)
        && !normalizeAgentRoleDeviceId(profile.agentRoleDeviceId) && (sanitizeRoleId(profile.agentRoleId) || sanitizeRoleId(route.value.agentRoleId)) === entry.name)))));
    // Keep unrelated role rules and settings byte-value equivalent in the dedicated migration.
    const { automationRules, codexHooks, recentMessageLimits, speechTriggerKeywords, languageStyle, ...base } = migrated;
    commit(file, value, migrated === value ? value : { ...base,
      ...(codexHooks !== undefined ? { codexHooks } : {}),
      ...(recentMessageLimits !== undefined ? { recentMessageLimits } : {}),
      ...(speechTriggerKeywords !== undefined ? { speechTriggerKeywords } : {}),
      ...(languageStyle !== undefined ? { languageStyle } : {}), automationRules });
  }
  for (const route of routes) {
    const raw = route.value;
    const configured = Array.isArray(raw.messageAdapters) ? raw.messageAdapters : [raw.messageAdapterType ?? "napcat"];
    const standalone = raw.messageServiceConnection === true && !raw.agentRoleId && !raw.agentRoleDeviceId;
    const timed = Array.isArray(raw.automationRules) && raw.automationRules.some(item =>
      isJsonObject(item) && isJsonObject(item.trigger) && item.trigger.type === "schedule");
    // Do not materialize [] on a message-only account: [] would mute its defaults.
    if (standalone && !configured.includes("heartbeat") && !timed) continue;
    const ownsRules = !sanitizeRoleId(raw.agentRoleId) && !normalizeAgentRoleDeviceId(raw.agentRoleDeviceId);
    if (ownsRules && (standalone || raw.automationScheduleSchemaVersion !== 1)) assertConnectorRuleList(raw, route.id);
    // A retiring heartbeat connector can own implicit schedules and adapter defaults.
    // Resolve its existing projection before removing the old adapter declaration.
    const source = standalone && !Array.isArray(raw.automationRules)
      ? { ...raw, automationRules: normalizeGatewayDefinition({ ...raw, id: route.id } as GatewayDefinition).automationRules }
      : raw;
    const value = ownsRules
      ? migrateRules(source, enabledRoutes.filter(candidate => candidate.id === route.id)) : { ...raw };
    if (!configured.includes("heartbeat")) { commit(route.file, route.value, value); continue; }
    const messageAdapters = configured.filter(type => type !== "heartbeat");
    const policies = isJsonObject(value.messageAdapterPolicies) ? { ...value.messageAdapterPolicies } : undefined;
    if (policies) delete policies.heartbeat;
    const next: JsonObject = { ...value, messageAdapters, messageAdapterType: messageAdapters[0],
      ...(Array.isArray(value.messageAdaptersDisabled) ? { messageAdaptersDisabled: value.messageAdaptersDisabled.filter(type => type !== "heartbeat") } : {}),
      ...(policies ? { messageAdapterPolicies: policies } : {}) };
    // Legacy busy policy remains available when shared-role Routes had different values.
    delete next.heartbeatIntervalSeconds;
    delete next.heartbeatMessage;
    commit(route.file, route.value, next);
  }
}

/** Retain original connector ownership before flattening profiles into a shared role. */
function planConnectorMigration(options: ConfigMigrationOptions) {
  const adapters: LegacyAdapter[] = [];
  const groups = new Map<string, Map<string, Map<string, PersonaAutomationRuleDefinition>>>();
  function capture(roleId: string, routeId: string, rule: PersonaAutomationRuleDefinition): void {
    if (rule.sourceRouteIds?.length && !rule.sourceRouteIds.includes(routeId)) return;
    const byId = groups.get(roleId) ?? new Map<string, Map<string, PersonaAutomationRuleDefinition>>(); groups.set(roleId, byId);
    const variants = byId.get(rule.id) ?? new Map<string, PersonaAutomationRuleDefinition>(); byId.set(rule.id, variants);
    const { sourceRouteIds: _source, ...content } = rule;
    const signature = JSON.stringify(content);
    const existing = variants.get(signature);
    if (existing) existing.sourceRouteIds = [...new Set([...existing.sourceRouteIds ?? [], routeId])];
    else variants.set(signature, { ...rule, sourceRouteIds: [routeId] });
  }
  const owners = new Map<string, { legacy: NotificationRuleDefinition[]; dedicated: boolean; owned: Set<string>; hasKeywords: boolean }>();
  function initialOwner(roleId: string) {
    const cached = owners.get(roleId);
    if (cached) return cached;
    const persona = readJsonFile(personaConfigPath(options.rolesRoot, roleId));
    const explicit = isJsonObject(persona) && Array.isArray(persona.automationRules)
      ? normalizePersonaAutomationRules(persona.automationRules) : undefined;
    const legacy = explicit ? [] : mergeNotificationRules(extractNotificationRules(persona),
      hasRoleRuleList(persona) ? undefined : legacyRoleRules(options.rolesRoot, roleId));
    const owner = { legacy, dedicated: isJsonObject(persona) && persona.automationScheduleSchemaVersion === 1,
      hasKeywords: isJsonObject(persona) && Array.isArray(persona.speechTriggerKeywords),
      owned: new Set((explicit ?? legacy).map(rule => rule.id)) };
    owners.set(roleId, owner);
    return owner;
  }
  // Keywords are shared by a role. Resolve them before any writes or generated empty lists.
  const keywords = new Map<string, { words: string[]; signature: string; required: boolean }>();
  function captureSpeech(roleId: string, speech: LegacySpeech) {
    if (!speech.keywordLists.length || initialOwner(roleId).hasKeywords) return;
    const required = speech.mode === "keyword";
    for (const words of speech.keywordLists) {
      const previous = keywords.get(roleId);
      const signature = JSON.stringify(words.map(word => word.toLocaleLowerCase()).sort());
      if (required && previous?.required && previous.signature !== signature) {
        throw new Error("Conflicting speech keyword lists for " + roleId + ". Set the role's speech keywords before upgrading.");
      }
      if (!previous || (required && !previous.required)) keywords.set(roleId, { words, signature, required });
    }
  }
  const entries = fs.existsSync(options.routeRoot) ? fs.readdirSync(options.routeRoot, { withFileTypes: true }) : [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !sanitizeConfigName(entry.name)) continue;
    const route = readJsonFile(adapterConfigPath(options.routeRoot, entry.name));
    if (!isJsonObject(route) || normalizeAgentRoleDeviceId(route.agentRoleDeviceId)) continue;
    const roleId = sanitizeRoleId(route.agentRoleId);
    if (!roleId && (route.messageServiceConnection === true || !Array.isArray(route.routeProfiles))) continue;
    const legacyFields = hasLegacyFields(route, roleId);
    if (!legacyFields && roleId && route.speechPushMode === "keyword") {
      captureSpeech(roleId, legacyConnectorSpeech(route, roleId, entry.name, []));
    }
    if (legacyFields) {
      const { fragments, speech } = connectorFragments(route, entry.name);
      captureSpeech(roleId, speech);
      if (fragments.length) adapters.push({ configName: entry.name, parsed: route, fragments, speechPushMode: speech.mode });
      for (const item of fragments) {
        const { owned } = initialOwner(item.roleId);
        for (const rule of item.fragment.automationRules ?? []) {
          if (!owned.has(rule.id)) capture(item.roleId, entry.name, rule);
        }
      }
    }
    if (!roleId) continue;
    const { legacy, dedicated, owned } = initialOwner(roleId);
    if (dedicated || !legacy.length) continue;
    for (const rule of personaAutomationRulesFromNotificationRules(legacy, Number(route.heartbeatIntervalSeconds) || 900)) {
      if (rule.trigger.type === "schedule" && !owned.has(rule.id)) capture(roleId, entry.name, rule);
    }
  }
  const captured = new Map([...groups].map(([roleId, byId]) => [roleId, new Map([...byId].map(([id, variants]) => [id,
    [...variants].map(([signature, rule], index) => ({ ...rule, id: index === 0 ? id : `${id}-${rule.trigger.type}-${createHash("sha256").update(signature).digest("hex").slice(0, 10)}` }))
  ]))]));
  for (const { fragments } of adapters) for (const { roleId, fragment } of fragments) {
    const selected = keywords.get(roleId);
    if (!selected) continue;
    fragment.speechTriggerKeywords = selected.words;
    keywords.delete(roleId);
  }
  return { adapters, captured };
}

function restoreCapturedConnectorRules(options: ConfigMigrationOptions, captured: Map<string, Map<string, PersonaAutomationRuleDefinition[]>>): void {
  for (const [roleId, replacements] of captured) {
    const file = personaConfigPath(options.rolesRoot, roleId);
    const value = readPersonaConfigFragment(file);
    const existing = normalizePersonaAutomationRules(value.automationRules);
    const imported = (variants: PersonaAutomationRuleDefinition[]) => {
      for (const rule of variants) {
        if (rule.action.type === "deliver_agent" && rule.action.target) {
          options.onImportedTarget?.(roleId, rule.id, rule.sourceRouteIds ?? []);
        }
      }
      return variants;
    };
    const rules = existing.flatMap(rule => replacements.get(rule.id)?.[0]?.trigger.type === rule.trigger.type
      ? imported(replacements.get(rule.id)!) : [rule]);
    for (const [id, variants] of replacements) if (!existing.some(rule => rule.id === id)) rules.push(...imported(variants));
    writePersonaConfigValue(file, { ...value, automationRules: rules }, { materializeDefaults: false });
  }
}

export function migrateLegacyConfigs(options: ConfigMigrationOptions): void {
  const { adapters, captured } = planConnectorMigration(options);
  if (fs.existsSync(options.rolesRoot)) {
    for (const entry of fs.readdirSync(options.rolesRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const roleId = sanitizeRoleId(entry.name);
      if (entry.isDirectory() && roleId) {
        migrateRoleConfig(options.rolesRoot, roleId, false);
      }
    }
  }

  for (const adapter of adapters) migrateAdapterConfig(options, adapter);

  if (fs.existsSync(options.rolesRoot)) {
    for (const entry of fs.readdirSync(options.rolesRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const roleId = sanitizeRoleId(entry.name);
      if (entry.isDirectory() && roleId) {
        migrateRoleConfig(options.rolesRoot, roleId, true);
      }
    }
  }
  restoreCapturedConnectorRules(options, captured);
  migrateScheduledAutomationConnector(options);
}
