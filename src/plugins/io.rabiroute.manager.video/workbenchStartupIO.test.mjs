import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns } from "./workbenchRuns.mjs";

async function fixture(t, { readOnly = false } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wb-start-"));
  const launches = [];
  const runtime = {
    stateRoot: root, workbenchRuntimeRoot: root, machineId: "fixture", generation: "new", readOnly,
    workbenchCli: {}, queryWorkbenchProcess: () => ({ state: "unknown" }),
    launchWorkbenchProcess(request) { launches.push(request); throw new Error("Unexpected dispatch"); },
  };
  const owner = new WorkbenchRuns(runtime, new VideoProjects(runtime), { jobs: new Map() }, () => {});
  t.after(async () => {
    try { if (!owner.closing) await owner.close(); }
    finally { await fs.rm(root, { recursive: true, force: true }); }
  });
  await fs.mkdir(path.join(root, "runs"));
  const projectId = randomUUID(), canvasId = randomUUID();
  function record(state, keys = []) {
    const nodes = (keys.length ? keys : [undefined]).map((resourceKey, i) => ({
      id: "step" + i, kind: "command", resourceKey, config: { toolKey: "fixture", argv: [] },
    }));
    const attempts = Object.fromEntries(nodes.map(({ id }) => [id, {
      id: randomUUID(), nodeId: id,
      ...(state === "queued" ? { state: "pending" } : state === "succeeded" ? { state: "succeeded" } : {
        state: "interrupted", uncertain: true, startedAt: "2025-01-01T00:00:00.000Z",
        localProcessDispatch: "requested", leaseId: randomUUID(),
      }),
    }]));
    return {
      projectId, canvasId, id: randomUUID(), machineId: runtime.machineId, generation: "old", state,
      ...(state === "queued" ? { queuedAt: 1 } : {}),
      attempts, snapshot: { graph: { nodes, edges: [], groups: [] } },
      selected: Object.keys(attempts), binding: { roots: { runtime: root } },
      resources: [`canvas:${projectId}:${canvasId}`, ...keys].sort(),
    };
  }
  async function lock(runId, resource, machineId = runtime.machineId) {
    const hash = createHash("sha256").update(JSON.stringify(resource)).digest("hex");
    const directory = path.join(root, "locks", hash);
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, "owner.json");
    await fs.writeFile(file, JSON.stringify({ runId, resource, machineId }));
    return file;
  }
  const save = run => fs.writeFile(owner.file(run.id), JSON.stringify(run));
  return { owner, lock, save, record, launches };
}

async function recover(t, owner, afterRead) {
  const counts = new Map();
  for (const method of ["readFile", "stat"]) {
    const original = fs[method];
    t.mock.method(fs, method, async (file, ...args) => {
      if (typeof file !== "string" || !file.startsWith(owner.root + path.sep)) return original(file, ...args);
      const counter = counts.get(file) ?? { readFile: 0, stat: 0 };
      counts.set(file, counter);
      counter[method]++;
      const value = await original(file, ...args);
      if (method === "readFile") await afterRead?.(file, counter.readFile);
      return value;
    });
  }
  try {
    await owner.initialize();
    await owner.serial;
    return id => counts.get(owner.file(id)) ?? { readFile: 0, stat: 0 };
  } finally { t.mock.restoreAll(); }
}

test("startup reads each unlocked unresolved and waiting record once without dispatching a conflicting run", async t => {
  const { owner, record, save, launches } = await fixture(t);
  const original = record("completed_with_errors"), queued = record("queued");
  await save(original);
  await save(queued);
  const counts = await recover(t, owner);
  await assert.rejects(owner.admission.assertAvailable(original.resources), { status: 409 });
  assert.equal((await owner.read(queued.id)).state, "queued");
  assert.deepEqual(launches, []);
  assert.deepEqual([counts(original.id), counts(queued.id)], [{ readFile: 1, stat: 0 }, { readFile: 1, stat: 0 }]);
});

test("startup reuses a recovered run across multiple reservations without releasing any uncertain resource", async t => {
  const { owner, record, lock, save, launches } = await fixture(t);
  const original = record("completed_with_errors", ["shared-a", "shared-b"]);
  await save(original);
  const files = [];
  for (const key of original.resources) files.push(await lock(original.id, key));
  const counts = await recover(t, owner);
  for (const file of files) assert.equal(JSON.parse(await fs.readFile(file, "utf8")).runId, original.id);
  for (const key of original.resources) await assert.rejects(owner.admission.assertAvailable([key]), { status: 409 });
  assert.deepEqual(launches, []);
  assert.deepEqual(counts(original.id), { readFile: 1, stat: 0 });
});

test("startup distinguishes missing local reservations from foreign, damaged, and invalid execution evidence", async t => {
  const { owner, record, lock, save, launches } = await fixture(t);
  const absent = await lock(randomUUID(), "absent");
  const foreign = await lock(randomUUID(), "foreign", "another-machine");
  const damagedId = randomUUID();
  const damaged = await lock(damagedId, "damaged");
  await fs.writeFile(owner.file(damagedId), "{broken");
  const invalid = record("completed_with_errors", ["invalid"]);
  delete invalid.binding;
  await save(invalid);
  const invalidOwner = await lock(invalid.id, "invalid");
  await recover(t, owner);
  await assert.rejects(fs.stat(absent), { code: "ENOENT" });
  for (const file of [foreign, damaged, invalidOwner]) assert.ok((await fs.stat(file)).isFile());
  assert.ok(owner.recordIssues.some(row => row.id === damagedId && row.code === "unreadable_admission_record"));
  await assert.rejects(owner.read(invalid.id), { status: 409 });
  await assert.rejects(owner.admission.assertAvailable(["invalid"]), { status: 409 });
  assert.deepEqual(launches, []);
});

test("terminal cleanup rechecks ownership if a reservation changes after the initial inventory", async t => {
  const { owner, record, lock, save, launches } = await fixture(t);
  const finished = record("succeeded", ["reassigned"]), replacement = randomUUID();
  await save(finished);
  const file = await lock(finished.id, "reassigned");
  const own = await lock(finished.id, finished.resources.find(key => key !== "reassigned"));
  await recover(t, owner, async (observed, number) => {
    if (observed === file && number === 1) await fs.writeFile(file, JSON.stringify({
      runId: replacement, resource: "reassigned", machineId: owner.runtime.machineId,
    }));
  });
  await assert.rejects(fs.stat(own), { code: "ENOENT" });
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).runId, replacement);
  assert.deepEqual(launches, []);
});

test("startup scans finished records without reservations only once", async t => {
  const { owner, record, save, launches } = await fixture(t);
  const finished = [record("succeeded"), record("succeeded"), record("succeeded")];
  for (const run of finished) await save(run);
  const counts = await recover(t, owner);
  for (const run of finished) assert.deepEqual(counts(run.id), { readFile: 1, stat: 0 });
  assert.deepEqual(launches, []);
});

test("queued work releases only its stale reservations and remains blocked by the original execution", async t => {
  const { owner, record, save, lock, launches } = await fixture(t);
  const original = record("completed_with_errors"), queued = record("queued", ["owned", "foreign"]);
  await save(original);
  await save(queued);
  const files = [];
  for (const resource of queued.resources.filter(key => key !== "foreign")) files.push(await lock(queued.id, resource));
  const foreign = await lock(randomUUID(), "foreign", "another-machine");
  const counts = await recover(t, owner);
  for (const file of files) await assert.rejects(fs.stat(file), { code: "ENOENT" });
  assert.ok((await fs.stat(foreign)).isFile());
  assert.equal((await owner.read(queued.id)).state, "queued");
  await assert.rejects(owner.admission.assertAvailable(original.resources), { status: 409 });
  assert.deepEqual(launches, []);
  assert.deepEqual(counts(queued.id), { readFile: 1, stat: 0 });
});

test("aborting during an admission read prevents dispatch and lock cleanup", async t => {
  const { owner, record, save, lock, launches } = await fixture(t);
  const queued = record("queued");
  await save(queued);
  const file = await lock(queued.id, queued.resources[0]);
  const controller = new AbortController(), reason = new Error("controlled admission timeout");
  const read = fs.readFile;
  t.mock.method(fs, "readFile", async (target, ...args) => {
    const value = await read(target, ...args);
    if (target === owner.file(queued.id)) controller.abort(reason);
    return value;
  });
  try { await assert.rejects(owner.initialize({ signal: controller.signal }), error => error === reason); }
  finally { t.mock.restoreAll(); }
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).runId, queued.id);
  assert.deepEqual(launches, []);
});

test("aborting while checking an absent record prevents new cleanup after cancellation", async t => {
  const { owner, lock, launches } = await fixture(t);
  const missing = randomUUID(), file = await lock(missing, "orphan");
  const controller = new AbortController(), reason = new Error("controlled inventory timeout");
  const stat = fs.stat;
  t.mock.method(fs, "stat", async (target, ...args) => {
    try { return await stat(target, ...args); }
    catch (error) {
      if (target === owner.file(missing) && error.code === "ENOENT") controller.abort(reason);
      throw error;
    }
  });
  try { await assert.rejects(owner.initialize({ signal: controller.signal }), error => error === reason); }
  finally { t.mock.restoreAll(); }
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).runId, missing);
  assert.deepEqual(launches, []);
});

test("aborting after the last queued reservation is released prevents reacquisition and startup success", async t => {
  const { owner, record, save, lock, launches } = await fixture(t);
  const queued = record("queued");
  await save(queued);
  const directory = path.dirname(await lock(queued.id, queued.resources[0]));
  const controller = new AbortController(), reason = new Error("controlled queue timeout");
  const remove = fs.rmdir, mkdir = fs.mkdir;
  let reacquireAttempts = 0;
  t.mock.method(fs, "rmdir", async (target, ...args) => {
    const result = await remove(target, ...args);
    if (target === directory) controller.abort(reason);
    return result;
  });
  t.mock.method(fs, "mkdir", async (target, ...args) => {
    if (controller.signal.aborted && target === directory) {
      reacquireAttempts++;
      // Simulate another owner holding the slot, so an erroneous wake cannot dispatch.
      throw Object.assign(new Error("Controlled reservation conflict"), { code: "EEXIST" });
    }
    return mkdir(target, ...args);
  });
  let startupError;
  try {
    try { await owner.initialize({ signal: controller.signal }); }
    catch (error) { startupError = error; }
    await owner.serial;
  } finally { t.mock.restoreAll(); }
  assert.equal(controller.signal.aborted, true);
  assert.deepEqual(launches, []);
  assert.equal(JSON.parse(await fs.readFile(owner.file(queued.id), "utf8")).state, "queued");
  assert.deepEqual({ cancelled: startupError === reason, reacquireAttempts }, { cancelled: true, reacquireAttempts: 0 });
});

function waitingForInput(record) {
  const run = record("waiting_human");
  run.attempts.step0 = { id: randomUUID(), nodeId: "step0", state: "waiting_human" };
  return run;
}

test("read-only recovery and shutdown leave waiting runs, reservations and Agent work untouched", async t => {
  const { owner, record, lock, save } = await fixture(t, { readOnly: true });
  const human = waitingForInput(record);
  const agent = record("waiting_agent", ["agent"]);
  agent.snapshot.graph.nodes[0].kind = "agent";
  agent.attempts.step0 = { id: randomUUID(), nodeId: "step0", state: "waiting_agent", dispatchStarted: true };
  await save(human);
  await save(agent);
  const file = await lock(human.id, human.resources[0]);
  const calls = [];
  owner.runtime.agentTasks = { events() { calls.push("subscribe"); } };
  t.mock.method(owner, "advance", async () => { calls.push("advance"); });
  await owner.initialize();
  assert.equal((await owner.read(agent.id)).hasUnsettled, true);
  await owner.close();
  assert.deepEqual(calls, []);
  for (const run of [human, agent]) assert.equal(await fs.readFile(owner.file(run.id), "utf8"), JSON.stringify(run));
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).runId, human.id);
});

test("retiring an aborted recovery does not cancel a previously waiting run already in the cache", async t => {
  const { owner, record, lock, save } = await fixture(t);
  const run = waitingForInput(record);
  await save(run);
  const file = await lock(run.id, run.resources[0]);
  const controller = new AbortController(), reason = new Error("retired before takeover");
  const cacheRun = owner.cacheRun.bind(owner);
  t.mock.method(owner, "cacheRun", async (...args) => {
    const result = await cacheRun(...args);
    controller.abort(reason);
    return result;
  });
  await assert.rejects(owner.initialize({ signal: controller.signal }), error => error === reason);
  await owner.close();
  assert.equal(await fs.readFile(owner.file(run.id), "utf8"), JSON.stringify(run));
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).runId, run.id);
});

test("a writable owner still cancels and releases a waiting run after successful takeover", async t => {
  const { owner, record, lock, save } = await fixture(t);
  const run = waitingForInput(record);
  await save(run);
  const file = await lock(run.id, run.resources[0]);
  await owner.initialize();
  await owner.close();
  const result = JSON.parse(await fs.readFile(owner.file(run.id), "utf8"));
  assert.equal(result.state, "cancelled");
  assert.equal(result.attempts.step0.state, "cancelled");
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
});

test("aborting while inspecting original Agent evidence prevents a later freeze even on retirement", async t => {
  const { owner, record, lock, save } = await fixture(t);
  const run = record("cancelling"), deliveryId = randomUUID();
  const request = { id: randomUUID(), status: "pending_delivery" };
  run.cancelRequested = true;
  Object.assign(run.snapshot.graph.nodes[0], { kind: "agent", config: {
    target: { threadId: "target", agentAdapter: "test" }, source: { sourceThreadId: "source" },
  } });
  run.attempts.step0 = {
    id: randomUUID(), nodeId: "step0", state: "waiting_agent", dispatchStarted: true, uncertain: true,
    acceptance: { statusCode: 503, data: {
      delivery: { deliveryId, status: "prepared", retryable: true },
      communication: { requestId: request.id }, error: { stage: "target_verification" },
    } },
  };
  await save(run);
  const file = await lock(run.id, run.resources[0]);
  const controller = new AbortController(), reason = new Error("cancelled during Agent inspection"), calls = [];
  owner.runtime.agentTasks = {
    async inspect() { calls.push("inspect"); controller.abort(reason); return { deliveryId, state: "prepared", request }; },
    async freezeUnsent() { calls.push("freeze"); },
  };
  await assert.rejects(owner.initialize({ signal: controller.signal }), error => error === reason);
  await owner.close();
  assert.deepEqual(calls, ["inspect"]);
  assert.equal(await fs.readFile(owner.file(run.id), "utf8"), JSON.stringify(run));
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).runId, run.id);
});

test("cancelling a process evidence query starts neither its fallback nor the next attempt", async t => {
  const { owner, record, save } = await fixture(t);
  const run = record("completed_with_errors", ["a", "b"]);
  for (const attempt of Object.values(run.attempts)) attempt.hostProcessScope = "original";
  await save(run);
  const controller = new AbortController(), reason = new Error("retiring during host query"), calls = [];
  owner.runtime.queryWorkbenchHostProcessRetirement = async ({ attemptId }) => {
    calls.push(attemptId);
    controller.abort(reason);
  };
  owner.runtime.queryWorkbenchProcessRetirement = async () => { calls.push("fallback"); };
  await assert.rejects(owner.initialize({ signal: controller.signal }), error => error === reason);
  await owner.close();
  assert.deepEqual(calls, [run.attempts.step0.id]);
  assert.equal(await fs.readFile(owner.file(run.id), "utf8"), JSON.stringify(run));
});

test("a missing local run cannot remove a replacement reservation installed during the probe", async t => {
  const { owner, lock } = await fixture(t);
  const id = randomUUID(), file = await lock(id, "reservation");
  const replacement = JSON.stringify({ runId: randomUUID(), machineId: "other", resource: "reservation" });
  const stat = fs.stat;
  t.mock.method(fs, "stat", async (target, ...args) => {
    if (target === owner.file(id)) await fs.writeFile(file, replacement);
    return stat(target, ...args);
  });
  await owner.initialize();
  assert.equal(await fs.readFile(file, "utf8"), replacement);
});

test("a cancelled admission batch joins all four outstanding reads without starting another batch", async t => {
  const { owner, record, save } = await fixture(t);
  for (let i = 0; i < 5; i++) await save(record("succeeded"));
  const controller = new AbortController(), reason = new Error("cancel pending file reads");
  const started = Promise.withResolvers(), held = Promise.withResolvers(), read = fs.readFile;
  let reads = 0, settled = false;
  t.mock.method(fs, "readFile", async (file, ...args) => {
    if (!file.startsWith(path.join(owner.root, "runs") + path.sep)) return read(file, ...args);
    reads++;
    started.resolve();
    if (reads === 1) await held.promise;
    throw reason;
  });
  const result = assert.rejects(owner.initialize({ signal: controller.signal }), error => error === reason)
    .finally(() => { settled = true; });
  await started.promise;
  controller.abort(reason);
  await new Promise(resolve => setImmediate(resolve));
  const settledEarly = settled;
  held.resolve();
  await result;
  assert.deepEqual({ reads, settledEarly }, { reads: 4, settledEarly: false });
});

test("saving a run and its history never touches the temporary paths after rename", async t => {
  const { owner, record } = await fixture(t);
  const run = record("succeeded"), renamed = [], unlinked = [];
  const { rename, unlink } = fs;
  t.mock.method(fs, "rename", async (from, to) => {
    await rename(from, to);
    renamed.push(from);
  });
  t.mock.method(fs, "unlink", async file => {
    if (renamed.includes(file)) unlinked.push(file);
    return unlink(file);
  });
  await owner.persist(run);
  assert.equal(renamed.length, 2);
  assert.deepEqual(unlinked, []);
  for (const dir of ["runs", "history"]) {
    const saved = JSON.parse(await fs.readFile(path.join(owner.root, dir, run.id + ".json"), "utf8"));
    assert.equal(saved.id, run.id);
    assert.equal(saved.state, "succeeded");
  }
});

test("a rejected run replacement leaves the preceding record and removes the failed temporary file", async t => {
  const { owner, record, save } = await fixture(t);
  const run = record("queued");
  await save(run);
  const file = owner.file(run.id);
  const failure = Object.assign(new Error("fixture replacement failed"), { code: "EIO" });
  const { rename } = fs;
  t.mock.method(fs, "rename", async (from, to) => {
    if (to === file) throw failure;
    return rename(from, to);
  });
  await assert.rejects(owner.atomic(file, { ...run, state: "running" }), error => error === failure);
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")).state, "queued");
  assert.deepEqual(await fs.readdir(path.dirname(file)), [path.basename(file)]);
});

test("an exclusive create failure never removes another writer's run temporary file", async t => {
  const { owner, record } = await fixture(t);
  const run = record("succeeded"), file = owner.file(run.id);
  const { open, writeFile } = fs;
  let prior;
  const occupy = async candidate => {
    if (typeof candidate === "string" && candidate.startsWith(file + ".") && candidate.endsWith(".tmp")) {
      prior = candidate;
      await writeFile(prior, "other writer", { flag: "wx" });
    }
  };
  for (const [name, create] of [["open", open], ["writeFile", writeFile]]) {
    t.mock.method(fs, name, async (candidate, ...args) => {
      await occupy(candidate);
      return create(candidate, ...args);
    });
  }
  await assert.rejects(owner.atomic(file, run), { code: "EEXIST" });
  assert.equal(await fs.readFile(prior, "utf8"), "other writer");
});
