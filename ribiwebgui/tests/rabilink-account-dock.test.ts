import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, compileTemplate, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";

function mountDock(fetchImpl: (path: string, init: any) => Promise<any>, relay = { enabled: true, url: "https://relay.example.test/" }, timeout = 15000) {
  const parent = new URL("../src/components/RabiAccountDock.vue", import.meta.url);
  const child = new URL("./RabiAccountDockContent.vue", parent);
  const require = createRequire(parent);
  const vue = require("vue");
  const store = { meta: vue.reactive({ rabiLinkRelay: relay }) };

  function load(file: URL, inlineTemplate = false) {
    const source = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(source, /请在本机登录/);
    const { descriptor } = parse(source);
    assert.deepEqual(compileTemplate({ source: descriptor.template!.content, filename: file.pathname, id: "account-dock" }).errors, []);
    const code = transformSync(compileScript(descriptor, { id: "account-dock", inlineTemplate }).content,
      { loader: "ts", format: "cjs" }).code;
    const module = { exports: {} as any };
    vm.runInNewContext(code, {
      module, exports: module.exports, URL, AbortController, AbortSignal, fetch: fetchImpl,
      require: (name: string) => {
        if (name === "vue") return { ...vue, onMounted() {}, onBeforeUnmount() {} };
        if (name === "./RabiAccountDockContent.vue") return content;
        if (name === "./rabiAccountCopy") return require("./rabiAccountCopy.ts");
        if (name === "../stores/gatewayStore") return { useGatewayStore: () => store };
        if (name === "../managerApi") return {};
        if (name === "../timeoutSettingsClient") return { getTimeoutMs: () => timeout };
        if (name === "../webguiLanRedirect") return { isLoopbackHostname: () => false };
        throw new Error(name);
      }
    });
    return module.exports.default;
  }

  const content = load(child);
  const wrapper = load(parent, true);
  const scope = vue.effectScope();
  const profile = vue.reactive({ name: "", avatar: "", accountId: undefined as string | null | undefined });
  const dock = vue.createApp({}).provide("rr-chat-profile", profile).runWithContext(() => scope.run(() => {
    const render = wrapper.setup({}, { expose() {} });
    const cache: unknown[] = [];
    const vnode = render({}, cache);
    assert.equal(vnode.type, content);
    const props = vue.reactive({ language: content.props.language.default, ...vnode.props });
    return content.setup(props, {
      expose() {},
      emit(event: string, value: unknown) {
        assert.equal(event, "relayChanged");
        vnode.props.onRelayChanged(value);
        Object.assign(props, render({}, cache).props);
      }
    });
  }));
  return { dock, scope, vue, profile };
}

test("chat receives verified account changes even with identical names, retaining identity on request failure", async () => {
  let user: { id: string; username: string } | null = null;
  let available = false;
  const { dock, scope, vue, profile } = mountDock(async path => {
    if (path !== "/api/rabilink/host-account" || !available) return { ok: false, status: 503 };
    return { ok: true, json: async () => ({ account: user }) };
  });
  async function check(expected: string | null | undefined) {
    await dock.refreshAccount();
    await vue.nextTick();
    assert.equal(profile.accountId, expected);
  }
  try {
    await check(undefined);
    available = true;
    await check(null);
    user = { id: "first", username: "same" };
    await check("first");
    available = false;
    await check("first");
    available = true;
    user = { id: "second", username: "same" };
    await check("second");
    user = null;
    await check(null);
  } finally {
    scope.stop();
  }
});

test("the account dock opens login directly or saves a missing server before login", async () => {
  let saved = false;
  let loginResult: "rejected" | "timeout" | "success" = "rejected";
  const writes: Array<{ path: string; method: string; body: unknown }> = [];
  const { dock, scope, vue } = mountDock(async (path: string, init: RequestInit) => {
    if (init.method === "PATCH") {
      writes.push({ path, method: init.method, body: JSON.parse(String(init.body)) });
      return saved
        ? { ok: true, json: async () => ({ code: 0, data: { rabiLinkRelay: { enabled: true, url: "https://relay.example.test/" } } }) }
        : { ok: false, json: async () => ({ message: "保存失败" }) };
    }
    if (init.method === "POST") {
      writes.push({ path, method: init.method, body: JSON.parse(String(init.body)) });
      if (loginResult === "rejected") return { ok: false, json: async () => ({ message: "账号或密码不正确。" }) };
      if (loginResult === "timeout") return {
        ok: true,
        json: () => new Promise((_resolve, reject) => {
          const signal = init.signal!;
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        })
      };
      return { ok: true, json: async () => ({ account: { id: "fixture-id", username: "fixture" } }) };
    }
    return { ok: false };
  }, { enabled: false, url: "" }, 15);
  try {
    dock.openAccount();
    assert.equal(dock.dialog.value, "configure");
    dock.serverUrl.value = "https://relay.example.test";
    await dock.saveServer();
    assert.equal(dock.dialog.value, "configure");
    assert.equal(dock.error.value, "保存失败");
    saved = true;
    await dock.saveServer();
    assert.equal(dock.dialog.value, "login");
    assert.deepEqual(writes.at(-1), { path: "/api/rabi/identity", method: "PATCH", body: { rabiLinkRelay: { enabled: true, url: "https://relay.example.test/" } } });
    dock.openAccount();
    assert.equal(dock.dialog.value, "login");
    await vue.nextTick();
    dock.username.value = "fixture";
    dock.password.value = "fixture-test-password";
    await dock.submit("login");
    assert.equal(dock.busy.value, false);
    assert.equal(dock.dialog.value, "login");
    assert.equal(dock.error.value, "账号或密码不正确。");
    loginResult = "timeout";
    const stalled = dock.submit("login");
    assert.equal(dock.busy.value, true);
    const keepAlive = setInterval(() => {}, 100);
    try { await stalled; } finally { clearInterval(keepAlive); }
    assert.equal(dock.busy.value, false);
    assert.equal(dock.dialog.value, "login");
    assert.match(dock.error.value, /超时/);
    loginResult = "success";
    await dock.submit("login");
    assert.equal(dock.dialog.value, null);
    assert.equal(dock.account.value.username, "fixture");
    assert.deepEqual(writes.at(-1), { path: "/api/rabilink/host-account", method: "POST", body: { action: "login", username: "fixture", password: "fixture-test-password" } });
  } finally {
    scope.stop();
  }
});

test("the profile dialog saves a one-character nickname and a picked avatar without changing the login", async () => {
  const writes: Array<{ path: string; method: string; body: any }> = [];
  const { dock, scope } = mountDock(async (path: string, init: any) => {
    const method = init?.method || "GET";
    if (method === "GET" && path.endsWith("/profile")) {
      return { ok: true, status: 200, json: async () => ({ accountId: "fixture-id", username: "fixture-login", nickname: null }) };
    }
    if (method === "GET" && path.endsWith("/avatar")) {
      return { ok: true, status: 200, json: async () => ({ accountId: "fixture-id", avatar: null }) };
    }
    if (method === "GET") return { ok: true, status: 200, json: async () => ({ account: { id: "fixture-id", username: "fixture-login" } }) };
    writes.push({ path, method, body: JSON.parse(String(init.body)) });
    if (path.endsWith("/profile")) return { ok: true, status: 200, json: async () => ({ accountId: "fixture-id", username: "fixture-login", nickname: "雨" }) };
    return { ok: true, status: 200, json: async () => ({ accountId: "fixture-id", avatar: "AAAA" }) };
  });
  try {
    dock.account.value = { id: "fixture-id", username: "fixture-login" };
    dock.open("profile");
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(dock.dialog.value, "profile");
    assert.equal(dock.draftNickname.value, "");
    assert.equal(dock.nameUnavailable.value, "");
    assert.equal(dock.profileDirty.value, false);
    dock.draftNickname.value = "雨";
    dock.draft.value = "data:image/png;base64,AAAA";
    assert.equal(dock.profileDirty.value, true);
    await dock.saveProfile();
    assert.deepEqual(writes, [
      { path: "/api/rabilink/host-account/profile", method: "POST", body: { accountId: "fixture-id", nickname: "雨" } },
      { path: "/api/rabilink/host-account/avatar", method: "POST", body: { accountId: "fixture-id", avatar: "AAAA" } }
    ]);
    assert.equal(dock.account.value.username, "fixture-login");
    assert.equal(dock.displayName.value, "雨");
    assert.equal(dock.dialog.value, null);
    assert.equal(dock.error.value, "");
  } finally {
    scope.stop();
  }
});

test("the profile dialog keeps the nickname field disabled on a server without nickname support", async () => {
  const { dock, scope } = mountDock(async (path: string) => {
    if (path.endsWith("/profile")) {
      return { ok: false, status: 404, json: async () => ({ code: "RABILINK_RELAY_PROFILE_UNAVAILABLE" }) };
    }
    return { ok: true, status: 200, json: async () => ({ accountId: "fixture-id", avatar: null }) };
  });
  try {
    dock.account.value = { id: "fixture-id", username: "fixture-login" };
    dock.open("profile");
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(dock.nameUnavailable.value, "更新服务器后可编辑昵称。");
    dock.draft.value = "data:image/png;base64,AAAA";
    assert.equal(dock.profileDirty.value, true);
  } finally {
    scope.stop();
  }
});

test("avatar feedback distinguishes preparing from uploading and clears after a failed upload", async () => {
  const { dock, scope } = mountDock(async (path: string, init: any) => {
    assert.equal(path, "/api/rabilink/host-account/avatar");
    assert.equal(init.method, "POST");
    return { ok: false, status: 503, json: async () => ({ message: "retry" }) };
  });
  try {
    dock.account.value = { id: "fixture-id", username: "fixture-login" };
    dock.choosingImage.value = true;
    assert.equal(dock.avatarStatus.value, dock.copy.value.preparingAvatar);
    dock.choosingImage.value = false;
    dock.draft.value = "data:image/png;base64,AAAA";
    assert.equal(dock.avatarStatus.value, "");
    const saving = dock.saveProfile();
    assert.equal(dock.avatarStatus.value, dock.copy.value.uploadingAvatar);
    await saving;
    assert.equal(dock.avatarStatus.value, "");
    assert.equal(dock.error.value, "retry");
    assert.equal(dock.draft.value, "data:image/png;base64,AAAA");
  } finally {
    scope.stop();
  }
});
