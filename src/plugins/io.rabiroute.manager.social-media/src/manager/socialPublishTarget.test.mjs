import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, compileTemplate, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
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

test("deep links reject mixed identities and discard stale checks, QR codes and drafts", async t => {
  const view = new URL("../../web/pages/SocialPublishPage.vue", import.meta.url);
  const { descriptor } = parse(fs.readFileSync(view, "utf8"));
  const id = "social-target";
  assert.deepEqual(compileTemplate({ id, filename: view.pathname, source: descriptor.template.content }).errors, []);
  const code = transformSync(compileScript(descriptor, { id }).content, { format: "cjs", loader: "ts" }).code;
  const vue = createRequire(import.meta.url)("vue");
  const route = vue.reactive({ query: { platform: "xiaohongshu", account: "本人_1" } });
  const platforms = ["bilibili", "douyin", "xiaohongshu", "youtube", "zhihu", "hupu", "x"].map(id => ({
    id, title: id, aliases: id === "youtube" ? ["油管"] : [], kinds: ["video"],
    publishing: { kinds: id === "zhihu" ? ["video", "article"] : ["video"], toolAvailable: true,
      ...(id === "zhihu" ? { accounts: ["writer"], requiredFields: { video: ["originality"], article: [] } } : {}),
      ...(id === "youtube" ? { loginMethod: "chrome-profile" } : {}) }
  }));
  const check = Promise.withResolvers(), login = Promise.withResolvers();
  let mounted;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, AbortController,
    require: name => name === "vue" ? { ...vue, onMounted: callback => { mounted = callback; } }
      : name === "vue-router" ? { useRoute: () => route } : { useI18n: () => ({ t: text => text }) },
    async fetch(path) {
      if (path.startsWith("/api/social-media/check?")) return (await check.promise).clone();
      if (path === "/api/social-media/login") return login.promise;
      assert.ok(["/api/social-media/status", "/api/social-media/capabilities"].includes(path));
      return Response.json({ code: 0, platforms, installed: true });
    }
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => module.exports.default.setup({}, { expose() {} }));
  await mounted();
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
