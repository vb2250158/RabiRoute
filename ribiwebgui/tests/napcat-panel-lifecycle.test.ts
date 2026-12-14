import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";
import { NapcatState } from "../../src/shared/napcatStateContract";
import { napcatLoginErrorMessage } from "../../src/plugins/io.rabiroute.endpoint.napcat/web/napcatLoginPresentation";

async function settle() { await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); }

function panel(loginRequested: boolean, read?: (init: RequestInit) => Promise<unknown>,
  options: { instances?: Array<Record<string, unknown>>; instanceId?: string } = {}) {
  const file = new URL("../../src/plugins/io.rabiroute.endpoint.napcat/web/messageEndpoints/NapcatEndpointCard.vue", import.meta.url);
  const code = transformSync(compileScript(parse(fs.readFileSync(file, "utf8")).descriptor,
    { id: "napcat-panel-test" }).content, { loader: "ts", format: "cjs" }).code;
  const store = vue.reactive({ loading: false, dirty: false, isGatewayDirty: () => false, touch() {},
    selectedGateway: { id: "fixture", enabled: true, messageAdapters: ["napcat"],
      napcatInstances: options.instances ?? [{ id: "account", enabled: true, botUserId: "10000" }] },
    selectedRuntime: {} });
  const requests: string[] = [];
  const timers: number[] = [];
  const streams: Array<EventTarget & { closed: boolean; close(): void }> = [];
  const document = Object.assign(new EventTarget(), { hidden: false });
  const module = { exports: {} as any };
  vm.runInNewContext(code, {
    module, exports: module.exports, URL, URLSearchParams, console, AbortController, AbortSignal, document,
    window: { setTimeout: (_callback: () => void, delay: number) => timers.push(delay), clearTimeout() {} },
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted() {}, onBeforeUnmount() {} };
      if (name === "vue-router") return { useRoute: () => ({ query: {} }) };
      if (name.includes("qqMessagePresentation")) return {};
      if (name.includes("gatewayStore")) return { useGatewayStore: () => store };
      if (name.includes("napcatStateContract")) return { NapcatState };
      if (name.includes("napcatLoginPresentation")) return { napcatLoginErrorMessage };
      if (name.includes("timeoutSettingsClient")) return { getTimeoutMs: () => 25 };
      if (name.includes("managerApi")) return { managerEventSource: () => {
        const source = Object.assign(new EventTarget(), { closed: false, close() { this.closed = true; } });
        streams.push(source);
        return source;
      } };
      if (name.includes("readPreviewCache")) return { previewAccessDenied: (status: number) => [401, 403, 404].includes(status) };
      if (name.includes("gatewayHelpers")) return { gatewayAdapterTypes: () => ["napcat"],
        isMessageInputsDisabled: () => false };
      if (name.includes("userFacingError")) return { userFacingError: (e: Error) => e.message };
      if (name.includes("napcatRuntimeEndpoint")) return { isNapcatPortSetting: () => true };
      if (name.endsWith(".vue")) return {};
      throw Error(name);
    },
    fetch: async (path: string, init: RequestInit) => {
      requests.push(path);
      return { ok: true, json: async () => read ? read(init) : ({ ok: true, loggedIn: true, state: "logged-in",
        expectedUserId: "10000", currentAccount: { userId: "10000" }, quickAccounts: [] }) };
    }
  });
  const scope = vue.effectScope();
  const props = vue.reactive({ context: { routeId: "fixture", active: true, loginRequested,
    ...(options.instanceId ? { instanceId: options.instanceId } : {}) } });
  let model: any;
  try { model = scope.run(() => module.exports.default.setup(props, { expose() {} })); }
  catch (error) { scope.stop(); throw error; }
  return { model, store, props, requests, streams, timers, document, dispose: () => scope.stop() };
}

test("native QR rejection appears on the first response without its account envelope", async () => {
  const text = "请登录最新手机 QQ 并根据提示恢复账号使用。";
  const f = panel(true, async () => ({ ok: true, loggedIn: false,
    loginError: `登录失败: [1,{"account":"10000","serverErrorCode":168,"message":"${text}"}]` }));
  try {
    await settle();
    assert.equal(f.model.napcatLoginUi(f.store.selectedGateway.napcatInstances[0]).error, text);
    assert.equal(f.requests.length, 1, "a native rejection must not trigger another login action");
    assert.equal(napcatLoginErrorMessage("二维码已过期，请刷新"), "二维码已过期，请刷新");
    assert.equal(napcatLoginErrorMessage('登录失败: [1,{"account":"10000"}]'), "QQ 登录失败，请在手机 QQ 查看登录提示后重试。");
  } finally { f.dispose(); }
});

test("a stalled response body releases loading, retains the QR and allows the next status check", async () => {
  let stalled = false;
  const f = panel(true, async init => stalled
    ? new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))
    : { ok: true, loggedIn: false, qrCodeDataUrl: "fixture-qr", quickAccounts: [] });
  try {
    await settle();
    const instance = f.store.selectedGateway.napcatInstances[0];
    const ui = f.model.napcatLoginUi(instance);
    stalled = true;
    const keepAlive = setInterval(() => {}, 50);
    try { await f.model.loadNapcatLoginPanel(instance); } finally { clearInterval(keepAlive); }
    assert.equal(ui.loading, false);
    assert.equal(ui.panel.qrCodeDataUrl, "fixture-qr");
    assert.match(ui.error, /超时/);
    stalled = false;
    await f.model.loadNapcatLoginPanel(instance);
    assert.equal(ui.error, "");
  } finally { f.dispose(); }
});

test("switching Route rejects the late response and initializes the new Route once", async () => {
  const reads: Array<{ complete: (value: unknown) => void; init: RequestInit }> = [];
  const f = panel(false, init => new Promise(complete => reads.push({ complete, init })));
  try {
    await settle();
    f.store.selectedGateway = { ...f.store.selectedGateway, id: "next" };
    f.props.context = { ...f.props.context, routeId: "next" };
    await settle();
    assert.equal(reads.length, 2);
    assert.equal(reads[0].init.signal!.aborted, true);
    reads[1].complete({ ok: true, loggedIn: false, loginError: "新的登录状态" });
    reads[0].complete({ ok: true, loggedIn: true });
    await settle();
    const ui = f.model.napcatLoginUi(f.store.selectedGateway.napcatInstances[0]);
    assert.equal(ui.panel.loggedIn, false);
    assert.equal(ui.error, "新的登录状态");
  } finally { f.dispose(); }
});

for (const requested of [true, false]) {
  test(`NapCat ${requested ? "login" : "settings"} panel publishes the first login response`, async () => {
    const f = panel(requested);
    try {
      for (let n = 0; n < 6; n++) await vue.nextTick();
      const ui = f.model.napcatLoginUi(f.store.selectedGateway.napcatInstances[0]);
      assert.equal(ui.panel?.loggedIn, true);
      assert.equal(ui.loading, false);
      assert.equal(f.requests.length, 1);
    } finally { f.dispose(); }
  });
}

test("active NapCat status follows only its Route events, coalesces overlapping reads, and cancels on hide", async () => {
  const reads: Array<{ complete(value: unknown): void; init: RequestInit }> = [];
  const f = panel(true, init => new Promise(complete => reads.push({ complete, init })));
  const notify = (gatewayId: string) => f.streams.at(-1)!.dispatchEvent(new MessageEvent("gateway_connection_changed", {
    data: JSON.stringify({ gatewayId })
  }));
  const initial = { ok: true, loggedIn: false, qrCodeDataUrl: "fixture-qr" };
  try {
    await settle();
    assert.equal(reads.length, 1);
    notify("another-route");
    await settle();
    assert.equal(reads.length, 1);
    notify("fixture");
    notify("fixture");
    reads[0].complete(initial);
    await settle();
    assert.equal(reads.length, 2);
    assert.equal(f.model.napcatLoginUi(f.store.selectedGateway.napcatInstances[0]).panel.qrCodeDataUrl, "fixture-qr");
    assert.deepEqual(f.timers, []);
    f.document.hidden = true;
    f.document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(f.streams[0].closed, true);
    assert.equal(reads[1].init.signal!.aborted, true);
    reads[1].complete({ ok: true, loggedIn: true });
    notify("fixture");
    await settle();
    assert.equal(reads.length, 2);
    assert.equal(f.model.napcatLoginUi(f.store.selectedGateway.napcatInstances[0]).panel.loggedIn, false);
    f.document.hidden = false;
    f.document.dispatchEvent(new Event("visibilitychange"));
    f.streams.at(-1)!.dispatchEvent(new MessageEvent("ready"));
    await settle();
    assert.equal(reads.length, 3);
    reads[2].complete({ ok: true, loggedIn: true });
    await settle();
    assert.equal(f.model.napcatLoginUi(f.store.selectedGateway.napcatInstances[0]).panel.loggedIn, true);
    assert.deepEqual(f.timers, []);
  } finally { f.dispose(); }
});

test("a new-device QR queries the original attempt only when requested and discards a late confirmation after cancel", async () => {
  const actions: Array<Record<string, unknown>> = [];
  let finishCheck: (value: unknown) => void = () => {};
  const f = panel(true, async init => {
    const body = JSON.parse(String(init.body));
    if (!body.action) return { ok: true, loggedIn: false, qrCodeDataUrl: "fixture-qr" };
    actions.push(body);
    if (body.action === "password-login") return { ok: true, data: { needNewDevice: true, jumpUrl: "https://example.test/qr" } };
    if (body.action === "new-device-qr") return { ok: true, data: { qrCodeDataUrl: "fixture-device-qr", bytes_token: "original-attempt" } };
    if (body.action === "new-device-login") throw new Error("receipt unavailable");
    return new Promise(resolve => { finishCheck = resolve; });
  });
  try {
    await settle();
    const instance = f.store.selectedGateway.napcatInstances[0];
    const ui = f.model.napcatLoginUi(instance);
    ui.password = "test-only";
    await f.model.submitNapcatPasswordLogin(instance);
    assert.equal(ui.newDevice.status, "waiting");
    assert.deepEqual(actions.map(row => row.action), ["password-login", "new-device-qr"]);
    assert.deepEqual(f.timers, []);
    const pending = f.model.checkNapcatNewDevice(instance);
    await settle();
    assert.equal(actions[2].bytesToken, "original-attempt");
    f.model.cancelNapcatNewDevice(instance);
    finishCheck({ ok: true, data: { uint32_guarantee_status: 1, str_nt_succ_token: "fixture-confirmed" } });
    await pending;
    assert.equal(ui.newDevice, null);
    assert.equal(actions.length, 3);
    await f.model.submitNapcatPasswordLogin(instance);
    const confirming = f.model.checkNapcatNewDevice(instance);
    await settle();
    finishCheck({ ok: true, data: { uint32_guarantee_status: 1, str_nt_succ_token: "fixture-confirmed" } });
    await confirming;
    assert.equal(ui.newDevice.status, "login-unconfirmed");
    assert.equal(actions.at(-1)?.newDevicePullQrCodeSig, "fixture-confirmed");
    const count = actions.length;
    await f.model.checkNapcatNewDevice(instance);
    assert.equal(actions.length, count, "a submitted login with an uncertain result must not replay");
  } finally { f.dispose(); }
});

test("connection settings list every bound account even when opened from one", async () => {
  const instances = [
    { id: "first", enabled: true, botUserId: "10000", gatewayPort: 8791, httpUrl: "http://127.0.0.1:3001" },
    { id: "second", enabled: true, botUserId: "20000", gatewayPort: 8792, httpUrl: "http://127.0.0.1:3002" }
  ];
  // Opened from the second account: the dialog must still list its sibling, and
  // mark the one the user came in from.
  const f = panel(false, undefined, { instances, instanceId: "second" });
  try {
    await settle();
    assert.deepEqual(f.model.napcatCardInstances().map((item: { id: string }) => item.id), ["first", "second"]);
    assert.equal(f.model.napcatFocusedInstanceId(), "second");
  } finally { f.dispose(); }
});

test("a guided sign-in narrows the card to the account being signed in", async () => {
  const instances = [
    { id: "first", enabled: true, botUserId: "10000", gatewayPort: 8791, httpUrl: "http://127.0.0.1:3001" },
    { id: "second", enabled: true, botUserId: "20000", gatewayPort: 8792, httpUrl: "http://127.0.0.1:3002" }
  ];
  const f = panel(true, undefined, { instances, instanceId: "first" });
  try {
    await settle();
    assert.deepEqual(f.model.napcatCardInstances().map((item: { id: string }) => item.id), ["first"]);
  } finally { f.dispose(); }
});

test("a missing sign-in target never starts a different account", async () => {
  const instances = [{ id: "only", enabled: true, botUserId: "10000", gatewayPort: 8791, httpUrl: "http://127.0.0.1:3001" }];
  const f = panel(true, undefined, { instances, instanceId: "missing" });
  try {
    await settle();
    assert.deepEqual(f.model.napcatCardInstances().map((item: { id: string }) => item.id), []);
    assert.equal(f.requests.length, 0);
  } finally { f.dispose(); }
});


test("guided login reads only the selected account, including after a connection event", async () => {
  const ids: string[] = [];
  const f = panel(true, async init => {
    ids.push(JSON.parse(String(init.body)).instanceId);
    return { ok: true, loggedIn: true, currentAccount: { userId: "20000" } };
  }, { instances: [{ id: "first" }, { id: "second" }], instanceId: "second" });
  try {
    await settle();
    f.streams[0]!.dispatchEvent(new MessageEvent("gateway_connection_changed", { data: JSON.stringify({ gatewayId: "fixture" }) }));
    await settle();
    assert.deepEqual(ids, ["second", "second"]);
    assert.doesNotMatch(f.model.loginHint("http://127.0.0.1:6102/webui"), /127|6102|webui/);
  } finally { f.dispose(); }
});

test("preparing a second QQ keeps siblings and other routes intact", async () => {
  const f = panel(true, undefined, { instances: [
    { id: "first", enabled: true, gatewayPort: 0, httpUrl: "http://127.0.0.1:3000", webuiUrl: "http://127.0.0.1:6099" },
    { id: "second", enabled: true, gatewayPort: 0, httpUrl: "http://127.0.0.1:3001", webuiUrl: "http://127.0.0.1:6099" }
  ], instanceId: "second" });
  try {
    await settle();
    const original = f.store.selectedGateway;
    const other = { id: "other", napcatInstances: [{ id: "third", webuiUrl: "http://127.0.0.1:6100" }] };
    Object.assign(f.store, { gateways: [original, other] });
    const before = JSON.stringify([original.napcatInstances[0], other]);
    f.model.autoAssignNapcatPortsForAllGateways(original.napcatInstances[1]);
    assert.equal(original.napcatInstances.length, 2);
    assert.equal(JSON.stringify([original.napcatInstances[0], other]), before);
    assert.equal(new URL(original.napcatInstances[1]!.webuiUrl as string).port, "6101");
  } finally { f.dispose(); }
});

const saved = { id: "existing", enabled: true, workingDir: "fixture", launchCommand: "fixture",
  httpUrl: "http://localhost:3000", webuiUrl: "http://localhost:6102/webui" };
const offline = { ok: true, loggedIn: false, managementAvailable: false };

test("a lost launch reply recovers the saved account QR without rescanning or launching twice", async () => {
  let count = 0;
  const f = panel(true, async init => {
    assert.equal(JSON.parse(String(init.body)).instanceId, saved.id);
    if (++count === 1) return offline;
    if (count === 2) return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    return { ok: true, loggedIn: false, managementAvailable: true, qrCodeDataUrl: "fixture-qr" };
  }, { instances: [{ ...saved }] });
  try {
    await settle();
    await f.model.selectLoginMode(saved, "qrcode");
    await new Promise(resolve => setTimeout(resolve, 70));
    assert.deepEqual(f.requests, ["/api/message/napcat-login-panel", "/api/message/napcat-launch", "/api/message/napcat-login-panel"]);
    assert.equal(f.model.napcatLoginUi(saved).panel.qrCodeDataUrl, "fixture-qr");
    assert.equal(f.model.managingNapcatLogin.value[saved.id], false);
  } finally { f.dispose(); }
});

test("closing a login card cancels the outstanding launch read without a late QR refresh", async () => {
  let signal: AbortSignal | undefined;
  const f = panel(true, async init => {
    if (f.requests.length === 1) return offline;
    signal = init.signal!;
    return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
  }, { instances: [{ ...saved }] });
  await settle();
  f.dispose();
  await settle();
  assert.equal(signal?.aborted, true);
  assert.equal(f.requests.length, 2);
  assert.equal(f.model.managingNapcatLogin.value[saved.id], false);
});
