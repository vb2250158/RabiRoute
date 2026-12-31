import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { checkSourcePatchUpgrade } from "./check-source-patch-upgrade.mjs";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
const { ManagerSourcePatchService } = await import(process.env.RABIROUTE_HOT_PATCH_TEST_BUILT === "1"
  ? "../dist/manager/sourcePatchService.js" : "../src/manager/sourcePatchService.ts");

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

const catalogModule = "manager.plugin-catalog", catalogSymbol = "renderPluginCatalog";
const catalogDigest = bytes => createHash("sha256").update(bytes).digest("hex");
const catalogFile = (root, dir) => path.join(root, dir, catalogModule + ".json");

async function heldCatalog(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "read-only-catalog-"));
  const baselineRoot = path.join(root, "dist/source-patches"), stateRoot = path.join(root, "state");
  const contract = { schemaVersion: 1, routes: [{ method: "GET", path: "/api/plugins/catalog", responseSchemaVersion: 2 }], resources: {} };
  const artifact = { schemaVersion: 1, sourceHash: catalogDigest("read"), compatibilityHash: catalogDigest("contract"),
    dependencies: [], exported: [catalogSymbol], functionNames: [catalogSymbol], sourceMaps: {},
    initializationSource: "", environmentDescriptors: "", implementations: { [catalogSymbol]: 'function () { return "release-baseline"; }' } };
  const pointer = { baselineSha256: catalogDigest("previous"), active: { sha256: catalogDigest("previous"), contract } };
  const operationId = "auto-" + catalogDigest("original").slice(0, 32);
  const receipt = { operationId, moduleId: catalogModule, fingerprint: catalogDigest("request"), state: "indeterminate",
    commitState: "unknown", error: "worker_unavailable", createdAt: new Date().toISOString(),
    proof: { applicationGenerationId: randomUUID().replaceAll("-", ""), managerInstanceId: randomUUID(),
      previous: structuredClone(pointer.active), baselineSha256: pointer.baselineSha256,
      target: { sha256: catalogDigest("unconfirmed"), contract }, targetSourceHash: artifact.sourceHash,
      before: { pid: 2147483600, executionId: randomUUID(), snapshot: { moduleId: catalogModule,
        sourceHash: catalogDigest("old read"), revision: 7, symbols: [catalogSymbol], stateVersion: 0, closed: false, contract, resourceHashes: {} } } } };
  const entry = { id: catalogModule, sha256: catalogDigest(JSON.stringify(artifact)), contract };
  const files = [catalogFile(stateRoot, "active"), catalogFile(stateRoot, "pending"), path.join(stateRoot, "operations", operationId + ".json")];
  const write = (file, json) => fs.writeFile(file, JSON.stringify(json));
  const originals = [pointer, { operationId }, receipt];
  const records = async () => Promise.all(files.map(async file => [await fs.readFile(file, "utf8"), (await fs.stat(file)).mtimeMs]));
  const catalog = path.join(baselineRoot, "catalog.json");
  const implementation = new URL(process.env.RABIROUTE_HOT_PATCH_TEST_BUILT === "1"
    ? "../dist/manager/sourcePatchService.js" : "../src/manager/sourcePatchService.ts", import.meta.url);
  const runtime = { current: () => identity, publishSourcePatch: async (_id, run) => run() };
  const identity = { id: randomUUID(), applicationGenerationId: randomUUID().replaceAll("-", ""), managerInstanceId: randomUUID() };
  const services = [];
  const env = { RABIROUTE_HOSTED: process.env.RABIROUTE_HOSTED, RABIROUTE_APPLICATION_GENERATION_ID: process.env.RABIROUTE_APPLICATION_GENERATION_ID };
  t.after(async () => {
    for (const service of services) await service.stop();
    for (const [name, value] of Object.entries(env)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("read-only-catalog-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  const pid = receipt.proof.before.pid, kill = process.kill;
  let pidState = "ESRCH";
  t.mock.method(process, "kill", (id, signal) => {
    if (id !== pid) return kill.call(process, id, signal);
    assert.equal(signal, 0);
    if (pidState === "live") return true;
    throw Object.assign(new Error(pidState), { code: pidState });
  });
  process.env.RABIROUTE_HOSTED = "1";
  process.env.RABIROUTE_APPLICATION_GENERATION_ID = identity.applicationGenerationId;
  await fs.mkdir(baselineRoot, { recursive: true });
  await fs.mkdir(path.join(root, "dist/manager"), { recursive: true });
  await fs.writeFile(path.join(root, "package.json"), '{"type":"module"}');
  await fs.writeFile(path.join(root, "dist/manager/sourcePatchService.js"), "export { ManagerSourcePatchService } from " + JSON.stringify(implementation.href) + ";");
  for (const [i, file] of files.entries()) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await write(file, originals[i]);
  }
  await write(catalog, { schemaVersion: 1, modules: [entry] });
  await write(path.join(baselineRoot, entry.sha256 + ".json"), artifact);
  const start = (overrides = {}) => {
    const service = new ManagerSourcePatchService({ runtime, baselineRoot, stateRoot,
      recoverableRead: { moduleId: catalogModule, symbol: catalogSymbol, onAvailable() {} }, ...overrides });
    services.push(service);
    return service;
  };
  return { root, entry, files, records, catalog, receipt, identity, originals, stateRoot, baselineRoot, write, artifact,
    start, pid: state => { pidState = state; }, preview: () => checkSourcePatchUpgrade(root, stateRoot) };
}

test("a new Host serves only the release catalog, survives worker loss and preserves the original unknown across restarts", async t => {
  const f = await heldCatalog(t), before = await f.records();
  const { operationId } = f.receipt;
  const check = await f.preview();
  assert.equal(check[0].state, "read_only_pending_new_owner");
  assert.equal(check[0].operationId, operationId);
  await f.write(f.catalog, { schemaVersion: 1, modules: [f.entry, { ...f.entry, id: "other" }] });
  for (let attempt = 0; attempt < 2; attempt++) {
    const service = f.start(), read = () => service.invoke(catalogModule, catalogSymbol, []);
    assert.equal((await read()).value, "release-baseline");
    const status = service.status(), [active] = status.modules;
    assert.equal(status.state, "degraded");
    assert.equal(active.state, "ready");
    assert.equal(active.readOnlyBaseline, true);
    assert.equal(active.uncertainOperation, operationId);
    assert.equal(active.persistedCandidateSha256, f.originals[0].baselineSha256);
    assert.equal(active.activeCandidateSha256, f.entry.sha256);
    await assert.rejects(service.invoke(catalogModule, "different", []), { statusCode: 409 });
    const binding = { ...f.identity, pluginGenerationId: f.identity.id };
    const request = { ...binding, moduleId: catalogModule, operationId: randomUUID(), expectedRevision: 0, candidateSha256: f.entry.sha256 };
    for (const action of ["apply", "rollback"]) await assert.rejects(service.publish({ ...request, action }), { statusCode: 409 });
    await assert.rejects(service.publishBundle({ ...binding, action: "apply-bundle", operationId: randomUUID(),
      entries: [request, { ...request, moduleId: "other" }] }), /earlier source patch/);
    assert.deepEqual(await service.reconcile({ ...request, operationId }), f.receipt);
    const owner = f.identity.managerInstanceId;
    f.identity.managerInstanceId = randomUUID();
    await assert.rejects(read(), { statusCode: 409 });
    f.identity.managerInstanceId = owner;
    if (!attempt) {
      const previous = service.modules.get(catalogModule).worker;
      await previous.stop();
      assert.ok(previous.hasExited);
      await service.recoverWorker(catalogModule, previous);
      assert.notEqual(service.status().modules[0].active.executionId, active.active.executionId);
      assert.equal((await read()).value, "release-baseline");
      assert.equal(service.status().modules[0].uncertainOperation, operationId);
    }
    await service.stop();
    assert.deepEqual(await f.records(), before);
    assert.deepEqual((await fs.readdir(f.stateRoot)).sort(), ["active", "operations", "pending"]);
    f.identity.applicationGenerationId = process.env.RABIROUTE_APPLICATION_GENERATION_ID = randomUUID().replaceAll("-", "");
    f.identity.managerInstanceId = randomUUID();
  }
});

test("preflight refuses contradictory, missing, mutable or non-catalog evidence and has no side effects", async t => {
  const f = await heldCatalog(t), before = await f.records();
  const [active, pending, operation] = f.files;
  const proof = f.receipt.proof;
  for (const [file, broken] of [
    [active, { ...f.originals[0], operation: { state: "committed", commitState: "committed" } }],
    [active, { ...f.originals[0], active: proof.target }],
    [pending, { operationId: "auto-" + "0".repeat(32) }],
    [operation, { ...f.receipt, operationId: "foreign" }],
    [operation, { ...f.receipt, moduleId: "other" }],
    [operation, { ...f.receipt, error: "persistence_unconfirmed" }],
    [operation, { ...f.receipt, commitState: "committed" }],
    ...[{ previous: proof.target }, { targetSourceHash: catalogDigest("unrelated") }, { bundleModuleIds: [catalogModule] },
      { bundleEntries: [] }, { target: { ...proof.target, contract: {} } }, { baselineSha256: catalogDigest("foreign") },
      { before: { ...proof.before, executionId: "" } }, { before: { ...proof.before, state: { mutable: true } } },
      ...[{ moduleId: "other" }, { stateVersion: 1 }, { contract: {} }, { closed: true }].map(fields =>
        ({ before: { ...proof.before, snapshot: { ...proof.before.snapshot, ...fields } } }))
    ].map(fields => [operation, { ...f.receipt, proof: { ...proof, ...fields } }]),
  ]) {
    await f.write(file, broken);
    await assert.rejects(f.preview());
    await f.write(file, f.originals[f.files.indexOf(file)]);
  }
  for (const state of ["live", "EPERM", "EINVAL"]) {
    f.pid(state);
    await assert.rejects(f.preview(), /lacks proof/);
  }
  f.pid("ESRCH");
  await f.write(f.catalog, { schemaVersion: 1, modules: [{ ...f.entry, dependencies: { mutable: {} } }] });
  await assert.rejects(f.preview(), /lacks proof/);
  await f.write(f.catalog, { schemaVersion: 1, modules: [f.entry] });
  const candidate = path.join(f.baselineRoot, f.entry.sha256 + ".json");
  await f.write(candidate, { ...f.artifact, dependencies: ["mutable"] });
  await assert.rejects(f.preview(), /hash/);
  await f.write(candidate, f.artifact);
  const extra = path.join(f.stateRoot, "operations/other.json");
  for (const other of [{ ...f.receipt, operationId: "other" }, f.receipt,
    { ...f.receipt, operationId: "other", moduleId: "__bundle__", proof: { bundleModuleIds: [catalogModule] } }]) {
    await f.write(extra, other);
    await assert.rejects(f.preview(), /unresolved receipt|Conflicting pending/);
  }
  await f.write(extra, { ...f.receipt, operationId: "other", moduleId: "unrelated" });
  assert.equal((await f.preview())[0].state, "read_only_pending_new_owner");
  assert.deepEqual((await f.records()).map(row => row[0]), before.map(row => row[0]));
});

test("preflight does not grant startup to a same-generation, stale, unhosted or undeclared owner", async t => {
  const f = await heldCatalog(t), before = await f.records(), old = f.receipt.proof;
  await f.preview();
  for (const mode of ["app", "manager", "host", "drift", "symbol", "undeclared", "live"]) {
    f.identity.applicationGenerationId = mode === "app" ? old.applicationGenerationId : randomUUID().replaceAll("-", "");
    f.identity.managerInstanceId = mode === "manager" ? old.managerInstanceId : randomUUID();
    process.env.RABIROUTE_HOSTED = mode === "host" ? "0" : "1";
    process.env.RABIROUTE_APPLICATION_GENERATION_ID = mode === "drift" ? old.applicationGenerationId : f.identity.applicationGenerationId;
    f.pid(mode === "live" ? "live" : "ESRCH");
    const service = f.start(mode === "undeclared" ? { recoverableRead: undefined } :
      mode === "symbol" ? { recoverableRead: { moduleId: catalogModule, symbol: "different", onAvailable() {} } } : {});
    await assert.rejects(service.invoke(catalogModule, catalogSymbol, []));
    assert.equal(service.status().modules[0].state, "failed");
    await service.stop();
    assert.deepEqual(await f.records(), before);
  }
});

test("an absent old pointer cannot become a fresh upgrade, and a changed latch prevents worker replacement", async t => {
  const f = await heldCatalog(t);
  await fs.unlink(f.files[0]);
  await assert.rejects(f.preview(), /no confirmed active pointer/);
  const blocked = f.start();
  await assert.rejects(blocked.invoke(catalogModule, catalogSymbol, []), /no confirmed active pointer/);
  await blocked.stop();
  await f.write(f.files[0], f.originals[0]);
  const service = f.start();
  await service.invoke(catalogModule, catalogSymbol, []);
  const worker = service.modules.get(catalogModule).worker;
  await worker.stop();
  await f.write(f.files[1], { operationId: "auto-" + "0".repeat(32) });
  const before = await f.records();
  await assert.rejects(service.recoverWorker(catalogModule, worker));
  assert.equal(service.modules.get(catalogModule).worker, worker);
  await service.stop();
  assert.deepEqual(await f.records(), before);
});

test("publication dispatch distinguishes a failed owner from a lost reply", async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "rabi-dispatch-"));
  const baselineRoot = path.join(root, "baseline"), stateRoot = path.join(root, "state");
  const moduleId = "manager.plugin-catalog", symbol = "renderPluginCatalog";
  const hash = text => createHash("sha256").update(text).digest("hex");
  async function store(directory, value) {
    const code = "() => " + JSON.stringify(value);
    const bytes = JSON.stringify({
      schemaVersion: 1, sourceHash: hash(code), compatibilityHash: hash(symbol),
      dependencies: [], functionNames: [symbol], exported: [symbol], initializationSource: "",
      environmentDescriptors: "", implementations: { [symbol]: code }, sourceMaps: {},
    });
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, hash(bytes) + ".json"), bytes);
    return hash(bytes);
  }
  let service;
  t.after(async () => {
    await service?.stop();
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-dispatch-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  const sha256 = await store(baselineRoot, "baseline");
  const candidateSha256 = await store(path.join(stateRoot, "candidates"), "updated");
  await fs.writeFile(path.join(baselineRoot, "catalog.json"), JSON.stringify({
    schemaVersion: 1, modules: [{ id: moduleId, sha256, contract: {} }],
  }));
  const current = { id: "plugins", applicationGenerationId: "app", managerInstanceId: "manager" };
  const runtime = { current: () => current, publishSourcePatch: async (_id, run) => run() };
  const available = Promise.withResolvers();
  let atPending;
  service = new ManagerSourcePatchService({
    baselineRoot, stateRoot, runtime,
    audit: (_, receipt) => { if (receipt.state === "pending") atPending?.(); },
    recoverableRead: { moduleId, symbol, onAvailable: () => available.resolve(true),
      onDiagnostic: event => { if (event.event === "recovery_failed") available.resolve(false); } },
  });
  const read = () => service.invoke(moduleId, symbol, []);
  const status = () => service.status().modules[0];
  const request = (operationId, action) => ({
    operationId, moduleId, action, expectedRevision: status().active.snapshot.revision,
    applicationGenerationId: current.applicationGenerationId, managerInstanceId: current.managerInstanceId,
    pluginGenerationId: current.id, ...(action === "apply" ? { candidateSha256 } : {}),
  });
  assert.equal((await read()).value, "baseline");
  const worker = service.modules.get(moduleId).worker;
  const owner = status().active.executionId;
  assert.notEqual(status().active.pid, process.pid);

  await t.test("dispatch reaches the child and a lost reply remains unknown until reconciliation", async t => {
    const original = worker.apply.bind(worker);
    const sent = t.mock.method(worker, "apply", async (...args) => {
      await original(...args);
      throw Object.assign(new Error("Lost worker reply"), { code: "closed" });
    });
    const input = request("changed", "apply");
    const receipt = await service.publish(input);
    assert.equal(receipt.state, "indeterminate");
    assert.equal(receipt.commitState, "unknown");
    assert.equal(status().uncertainOperation, input.operationId);
    assert.equal((await read()).value, "updated");
    assert.equal((await service.publish(input)).state, "indeterminate");
    await assert.rejects(service.publish(request("other", "rollback")), { statusCode: 409 });
    assert.equal((await service.reconcile(input)).state, "committed");
    assert.equal(sent.mock.callCount(), 1);
    assert.equal(status().uncertainOperation, undefined);
  });

  await t.test("dispatch admission exception before apply preserves the previous candidate", async t => {
    const input = request("status-failure", "rollback");
    const sent = t.mock.method(worker, "apply");
    atPending = () => t.mock.method(worker, "status", () => { throw new Error("Status unavailable"); }, { times: 1 });
    const receipt = await service.publish(input);
    assert.equal(receipt.commitState, "not_started");
    assert.equal(receipt.error, "publication_not_applied");
    assert.equal(sent.mock.callCount(), 0);
    assert.equal(status().uncertainOperation, undefined);
    assert.equal((await read()).value, "updated");
  });

  await t.test("dispatch skips a worker that failed during journal sync and restores confirmed reads", async t => {
    const input = request("worker-failure", "rollback");
    const sent = t.mock.method(worker, "apply");
    // Inject a transport error into this fixture's worker after journal sync, before apply.
    atPending = () => worker.child.emit("error", new Error("Transport closed"));
    const receipt = await service.publish(input);
    assert.equal(receipt.state, "failed");
    assert.equal(receipt.commitState, "not_started");
    assert.equal(receipt.error, "publication_not_applied");
    assert.equal(sent.mock.callCount(), 0);
    assert.equal((await service.operation(input.operationId)).commitState, "not_started");
    assert.equal(await available.promise, true);
    assert.equal(status().uncertainOperation, undefined);
    assert.notEqual(status().active.executionId, owner);
    assert.equal(status().activeCandidateSha256, candidateSha256);
    assert.equal((await read()).value, "updated");
    assert.equal((await service.publish(input)).commitState, "not_started");
    assert.equal(status().active.snapshot.revision, input.expectedRevision + 1);
  });
});

test("missing pointer and missing latch do not erase the original unresolved catalog receipt", async t => {
  const f = await heldCatalog(t);
  const receipt = await fs.readFile(f.files[2]);
  await fs.unlink(f.files[0]);
  await fs.unlink(f.files[1]);
  await assert.rejects(f.preview(), /unresolved catalog receipt/);
  const service = f.start();
  await assert.rejects(service.invoke(catalogModule, catalogSymbol, []), /unresolved catalog receipt/);
  await service.stop();
  assert.deepEqual(await fs.readFile(f.files[2]), receipt);
  for (const file of f.files.slice(0, 2)) await assert.rejects(fs.stat(file), { code: "ENOENT" });
});

test("a catalog receipt cannot disappear behind an unchanged baseline without its own pending record", async t => {
  const f = await heldCatalog(t);
  const active = { baselineSha256: f.entry.sha256, active: { sha256: f.entry.sha256, contract: f.entry.contract } };
  await f.write(f.files[0], active);
  await f.write(f.files[2], { ...f.receipt, proof: { ...f.receipt.proof, previous: active.active, baselineSha256: f.entry.sha256 } });
  assert.equal((await f.preview())[0].state, "unchanged");
  const receipt = await fs.readFile(f.files[2]);
  await fs.unlink(f.files[1]);
  await assert.rejects(f.preview(), /pending record/);
  const service = f.start();
  await assert.rejects(service.invoke(catalogModule, catalogSymbol, []), /pending record/);
  await service.stop();
  await assert.rejects(fs.stat(f.files[1]), { code: "ENOENT" });
  await f.write(f.files[1], { operationId: "other-publication" });
  await assert.rejects(f.preview(), /pending record/);
  const replacement = f.start();
  await assert.rejects(replacement.invoke(catalogModule, catalogSymbol, []), /pending record/);
  await replacement.stop();
  assert.deepEqual(await fs.readFile(f.files[2]), receipt);
  assert.deepEqual(JSON.parse(await fs.readFile(f.files[0], "utf8")), active);
  assert.deepEqual(JSON.parse(await fs.readFile(f.files[1], "utf8")), { operationId: "other-publication" });
});

test("large read-only catalog scans keep directory order, fail closed and join the reader", async t => {
  const f = await heldCatalog(t), before = await f.records();
  const operations = path.join(f.stateRoot, "operations");
  const settled = { moduleId: catalogModule, state: "failed", commitState: "not_started" };
  const names = [path.basename(f.files[2])];
  for (let i = 0; i < 130; i++) {
    const operationId = "past-" + i;
    names.push(operationId + ".json");
    await f.write(path.join(operations, names.at(-1)), { ...settled, operationId });
  }
  const tail = path.join(operations, names.at(-1));
  const original = fs.readdir;
  t.mock.method(fs, "readdir", (dir, ...args) => dir === operations ? Promise.resolve([...names]) : original(dir, ...args));
  const readFile = fs.readFile;
  t.mock.method(fs, "readFile", (file, ...args) => {
    if (typeof file === "string" && path.dirname(file) === operations) {
      assert.equal(file, f.files[2], "only the individual pending proof belongs on the Manager event loop");
    }
    return readFile(file, ...args);
  });
  const workers = [];
  const capture = worker => workers.push(worker);
  process.on("worker", capture);
  t.after(() => process.off("worker", capture));
  const controller = new AbortController();
  const check = (beforeBatch = () => {}) => ManagerSourcePatchService.validateBaselineUpgrade(
    f.stateRoot, catalogModule, f.originals[0], f.entry.contract, false, beforeBatch,
    { phase: "startup", baselineRoot: f.baselineRoot, sha256: f.entry.sha256, symbol: catalogSymbol,
      current: () => f.identity, shutdown: controller.signal },
  );
  assert.equal((await check()).operationId, f.receipt.operationId);
  await f.write(tail, { operationId: "other", moduleId: "__bundle__", state: "indeterminate",
    commitState: "unknown", proof: { bundleEntries: [{ moduleId: catalogModule }] } });
  await assert.rejects(check(), /unresolved receipt/);
  await f.write(tail, f.receipt);
  await assert.rejects(check(), /Conflicting pending/);
  await fs.writeFile(tail, "{");
  names.push("removed.json");
  await assert.rejects(check(), SyntaxError);
  await f.write(tail, { ...settled, operationId: "past-129" });
  await assert.rejects(check(), error => error.code === "ENOENT" && error.path === path.join(operations, "removed.json"));
  names.pop();
  let visits = 0;
  await assert.rejects(check(() => {
    if (++visits === 3) controller.abort();
    controller.signal.throwIfAborted();
  }), { name: "AbortError" });
  // Startup alone tolerates vanished files, and still restores all bundle fences.
  await f.write(f.catalog, { schemaVersion: 1, modules: [] });
  await f.write(tail, { operationId: "held-bundle", state: "indeterminate", proof: { bundleModuleIds: ["a", "b"] } });
  names.unshift("removed.json");
  const startup = f.start();
  await startup.ready;
  assert.deepEqual([...startup.bundleFences], [["a", "held-bundle"], ["b", "held-bundle"]]);
  await startup.stop();
  assert.equal(workers.length, 7);
  assert.ok(workers.every(worker => worker.threadId === -1));
  assert.deepEqual(await f.records(), before);
});
