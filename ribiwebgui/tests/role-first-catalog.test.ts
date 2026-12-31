import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";

test("role status prefers the role runtime and retains same-source message routes as a fallback", async () => {
  Object.defineProperty(globalThis, "window", {
    value: Object.assign(new EventTarget(), { location: { pathname: "/", hash: "" }, navigator: { language: "zh-CN" } }),
    configurable: true
  });
  const { useGatewayStore } = await import("../src/stores/gatewayStore");
  const { useRoleStore } = await import("../src/stores/roleStore");
  setActivePinia(createPinia());
  const routes = useGatewayStore();
  const roles = useRoleStore();
  const gateway = { configName: "fixture", enabled: true, agentRoleId: "Example" };
  const gateways = [
    { ...gateway, id: "message", messageServiceConnection: true },
    { ...gateway, id: "remote", agentRoleDeviceId: "other-device" },
    { ...gateway, id: "role" }
  ];
  const original = globalThis.fetch;
  globalThis.fetch = async input => {
    const path = new URL(String(input), "http://fixture").pathname;
    if (path === "/meta") return Response.json({ applicationGenerationId: "fixture", managerInstanceId: "fixture" });
    if (path === "/network-options") return Response.json({ code: 0, data: {} });
    assert.equal(path, "/gateways");
    return Response.json({ code: 0, data: { config: { gateways }, manager: gateways.map(({ id }) => ({ id })) } });
  };
  try {
    await routes.load();
    roles.selectedRoleId = "Example";
    assert.equal(roles.selectedRuntime.id, "role");
    routes.gateways.splice(routes.gateways.findIndex(row => row.id === "role"), 1);
    assert.equal(roles.selectedRuntime.id, "message");
    roles.sourceDeviceId = "other-device";
    assert.equal(roles.selectedRuntime.id, "remote");
  } finally {
    globalThis.fetch = original;
  }
});

test("a Manager change detected while saving a route refreshes the selected role avatar", async () => {
  const makeStorage = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key)
    };
  };
  Object.defineProperty(globalThis, "window", {
    value: Object.assign(new EventTarget(), {
      location: { pathname: "/", hash: "" },
      navigator: { language: "zh-CN" },
      sessionStorage: makeStorage(),
      localStorage: makeStorage()
    }),
    configurable: true
  });
  const { useGatewayStore } = await import("../src/stores/gatewayStore");
  const { useRoleStore } = await import("../src/stores/roleStore");
  setActivePinia(createPinia());
  const routes = useGatewayStore();
  const roles = useRoleStore();
  roles.selectedRoleId = "Example";
  const originalFetch = globalThis.fetch;
  let instance = "original";
  let catalogReads = 0;
  let gateway = { id: "example", configName: "example", enabled: true, agentRoleId: "Example" };
  let releaseCatalog!: (response: Response) => void;
  const nextCatalog = new Promise<Response>(resolve => { releaseCatalog = resolve; });
  const example = (version: string) => Response.json({ code: 0, data: {
    nextCursor: null,
    roles: [{ roleId: "Example", title: "Example role", archivedAt: null, avatarConfigured: true, avatarUrl: `/api/roles/Example/avatar?v=${version}` }]
  } });
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input), "http://fixture").pathname;
    if (path === "/meta") return Response.json({ applicationGenerationId: instance, managerInstanceId: instance });
    if (path === "/network-options") return Response.json({ code: 0, data: {} });
    const config = () => ({ code: 0, data: { config: { gateways: [gateway] }, manager: [] },
      routeCatalog: { routeConfigHash: "a".repeat(64) } });
    if (path === "/gateways") return Response.json(config());
    if (path === "/gateways/example/config" && init?.method === "PUT") {
      gateway = JSON.parse(String(init.body));
      return Response.json({ ...config(), receipt: {
        operationId: new Headers(init.headers).get("idempotency-key"), state: "committed", routeConfigHash: "a".repeat(64)
      } });
    }
    assert.equal(path, "/api/roles");
    ++catalogReads;
    if (catalogReads === 2) return nextCatalog;
    return example(catalogReads === 1 ? "old" : instance);
  };
  try {
    await routes.load();
    await roles.loadCatalog();
    instance = "current";
    routes.gateways[0]!.primaryAgentAdapter = "codex";
    await routes.save("example");
    assert.equal(roles.catalog[0]?.avatarUrl, "/api/roles/Example/avatar?v=old");
    assert.equal(roles.catalogFor().cached, true);
    assert.equal(catalogReads, 2);
    releaseCatalog(example("current"));
    await roles.ensureCatalog();
    assert.equal(roles.catalog[0]?.avatarUrl, "/api/roles/Example/avatar?v=current");
    assert.equal(roles.catalogFor().cached, false);
    roles.reloadSelectedCatalogOnReconnect = false;
    instance = "independent";
    await routes.load();
    assert.equal(catalogReads, 2, "a dormant role invalidates old data without refetching");
    assert.equal(roles.catalogFor().loaded, false);
    roles.reloadSelectedCatalogOnReconnect = true;
    await roles.ensureCatalog();
    assert.equal(catalogReads, 3, "a role page can fetch the new catalog on demand");
    assert.equal(roles.catalog[0]?.avatarUrl, "/api/roles/Example/avatar?v=independent");
  } finally {
    releaseCatalog(example("current"));
    globalThis.fetch = originalFetch;
  }
});

test("the role catalog orders across pages by most recent saved activity", async () => {
  Object.defineProperty(globalThis, "window", { value: Object.assign(new EventTarget(), { location: { pathname: "/", hash: "" }, navigator: { language: "zh-CN" } }), configurable: true });
  const { useRoleStore } = await import("../src/stores/roleStore");
  setActivePinia(createPinia());
  const store = useRoleStore();
  const original = globalThis.fetch;
  const row = (roleId: string, lastActiveAt?: number) => ({ roleId, title: roleId, archivedAt: null, lastActiveAt });
  let pages = 0;
  globalThis.fetch = async input => {
    const url = new URL(String(input), "http://fixture");
    assert.equal(url.searchParams.get("activity"), "1");
    const next = ++pages === 1;
    return Response.json({ code: 0, data: {
      roles: next ? [row("Alpha"), row("Beta", 100)] : [row("New", 300), row("Twin", 100)], nextCursor: next ? "Beta" : null
    } });
  };
  try {
    await store.loadCatalog();
    assert.equal(pages, 2);
    assert.deepEqual(store.catalog.map(role => role.roleId), ["New", "Beta", "Twin", "Alpha"]);
  } finally { globalThis.fetch = original; }
});


test("a catalog refresh does not cancel the first-role lookup", async () => {
  Object.defineProperty(globalThis, "window", { value: Object.assign(new EventTarget(), { location: { pathname: "/", hash: "" }, navigator: { language: "zh-CN" } }), configurable: true });
  const { findFirstAvailableRole, useRoleStore } = await import("../src/stores/roleStore");
  setActivePinia(createPinia());
  const original = globalThis.fetch;
  let releaseFirst!: (response: Response) => void;
  const firstResponse = new Promise<Response>(resolve => { releaseFirst = resolve; });
  const page = (roleId: string) => Response.json({ code: 0, data: {
    roles: [{ roleId, title: roleId, archivedAt: null }], nextCursor: null
  } });
  let requests = 0;
  globalThis.fetch = async () => ++requests === 1 ? firstResponse : page("Refreshed");
  try {
    const first = findFirstAvailableRole("");
    const store = useRoleStore();
    await store.loadCatalog();
    releaseFirst(page("First"));
    assert.equal((await first)?.roleId, "First");
    assert.equal(store.catalog[0]?.roleId, "Refreshed");
  } finally { globalThis.fetch = original; }
});

test('partial same-source catalog keeps its old tail until a complete refresh, but auth failure clears it',async()=>{
 Object.defineProperty(globalThis,'window',{value:Object.assign(new EventTarget(),{location:{pathname:'/',hash:''},navigator:{language:'zh-CN'}}),configurable:true});
 const {useRoleStore}=await import('../src/stores/roleStore');setActivePinia(createPinia());const store=useRoleStore();
 const row=(roleId:string)=>({roleId,title:roleId,archivedAt:null});store.selectedRoleId='b';
 const original=globalThis.fetch;let calls=0;
 const page=(...ids:string[])=>Response.json({code:0,data:{roles:ids.map(row),nextCursor:null}});
 try{
  globalThis.fetch=async()=>page('a','b','c');await store.loadCatalog();
  globalThis.fetch=async()=>++calls===1?Response.json({code:0,data:{roles:[row('a')],nextCursor:'page2'}}):Response.json({code:-1,message:'fixture unavailable'},{status:503});
  await assert.rejects(store.loadCatalog(),/unavailable/);assert.deepEqual(store.catalog.map(x=>x.roleId),['a','b','c']);assert.equal(store.selectedRoleId,'b');assert.equal(store.catalogPartial,true);assert.match(store.catalogError,/unavailable/);
  globalThis.fetch=async()=>Response.json({code:0,data:{roles:[row('a')],nextCursor:null}});await store.loadCatalog();assert.deepEqual(store.catalog.map(x=>x.roleId),['a']);assert.equal(store.catalogPartial,false);assert.equal(store.catalogError,'');
  globalThis.fetch=async()=>page('a','b');await store.loadCatalog();
  globalThis.fetch=async()=>Response.json({code:-1,message:'fixture forbidden'},{status:403});await assert.rejects(store.loadCatalog(),/forbidden/);assert.equal(store.catalog.length,0);assert.equal(store.catalogPartial,false);
  globalThis.fetch=async()=>page('private-old');await store.loadCatalog();
  store.sourceDeviceId='other-source';globalThis.fetch=async()=>Response.json({code:-1,message:'new source unavailable'},{status:503});await assert.rejects(store.loadCatalog('other-source',{connect:false}));assert.equal(store.catalog.length,0,'a different source never inherits the old tail');
 }finally{globalThis.fetch=original;}
});

test('obsolete catalog pages and failures cannot replace a newer refresh',async()=>{
 Object.defineProperty(globalThis,'window',{value:Object.assign(new EventTarget(),{location:{pathname:'/',hash:''},navigator:{language:'zh-CN'}}),configurable:true});const {useRoleStore}=await import('../src/stores/roleStore');setActivePinia(createPinia());const store=useRoleStore();
 const original=globalThis.fetch;let release!:(value:Response)=>void,calls=0;const old=new Promise<Response>(resolve=>release=resolve);
 globalThis.fetch=async()=>++calls===1?old:Response.json({code:0,data:{roles:[{roleId:'new',title:'new',archivedAt:null}],nextCursor:null}});
 try{const pending=store.loadCatalog();await store.loadCatalog();release(Response.json({code:-1,message:'old forbidden'},{status:403}));await pending;assert.equal(store.catalog[0]?.roleId,'new');assert.equal(store.catalogError,'');}finally{globalThis.fetch=original;}
});

test("a role explicitly missing an image skips avatar requests and older hosts retain their URL", async () => {
  const { roleForDisplay } = await import("../src/stores/roleStore");
  const role = { roleId: "Example", title: "Example", archivedAt: null, avatarUrl: "/api/roles/Example/avatar" };
  assert.equal(roleForDisplay({ ...role, avatarConfigured: false }).avatarUrl, undefined);
  assert.equal(roleForDisplay({ ...role, avatarConfigured: false }, "other").avatarUrl, undefined);
  assert.equal(roleForDisplay(role).avatarUrl, role.avatarUrl);
  assert.equal(roleForDisplay({ ...role, avatarConfigured: true }).avatarUrl, role.avatarUrl);
});

test("retiring a local role catalog cancels loading without reviving a late response", async t => {
  const { useRoleStore } = await import("../src/stores/roleStore");
  setActivePinia(createPinia());
  const store = useRoleStore();
  let finish!: (response: Response) => void;
  const wait = new Promise<Response>(resolve => { finish = resolve; });
  t.mock.method(globalThis, "fetch", () => wait);
  const active = store.loadCatalog();
  assert.equal(store.catalogFor().loading, true);
  store.invalidateCatalog("");
  finish(Response.json({ code: 0, data: {
    roles: [{ roleId: "retired", title: "Old", archivedAt: null }], nextCursor: null
  } }));
  await active;
  assert.equal(store.catalogFor().loading, false);
  assert.equal(store.catalogFor().loaded, false);
  assert.equal(store.catalog.some(item => item.roleId === "retired"), false);
  store.$dispose();
});

test("a repeated cursor stops both the initial selection and the complete role list", async t => {
  const { useRoleStore, findFirstAvailableRole } = await import("../src/stores/roleStore");
  setActivePinia(createPinia());
  const store = useRoleStore();
  let pages = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++pages > 2) throw Error("pagination did not stop");
    return Response.json({ code: 0, data: { roles: [], nextCursor: "repeat" } });
  });
  await assert.rejects(findFirstAvailableRole(""), /角色目录未能继续加载/);
  assert.equal(pages, 2);
  pages = 0;
  await assert.rejects(store.loadCatalog(), /角色目录未能继续加载/);
  assert.equal(pages, 2);
  assert.equal(store.catalogFor().loading, false);
  store.$dispose();
});
