import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns } from "./workbenchRuns.mjs";

const date = "2099-11-17";
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function stableId(value) {
  // Persisted IDs from the original trigger contract; independent of the implementation under test.
  const hex = hash(value).slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}
const condition = status => error => error.status === status;
const node = (id, importedNodeId = id) => ({id, kind: "human", config: {importedNodeId}});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-trigger-"));
  const runtime = {stateRoot: root, workbenchRuntimeRoot: path.join(root, "runtime"),
    machineId: "test-machine", generation: "test-generation", workbenchBindings: async () => ({
      workspaces: {test: {roots: {runtime: root, output: root, materials: root}}},
    })};
  const projects = new VideoProjects(runtime);
  const project = await projects.createProjectV2({id: randomUUID()});
  const templateId = project.defaultCanvasId;
  const canvasId = stableId({projectId: project.id, templateId, date});
  const owner = new WorkbenchRuns(runtime, projects, {jobs: new Map()}, () => {});
  t.after(async () => {
    await owner.close();
    await fs.rm(root, {recursive: true, force: true});
  });
  const trigger = body => owner.trigger(project.id, templateId, body);
  const readTrigger = body => owner.readTrigger(project.id, templateId, body.id);
  async function saveNodes(id, nodes) {
    const canvas = await projects.readCanvas(project.id, id);
    return projects.saveCanvas(project.id, id, {...canvas, workspaceBindingKey: "test", graph: {nodes, edges: [], groups: []}});
  }
  const readEdition = () => projects.readCanvas(project.id, canvasId);
  const triggerFile = body => path.join(owner.root, "triggers", `${body.id}.json`);
  const prepared = body => ({id: body.id, intent: hash({projectId: project.id, templateId, body}),
    projectId: project.id, templateId, canvasId, date, phase: "prepared"});
  const newTrigger = untilSourceNodeId => ({id: randomUUID(), date, untilSourceNodeId});
  return {owner, projects, project, templateId, canvasId, trigger, readTrigger, saveNodes,
    readEdition, triggerFile, prepared, newTrigger};
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

for (const scenario of [
  {name: "missing", nodes: [node("unrelated")], boundary: "end"},
  {name: "ambiguous", nodes: [node("left", "end"), node("right", "end")], boundary: "end"},
  {name: "empty", nodes: [node("end")], boundary: ""},
  {name: "invalid type", nodes: [node("end")], boundary: false},
]) test(`rejecting a ${scenario.name} boundary leaves no trigger, copy or run`, async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, scenario.nodes);
  const body = f.newTrigger(scenario.boundary);
  await assert.rejects(f.trigger(body), condition(400));
  await assert.rejects(f.readTrigger(body), condition(404));
  await assert.rejects(f.readEdition(), condition(404));
  await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
});

test("an existing dated canvas, not the latest template, determines both missing and valid boundaries", async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, [node("only-in-edition")]);
  await f.projects.copyCanvas(f.project.id, {id: f.canvasId, requestId: f.canvasId, sourceCanvasId: f.templateId});
  await f.saveNodes(f.templateId, [node("only-in-template")]);
  const before = await f.readEdition();
  const rejected = f.newTrigger("only-in-template");
  await assert.rejects(f.trigger(rejected), condition(400));
  await assert.rejects(f.readTrigger(rejected), condition(404));
  assert.deepEqual(await f.readEdition(), before);
  const accepted = await f.trigger(f.newTrigger("only-in-edition"));
  assert.equal(accepted.run.canvasId, f.canvasId);
  assert.deepEqual(accepted.run.selected, [before.graph.nodes[0].id]);
  assert.equal(accepted.run.snapshot.variables.find(row => row.name === "date").value, date);
});

test("the original prepared receipt remains unchanged when its edition boundary is invalid", async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, [node("end")]);
  await f.projects.copyCanvas(f.project.id, {id: f.canvasId, requestId: f.canvasId, sourceCanvasId: f.templateId});
  await f.saveNodes(f.canvasId, [node("revised")]);
  const body = f.newTrigger("end");
  const record = f.prepared(body);
  await f.owner.atomic(f.triggerFile(body), record);
  const before = await f.readEdition();
  await assert.rejects(f.trigger(body), condition(400));
  assert.deepEqual(await f.readTrigger(body), {trigger: record});
  assert.deepEqual(await f.readEdition(), before);
  await assert.rejects(f.trigger({...body, untilSourceNodeId: "revised"}), condition(409));
});

for (const variables of [undefined, {cutoff: "2099-11-17T08:00:00+08:00"}]) {
  test(`a prepared receipt ${variables ? "with" : "without"} overrides recovers its durable run after a canvas edit`, async t => {
    const f = await fixture(t);
    const template = await f.saveNodes(f.templateId, [node("end")]);
    const body = f.newTrigger("end");
    if (variables) {
      body.variables = variables;
      await f.projects.saveCanvas(f.project.id, f.templateId, {...template, variables: [
        {name: "cutoff", type: "string", value: ""},
      ]});
    }
    const originalAtomic = f.owner.atomic.bind(f.owner);
    f.owner.atomic = async (file, value) => {
      if (file === f.triggerFile(body) && value.phase === "accepted") throw new Error("fixture receipt commit failed");
      return originalAtomic(file, value);
    };
    await assert.rejects(f.trigger(body), /fixture receipt commit failed/);
    const runId = stableId({triggerId: body.id});
    await f.owner.flights.get(runId);
    const original = await f.owner.read(runId);
    assert.deepEqual(await f.readTrigger(body), {trigger: f.prepared(body)});
    if (variables) {
      assert.equal(original.snapshot.variables.find(row => row.name === "cutoff").value, variables.cutoff);
      await assert.rejects(f.trigger({...body, variables: {cutoff: "changed"}}), condition(409));
    }
    await f.saveNodes(f.canvasId, [node("unrelated-edit")]);
    f.owner.atomic = originalAtomic;
    f.owner.start = () => assert.fail("recovery must not start a second run");
    const recovered = await f.trigger(body);
    assert.equal(recovered.trigger.phase, "accepted");
    assert.deepEqual(recovered.run, original);
    assert.deepEqual(await f.trigger(body), recovered);
  });
}

test("different trigger IDs for one date initialize one exact canvas before run admission", async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, [node("end")]);
  const bodies = [f.newTrigger("end"), f.newTrigger("end")];
  const copyCanvas = f.projects.copyCanvas.bind(f.projects);
  let copies = 0;
  f.projects.copyCanvas = (...args) => { copies++; return copyCanvas(...args); };
  const firstPair = await Promise.allSettled(bodies.map(f.trigger));
  const accepted = firstPair.filter(result => result.status === "fulfilled");
  const refused = firstPair.filter(result => result.status === "rejected");
  assert.equal(copies, 1);
  assert.equal(accepted.length, 1);
  assert.equal(refused.length, 1);
  assert.equal(refused[0].reason.status, 409);
  assert.match(refused[0].reason.message, /仍被原运行占用/);
  const edition = await f.readEdition();
  assert.equal(edition.revision, 1);
  assert.deepEqual(edition.variables, [{name: "date", type: "date", value: date}]);
  const waiting = accepted[0].value;
  await f.owner.flights.get(waiting.run.id);
  const rejectedBody = bodies.find(body => body.id !== waiting.trigger.id);
  assert.equal((await f.readTrigger(rejectedBody)).trigger.phase, "prepared");
  const other = await f.trigger({...f.newTrigger("end"), date: "2099-11-18"});
  assert.notEqual(other.trigger.canvasId, edition.id);
});

test("the template save cannot overtake validation and cloning of a new edition", {timeout: 5_000}, async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, [node("end")]);
  const entered = deferred(), release = deferred();
  const copyCanvas = f.projects.copyCanvas.bind(f.projects);
  f.projects.copyCanvas = async (...args) => {
    entered.resolve();
    await release.promise;
    return copyCanvas(...args);
  };
  const trigger = f.trigger(f.newTrigger("end"));
  await entered.promise;
  const save = f.saveNodes(f.templateId, [node("late-edit")]);
  try {
    const template = await f.projects.readCanvas(f.project.id, f.templateId);
    assert.equal(template.graph.nodes[0].id, "end");
  } finally {
    release.resolve();
    await Promise.allSettled([trigger, save]);
  }
  const accepted = await trigger;
  assert.equal((await save).graph.nodes[0].id, "late-edit");
  const edition = await f.readEdition();
  assert.equal(edition.graph.nodes[0].config.importedNodeId, "end");
  assert.deepEqual(accepted.run.selected, [edition.graph.nodes[0].id]);
});

test("the deterministic edition ID cannot claim a canvas copied under a different request", async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, [node("end")]);
  await f.projects.copyCanvas(f.project.id, {id: f.canvasId, requestId: randomUUID(), sourceCanvasId: f.templateId});
  const before = await f.readEdition();
  const body = f.newTrigger("end");
  await assert.rejects(f.trigger(body), condition(409));
  await assert.rejects(f.readTrigger(body), condition(404));
  assert.deepEqual(await f.readEdition(), before);
});

test("a durable run with the derived ID is not a receipt for a new trigger", async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, [node("end")]);
  const copy = await f.projects.copyCanvas(f.project.id, {id: f.canvasId, requestId: f.canvasId, sourceCanvasId: f.templateId});
  const edition = await f.projects.saveCanvas(f.project.id, f.canvasId, {
    ...copy, variables: [{name: "date", type: "date", value: date}],
  });
  const body = f.newTrigger("end");
  const run = await f.owner.start(f.project.id, f.canvasId, {
    id: stableId({triggerId: body.id}), revision: edition.revision, untilNodeId: edition.graph.nodes[0].id,
  });
  await f.owner.flights.get(run.id);
  const before = await f.owner.read(run.id);
  await assert.rejects(f.trigger(body), condition(409));
  await assert.rejects(f.readTrigger(body), condition(404));
  assert.deepEqual(await f.owner.read(run.id), before);
});

test('datetime overrides preserve the offset in a run without changing the template or the authoritative date', async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node('end')]);
  const field = {name: 'startAt', type: 'datetime', utcOffset: '+08:00', value: ''};
  await f.projects.saveCanvas(f.project.id, f.templateId, {...template, variables: [field]});
  const body = {...f.newTrigger('end'), variables: {startAt: '2099-11-16T23:58:05+08:00'}};
  const reply = await f.trigger(body);
  await f.owner.flights.get(reply.run.id);
  const expected = {name: 'date', type: 'date', value: date};
  assert.deepEqual((await f.readTrigger(body)).run.snapshot.variables, [{...field, value: body.variables.startAt}, expected]);
  assert.deepEqual((await f.readEdition()).variables, [field, expected]);
  assert.deepEqual((await f.projects.readCanvas(f.project.id, f.templateId)).variables, [field]);
});

test("trigger overrides freeze into the run without changing template or edition defaults", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  const defaults = [{name: "windowStart", type: "string", value: ""},
    {name: "limit", type: "number", value: 20}, {name: "enabled", type: "boolean", value: true}];
  await f.projects.saveCanvas(f.project.id, f.templateId, {...template, variables: defaults});
  const saved = await f.projects.readCanvas(f.project.id, f.templateId);
  const body = {...f.newTrigger("end"), variables: {windowStart: "2099-11-16T12:00:00+08:00", limit: "3", enabled: false}};
  const reply = await f.trigger(body);
  await f.owner.flights.get(reply.run.id);
  const receipt = await f.readTrigger(body);
  assert.deepEqual(receipt.run.snapshot.variables, [
    {name: "windowStart", type: "string", value: body.variables.windowStart},
    {name: "limit", type: "number", value: 3}, {name: "enabled", type: "boolean", value: false},
    {name: "date", type: "date", value: date},
  ]);
  assert.deepEqual(await f.projects.readCanvas(f.project.id, f.templateId), saved);
  assert.deepEqual((await f.readEdition()).variables, [...defaults, {name: "date", type: "date", value: date}]);
  assert.deepEqual(await f.trigger(body), receipt);
  await assert.rejects(f.trigger({...body, variables: {...body.variables, limit: 4}}), condition(409));
});

test("trigger variables cannot override the authoritative date, even with the same value", async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, [node("end")]);
  for (const value of [date, "2099-11-18"]) {
    const body = {...f.newTrigger("end"), variables: {date: value}};
    await assert.rejects(f.trigger(body), error => error.status === 400 && /date/.test(error.message));
    await assert.rejects(f.readTrigger(body), condition(404));
    await assert.rejects(f.readEdition(), condition(404));
    await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
  }
});

test("trigger preflight rejects invalid or undeclared variable maps without preparing an edition", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  await f.projects.saveCanvas(f.project.id, f.templateId, {...template, variables: [
    {name: "windowStart", type: "string", value: ""},
  ]});
  for (const variables of [null, [], "windowStart", {windowStart: ["2020-01-01"]},
    {windowStart: {stamp: "2020-01-01"}}, {windowStart: null}, {windowStart: Infinity},
    {"window-start": "bad"}, {other: "undeclared"}]) {
    const body = {...f.newTrigger("end"), variables};
    await assert.rejects(f.trigger(body), condition(400));
    await assert.rejects(f.readTrigger(body), condition(404));
    await assert.rejects(f.readEdition(), condition(404));
    await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
  }
});

test("a stale source revision refuses before creating a trigger, edition, or run", async t => {
  const f = await fixture(t);
  const first = await f.saveNodes(f.templateId, [node("end")]);
  await f.saveNodes(f.templateId, [node("end"), node("new-node")]);
  const body = {...f.newTrigger("end"), expectedSourceRevision: first.revision};
  await assert.rejects(f.trigger(body), condition(409));
  await assert.rejects(f.readTrigger(body), condition(404));
  await assert.rejects(f.readEdition(), condition(404));
  await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
});

test("pinning a source revision does not adopt an existing dated canvas", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  await f.projects.copyCanvas(f.project.id, {id: f.canvasId, requestId: f.canvasId, sourceCanvasId: f.templateId});
  const edition = await f.readEdition();
  const body = {...f.newTrigger("end"), expectedSourceRevision: template.revision};
  await assert.rejects(f.trigger(body), condition(409));
  await assert.rejects(f.readTrigger(body), condition(404));
  await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
  assert.deepEqual(await f.readEdition(), edition);
});

test("a matching source revision is recorded and the original accepted receipt survives later edits", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end"), node("out-of-scope")]);
  const body = {...f.newTrigger("end"), expectedSourceRevision: template.revision};
  const accepted = await f.trigger(body);
  await f.owner.flights.get(accepted.run.id);
  const original = await f.readTrigger(body);
  assert.equal(original.trigger.sourceRevision, template.revision);
  const selected = original.run.snapshot.graph.nodes.filter(n => original.run.selected.includes(n.id));
  assert.deepEqual(selected.map(n => n.config.importedNodeId), ["end"]);
  await f.saveNodes(f.templateId, [node("source-edited")]);
  await f.saveNodes(f.canvasId, [node("edition-edited")]);
  assert.deepEqual(await f.trigger(body), original);
  await assert.rejects(f.trigger({...body, expectedSourceRevision: template.revision + 1}), condition(409));
});

test("a pinned trigger reconciles the same durable run after its receipt is lost and both canvases are edited", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  const body = {...f.newTrigger("end"), expectedSourceRevision: template.revision};
  const atomic = f.owner.atomic.bind(f.owner);
  f.owner.atomic = async (file, value) => {
    if (file === f.triggerFile(body) && value.phase === "accepted") throw new Error("fixture receipt write failed");
    return atomic(file, value);
  };
  await assert.rejects(f.trigger(body), /fixture receipt write failed/);
  const runId = stableId({triggerId: body.id});
  await f.owner.flights.get(runId);
  const original = await f.owner.read(runId);
  const before = await f.readTrigger(body);
  assert.equal(before.trigger.phase, "prepared");
  assert.equal(before.trigger.sourceRevision, template.revision);
  await f.saveNodes(f.templateId, [node("source-edited")]);
  await f.saveNodes(f.canvasId, [node("edition-edited")]);
  f.owner.atomic = atomic;
  f.owner.start = () => assert.fail("reconciliation must not call start or preflight");
  const recovered = await f.trigger(body);
  assert.equal(recovered.trigger.phase, "accepted");
  assert.deepEqual(recovered.run, original);
  assert.deepEqual(await f.trigger(body), recovered);
});

test("a pinned prepared operation with no original run never retries copy, even when the edition is absent", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  const body = {...f.newTrigger("end"), expectedSourceRevision: template.revision};
  const copy = f.projects.copyCanvas.bind(f.projects);
  f.projects.copyCanvas = () => { throw new Error("fixture interrupted on copy entry"); };
  await assert.rejects(f.trigger(body), /fixture interrupted on copy entry/);
  f.projects.copyCanvas = copy;
  const prepared = await f.readTrigger(body);
  assert.equal(prepared.trigger.phase, "prepared");
  await assert.rejects(f.trigger(body), condition(409));
  assert.deepEqual(await f.readTrigger(body), prepared);
  await assert.rejects(f.readEdition(), condition(404));
  await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
});

test("a same-ID direct run is not the missing original run of a pinned trigger", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  const body = {...f.newTrigger("end"), expectedSourceRevision: template.revision};
  const start = f.owner.start.bind(f.owner);
  let calls = 0;
  f.owner.start = (...args) => {
    if (++calls === 2) throw new Error("fixture interrupted before trigger start");
    return start(...args);
  };
  await assert.rejects(f.trigger(body), /fixture interrupted before trigger start/);
  f.owner.start = start;
  const edition = await f.readEdition();
  const runId = stableId({triggerId: body.id});
  await f.owner.start(f.project.id, f.canvasId, {id: runId, revision: edition.revision, untilNodeId: edition.graph.nodes[0].id});
  await f.owner.flights.get(runId);
  const original = await f.owner.read(runId);
  const prepared = await f.readTrigger(body);
  assert.match(prepared.trigger.startIntent, /^[0-9a-f]{64}$/);
  await assert.rejects(f.trigger(body), condition(409));
  assert.deepEqual(await f.readTrigger(body), prepared);
  assert.deepEqual(await f.owner.read(runId), original);
});

test("source revision validation rejects invalid values and accepts the initial revision zero", async t => {
  const f = await fixture(t);
  for (const expectedSourceRevision of [null, "0", false, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    const body = {...f.newTrigger(undefined), expectedSourceRevision};
    await assert.rejects(f.trigger(body), error => error.status === 400 && /expectedSourceRevision/.test(error.message));
    await assert.rejects(f.readTrigger(body), condition(404));
    await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
  }
  await assert.rejects(f.readEdition(), condition(404));
  await f.saveNodes(f.templateId, [node("end")]);
  const zeroCanvas = await f.projects.copyCanvas(f.project.id, {id: randomUUID(), requestId: randomUUID(), sourceCanvasId: f.templateId});
  const body = {...f.newTrigger("end"), expectedSourceRevision: 0};
  const reply = await f.owner.trigger(f.project.id, zeroCanvas.id, body);
  assert.equal(reply.trigger.sourceRevision, 0);
});

test("a damaged pinned prepared record cannot authorize a new clone or run", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  const body = {...f.newTrigger("end"), expectedSourceRevision: template.revision};
  for (const extra of [{}, {sourceRevision: template.revision + 1}, {sourceRevision: template.revision, startIntent: false}]) {
    const prepared = {...f.prepared(body), ...extra};
    await f.owner.atomic(f.triggerFile(body), prepared);
    await assert.rejects(f.trigger(body), error => error.status === 409 && /身份/.test(error.message));
    assert.deepEqual(await f.readTrigger(body), {trigger: prepared});
    await assert.rejects(f.readEdition(), condition(404));
    await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
  }
});

test("a concurrent ordinary copy cannot take the place of the fresh pinned copy", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  const body = {...f.newTrigger("end"), expectedSourceRevision: template.revision};
  const copy = f.projects.copyCanvas.bind(f.projects);
  let competingCopy;
  f.projects.copyCanvas = async (...args) => {
    competingCopy = await copy(f.project.id, {id: f.canvasId, requestId: f.canvasId, sourceCanvasId: f.templateId});
    return copy(...args);
  };
  await assert.rejects(f.trigger(body), condition(409));
  assert.equal((await f.readEdition()).revision, competingCopy.revision);
  assert.deepEqual((await f.readEdition()).graph, competingCopy.graph);
  const original = await f.readTrigger(body);
  assert.equal(original.trigger.phase, "prepared");
  await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
  f.projects.copyCanvas = copy;
  await assert.rejects(f.trigger(body), condition(409));
  assert.deepEqual(await f.readTrigger(body), original);
});

test("a pinned trigger will not run an edition edited after the copy", async t => {
  const f = await fixture(t);
  const template = await f.saveNodes(f.templateId, [node("end")]);
  const body = {...f.newTrigger("end"), expectedSourceRevision: template.revision};
  const copy = f.projects.copyCanvas.bind(f.projects);
  let edited;
  f.projects.copyCanvas = async (...args) => {
    const fresh = await copy(...args);
    edited = await f.saveNodes(f.canvasId, [node("end"), node("not-in-source")]);
    return fresh;
  };
  await assert.rejects(f.trigger(body), condition(409));
  assert.equal((await f.readEdition()).revision, edited.revision);
  assert.equal((await f.readTrigger(body)).trigger.phase, "prepared");
  await assert.rejects(f.owner.read(stableId({triggerId: body.id})), condition(404));
});

test("an accepted trigger reads the original run even when its current canvas no longer has the boundary", async t => {
  const f = await fixture(t);
  await f.saveNodes(f.templateId, [node("end")]);
  const body = f.newTrigger("end");
  const accepted = await f.trigger(body);
  await f.owner.flights.get(accepted.run.id);
  const original = await f.readTrigger(body);
  await f.saveNodes(f.canvasId, [node("edited")]);
  assert.deepEqual(await f.trigger(body), original);
  await assert.rejects(f.trigger({...body, untilSourceNodeId: "edited"}), condition(409));
});
