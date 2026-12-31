import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { ref } from "vue";
import { deferred } from "./deferred";

const source = readFileSync(new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/VideoPage.vue", import.meta.url), "utf8");
function between(begin: string, end: string) {
  const at = source.indexOf(begin);
  const stop = source.indexOf(end, at);
  assert.ok(at > 0 && stop > at, begin);
  return source.slice(at, stop);
}
function mount(input: Record<string, unknown>) {
  const snippets = [
    between("function agentDefault(", "function mediaDefault("),
    between("async function newTextNodeConfig(", "onMounted("),
    between("const cloudModels =", "const cloudOption ="),
  ].join("\n");
  const context = {
    ref, nodeDefaults: ref({}), suggestedTextModel: ref<string>(),
    agentNodeConfig: (config: object, model: string) => ({ ...config, model }),
    openCodeTextDefault: (rows: string[]) => rows[0],
    autodlVideoModels: (models: string[]) => models, sharedAutodlVideoModels: (models: string[]) => models,
    previewAccessDenied: (status: number) => [401, 403, 404].includes(status),
    disposed: false, mediaService: { selectionRevision: () => 1 }, serviceDeviceId: ref(""),
    ...input
  };
  const code = ts.transpileModule(snippets, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), code +
    "\nreturn { loadSuggestedTextModel, newTextNodeConfig, loadCloudModels, cloudModels };")(...Object.values(context));
}

test("project entry has one cloud catalog owner and first text node joins the running model read", async () => {
  assert.equal(source.match(/void loadCloudModels\(\);/g)?.length, 1);
  assert.match(between("function connectModelService()", "watch(() => canvasItems.value.some"), /void loadCloudModels/);
  assert.doesNotMatch(between('window.addEventListener("storage", syncNodeDefaults)', 'window.removeEventListener("storage"'), /loadSuggestedTextModel/);
  assert.match(source, /if \(!savedCanvas\) return;\s+void loadSuggestedTextModel\(\);/);
  assert.match(source, /tab === "settings"\) void loadSuggestedTextModel/);
  const pending = deferred<string[]>();
  let calls = 0;
  const ui = mount({ readWorkbenchChatModels: () => { calls++; return pending.promise; } });
  const early = ui.loadSuggestedTextModel();
  const node = ui.newTextNodeConfig({ text: "hello" });
  assert.equal(calls, 1);
  pending.resolve(["fixture"]);
  await early;
  assert.deepEqual(await node, { text: "hello", model: "fixture" });
  await ui.newTextNodeConfig({});
  assert.equal(calls, 1);
});

test("cloud reads keep the caller signal, ignore late device responses and clear a denied list", async () => {
  let revision = 0;
  const stale = deferred<string[]>();
  const selected = ref("");
  let count = 0;
  const request = new AbortController();
  const ui = mount({
    serviceDeviceId: selected, mediaService: { selectionRevision: () => revision },
    readApiModelCatalog: async (_view: unknown, signal: AbortSignal) => {
      if (!count++) { assert.equal(signal, request.signal); return stale.promise; }
      if (count === 2) return ["live"];
      throw Object.assign(new Error("denied"), { status: 403 });
    },
    readSharedApiModels: async (device: string) => ({ services: [device] })
  });
  const old = ui.loadCloudModels("", request.signal);
  selected.value = "remote";
  revision++;
  await ui.loadCloudModels();
  assert.deepEqual(ui.cloudModels.value, ["remote"]);
  selected.value = "";
  revision++;
  await ui.loadCloudModels();
  stale.resolve(["stale"]);
  await old;
  assert.deepEqual(ui.cloudModels.value, ["live"]);
  await ui.loadCloudModels();
  assert.deepEqual(ui.cloudModels.value, []);
});
