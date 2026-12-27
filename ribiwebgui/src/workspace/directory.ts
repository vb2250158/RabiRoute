import { computed, effectScope, inject, onScopeDispose, ref, shallowRef, watch, type EffectScope } from "vue";
import { useRouter, type LocationQueryRaw, type RouteLocationRaw } from "vue-router";
import { managerAccessToken, managerEventSource } from "../managerApi";
import { userFacingError } from "../userFacingError";
import { useRoleStore } from "../stores/roleStore";
import { pluginCatalogStore } from "../pluginCatalogStore";
import { sharedQuery, useSharedDirectory, type SharedSession } from "../../../src/plugins/io.rabiroute.manager.persona/web/persona/sharedAgentWorkspaces";
import { agentAvatarPresentation } from "../agentAdapters/agentAvatarPresentation";
import { previewAccessDenied } from "../readPreviewCache";
import { workspaceKey } from "./navigation";
import { sessionState, type SessionStatus } from "../historySessionState";
import {
  readSessionDirectory, directoryAgent, agentSessionProject,
  type SessionDirectory, type PersonaAgentTask
} from "../../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionClient";
import {
  readAgentSessionOverview, readAgentSessionSelection
} from "../../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionCache";
import { ComputerControlClient } from "../../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlClient";
import type { ComputerTarget } from "../../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlPresentation";

export type SessionRow = {
  key: string; thread: string; title: string; source: string; entry: string;
  provider: string; device: string; project: string; status: SessionStatus; updated: string; shared?: SharedSession;
};
export type { ComputerTarget };

function collect(out: Map<string, SessionRow>, source: string, entry: string, provider: string, device: string,
  tasks: readonly (PersonaAgentTask & { state?: string })[], live: boolean, online: boolean) {
  for (const task of tasks) {
    if (!task.id) continue;
    const key = source + "\u0000" + task.id;
    out.set(key, { key, entry, thread: task.id, source, device, provider, status: sessionState(task, live, online),
      updated: task.updatedAt || task.lastMessageTime || "", title: task.title || task.id,
      project: task.cwd ? agentSessionProject(task.cwd).title : "" });
  }
}
function newest(rows: Map<string, SessionRow>) {
  return [...rows.values()].sort((a, b) => (Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0));
}

export function directoryRows(directory: SessionDirectory, previous: SessionRow[] = []) {
  const rows = new Map<string, SessionRow>();
  for (const { node, sources } of directory.groups.values()) {
    for (const source of sources) {
      if (!source.sourceId || source.state === "unsupported") continue;
      if (node.kind !== "instance" && sources.some(other => other !== source && other.provider === source.provider)) continue;
      const agent = directoryAgent(node, source, []);
      if (!agent) continue;
      const entry = node.id + "\u0000" + agent.key;
      if (!source.items || (!source.items.length && source.hasMore)) {
        for (const row of previous) if (row.entry === entry && row.source === source.sourceId) {
          rows.set(row.key, { ...row, status: source.state === "offline" ? "offline" : "stale" });
        }
        continue;
      }
      collect(rows, source.sourceId, entry, agent.provider, node.name, source.items, source.state === "ready", source.state !== "offline");
    }
  }
  return newest(rows);
}

export function useWorkspace() {
  const workspace = inject(workspaceKey)!;
  const router = useRouter();
  const roles = useRoleStore();
  const target = (id: string, query?: LocationQueryRaw): RouteLocationRaw => {
    const link = workspace.links.value.get(id);
    if (!link) return "/home";
    if (!query) return link.to;
    const resolved = router.resolve(link.to);
    return { path: resolved.path, query: { ...resolved.query, ...query } };
  };
  const sessionLink = (row: SessionRow) => target("role.agent-sessions", row.shared
    ? sharedQuery(row.shared) : { sessionSource: row.source, thread: row.thread });
  const deviceLink = (pc?: ComputerTarget) => target("global.device-link", {
    tab: "computer", ...(pc ? { deviceId: pc.ownerDeviceId || "", instanceId: pc.instanceId, view: "remote" } : {})
  });
  const providerLabel = (provider: string) => agentAvatarPresentation(provider, pluginCatalogStore.agentAdapters.value).label || provider;
  return { ...workspace, roles, target, sessionLink, deviceLink, providerLabel };
}

// The home page and the command dialog can be on screen at the same time.
// Keep one subscription for this shell and release it when the last consumer leaves.
type Workspace = ReturnType<typeof useWorkspace>;
type DirectoryScope = {
  scope: EffectScope; directory: ReturnType<typeof createDirectory>; users: number;
};
const directories = new WeakMap<Workspace["links"], DirectoryScope>();
export function useDirectory(needed: () => boolean = () => true) {
  const api = useWorkspace();
  let shared = directories.get(api.links);
  if (!shared) {
    const scope = effectScope(true);
    shared = { scope, users: 0, directory: scope.run(() => createDirectory(api))! };
    directories.set(api.links, shared);
  }
  const owner = shared;
  owner.users++;
  watch(needed, (enabled, _, cleanup) => {
    if (!enabled) return;
    owner.directory.readers.value++;
    cleanup(() => { owner.directory.readers.value--; });
  }, { immediate: true });
  onScopeDispose(() => {
    if (--owner.users === 0) {
      directories.delete(api.links);
      owner.scope.stop();
    }
  });
  return owner.directory;
}

function createDirectory(api: Workspace) {
  const readers = ref(0);
  const sessions = shallowRef<SessionRow[]>([]);
  const devices = shallowRef<ComputerTarget[]>([]);
  const error = ref(""), deviceError = ref("");
  const loading = ref(false), finding = ref(false);
  const partial = ref(false);
  const connected = ref(false), emptySnapshot = ref(false);
  const agentAccess = computed(() => readers.value > 0 && api.links.value.has("role.agent-sessions"));
  const deviceAccess = computed(() => readers.value > 0 && api.links.value.has("global.device-link"));
  const shared = useSharedDirectory(() => agentAccess.value);
  const allSessions = computed(() => {
    const rows = new Map(sessions.value.map(row => [row.key, row]));
    for (const item of shared.sessions.value) {
      const key = item.native?.local ? item.native.sourceId + "\u0000" + item.native.id : "shared:" + item.key;
      rows.set(key, { key, source: "", entry: "", thread: item.threadKey, shared: item,
        title: item.title, project: item.project, provider: item.provider, updated: item.updatedAt || "",
        device: ["共享", ...item.access.map(a => a.name), item.owner, item.device].filter(Boolean).join(" · "),
        status: sessionState(item, true, true) });
    }
    return newest(rows);
  });
  const noSessions = computed(() => connected.value && emptySnapshot.value && !loading.value && !partial.value && !error.value
    && shared.confirmedEmpty.value && !allSessions.value.length);
  const canContinue = computed(() => {
    const saved = readAgentSessionSelection(api.roles.sourceDeviceId, api.roles.selectedRoleId);
    return sessions.value.find(r => r.entry === saved?.entry && r.thread === saved?.taskId)
      || sessions.value.find(r => r.status !== "offline" && r.status !== "stale") || sessions.value[0];
  });
  let directory: AbortController | undefined, discovery: AbortController | undefined;
  let subscription: EventSource | undefined;
  let retry = 0, timer = 0, pending = false;
  function schedule() {
    emptySnapshot.value = false;
    if (!agentAccess.value || document.hidden) return;
    if (loading.value) { pending = true; return; }
    if (!timer) timer = window.setTimeout(() => { timer = 0; void refreshThreads(); }, 450);
  }
  async function refreshThreads() {
    if (!agentAccess.value || loading.value) return;
    const task = directory = new AbortController();
    loading.value = true;
    try {
      const snapshot = await readSessionDirectory(fetch, task.signal);
      if (task.signal.aborted) return;
      const rows = directoryRows(snapshot, sessions.value);
      emptySnapshot.value = snapshot.confirmedEmpty && !pending;
      partial.value = !snapshot.ready || snapshot.peerReady === false;
      if (!partial.value || rows.length || !sessions.value.length) sessions.value = rows;
      else sessions.value = sessions.value.map(row => ({ ...row, status: "stale" }));
      if (partial.value && ++retry <= 3) timer = window.setTimeout(() => { timer = 0; schedule(); }, 2000 * retry);
      else if (!partial.value) retry = 0;
      error.value = "";
    } catch (e) {
      if (task.signal.aborted) return;
      sessions.value = previewAccessDenied((e as { status?: number }).status) ? [] :
        sessions.value.map(row => ({ ...row, status: "stale" }));
      error.value = userFacingError(e);
    } finally {
      if (task === directory) {
        loading.value = false;
        if (pending) { pending = false; schedule(); }
      }
    }
  }
  async function refreshDevices() {
    if (!deviceAccess.value || finding.value) return;
    const task = discovery = new AbortController();
    const client = new ComputerControlClient(undefined, managerAccessToken());
    finding.value = true;
    let full = false;
    if (!devices.value.length) void client.list(task.signal, "local").then(result => {
      if (!task.signal.aborted && !full) devices.value = result.computers;
    }).catch(() => {});
    try {
      const result = await client.list(AbortSignal.any([task.signal, AbortSignal.timeout(15000)]));
      if (task.signal.aborted) return;
      devices.value = result.computers;
      deviceError.value = result.sourceErrors?.length ? "部分设备暂时无法同步" : "";
    } catch (e) {
      if (task.signal.aborted) return;
      if (previewAccessDenied((e as { status?: number }).status)) devices.value = [];
      else devices.value = devices.value.map(pc => ({ ...pc, status: "unknown" }));
      deviceError.value = userFacingError(e);
    } finally { full = true; if (task === discovery) finding.value = false; }
  }
  function visible() {
    if (!document.hidden) { schedule(); void refreshDevices(); }
  }
  function stopThreads() {
    directory?.abort();
    subscription?.close();
    connected.value = emptySnapshot.value = false;
    loading.value = pending = partial.value = false;
    retry = 0;
    clearTimeout(timer);
    timer = 0;
  }
  watch([agentAccess, () => api.roles.selectedRoleId, () => api.roles.sourceDeviceId], ([enabled, role, source]) => {
    stopThreads();
    sessions.value = [];
    error.value = "";
    if (!enabled) return;
    const cache = role && readAgentSessionOverview(source, role);
    if (cache) {
      const rows = new Map<string, SessionRow>();
      for (const page of cache.pages) if (page.sourceId) collect(rows, page.sourceId, page.key, page.agent.provider,
        page.node.name, page.tasks, false, page.node.online);
      sessions.value = newest(rows);
    }
    subscription = managerEventSource("/api/events");
    subscription.addEventListener("agent_thread_directory_changed", schedule);
    let refreshOnReady = false;
    subscription.addEventListener("error", () => {
      connected.value = false;
      refreshOnReady = true;
    });
    subscription.addEventListener("ready", () => {
      if (refreshOnReady) {
        schedule();
        // Empty catalogs may have changed while their notifications were disconnected.
        if (!sessions.value.length) {
          void shared.refresh();
          const local = api.roles.catalogFor("");
          if (!role && !source && !local.items.length && !local.loading) void api.roles.loadCatalog("").catch(() => {});
        }
      }
      connected.value = true;
      refreshOnReady = true;
    });
    void refreshThreads();
  }, { immediate: true });
  watch(deviceAccess, enabled => {
    discovery?.abort();
    finding.value = false;
    if (enabled) void refreshDevices();
    else devices.value = [];
  }, { immediate: true });
  document.addEventListener("visibilitychange", visible);
  onScopeDispose(() => {
    stopThreads();
    discovery?.abort();
    document.removeEventListener("visibilitychange", visible);
  });
  return { ...api, readers, sessions: allSessions, noSessions, devices, canContinue, loading, finding, error, deviceError, refreshThreads, refreshDevices, partial, agentAccess, deviceAccess };
}
