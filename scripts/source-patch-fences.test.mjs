import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
const { ManagerSourcePatchService } = await import("../src/manager/sourcePatchService.ts");

function restore(t, files, read, modules = []) {
  const root = path.resolve("source-patch-fence-fixture");
  const operations = path.join(root, "operations");
  const readFile = fs.readFile, readdir = fs.readdir;
  t.mock.method(fs, "readdir", async (dir, ...args) => {
    if (dir === operations) return files;
    if (dir === path.join(root, "registrations")) return [];
    return readdir(dir, ...args);
  });
  t.mock.method(fs, "readFile", async (file, ...args) => {
    if (file === path.join(root, "catalog.json")) return JSON.stringify({ schemaVersion: 1, modules });
    if (typeof file === "string" && path.dirname(file) === operations) return read(path.basename(file));
    return readFile(file, ...args);
  });
  const runtime = {
    current: () => ({ id: "fixture", applicationGenerationId: "app", managerInstanceId: "manager" }),
    publishSourcePatch: async (_id, run) => run(),
  };
  const service = new ManagerSourcePatchService({ baselineRoot: root, stateRoot: root, runtime });
  t.after(() => service.stop());
  return service;
}

const receipt = (state, operationId, ...bundleModuleIds) =>
  JSON.stringify({ state, operationId, proof: { bundleModuleIds } });

test("startup reads a bounded number of receipts and restores pending bundles in directory order", async t => {
  const files = Array.from({ length: 625 }, (_, i) => (625 - i) + ".json");
  const seen = [];
  let active = 0, peak = 0;
  const service = restore(t, ["skip.tmp", ...files], async file => {
    seen.push(file);
    peak = Math.max(peak, ++active);
    try {
      if (file === files[0]) {
        await nextTurn();
        return receipt("pending", "one", "a", "b");
      }
      if (file === files[1]) return receipt("indeterminate", "two", "c");
      if (file === files.at(-1)) return receipt("pending", "three", "d");
      if (file === files[2]) throw Object.assign(new Error("removed"), { code: "ENOENT" });
      return receipt("committed", "past", "a");
    } finally { active--; }
  });
  await service.ready;
  assert.deepEqual(seen, files);
  assert.deepEqual([...service.bundleFences], [["a", "one"], ["b", "one"], ["c", "two"], ["d", "three"]]);
  assert.equal(active, 0);
  assert.equal(peak, Number(process.env.UV_THREADPOOL_SIZE ?? 4) >= 3 ? 2 : 1);
  assert.equal(service.status().state, "ready");
});

test("startup rejects conflicting bundle owners, invalid module IDs and unreadable receipts", async t => {
  for (const [name, second, failure] of [
    ["overlap", () => receipt("indeterminate", "two", "a"), /Overlapping unresolved/],
    ["invalid ID", () => receipt("pending", "two", "../outside"), /Invalid source patch module/],
    ["corrupt JSON", () => "{", SyntaxError],
    ["unreadable", () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); }, /denied/],
  ]) {
    await t.test(name, async t => {
      const service = restore(t, ["first.json", "second.json"], async file => {
        if (file === "second.json") return second();
        await nextTurn();
        return receipt("pending", "one", "a");
      });
      await assert.rejects(service.ready, failure);
      assert.equal(service.status().state, "failed");
      assert.equal(service.bundleFences.get("a"), "one");
    });
  }
});

test("an earlier invalid receipt owns the failure and all started reads settle before exit", async t => {
  const opened = [], finished = [];
  const service = restore(t, ["first.json", "second.json", "third.json"], async file => {
    opened.push(file);
    try {
      if (file === "first.json") return "{";
      await nextTurn();
      throw new Error("later error");
    } finally { finished.push(file); }
  });
  await assert.rejects(service.ready, SyntaxError);
  assert.ok(!opened.includes("third.json"));
  assert.deepEqual(finished, opened);
  assert.deepEqual([...service.bundleFences], []);
});

for (const count of [1, 625]) {
  test(`stop during a startup read joins its batch without starting more work (${count} receipts)`, async t => {
    const files = Array.from({ length: count }, (_, i) => i + ".json");
    const opened = [], finished = [];
    let stopping, stopped = false;
    const service = restore(t, files, async file => {
      opened.push(file);
      if (file === files[0]) {
        await nextTurn();
        stopping = service.stop().then(() => { stopped = true; });
        await nextTurn();
        assert.equal(stopped, false);
      }
      finished.push(file);
      return receipt("committed", "past", "a");
    }, [{ id: "a" }]);
    const load = t.mock.method(service, "loadModule", async () => assert.fail("unexpected worker start"));
    const [ready] = await Promise.allSettled([service.ready]);
    await stopping;
    assert.equal(stopped, true);
    const width = Number(process.env.UV_THREADPOOL_SIZE ?? 4) >= 3 ? 2 : 1;
    assert.equal(opened.length, Math.min(width, count));
    assert.deepEqual(opened, files.slice(0, width));
    assert.deepEqual(finished.sort(), opened);
    assert.equal(load.mock.callCount(), 0);
    assert.equal(ready.status, "rejected");
    assert.equal(ready.reason.statusCode, 503);
    assert.equal(service.status().state, "closed");
  });
}

test("stop preserves a bundle reconciliation already queued behind startup", async t => {
  const files = ["a.json", "b.json", "bundle.json"], seen = [];
  const original = { operationId: "bundle", moduleId: "__bundle__", state: "committed", commitState: "committed" };
  const service = restore(t, files, async file => {
    seen.push(file);
    return file === "bundle.json" ? JSON.stringify(original) : receipt("committed", "past", "a");
  });
  const result = service.reconcileBundle({
    operationId: "bundle", action: "reconcile-bundle", applicationGenerationId: "app",
    managerInstanceId: "manager", pluginGenerationId: "fixture",
  });
  const stopping = service.stop();
  assert.deepEqual(await result, original);
  await stopping;
  assert.deepEqual(seen, [...files, "bundle.json"]);
  assert.equal(service.status().queued, 0);
  assert.equal(service.status().state, "closed");
});

function upgrade(beforeBatch) {
  const sha256 = "a".repeat(64);
  const pointer = { baselineSha256: sha256, active: { sha256, contract: {} } };
  return ManagerSourcePatchService.validateBaselineUpgrade(
    path.resolve("source-patch-fence-fixture"), "a", pointer, {}, false, beforeBatch,
  );
}

test("a baseline upgrade rechecks current receipts in bounded batches and rejects an unresolved single operation", async t => {
  let phase = "restore", active = 0, peak = 0;
  const seen = [], files = Array.from({ length: 27 }, (_, i) => i + ".json");
  const service = restore(t, files, async file => {
    if (phase === "restore") return receipt("committed", "done", "b");
    seen.push(file);
    peak = Math.max(peak, ++active);
    try {
      await nextTurn();
      return JSON.stringify({
        moduleId: "a", operationId: file, state: file === files.at(-1) ? "indeterminate" : "committed",
        commitState: file === files.at(-1) ? "unknown" : "committed",
      });
    } finally { --active; }
  });
  await service.ready;
  phase = "upgrade";
  await assert.rejects(upgrade(), /unresolved receipt/);
  assert.deepEqual(seen, files);
  assert.equal(active, 0);
  assert.equal(peak, Number(process.env.UV_THREADPOOL_SIZE ?? 4) >= 3 ? 2 : 1);
});

test("a missing receipt during an upgrade is a failure even if startup could skip the same file", async t => {
  const missing = Object.assign(new Error("missing receipt"), { code: "ENOENT" });
  const service = restore(t, ["lost.json"], async () => { throw missing; });
  await service.ready;
  await assert.rejects(upgrade(), error => error === missing);
});

test("shutdown during baseline validation joins the current reads before stopping", async t => {
  let checking = false, stop = false, finished = 0;
  const service = restore(t, ["a.json", "b.json", "c.json"], async file => {
    if (!checking) return receipt("committed", file);
    await nextTurn();
    stop = true;
    finished++;
    return JSON.stringify({ moduleId: "a", state: "committed", commitState: "committed" });
  });
  await service.ready;
  checking = true;
  await assert.rejects(upgrade(() => { if (stop) throw new Error("stopping"); }), /stopping/);
  assert.equal(finished, Number(process.env.UV_THREADPOOL_SIZE ?? 4) >= 3 ? 2 : 1);
});
