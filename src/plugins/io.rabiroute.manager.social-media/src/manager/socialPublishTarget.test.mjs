import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, compileTemplate, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import { readRequiredPair } from "../../../../../ribiwebgui/src/readWithinDeadline.ts";
import { createSocialMediaOperations } from "./socialMediaOperations.mjs";
import { buildLoginArgs, buildCheckArgs, buildPublishArgs } from "./socialPlatforms.mjs";

test("personal inbox bridge state is distinct from official and publishing accounts", async () => {
  const operations = createSocialMediaOperations({
    locate: () => ({ path: "" }),
    routeSnapshots: type => [{ status: { messageAdapters: {
      [type]: { authenticated: true, connected: type !== "xiaohongshu-miniapp" }
    } } }],
    fetch: () => assert.fail("directory reads must be local")
  });
  const read = operations.find(op => op.contract.operationId === "manager.social-media.capabilities.read");
  const { body } = await read.handler({});
  for (const [platform, official, ready] of [["douyin", "douyin", 1], ["xiaohongshu", "xiaohongshu-miniapp", 0]]) {
    const item = body.platforms.find(row => row.id === platform);
    assert.equal(item.publishing.toolAvailable, false);
    assert.equal(item.publishing.loginAvailable, false);
    assert.deepEqual(item.privateMessages, { endpointType: official, routes: 1, authenticatedRoutes: ready });
    assert.equal(item.messageEndpoints[0].endpointType, official);
    assert.deepEqual(item.messageEndpoints[1], { endpointType: platform + "-personal", accountType: "personal",
      transport: "bridge", routes: 1, connectedRoutes: 1, authenticatedRoutes: 0 });
  }
});

test("publishing aliases are validated as one exact name for login, check and post", () => {
  for (const platform of ["douyin", "xiaohongshu", "youtube"]) {
    for (const build of [buildCheckArgs, buildLoginArgs, buildPublishArgs]) {
      const input = { platform, title: "fixture", kind: "video", file: "fixture.mp4" };
      for (const account of ["../x", " a", "a ", "A:B", "a/b", "a\\b", "-n", ["ab"], "a".repeat(65)]) {
        assert.match(build({ ...input, account }).error, /account/);
      }
      assert.ok(build({ ...input, account: "发布_01-A" }).args.includes("发布_01-A"));
    }
  }
});

async function mountPage(t, query, handle, catalog = {}) {
  const view = new URL("../../web/pages/SocialPublishPage.vue", import.meta.url);
  const { descriptor } = parse(fs.readFileSync(view, "utf8"));
  const id = "social-target";
  assert.deepEqual(compileTemplate({ id, filename: view.pathname, source: descriptor.template.content }).errors, []);
  const code = transformSync(compileScript(descriptor, { id }).content, { format: "cjs", loader: "ts" }).code;
  const vue = createRequire(import.meta.url)("vue");
  const route = vue.reactive({ query });
  const platforms = ["bilibili", "douyin", "xiaohongshu", "youtube", "zhihu", "hupu", "x"].map(id => ({
    id, title: id, aliases: id === "youtube" ? ["油管"] : [], kinds: ["video"],
    publishing: { kinds: id === "zhihu" ? ["video", "article"] : ["video"], toolAvailable: true,
      ...(id === "zhihu" ? { accounts: ["writer"], requiredFields: { video: ["originality"], article: [] } } : {}),
      ...(id === "youtube" ? { loginMethod: "chrome-profile" } : {}) }
  }));
  let mounted;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, AbortController, setTimeout: catalog.setTimeout ?? setTimeout, clearTimeout: catalog.clearTimeout ?? clearTimeout,
    require: name => name === "vue" ? { ...vue, onMounted: callback => { mounted = callback; } }
      : name.endsWith("/readWithinDeadline") ? { readRequiredPair }
      : name === "vue-router" ? { useRoute: () => route } : { useI18n: () => ({ t: text => text }) },
    async fetch(path, init) {
      if (["/api/social-media/status", "/api/social-media/capabilities"].includes(path)) {
        return catalog.read?.(path, init) ?? Response.json({ code: 0, platforms, installed: true });
      }
      return handle(path, init);
    }
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => module.exports.default.setup({}, { expose() {} }));
  const loaded = mounted();
  if (!catalog.defer) await loaded;
  return { state, route, vue, scope, loaded };
}

test("the first platform list is usable for a draft before capabilities arrive", async t => {
  const caps = Promise.withResolvers();
  const catalog = {
    defer: true,
    read: path => path.endsWith("/capabilities") ? caps.promise : undefined
  };
  const { state, loaded } = await mountPage(t, { platform: "zhihu", account: "writer" }, assert.fail, catalog);
  await new Promise(setImmediate);
  assert.equal(state.current.value.title, "zhihu");
  assert.equal(state.account.value, "writer");
  assert.equal(state.loading.value, true);
  assert.equal(state.canAct.value, false);
  assert.equal(state.canLogin.value, false);
  state.publish.value.title = "unfinished";
  state.account.value = "second";
  state.publish.value.title = "second draft";
  caps.resolve(new Response(null, { status: 503 }));
  await loaded;
  assert.ok(state.catalogError.value);
  assert.equal(state.canAct.value, false);
  assert.equal(state.publish.value.title, "second draft");
  delete catalog.read;
  await state.load();
  assert.equal(state.account.value, "second");
  assert.equal(state.current.value.title, "zhihu");
  assert.equal(state.publish.value.title, "second draft");
  assert.equal(state.canAct.value, true);
});

test("an early platform list is revoked on an access error and late status cannot restore it", async t => {
  const caps = Promise.withResolvers();
  const catalog = { defer: true, read: path => path.endsWith("/capabilities") ? caps.promise : undefined };
  const { state, loaded } = await mountPage(t, { platform: "zhihu", account: "writer" }, assert.fail, catalog);
  await new Promise(setImmediate);
  assert.equal(state.current.value.id, "zhihu");
  state.publish.value.title = "draft";
  caps.resolve(new Response(null, { status: 403 }));
  await loaded;
  assert.equal(state.platforms.value.length, 0);
  assert.equal(state.account.value, "");
  assert.equal(state.publish.value.title, "");
  const late = Promise.withResolvers();
  catalog.read = path => path.endsWith("/status") ? late.promise : new Response(null, { status: 401 });
  await state.load();
  late.resolve(Response.json({ code: 0, platforms: [{ id: "old" }] }));
  await new Promise(setImmediate);
  assert.equal(state.platforms.value.length, 0);
  assert.equal(state.selected.value, "");
});

test("a stalled directory releases refresh, keeps the draft and blocks actions until recovery", async t => {
  let expire;
  const catalog = { setTimeout(callback) { expire = callback; return 1; }, clearTimeout() {} };
  const { state } = await mountPage(t, { platform: "zhihu", account: "writer" }, assert.fail, catalog);
  state.publish.value.title = "my draft";
  const late = Promise.withResolvers();
  const signals = [];
  catalog.read = (_, init) => { signals.push(init.signal); return late.promise; };
  const stalled = state.load();
  await state.load();
  assert.equal(signals.length, 2);
  expire();
  await stalled;
  assert.ok(signals.every(signal => signal.aborted));
  assert.equal(state.loading.value, false);
  assert.ok(state.catalogError.value);
  assert.equal(state.canAct.value, false);
  assert.equal(state.canLogin.value, false);
  assert.equal(state.publish.value.title, "my draft");
  delete catalog.read;
  await state.load();
  late.resolve(Response.json({ code: 0, platforms: [] }));
  await new Promise(setImmediate);
  assert.equal(state.canAct.value, true);
  assert.equal(state.catalogError.value, "");
  assert.equal(state.publish.value.title, "my draft");
});

test("denied directory reads clear private state and leaving the page cancels pending reads", async t => {
  const catalog = {};
  const { state, scope } = await mountPage(t, { platform: "zhihu", account: "writer" }, assert.fail, catalog);
  state.publish.value.title = "private";
  catalog.read = path => path.endsWith("/status") ? undefined : new Response(null, { status: 403 });
  await state.load();
  assert.equal(state.account.value, "");
  assert.equal(state.publish.value.title, "");
  assert.equal(state.capabilities.value.length, 0);
  assert.equal(state.platforms.value.length, 0);
  assert.equal(state.canAct.value, false);
  const late = Promise.withResolvers();
  let signal;
  catalog.read = (_, init) => { signal = init.signal; return late.promise; };
  const pending = state.load();
  scope.stop();
  await pending;
  assert.ok(signal.aborted);
  late.resolve(Response.json({ code: 0, platforms: [{ id: "other" }] }));
  await new Promise(setImmediate);
  assert.equal(state.platforms.value.length, 0);
});

test("a fast service error cannot mask a later denial for a saved account", async t => {
  const catalog = {};
  const { state } = await mountPage(t, { platform: "zhihu", account: "writer" }, assert.fail, catalog);
  state.publish.value.title = "private";
  const later = Promise.withResolvers();
  catalog.read = path => path.endsWith("/status") ? new Response(null, { status: 503 }) : later.promise;
  const refresh = state.load();
  await new Promise(setImmediate);
  assert.equal(state.canAct.value, false);
  later.resolve(new Response(null, { status: 403 }));
  await refresh;
  assert.equal(state.platforms.value.length, 0);
  assert.equal(state.account.value, "");
  assert.equal(state.publish.value.title, "");
});

test("deep links reject mixed identities and discard stale checks, QR codes and drafts", async t => {
  const check = Promise.withResolvers(), login = Promise.withResolvers();
  const { state, route, vue } = await mountPage(t, { platform: "xiaohongshu", account: "本人_1" }, async path => {
    if (path.startsWith("/api/social-media/check?")) return (await check.promise).clone();
    if (path === "/api/social-media/login") return login.promise;
    assert.fail(path);
  });
  assert.equal(state.selected.value, "xiaohongshu");
  assert.equal(state.account.value, "本人_1");
  state.publish.value.title = "private draft";
  const checking = state.checkSession();
  route.query = { platform: "douyin", account: "creator" };
  await vue.nextTick();
  check.resolve(Response.json({ code: 0, valid: true, platform: "xiaohongshu", account: "本人_1" }));
  await checking;
  assert.equal(state.checkResult.value, undefined);
  assert.equal(state.publish.value.title, "");
  assert.equal(state.selected.value, "douyin");
  assert.equal(state.account.value, "creator");
  const signingIn = state.startLogin();
  state.selected.value = "xiaohongshu";
  login.resolve(Response.json({ code: 0, state: "waiting", qrcode: { image_data_url: "data:image/png;base64,x" } }));
  await signingIn;
  assert.equal(state.loginView.value, undefined);
  assert.equal(state.account.value, "");
  route.query = { platform: "youtube", account: "studio_1" };
  await vue.nextTick();
  assert.equal(state.selected.value, "youtube");
  assert.equal(state.account.value, "studio_1");
  assert.equal(state.studio.value, true);
  assert.equal(state.singleSession.value, false);
  assert.ok(state.matchesPlatform("YouTube", "油管", { raw: state.platformItems.value.find(item => item.value === "youtube") }));
  assert.equal(state.canAct.value, true);
  assert.equal(state.loginView.value, undefined);
  await state.checkSession();
  assert.equal(state.checkResult.value, undefined);
  assert.match(state.error.value, /账号不符/);
  route.query = { platform: "zhihu", account: "writer" };
  await vue.nextTick();
  assert.equal(state.account.value, "writer");
  assert.equal(state.savedAccounts.value[0], "writer");
  assert.equal(state.required.value[0], "originality");
  state.publish.value.kind = "article";
  assert.equal(state.required.value.length, 0);
  route.query = { platform: "hupu" };
  await vue.nextTick();
  assert.equal(state.selected.value, "hupu");
  assert.equal(state.savedAccounts.value.length, 0);
  assert.equal(state.account.value, "");
  assert.equal(state.canAct.value, false);
  for (const platform of ["x", "bilibili"]) {
    route.query = { platform };
    await vue.nextTick();
    assert.equal(state.singleSession.value, true);
    assert.equal(state.loginAccount.value, "main");
    assert.equal(state.canLogin.value, true);
  }
  for (const query of [{ platform: "unknown", account: "a" }, { platform: "douyin", account: "../a" },
    { platform: "bilibili", account: "writer" }, { platform: "x", account: "creator" },
    { platform: "youtube", account: "../channel" },
    { platform: "douyin", account: ["first", "second"] }, { account: "a" }]) {
    route.query = query;
    await vue.nextTick();
    assert.equal(state.selected.value, "");
    assert.equal(state.account.value, "");
    assert.equal(state.canAct.value, false);
  }
});

const archive = { aid: 1234, bvid: "BV1234567890", title: "Test upload" };
const inventory = { code: 0, available: true, exhaustive: true, scanned: 1, total: 1, accountId: "101",
  account: "Example", archives: [archive] };
async function uploadPage(t) {
  const intercepted = {
    posted: { code: 0, ...archive },
    inventory,
    deleted: () => Response.json({ code: 0, deleted: true, uncertain: false, ...archive }),
    writes: []
  };
  const { state } = await mountPage(t, { platform: "bilibili" }, async (path, init) => {
    if (path === "/api/social-media/publish") return Response.json(intercepted.posted);
    if (path === "/api/social-media/bilibili/inventory?status=all&size=50&exhaustive=true") {
      assert.equal(init.method, undefined);
      return Response.json(await intercepted.inventory);
    }
    assert.equal(path, "/api/social-media/bilibili/videos/delete");
    assert.equal(init.method, "POST");
    intercepted.writes.push(JSON.parse(init.body));
    return intercepted.deleted();
  });
  state.publish.value.title = archive.title;
  return { state, intercepted };
}

test("delete requires a new verified confirmation and uses the submitted identifiers even after editing the form", async t => {
  const { state, intercepted } = await uploadPage(t);
  await state.submit();
  state.publish.value.title = "another title";
  await state.confirmRemoval();
  await state.inspectRemoval();
  assert.equal(state.removal.value.stage, "confirm");
  assert.equal(state.removal.value.name, "Example");
  state.removal.value.stage = "ready"; // cancel
  await state.confirmRemoval();
  assert.equal(intercepted.writes.length, 0);
  await state.inspectRemoval();
  await Promise.all([state.confirmRemoval(), state.confirmRemoval()]);
  assert.deepEqual(intercepted.writes, [{ expectedUid: "101", ...archive }]);
  assert.equal(state.removal.value, undefined);
  assert.match(state.publishResult.value.text, /稿件已删除/);
});

test("mismatched, incomplete and stale Bilibili receipts cannot open deletion", async t => {
  const { state, intercepted } = await uploadPage(t);
  for (const change of [{ aid: null }, { title: "wrong" }, { bvid: "wrong" }, { uncertain: true }]) {
    intercepted.posted = { code: 0, ...archive, ...change };
    await state.submit();
    assert.equal(state.removal.value, undefined);
  }
  intercepted.posted = { code: 0, ...archive };
  await state.submit();
  for (const change of [{ scanned: 0 }, { exhaustive: false }, { accountId: "" },
    { archives: [{ ...archive, title: "other" }] }, { archives: [{ ...archive, bvid: "BV1111111111" }] },
    { archives: [archive, archive], scanned: 2, total: 2 }]) {
    intercepted.inventory = { ...inventory, ...change };
    await state.inspectRemoval();
    assert.equal(state.removal.value.stage, "ready");
  }
  const stale = Promise.withResolvers();
  intercepted.inventory = stale.promise;
  const reading = state.inspectRemoval();
  state.selected.value = "youtube";
  stale.resolve(inventory);
  await reading;
  assert.equal(state.removal.value, undefined);
  assert.equal(intercepted.writes.length, 0);
});

test("verification, lost responses and mismatched receipts allow only a read-only account-specific recheck", async t => {
  for (const [expected, deleted] of [
    ["verification", () => Response.json({ code: -1, verificationRequired: true }, { status: 400 })],
    ["uncertain", () => { throw new Error("lost"); }],
    ["uncertain", () => Response.json({ code: -1, uncertain: true }, { status: 400 })],
    ["uncertain", () => Response.json({ code: 0, deleted: true, uncertain: false, ...archive, aid: 88 })]
  ]) {
    const { state, intercepted } = await uploadPage(t);
    intercepted.deleted = deleted;
    await state.submit();
    await state.inspectRemoval();
    await state.confirmRemoval();
    assert.equal(state.removal.value.stage, expected);
    await state.inspectRemoval();
    await state.confirmRemoval();
    assert.equal(intercepted.writes.length, 1);
    intercepted.inventory = { ...inventory, accountId: "102", archives: [], total: 0, scanned: 0 };
    await state.inspectRemoval();
    assert.equal(state.removal.value.stage, expected);
    intercepted.inventory.accountId = "101";
    await state.inspectRemoval();
    assert.equal(state.removal.value, undefined);
    assert.match(state.publishResult.value.text, /已不在/);
  }
});

test("the personal account link has a matching Web page contribution in the Manager catalog", async () => {
  const source = fs.readFileSync(new URL("../../manager.mjs", import.meta.url), "utf8");
  const entry = fs.readFileSync(new URL("../../web/entry.ts", import.meta.url), "utf8");
  const pages = [];
  const activate = vm.runInNewContext(source.replace(/^import .*;$/gm, "").replace("export const activate =", "const activate =") + "\nactivate", {
    definePlugin: plugin => plugin
  });
  await activate({
    identity: { instanceId: "manager:social-media" },
    services: { require: () => ({ manager: { readOnly: true } }), provide() {} },
    contributions: { register: item => pages.push(item.value) }
  });
  const page = pages.find(item => item.surface === "web.pages" && item.routeId === "global.social-publish");
  assert.ok(page && page.hosts.includes("web"));
  assert.ok(entry.includes(JSON.stringify(page.routeId)) && entry.includes(JSON.stringify(page.rendererId)));
  assert.ok(entry.includes('path: "/social-publish"'));
});
