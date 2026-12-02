import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns } from "./workbenchRuns.mjs";

test("scoped text uses this attempt, persists outputs across reopening and isolates missing external inputs", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-scoped-inputs-"));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const runtime = {stateRoot:root, workbenchRuntimeRoot:root, machineId:"machine", generation:"test",
    workbenchBindings:async () => ({workspaces:{test:{roots:{runtime:root,output:root,materials:root}}}})};
  const projects = new VideoProjects(runtime);
  const project = await projects.createProjectV2({id:randomUUID()});
  let canvas = await projects.readCanvas(project.id,project.defaultCanvasId);
  const model = id => ({id,kind:"agent",config:{apiModelId:"model",textOutput:true,textPrompt:id}});
  const nodes = [model("X"), model("A"), model("B"), model("D")];
  const save = async (nodes) => {
    canvas = await projects.saveCanvas(project.id, canvas.id, {...canvas,workspaceBindingKey:"test",graph:{nodes,edges:[],groups:[]},
      mediaLinks:[{from:"X",to:"A"},{from:"A",to:"B"}]});
  };
  await save(nodes);
  const calls = [];
  const createOwner = () => {
    const owner = new WorkbenchRuns(runtime, projects, {jobs:new Map()}, () => {});
    owner.modelServices = {revision:async () => "v1", generate:async ({input}) => { calls.push(input); return "out("+input+")"; }};
    return owner;
  };
  let owner = createOwner();
  t.after(() => owner.close());
  const run = async nodeIds => {
    const receipt = await owner.start(project.id, canvas.id, {id:randomUUID(),revision:canvas.revision,nodeIds},
      {beforeMutation(){},assert(){},modelServicesAllowed:true});
    await owner.flights.get(receipt.id);
    return owner.read(receipt.id);
  };
  const missing = await run(["A","B","D"]);
  assert.equal(missing.attempts.A.state,"blocked");
  assert.equal(missing.attempts.B.state,"blocked");
  assert.equal(missing.attempts.D.state,"succeeded");
  assert.deepEqual(calls,["D"]);
  await run(["X"]);
  await owner.close();
  owner = createOwner();
  const result = await run(["A","B"]);
  assert.deepEqual(Object.keys(result.attempts).sort(),["A","B"]);
  assert.equal(result.attempts.B.outputText,"out(B\n\nout(A\n\nout(X)))");
  await save(nodes.map(node => node.id === "X" ? {...node,config:{...node.config,text:"edited"}} : node));
  assert.equal((await run(["A"])).attempts.A.outputText,"out(A\n\nedited)");
});
