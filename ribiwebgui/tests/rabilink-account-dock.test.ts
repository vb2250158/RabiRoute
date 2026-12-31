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
  const stream = new EventTarget();
  let mount!: () => void;

  function load(file: URL, inlineTemplate = false) {
    const source = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(source, /请在本机登录/);
    const { descriptor } = parse(source);
    assert.deepEqual(compileTemplate({ source: descriptor.template!.content, filename: file.pathname, id: "account-dock" }).errors, []);
    const code = transformSync(compileScript(descriptor, { id: "account-dock", inlineTemplate }).content,
      { loader: "ts", format: "cjs" }).code;
    const module = { exports: {} as any };
    vm.runInNewContext(code, {
      module, exports: module.exports, URL, AbortController, AbortSignal, fetch: fetchImpl, window: new EventTarget(),
      require: (name: string) => {
        if (name === "vue") return { ...vue, onMounted(run: () => void) { mount = run; }, onBeforeUnmount() {} };
        if (name === "./RabiAccountDockContent.vue") return content;
        if (name === "./rabiAccountCopy") return require("./rabiAccountCopy.ts");
        if (name === "../stores/gatewayStore") return { useGatewayStore: () => store };
        if (name === "../managerApi") return { managerEventSource: () => stream };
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
  let source: { relay?: { enabled: boolean; url: string }; generation?: string; managerInstanceId?: string };
  const dock = vue.createApp({}).provide("rr-chat-profile", profile).runWithContext(() => scope.run(() => {
    const render = wrapper.setup({}, { expose() {} });
    const cache: unknown[] = [];
    const vnode = render({}, cache);
    assert.equal(vnode.type, content);
    const props = vue.reactive({ language: content.props.language.default, ...vnode.props });
    source = props;
    return content.setup(props, {
      expose() {},
      emit(event: string, value: unknown) {
        assert.equal(event, "relayChanged");
        vnode.props.onRelayChanged(value);
        Object.assign(props, render({}, cache).props);
      }
    });
  }));
  return { dock, scope, vue, profile, mount, stream, bind(generation: string, managerInstanceId: string, relay: { enabled: boolean; url: string }) {
    Object.assign(source, { generation, managerInstanceId, relay });
  } };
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

test("only a matching initial owner can absorb metadata, later source changes always refresh", async () => {
  for (const proof of ["same", "other", "absent", "malformed"]) {
    let reads = 0;
    const { dock, bind, scope, vue } = mountDock(async () => {
      reads++;
      const value = JSON.stringify({ applicationGenerationId: "gen", managerInstanceId: proof === "same" ? "owner" : "previous" });
      return { ok: true, headers: { get: () => proof === "absent" ? null : proof === "malformed" ? "{" : value },
        json: async () => ({ account: null }) };
    }, { enabled: false, url: "" });
    try {
      await dock.refreshAccount();
      const server = { enabled: true, url: "https://relay.example.test/" };
      bind("gen", "owner", server);
      await vue.nextTick();
      const initial = proof === "same" ? 1 : 2;
      assert.equal(reads, initial, proof);
      bind("gen", "owner", { ...server });
      await vue.nextTick();
      assert.equal(reads, initial, "same metadata values");
      bind("gen", "next", server);
      await vue.nextTick();
      assert.equal(reads, initial + 1, "same generation, new Manager");
      bind("next-gen", "next", server);
      await vue.nextTick();
      assert.equal(reads, initial + 2);
      bind("next-gen", "next", { ...server, url: "https://new.example.test/" });
      await vue.nextTick();
      assert.equal(reads, initial + 3);
    } finally { scope.stop(); }
  }
});

const settleDock = () => new Promise<void>(resolve => setImmediate(resolve));
const server = { enabled: true, url: "https://relay.example.test/" };
const accountResponse = (value: unknown) => ({ ok: true, status: 200, json: async () => value });

test("denied account reads retire chat identity and pending profile edits, temporary failures keep both", async () => {
  for (const status of [401, 403]) {
    let code = 503;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const { dock, scope, profile, vue } = mountDock(async path => {
      if (path.endsWith("/profile")) {
        await pending;
        return accountResponse({ accountId: "a", username: "old", nickname: "late" });
      }
      return code === 200 ? accountResponse({ account: null }) : { ok: false, status: code };
    });
    try {
      dock.account.value = { id: "a", username: "old", nickname: "known" };
      dock.avatar.value = "data:image/png;base64,AAAA";
      dock.open("profile");
      await vue.nextTick();
      dock.draftNickname.value = "editing";
      dock.draft.value = "data:image/png;base64,BBBB";
      await dock.refreshAccount();
      assert.equal(profile.name, "known");
      assert.equal(profile.accountId, "a");
      assert.equal(profile.avatar, dock.avatar.value);
      assert.equal(dock.draftNickname.value, "editing");
      assert.equal(dock.dialog.value, "profile");
      code = status;
      await dock.refreshAccount();
      await vue.nextTick();
      assert.equal(dock.account.value, undefined);
      assert.equal(profile.accountId, undefined);
      assert.equal(profile.name, "");
      assert.equal(profile.avatar, "");
      assert.equal(dock.dialog.value, null);
      assert.equal(dock.nameBusy.value, false);
      assert.equal(dock.profileDirty.value, false);
      assert.equal(dock.originalNickname.value, "");
      assert.equal(dock.draftNickname.value, "");
      code = 200;
      await dock.refreshAccount();
      await vue.nextTick();
      assert.equal(profile.accountId, null);
      dock.account.value = { id: "a", username: "current" };
      release();
      await settleDock();
      assert.equal(profile.name, "current", "the old editor must not update a later session with the same ID");
    } finally { release(); scope.stop(); }
  }
});

test("a new Manager, generation or known relay retires the snapshot before a failed read and ignores late JSON", async () => {
  for (const change of ["manager", "generation", "server"]) {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    const { dock, scope, profile, bind } = mountDock(async path => {
      if (path.endsWith("/avatar")) return accountResponse({ accountId: "a", avatar: "AAAA" });
      if (path.endsWith("/profile")) return accountResponse({ accountId: "a", username: "old", nickname: "known" });
      reads++;
      const result = { account: { id: "a", username: "old" } };
      if (reads === 1) return accountResponse(result);
      if (reads === 2) return { ok: true, json: async () => { await pending; return result; } };
      return { ok: false, status: 503 };
    });
    try {
      bind("gen", "first", server);
      await settleDock();
      assert.equal(profile.name, "known");
      assert.equal(profile.avatar, "data:image/png;base64,AAAA");
      const old = dock.refreshAccount();
      await settleDock();
      bind(change === "generation" ? "next" : "gen", change === "manager" ? "second" : "first",
        change === "server" ? { ...server, url: "https://other.example.test/" } : server);
      await settleDock();
      assert.equal(reads, 3);
      assert.equal(profile.accountId, undefined);
      release();
      await old;
      await settleDock();
      assert.equal(dock.account.value, undefined);
      assert.equal(profile.name, "");
      assert.equal(profile.avatar, "");
    } finally { release(); scope.stop(); }
  }
});

test("a source switch during a write verifies once without replay, stale login or a second profile upload", async () => {
  for (const action of ["login", "profile"]) {
    let reads = 0;
    const writes: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const { dock, scope, profile, bind, vue } = mountDock(async (path, init) => {
      if (!init.method) { reads++; return { ok: false, status: 503 }; }
      writes.push(path);
      await pending;
      return accountResponse(action === "login" ? { account: { id: "a", username: "old" } }
        : { accountId: "a", username: "old", nickname: "saved" });
    });
    try {
      bind("gen", "first", server);
      await settleDock();
      if (action === "login") {
        dock.openAccount();
        await vue.nextTick();
        dock.username.value = "fixture";
        dock.password.value = "fixture-input";
      } else {
        dock.account.value = { id: "a", username: "old" };
        dock.draftNickname.value = "saved";
        dock.draft.value = "data:image/png;base64,AAAA";
      }
      const write = action === "login" ? dock.submit("login") : dock.saveProfile();
      bind("gen", "next", server);
      await vue.nextTick();
      assert.equal(reads, 1);
      release();
      await write;
      await settleDock();
      assert.equal(reads, 2);
      assert.deepEqual(writes, ["/api/rabilink/host-account" + (action === "login" ? "" : "/profile")]);
      assert.equal(profile.accountId, undefined);
      assert.equal(dock.busy.value, false);
      if (action === "login") {
        assert.equal(dock.dialog.value, "login");
        assert.equal(dock.username.value, "fixture");
        assert.equal(dock.password.value, "fixture-input");
      }
    } finally { release(); scope.stop(); }
  }
});

test("matching initial metadata avoids a duplicate read but every stream open refreshes", async () => {
  let reads = 0;
  const { scope, mount, stream, bind } = mountDock(async () => {
    reads++;
    return { ...accountResponse({ account: null }), headers: {
      get: () => JSON.stringify({ applicationGenerationId: "gen", managerInstanceId: "owner" })
    } };
  }, { enabled: false, url: "" });
  try {
    mount();
    await settleDock();
    bind("gen", "owner", server);
    await settleDock();
    assert.equal(reads, 1);
    for (const expected of [2, 3]) {
      stream.dispatchEvent(new Event("open"));
      await settleDock();
      assert.equal(reads, expected);
    }
  } finally { scope.stop(); }
});
