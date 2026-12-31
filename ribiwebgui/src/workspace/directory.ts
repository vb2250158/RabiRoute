import { computed, effectScope, inject, onScopeDispose, ref, shallowRef, watch, type EffectScope } from "vue";
import { useRouter, type LocationQueryRaw, type RouteLocationRaw } from "vue-router";
import { managerAccessToken, managerEventSource } from "../managerApi";
import { userFacingError } from "../userFacingError";
import { useRoleStore } from "../stores/roleStore";
import { roleAgentSessionsPath } from "../roleScopedNavigation";
import { pluginCatalogStore } from "../pluginCatalogStore";
import { sharedQuery, useSharedDirectory, type SharedSession } from "../agentSessions/state/sharedAgentWorkspaces";
import { agentAvatarPresentation } from "../agentAdapters/agentAvatarPresentation";
import { previewAccessDenied } from "../readPreviewCache";
import { workspaceKey } from "./navigation";
import { sessionState, type SessionStatus } from "../historySessionState";
import {
  readSessionDirectory, directoryAgent, agentSessionProject,
  type SessionDirectory, type PersonaAgentTask
} from "../agentSessions/state/agentSessionClient";
import {
  readAgentSessionOverview, readAgentSessionSelection, writeAgentSessionOverview
} from "../agentSessions/state/agentSessionCache";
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
  const deviceRevision = ref(0);
  const stale = (rows: ComputerTarget[]) => rows.map(pc => ({ ...pc, status: "unknown" as const }));
  const error = ref(""), deviceError = ref("");
  const loading = ref(false), finding = ref(false);
  const partial = ref(false);
  const connected = ref(false), emptySnapshot = ref(false);
  const agentAccess = computed(() => readers.value > 0 && api.links.value.has("role.agent-sessions"));
  // App keeps the source query on role-scoped links, including the old page with no role selected yet.
  const standalone = computed(() => {
    const target = api.links.value.get("role.agent-sessions")?.to;
    return target === "/agent-sessions" || target === roleAgentSessionsPath("");
  });
  const sessionRole = computed(() => standalone.value ? "" : api.roles.selectedRoleId);
  const sessionSource = computed(() => standalone.value ? "" : api.roles.sourceDeviceId);
  const deviceAccess = computed(() => readers.value > 0 && api.links.value.has("global.device-link"));
  const shared = useSharedDirectory(() => agentAccess.value);
  // An unavailable grant is partial data even after a successful HTTP response.
  // Guests without a linked account have no shared directory to retry.
  const sharedSearch = computed(() => {
    const enabled = agentAccess.value && shared.accountId.value !== null;
    const unavailable = new Set(shared.unavailable.value);
    const missingGrant = unavailable.size > 0 && shared.list.value.spaces.some(space =>
      space.grants.some(grant => unavailable.has(grant.id)));
    return {
      busy: enabled && shared.loading.value,
      incomplete: enabled && (missingGrant || (!!shared.accountId.value && !!shared.error.value)),
      refresh: () => void shared.refresh()
    };
  });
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
    if (!agentAccess.value) return;
    const saved = standalone.value || sessionRole.value
      ? readAgentSessionSelection(sessionSource.value, sessionRole.value) : undefined;
    return sessions.value.find(r => r.entry === saved?.entry && r.thread === saved?.taskId)
      || sessions.value.find(r => r.status !== "offline" && r.status !== "stale") || sessions.value[0];
  });
  let directory: AbortController | undefined, discovery: AbortController | undefined;
  let subscription: EventSource | undefined;
  // The shared directory belongs to the account. A role switch can replace
  // the stream between its disconnect and the first ready event of its successor.
  let reconnectPending = false;
  let retry = 0, timer = 0, pending = false;
  function schedule() {
    emptySnapshot.value = false;
    if (!agentAccess.value || document.hidden) return;
    if (loading.value) { pending = true; return; }
    if (!timer) timer = window.setTimeout(() => { timer = 0; void refreshThreads(); }, 450);
  }
  async function refreshThreads() {
    if (!agentAccess.value || loading.value) return;
    // An explicit retry supersedes a scheduled partial refresh.
    clearTimeout(timer);
    timer = 0;
    const task = directory = new AbortController();
    const role = sessionRole.value, source = sessionSource.value, independent = standalone.value;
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
      if (previewAccessDenied((e as { status?: number }).status)) {
        sessions.value = [];
        if (independent || role) writeAgentSessionOverview(source, role, undefined);
      } else sessions.value = sessions.value.map(row => ({ ...row, status: "stale" }));
      error.value = userFacingError(e);
    } finally {
      if (task === directory) {
        loading.value = false;
        if (pending) { pending = false; schedule(); }
      }
    }
  }
  async function refreshDevices() {
    if (!finding.value) await loadDevices();
  }
  async function loadDevices() {
    if (!deviceAccess.value) return;
    // A local preview from a failed refresh can still be in flight.
    discovery?.abort();
    const task = discovery = new AbortController();
    const client = new ComputerControlClient(undefined, managerAccessToken());
    finding.value = true;
    let acceptPreview = !devices.value.length;
    if (acceptPreview) void client.list(task.signal, "local").then(result => {
      if (!task.signal.aborted && acceptPreview) {
        devices.value = deviceError.value ? stale(result.computers) : result.computers;
      }
    }).catch(() => {});
    try {
      const result = await client.list(AbortSignal.any([task.signal, AbortSignal.timeout(15000)]));
      if (task.signal.aborted) return;
      acceptPreview = false;
      devices.value = result.computers;
      deviceError.value = result.sourceErrors?.length ? "部分设备暂时无法同步" : "";
    } catch (e) {
      if (task.signal.aborted) return;
      if (previewAccessDenied((e as { status?: number }).status)) {
        acceptPreview = false;
        devices.value = [];
      } else devices.value = stale(devices.value);
      deviceError.value = userFacingError(e);
    } finally { if (task === discovery) finding.value = false; }
  }
  function visible() {
    if (!document.hidden) { schedule(); void refreshDevices(); }
  }
  function stopThreads() {
    directory?.abort();
    const previous = subscription;
    subscription = undefined;
    previous?.close();
    connected.value = emptySnapshot.value = false;
    loading.value = pending = partial.value = false;
    retry = 0;
    clearTimeout(timer);
    timer = 0;
  }
  watch([agentAccess, sessionRole, sessionSource, shared.accountId, standalone], ([enabled, role, source, account, independent], previous) => {
    if (!enabled || previous[3] !== account) reconnectPending = false;
    const sameView = previous[0] && previous[1] === role && previous[2] === source && previous[4] === independent;
    // Resolving the initial profile must not replace a fresh local list with an older preview.
    // A change of signed-in account drops every row until its own request completes.
    const resolving = enabled && sameView && previous[3] === undefined;
    stopThreads();
    sessions.value = resolving ? sessions.value.filter(row => row.entry.startsWith("local\u0000")) : [];
    error.value = "";
    if (!enabled) return;
    const cache = !sameView && (independent || role) && readAgentSessionOverview(source, role);
    if (cache) {
      const rows = new Map<string, SessionRow>();
      for (const page of cache.pages) if (page.sourceId) collect(rows, page.sourceId, page.key, page.agent.provider,
        page.node.name, page.tasks, false, page.node.online);
      sessions.value = newest(rows);
    }
    const stream = managerEventSource("/api/events");
    subscription = stream;
    stream.addEventListener("agent_thread_directory_changed", () => {
      if (subscription === stream) schedule();
    });
    stream.addEventListener("error", () => {
      if (subscription !== stream) return;
      connected.value = false;
      reconnectPending = true;
    });
    stream.addEventListener("ready", () => {
      if (subscription !== stream) return;
      if (connected.value || reconnectPending) {
        schedule();
        // An interrupted request can outlive the disconnect. Replace it even if local rows exist.
        if (!sessions.value.length || shared.loading.value || shared.error.value || sharedSearch.value.incomplete) {
          void shared.refresh(true);
        }
        if (!independent && !role && !source && !sessions.value.length && !api.roles.catalogFor("").items.length) {
          void api.roles.loadCatalog("").catch(() => {});
        }
      }
      connected.value = true;
      reconnectPending = false;
    });
    void refreshThreads();
  }, { immediate: true });
  function resetDevices() {
    deviceRevision.value++;
    discovery?.abort();
    finding.value = false;
    deviceError.value = "";
    devices.value = [];
    if (deviceAccess.value) void refreshDevices();
  }
  watch([deviceAccess, shared.accountId], ([enabled], _, cleanup) => {
    resetDevices();
    if (!enabled) return;
    // Share the Manager transport, but keep device recovery independent of Agent/role access.
    const stream = managerEventSource("/api/events");
    let opened = false, interrupted = false;
    function suspend() {
      if (interrupted) return;
      interrupted = true;
      deviceRevision.value++;
      discovery?.abort();
      finding.value = false;
      devices.value = stale(devices.value);
      deviceError.value = "部分设备暂时无法同步";
    }
    function ready() {
      // The initial ready can be a replay from the shell's existing connection.
      if (interrupted || opened) {
        suspend();
        interrupted = false;
        void loadDevices();
      }
      opened = true;
    }
    stream.addEventListener("error", suspend);
    stream.addEventListener("ready", ready);
    cleanup(() => {
      stream.removeEventListener("error", suspend);
      stream.removeEventListener("ready", ready);
      stream.close();
    });
  }, { immediate: true });
  document.addEventListener("visibilitychange", visible);
  onScopeDispose(() => {
    stopThreads();
    discovery?.abort();
    document.removeEventListener("visibilitychange", visible);
  });
  return { ...api, readers, sessions: allSessions, noSessions, standaloneSessions: standalone, sharedSearch, devices, deviceRevision, resetDevices, canContinue, loading, finding, error, deviceError, refreshThreads, refreshDevices, partial, agentAccess, deviceAccess };
}
