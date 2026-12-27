import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as Vue from "vue";
import * as sessions from "../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionClient";
import { sessionState } from "../src/historySessionState";
import { previewAccessDenied } from "../src/readPreviewCache";

const source = readFileSync(new URL("../src/workspace/directory.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function workspace(t: test.TestContext, firstStatus = 200, role = "R", laterStatus = 503) {
  const accountId = Vue.ref<string | undefined>();
  const loading = Vue.ref(false), error = Vue.ref(""), unavailable = Vue.ref<string[]>([]);
  const refresh = t.mock.fn((_force?: boolean) => {});
  const local = { id: "local", name: "Local", online: true, kind: "local" };
  const read = t.mock.fn(() => ({ pages: [{ sourceId: "local", key: "local\u0000local:codex",
    node: local, agent: { provider: "codex" }, tasks: [{ id: "old", title: "Old" }] }] }));
  const invalidate = t.mock.fn((_source: string, _role: string, _empty: undefined) => {});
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
  const roles = Vue.shallowReactive({ selectedRoleId: role, sourceDeviceId: "", catalogFor: () => ({ items: [], loading: true }),
    loadCatalog: t.mock.fn(async (_source: string) => {}) });
  const links = Vue.ref(new Map([["role.agent-sessions", {}]]));
  const directory = { exports: {} as typeof import("../src/workspace/directory") };
  runInNewContext(outputText, {
    exports: directory.exports, AbortController, document: new EventTarget(), window: { setTimeout }, clearTimeout,
    async fetch() {
      return Response.json({ code: 0, data: { ready: true, peerReady: true, sources: role ? [task, peer] : [] } },
        { status: requests++ ? laterStatus : firstStatus });
    },
    require(name: string) {
      if (name === "vue") return { ...Vue, inject: () => ({ links }) };
      if (name === "vue-router") return { useRouter: () => ({}) };
      if (name.endsWith("/roleStore")) return { useRoleStore: () => roles };
      if (name.endsWith("/managerApi")) return { managerEventSource: subscribe };
      if (name.endsWith("/agentSessionClient")) return sessions;
      if (name.endsWith("/agentSessionCache")) return { readAgentSessionOverview: read,
        readAgentSessionSelection: () => undefined, writeAgentSessionOverview: invalidate };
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
  return { shared, roles, read, invalidate, state, titles: () => Array.from(state.sessions.value, item => item.title),
    links, requests: () => requests, streams, event: (name: string, index = streams.length - 1) =>
      streams[index].dispatchEvent(new Event(name)) };
}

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
  w.links.value.set("role.agent-sessions", {});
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
