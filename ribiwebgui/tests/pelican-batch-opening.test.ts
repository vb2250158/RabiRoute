import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { deferred } from "./deferred";
import { readWithinDeadline } from "../src/readWithinDeadline";
import { previewAccessDenied } from "../src/readPreviewCache";

const file = new URL("../src/components/PelicanBatch.vue", import.meta.url);
const script = compileScript(parse(readFileSync(file, "utf8")).descriptor, { id: "batch-opening" });
const code = ts.transpileModule(script.content, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;

function setup(t: TestContext) {
  const scope = vue.effectScope();
  const module = { exports: {} as any };
  const checks: Array<ReturnType<typeof deferred<void>>> = [];
  const reads: Array<{ signal: AbortSignal; reply: (value: { services: string }) => void; fail: (reason: unknown) => void }> = [];
  const models: Array<{ label: string; finish: () => void }> = [];
  const job = {
    job: vue.ref({ id: "current" }), saved: vue.ref(""), rows: vue.ref([]),
    unseen: vue.ref(false), syncing: vue.ref(false), running: vue.ref(false), warning: vue.ref(""),
    sync: async () => {
      const check = deferred<void>();
      checks.push(check);
      job.syncing.value = true;
      await check.promise;
      job.syncing.value = false;
      await vue.nextTick();
    }
  };
  let unmount!: () => void;
  vm.runInNewContext(code, {
    module, exports: module.exports, Error, AbortController, AbortSignal, document: new EventTarget(),
    localStorage: { getItem: () => null },
    require(name: string) {
      if (name.endsWith("readWithinDeadline")) return { readWithinDeadline };
      if (name.endsWith("readPreviewCache")) return { previewAccessDenied };
      if (name === "vue") return { ...vue, onMounted() {}, onBeforeUnmount(fn: () => void) { unmount = fn; } };
      if (name.endsWith("i18n/index")) return { useI18n: () => ({ isEnglish: vue.ref(true) }) };
      if (name.endsWith("displayClock")) return { useDisplayTime: () => vue.ref(new Date()) };
      if (name.endsWith("pelicanJob")) return { usePelicanJob: () => job };
      if (name.endsWith("pelicanHistory")) return { syncPelicanHistory: () => new Promise(() => {}) };
      if (name.endsWith("modelQuotaPresentation")) return { codexProxyMessage: () => "" };
      if (name.endsWith("apiModelCatalog")) return {
        requestApiModel: (path: string, init: RequestInit) => {
          assert.equal(path, "/api/model-services/shared?kind=llm");
          const request = deferred<{ services: string }>();
          reads.push({ signal: init.signal!, reply: request.resolve, fail: request.reject });
          return request.promise;
        }
      };
      if (name.endsWith("pelicanTest")) return {
        async pelicanTargets(ids: string[], label: string) {
          const release = deferred<void>();
          models.push({ label, finish: () => release.resolve() });
          await release.promise;
          return label ? new Map([[label, new Map([[ids[0], "service"]])]]) : new Map();
        }
      };
      return {};
    }
  });
  const ui = scope.run(() => module.exports.default.setup({ accounts: [{ id: "a", username: "account" }] }, { expose() {} }));
  t.after(() => { unmount(); scope.stop(); });
  return { ui, job, checks, reads, models, unmount: () => unmount() };
}

test("batch opens once without mounting private notes between status and models, even when history stalls", async t => {
  const { ui, checks, reads, models } = setup(t);
  const seen: boolean[] = [];
  const stop = vue.watch(() => ui.pending.value as boolean, value => seen.push(value));
  t.after(stop);
  const opening = ui.show();
  await ui.show();
  assert.equal(checks.length, 1);
  assert.equal(ui.names.value.get("a"), "account");
  checks[0].resolve();
  await opening;
  assert.equal(reads.length, 1);
  reads[0].reply({ services: "one" });
  await turn();
  assert.deepEqual(seen, [true]);
  models[0].finish();
  await turn();
  assert.deepEqual(seen, [true, false]);
  assert.equal(ui.model.value, "one");
  assert.equal(ui.failed.value, "");
});

test("closing and reopening detaches both the previous status check and delayed model lookup", async t => {
  const { ui, checks, reads, models } = setup(t);
  const first = ui.show();
  ui.open.value = false;
  const second = ui.show();
  checks[0].resolve();
  await first;
  assert.equal(reads.length, 0);
  checks[1].resolve();
  await second;
  reads[0].reply({ services: "old" });
  await turn();
  ui.open.value = false;
  assert.equal(reads[0].signal.aborted, true);
  const last = ui.show();
  checks[2].resolve();
  await last;
  reads[1].reply({ services: "new" });
  await turn();
  assert.deepEqual(models.map(item => item.label), ["old", "new"]);
  models[1].finish();
  await turn();
  models[0].finish();
  await turn();
  assert.equal(ui.model.value, "new");
  assert.equal(ui.targets.value.has("old"), false);
});

test("a failed model lookup can retry and an unmounted dialog ignores a late reply", async t => {
  const { ui, checks, reads, models, unmount } = setup(t);
  const opening = ui.show();
  checks[0].resolve();
  await opening;
  reads[0].reply({ services: "" });
  await turn();
  models[0].finish();
  await turn();
  assert.match(ui.failed.value, /No callable/);
  assert.equal(ui.loading.value, false);
  const retry = ui.refresh();
  assert.equal(ui.failed.value, "");
  unmount();
  assert.equal(reads[1].signal.aborted, true);
  await retry;
  reads[1].reply({ services: "unexpected" });
  await turn();
  assert.equal(models.length, 1);
});

test("an unconfirmed job and an unseen result do not start a model selection", async t => {
  const { ui, checks, reads, job } = setup(t);
  const first = ui.show();
  job.warning.value = "status unknown";
  checks[0].resolve();
  await first;
  assert.equal(ui.pending.value, false);
  assert.equal(reads.length, 0);
  const retry = ui.show();
  job.warning.value = "";
  job.unseen.value = true;
  checks[1].resolve();
  await retry;
  assert.equal(ui.showBatch.value, true);
  assert.equal(ui.pending.value, false);
  assert.equal(ui.canClear.value, false);
  assert.equal(reads.length, 0);
});

test("a status warning fences empty saved batches until a successful status check", async t => {
  const { ui, checks, reads, job } = setup(t);
  const show = ui.show();
  job.saved.value = "current";
  job.unseen.value = true;
  job.warning.value = "unknown";
  checks[0].resolve();
  await show;
  await vue.nextTick();
  await ui.selectAccounts();
  await ui.refresh();
  assert.equal(reads.length, 0);
  assert.equal(ui.canClear.value, false);
  const retry = ui.show();
  job.warning.value = "";
  checks[1].resolve();
  await retry;
  await vue.nextTick();
  assert.equal(reads.length, 1);
  assert.equal(ui.showBatch.value, false);
});

for (const status of [503, 403, 409]) {
  test("model list failure keeps authorized account data and protects past results " + status, async t => {
    const { ui, checks, reads } = setup(t);
    const opening = ui.show();
    const saved = { account: "a", service: "one", model: "test" };
    ui.history.value.set("a", saved);
    checks[0].resolve();
    await opening;
    reads[0].fail(Object.assign(Error("HTTP_" + status), { status }));
    await turn();
    assert.equal(ui.pending.value, false);
    assert.equal(ui.names.value.get("a"), "account");
    assert.equal(ui.canClear.value, false);
    assert.equal(ui.canReview.value, status === 503);
    ui.viewHistory(saved);
    assert.equal(ui.results.value.length, status === 503 ? 1 : 0);
    if (status === 503) {
      ui.backToList();
      assert.equal(ui.results.value.length, 0);
      assert.notEqual(ui.failed.value, "");
    }
    assert.equal(reads.length, 1);
  });
}
