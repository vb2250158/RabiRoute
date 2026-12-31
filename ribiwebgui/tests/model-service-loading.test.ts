import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { deferred } from "./deferred";
import { volcanoCatalog } from "../../packages/desktop-voice-service/src/speech-catalog.mjs";
import * as catalog from "../src/components/apiModelCatalog";
import type { ApiModelLibraryRow } from "../src/components/modelLibraryPresentation";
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

type ServiceFixture = {
  configured?(): Promise<unknown>;
  metadata?(): Promise<unknown>;
  request?(path: string, init: RequestInit): Promise<unknown>;
  post?(value: Record<string, unknown>): Promise<unknown>;
};
const metadata = () => ({ ok: true, json: async () => ({ applicationGenerationId: "generation", managerInstanceId: "manager" }) });

async function mount(t: test.TestContext, read: () => Promise<unknown>, shared?: (kind: string) => Promise<unknown>, fixture: ServiceFixture = {},
  focus?: { focusedService: string; focusedModelService: string }) {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const module = { exports: {} };
  const scope = vue.effectScope();
  const previews = new Map<string, unknown>();
  const events: string[] = [];
  let start: () => void, stop: () => void;
  const mocks: Record<string, unknown> = {
    vue: { ...vue, onMounted: (fn: typeof start) => { start = fn; }, onBeforeUnmount: (fn: typeof stop) => { stop = fn; } },
    "../i18n/index": { useI18n: () => ({ isEnglish: vue.ref(false) }) },
    "../userFacingError": { userFacingError: String },
    "../readPreviewCache": {
      readPersistentPreview: () => undefined,
      writePersistentPreview: (key: string[], value: unknown) => previews.set(key[1], value),
      previewAccessDenied: (status: number) => [401, 403, 404].includes(status)
    },
    "./apiModelCatalog": {
      ...catalog, readSharedApiModels: (_device: string, kind: string) => shared!(kind),
      readApiModelCatalog: async (view: string, signal: AbortSignal) => {
        assert.ok(signal instanceof AbortSignal);
        return view === "configured" ? fixture.configured?.() ?? configured : read();
      },
      requestApiModel: async (path: string, init: RequestInit) => {
        assert.equal(path, "/api/model-services/api-models");
        assert.equal(init.method, "POST");
        const headers = new Headers(init.headers);
        assert.equal(headers.get("x-rabiroute-expected-application-generation-id"), "generation");
        assert.equal(headers.get("x-rabiroute-expected-manager-instance-id"), "manager");
        if (fixture.request) return fixture.request(path, init);
        if (!fixture.post) assert.fail("unexpected API model write");
        return fixture.post(JSON.parse(String(init.body)));
      }
    }
  };
  runInNewContext(outputText, {
    window, document, module, exports: module.exports, AbortController, AbortSignal, setTimeout: queueMicrotask,
    fetch: (url: string) => {
      assert.equal(url, "/meta");
      return fixture.metadata?.() ?? metadata();
    },
    require: (name: string) => name.endsWith(".vue") ? {} : mocks[name] ?? required(name)
  });
  const compiled = module.exports as { default: vue.ComponentOptions };
  const props = vue.reactive({ kind: "all", search: "", deviceId: shared ? "peer" : "", ...focus });
  const state = scope.run(() => compiled.default.setup!(props, { attrs: {}, slots: {}, expose() {}, emit: (name: string) => { events.push(name); } })) as {
    rows: vue.ComputedRef<ApiModelLibraryRow[]>;
    detailId: vue.Ref<string>; catalogModelId: vue.Ref<string>;
    apiLoading: vue.ComputedRef<boolean>; apiFailed: vue.ComputedRef<boolean>; subscriptionsLoading: vue.ComputedRef<boolean>;
    protocols: vue.ComputedRef<{value: string; title: string}[]>; key: vue.Ref<string>;
    providerAccount: vue.ComputedRef<catalog.ApiModelService>; arkStatus: vue.ComputedRef<catalog.VolcengineCatalog>;
    draft: vue.Ref<catalog.ApiModelService | undefined>; original: vue.Ref<catalog.ApiModelService | undefined>;
    catalogDetail: vue.ComputedRef<unknown>; accountsOpen: vue.Ref<unknown>; importOpen: vue.Ref<boolean>;
    sharedDetail: vue.Ref<{ id: string } | undefined>; canManage: vue.ComputedRef<boolean>; importApi(): void; openAccounts(): void;
    speechSettings: vue.ComputedRef<boolean>; saveNotice: vue.Ref<string>; accountError: vue.Ref<string>;
    speechModelOptions: vue.ComputedRef<{ value: string }[]>; speechBilling: vue.ComputedRef<{ value: string }[]>;
    speechVoices: vue.ComputedRef<typeof volcanoCatalog.tts.voices>; speechIssue: vue.ComputedRef<string>;
    applySpeechModel(model: string): void; applyRecognitionMode(mode: string): void;
    addApi(): void; chooseProtocol(protocol: string): void; save(): Promise<void>; editApiModel(id: string): void;
    persist(request: Record<string, unknown>): Promise<void>; openService(id: string): void;
  };
  start!();
  t.after(() => { stop(); scope.stop(); });
  await settle();
  return { state, window, document, events, emitted: events, refresh: () => requestPageRefresh(window), previews, names: () => Array.from(state.rows.value, r => r.name).sort() };
}

const volcano = { id: "volcengine", label: "火山豆包", defaults: {} };
const voiceOwner = { ...row("Voice", volcano.id), kind: "tts", id: "saved-tts", providerAccountId: "saved-tts",
  providerAccountName: "火山引擎", arkCredential: "shared" as const, configured: true, model: "seed-tts-2.0", voice: "voice" };
const voiceCatalog = {
  view: "configured", services: [voiceOwner, { ...voiceOwner, kind: "asr", id: "saved-asr", model: "bigmodel" }],
  providers: { llm: [{ id: "compatible", label: "Compatible", defaults: {} }, volcano], tts: [volcano], asr: [volcano] }
};
const arkCatalog = { view: "subscriptions", services: [], volcengineCatalogs: [{ providerAccountId: "saved-tts", status: "auth-failed", count: 0 }] };

test("a local library link opens exactly the requested ASR service once without waiting for Ark", async t => {
  const pending = Promise.withResolvers<typeof arkCatalog>();
  const focus = { focusedService: "api-family:volcengine:saved-tts", focusedModelService: "saved-asr" };
  const { state, events, refresh } = await mount(t, () => pending.promise, undefined,
    { configured: async () => voiceCatalog, post: async () => assert.fail("navigation must not save") }, focus);
  assert.equal(state.detailId.value, focus.focusedService);
  assert.equal(state.catalogModelId.value, "saved-asr");
  state.detailId.value = "";
  pending.resolve(arkCatalog);
  await settle();
  await refresh();
  assert.equal(state.detailId.value, "");
  assert.deepEqual(events, ["modelFocusHandled"]);
});

test("Ark waits for a matching subscription and never substitutes the same model on another account", async t => {
  const entry = { ...voiceOwner, kind: "llm", model: "matching-name", id: "ark-child", catalogProvider: "compatible" };
  const other = { ...voiceOwner, id: "second", providerAccountId: "second" };
  const models = { ...arkCatalog, services: [entry, { ...entry, id: "ark-other", providerAccountId: "second" }] };
  const fixture = { configured: async () => ({ ...voiceCatalog, services: [...voiceCatalog.services, other] }),
    post: async () => assert.fail("navigation must not save") };
  for (const focusedModelService of ["ark-other", "ark-child"]) {
    const pending = Promise.withResolvers<typeof models>();
    const { state, events } = await mount(t, () => pending.promise, undefined, fixture,
      { focusedService: "api-family:volcengine:saved-tts", focusedModelService });
    assert.equal(state.detailId.value, "");
    pending.resolve(models);
    await settle();
    assert.equal(state.catalogModelId.value, focusedModelService === "ark-child" ? "ark-child" : "");
    assert.deepEqual(events, ["modelFocusHandled"]);
  }
});

test("a shared computer never opens a local Volcengine account from a library link", async t => {
  const { state, events } = await mount(t, async () => arkCatalog, async () => voiceCatalog, undefined,
    { focusedService: "api-family:volcengine:saved-tts", focusedModelService: "saved-asr" });
  assert.equal(state.detailId.value, "");
  assert.deepEqual(events, []);
});

test("one Volcengine protocol creates an account with the key alone, only publishing after a matching readback", async t => {
  const key = randomUUID();
  let submitted = false;
  const confirmation = Promise.withResolvers<typeof voiceCatalog>();
  const { state, previews, events } = await mount(t, async () => arkCatalog, undefined, {
    configured: async () => submitted ? confirmation.promise : { ...voiceCatalog, services: [] },
    post: async body => {
      const { apiKey, ...request } = body;
      assert.ok(apiKey === key);
      assert.deepEqual(request, { kind: "provider", provider: "volcengine", name: "火山引擎" });
      submitted = true;
      return voiceOwner;
    }
  });
  state.addApi();
  const options = state.protocols.value.filter(item => item.value.includes(volcano.id));
  assert.equal(options.length, 1);
  assert.equal(options[0].title, "火山引擎");
  state.chooseProtocol(options[0].value);
  state.key.value = key;
  const saving = state.save();
  await settle();
  assert.equal(submitted, true);
  assert.ok(!state.key.value);
  assert.deepEqual(events, []);
  assert.equal(state.rows.value.length, 0);
  confirmation.resolve(voiceCatalog);
  await saving;
  assert.deepEqual(events, ["saved"]);
  assert.equal(state.rows.value.length, 1);
  assert.equal(state.rows.value[0].connectionId, "saved-tts");
  assert.ok(!JSON.stringify([...previews.values()]).includes(key));
});

test("Ark authentication failure leaves the speech owner and per-model settings available without another credential", async t => {
  let posted: Record<string, unknown> | undefined;
  const { state, events } = await mount(t, async () => arkCatalog, undefined, {
    configured: async () => voiceCatalog, post: async body => { posted = body; return voiceCatalog.services[1]; }
  });
  state.editApiModel(state.rows.value[0].id);
  assert.equal(state.providerAccount.value.id, "saved-tts");
  assert.equal(state.arkStatus.value.status, "auth-failed");
  assert.equal(state.rows.value[0].arkIssue, "请检查方舟密钥");
  state.openService("saved-asr");
  assert.equal(state.speechSettings.value, true);
  state.chooseProtocol("provider:volcengine");
  assert.ok(state.draft.value);
  assert.equal(state.draft.value.kind, "asr");
  state.key.value = randomUUID();
  await state.save();
  assert.equal(posted?.id, "saved-asr");
  assert.ok(posted && !("apiKey" in posted));
  assert.deepEqual(events, ["saved"]);
});

async function speechEditor(t: test.TestContext, initial: catalog.ApiModelService) {
  const writes: Record<string, unknown>[] = [];
  const current = { ...initial };
  const { state, events } = await mount(t, async () => arkCatalog, undefined, {
    configured: async () => ({ ...voiceCatalog, services: voiceCatalog.services.map(row => row.id === initial.id ? { ...current } : row) }),
    post: async body => { writes.push(body); Object.assign(current, body); return { ...current }; }
  });
  state.editApiModel(state.rows.value[0].id);
  state.openService(initial.id!);
  assert.ok(state.draft.value);
  return { state, writes, events, draft: state.draft.value };
}

test("Volcengine switches public voice and resource together and rejects a conflicting preset before POST", async t => {
  const v2 = "zh_female_tuanzi_uranus_bigtts";
  const { state, writes, draft, events } = await speechEditor(t, { ...voiceOwner, resourceId: "seed-tts-2.0", voice: v2 });
  state.applySpeechModel("seed-tts-1.0");
  assert.equal(draft.resourceId, "seed-tts-1.0");
  assert.ok(state.speechVoices.value.length);
  assert.ok(state.speechVoices.value.every(v => v.bidirectional && v.id !== "---" && v.model === draft.model));
  const preset = draft.voice;
  assert.ok(state.speechVoices.value.some(v => v.id === preset));
  draft.resourceId = "seed-tts-1.0-concurr";
  for (const unavailable of [v2, "---", "th_female_cake_uranus_bigtts"]) {
    draft.voice = unavailable;
    assert.match(state.speechIssue.value, /音色/);
    await state.save();
  }
  assert.equal(writes.length, 0);
  draft.voice = preset;
  await state.save();
  assert.deepEqual(events, ["saved"]);
  assert.equal(writes[0].model, "seed-tts-1.0");
  assert.equal(writes[0].resourceId, "seed-tts-1.0-concurr");
  assert.equal(writes[0].voice, preset);
  assert.ok(!("apiKey" in writes[0]));
});

test("Volcengine retains private IDs, restricts billing by version and repairs mismatched stored resources in the draft", async t => {
  const custom = "private-voice";
  const initial = { ...voiceOwner, model: "seed-tts-1.0", resourceId: "seed-tts-2.0", voice: custom };
  const { state, writes, draft } = await speechEditor(t, initial);
  assert.equal(initial.resourceId, "seed-tts-2.0");
  assert.equal(draft.resourceId, "seed-tts-1.0");
  draft.resourceId = "seed-tts-1.0-concurr";
  state.applySpeechModel("seed-icl-1.0");
  assert.equal(draft.resourceId, "seed-icl-1.0-concurr");
  assert.equal(state.speechVoices.value.length, 0);
  assert.equal(draft.voice, custom);
  state.applySpeechModel("seed-icl-2.0");
  assert.equal(state.speechBilling.value.length, 1);
  assert.equal(draft.resourceId, "seed-icl-2.0");
  assert.equal(draft.voice, custom);
  draft.resourceId = "seed-tts-2.0";
  await state.save();
  assert.equal(writes.length, 0);
  state.applySpeechModel("seed-icl-2.0");
  await state.save();
  assert.equal(writes[0].resourceId, "seed-icl-2.0");
  assert.equal(writes[0].voice, custom);
});

test("switching to a clone from a preset requires an explicit ID and switching back restores the saved preset", async t => {
  const voice = "zh_female_vv_uranus_bigtts";
  const { state, writes, draft } = await speechEditor(t, { ...voiceOwner, voice });
  state.applySpeechModel("seed-icl-2.0");
  assert.equal(draft.voice, "");
  await state.save();
  assert.equal(writes.length, 0);
  state.applySpeechModel("seed-tts-2.0");
  assert.equal(draft.voice, voice);
});

test("ASR only offers supported streaming models and carries the billing method across recognition versions", async t => {
  const { state, writes, draft } = await speechEditor(t, {
    ...voiceCatalog.services[1], voice: undefined, resourceId: "volc.seedasr.sauc.concurrent",
    endpoint: volcanoCatalog.asr.modes[0].endpoint, recognitionMode: "realtime"
  });
  assert.deepEqual(Array.from(state.speechModelOptions.value, item => item.value), ["bigmodel", "bigmodel-1.0"]);
  state.applySpeechModel("file-idle");
  assert.equal(draft.model, "bigmodel");
  state.applySpeechModel("bigmodel-1.0");
  assert.equal(draft.resourceId, "volc.bigasr.sauc.concurrent");
  state.applyRecognitionMode("utterance");
  assert.equal(draft.endpoint, volcanoCatalog.asr.modes.find(mode => mode.id === "utterance")?.endpoint);
  await state.save();
  assert.equal(writes[0].id, "saved-asr");
  assert.equal(writes[0].model, "bigmodel-1.0");
  assert.equal(writes[0].resourceId, "volc.bigasr.sauc.concurrent");
  assert.equal(writes[0].recognitionMode, "utterance");
  assert.ok(!("apiKey" in writes[0]) && !("voice" in writes[0]));
});

test("a stale readback cannot publish a separate Ark key as saved or repeat a write", async t => {
  let submitted = 0;
  const key = randomUUID();
  const { state, events, refresh } = await mount(t, async () => arkCatalog, undefined, {
    configured: async () => voiceCatalog,
    post: async body => {
      submitted++;
      const { arkApiKey, ...request } = body;
      assert.ok(arkApiKey === key);
      assert.deepEqual(request, { id: "saved-tts", kind: "provider", name: "火山引擎", provider: "volcengine" });
      return { ...voiceOwner, arkCredential: "separate" };
    }
  });
  state.editApiModel(state.rows.value[0].id);
  await state.persist(catalog.volcengineAccountRequest("", "", voiceOwner, true, key));
  assert.deepEqual(events, []);
  assert.match(state.saveNotice.value, /暂未确认/);
  await refresh();
  assert.equal(submitted, 1);
});

test("a rejected credential never reaches the error text, provider state or preview cache", async t => {
  const secret = randomUUID();
  const { state, events, previews } = await mount(t, async () => arkCatalog, undefined, {
    configured: async () => voiceCatalog,
    post: async () => { throw Error(secret); }
  });
  state.editApiModel(state.rows.value[0].id);
  await state.persist(catalog.volcengineAccountRequest("", secret, voiceOwner));
  assert.ok(state.accountError.value);
  assert.ok(!JSON.stringify([state.accountError.value, state.providerAccount.value, ...previews.values()]).includes(secret));
  assert.deepEqual(events, []);
});

test("a legacy speech key can activate Ark before other subscriptions finish, without writing a credential", async t => {
  const pending = Promise.withResolvers<typeof arkCatalog>();
  const legacy = { ...voiceCatalog, volcengineCatalogs: [{ providerAccountId: "saved-tts", status: "unconfigured", count: 0 }] };
  const { state, events } = await mount(t, () => pending.promise, undefined, {
    configured: async () => legacy,
    post: async body => {
      assert.deepEqual(body, { kind: "provider", provider: "volcengine", name: "火山引擎", id: "saved-tts" });
      return voiceOwner;
    }
  });
  state.editApiModel(state.rows.value[0].id);
  assert.equal(state.arkStatus.value.status, "unconfigured");
  assert.equal(state.subscriptionsLoading.value, true);
  await state.persist(catalog.volcengineAccountRequest("", "", state.providerAccount.value));
  assert.deepEqual(events, ["saved"]);
  pending.resolve(arkCatalog);
  await settle();
  assert.equal(state.rows.value[0].arkIssue, "请检查方舟密钥");
});

test("platform search works across a long list, including aliases and spaced names", () => {
  const list = [...platformList, ...Array.from({ length: 16 }, (_, n) => ({ name: "Platform " + n, aliases: "Vendor" + n }))];
  assert.equal(filterPlatforms(list, "").length, list.length);
  for (const [query, expected] of [["chat gpt", "Codex"], ["OPENAI", "Codex"], ["work buddy", "WorkBuddy"],
    ["腾讯", "WorkBuddy"], ["vendor15", "Platform 15"]]) {
    assert.deepEqual(filterPlatforms(list, query).map(p => p.name), [expected]);
  }
  assert.deepEqual(filterPlatforms(list, "unknown"), []);
});

const rosterFixture = { accounts: [{ id: "old", username: "first@example.com" }], available: [], writable: true,
  identity: { applicationGenerationId: "fixture-generation", managerInstanceId: "fixture-manager" } };

async function mountAccounts(t: test.TestContext, props: { initial: catalog.LoginProvider; accountId?: string; signIn?: boolean; forSwitch?: boolean },
  requestApiModel: (path: string, init: RequestInit) => Promise<unknown>, deadline = (ms: number) => AbortSignal.timeout(ms)) {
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
    window, document, module, exports: module.exports, AbortController, clearTimeout, setTimeout, Error,
    AbortSignal: { any: (signals: AbortSignal[]) => AbortSignal.any(signals), timeout: deadline },
    setInterval: () => assert.fail("account discovery must not poll"),
    require: (name: string) => mocks[name] ?? required(name)
  });
  const dialogComponent = module.exports as { default: vue.ComponentOptions };
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => dialogComponent.default.setup!(props, {
    attrs: {}, slots: {}, expose() {}, emit: (...args: unknown[]) => { events.push(args); }
  })) as {
    dialogTitle: vue.ComputedRef<string>; accountSearch: vue.Ref<string>;
    load(next?: catalog.LoginProvider): Promise<void>; loading: vue.Ref<boolean>; needsReadback: vue.ComputedRef<boolean>;
    roster: vue.Ref<typeof rosterFixture | undefined>; update(account: { id: string }, action: "remove"): Promise<void>;
    renewalAccount: vue.ComputedRef<{ id: string } | undefined>; error: vue.Ref<string>;
    challenge: vue.Ref<{ loginId: string } | undefined>; poll(current: { loginId: string }): Promise<void>;
    start(id?: string, mode?: "device"): Promise<void>; stopLogin(): void;
  };
  start!();
  await settle();
  return { window, document, state, stop: stop!, events, changes: () => events.filter(([name]) => name === "changed").length };
}

test("a stuck account lookup releases sign-in and a reread never replays it", async t => {
  const calls: string[] = [];
  const late = deferred<unknown>();
  const deadlines: AbortController[] = [];
  let signal: AbortSignal | null | undefined;
  const { state, stop, events } = await mountAccounts(t, { initial: "codex", accountId: "old", signIn: true }, async (_, init) => {
    calls.push(init.method || "GET");
    if (calls.length !== 1) return rosterFixture;
    signal = init.signal;
    return late.promise; // Prove that even a transport ignoring abort cannot overwrite the reread.
  }, ms => {
    assert.equal(ms, 15_000);
    const clock = new AbortController();
    deadlines.push(clock);
    return clock.signal;
  });
  t.after(stop);
  assert.equal(state.loading.value, true);
  deadlines[0].abort(new DOMException("late", "TimeoutError"));
  await settle();
  assert.equal(signal?.aborted, true);
  assert.equal(state.loading.value, false);
  assert.ok(state.error.value);
  await state.load();
  late.resolve({ ...rosterFixture, accounts: [] });
  await settle();
  assert.equal(state.renewalAccount.value?.id, "old");
  assert.equal(state.error.value, "");
  assert.deepEqual(calls, ["GET", "GET"]);
  assert.deepEqual(events, []);
});

test("only confirmed account lists permit writes and a denied read clears private rows", async t => {
  const calls: string[] = [];
  const { state, stop, events } = await mountAccounts(t, { initial: "codex" }, async (_, init) => {
    calls.push(init.method || "GET");
    if (calls.length === 2) throw Object.assign(new Error("HTTP_503"), { status: 503 });
    if (calls.length === 3) throw Object.assign(new Error("HTTP_403"), { status: 403 });
    return rosterFixture;
  });
  t.after(stop);
  await state.load();
  assert.equal(state.roster.value?.accounts[0].id, "old");
  assert.equal(state.needsReadback.value, true);
  await state.start("old", "device");
  await state.update({ id: "old" }, "remove");
  await state.load();
  assert.equal(state.roster.value, undefined);
  assert.match(state.error.value, /权限/);
  await state.load();
  assert.equal(state.needsReadback.value, false);
  assert.deepEqual(calls, ["GET", "GET", "GET", "GET"]);
  assert.deepEqual(events, []);
});

test("desktop access loss retires an old roster and late reads respect the current owner", async t => {
  const pending = deferred<unknown>();
  let reads = 0;
  const { state, window, stop, events } = await mountAccounts(t, { initial: "workbuddy" }, async () => {
    reads++;
    if (reads === 2) return pending.promise;
    if (reads === 4) throw Object.assign(new Error("HTTP_401"), { status: 401 });
    return { ...rosterFixture, accounts: [{ id: String(reads) }] };
  });
  t.after(stop);
  window.dispatchEvent(new Event("focus"));
  await state.load();
  pending.reject(Object.assign(new Error("HTTP_403"), { status: 403 }));
  await settle();
  assert.equal(state.roster.value?.accounts[0].id, "3");
  window.dispatchEvent(new Event("focus"));
  await settle();
  assert.equal(state.roster.value, undefined);
  assert.match(state.error.value, /登录/);
  assert.deepEqual(events, []);
});

test("an ambiguous write stays with its original provider until a matching GET succeeds", async t => {
  const calls: string[] = [];
  const { state, stop, events } = await mountAccounts(t, { initial: "codex" }, async (_, init) => {
    calls.push(init.method || "GET");
    if (init.method === "DELETE") throw new TypeError("connection closed");
    return rosterFixture;
  });
  t.after(stop);
  await state.update({ id: "old" }, "remove");
  await state.update({ id: "old" }, "remove");
  await state.load("workbuddy");
  assert.deepEqual(events, []);
  await state.load("codex");
  await state.load();
  assert.deepEqual(events, [["changed", "codex", true]]);
  assert.deepEqual(calls, ["GET", "DELETE", "GET", "GET", "GET"]);
});

test("an interrupted login launch cannot issue a second start on readback", async t => {
  const calls: string[] = [];
  const { state, stop, events } = await mountAccounts(t, { initial: "codex" }, async (_, init) => {
    calls.push(init.method || "GET");
    if (init.method === "POST") throw new TypeError("connection closed");
    return rosterFixture;
  });
  t.after(stop);
  await state.start("old", "device");
  await state.start("old", "device");
  assert.equal(state.needsReadback.value, true);
  await state.load();
  assert.equal(state.needsReadback.value, false);
  assert.deepEqual(calls, ["GET", "POST", "GET"]);
  assert.deepEqual(events, []);
});

test("renewal follows the selected ID across browser and device sign-in, while adding has no target", async t => {
  const accounts = [
    { id: "first", username: "first@example.com" },
    { id: "second", username: "second@example.com" }
  ];
  const starts: (string | undefined)[] = [];
  const { state, stop } = await mountAccounts(t, { initial: "codex", signIn: true, accountId: "second" }, async (path, init) => {
    if (path.endsWith("-accounts")) return { ...rosterFixture, accounts };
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
    if (path.endsWith("-accounts")) return { ...rosterFixture, accounts };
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
  const pending = deferred<unknown>();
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
    if (path.endsWith("-accounts")) return { ...rosterFixture, accounts: [{ id: "first", username: "first@example.com" }] };
    throw Error("MODEL_SERVICE_CODEX_PROXY_REQUIRED");
  });
  t.after(stop);
  assert.match(state.error.value, /代理和绕过设置/);
  assert.equal(state.renewalAccount.value?.id, "first");
});

test("the WorkBuddy account dialog refreshes on return and stops when closed", async t => {
  let reads = 0;
  const { window, document, changes, stop } = await mountAccounts(t, { initial: "workbuddy" },
    async () => ({ ...rosterFixture, accounts: [], desktop: [{ id: String(++reads) }] }));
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
  const pending = deferred<unknown>();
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

test("shared rows appear before slow categories and a denial immediately closes the affected detail", async t => {
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  let denied = false;
  const { refresh, names, state, previews } = await mount(t, async () => assert.fail("unexpected subscription read"), async kind => {
    if (kind === "image") return denied ? second.promise : first.promise;
    if (kind === "llm" && denied) throw Object.assign(Error("denied"), { status: 403 });
    return { services: kind === "llm" ? configured.services : [] };
  });
  assert.deepEqual(names(), ["Studio"]);
  assert.equal(state.apiLoading.value, true);
  first.resolve({ services: [{ ...row("Image", "compatible"), kind: "image" }] });
  await settle();
  assert.deepEqual(names(), ["Image", "Studio"]);
  assert.equal(state.apiLoading.value, false);
  assert.equal(previews.has("shared"), false);
  state.editApiModel("Studio");
  assert.equal(state.sharedDetail.value?.id, "Studio");
  denied = true;
  const receipt = refresh();
  await settle();
  assert.deepEqual(names(), ["Image"]);
  assert.equal(state.sharedDetail.value, undefined);
  assert.equal(state.apiLoading.value, true);
  second.resolve({ services: [] });
  assert.equal((await receipt)[0].updated, false);
  assert.deepEqual(names(), []);
  assert.equal(state.apiLoading.value, false);
  assert.equal(state.apiFailed.value, true);
});

test("superseded shared categories cannot overwrite newer responses", async t => {
  const stale = deferred<unknown>();
  let reads = 0;
  const { refresh, names } = await mount(t, async () => assert.fail("unexpected subscription read"), async kind => {
    if (kind !== "llm") return { services: [] };
    return ++reads === 1 ? stale.promise : configured;
  });
  assert.equal((await refresh())[0].updated, true);
  stale.resolve({ services: [row("Old", "compatible")] });
  await settle();
  assert.deepEqual(names(), ["Studio"]);
});

test("a configured denial clears local details and prevents reopening account and import actions", async t => {
  let denied = false;
  const { state, refresh, names, previews } = await mount(t, async () => subscriptions, undefined, {
    configured: async () => {
      if (denied) throw Object.assign(Error("denied"), { status: 403 });
      return configured;
    }
  });
  state.editApiModel(state.rows.value.find(item => item.name === "Codex API")!.id);
  assert.ok(state.catalogDetail.value);
  denied = true;
  assert.equal((await refresh())[0].updated, false);
  assert.deepEqual(names(), []);
  assert.equal(state.catalogDetail.value, undefined);
  assert.equal(state.catalogModelId.value, "");
  assert.equal(previews.get("configured"), undefined);
  assert.equal(previews.get("subscriptions"), undefined);
  state.openAccounts();
  state.importApi();
  assert.equal(state.accountsOpen.value, undefined);
  assert.equal(state.importOpen.value, false);
});

test("a configured denial during metadata or POST clears the editor and ignores late completions", async t => {
  for (const pending of ["metadata", "post"]) {
    const gate = deferred<unknown>();
    const lateSubscriptions = deferred<unknown>();
    let denied = false;
    let writes = 0;
    const { state, refresh, names, emitted, previews } = await mount(t, () => lateSubscriptions.promise, undefined, {
      configured: async () => {
        if (denied) throw Object.assign(Error("denied"), { status: 403 });
        return configured;
      },
      metadata: async () => pending === "metadata" ? gate.promise : metadata(),
      request: async () => { writes++; return gate.promise; }
    });
    state.editApiModel("Studio");
    assert.equal(state.draft.value?.id, "Studio");
    state.key.value = "test-only";
    const saving = state.save();
    await settle();
    denied = true;
    assert.equal((await refresh())[0].updated, false);
    assert.equal(state.draft.value, undefined);
    assert.equal(state.original.value, undefined);
    assert.equal(state.key.value, "");
    gate.resolve(pending === "metadata" ? metadata() : configured.services[0]);
    lateSubscriptions.resolve(subscriptions);
    await saving;
    await settle();
    assert.equal(writes, pending === "metadata" ? 0 : 1);
    assert.deepEqual(names(), []);
    assert.equal(previews.get("subscriptions"), undefined);
    assert.deepEqual(emitted, []);
  }
});

test("metadata from before a later refresh cannot dispatch a stale edit", async t => {
  const gate = deferred<unknown>();
  let writes = 0;
  const { state, refresh } = await mount(t, async () => subscriptions, undefined, {
    metadata: () => gate.promise,
    request: async () => { writes++; return configured.services[0]; }
  });
  state.editApiModel("Studio");
  state.draft.value!.name = "Pending edit";
  const saving = state.save();
  assert.equal((await refresh())[0].updated, true);
  gate.resolve(metadata());
  await saving;
  assert.equal(writes, 0);
  assert.equal(state.draft.value?.name, "Pending edit");
});

test("a denied write supersedes an older outstanding catalog refresh", async t => {
  const slow = deferred<unknown>();
  const post = deferred<unknown>();
  let reads = 0, writes = 0;
  const { state, refresh, names, emitted } = await mount(t, async () => subscriptions, undefined, {
    configured: async () => ++reads === 1 ? configured : slow.promise,
    request: async () => { writes++; return post.promise; }
  });
  state.editApiModel("Studio");
  state.key.value = "test-only";
  const saving = state.save();
  await settle();
  const receipt = refresh();
  post.reject(Object.assign(Error("denied"), { status: 403 }));
  await saving;
  slow.resolve(configured);
  assert.deepEqual(await receipt, []);
  assert.deepEqual(names(), []);
  assert.equal(state.key.value, "");
  assert.equal(state.draft.value, undefined);
  assert.equal(writes, 1);
  assert.deepEqual(emitted, []);
});

test("a transient catalog failure preserves a read-only draft and refresh never replays an uncertain write", async t => {
  let unavailable = false, writes = 0;
  const { state, refresh, emitted } = await mount(t, async () => subscriptions, undefined, {
    configured: async () => {
      if (unavailable) throw Object.assign(Error("offline"), { status: 503 });
      return configured;
    },
    request: async () => { writes++; throw Object.assign(Error("unknown"), { status: 503 }); }
  });
  state.editApiModel("Studio");
  state.draft.value!.name = "Unsaved";
  unavailable = true;
  assert.equal((await refresh())[0].updated, false);
  assert.equal(state.draft.value?.name, "Unsaved");
  assert.equal(state.canManage.value, false);
  await state.save();
  assert.equal(writes, 0);
  unavailable = false;
  assert.equal((await refresh())[0].updated, true);
  assert.equal(state.draft.value?.name, "Unsaved");
  await state.save();
  assert.equal(state.canManage.value, false);
  await state.save();
  assert.equal((await refresh())[0].updated, true);
  assert.equal(writes, 1);
  assert.deepEqual(emitted, []);
});

test("a confirmed local save sends one identity-bound write and clears the draft", async t => {
  const requests: RequestInit[] = [];
  const { state, emitted } = await mount(t, async () => subscriptions, undefined, {
    request: async (_path, init) => { requests.push(init); return configured.services[0]; }
  });
  state.editApiModel("Studio");
  state.key.value = "test-only";
  await Promise.all([state.save(), state.save()]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "POST");
  assert.equal(new Headers(requests[0].headers).get("x-rabiroute-expected-manager-instance-id"), "manager");
  assert.equal(state.draft.value, undefined);
  assert.equal(state.key.value, "");
  assert.deepEqual(emitted, ["saved"]);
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
  const current = deferred<unknown>();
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
  const stale = deferred<unknown>(), current = deferred<unknown>();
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
