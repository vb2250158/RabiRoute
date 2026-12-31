import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";

const base = new URL("../../src/plugins/io.rabiroute.manager.message-adapter-control/web/", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, base), "utf8");
const { descriptor } = parse(read("components/RoleBindingEditor.vue"));
const component = compileScript(descriptor, { id: "binding", inlineTemplate: true,
  templateOptions: { compilerOptions: { isCustomElement: tag => tag.startsWith("v-") } } });
const script = ts.transpileModule(component.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;

function fixture(t: TestContext, role = "", source = "") {
  const reads: (AbortSignal | undefined)[] = [], calls: string[] = [], writes: string[] = [], beforeUnmount: (() => void)[] = [], mounted: (() => void)[] = [];
  const gateway = vue.reactive({ id: "example", agentRoleId: role, agentRoleDeviceId: source });
  const local = vue.ref(true);
  const meta = vue.reactive({ managerInstanceId: "first" });
  const api = {
    devices: async () => [{ deviceId: "pc", name: "Test PC" }],
    bootstrap: async () => {},
    page: async (_url: string): Promise<{ roles: { roleId: string; title: string }[]; nextCursor: string | null }> => {
      throw new Error("Role service unavailable");
    }
  };
  const saves: string[] = [];
  const dirty = vue.ref(false);
  const store = { meta, selectedGateway: gateway, isGatewayDirty: (id: string) => id === gateway.id && dirty.value,
    async save(id: string) { saves.push(id); dirty.value = false; },
    updateGatewayField(key: keyof typeof gateway, value: string) {
    writes.push(key); gateway[key] = value; dirty.value = true;
  } };
  const exports: any = {};
  vm.runInNewContext(script, { exports, AbortController, AbortSignal, require(id: string) {
    if (id === "vue") return { ...vue, resolveComponent: (tag: string) => tag, onMounted: (fn: () => void) => mounted.push(fn),
      onBeforeUnmount: (fn: () => void) => beforeUnmount.push(fn) };
    if (id.endsWith("/i18n/index")) return { translateText: String };
    if (id.endsWith("/pluginCatalogStore")) return { pluginCatalogStore: {
      hasActivePlugin(key: string) { assert.equal(key, "io.rabiroute.manager.persona"); return local.value; }
    } };
    if (id.endsWith("/timeoutSettingsClient")) return { getTimeoutMs: () => 25000 };
    if (id.endsWith("/gatewayStore")) return { useGatewayStore: () => store };
    if (id.endsWith("/roleStore")) return { roleRequest(url: string, init?: RequestInit) { reads.push(init?.signal ?? undefined); calls.push(url); return api.page(url); } };
    if (id.endsWith("/remotePersonaReference")) return {
      remotePersonaClient: { async devices() { calls.push("devices"); return api.devices(); } },
      bootstrapRemotePersonaService(device: string) { calls.push("bootstrap:" + device); return api.bootstrap(); },
      remotePersonaServicePath: (device: string, path: string) => "/" + device + path
    };
    throw new Error(id);
  } });
  const scope = vue.effectScope();
  const render = scope.run(() => exports.default.setup({}, { expose() {} }));
  mounted.forEach(fn => fn());
  t.after(() => { beforeUnmount.forEach(fn => fn()); scope.stop(); });
  function props(label: string) {
    function find(node: any): any {
      if (node?.props?.label === label || node?.type === label) return node.props || {};
      if (Array.isArray(node?.children)) for (const child of node.children) { const result = find(child); if (result) return result; }
    }
    return find(render({}, []));
  }
  const open = (label: string) => props(label)["onUpdate:menu"]?.(true);
  const select = (label: string, value: unknown) => props(label)["onUpdate:modelValue"](value);
  return { gateway, calls, reads, writes, api, props, open, select, local, meta, saves, store, dirty };
}
const roles = "绑定角色", devices = "角色来源 PC";

test("a role edit has a scoped save action, never posts a partial remote selection and joins clicks", async t => {
  const f = fixture(t);
  assert.equal(f.props("v-btn"), undefined);
  await f.open(devices); await turn();
  f.select(devices, "pc"); await turn();
  assert.equal(f.props("v-btn").disabled, true);
  await f.props("v-btn").onClick();
  assert.deepEqual(f.saves, []);
  f.api.page = async () => ({ roles: [{ roleId: "Helper", title: "Helper" }], nextCursor: null });
  await f.open(roles); await turn();
  f.select(roles, "Helper"); await turn();
  assert.equal(f.props("v-btn").disabled, false);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  f.store.save = async id => { f.saves.push(id); await hold; f.dirty.value = false; };
  const save = f.props("v-btn").onClick;
  const pending = save(); await save();
  assert.deepEqual(f.saves, ["example"]);
  release(); await pending;
  assert.equal(f.props("v-btn"), undefined);
});

test("a failed binding save keeps the selected role and is scoped to the current connection", async t => {
  const f = fixture(t, "Example");
  f.select("角色文件名", "draft.md"); await turn();
  f.store.save = async () => { throw new Error("Review account settings"); };
  await f.props("v-btn").onClick();
  assert.ok(f.props("v-alert"));
  assert.equal(f.gateway.agentRoleId, "Example");
  assert.equal(f.dirty.value, true);
  f.gateway.id = "next";
  assert.equal(f.props("v-alert"), undefined);
});

test("standalone adapter settings require diagnostics but never contact a role service on mount or route change", async t => {
  assert.match(read("contributions.ts"), /requirements: \["gateway\.diagnostics"\]/);
  assert.match(read("pages/RouteConfigPage.vue"), /<RoleBindingEditor v-if="!embedded"/);
  const f = fixture(t);
  await turn();
  f.gateway.id = "next"; await turn();
  assert.deepEqual(f.calls, []);
  assert.equal(f.props("v-alert"), undefined);
  assert.equal(f.props(roles).items[0].value, "");
  assert.deepEqual(f.writes, []);
});

test("saved references survive offline catalogs and same-source selection; only explicit changes edit the draft", async t => {
  const f = fixture(t, "saved", "pc");
  await turn();
  assert.deepEqual(f.calls, []);
  assert.ok(f.props(devices).items.some((item: any) => item.value === "pc"));
  assert.ok(f.props(roles).items.some((item: any) => item.value === "saved" && !item.title.includes("已归档")));
  f.open(devices); f.open(devices); await turn();
  assert.deepEqual(f.calls, ["devices"]);
  f.select(devices, "pc");
  f.open(roles); f.open(roles); await turn();
  assert.deepEqual(f.calls, ["devices", "bootstrap:pc", "/pc/api/roles?limit=25"]);
  assert.ok(f.props("v-alert"));
  f.select(roles, null); f.select(devices, null);
  assert.equal(f.gateway.agentRoleId, "saved");
  assert.equal(f.props(roles)["model-value"] ?? f.props(roles).modelValue, "saved");
  assert.deepEqual(f.writes, []);
  f.api.page = async url => url.includes("cursor=") ? { roles: [{ roleId: "other", title: "Other" }], nextCursor: null }
    : { roles: [{ roleId: "saved", title: "Saved" }], nextCursor: "next" };
  await f.props("v-btn").onClick();
  assert.equal(f.props("v-alert"), undefined);
  assert.equal(f.props(roles).items.length, 3);
  assert.equal(f.calls.at(-1), "/pc/api/roles?limit=25&cursor=next");
  f.select(roles, "other");
  assert.equal(f.gateway.agentRoleId, "other");
  f.select(roles, "");
  assert.equal(f.gateway.agentRoleId, "");
  assert.deepEqual(f.writes, ["agentRoleId", "agentRoleId"]);
  f.select(roles, "saved"); f.select(devices, "");
  assert.equal(f.gateway.agentRoleId, "");
  assert.equal(f.gateway.agentRoleDeviceId, undefined);
});

test("a stale remote bootstrap cannot issue a catalog read after switching to a different route", async t => {
  const f = fixture(t, "", "pc");
  let resolve!: () => void;
  f.api.bootstrap = () => new Promise<void>(done => { resolve = done; });
  f.open(roles);
  assert.deepEqual(f.calls, ["bootstrap:pc"]);
  f.gateway.id = "other"; f.gateway.agentRoleDeviceId = "";
  await turn(); resolve(); await turn();
  assert.deepEqual(f.calls, ["bootstrap:pc"]);
  f.api.page = async () => ({ roles: [], nextCursor: null });
  f.open(roles); await turn();
  assert.deepEqual(f.calls, ["bootstrap:pc", "/api/roles?limit=25"]);
  assert.deepEqual(f.writes, []);
});

test("switching the route aborts an outstanding read and ignores a late page and its cursor", async t => {
  const f = fixture(t);
  let finish!: () => void;
  f.api.page = () => new Promise(done => {
    finish = () => done({ roles: [{ roleId: "old", title: "Old" }], nextCursor: "stale" });
  });
  f.open(roles);
  assert.equal(f.reads[0]?.aborted, false);
  f.gateway.id = "next";
  assert.equal(f.reads[0]?.aborted, true);
  f.api.page = async () => ({ roles: [{ roleId: "new", title: "New" }], nextCursor: null });
  f.open(roles); await turn();
  finish(); await turn();
  assert.deepEqual(f.calls, ["/api/roles?limit=25", "/api/roles?limit=25"]);
  assert.equal(f.props(roles).items[1].value, "new");
  assert.deepEqual(f.writes, []);
});

test("a disabled local Persona keeps saved bindings and other computers available", async t => {
  const f = fixture(t, "saved");
  f.local.value = false;
  f.open(roles);
  await turn();
  assert.deepEqual(f.calls, []);
  assert.equal(f.gateway.agentRoleId, "saved");
  assert.match(f.props(roles).hint, /本机角色插件/);
  f.select(devices, "unknown");
  assert.deepEqual(f.writes, []);
  f.open(devices); await turn();
  f.select(devices, "pc");
  f.api.page = async () => ({ roles: [{ roleId: "peer", title: "Peer" }], nextCursor: null });
  f.open(roles); await turn();
  assert.deepEqual(f.calls, ["devices", "bootstrap:pc", "/pc/api/roles?limit=25"]);
  f.select(roles, "peer");
  assert.equal(f.gateway.agentRoleId, "peer");
});

test("retirement cancels the local page and a Manager change invalidates both pickers", async t => {
  const f = fixture(t, "saved");
  let release!: () => void;
  const wait = new Promise<void>(done => { release = done; });
  f.api.page = async () => { await wait; return { roles: [{ roleId: "old", title: "Old" }], nextCursor: "stale" }; };
  f.api.devices = async () => { await wait; return [{ deviceId: "old", name: "Old" }]; };
  f.open(devices); f.open(roles);
  f.local.value = false;
  assert.equal(f.reads[0]?.aborted, true);
  f.meta.managerInstanceId = "second";
  release(); await turn();
  assert.deepEqual(f.calls, ["devices", "/api/roles?limit=25"]);
  assert.equal(f.props(devices).items.length, 1);
  f.select(roles, "old"); f.select(devices, "old");
  assert.deepEqual(f.writes, []);
  f.local.value = true;
  f.api.page = async () => ({ roles: [{ roleId: "new", title: "New" }], nextCursor: null });
  f.open(roles); await turn();
  f.meta.managerInstanceId = "third";
  f.select(roles, "new");
  assert.deepEqual(f.writes, []);
  assert.equal(f.gateway.agentRoleId, "saved");
});

test("a repeating cursor stops catalog pagination without erasing the saved binding", async t => {
  const f = fixture(t, "saved");
  f.api.page = async () => {
    if (f.calls.length > 2) throw Error("pagination did not stop");
    return { roles: [], nextCursor: "repeat" };
  };
  f.open(roles); await turn();
  assert.equal(f.calls.length, 2);
  assert.ok(f.props("v-alert"));
  assert.equal(f.gateway.agentRoleId, "saved");
  assert.deepEqual(f.writes, []);
});

test("denied continuation removes the previous page from selectable roles", async t => {
  const f = fixture(t, "saved");
  f.api.page = async url => {
    if (url.includes("cursor=")) throw Object.assign(new Error("denied"), { status: 403 });
    return { roles: [{ roleId: "restricted", title: "Restricted" }], nextCursor: "more" };
  };
  f.open(roles); await turn();
  f.select(roles, "restricted");
  assert.deepEqual(f.writes, []);
  assert.equal(f.props(roles).items.some((x: any) => x.value === "restricted"), false);
  assert.equal(f.gateway.agentRoleId, "saved");
});
