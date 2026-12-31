import { registerSourcePluginTranslations } from "./plugin-translation-test-host";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";
import * as selection from "../src/messageServices/model/messageServiceSelection";
import { translateText, setLocale } from "../src/i18n/index";
import { NapcatState } from "../../src/shared/napcatStateContract";

const pageSource = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.endpoint.napcat/web/messageEndpoints/NapcatEndpointCard.vue", import.meta.url), "utf8");
const quickSetupSource = fs.readFileSync(new URL("../src/components/QuickSetupDialog.vue", import.meta.url), "utf8");
const historySource = fs.readFileSync(new URL("../src/messageServices/components/NapcatConversationHistory.vue", import.meta.url), "utf8");

const disposePluginTranslations = await registerSourcePluginTranslations();
test.after(disposePluginTranslations);

test("NapCat login copy switches languages without changing account identities or endpoints", () => {
  const cases = [
    ["QQ 已登录", "QQ signed in"],
    ["管理接口", "Management API"],
    ["NapCat 未绑定到启用的 Rabi 消息端，不能启动或登录。", "NapCat is not bound to an enabled Rabi Route and cannot start or sign in."],
    ["一条路由只能绑定一个 QQ，请为另一个 QQ 新建路由。", "A Route can bind only one QQ account. Create another Route for a different account."],
    ["NapCat 停止失败，已阻止重新启动；请重试解绑。", "NapCat could not stop. Restart is blocked; retry removing the binding."],
    ["登录 QQ 与当前路由绑定的账号不一致，请使用绑定账号。", "The sign-in account does not match this Route. Use the bound QQ account."],
    ["NapCat 会话", "NapCat session"],
    ["http://127.0.0.1:6099/webui · 可用", "http://127.0.0.1:6099/webui · available"],
    ["一键启动并在当前卡片管理登录；只有 QQ 安全验证需要你确认", "Start NapCat and manage sign-in on this card. Only QQ security verification needs your confirmation."],
    ["QQ 10000 已登录。", "QQ 10000 is signed in."],
    ["QQ 10000 已离线，请重新登录。", "QQ 10000 is offline. Sign in again."],
    ["扫码登录", "QR sign-in"],
    ["账号密码", "Account and password"],
    ["QQ 未登录", "QQ is signed out"],
    ["去登录", "Sign in"],
    ["当前账号：QQ 10000 示例昵称", "Current account: QQ 10000 示例昵称"],
    ["此 Route 绑定 QQ 10000，但 OneBot HTTP 返回 QQ 20000 / 示例昵称；请检查此实例的 HTTP 地址。", "This Route is bound to QQ 10000, but OneBot HTTP returned QQ 20000 / 示例昵称. Check this instance's HTTP URL."],
    ["NapCat 管理服务未响应（http://127.0.0.1:6099/webui）；请启动此实例后刷新登录状态。", "NapCat management did not respond (http://127.0.0.1:6099/webui). Start this instance and refresh sign-in status."]
  ];
  try {
    setLocale("en");
    for (const [source, english] of cases) assert.equal(translateText(source), english);
    setLocale("zh-CN");
    for (const [source] of cases) assert.equal(translateText(source), source);
  } finally { setLocale("zh-CN"); }
});

test("QQ history offers sign-in only after the bound instance reports a signed-out state", async () => {
  const source = historySource.match(/async function isQqSignedOut\([\s\S]*?\n\}/)?.[0];
  assert.ok(source);
  const createCheck = new Function("fetch", "NapcatState", `${ts.transpile(source, { target: ts.ScriptTarget.ES2022 })}; return isQqSignedOut;`);
  const route = { routeId: "fixture-route", instanceId: "fixture-qq" };
  const signal = new AbortController().signal;
  for (const [status, state, expected] of [
    [200, NapcatState.QuickLoginAvailable, true],
    [200, NapcatState.Offline, true],
    [200, NapcatState.QrLoginRequired, true],
    [200, NapcatState.OnebotNotReady, false],
    [200, NapcatState.Unreachable, false],
    [503, NapcatState.Offline, false]
  ] as const) {
    const check = createCheck((url: string, options: RequestInit) => {
      assert.equal(url, "/api/message/napcat-health");
      assert.equal(options.signal, signal);
      assert.deepEqual(JSON.parse(String(options.body)), { gatewayId: route.routeId, instanceId: route.instanceId, inspectProcesses: false });
      return Response.json({ state }, { status });
    }, NapcatState);
    assert.equal(await check(route, signal), expected, state);
  }
});

function accountEditor(t: test.TestContext) {
  const base = new URL("../src/messageServices/", import.meta.url);
  const read = (file: string) => fs.readFileSync(new URL(file, base), "utf8");
  const sfc = parse(read("components/MessageEndpointEditor.vue")).descriptor;
  const script = compileScript(sfc, { id: "editor" });
  const code = transformSync(script.content, { loader: "ts", format: "cjs", target: "es2022" }).code;
  const module = { exports: {} as any };
  const first = { gatewayId: "one", instanceId: "one", adapter: "napcat", name: "Demo" };
  const target = { ...first, instanceId: "two" };
  const other = { ...target, gatewayId: "other" };
  const store = vue.reactive({
    prepareMessageEndpoint: () => "pending",
    isSavedGateway: () => false,
    discardMessageEndpointDraft: () => {},
    ensureRouteConfig: async () => {},
    loadNetworkOptions: async () => {},
    ensureDiagnostics: async () => {},
    saving: false,
    gateways: [{ id: first.gatewayId }, { id: other.gatewayId }]
  });
  new Function("module", "exports", "require", code)(module, module.exports, (id: string) => {
    if (id === "vue") return vue;
    if (id.endsWith("messageServiceSelection")) return selection;
    if (id.endsWith("gatewayStore")) return { useGatewayStore: () => store };
    if (id.endsWith("i18n/index")) return { useI18n: () => ({ t: String }) };
    if (id.endsWith("pluginCatalogStore")) return { pluginCatalogStore: { settingsRenderers: vue.ref([]) } };
    if (id.endsWith("messageEndpointCatalog")) return { messageEndpointCatalog: () => [{ type: "napcat" }] };
    return {};
  });
  const props = vue.reactive<{ instances: selection.MessageServiceInstance[] }>({ instances: [first, target, other] });
  const events: unknown[][] = [];
  const scope = vue.effectScope();
  const model = scope.run(() => module.exports.default.setup(props, {
    expose() {}, emit: (...args: unknown[]) => events.push(args)
  }));
  t.after(() => scope.stop());
  return { model, store, events, props, first, target, other };
}

test("QQ history opens just the selected sign-in card, then restores multi-account settings", async t => {
  const { model, props, first, target, other, events } = accountEditor(t);
  assert.doesNotMatch(historySource, /routeScopedAdaptersPath|qqLogin/);
  assert.match(historySource, /<slot v-if="!deviceId" name="login"/);
  assert.match(fs.readFileSync(new URL("../src/messageServices/pages/MessageServicesPage.vue", import.meta.url), "utf8"), /#login>[\s\S]*?editor\?\.openLogin\(selected\)/);
  await model.openLogin(target);
  assert.equal(model.editorOpen.value, true);
  assert.deepEqual(model.rows.value, [target]);
  model.editorOpen.value = false;
  model.release();
  assert.deepEqual(events, [["loginClosed", "one"]]);
  const opening = model.openLogin(target);
  props.instances.splice(1, 1);
  await opening;
  assert.equal(model.editorOpen.value, false);
  assert.equal(model.error.value, "消息端实例已不可用");
  await model.open(first);
  assert.deepEqual(model.rows.value, [first, other]);
  assert.equal(model.loginOnly.value, false);
});

test("losing the requested settings account while loading must not open a sibling", async t => {
  const { model, props, first, target, store } = accountEditor(t);
  let reads = 0;
  store.ensureDiagnostics = async () => { reads++; };
  const opening = model.open(first);
  props.instances = [target];
  await opening;
  assert.equal(model.editorOpen.value, false);
  assert.equal(model.error.value, "消息端实例已不可用");
  assert.equal(reads, 0);
});

test("the login button does not reinterpret an unnumbered identity as a new numbered account", async t => {
  const { model, props, first, target, store } = accountEditor(t);
  const old = { ...first, adapter: "mail", instanceId: undefined, acceptsLegacyInstance: true };
  props.instances = [old];
  store.ensureDiagnostics = async () => { props.instances = [{ ...target, adapter: "mail" }]; };
  await model.openLogin(old);
  assert.equal(model.editorOpen.value, false);
  assert.equal(model.error.value, "消息端实例已不可用");
});

test("a narrowed account scope cannot inherit sign-in from an earlier read", async t => {
  const { model, props, first, store } = accountEditor(t);
  const single = { ...first, acceptsLegacyInstance: true };
  props.instances = [single];
  store.ensureDiagnostics = async () => { props.instances = [{ ...first, acceptsLegacyInstance: false }]; };
  await model.openLogin(single);
  assert.equal(model.editorOpen.value, false);
  assert.equal(model.error.value, "消息端实例已不可用");
});

test("revoking one account on the same gateway removes its form even during a save", async t => {
  const { model, props, first, target, store } = accountEditor(t);
  await model.open(first);
  props.instances = [first, target];
  await vue.nextTick();
  assert.deepEqual(model.rows.value, [first, target]);
  assert.equal(model.editorOpen.value, true);
  store.saving = true;
  props.instances = [target];
  await vue.nextTick();
  assert.equal(model.editorOpen.value, false);
  assert.deepEqual(model.rows.value, []);
  assert.equal(model.error.value, "消息端实例已不可用");
});

test("revoking an open login stops the card without a refresh for the removed account", async t => {
  const { model, props, first, target, events } = accountEditor(t);
  await model.openLogin(first);
  props.instances = [target];
  await vue.nextTick();
  assert.equal(model.editorOpen.value, false);
  assert.deepEqual(model.rows.value, []);
  model.release();
  assert.deepEqual(events, []);
});

test("a new account draft is retained when an old account disappears before publication", async t => {
  const { model, props, first, target } = accountEditor(t);
  await model.open(first);
  model.addAccount();
  props.instances = [target];
  await vue.nextTick();
  assert.equal(model.editorOpen.value, true);
  assert.equal(model.pending.value, "pending");
  assert.deepEqual(model.rows.value.map((item: selection.MessageServiceInstance) => item.gatewayId), ["one", "pending"]);
  model.saved("pending");
  props.instances = [{ ...target, name: "Renamed" }];
  await vue.nextTick();
  assert.equal(model.rows.value.length, 2);
});

test("NapCat login stays inside the Route card and exposes the three supported login modes", () => {
  assert.match(pageSource, /QQ 登录控制/);
  const tabs = [...pageSource.matchAll(/<v-tab value="([^"]+)">([^<]+)<\/v-tab>/g)]
    .map(([, mode, label]) => [mode, label]);
  assert.deepEqual(tabs, [["qrcode", "扫码登录"], ["quick", "快速登录"], ["password", "账号密码"]]);
  assert.ok(pageSource.includes('ui.mode = "qrcode"'));
  assert.match(pageSource, /\/api\/message\/napcat-login-panel/);
  assert.match(pageSource, /\/api\/message\/napcat-login-action/);
  assert.match(pageSource, /action: "captcha-login"/);
  assert.match(pageSource, /action: "new-device-login"/);
  assert.match(quickSetupSource, /保存 Route 后，直接在 NapCat 卡片完成快速、密码或扫码登录/);
  for (const source of [pageSource, quickSetupSource]) {
    assert.doesNotMatch(source, /startNapcatAndOpen|openNapcatWebui|打开 NapCat|打开 WebUI|复制 WebUI 登录密钥/);
  }
});

test("NapCat hides login forms after authentication and rejects conflicting account logs", () => {
  const panelLoggedIn = "!napcatLoginUi(instance).panel?.loggedIn";
  const tabs = pageSource.match(/<v-tabs v-if="([^"]+)"/)?.[1];
  const window = pageSource.match(/<v-window v-if="([^"]+)"/)?.[1];
  assert.equal(tabs, panelLoggedIn + " && (loginRequested || napcatLoginUi(instance).panel?.managementAvailable)");
  assert.equal(window, "napcatLoginUi(instance).mode && " + panelLoggedIn + " && napcatLoginUi(instance).panel?.managementAvailable");
  const source = pageSource.match(/function napcatEntryMatchesInstance\([\s\S]*?\n\}/)?.[0];
  assert.ok(source);
  const compiled = ts.transpile(source, { target: ts.ScriptTarget.ES2022 });
  const matches = new Function("napcatAccountUserId", `${compiled}; return napcatEntryMatchesInstance;`)((instance: { botUserId: string }) => instance.botUserId);
  const instance = { id: "bot", botUserId: "10000", gatewayPort: 8789 };
  assert.equal(matches({ event: "login_info", instanceId: "bot", data: { userId: "20000" } }, instance, true), false);
  assert.equal(matches({ event: "login_info", instanceId: "bot", data: { userId: "10000" } }, instance, true), true);
  assert.equal(matches({ instanceId: "other", botUserId: "10000" }, instance, true), false);
  assert.equal(matches({ instanceId: "bot", port: 8790 }, instance, true), false);
});

test("a replacement Manager or conflicting saved account cannot take over a pending login", async t => {
  for (const replacement of [true, false]) {
    const { model, first, store } = accountEditor(t);
    const meta = vue.reactive({ applicationGenerationId: "same", managerInstanceId: "original" });
    Object.assign(store, { meta });
    store.ensureDiagnostics = async () => {
      if (replacement) meta.managerInstanceId = "replacement";
      else Object.assign(store.gateways[0], { napcatInstances: [{ id: "other" }] });
    };
    await model.openLogin(first);
    assert.equal(model.editorOpen.value, false);
    assert.equal(model.error.value, "消息端实例已不可用");
  }
});

test("a superseded provider lookup cannot open an unverified account", async t => {
  const { model, first, store } = accountEditor(t);
  store.ensureDiagnostics = async () => { Object.assign(store, { diagnosticsLoaded: false }); };
  await model.openLogin(first);
  assert.equal(model.editorOpen.value, false);
  assert.equal(model.error.value, "暂时无法读取账号，请重试。");
});
