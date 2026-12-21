import assert from "node:assert/strict";
import test from "node:test";
import { GenerationRuntime } from "./generationRuntime.js";
import { parsePluginManifest } from "./manifest.js";
import { configureTimeouts, readTimeoutOverrides } from "./runtimeTimeouts.js";

function fixture(t: test.TestContext, dispose: () => Promise<void>) {
  const previous = readTimeoutOverrides(), previousEnvironment = process.env.RABIROUTE_TIMEOUT_OVERRIDES;
  configureTimeouts({ ...previous, "plugin.disposal": 10 });
  t.after(() => {
    configureTimeouts(previous);
    if (previousEnvironment === undefined) delete process.env.RABIROUTE_TIMEOUT_OVERRIDES;
    else process.env.RABIROUTE_TIMEOUT_OVERRIDES = previousEnvironment;
  });
  const runtime = new GenerationRuntime({ host: "manager", executor: { prepare: async () => ({ activate(context) {
    context.effects.add(async () => dispose, "original native owner");
  } }) } });
  return { runtime, candidate: originalCandidate() };
}

function originalCandidate() {
  const manifest = parsePluginManifest({ schemaVersion: 2, id: "io.example.shutdown-owner", version: "1.0.0",
    entries: { manager: { execution: "in_process", module: "./manager.mjs" } },
    provides: [], requires: [], optional: [], permissions: [], configSchema: { type: "object" }, stateSchemaVersion: 1 });
  return { instanceId: "manager:original-owner", revision: "original", manifest, config: {},
    entry: { execution: "in_process" as const, path: "fixture-original-native-owner" } };
}

test("a live replacement and subsequent publications retain only the original unconfirmed retirement", async t => {
  let release!: () => void, disposals = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { runtime, candidate } = fixture(t, async () => { if (++disposals === 1) await gate; });
  t.after(async () => { release(); await runtime.shutdown(); });
  const original = (await runtime.switch([candidate])).generation.records[0]!.identity.activationId;
  const replacement = { ...candidate, revision: "replacement" };
  const independent = { ...candidate, instanceId: "manager:independent",
    manifest: { ...candidate.manifest, id: "io.example.independent" } };
  const failure = (await runtime.switch([replacement])).generation.cleanupDiagnostics;
  assert.equal(failure.length, 1);
  assert.equal(failure[0]!.activationId, original);
  assert.equal(failure[0]!.phase, "superseded");
  const result = await runtime.switch([replacement, independent], { initialization: "background" });
  await runtime.settle(independent.instanceId);
  assert.ok(runtime.current().sequence > result.generation.sequence);
  assert.equal(runtime.current().records.filter(record => record.status === "active").length, 2);
  assert.deepEqual(runtime.current().cleanupDiagnostics, failure);
  assert.deepEqual(runtime.pendingRetirements().map(row => [row.identity.activationId, row.status]),
    [[original, "retirement_unconfirmed"]]);
  await assert.rejects(runtime.settle(), /retirement is unconfirmed: manager:original-owner/);
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  await runtime.settle();
  assert.deepEqual(runtime.pendingRetirements(), []);
  assert.deepEqual(runtime.current().cleanupDiagnostics, failure.map(item => ({ ...item, lateConfirmed: true })));
  assert.equal(disposals, 1);
  await runtime.switch([replacement]);
  assert.deepEqual(runtime.current().cleanupDiagnostics, []);
});

test("a rejected disposer stays fenced across retry of the original instance", async t => {
  const { runtime, candidate } = fixture(t, async () => { throw new Error("native owner rejected"); });
  await runtime.switch([candidate]);
  const failure = (await runtime.switch([])).generation.cleanupDiagnostics;
  assert.equal(failure.length, 1);
  const retry = await runtime.switch([candidate]);
  assert.equal(retry.generation.records[0]!.status, "failed");
  assert.match(retry.generation.records[0]!.error?.message ?? "", /retirement is unconfirmed/);
  assert.deepEqual(retry.generation.cleanupDiagnostics, failure);
  await assert.rejects(runtime.shutdown(), /retirement remains unconfirmed/);
});

test("a failed activation retains the original rollback failure when the next generation is published", async () => {
  const candidate = originalCandidate();
  const runtime = new GenerationRuntime({ host: "manager", executor: { prepare: async () => ({ activate(context) {
    context.effects.adopt(() => { throw new Error("activation resource did not stop"); });
    throw new Error("activation rejected");
  } }) } });
  await runtime.switch([candidate], { initialization: "background" });
  await assert.rejects(runtime.settle(), /retirement is unconfirmed/);
  const { cleanupDiagnostics, records } = runtime.current();
  assert.equal(records[0]!.error?.message, "activation rejected");
  assert.equal(cleanupDiagnostics.length, 1);
  assert.equal(cleanupDiagnostics[0]!.message, "activation resource did not stop");
  assert.equal(cleanupDiagnostics[0]!.phase, "rollback");
  assert.equal(runtime.pendingRetirements()[0]!.status, "retirement_unconfirmed");
  await assert.rejects(runtime.shutdown(), /retirement remains unconfirmed/);
});

test("shutdown formally confirms an original owner which completed after ordinary timeout but before shutdown began", async t => {
  let release!: () => void, stopped!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const actualStopped = new Promise<void>(resolve => { stopped = resolve; });
  const { runtime, candidate } = fixture(t, async () => { await gate; stopped(); });
  await runtime.switch([candidate]); await runtime.switch([]);
  const original = runtime.current().cleanupDiagnostics;
  assert.equal(original.length, 1);
  assert.equal(original[0].instanceId, candidate.instanceId);
  assert.equal(original[0].message, "Plugin effect disposal timed out: original native owner after 10ms.");
  assert.equal(original[0].lateConfirmed, undefined);
  release(); await actualStopped;
  // Let the real EffectScope completion handlers observe the original disposer.
  await new Promise(resolve => setImmediate(resolve));
  await runtime.shutdown();
  assert.deepEqual(runtime.current().cleanupDiagnostics, original.map(item => ({ ...item, lateConfirmed: true })));
});

test("rejected publication preserves confirmation before pruning the original retired scope", async t => {
  let release!: () => void, stopped!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const actualStopped = new Promise<void>(resolve => { stopped = resolve; });
  const { runtime, candidate } = fixture(t, async () => { await gate; stopped(); });
  t.after(async () => { release(); await runtime.shutdown(); });
  await runtime.switch([candidate]); await runtime.switch([]);
  const original = runtime.current().cleanupDiagnostics;
  const originalGeneration = runtime.current().id;
  assert.equal(original.length, 1); assert.equal(original[0].lateConfirmed, undefined);
  release(); await actualStopped;
  await new Promise<void>(resolve => setImmediate(resolve));
  const failure = new Error("fixture rejects publication after retirement admission");
  await assert.rejects(runtime.switch([candidate], { beforePublish() { throw failure; } }), error => error === failure);
  assert.equal(runtime.current().id, originalGeneration, "Rejected publication must keep the original generation and diagnostic.");
  const confirmed = original.map(item => ({ ...item, lateConfirmed: true }));
  assert.deepEqual(runtime.current().cleanupDiagnostics, confirmed, "Record formal scope completion before discarding its last confirmation reference.");
  await runtime.shutdown();
  assert.deepEqual(runtime.current().cleanupDiagnostics, confirmed);
});

test("shutdown never confirms an original owner whose actual cleanup failed", async t => {
  const failure = new Error("original owned process failed to terminate");
  const { runtime, candidate } = fixture(t, async () => { throw failure; });
  await runtime.switch([candidate]); await runtime.switch([]);
  const original = runtime.current().cleanupDiagnostics;
  assert.equal(original.length, 1); assert.equal(original[0].message, failure.message);
  await assert.rejects(runtime.shutdown(), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0].cause, failure);
    return true;
  });
  assert.ok(runtime.current().cleanupDiagnostics.length >= original.length);
  assert.ok(runtime.current().cleanupDiagnostics.every(item => item.lateConfirmed === undefined));
});

test("shutdown never confirms an original owner whose completion remains unknown", async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { runtime, candidate } = fixture(t, async () => gate);
  try {
    await runtime.switch([candidate]); await runtime.switch([]);
    await assert.rejects(runtime.shutdown({ timeoutMs: 30 }), (error: unknown) => {
      // The scope join may time out just before the outer shutdown timer.
      // Require the actual timeout cause even when shutdown preserves it in an aggregate.
      const failures: unknown[] = error instanceof AggregateError ? error.errors : [error];
      assert.ok(failures.length > 0);
      for (const failure of failures) {
        assert.ok(failure instanceof Error);
        assert.match(failure.message, /timed out/);
      }
      return true;
    });
    assert.ok(runtime.current().cleanupDiagnostics.length > 0);
    assert.ok(runtime.current().cleanupDiagnostics.every(item => item.lateConfirmed === undefined));
  } finally { release(); }
});
