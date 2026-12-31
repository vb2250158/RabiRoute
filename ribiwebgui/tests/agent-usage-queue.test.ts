import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";
import { deferred } from "./deferred";
import * as usage from "../../src/plugins/io.rabiroute.manager.agent-usage/web/usage-client";
import * as models from "../../src/plugins/io.rabiroute.manager.agent-usage/web/model-service-usage";
import { previewAccessDenied } from "../src/readPreviewCache";

test("usage reads the host in the first four slots and rechecks model data after losing directory access", async t => {
  const file = new URL("../../src/plugins/io.rabiroute.manager.agent-usage/web/pages/AgentUsagePage.vue", import.meta.url);
  const script = compileScript(parse(fs.readFileSync(file, "utf8")).descriptor, { id: "usage-queue" }).content;
  const code = transformSync(script, { loader: "ts", format: "cjs" }).code;
  const directory = ["alpha", "beta", "gamma", "delta", "here"].map(id =>
    ({ id, local: id === "here", kind: "host", status: "online", instanceId: id }));
  const pending = deferred<void>();
  const started: string[] = [];
  let denied = false, readers = 0, revoked = 0;
  let roster = directory, partial = false;
  const stale: unknown[] = [];
  let modelsStarted = 0;
  const delayed = deferred<void>();
  let hold = false;
  const writes: string[] = [];
  const output = { exports: {} as any };
  vm.runInNewContext(code, {
    module: output, exports: output.exports, AbortController, Intl, Date,
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted() {}, onActivated() {}, onDeactivated() {}, onBeforeUnmount() {} };
      if (name.endsWith("/i18n/index")) return { translateText: (s: string) => s, useI18n: () => ({ locale: vue.ref("en") }) };
      if (name.endsWith("/readPreviewCache")) return {
        previewAccessDenied, readPersistentPreview: () => stale,
        writePersistentPreview(key: string[]) { writes.push(key.join("|")); },
        clearPersistentPreviewPrefix(prefix: string[]) { assert.equal(prefix.join(), "agent-usage"); revoked++; }
      };
      if (name.endsWith("/usage-client")) return { ...usage,
        readDevices: async () => {
          if (denied) throw new usage.UsageRequestError(403);
          return { computers: roster, sourceErrors: partial ? ["timeout"] : [] };
        },
        readSnapshot: async (device: usage.UsageDevice) => {
          started.push(device.id);
          const wait = hold;
          if (wait) await delayed.promise;
          if (!device.local) await pending.promise;
          return { state: "ready", snapshot: { indexedAt: wait ? "obsolete" : "today", sources: [], rows: [] } };
        }
      };
      if (name.endsWith("/model-service-usage")) return { ...models,
        createModelUsageReader() {
          readers++;
          return async () => {
            modelsStarted++;
            const wait = hold;
            if (wait) await delayed.promise;
            await pending.promise;
            return { state: "ready", rows: [], unreported: wait ? 1 : 0 };
          };
        }
      };
      return {};
    }
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const page = scope.run(() => output.exports.default.setup({}, { expose() {} }));
  const first = page.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, ["here", "alpha", "beta", "gamma", "delta"]);
  assert.equal(modelsStarted, 4);
  assert.equal(page.results.value[4].snapshot.indexedAt, "today");
  assert.equal(page.loading.value, true);
  assert.equal(page.collecting.value, false);
  pending.resolve();
  await first;
  assert.equal(started[4], "delta");
  page.deviceFilter.value = "beta";
  denied = true;
  await page.refresh(true);
  assert.equal(page.results.value.length, 0);
  assert.equal(page.deviceFilter.value, "");
  assert.equal(revoked, 1);
  stale.push({ device: directory[1] });
  assert.equal(page.previewForRange().length, 0);
  stale.length = 0;
  assert.equal(readers, 2);
  denied = false;
  await page.refresh();
  assert.equal(page.results.value.length, directory.length);
  assert.equal(page.directoryError.value, false);
  assert.equal(page.loading.value, false);
  stale.push({ device: directory[1] });
  roster = directory.filter(d => d.id !== "beta");
  partial = true;
  await page.refresh();
  assert.equal(page.previewForRange().length, 1);
  assert.equal(revoked, 1);
  partial = false;
  await page.refresh();
  assert.equal(page.previewForRange().length, 0);
  assert.equal(revoked, 2);
  assert.equal(readers, 3);

  // Simulate peers ignoring cancellation while the user changes dates.
  const saved = writes.length;
  const prior = started.length;
  hold = true;
  const obsolete = page.refresh(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.length, prior + roster.length);
  hold = false;
  page.page.value = 3;
  page.from.value = "2025-03-01";
  page.to.value = "2025-03-02";
  page.applyRange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.dateError.value, false);
  assert.equal(page.page.value, 1);
  assert.equal(page.loading.value, false);
  assert.equal(writes.length, saved + 1);
  assert.match(writes[saved], /\|2025-03-01\|2025-03-02$/);
  delayed.resolve();
  await obsolete;
  assert.equal(writes.length, saved + 1);
  assert.equal(page.results.value.length, roster.length);
  for (const result of page.results.value) {
    assert.equal(result.snapshot.indexedAt, "today");
    assert.equal(result.modelUsage.unreported, 0);
  }
});
