import { computed, onScopeDispose, ref, shallowReactive, watch } from "vue";
import { defineStore } from "pinia";
import type { GatewayDefinition, RuntimeStatus } from "../types";
import { roleConfigurationOf, type RoleConfiguration, type RoleConfigurationRoute } from "@shared/roleConfiguration";
import { personaAutomationRulesFromNotificationRules } from "@shared/gatewayConfigModel";
import { syncAutomationRuleProjection } from "../utils/gatewayHelpers";
import { createRoleEditorActions } from "../../../src/plugins/io.rabiroute.manager.persona/web/persona/roleEditorActions";
import { useGatewayStore } from "./gatewayStore";
import { registerPageSaveAction } from "../pageSaveAction";
import { getTimeoutMs } from "../timeoutSettingsClient";
import { previewAccessDenied, readPersistentPreview, readPreview, writePersistentPreview, writePreview } from "../readPreviewCache";
import { sortRolesByLastActive } from "../roleCatalogOrdering";
import { remotePersonaServicePath, bootstrapRemotePersonaService, RemotePersonaReadError } from "../roleClient/remotePersonaReference";

function roleAccessDenied(failure: unknown): boolean {
  return previewAccessDenied((failure as { status?: number })?.status)
    || (failure instanceof RemotePersonaReadError && failure.state === "unauthorized");
}

export type RoleSummary = { roleId: string; title: string; archivedAt: string | null; lastActiveAt?: number; avatarUrl?: string; avatarConfigured?: boolean; error?: string };
// Some hosts advertise the avatar route even when the role has no image.
export function roleForDisplay(role: RoleSummary, source = ""): RoleSummary {
  if (role.avatarConfigured === false) return { ...role, avatarUrl: undefined };
  if (source && role.avatarUrl?.startsWith("/api/")) {
    return { ...role, avatarUrl: remotePersonaServicePath(source, role.avatarUrl) };
  }
  return role;
}
export type RoleCatalog = { items: RoleSummary[]; partial: boolean; error: string; loading: boolean; loaded: boolean; cached: boolean };
type CatalogReadOptions = { signal?: AbortSignal; connect?: boolean };
const emptyCatalog: Readonly<RoleCatalog> = { items: [], partial: false, error: "", loading: false, loaded: false, cached: false };
export { readRoleDevices, rememberRoleDevices } from "./roleDevicePreview";

const catalogPreviewKey = (source: string) => ["role-catalog", source];
function rememberCatalog(source: string, value: RoleSummary[] | undefined): void {
  const write = source ? writePreview : writePersistentPreview;
  write(catalogPreviewKey(source), value);
}
export type RoleDetail = { roleId: string; archivedAt: string | null; revision: string; roleDir: string; rolePath: string;
  runningWork: number; config: RoleConfiguration; routes: RoleConfigurationRoute[] };

export { roleRequest, mutateRole } from "../roleConfigurationClient";
import { readRoleConfiguration, roleRequest, mutateRole } from "../roleConfigurationClient";

function nextRoleCursor(next: string | null, seen: Set<string>): string {
  if (!next) return "";
  if (seen.has(next)) throw new Error("角色目录未能继续加载，请重试。");
  seen.add(next);
  return next;
}

export async function findFirstAvailableRole(source: string, signal?: AbortSignal): Promise<RoleSummary | undefined> {
  signal?.throwIfAborted();
  if (source) {
    const timeout = AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000));
    await bootstrapRemotePersonaService(source, signal ? AbortSignal.any([signal, timeout]) : timeout);
  }
  let cursor = "";
  const cursors = new Set<string>();
  do {
    signal?.throwIfAborted();
    const url = `/api/roles?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = await roleRequest<{ roles: RoleSummary[]; nextCursor: string | null }>(source ? remotePersonaServicePath(source, url) : url, { signal });
    signal?.throwIfAborted();
    const first = page.roles.find(role => !role.error);
    if (first) return first;
    cursor = nextRoleCursor(page.nextCursor, cursors);
  } while (cursor);
  return undefined;
}

export const useRoleStore = defineStore("roles", () => {
  const routes = useGatewayStore();
  const catalogs = shallowReactive(new Map<string, RoleCatalog>());
  const catalogReads = new Map<string, { controller: AbortController; signal: AbortSignal; promise: Promise<void> }>();
  const catalogRefreshRevision = ref(0);
  const reloadSelectedCatalogOnReconnect = ref(true);
  const selectedRoleId = ref("");
  const sourceDeviceId = ref("");
  const catalog = computed(() => catalogFor().items);
  const catalogPartial = computed(() => catalogFor().partial);
  const catalogError = computed(() => catalogFor().error);
  const detail = ref<RoleDetail | null>(null);
  const draft = ref<(GatewayDefinition & RoleConfiguration) | null>(null);
  const saved = ref("");
  const loading = ref(false);
  const saving = ref(false);
  const error = ref("");
  let requestVersion = 0;
  const currentConfig = computed(() => draft.value === null ? "" : JSON.stringify(roleConfigurationOf(draft.value)));
  const dirty = computed(() => draft.value !== null && currentConfig.value !== saved.value);
  const archived = computed(() => Boolean(detail.value?.archivedAt));
  const ownsDraft = computed(() => !!draft.value && detail.value?.roleId === selectedRoleId.value
    && draft.value.agentRoleId === selectedRoleId.value && (draft.value.agentRoleDeviceId || "") === sourceDeviceId.value);
  const ready = computed(() => ownsDraft.value && !!detail.value?.revision && !loading.value && !archived.value);
  const selectedGateway = computed(() => draft.value);
  const gateways = computed(() => draft.value ? [draft.value] : []);
  const selectedRuntime = computed<RuntimeStatus>(() => {
    const matchesRole = (route: GatewayDefinition) => route.agentRoleId === selectedRoleId.value && (route.agentRoleDeviceId || "") === sourceDeviceId.value;
    const linked = routes.gateways.find(route => !route.messageServiceConnection && matchesRole(route))
      ?? routes.gateways.find(matchesRole);
    const runtime = linked ? routes.runtimeFor(linked.id) : {} as RuntimeStatus;
    return { ...runtime, roleInfo: {
      rolesDir: detail.value?.roleDir || "", selectedRolePath: detail.value?.rolePath || "",
      selectedRoleDataDir: detail.value?.roleDir || "", selectedRoleId: selectedRoleId.value,
      options: catalog.value.map(role => ({ value: role.roleId, label: role.title, roleTitle: role.title,
        avatarUrl: role.avatarUrl, avatarConfigured: role.avatarConfigured === true, rolePath: role.roleId === selectedRoleId.value ? detail.value?.rolePath || "" : "" }))
    } };
  });
  const meta = computed(() => routes.meta);
  function endpoint(url: string) { return sourceDeviceId.value ? remotePersonaServicePath(sourceDeviceId.value, url) : url; }
  function catalogFor(source = sourceDeviceId.value): Readonly<RoleCatalog> {
    return catalogs.get(source) || emptyCatalog;
  }
  function restoreCatalogPreview(source: string): void {
    if (catalogs.has(source)) return;
    const read = source ? readPreview : readPersistentPreview;
    const items = read<RoleSummary[]>(catalogPreviewKey(source));
    if (Array.isArray(items)) catalogs.set(source, { ...emptyCatalog, items: sortRolesByLastActive(items.map(role => roleForDisplay(role))), cached: true });
  }
  function invalidateCatalog(source: string): void {
    catalogReads.get(source)?.controller.abort();
    catalogReads.delete(source);
    const previous = catalogs.get(source);
    if (previous) catalogs.set(source, { ...previous, loading: false, loaded: false });
  }
  function forgetCatalogPreview(source: string): void {
    catalogReads.get(source)?.controller.abort();
    catalogReads.delete(source);
    catalogs.delete(source);
    rememberCatalog(source, undefined);
  }
  function clearCatalogs(): void {
    for (const read of catalogReads.values()) read.controller.abort();
    catalogReads.clear();
    catalogs.clear();
  }
  watch(() => routes.meta.managerInstanceId, (_current, previous) => {
    if (!previous) return;
    clearCatalogs();
    // Restore the selected source's preview while the new Manager validates its catalog.
    if (selectedRoleId.value && reloadSelectedCatalogOnReconnect.value) void ensureCatalog().catch(() => {});
  }, { flush: "sync" });
  onScopeDispose(clearCatalogs);

  async function readCatalog(source: string, entry: RoleCatalog, connect: boolean, signal: AbortSignal): Promise<void> {
    const previous = entry.items;
    const collected: RoleSummary[] = [];
    let cursor = "";
    const cursors = new Set<string>();
    try {
      if (source && connect) await bootstrapRemotePersonaService(source, AbortSignal.any([
        signal, AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000))
      ]));
      do {
        signal.throwIfAborted();
        const url = `/api/roles?limit=25&activity=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
        const page = await roleRequest<{ roles: RoleSummary[]; nextCursor: string | null }>(source ? remotePersonaServicePath(source, url) : url, { signal });
        signal.throwIfAborted();
        cursor = nextRoleCursor(page.nextCursor, cursors);
        collected.push(...page.roles.map(role => roleForDisplay(role, source)));
        entry.partial = Boolean(cursor);
        const received = new Set(collected.map(role => role.roleId));
        entry.items = sortRolesByLastActive(cursor ? [...collected, ...previous.filter(role => !received.has(role.roleId))] : collected);
      } while (cursor);
      entry.loaded = true;
      entry.cached = false;
      rememberCatalog(source, entry.items.map(({ roleId, title, archivedAt, lastActiveAt, avatarUrl, avatarConfigured, error }) => {
        const path = `/api/roles/${encodeURIComponent(roleId)}/avatar`;
        const expected = source ? remotePersonaServicePath(source, path) : path;
        const query = avatarUrl?.startsWith(expected + "?") ? new URLSearchParams(avatarUrl.slice(expected.length + 1)) : undefined;
        const version = query?.get("v");
        return { roleId, title, archivedAt, lastActiveAt, avatarConfigured, error: error ? "角色读取失败" : undefined,
          avatarUrl: version ? expected + "?v=" + encodeURIComponent(version) : avatarUrl === expected ? expected : undefined };
      }));
    } catch (failure) {
      if (signal.aborted && signal.reason?.name === "AbortError") return;
      if (roleAccessDenied(failure)) {
        entry.items = [];
        entry.cached = false;
        rememberCatalog(source, undefined);
      }
      entry.partial = entry.items.length > 0;
      entry.error = failure instanceof Error ? failure.message : String(failure);
      throw failure;
    } finally {
      entry.loading = false;
    }
  }
  function loadCatalog(source = sourceDeviceId.value, options: CatalogReadOptions = {}): Promise<void> {
    restoreCatalogPreview(source);
    catalogReads.get(source)?.controller.abort();
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    const previous = catalogFor(source);
    const entry = shallowReactive({ ...emptyCatalog, items: previous.items, cached: previous.cached, loading: true });
    catalogs.set(source, entry);
    const promise = readCatalog(source, entry, options.connect !== false, signal).finally(() => {
      if (catalogReads.get(source)?.promise === promise) catalogReads.delete(source);
    });
    catalogReads.set(source, { controller, signal, promise });
    return promise;
  }
  function ensureCatalog(source = sourceDeviceId.value, options?: CatalogReadOptions): Promise<void> {
    const active = catalogReads.get(source);
    if (active && !active.signal.aborted) return active.promise;
    return catalogFor(source).loaded ? Promise.resolve() : loadCatalog(source, options);
  }
  function requestCatalogRefresh(): void {
    catalogRefreshRevision.value++;
  }
  async function load(): Promise<void> {
    const id = selectedRoleId.value;
    const source = sourceDeviceId.value;
    const generation = ++requestVersion;
    const originalDetail = detail.value;
    if (!id) { draft.value = null; detail.value = null; loading.value = false; return; }
    loading.value = true;
    error.value = "";
    const stillCurrent = () => generation === requestVersion && id === selectedRoleId.value && source === sourceDeviceId.value;
    try {
      if (source) await bootstrapRemotePersonaService(source);
      if (!stillCurrent()) return;
      const result = await readRoleConfiguration<RoleDetail>(endpoint(`/api/roles/${encodeURIComponent(id)}/configuration`), stillCurrent);
      if (!stillCurrent()) return;
      if (result.roleId !== id || !result.revision) throw new Error("角色配置与当前选择不一致，请重新选择角色。");
      // Editing remains available during a refresh. Keep the draft and its original
      // expectedRevision together so the next save still detects a concurrent change.
      if (!result.archivedAt && (dirty.value || detail.value !== originalDetail)) return;
      detail.value = result;
      // A role owns its rules. Opening its editor must not provision a gateway's default subscriptions.
      const config = roleConfigurationOf(result.config);
      draft.value = { id, gatewayPort: 0, enabled: true, agentRoleId: id, agentRoleFile: "persona.md",
        agentRoleDeviceId: source || undefined, messageAdapters: [], ...config,
        automationRules: config.automationRules === undefined
          ? personaAutomationRulesFromNotificationRules(config.notificationRules)
          : config.automationRules };
      syncAutomationRuleProjection(draft.value);
      saved.value = JSON.stringify(roleConfigurationOf(draft.value));
    } catch (failure) {
      if (!stillCurrent()) return;
      error.value = failure instanceof Error ? failure.message : String(failure);
      const status = (failure as { status?: number })?.status;
      if (roleAccessDenied(failure)) {
        draft.value = null;
        detail.value = null;
        if (status !== 404) forgetCatalogPreview(source);
      }
    }
    finally { if (generation === requestVersion) loading.value = false; }
  }
  async function select(roleId: string, source = sourceDeviceId.value): Promise<void> {
    if (roleId === selectedRoleId.value && source === sourceDeviceId.value && ownsDraft.value) return;
    selectedRoleId.value = roleId;
    sourceDeviceId.value = source;
    draft.value = null;
    detail.value = null;
    await load();
  }
  async function refreshLinkedRoutes(): Promise<void> {
    const current = detail.value;
    if (!current) return;
    const source = sourceDeviceId.value;
    try {
      const result = await roleRequest<RoleDetail>(endpoint(`/api/roles/${encodeURIComponent(current.roleId)}/configuration`));
      if (result.roleId === current.roleId && detail.value === current && source === sourceDeviceId.value) current.routes = result.routes;
    } catch (failure) {
      if (detail.value === current && source === sourceDeviceId.value) error.value = failure instanceof Error ? failure.message : String(failure);
    }
  }
  async function save(): Promise<void> {
    if (!ready.value || !draft.value || !detail.value || saving.value) return;
    const id = selectedRoleId.value;
    const source = sourceDeviceId.value;
    const submitted = currentConfig.value;
    const current = draft.value;
    saving.value = true;
    try {
      const result = await mutateRole<RoleDetail>(id, "configuration", { expectedRevision: detail.value.revision, config: JSON.parse(submitted) }, source);
      if (draft.value !== current || !ownsDraft.value) return;
      if (result.roleId !== id || !result.revision) throw new Error("角色配置与当前选择不一致，请重新选择角色。");
      detail.value = result;
      // Preserve edits made while the submitted revision was in flight.
      if (currentConfig.value === submitted) {
        for (const key of Object.keys(roleConfigurationOf(current)) as (keyof RoleConfiguration)[]) {
          if (!(key in result.config)) delete current[key];
        }
        Object.assign(current, result.config);
        saved.value = currentConfig.value;
      } else {
        saved.value = JSON.stringify(result.config);
      }
    } catch (failure) {
      const confirmed = (failure as { confirmedRole?: RoleDetail }).confirmedRole;
      if (confirmed?.roleId === id && confirmed.revision && confirmed.config && draft.value === current && ownsDraft.value) {
        detail.value = confirmed;
        saved.value = JSON.stringify(confirmed.config);
        return; // Drain the newer draft using the revision from the recovered receipt.
      }
      throw failure;
    } finally { saving.value = false; }
  }
  const saveInput = computed(() => JSON.stringify([detail.value?.revision, currentConfig.value]));
  const backgroundSave = registerPageSaveAction({ dirty, ready, saving, save }, 350, saveInput);
  onScopeDispose(backgroundSave);
  const submitConfig = backgroundSave.flush;
  function flushConfig(): Promise<void> {
    return backgroundSave.failure.value ? Promise.resolve() : backgroundSave.flush();
  }
  function touch() { /* dirty is derived from the independent role draft. */ }
  const actions = createRoleEditorActions(() => draft.value, touch);
  async function openConfigFile(type: string, _routeId = "", roleId = selectedRoleId.value) {
    if (sourceDeviceId.value) {
      const query = new URLSearchParams({ type, roleId });
      await roleRequest(remotePersonaServicePath(sourceDeviceId.value, `/api/open-config-file?${query}`), { method: "POST" });
      return;
    }
    await routes.openConfigFile(type, "", roleId);
  }
  return { catalog, catalogPartial, catalogError, catalogFor, restoreCatalogPreview, forgetCatalogPreview, invalidateCatalog, catalogRefreshRevision, requestCatalogRefresh, reloadSelectedCatalogOnReconnect, selectedRoleId, sourceDeviceId, detail, draft, dirty, archived, ready, loading, saving, error,
    selectedGateway, selectedRuntime, gateways, meta, loadCatalog, ensureCatalog, load, select, refreshLinkedRoutes, submitConfig, flushConfig, touch, openConfigFile, ...actions };
});
