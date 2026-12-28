import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import * as catalog from "../src/components/apiModelCatalog";
import { filterPlatforms, platformList } from "../src/components/subscriptionPlatforms";
import { requestPageRefresh } from "../src/pageRefreshEvent";

const component = new URL("../src/components/ApiModelServices.vue", import.meta.url);
const descriptor = parse(readFileSync(component, "utf8")).descriptor;
const { outputText } = ts.transpileModule(compileScript(descriptor, { id: "services" }).content,
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const required = createRequire(component);
const row = (name: string, provider: string) => ({ name, provider, kind: "llm", id: name, model: name, endpoint: "" });
const configured = { view: "configured", services: [row("Studio", "compatible")], providers: {} };
const subscriptions = { view: "subscriptions", services: [row("Codex · A", "codex-subscription"), row("WorkBuddy · B", "workbuddy-http")], providers: {} };
const settle = () => new Promise(resolve => setImmediate(resolve));

async function mount(t: test.TestContext, read: () => Promise<unknown>, shared?: (kind: string) => Promise<unknown>) {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const module = { exports: {} };
  const scope = vue.effectScope();
  const previews = new Map<string, unknown>();
  let start: () => void, stop: () => void;
  const mocks: Record<string, unknown> = {
    vue: { ...vue, onMounted: (fn: typeof start) => { start = fn; }, onBeforeUnmount: (fn: typeof stop) => { stop = fn; } },
    "../i18n/index": { useI18n: () => ({ isEnglish: vue.ref(false) }) },
    "../userFacingError": { userFacingError: String },
    "../readPreviewCache": {
      readPersistentPreview: () => undefined,
      writePersistentPreview: (key: string[], value: unknown) => previews.set(key[1], value),
      previewAccessDenied: (status: number) => status === 403
    },
    "./apiModelCatalog": {
      ...catalog, readSharedApiModels: (_device: string, kind: string) => shared!(kind),
      readApiModelCatalog: async (view: string, signal: AbortSignal) => {
        assert.ok(signal instanceof AbortSignal);
        return view === "configured" ? configured : read();
      }
    }
  };
  runInNewContext(outputText, {
    window, document, module, exports: module.exports, AbortController, AbortSignal, setTimeout: queueMicrotask,
    require: (name: string) => name.endsWith(".vue") ? {} : mocks[name] ?? required(name)
  });
  const compiled = module.exports as { default: vue.ComponentOptions };
  const props = vue.reactive({ kind: "all", search: "", deviceId: shared ? "peer" : "" });
  const state = scope.run(() => compiled.default.setup!(props, { expose() {}, emit() {} } as vue.SetupContext)) as {
    rows: vue.ComputedRef<{ name: string }[]>;
    apiLoading: vue.ComputedRef<boolean>; apiFailed: vue.ComputedRef<boolean>; subscriptionsLoading: vue.ComputedRef<boolean>;
  };
  start!();
  t.after(() => { stop(); scope.stop(); });
  await settle();
  return { state, window, document, refresh: () => requestPageRefresh(window), previews, names: () => Array.from(state.rows.value, r => r.name).sort() };
}

test("platform search works across a long list, including aliases and spaced names", () => {
  const list = [...platformList, ...Array.from({ length: 16 }, (_, n) => ({ name: "Platform " + n, aliases: "Vendor" + n }))];
  assert.equal(filterPlatforms(list, "").length, list.length);
  for (const [query, expected] of [["chat gpt", "Codex"], ["OPENAI", "Codex"], ["work buddy", "WorkBuddy"],
    ["腾讯", "WorkBuddy"], ["vendor15", "Platform 15"]]) {
    assert.deepEqual(filterPlatforms(list, query).map(p => p.name), [expected]);
  }
  assert.deepEqual(filterPlatforms(list, "unknown"), []);
});

async function mountAccounts(t: test.TestContext, props: { initial: catalog.LoginProvider; accountId?: string; signIn?: boolean; forSwitch?: boolean },
  requestApiModel: (path: string, init: RequestInit) => Promise<unknown>) {
  const dialog = new URL("../src/components/SubscriptionAccounts.vue", import.meta.url);
  const script = compileScript(parse(readFileSync(dialog, "utf8")).descriptor, { id: "accounts" });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const module = { exports: {} };
  let start: () => void, stop: () => void;
  const events: unknown[][] = [];
  const mocks: Record<string, unknown> = {
    vue: { ...vue, onMounted: (fn: typeof start) => { start = fn; }, onBeforeUnmount: (fn: typeof stop) => { stop = fn; } },
    "../i18n/index": { useI18n: () => ({ isEnglish: vue.ref(false) }) },
    "./apiModelCatalog": { requestApiModel },
    "./QuotaAccountNote.vue": {}
  };
  runInNewContext(compiled.outputText, {
    window, document, module, exports: module.exports, AbortController, AbortSignal, clearTimeout, setTimeout, Error,
    setInterval: () => assert.fail("account discovery must not poll"),
    require: (name: string) => mocks[name] ?? required(name)
  });
  const dialogComponent = module.exports as { default: vue.ComponentOptions };
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => dialogComponent.default.setup!(props, {
    expose() {}, emit: (...args: unknown[]) => { events.push(args); }
  } as vue.SetupContext)) as {
    dialogTitle: vue.ComputedRef<string>; accountSearch: vue.Ref<string>;
    renewalAccount: vue.ComputedRef<{ id: string } | undefined>; error: vue.Ref<string>;
    challenge: vue.Ref<{ loginId: string } | undefined>; poll(current: { loginId: string }): Promise<void>;
    start(id?: string, mode?: "device"): Promise<void>; stopLogin(): void;
  };
  start!();
  await settle();
  return { window, document, state, stop: stop!, events, changes: () => events.filter(([name]) => name === "changed").length };
}

test("renewal follows the selected ID across browser and device sign-in, while adding has no target", async t => {
  const accounts = [
    { id: "first", username: "first@example.com" },
    { id: "second", username: "second@example.com" }
  ];
  const starts: (string | undefined)[] = [];
  const { state, stop } = await mountAccounts(t, { initial: "codex", signIn: true, accountId: "second" }, async (path, init) => {
    if (path.endsWith("-accounts")) return { accounts, writable: true, identity: {} };
    const body = JSON.parse(String(init.body));
    if (body.action === "start") starts.push(body.accountId);
    return { loginId: "example" };
  });
  t.after(stop);
  assert.equal(state.dialogTitle.value, "重新登录 · second@example.com");
  assert.equal(state.renewalAccount.value?.id, "second");
  state.stopLogin();
  assert.equal(state.renewalAccount.value?.id, "second");
  state.accountSearch.value = "second";
  await state.start("first", "device");
  assert.equal(state.dialogTitle.value, "重新登录 · first@example.com");
  assert.equal(state.renewalAccount.value?.id, "first");
  state.stopLogin();
  await state.start();
  assert.equal(state.dialogTitle.value, "添加账号");
  assert.equal(state.renewalAccount.value, undefined);
  state.stopLogin();
  await state.start("removed");
  assert.match(state.error.value, /账号已不存在/);
  assert.equal(state.renewalAccount.value, undefined);
  assert.deepEqual(starts, ["second", "first", undefined]);
});

async function mountRenewal(t: test.TestContext, forSwitch: boolean, poll: () => Promise<unknown>) {
  const accounts = [{ id: "first", username: "first@example.com" }, { id: "second", username: "second@example.com" }];
  const requests: unknown[] = [];
  const dialog = await mountAccounts(t, { initial: "codex", signIn: true, accountId: "second", forSwitch }, async (path, init) => {
    if (path.endsWith("-accounts")) return { accounts, writable: true, identity: {} };
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (body.action === "poll") return poll();
    return { loginId: "login-2" };
  });
  t.after(dialog.stop);
  assert.deepEqual(requests, [{ action: "start", provider: "codex", accountId: "second", mode: "browser" }]);
  const challenge = dialog.state.challenge.value!;
  assert.equal(challenge.loginId, "login-2");
  return { ...dialog, requests, poll: () => dialog.state.poll(challenge) };
}

test("only switch authorization returns the selected ID once, ordinary renewal just refreshes accounts", async t => {
  for (const forSwitch of [true, false]) {
    const { state, events, poll, requests } = await mountRenewal(t, forSwitch, async () => ({ state: "connected" }));
    await poll();
    await poll();
    assert.deepEqual(requests.slice(1), [{ action: "poll", provider: "codex", loginId: "login-2" }]);
    assert.deepEqual(events, forSwitch ? [["authorized", "second"]] : [["changed", "codex", false]]);
    assert.equal(state.challenge.value, undefined);
  }
});

test("cancelling a switch ignores a late successful sign-in for the same challenge", async t => {
  const pending = Promise.withResolvers<unknown>();
  const { state, events, poll, requests } = await mountRenewal(t, true, () => pending.promise);
  const reading = poll();
  state.stopLogin();
  pending.resolve({ state: "connected" });
  await reading;
  assert.deepEqual(requests.at(-1), { action: "cancel", provider: "codex", loginId: "login-2" });
  assert.deepEqual(events, []);
});

test("a mismatched account or failed sign-in never proceeds to a desktop switch", async t => {
  for (const [code, message] of [
    ["MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH", /账号不符/], ["MODEL_SERVICE_LOGIN_FAILED", /授权未完成/]
  ] as const) {
    const { state, events, poll } = await mountRenewal(t, true, async () => { throw Error(code); });
    await poll();
    assert.match(state.error.value, message);
    assert.equal(state.renewalAccount.value?.id, "second");
    assert.deepEqual(events, []);
  }
});

test("a proxy rejection during sign-in keeps the selected account and offers actionable guidance", async t => {
  const { state, stop } = await mountAccounts(t, { initial: "codex", signIn: true, accountId: "first" }, async path => {
    if (path.endsWith("-accounts")) return { accounts: [{ id: "first", username: "first@example.com" }], writable: true, identity: {} };
    throw Error("MODEL_SERVICE_CODEX_PROXY_REQUIRED");
  });
  t.after(stop);
  assert.match(state.error.value, /代理和绕过设置/);
  assert.equal(state.renewalAccount.value?.id, "first");
});

test("the WorkBuddy account dialog refreshes on return and stops when closed", async t => {
  let reads = 0;
  const { window, document, changes, stop } = await mountAccounts(t, { initial: "workbuddy" },
    async () => ({ accounts: [], desktop: [{ id: String(++reads) }] }));
  assert.equal(reads, 1);
  document.hidden = true;
  window.dispatchEvent(new Event("focus"));
  assert.equal(reads, 1);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await settle();
  assert.equal(reads, 2);
  assert.equal(changes(), 1);
  stop();
  window.dispatchEvent(new Event("focus"));
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert.equal(reads, 2);
});

test("returning from WorkBuddy scans subscriptions once and skips hidden tabs", async t => {
  let reads = 0;
  const { window, document } = await mount(t, async () => { reads++; return subscriptions; });
  const initial = reads;
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert.equal(reads, initial);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await settle();
  assert.equal(reads, initial + 1);
});

test("configured rows remain usable and loading stays visible until subscriptions arrive", async t => {
  const pending = Promise.withResolvers<unknown>();
  const { state, names } = await mount(t, () => pending.promise);
  assert.deepEqual(names(), ["Studio"]);
  assert.equal(state.apiLoading.value, true);
  assert.equal(state.subscriptionsLoading.value, true);
  pending.resolve(subscriptions);
  await settle();
  assert.deepEqual(names(), ["Codex API", "Studio", "WorkBuddy API"]);
  assert.equal(state.apiLoading.value, false);
  assert.equal(state.apiFailed.value, false);
});

test("a failed shared category does not remove other categories or report a complete refresh", async t => {
  let failure = 0;
  const { refresh, names, state } = await mount(t, async () => assert.fail("unexpected subscription read"), async kind => {
    if (kind === "llm" && failure) throw Object.assign(Error("shared category failed"), { status: failure });
    const services = kind === "llm" ? configured.services : kind === "image"
      ? [{ ...row(failure ? "New" : "Previous", "compatible"), kind }] : [];
    return { services };
  });
  assert.deepEqual(names(), ["Previous", "Studio"]);
  failure = 503;
  assert.equal((await refresh())[0].updated, false);
  assert.deepEqual(names(), ["New", "Studio"]);
  assert.equal(state.apiFailed.value, true);
  failure = 403;
  assert.equal((await refresh())[0].updated, false);
  assert.deepEqual(names(), ["New"]);
});

test("a partial HTTP success is displayed then completed without a page refresh", async t => {
  const current = Promise.withResolvers<unknown>();
  let reads = 0;
  const { state, names } = await mount(t, async () => ++reads === 1
    ? { ...subscriptions, pending: true, services: subscriptions.services.slice(1) }
    : current.promise);
  assert.equal(reads, 2);
  assert.deepEqual(names(), ["Studio", "WorkBuddy API"]);
  assert.equal(state.subscriptionsLoading.value, true);
  current.resolve(subscriptions);
  await settle();
  assert.deepEqual(names(), ["Codex API", "Studio", "WorkBuddy API"]);
  assert.equal(state.apiLoading.value, false);
  assert.equal(state.apiFailed.value, false);
});

test("permanently pending discovery ends with a retry and leaves ready services available", async t => {
  let reads = 0;
  const { state, names, refresh } = await mount(t, async () => ({ ...subscriptions, pending: ++reads <= 6 }));
  assert.equal(reads, 6);
  assert.equal(state.apiFailed.value, true);
  assert.equal(state.apiLoading.value, false);
  assert.deepEqual(names(), ["Codex API", "Studio", "WorkBuddy API"]);
  assert.equal((await refresh())[0].updated, true);
  assert.equal(state.apiFailed.value, false);
});

test("the toolbar refresh waits for new subscriptions and ignores late responses", async t => {
  const stale = Promise.withResolvers<unknown>(), current = Promise.withResolvers<unknown>();
  let reads = 0;
  const { refresh, names, state } = await mount(t, () => ++reads === 1 ? stale.promise : current.promise);
  const receipt = refresh();
  await settle();
  assert.equal(reads, 2);
  assert.equal(state.apiLoading.value, true);
  current.resolve(subscriptions);
  assert.equal((await receipt)[0].updated, true);
  stale.resolve({ ...subscriptions, services: [] });
  await settle();
  assert.deepEqual(names(), ["Codex API", "Studio", "WorkBuddy API"]);
});

test("retry one transient failure, preserve data on continued failure and clear denied subscriptions", async t => {
  let reads = 0;
  const { refresh, names, state, previews } = await mount(t, async () => {
    if (++reads === 2) return subscriptions;
    throw Object.assign(Error("read failed"), { status: reads < 5 ? 503 : 403 });
  });
  assert.equal(reads, 2);
  assert.equal(state.apiFailed.value, false);
  assert.equal((await refresh())[0].updated, false);
  assert.equal(reads, 4);
  assert.equal(state.apiFailed.value, true);
  assert.equal(state.apiLoading.value, false);
  assert.deepEqual(names(), ["Codex API", "Studio", "WorkBuddy API"]);
  assert.equal((await refresh())[0].updated, false);
  assert.equal(reads, 5);
  assert.deepEqual(names(), ["Studio"]);
  assert.equal(previews.get("subscriptions"), undefined);
});
