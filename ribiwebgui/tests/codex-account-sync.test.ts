import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";
import { useCodexDesktopAutoSwitch } from "../src/components/codexDesktopAutoSwitch";
import { accountStatus } from "../src/components/modelQuotaPresentation";

const identity = { applicationGenerationId: "generation", managerInstanceId: "manager" };
const account = { id: "a".repeat(64), username: "Test", number: 1, desktopLoginRequired: true,
  buckets: [{ id: "codex", name: null, windows: [{ remainingPercent: 42, durationMinutes: 300, resetsAt: null }] }] };
const counts = { added: 1, updated: 2, skipped: 3, notes: 4, confirmed: 5, results: 6, conflicts: 0 };
const receipt = { local: counts, remote: { ...counts, added: 0 }, unverified: 2 };

function setup(t: TestContext, respond: () => unknown, note = false) {
  const file = new URL("../src/components/" + (note ? "QuotaAccountNote" : "CodexAccountSync") + ".vue", import.meta.url);
  const source = compileScript(parse(readFileSync(file, "utf8")).descriptor, { id: "account-sync" });
  const module = { exports: {} as any };
  const events: string[] = [];
  const posts: Array<{ path: string; init: RequestInit }> = [];
  const cleanups: Array<() => void> = [];
  const scope = vue.effectScope();
  vm.runInNewContext(transformSync(source.content, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, Error, AbortController, setTimeout, clearTimeout,
    window: new EventTarget(),
    fetch: async (url: string) => {
      events.push(url);
      return note ? new Response(null, { status: 403 }) : Response.json(identity);
    },
    require: (name: string) => {
      if (name === "vue") return { ...vue, useModel: () => vue.ref(true), onMounted() {},
        onBeforeUnmount(callback: () => void) { cleanups.push(callback); } };
      if (name.endsWith("i18n/index")) return { useI18n: () => ({ isEnglish: vue.ref(false) }) };
      if (name.endsWith("pelicanHistory")) return { syncPelicanHistory: async (names: Map<string, string>) => {
        events.push("history " + names.get(account.id));
      } };
      if (name.endsWith("apiModelCatalog")) return { requestApiModel: async (path: string, init: RequestInit) => {
        events.push(path); posts.push({ path, init }); return respond();
      } };
      return {};
    },
  });
  const ui = scope.run(() => module.exports.default.setup({
    accounts: [account], accountId: account.id, refresh: async () => { events.push("refresh"); return true; },
  }, { expose() {} }));
  t.after(() => { cleanups.forEach(fn => fn()); scope.stop(); });
  return { ui, events, posts };
}

test("one confirmed sync sends only the peer ID with Manager identity and refreshes local records", async t => {
  const { ui, events, posts } = setup(t, () => receipt);
  await ui.submit("run");
  assert.equal(posts.length, 0);
  ui.select("other");
  await Promise.all([ui.submit("run"), ui.submit("run")]);
  await ui.submit("run");
  assert.deepEqual(events, ["history Test", "/meta", "/api/model-services/codex-sync/run", "refresh", "history Test"]);
  const { init } = posts[0]!;
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(String(init.body)), { deviceId: "other" });
  assert.equal(new Headers(init.headers).get("x-rabiroute-expected-application-generation-id"), identity.applicationGenerationId);
  assert.equal(new Headers(init.headers).get("x-rabiroute-expected-manager-instance-id"), identity.managerInstanceId);
  assert.deepEqual(ui.summary.value, receipt);
});

test("permission is bound to the selected computer until cancelled", async t => {
  let granting = true;
  const { ui, posts, events } = setup(t, () => granting ? { expiresAt: Date.now() + 300_000 } : { cancelled: true });
  ui.select("other");
  await ui.submit("allow");
  assert.ok(ui.expiresAt.value > Date.now());
  granting = false;
  ui.select("different");
  await ui.submit("run");
  await ui.submit("cancel");
  assert.equal(ui.expiresAt.value, 0);
  assert.deepEqual(posts.map(post => post.path.split("/").pop()), ["allow", "cancel"]);
  assert.deepEqual(JSON.parse(String(posts[1]!.init.body)), { deviceId: "other" });
  assert.equal(events.filter(item => item === "history Test").length, 1);
});

test("missing permission and uncertain writes are distinct, without an automatic retry", async t => {
  let code = "MODEL_SERVICE_SYNC_CONSENT_REQUIRED";
  const { ui, posts, events } = setup(t, () => { throw Error(code); });
  ui.select("other");
  await ui.submit("run");
  assert.match(ui.error.value, /允许本次同步/);
  code = "MODEL_SERVICE_SYNC_UNCERTAIN";
  await ui.submit("run");
  assert.match(ui.error.value, /勿重复提交/);
  assert.equal(posts.length, 2);
  assert.equal(ui.summary.value, undefined);
  assert.equal(events.includes("refresh"), false);
});

test("403 on private notes stops editing without locking other actions", async t => {
  const { ui, events } = setup(t, () => {}, true);
  await ui.edit();
  await ui.edit();
  assert.equal(events.length, 1);
  assert.equal(ui.denied.value, true);
  assert.match(ui.localOnly.value, /localhost/);
  assert.equal(ui.busy.value || ui.editing.value, false);
});

test("an API-only account retains its quota but cannot be an automatic desktop switch target", t => {
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const ui = scope.run(() => useCodexDesktopAutoSwitch(vue.ref([account]), zh => zh))!;
  assert.equal(accountStatus(account, true), "remaining");
  assert.equal(ui.rows.value[0]?.eligible, false);
});
