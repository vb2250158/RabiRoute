import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns } from "./workbenchRuns.mjs";

const edition = "2099-11-17";
const agent = (id, refs) => ({ id, title: id, kind: "agent", config: {
  importedNodeId: id, agentBindingKey: id, textPrompt: `Fixture role: ${id}`,
  ...(refs && { independentFromNodeIds: refs }),
} });
const roleBinding = threadId => ({ target: { agentAdapter: "codex", threadId },
  source: { sourceAgentType: "fixture", sourceThreadId: "fixture-source" } });
const roles = () => [agent("writer"), agent("review-a", ["writer"]), agent("review-b", ["writer", "review-a"])];

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-independent-reviewers-"));
  const agents = Object.fromEntries(roles().map(({ id }) => [id, roleBinding(`fixture-${id}`)]));
  const sends = [];
  const accepted = new Map();
  const runtime = {
    stateRoot: root, workbenchRuntimeRoot: path.join(root, "runtime"),
    machineId: "fixture-machine", generation: "fixture-generation",
    workbenchBindings: async () => ({ workspaces: { fixture: { roots: { runtime: root, output: root, materials: root }, agents } } }),
    agentTasks: {
      send: async request => {
        sends.push(request);
        accepted.set(request.deliveryId, request);
        return { statusCode: 200, data: { status: "delivered" } };
      },
      inspect: async id => {
        const request = accepted.get(id);
        if (!request) return { state: "unknown" };
        return { state: "committed", request: { id: `request-${id}`, status: "responded",
          response: { by: { threadId: request.threadId, agentAdapter: request.agentAdapter }, result: '{"status":"succeeded"}' } } };
      },
    },
  };
  const projects = new VideoProjects(runtime);
  const project = await projects.createProjectV2({ id: randomUUID() });
  const templateId = project.defaultCanvasId;
  const owner = new WorkbenchRuns(runtime, projects, { jobs: new Map() }, () => {});
  t.after(async () => {
    await owner.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const save = async (nodes = roles(), edges = []) => {
    const canvas = await projects.readCanvas(project.id, templateId);
    return projects.saveCanvas(project.id, templateId, { ...canvas, workspaceBindingKey: "fixture", graph: { nodes, edges, groups: [] } });
  };
  return { agents, sends, owner, projects, project, templateId, save, runtime };
}

const conflict = error => error.status === 409 && /独立核验/.test(error.message);

test("invalid multi-role declarations cannot be saved on an otherwise valid graph", async t => {
  const f = await fixture(t);
  for (const scenario of [null, "writer", [], ["missing"], ["review-a"], ["writer", "writer"], ["non-agent"], { both: true }]) {
    const nodes = roles();
    nodes[1].config.independentFromNodeIds = scenario;
    if (scenario?.both) nodes[1].config = { ...nodes[1].config, independentFromNodeId: "writer", independentFromNodeIds: ["writer"] };
    nodes.push({ id: "non-agent", kind: "human", config: {} });
    await assert.rejects(f.save(nodes), error => error.status === 400 && /独立核验/.test(error.message));
  }
});

test("a copied template remaps each identity reference and dispatches only the selected independent reviewer", async t => {
  const f = await fixture(t);
  await f.save();
  const body = { id: randomUUID(), date: edition, untilSourceNodeId: "review-b" };
  const { run } = await f.owner.trigger(f.project.id, f.templateId, body);
  const byRole = Object.fromEntries(run.snapshot.graph.nodes.map(node => [node.config.importedNodeId, node]));
  assert.notEqual(byRole.writer.id, "writer");
  assert.deepEqual(byRole["review-b"].config.independentFromNodeIds, [byRole.writer.id, byRole["review-a"].id]);
  assert.deepEqual(run.selected, [byRole["review-b"].id]);
  await f.owner.flights.get(run.id);
  const completed = await f.owner.read(run.id);
  assert.equal(completed.attempts[byRole["review-b"].id].state, "succeeded");
  assert.deepEqual(f.sends.map(request => [request.agentAdapter, request.threadId, request.responsePolicy]),
    [["codex", "fixture-review-b", "required"]]);
  f.agents["review-b"].target = f.agents.writer.target;
  const recalled = await f.owner.trigger(f.project.id, f.templateId, body);
  assert.equal(recalled.run.id, run.id);
  assert.equal(recalled.run.attempts[byRole["review-b"].id].state, "succeeded");
  assert.equal(f.sends.length, 1);
});

test("direct admission rejects each reviewer colliding with the writer or a non-native role", async t => {
  const f = await fixture(t);
  const direct = async (nodes, reviewer) => {
    const saved = await f.save(nodes);
    const id = randomUUID();
    await assert.rejects(f.owner.start(f.project.id, f.templateId, { id, revision: saved.revision, nodeId: reviewer }), conflict);
    await assert.rejects(f.owner.read(id), { status: 404 });
    assert.deepEqual(f.sends, []);
  };
  for (const reviewer of ["review-a", "review-b"]) {
    const target = f.agents[reviewer].target;
    f.agents[reviewer].target = { ...f.agents.writer.target, agentTargetId: "different-supplied-id" };
    await direct(roles(), reviewer);
    f.agents[reviewer].target = target;
  }
  const cliWriter = roles();
  cliWriter[0].config.cli = { provider: "codex" };
  await direct(cliWriter, "review-b");
  const apiWriter = roles();
  delete apiWriter[0].config.agentBindingKey;
  Object.assign(apiWriter[0].config, { apiModelId: "fixture-model", textOutput: true });
  await direct(apiWriter, "review-b");
  const disabledWriter = roles();
  disabledWriter[0].enabled = false;
  await direct(disabledWriter, "review-a");

  // An independent selection remains actionable despite other disabled/conflicting roles.
  f.agents["review-b"].target = f.agents.writer.target;
  const saved = await f.save([...disabledWriter, { id: "unrelated", kind: "human", config: {} }]);
  const run = await f.owner.start(f.project.id, f.templateId, { id: randomUUID(), revision: saved.revision, nodeId: "unrelated" });
  assert.deepEqual(run.selected, ["unrelated"]);
  assert.deepEqual(f.sends, []);
});

test("the final start refuses a binding collision that appeared after trigger preview", async t => {
  const f = await fixture(t);
  await f.save();
  const initial = f.runtime.workbenchBindings;
  let reads = 0;
  f.runtime.workbenchBindings = async () => {
    const bindings = structuredClone(await initial());
    if (++reads > 1) bindings.workspaces.fixture.agents["review-b"].target = bindings.workspaces.fixture.agents.writer.target;
    return bindings;
  };
  const body = { id: randomUUID(), date: edition, untilSourceNodeId: "review-b" };
  await assert.rejects(f.owner.trigger(f.project.id, f.templateId, body), conflict);
  const { trigger, run } = await f.owner.readTrigger(f.project.id, f.templateId, body.id);
  assert.equal(trigger.phase, "prepared");
  assert.equal(run, undefined);
  assert.deepEqual((await f.owner.list(f.project.id, trigger.canvasId)).runs, []);
  assert.deepEqual(f.sends, []);
});

test("legacy single-role declarations retain their original node-level failure", async t => {
  const f = await fixture(t);
  const review = agent("review-a");
  review.config.independentFromNodeId = "writer";
  f.agents["review-a"].target = f.agents.writer.target;
  await f.save([agent("writer"), review]);
  const { run } = await f.owner.trigger(f.project.id, f.templateId, { id: randomUUID(), date: edition, untilSourceNodeId: "review-a" });
  await f.owner.flights.get(run.id);
  const completed = await f.owner.read(run.id);
  const [attempt] = Object.values(completed.attempts);
  assert.equal(attempt.state, "failed");
  assert.equal(attempt.reason, "independent_reviewer_required");
  assert.deepEqual(f.sends, []);
});

test("a trigger with reviewers assigned to the same native session leaves no preparation or dispatch", async t => {
  const f = await fixture(t);
  const original = f.agents["review-b"].target;
  f.agents["review-b"].target = { ...f.agents["review-a"].target, cwd: "different-workspace-label" };
  await f.save();
  const assertNoPreparation = async () => {
    const body = { id: randomUUID(), date: edition, untilSourceNodeId: "review-b" };
    await assert.rejects(f.owner.trigger(f.project.id, f.templateId, body), conflict);
    await assert.rejects(f.owner.readTrigger(f.project.id, f.templateId, body.id), { status: 404 });
    assert.deepEqual((await f.projects.listCanvases(f.project.id)).canvases.map(canvas => canvas.id), [f.templateId]);
    assert.deepEqual(f.sends, []);
  };
  await assertNoPreparation();
  f.agents["review-b"].target = original;
  delete f.runtime.agentTasks;
  await assertNoPreparation();
});
