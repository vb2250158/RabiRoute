import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { GenerationRuntime } from "./generationRuntime.js";
import type { PluginCandidate, PluginContext } from "./types.js";

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function fixture() {
  const first = deferred(), second = deferred(), owner = deferred();
  const starts: string[] = [];
  let cleanupFailed = false;
  const candidate = (revision: string): PluginCandidate => ({
    instanceId: "timer", revision, config: {}, entry: { execution: "in_process", path: "timer.mjs" },
    manifest: { schemaVersion: 2, id: "io.test.timer", version: "1.0.0",
      entries: { manager: { execution: "in_process", module: "./timer.mjs" } },
      provides: [], requires: [], optional: [], permissions: [] }
  });
  const runtime = new GenerationRuntime({ host: "manager", executor: {
    async prepare({ revision }) {
      return { activate(context: PluginContext) {
        if (revision === "old") {
          // Preparation and publication can both own the same idempotent stop.
          const stopping = owner.promise.then(() => { if (cleanupFailed) throw new Error("cleanup failed"); });
          context.effects.add(() => () => { second.release(); return stopping; }, "prepared timer");
          context.publication.add({ publish() {}, rollback() {},
            retire() { first.release(); return stopping; } }, "published timer");
          return;
        }
        context.publication.add({ publish() {}, rollback() {},
          async afterPublish({ previousRetirement, signal }) {
            await previousRetirement;
            signal.throwIfAborted();
            starts.push(revision);
          } });
      } };
    }
  } });
  return { runtime, candidate, first, second, owner, starts, fail() { cleanupFailed = true; } };
}

for (const outcome of ["confirmed", "rejected", "pending"] as const) {
  test(`a disposal timeout preserves the original owner's ${outcome} result at handoff`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    await f.runtime.switch([f.candidate("old")]);
    const original = f.runtime.current().records[0]!.identity.activationId;
    const changing = f.runtime.switch([f.candidate("next")]);
    await f.first.promise;
    t.mock.timers.tick(5_000);
    await f.second.promise;
    assert.deepEqual(f.starts, []);
    if (outcome === "pending") t.mock.timers.tick(5_000);
    else {
      if (outcome === "rejected") f.fail();
      f.owner.release();
    }
    const { generation } = await changing;
    const diagnostic = generation.cleanupDiagnostics.find(item => item.activationId === original);
    assert.match(diagnostic?.message ?? "", /published timer retirement after 5000ms/);
    if (outcome === "confirmed") {
      assert.equal(diagnostic?.lateConfirmed, true);
      assert.deepEqual(f.runtime.pendingRetirements(), []);
      assert.deepEqual(f.starts, ["next"]);
      assert.equal(generation.records[0]?.status, "active");
      await f.runtime.dispose();
      return;
    }
    assert.equal(diagnostic?.lateConfirmed, undefined);
    assert.deepEqual(f.starts, []);
    assert.equal(generation.records[0]?.error?.code, "runtime_failed");
    assert.equal(f.runtime.pendingRetirements()[0]?.status, "retirement_unconfirmed");
    if (outcome === "rejected") {
      await assert.rejects(f.runtime.dispose(), /cleanup failed|unconfirmed/i);
    } else {
      await f.runtime.switch([]);
      f.owner.release();
      await turn();
      await f.runtime.settle();
      assert.deepEqual(f.starts, []);
      assert.equal(f.runtime.current().records.length, 0);
      await f.runtime.dispose();
    }
  });
}
