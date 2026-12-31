import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { isWebPageRouteActive } from "../src/pluginPages";
import { isRoleServicesChatPath, roleServicesChatPath } from "../src/roleServicesNavigation";

const overview = "../../src/plugins/io.rabiroute.manager.core/web/pages/OverviewPage.vue";
const dialog = "../src/components/RoleManagementActions.vue";

function setup(t: TestContext, file: string, imports: Record<string, unknown>, props = {}, emit = (..._args: unknown[]) => {}) {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: "overview-capabilities" });
  const code = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const mounted: Array<() => void> = [], beforeUnmount: Array<() => void> = [];
  const exports: any = {};
  vm.runInNewContext(code, { exports, AbortController, AbortSignal, URLSearchParams, require(id: string) {
    if (id === "vue") return { ...vue, onMounted: (fn: () => void) => mounted.push(fn),
      onBeforeUnmount: (fn: () => void) => beforeUnmount.push(fn) };
    if (id.endsWith("/i18n/index")) return { useI18n: () => ({ t: String, locale: vue.ref("en") }) };
    return imports[id.split("/").pop()!] ?? {};
  } });
  const scope = vue.effectScope();
  const view = scope.run(() => exports.default.setup(props, { expose() {}, emit }));
  mounted.forEach(fn => fn());
  t.after(() => { beforeUnmount.forEach(fn => fn()); scope.stop(); });
  return { view, source };
}

function startOverview(t: TestContext, options: {
  path?: string;
  readFlows?: (url: string, signal: AbortSignal) => Promise<unknown>;
} = {}) {
  const route = vue.reactive({ path: options.path ?? "/overview" });
  const trusted = vue.ref(true);
  const flowReads: string[] = [];
  const emptyCatalog = vue.ref(false);
  const catalogError = vue.ref("");
  const reads: string[] = [];
  const local = vue.ref(false);
  const pages = vue.ref({ mode: "catalog", pages: [] as { routeId: string }[] });
  const store = vue.reactive({ meta: { managerInstanceId: "one" },
    gateways: [{ id: "local", agentRoleId: "saved" }, { id: "independent" }], managerRows: [] });
  const roles = vue.reactive({ catalogRefreshRevision: 0,
    restoreCatalogPreview: (id: string) => reads.push("preview:" + id),
    catalogFor: (id: string) => ({ loaded: true, error: catalogError.value,
      items: emptyCatalog.value ? [] : [{ roleId: id || "saved" }] }),
    loadCatalog: async (id: string) => { reads.push("load:" + id); },
    ensureCatalog: async (id: string) => { reads.push("ensure:" + id); },
    forgetCatalogPreview: (id: string) => assert.ok(id === "unknown" || (id === "peer" && !trusted.value)),
    invalidateCatalog: (id: string) => reads.push("invalidate:" + id)
  });
  const { view, source } = setup(t, overview, {
    "vue-router": { useRoute: () => route },
    immediateRouteComponent: { createImmediateRouteComponent() {} },
    gatewayStore: { useGatewayStore: () => store },
    roleStore: { useRoleStore: () => roles },
    roleDevicePreview: { readRoleDevices: () => [], rememberRoleDevices() {} },
    roleConfigurationClient: { roleRequest: async (url: string, { signal }: { signal: AbortSignal }) => {
      flowReads.push(url);
      return options.readFlows?.(url, signal) ?? null;
    } },
    roleServicesNavigation: { isRoleServicesChatPath, roleServicesChatPath },
    roleScopedNavigation: { messageServicesPath: () => "/message-services" },
    roleRouteFlow: { routeFlow: (gateway: unknown) => gateway },
    pageSaveAction: { registerPageSaveAction: () => () => {} },
    pluginPages: { isWebPageRouteActive },
    pluginCatalogStore: { pluginCatalogStore: { pages, hasActivePlugin: (id: string) => {
      assert.equal(id, "io.rabiroute.manager.persona");
      return local.value;
    } } },
    personaSourcePresentation: { personaSourceKey: (_meta: unknown, id: string) => id },
    remotePersonaReference: { RemotePersonaReadError: class extends Error {}, remotePersonaClient: { async catalogDevices() {
      return [{ deviceId: "peer", trusted: trusted.value, supported: true, online: true }, { deviceId: "unknown", trusted: false }];
    } } },
    roleCatalogOrdering: { sortRoleCardsByLastActive: (items: unknown[]) => items },
    useRoleChatPreviews: { useRoleChatPreviews: () => ({ reset() {}, refresh() {} }) },
    readPreviewCache: { previewAccessDenied: (code: number) => code === 401 || code === 403 || code === 409 },
    timeoutSettingsClient: { getTimeoutMs: () => 5000 }
  });
  return { view, source, store, reads, roles, pages, local, emptyCatalog, catalogError, route, flowReads, trusted };
}

test("the Core overview keeps gateways and trusted peers usable without local Persona", async t => {
  const { view, source, store, reads, roles, pages, local } = startOverview(t);
  const cards = () => Array.from(view.cards.value, (item: any) => item.key).sort();
  assert.deepEqual(cards(), ["independent", "local"]);
  await turn();
  assert.deepEqual(reads, ["ensure:peer"]);
  assert.deepEqual(cards(), ["independent", "local", "peer"]);
  local.value = true;
  await turn();
  assert.deepEqual(reads, ["ensure:peer", "load:"]);
  assert.deepEqual(cards(), ["independent", "peer", "saved"]);
  assert.equal(view.configPage.value, false, "the API can be ready before the editor mounts");
  pages.value.pages = [{ routeId: "route.persona" }, { routeId: "route.adapters" }];
  assert.equal(view.configPage.value, true);
  assert.equal(view.adaptersPage.value, true);
  assert.equal(view.messagePage.value, "");
  const localConnection = { id: "shared-name" };
  const [editable, readOnly] = view.flowsFor({ routes: [localConnection], peerFlows: [{ routeId: localConnection.id }] });
  assert.equal(editable.gateway, localConnection);
  assert.equal(readOnly.gateway, undefined, "a remote input cannot open the local account editor");
  assert.notEqual(editable.key, readOnly.key);
  pages.value.pages = [{ routeId: "role.message-history" }];
  assert.equal(view.messagePage.value, "/message-services");
  pages.value.pages = [{ routeId: "role.message-history" }, { routeId: "global.message-accounts" }];
  assert.equal(view.messagePage.value, "/message-accounts");
  pages.value.pages = [{ routeId: "global.message-accounts" }];
  assert.equal(view.messagePage.value, "/message-accounts");
  assert.equal(view.configPage.value, false);
  assert.equal(view.adaptersPage.value, false);
  local.value = false;
  await turn();
  assert.deepEqual(cards(), ["independent", "local", "peer"]);
  assert.equal(reads.at(-1), "invalidate:");
  roles.catalogRefreshRevision++;
  await turn();
  store.meta.managerInstanceId = "two";
  await turn();
  assert.deepEqual(reads.slice(3), ["load:peer", "ensure:peer"]);
  assert.match(source, /v-list v-if="configPage && card.role/);
  assert.match(source, /v-if="adaptersPage"\s+icon="mdi-connection"/);
  assert.match(source, /v-else-if="gateway && messagePage"/);
});

test("a remote role keeps its source and an independent local connection never turns into a chat target", async t => {
  const { view, store, reads, emptyCatalog } = startOverview(t);
  store.gateways.length = 0;
  assert.equal(view.emptyState.value, undefined, "discovering computers");
  await turn();
  assert.deepEqual(reads, ["ensure:peer"]);
  assert.equal(view.emptyState.value, undefined);
  assert.equal(view.chatRoles.value.length, 1);
  const peer = view.chatRoles.value[0];
  assert.equal(peer.source, "peer");
  const link = view.chatLink(peer.roleId, peer.source);
  assert.equal(link.path, "/overview/chat");
  assert.equal(link.query.device, "peer");
  assert.equal(link.query.role, peer.roleId);

  store.gateways.push({ id: "independent" });
  emptyCatalog.value = true;
  assert.equal(view.emptyState.value, undefined);
  assert.equal(view.cards.value.length, 1);
  assert.equal(view.cards.value[0].routes[0].id, "independent");
  assert.equal(view.chatRoles.value.length, 0);
  assert.equal(view.previewTargets.value.size, 0);
  assert.deepEqual(reads, ["ensure:peer"]);
});

const peerFlowPath = "/api/rabilink/peer/role-overview/peer";

test("a cached card restored during a Manager change waits for a new trust decision", async t => {
  const { store, emptyCatalog, trusted, flowReads } = startOverview(t);
  emptyCatalog.value = true;
  await turn();
  trusted.value = false;
  store.meta.managerInstanceId = "two";
  emptyCatalog.value = false;
  assert.deepEqual(flowReads, [], "a synchronous preview restore cannot reuse the old owner");
  await turn();
  assert.deepEqual(flowReads, []);
});

test("returning to a visible card retries a failed overview but never loops on denial", async t => {
  let status = 503;
  const { flowReads, route } = startOverview(t, {
    readFlows: async () => { throw Object.assign(new Error("fixture"), { status }); }
  });
  await turn();
  assert.equal(flowReads.length, 1);
  for (const count of [2, 2]) {
    route.path = "/overview/chat";
    await turn();
    status = 403;
    route.path = "/overview";
    await turn();
    assert.equal(flowReads.length, count);
  }
});

test("chat skips connection flows and returning consumes a deferred refresh without reading roles again", async t => {
  const { view, route, reads, roles, flowReads } = startOverview(t, {
    path: "/overview/chat",
    readFlows: async () => ({ routes: [], fetchedAt: 0, stale: false })
  });
  await turn();
  assert.equal(view.chatRoles.value[0].source, "peer");
  assert.equal(view.previewTargets.value.size, 0);
  assert.deepEqual(flowReads, []);
  roles.catalogRefreshRevision++;
  await turn();
  assert.deepEqual(flowReads, []);
  route.path = "/overview";
  await turn();
  assert.deepEqual(flowReads, [peerFlowPath, peerFlowPath + "?refresh=1"]);
  route.path = "/overview/chat";
  await turn();
  route.path = "/overview";
  await turn();
  assert.equal(flowReads.length, 2, "a completed request has no deferred work");
  assert.deepEqual(reads, ["ensure:peer", "load:peer"]);
});

test("empty peers skip flows and the first page starts a read before the catalog finishes", async t => {
  const { emptyCatalog, flowReads, roles, view } = startOverview(t);
  emptyCatalog.value = true;
  await turn();
  assert.deepEqual(flowReads, []);
  let finish!: () => void;
  roles.loadCatalog = async () => new Promise<void>(resolve => { finish = resolve; });
  roles.catalogRefreshRevision++;
  await turn();
  assert.deepEqual(flowReads, []);
  emptyCatalog.value = false;
  await turn();
  assert.deepEqual(flowReads, [peerFlowPath]);
  assert.equal(view.chatRoles.value.length, 1);
  finish();
  await turn();
  assert.deepEqual(flowReads, [peerFlowPath]);
  roles.catalogRefreshRevision++;
  await turn();
  assert.deepEqual(flowReads, [peerFlowPath, peerFlowPath], "cached cards refresh alongside the catalog");
  finish();
  await turn();
});

test("chat and revoked trust cancel obsolete flow reads without accepting late replies", async t => {
  const pending: Array<{ signal: AbortSignal; finish: () => void }> = [];
  const { view, flowReads, roles, route, trusted } = startOverview(t, {
    readFlows: async (_url, signal) => new Promise(resolve => {
      pending.push({ signal, finish: () => resolve({ routes: [], stale: true, fetchedAt: 0 }) });
    })
  });
  await turn();
  assert.equal(pending[0].signal.aborted, false);
  route.path = "/overview/chat";
  await turn();
  assert.equal(pending[0].signal.aborted, true);
  pending[0].finish();
  await turn();
  assert.equal(view.chatRoles.value[0].status, "");
  assert.deepEqual(flowReads, [peerFlowPath]);
  route.path = "/overview";
  await turn();
  assert.equal(pending[1].signal.aborted, false);
  trusted.value = false;
  roles.catalogRefreshRevision++;
  await turn();
  assert.equal(pending[1].signal.aborted, true);
  pending[1].finish();
  await turn();
  assert.equal(view.peerOverviews.value.size, 0);
  assert.equal(view.chatRoles.value.length, 0);
  assert.deepEqual(flowReads, [peerFlowPath, peerFlowPath]);
});

test("the empty overview follows local capabilities and never masks directory errors", async t => {
  const { view, store, local, emptyCatalog, catalogError } = startOverview(t);
  store.gateways.length = 0;
  emptyCatalog.value = true;
  await turn();
  assert.equal(view.emptyState.value.title, "暂无可显示的连接");
  assert.equal(view.emptyState.value.icon, "mdi-connection");
  view.devicesError.value = "unavailable";
  assert.equal(view.emptyState.value, undefined);
  view.devicesError.value = "";
  catalogError.value = "unavailable";
  assert.equal(view.emptyState.value, undefined);
  catalogError.value = "";
  local.value = true;
  await turn();
  assert.equal(view.emptyState.value.title, "暂无角色");
  assert.equal(view.emptyState.value.icon, "mdi-account-outline");
  local.value = false;
  await turn();
  assert.equal(view.emptyState.value.title, "暂无可显示的连接");
});

test("an open role creation cannot post to a changed target or follow a stale result", async t => {
  const calls: string[] = [];
  const roles = vue.reactive({ sourceDeviceId: "original", meta: { managerInstanceId: "one" },
    async loadCatalog(id: string) { calls.push("refresh:" + id); } });
  const props = vue.reactive({ createOnly: true, createUnavailable: false });
  let hold = false, release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const { view } = setup(t, dialog, {
    "vue-router": { useRouter: () => ({ push: () => calls.push("push") }) },
    browserUuid: { browserUuid: () => "synthetic-id" },
    roleScopedNavigation: { roleConfigPath: (id: string) => id },
    remotePersonaReference: { remotePersonaServicePath: (id: string, p: string) => id + p },
    roleStore: { useRoleStore: () => roles,
      async roleRequest(path: string) { calls.push(path); if (hold) await waiting; return { roleId: "test" }; } }
  }, props);
  roles.meta.managerInstanceId = "";
  view.openCreate();
  await view.create();
  assert.equal(view.creating.value, false);
  roles.meta.managerInstanceId = "one";
  view.openCreate();
  view.title.value = "draft";
  props.createUnavailable = true;
  await view.create();
  assert.equal(view.title.value, "draft");
  props.createUnavailable = false;
  roles.sourceDeviceId = "other";
  await view.create();
  roles.sourceDeviceId = "original";
  roles.meta.managerInstanceId = "two";
  await view.create();
  assert.deepEqual(calls, []);
  roles.meta.managerInstanceId = "one";
  hold = true;
  const sent = view.create();
  await view.create();
  roles.sourceDeviceId = "other";
  release();
  await sent;
  assert.deepEqual(calls, ["original/api/roles"]);
  assert.equal(roles.sourceDeviceId, "other");
  view.openCreate();
  view.title.value = "another";
  await view.create();
  assert.deepEqual(calls, ["original/api/roles", "other/api/roles", "refresh:other", "push"]);
});

const archivedRoles = "../../src/plugins/io.rabiroute.manager.core/web/components/ArchivedRoles.vue";

test("the archive confirmation stays bound to the reviewed role, revision, source and Manager", async t => {
  const writes: unknown[] = [];
  const refreshes: string[] = [];
  const roles = vue.reactive({ sourceDeviceId: "original", selectedRoleId: "one",
    dirty: false, archived: false, saving: false, loading: false,
    detail: { roleId: "one", revision: "rev-1", routes: [{ name: "first" }], runningWork: 2 },
    meta: { managerInstanceId: "one" },
    async load() { refreshes.push("detail"); },
    async loadCatalog(source: string) { refreshes.push(source); }
  });
  let release!: () => void;
  let blockConfirmation = false;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const { view } = setup(t, dialog, {
    "vue-router": { useRouter: () => ({}) }, browserUuid: {}, roleScopedNavigation: {}, remotePersonaReference: {},
    roleStore: { useRoleStore: () => roles, async mutateRole(...args: unknown[]) {
      writes.push(JSON.parse(JSON.stringify(args)));
      if (blockConfirmation) await wait;
    } }
  }, { hideCreate: true });
  roles.detail.revision = "";
  view.openArchive();
  await view.archive();
  assert.equal(view.archiving.value, false);
  roles.detail.revision = "rev-1";
  view.openArchive();
  assert.equal(view.currentArchive.value, true);
  roles.selectedRoleId = roles.detail.roleId = "two";
  await view.archive();
  assert.deepEqual(writes, []);
  assert.equal(view.pendingArchive.value.roleId, "one");
  roles.selectedRoleId = roles.detail.roleId = "one";
  roles.sourceDeviceId = "other";
  await view.archive();
  roles.sourceDeviceId = "original";
  roles.detail.revision = "rev-2";
  await view.archive();
  roles.detail.revision = "rev-1";
  roles.meta.managerInstanceId = "two";
  assert.equal(view.currentArchive.value, false);
  roles.meta.managerInstanceId = "one";
  roles.dirty = true;
  assert.equal(view.currentArchive.value, false);
  roles.dirty = false;
  assert.deepEqual(writes, []);
  blockConfirmation = true;
  const accepted = view.archive();
  await view.archive();
  roles.sourceDeviceId = "other";
  release();
  await accepted;
  assert.deepEqual(writes, [["one", "archive", { expectedRevision: "rev-1" }, "original"]]);
  assert.deepEqual(refreshes, []);
  view.openArchive();
  await view.archive();
  assert.deepEqual(refreshes, ["detail", "other"]);
});

function archiveFixture(t: TestContext) {
  const local = vue.ref(false);
  const route = vue.reactive<{ query: { source?: string | string[] | null } }>({ query: {} });
  const reads: string[] = [], reloads: string[] = [], writes: unknown[] = [];
  const roles = vue.reactive({ sourceDeviceId: "", meta: { managerInstanceId: "first" },
    async loadCatalog(id: string) { reloads.push(id); } });
  let pending: { path: string; pause: Promise<void> } | undefined;
  let blocked = false, running = 0, wrongRole = false;
  const { view } = setup(t, archivedRoles, {
    "vue-router": { useRoute: () => route },
    pluginCatalogStore: { pluginCatalogStore: { hasActivePlugin: (id: string) => {
      assert.equal(id, "io.rabiroute.manager.persona"); return local.value;
    } } },
    remotePersonaReference: { remotePersonaServicePath: (id: string, p: string) => id + p,
      bootstrapRemotePersonaService: async (id: string) => { reads.push("connect:" + id); } },
    roleStore: { useRoleStore: () => roles,
      async roleRequest(path: string) {
        reads.push(path);
        if (pending && path.includes(pending.path)) await pending.pause;
        if (path.endsWith("/references")) return { references: blocked ? ["one"] : [] };
        if (path.endsWith("/configuration")) return { roleId: wrongRole ? "two" : "one", archivedAt: "today",
          revision: "rev", routes: [], runningWork: running };
        return { roles: [{ roleId: "one", title: path.split("/")[0] || "local", archivedAt: "today" }], nextCursor: null };
      },
      async mutateRole(...args: unknown[]) {
        writes.push(JSON.parse(JSON.stringify(args)));
        if (pending?.path === "write") await pending.pause;
      }
    }
  });
  return { view, route, roles, local, reads, reloads, writes,
    hold(path: string) {
      let release!: () => void;
      pending = { path, pause: new Promise<void>(resolve => { release = resolve; }) };
      return release;
    },
    change(references: boolean, work: number, wrong = false) { blocked = references; running = work; wrongRole = wrong; } };
}

test("disabled Persona never triggers a local archive read and stale origins cannot replace remote results", async t => {
  const { view, reads, route, roles, local, hold } = archiveFixture(t);
  await turn();
  assert.equal(reads.length, 0);
  route.query.source = null;
  local.value = true;
  for (const value of [null, "  ", " remote", ["left", "right"]]) {
    route.query.source = value;
    await turn();
    assert.equal(view.available.value, false);
    assert.equal(reads.length, 0);
  }
  roles.sourceDeviceId = "previous";
  route.query.source = "";
  await turn();
  assert.equal(view.items.value[0].title, "local");
  roles.sourceDeviceId = "";
  const release = hold("left/api/roles?");
  route.query.source = "left";
  await turn();
  route.query.source = "right";
  await turn();
  release();
  await turn();
  assert.equal(view.items.value[0].title, "right");
  local.value = false;
  assert.equal(view.available.value, true);
  const old = hold("/configuration");
  const inspecting = view.inspect(view.items.value[0], "restore");
  roles.meta.managerInstanceId = "second";
  old();
  await inspecting;
  await turn();
  assert.equal(view.dialog.value, false);
  assert.equal(view.items.value[0].title, "right");
  route.query.source = ["left", "right"];
  await turn();
  assert.equal(view.items.value.length, 0);
  assert.equal(view.available.value, false);
  delete route.query.source;
  await turn();
  assert.equal(reads.filter(p => p.startsWith("/api/roles?")).length, 1);
});

test("archive actions recheck their own target and cannot cross a changed device, even on late completion", async t => {
  const { view, route, hold, writes, reloads, change } = archiveFixture(t);
  route.query.source = "peer";
  await turn();
  const inspect = () => view.inspect(view.items.value[0], "delete");
  change(false, 0, true);
  await inspect();
  assert.equal(view.dialog.value, false);
  for (const [linked, running] of [[true, 0], [false, 1]] as const) {
    change(linked, running);
    await inspect();
    view.confirmation.value = "one";
    assert.equal(view.canSubmit.value, false);
    await view.submit();
    view.dialog.value = false;
  }
  change(false, 0);
  await inspect();
  await view.submit();
  assert.deepEqual(writes, []);
  view.confirmation.value = "one";
  assert.equal(view.canSubmit.value, true);
  route.query.source = "other";
  await turn();
  await view.submit();
  assert.deepEqual(writes, []);
  await view.inspect(view.items.value[0], "restore");
  const resume = hold("write"), active = view.submit();
  await view.submit();
  route.query.source = "peer";
  resume();
  await active;
  await turn();
  assert.deepEqual(writes, [["one", "restore", { expectedRevision: "rev", confirmationId: "" }, "other"]]);
  assert.equal(view.items.value[0].title, "peer");
  assert.deepEqual(reloads, []);
  await inspect();
  view.confirmation.value = "one";
  await view.submit();
  assert.deepEqual(writes[1], ["one", "delete", { expectedRevision: "rev", confirmationId: "one" }, "peer"]);
  assert.deepEqual(reloads, ["peer"]);
});

test("the role picker shares the active catalog and rejects a selection from a retired computer", async t => {
  const choices: unknown[][] = [], calls: string[] = [];
  const other = { roleId: "Example", title: "Other" };
  const local = { roleId: "Example", title: "Local" };
  const records = vue.reactive(new Map([
    ["", { loaded: true, loading: false, error: "", partial: false, items: [local] }],
    ["peer", { loaded: false, loading: false, error: "", partial: false, items: [other] }]
  ]));
  const meta = vue.reactive({ managerInstanceId: "original" });
  let observed!: AbortSignal;
  const store = { meta, sourceDeviceId: "", selectedRoleId: "Example", catalog: [local],
    catalogFor: (id: string) => records.get(id)!,
    async loadCatalog(id: string, options?: { signal: AbortSignal }) {
      calls.push("catalog:" + id);
      observed = options!.signal;
      records.get(id)!.loading = true;
      await new Promise<void>(finish => observed.addEventListener("abort", () => finish(), { once: true }));
    },
    async ensureCatalog(id: string) { assert.equal(id, ""); calls.push("reuse"); }
  };
  const { view } = setup(t, "../src/components/RoleSourcePicker.vue", {
    roleStore: { useRoleStore: () => store },
    remotePersonaReference: { RemotePersonaReferenceBrowser: class {
      devices: unknown[] = []; devicesLoading = false;
      refreshDevices() { calls.push("devices"); }
      invalidate() { calls.push("retire"); }
    } },
    personaSourcePresentation: { personaSourceKey: (_meta: unknown, value: string) => value }
  }, {}, (...args: unknown[]) => { choices.push(args); });
  assert.deepEqual(calls, []);
  view.toggle(true);
  view.toggle(true);
  assert.equal(view.items.value[0].title, "Local");
  assert.deepEqual(calls, ["devices", "reuse"]);
  view.browse("peer");
  const stale = view.items.value[0];
  assert.equal(stale.title, "Other");
  assert.equal(observed.aborted, false);
  view.browse("");
  assert.equal(observed.aborted, true);
  view.choose(stale);
  assert.deepEqual(choices, []);
  view.choose(view.items.value[0]);
  assert.deepEqual(choices, [["select", "Example", ""]]);
  assert.equal(view.open.value, false);
  view.toggle(true);
  meta.managerInstanceId = "replacement";
  assert.equal(view.open.value, false);
  view.choose(view.items.value[0]);
  assert.equal(choices.length, 1);
  await turn();
});
