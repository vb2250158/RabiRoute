import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";

for (const restored of [false, true]) test(`a late Agent run receipt recovers after ${restored ? "reopening the node" : "submission timeout"}`, async t => {
  const source = new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/WorkbenchRunPanel.vue", import.meta.url);
  const { descriptor } = parse(fs.readFileSync(source, "utf8"));
  const script = compileScript(descriptor, { id: "workbench-run-receipt" });
  const js = ts.transpileModule(script.content, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const require = createRequire(import.meta.url);
  const vue = require("vue");
  const notifications: unknown[][] = [];
  const requests: string[][] = [];
  const timers = new Map<number, () => Promise<void>>();
  const pendingKey = "workbench-request:project:canvas:agent";
  const storage = new Map<string, string>();
  if (restored) storage.set(pendingKey, JSON.stringify({ id: "original", revision: 1, nodeId: "agent" }));
  const failed = {
    id: "original", projectId: "project", canvasId: "canvas", state: "completed_with_errors",
    attempts: { agent: { id: "attempt", nodeId: "agent", state: "failed", reason: "Agent startup failed" } },
  };
  let available = false;
  let nextTimer = 0;
  let mount: () => void;
  const module = { exports: {} as any };
  vm.runInNewContext(js, {
    module, exports: module.exports, AbortController, AbortSignal, URL, URLSearchParams,
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted: (fn: () => void) => { mount = fn; }, onBeforeUnmount() {} };
      if (name.endsWith("/managerApi")) return { managerEventSource: () => new EventTarget() };
      if (name.endsWith("/browserUuid")) return { browserUuid: () => "original" };
      return {};
    },
    fetch: async (url: string, init: RequestInit) => {
      requests.push([init.method!, url]);
      if (init.method === "POST") return { ok: false, status: 504, json: async () => ({}) };
      return { ok: available, status: available ? 200 : 404, json: async () => available ? failed : { message: "not found" } };
    },
    sessionStorage: {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    setTimeout(fn: () => Promise<void>) { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => module.exports.default.setup({ projectId: "project", canvasId: "canvas", nodeId: "agent", revision: 1 }, {
    expose() {}, emit(...args: unknown[]) { notifications.push(args); },
  }));
  mount!();
  await new Promise<void>(resolve => setImmediate(resolve));
  if (!restored) await state.action(() => state.start());
  assert.equal(state.nodeRunStatus.value, "提交结果待确认");
  assert.equal(notifications.some(([event]) => event === "runError"), false);
  const [scheduled] = timers.values();
  assert.ok(scheduled, "an original-receipt read should be scheduled when the first read misses");

  available = true;
  await scheduled();
  await vue.nextTick();
  assert.equal(state.nodeFailureReason.value, "Agent startup failed");
  assert.equal(storage.has(pendingKey), false);
  assert.equal(timers.size, 0);
  const reads = [["GET", "/api/workbench/v2/runs/original"], ["GET", "/api/workbench/v2/runs/original"]];
  assert.deepEqual(requests, restored ? reads : [["POST", "/api/workbench/v2/projects/project/canvases/canvas/runs"], ...reads]);
  assert.ok(notifications.some(([event, value]) => event === "runError" && value === "Agent startup failed"));
});
