import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

// Run the same behavioral fixture against an exact installed package without contacting its service.
const implementation = process.env.WORKBENCH_ADMISSION_TEST_PACKAGE
  ? pathToFileURL(path.resolve(process.env.WORKBENCH_ADMISSION_TEST_PACKAGE) + path.sep)
  : import.meta.url;
const { VideoProjects } = await import(new URL("./projects.mjs", implementation));
const { WorkbenchRuns } = await import(new URL("./workbenchRuns.mjs", implementation));
const date = "2099-10-01";
const shared = `test-production:${date}`;
const waiting = (id, resourceKey) => ({ id, kind: "human", resourceKey, config: { importedNodeId: id } });
const settledNode = (id, resourceKey) => ({ id, kind: "command", resourceKey,
  config: { importedNodeId: id, toolKey: "node", argv: [] } });
const missing = error => error.status === 404;
const orphan = { status: 409, message: /原执行.*未确认/ };
function stableId(value) {
  const hex = createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

async function fixture(t, transform = run => {
  // A terminal-looking aggregate must not outrank the uncertain original attempt.
  run.state = "completed_with_errors";
  Object.assign(run.attempts.old, { state: "interrupted", uncertain: true, reason: "original_execution_liveness_unknown" });
}, { recoverLocks = false, beforeRecovery } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-admission-"));
  const runtime = { stateRoot: root, workbenchRuntimeRoot: path.join(root, "current"),
    machineId: "test-machine", generation: "current-generation", workbenchBindings: async () => ({
      workspaces: { fixture: { roots: { runtime: root, materials: root, output: root },
        tools: { node: { executable: process.execPath } } } },
    }) };
  const projects = new VideoProjects(runtime);
  const project = await projects.createProjectV2({ id: randomUUID() });
  const id = project.id;
  const fresh = await projects.createProjectV2({ id: randomUUID() });
  const save = async (pid, cid, nodes, edges = [], variables = []) => {
    const canvas = await projects.readCanvas(pid, cid);
    return projects.saveCanvas(pid, cid, { ...canvas, workspaceBindingKey: "fixture", variables, graph: { nodes, edges, groups: [] } });
  };
  const oldCanvas = await save(id, project.defaultCanvasId, [settledNode("old", shared)]);
  const runId = randomUUID();
  let notify, release;
  const launched = new Promise(resolve => { notify = resolve; });
  const exited = new Promise(resolve => { release = resolve; });
  const previous = new WorkbenchRuns({ ...runtime, generation: "old-generation", workbenchRuntimeRoot: path.join(root, "previous"),
    launchWorkbenchProcess: () => {
      notify(JSON.parse(readFileSync(previous.file(runId), "utf8")).attempts.old);
      return { id: randomUUID(), settled: exited, cancel: async () => release({ exitCode: 0 }) };
    } },
  projects, { jobs: new Map() }, () => {});
  const audit = [];
  const current = new WorkbenchRuns({ ...runtime, queryWorkbenchProcess: () => ({ state: "unknown" }),
    launchWorkbenchProcess: () => assert.fail("no fixture command should start"), auditWorkbench: (...row) => audit.push(row) },
  projects, { jobs: new Map() }, () => {});
  t.after(async () => {
    release({ exitCode: 0 });
    await Promise.all([previous.close(), current.close()]);
    await fs.rm(root, { recursive: true, force: true });
  });
  const original = await previous.start(id, oldCanvas.id, { id: runId, revision: oldCanvas.revision });
  const dispatch = await launched;
  assert.equal(dispatch.localProcessDispatch, "requested");
  assert.equal(dispatch.leaseId, undefined);
  await previous.writes.get(original.id);
  const old = JSON.parse(await fs.readFile(previous.file(original.id), "utf8"));
  const proof = old.attempts.old;
  assert.ok(proof.leaseId && proof.startedAt);
  await transform(old);
  await current.atomic(current.file(old.id), old);
  const history = path.join(current.root, "history", old.id + ".json");
  // A stale terminal display projection must not clear the source run fence.
  await current.atomic(history, { id: old.id, projectId: old.projectId, canvasId: old.canvasId, state: "succeeded" });
  const malformed = randomUUID();
  await fs.writeFile(current.file(malformed), "{not an attributable run", "utf8");
  if (recoverLocks) {
    await fs.cp(path.join(previous.root, "locks"), path.join(current.root, "locks"), { recursive: true });
  }
  await beforeRecovery?.(current, old);
  await current.initialize();
  return { current, projects, project, fresh, old, save, history, audit, malformed };
}

test("original durable uncertain execution blocks direct and triggered ancestor resources even with no locks", async t => {
  const f = await fixture(t);
  const p = f.fresh.id, c = f.fresh.defaultCanvasId;
  const artifactParent = { ...waiting("producer", "test-production:${date}"), requirements: [
    { key: "story", root: "output", path: "unused.txt", type: "file", freshness: "produced" },
  ] };
  const endpoint = { ...waiting("build"), inputs: [{ producerNodeId: "producer", artifactKey: "story" }] };
  const controlEdge = { id: "control", from: "control-parent", to: "producer", fromPort: "control", toPort: "control", condition: "success" };
  artifactParent.resourceKey = "checked-producer";
  const canvas = await f.save(p, c, [waiting("control-parent", "test-production:${date}"), artifactParent, endpoint,
    waiting("independent", "other")], [controlEdge], [{ name: "date", type: "date", value: date }]);
  assert.deepEqual(await fs.readdir(path.join(f.current.root, "locks")).catch(error => error.code === "ENOENT" ? [] : Promise.reject(error)), []);
  const start = { id: randomUUID(), revision: canvas.revision, untilNodeId: "build" };
  await assert.rejects(f.current.start(p, c, start), orphan);
  await assert.rejects(f.current.read(start.id), missing);
  const trigger = { id: randomUUID(), date, untilSourceNodeId: "build" };
  const editionId = stableId({ projectId: p, templateId: c, date });
  await assert.rejects(f.current.trigger(p, c, trigger), orphan);
  await assert.rejects(f.current.readTrigger(p, c, trigger.id), missing);
  await assert.rejects(f.projects.readCanvas(p, editionId), missing);
  await assert.rejects(f.current.read(stableId({ triggerId: trigger.id })), missing);
  await fs.writeFile(f.history, "{stale summary is unusable", "utf8");
  await assert.rejects(f.current.start(p, c, start), orphan);
  const unrelated = await f.current.start(p, c, { id: randomUUID(), revision: canvas.revision, nodeId: "independent" });
  assert.deepEqual(unrelated.selected, ["independent"]);
  const listing = await f.current.list(p, c);
  assert.deepEqual(listing.runs.map(row => row.id), [unrelated.id]);
  assert.ok(listing.recordIssues.some(row => row.id === f.old.id && row.scope === "history"));
  assert.deepEqual(JSON.parse(await fs.readFile(f.current.file(f.old.id), "utf8")), f.old);
  assert.ok(f.current.recordIssues.some(row => row.id === f.malformed && row.code === "unreadable_admission_record"));
  const other = await f.current.trigger(p, c, { id: randomUUID(), date: "2099-10-02", untilSourceNodeId: "build" });
  assert.ok(other.run.resources.includes("test-production:2099-10-02"));
});

test("a terminal receipt cannot queue a resume until its original execution is proven retired", async t => {
  const f = await fixture(t);
  const { projectId, canvasId, id } = f.old;
  const canvas = await f.save(projectId, canvasId, [waiting("old", shared), waiting("later")]);
  const request = { id: randomUUID(), revision: canvas.revision, independent: false, resumeRunId: id };
  const resume = () => f.current.start(projectId, canvasId, request);
  await assert.rejects(resume(), orphan);
  await assert.rejects(f.current.read(request.id), missing);
  assert.deepEqual(f.current.queuedRuns(), []);
  const original = await f.current.read(id);
  assert.equal(original.state, "completed_with_errors");
  assert.equal(original.hasUnsettled, true);
  assert.deepEqual(JSON.parse(await fs.readFile(f.current.file(id), "utf8")), f.old);

  f.current.runtime.queryWorkbenchProcessRetirement = async identity => ({
    ...identity, kind: "host_generation_job_empty", hostOperationId: "retired", stoppedAt: new Date().toISOString(),
  });
  const accepted = await resume();
  await f.current.flights.get(accepted.id);
  assert.equal((await f.current.read(accepted.id)).state, "waiting_human");
  assert.deepEqual(accepted.selected, ["old"]);
  const settled = await f.current.read(id);
  assert.equal(settled.attempts.old.state, "interrupted");
  assert.equal(settled.hasUnsettled, false);
  assert.equal(Object.hasOwn(await f.current.readRecord(id), "hasUnsettled"), false);
});

test("child start shares the admission gate; exact original retirement can remove the obstruction", async t => {
  const f = await fixture(t, () => {}); // Crash before run state could say uncertain; original running lease is durable.
  const p = f.fresh.id, c = f.fresh.defaultCanvasId;
  const target = await f.projects.createCanvas(p, { id: randomUUID() });
  await f.save(p, target.id, [waiting("blocked", shared)]);
  const canvas = await f.save(p, c, [{ id: "invoke", kind: "canvas", config: { canvasId: target.id } }]);
  const parent = await f.current.start(p, c, { id: randomUUID(), revision: canvas.revision });
  await f.current.flights.get(parent.id);
  const result = await f.current.read(parent.id);
  assert.match(result.attempts.invoke.reason, orphan.message);
  assert.equal(result.attempts.invoke.subRunId, undefined);
  assert.equal((await f.current.read(f.old.id)).state, "interrupted");
  await f.current.cancel(f.old.id);
  assert.equal((await f.current.read(f.old.id)).state, "cancelling");
  const old = f.old.attempts.old;
  f.current.runtime.queryWorkbenchProcessRetirement = async identity => ({ kind: "host_generation_job_empty",
    ...identity, hostOperationId: "fixture-host-operation", stoppedAt: new Date().toISOString() });
  assert.equal((await f.current.refresh(f.old.id)).state, "cancelled");
  const released = await f.current.start(p, target.id, { id: randomUUID(), revision: (await f.projects.readCanvas(p, target.id)).revision });
  assert.ok(released.resources.includes(shared));
  assert.equal((await f.current.read(f.old.id)).attempts.old.cancellationEvidence.leaseId, old.leaseId);
});

test("same-machine restart settles a cancelled run that durably stopped before local dispatch", async t => {
  const f = await fixture(t, run => {
    run.cancelRequested = true;
    run.state = "cancelling";
    run.attempts.old.localProcessDispatch = "preparing";
    delete run.attempts.old.leaseId;
  }, { recoverLocks: true });
  const original = await f.current.read(f.old.id);
  assert.equal(original.state, "cancelled");
  assert.equal(original.attempts.old.state, "cancelled");
  assert.equal(original.attempts.old.reason, "original_local_process_not_dispatched");
  assert.equal(f.current.admission.hasUnsettled(f.old.id), false);
  await f.current.admission.assertAvailable([shared]);
});

test("a durable dispatch request without a lease still holds the original resource", async t => {
  const f = await fixture(t, run => {
    run.cancelRequested = true;
    run.state = "cancelling";
    delete run.attempts.old.leaseId;
  }, { recoverLocks: true });
  const original = await f.current.read(f.old.id);
  assert.equal(original.state, "cancelling");
  assert.equal(original.attempts.old.uncertain, true);
  await assert.rejects(f.current.admission.assertAvailable([shared]), orphan);
});

test("CLI-backed Agent cancellation also consumes exact local process retirement", async t => {
  const f = await fixture(t, run => {
    run.snapshot.graph.nodes[0].kind = "agent";
    run.snapshot.graph.nodes[0].config = { cli: { provider: "codex" } };
  });
  await f.current.cancel(f.old.id);
  f.current.runtime.queryWorkbenchProcessRetirement = async identity => ({ kind: "host_generation_job_empty",
    ...identity, hostOperationId: "fixture-cli-host-operation", stoppedAt: new Date().toISOString() });
  const original = await f.current.refresh(f.old.id);
  assert.equal(original.state, "cancelled");
  assert.equal(original.attempts.old.cancellationEvidence.leaseId, f.old.attempts.old.leaseId);
  await f.current.admission.assertAvailable([shared]);
});

test("startup recovers a missing lease without a lock after the exact Windows Host job is gone", async t => {
  const f = await fixture(t, run => {
    const attempt = run.attempts.old;
    attempt.hostProcessScope = { generation: run.generation };
    delete attempt.leaseId;
  }, {
    beforeRecovery(current) {
      current.runtime.queryWorkbenchHostProcessRetirement = async identity => ({
        ...identity, kind: "host_generation_job_absent", stoppedAt: new Date().toISOString(),
      });
    },
  });
  const result = await f.current.read(f.old.id);
  assert.equal(result.state, "completed_with_errors");
  assert.equal(result.attempts.old.state, "interrupted");
  assert.equal(result.attempts.old.cancellationEvidence.kind, "host_generation_job_absent");
  await f.current.admission.assertAvailable([shared]);
});

test("a different Host generation receipt keeps the original resource fenced", async t => {
  const f = await fixture(t, run => {
    run.attempts.old.hostProcessScope = { generation: run.generation };
    delete run.attempts.old.leaseId;
  }, {
    beforeRecovery(current) {
      current.runtime.queryWorkbenchHostProcessRetirement = async identity => ({
        ...identity, generation: "some-other-generation", kind: "host_generation_job_absent", stoppedAt: new Date().toISOString(),
      });
    },
  });
  assert.equal((await f.current.read(f.old.id)).attempts.old.uncertain, true);
  await assert.rejects(f.current.assertAvailable([shared]), orphan);
});

test("an uncommitted resource reservation clears after restart, while a damaged record keeps the lock", async t => {
  const absentKey = "crashed-before-run-commit";
  const damagedKey = "canonical-run-damaged";
  const emptyKey = "crashed-before-owner-commit";
  const partialKey = "crashed-before-owner-rename";
  const directory = (owner, resource) => path.join(owner.root, "locks",
    createHash("sha256").update(JSON.stringify(resource)).digest("hex"));
  const f = await fixture(t, undefined, {
    async beforeRecovery(current) {
      for (const resource of [absentKey, damagedKey]) {
        const runId = randomUUID();
        await current.atomic(path.join(directory(current, resource), "owner.json"), { runId, resource, machineId: current.runtime.machineId });
        if (resource === damagedKey) await fs.writeFile(current.file(runId), "{malformed");
      }
      await fs.mkdir(directory(current, emptyKey));
      await fs.mkdir(directory(current, partialKey));
      await fs.writeFile(path.join(directory(current, partialKey), `owner.json.${randomUUID()}.tmp`), "{partial");
    },
  });
  await assert.rejects(fs.stat(directory(f.current, absentKey)), { code: "ENOENT" });
  await assert.rejects(fs.stat(directory(f.current, emptyKey)), { code: "ENOENT" });
  await assert.rejects(fs.stat(directory(f.current, partialKey)), { code: "ENOENT" });
  assert.ok((await fs.stat(directory(f.current, damagedKey))).isDirectory());
});

test("a failed canonical recovery write preserves the fence and a subsequent start can retry it", async t => {
  const f = await fixture(t, run => {
    run.state = "cancelling";
    run.cancelRequested = true;
    Object.assign(run.attempts.old, { state: "interrupted", uncertain: true });
  });
  f.current.runtime.queryWorkbenchProcessRetirement = async identity => ({
    ...identity, kind: "host_generation_job_empty", hostOperationId: "fixture", stoppedAt: new Date().toISOString(),
  });
  const atomic = f.current.atomic.bind(f.current);
  let fail = true;
  f.current.atomic = (file, data) => {
    if (fail && file === f.current.file(f.old.id)) {
      fail = false;
      throw Object.assign(new Error("Simulated sharing violation"), { code: "EBUSY" });
    }
    return atomic(file, data);
  };
  await assert.rejects(f.current.assertAvailable([shared]), orphan);
  assert.equal((await f.current.read(f.old.id)).attempts.old.uncertain, true);
  await f.current.assertAvailable([shared]);
  const durable = JSON.parse(await fs.readFile(f.current.file(f.old.id), "utf8"));
  assert.equal(durable.state, "cancelled");
  assert.equal(durable.attempts.old.uncertain, undefined);
});

test("a committed run interrupted before its first dispatch releases its reservation without dispatching", async t => {
  const f = await fixture(t, run => {
    run.state = "running";
    run.attempts.old = { id: run.attempts.old.id, nodeId: "old", state: "pending" };
  }, { recoverLocks: true });
  const recovered = await f.current.read(f.old.id);
  assert.equal(recovered.state, "completed_with_errors");
  assert.equal(recovered.attempts.old.reason, "original_dispatch_not_started");
  assert.deepEqual(await fs.readdir(path.join(f.current.root, "locks")), []);
});
