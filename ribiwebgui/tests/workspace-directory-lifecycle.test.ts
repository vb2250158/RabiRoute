import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as Vue from "vue";
import * as sessions from "../src/agentSessions/state/agentSessionClient";
import { sessionState } from "../src/historySessionState";
import { roleAgentSessionsPath } from "../src/roleScopedNavigation";
import { previewAccessDenied } from "../src/readPreviewCache";

const source = readFileSync(new URL("../src/workspace/directory.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function workspace(t: test.TestContext, firstStatus = 200, role = "R", laterStatus = 503, standalone = false, source = "") {
  const accountId = Vue.ref<string | undefined>();
  const loading = Vue.ref(false), error = Vue.ref(""), unavailable = Vue.ref<string[]>([]);
  const refresh = t.mock.fn((_force?: boolean) => {});
  const local = { id: "local", name: "Local", online: true, kind: "local" };
  const selection = t.mock.fn((_source: string, _role: string) => undefined);
  const read = t.mock.fn((_source: string, _role: string) => ({ pages: [{ sourceId: "local", key: "local\u0000local:codex",
    node: local, agent: { provider: "codex" }, tasks: [{ id: "old", title: "Old" }] }] }));
  const invalidate = t.mock.fn((_source: string, _role: string, _empty: undefined) => {});
  const scans: { signal: AbortSignal; scope: string; reply: (status: string) => void; deny: () => void }[] = [];
  class ComputerControlClient {
    list(signal: AbortSignal, scope = "all") {
      return new Promise((resolve, reject) => {
        scans.push({ signal, scope, reply: status => resolve({ computers: [{ id: "pc", status }] }),
          deny: () => reject({ status: 403 }) });
      });
    }
  }
  const streams: EventTarget[] = [];
  function subscribe() {
    const stream = Object.assign(new EventTarget(), { close() {} });
    streams.push(stream);
    return stream;
  }
  const task = { sourceId: "local", agentId: "local:codex", provider: "codex", host: true, instanceId: "desktop",
    state: "ready", complete: true, items: [{ id: "current", title: "Current" }] };
  const peer = { ...task, sourceId: "remote", deviceId: "peer", items: [{ id: "remote", title: "Peer" }] };
  let requests = 0;
  const shared = { accountId, loading, error, unavailable, refresh, sessions: Vue.ref([]), confirmedEmpty: Vue.ref(false),
    list: Vue.ref({ spaces: [{ grants: [{ id: "active" }] }] }) };
  const roles = Vue.shallowReactive({ selectedRoleId: role, sourceDeviceId: source, catalogFor: () => ({ items: [], loading: true }),
    loadCatalog: t.mock.fn(async (_source: string) => {}) });
  const link = (independent: boolean) => ({ to: independent ? roleAgentSessionsPath("")
    : { path: roleAgentSessionsPath(roles.selectedRoleId), query: roles.sourceDeviceId ? { source: roles.sourceDeviceId } : {} } });
  const links = Vue.ref(new Map([["role.agent-sessions", link(standalone)]]));
  const directory = { exports: {} as typeof import("../src/workspace/directory") };
  runInNewContext(outputText, {
    exports: directory.exports, AbortController, AbortSignal, document: new EventTarget(), window: { setTimeout }, clearTimeout,
    async fetch() {
      return Response.json({ code: 0, data: { ready: true, peerReady: true, sources: role ? [task, peer] : [] } },
        { status: requests++ ? laterStatus : firstStatus });
    },
    require(name: string) {
      if (name === "vue") return { ...Vue, inject: () => ({ links }) };
      if (name === "vue-router") return { useRouter: () => ({}) };
      if (name.endsWith("/roleScopedNavigation")) return { roleAgentSessionsPath };
      if (name.endsWith("/roleStore")) return { useRoleStore: () => roles };
      if (name.endsWith("/managerApi")) return { managerEventSource: subscribe, managerAccessToken: () => "" };
      if (name.endsWith("/computerControlClient")) return { ComputerControlClient };
      if (name.endsWith("/agentSessionClient")) return sessions;
      if (name.endsWith("/agentSessionCache")) return { readAgentSessionOverview: read,
        readAgentSessionSelection: selection, writeAgentSessionOverview: invalidate };
      if (name.endsWith("/historySessionState")) return { sessionState };
      if (name.endsWith("/sharedAgentWorkspaces")) return { useSharedDirectory: () => shared };
      if (name.endsWith("/readPreviewCache")) return { previewAccessDenied };
      if (name.endsWith("/userFacingError")) return { userFacingError: () => "offline" };
      return {};
    }
  });
  const scope = Vue.effectScope();
  const state = scope.run(() => directory.exports.useDirectory())!;
  t.after(() => scope.stop());
  return { shared, roles, read, invalidate, state, selection, link, titles: () => Array.from(state.sessions.value, item => item.title),
    links, scans, requests: () => requests, streams, event: (name: string, index = streams.length - 1) =>
      streams[index].dispatchEvent(new Event(name)) };
}

test("devices without Agent access turn read-only on disconnect and replace the last successful scan on ready", async t => {
  const w = workspace(t);
  w.links.value.clear();
  w.links.value.set("global.device-link", { to: "/devices" });
  await flush();
  w.event("ready");
  assert.deepEqual(w.scans.map(s => s.scope), ["local", "all"]);
  w.scans[0].reply("online");
  await flush();
  assert.equal(w.state.devices.value[0]?.status, "online");
  w.scans[1].reply("online");
  await flush();
  const version = w.state.deviceRevision.value;
  w.event("error");
  assert.ok(w.state.deviceRevision.value > version);
  assert.equal(w.state.devices.value[0]?.status, "unknown");
  assert.ok(w.state.deviceError.value);
  w.event("ready");
  assert.equal(w.scans.length, 3);
  w.scans[2].reply("offline");
  await flush();
  assert.equal(w.state.devices.value[0]?.status, "offline");
  assert.equal(w.state.deviceError.value, "");
});

test("a replaced device scope discards late results even after access is denied", async t => {
  const w = workspace(t);
  w.links.value.set("global.device-link", { to: "/devices" });
  await flush();
  const before = w.streams.length - 1;
  w.shared.accountId.value = "next";
  await flush();
  assert.equal(w.scans[1].signal.aborted, true);
  w.event("error", before);
  w.event("ready", before);
  assert.equal(w.scans.length, 4);
  w.scans[3].deny();
  await flush();
  w.scans[0].reply("online");
  w.scans[1].reply("online");
  w.scans[2].reply("online");
  await flush();
  assert.equal(w.state.devices.value.length, 0);
  assert.ok(w.state.deviceError.value);
  assert.equal(w.state.finding.value, false);
});

test("standalone navigation uses its own preview and selection even with a previous remote role", async t => {
  const w = workspace(t, 200, "previous", 403, true, "remote");
  await Vue.nextTick();
  assert.deepEqual(w.titles(), ["Old"]);
  await flush();
  assert.ok(w.state.canContinue.value);
  assert.deepEqual(w.read.mock.calls.map(c => Array.from(c.arguments)), [["", ""]]);
  assert.deepEqual(w.selection.mock.calls.map(c => Array.from(c.arguments)), [["", ""]]);
  w.roles.selectedRoleId = "next";
  w.roles.sourceDeviceId = "another";
  w.links.value.set("role.agent-sessions", w.link(true));
  await flush();
  assert.equal(w.streams.length, 1);
  assert.equal(w.requests(), 1);
  await w.state.refreshThreads();
  assert.deepEqual(w.invalidate.mock.calls.map(c => Array.from(c.arguments)), [["", "", undefined]]);
  assert.deepEqual(w.titles(), []);
});

test("an active thread page never reuses a previous role preview and clears only its own denied cache", async t => {
  const w = workspace(t, 200, "old", 403, true, "remote");
  w.links.value.set("role.agent-sessions", { to: "/agent-sessions" });
  await flush();
  assert.equal(w.state.standaloneSessions.value, true);
  assert.ok(w.state.canContinue.value);
  assert.deepEqual(w.read.mock.calls.map(c => Array.from(c.arguments)), [["", ""]]);
  assert.deepEqual(w.selection.mock.calls.map(c => Array.from(c.arguments)), [["", ""]]);
  assert.equal(w.roles.loadCatalog.mock.callCount(), 0);
  await w.state.refreshThreads();
  assert.deepEqual(w.invalidate.mock.calls.map(c => Array.from(c.arguments)), [["", "", undefined]]);
  assert.deepEqual(w.titles(), []);
});

test("standalone reconnect repairs shared sessions without looking up a role", async t => {
  const w = workspace(t, 200, "", 200, true);
  await Vue.nextTick();
  assert.deepEqual(w.titles(), ["Old"]);
  await flush();
  w.event("ready");
  w.event("error");
  w.event("ready");
  assert.equal(w.roles.loadCatalog.mock.callCount(), 0);
  assert.equal(w.shared.refresh.mock.callCount(), 1);
});

test("role-required and standalone pages with empty role ids never share a preview", async t => {
  const w = workspace(t, 503, "", 503);
  await flush();
  assert.equal(w.state.canContinue.value, undefined);
  assert.equal(w.selection.mock.callCount(), 0);
  w.links.value.set("role.agent-sessions", w.link(true));
  await flush();
  assert.deepEqual(w.titles(), ["Old"]);
  w.links.value.set("role.agent-sessions", w.link(false));
  await flush();
  assert.deepEqual(w.titles(), []);
  assert.equal(w.requests(), 3);
  assert.deepEqual(w.read.mock.calls.map(c => Array.from(c.arguments)), [["", ""]]);
});

test("switching from a remote role to standalone ignores late denials from the previous scope", async t => {
  const w = workspace(t, 403, "specific", 200, false, "remote");
  await Vue.nextTick();
  assert.equal(w.state.canContinue.value?.thread, "old");
  w.links.value.set("role.agent-sessions", w.link(true));
  await flush();
  assert.deepEqual(w.selection.mock.calls.map(c => Array.from(c.arguments)), [["remote", "specific"]]);
  assert.deepEqual(w.read.mock.calls.map(c => Array.from(c.arguments)), [["remote", "specific"], ["", ""]]);
  assert.deepEqual(w.titles().sort(), ["Current", "Peer"]);
  assert.equal(w.invalidate.mock.callCount(), 0);
});

test("resolving a profile keeps the current local list, drops peer rows and never rereads an older preview", async t => {
  const w = workspace(t);
  await flush();
  assert.deepEqual(w.titles().sort(), ["Current", "Peer"]);
  w.shared.accountId.value = "first";
  await flush();
  assert.deepEqual(w.titles(), ["Current"]);
  assert.equal(w.state.canContinue.value?.thread, "current");
  w.shared.accountId.value = "second";
  await flush();
  assert.deepEqual(w.titles(), []);
  assert.equal(w.read.mock.callCount(), 1);
});

for (const status of [401, 403, 404]) {
  test("a rejected directory clears only the affected role preview before profile resolution " + status, async t => {
    const w = workspace(t, status);
    await flush();
    assert.deepEqual(w.invalidate.mock.calls.map(c => Array.from(c.arguments)), [["", "R", undefined]]);
    w.shared.accountId.value = "first";
    await flush();
    assert.deepEqual(w.titles(), []);
    assert.equal(w.state.canContinue.value, undefined);
  });
}

test("reconnect repairs an interrupted or incomplete shared read even with a populated native list", async t => {
  const w = workspace(t);
  await flush();
  w.event("ready");
  w.event("error");
  w.event("ready");
  assert.equal(w.shared.refresh.mock.callCount(), 0);
  for (const condition of ["busy", "failed", "missing"]) {
    w.event("error");
    w.shared.loading.value = condition === "busy";
    w.shared.error.value = condition === "failed" ? "offline" : "";
    w.shared.unavailable.value = condition === "missing" ? ["active"] : [];
    w.event("ready");
  }
  assert.deepEqual(w.shared.refresh.mock.calls.map(c => c.arguments[0]), [true, true, true]);
});

test("an empty directory requires a connected stream and confirmed empty shared and native reads", async t => {
  const w = workspace(t, 200, "");
  await flush();
  w.event("ready");
  assert.equal(w.state.noSessions.value, false);
  w.shared.confirmedEmpty.value = true;
  assert.equal(w.state.noSessions.value, true);
  w.event("error");
  assert.equal(w.state.noSessions.value, false);
  w.shared.loading.value = true;
  w.event("ready");
  assert.equal(w.state.noSessions.value, false);
  assert.equal(w.roles.loadCatalog.mock.callCount(), 1);
  assert.equal(w.shared.refresh.mock.callCount(), 1);
  assert.equal(w.shared.refresh.mock.calls[0]?.arguments[0], true);
});

test("a lost connection is repaired once when a role switch replaces the stream before ready", async t => {
  const w = workspace(t);
  await flush();
  w.event("ready");
  w.event("error");
  w.shared.error.value = "offline";
  w.roles.selectedRoleId = "next";
  await flush();
  assert.equal(w.streams.length, 2);
  w.event("ready");
  assert.deepEqual(w.shared.refresh.mock.calls.map(c => c.arguments[0]), [true]);
});

test("late frames from a closed stream cannot refresh its replacement", async t => {
  const w = workspace(t);
  await flush();
  w.event("ready");
  w.roles.selectedRoleId = "next";
  await flush();
  w.shared.error.value = "offline";
  w.event("error", 0);
  w.event("ready", 0);
  w.event("ready");
  assert.equal(w.shared.refresh.mock.callCount(), 0);
  assert.equal(w.requests(), 2);
});

test("ordinary role changes do not refresh shared data even when an unrelated grant is missing", async t => {
  const w = workspace(t);
  await flush();
  w.event("ready");
  w.shared.unavailable.value = ["active"];
  w.roles.selectedRoleId = "next";
  await flush();
  w.event("ready");
  assert.equal(w.requests(), 2);
  assert.equal(w.shared.refresh.mock.callCount(), 0);
});

test("the disconnected account cannot force a refresh after sign-in or permission loss", async t => {
  const w = workspace(t);
  await flush();
  w.event("ready");
  w.event("error");
  w.shared.loading.value = true;
  w.shared.accountId.value = "replacement";
  await flush();
  w.event("ready");
  assert.equal(w.shared.refresh.mock.callCount(), 0);
  w.event("error");
  w.links.value.clear();
  await flush();
  w.event("ready", 1);
  assert.equal(w.shared.refresh.mock.callCount(), 0);
  w.links.value.set("role.agent-sessions", w.link(false));
  await flush();
  w.event("ready");
  assert.equal(w.shared.refresh.mock.callCount(), 0);
});

test("a superseded stream cannot confirm or invalidate the new account's empty home", async t => {
  const w = workspace(t, 200, "", 200);
  await flush();
  w.shared.confirmedEmpty.value = true;
  w.shared.accountId.value = "current";
  await flush();
  assert.equal(w.streams.length, 2);
  w.event("ready", 0);
  assert.equal(w.state.noSessions.value, false);
  w.event("ready");
  assert.equal(w.state.noSessions.value, true);
  w.event("error", 0);
  w.event("agent_thread_directory_changed", 0);
  assert.equal(w.state.noSessions.value, true);
  assert.equal(w.shared.refresh.mock.callCount(), 0);
});
