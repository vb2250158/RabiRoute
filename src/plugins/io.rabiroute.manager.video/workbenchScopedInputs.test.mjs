import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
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
  const originalText = "生成前手写正文";
  const source = model("X");
  const nodes = [source, model("A"), model("B"), model("D")];
  const save = async (nodes) => {
    canvas = await projects.saveCanvas(project.id, canvas.id, {...canvas,workspaceBindingKey:"test",graph:{nodes,edges:[],groups:[]},
      mediaLinks:[{from:"X",to:"A"},{from:"A",to:"B"}]});
  };
  await save(nodes);
  const calls = [];
  const createOwner = () => {
    const owner = new WorkbenchRuns(runtime, projects, {jobs:new Map()}, () => {});
    owner.modelServices = {revision:async () => "v1", generate:async ({input}) => {
      const prompt = input.replaceAll("引用的画布文本：\n", "");
      calls.push(prompt);
      return "out(" + prompt + ")";
    }};
    return owner;
  };
  let owner = createOwner();
  t.after(() => owner.close());
  const run = async (nodeIds, extra = {}) => {
    const receipt = await owner.start(project.id, canvas.id, {id:randomUUID(),revision:canvas.revision,nodeIds,...extra},
      {beforeMutation(){},assert(){},modelServicesAllowed:true});
    await owner.flights.get(receipt.id);
    return owner.read(receipt.id);
  };
  const missing = await run(["A","B","D"]);
  assert.equal(missing.attempts.A.state,"blocked");
  assert.equal(missing.attempts.B.state,"blocked");
  assert.equal(missing.attempts.D.state,"succeeded");
  assert.deepEqual(calls,["D"]);
  source.config.text = originalText;
  await save(nodes);
  const generated = (await run(["X"])).attempts.X;
  const synced = { ...source, config: { ...source.config, text: generated.outputText },
    textPreview: { text: generated.outputText, attemptId: generated.id } };
  await save([synced, ...nodes.slice(1)]);
  await owner.close();
  owner = createOwner();
  const result = await run(["A","B"]);
  assert.deepEqual(Object.keys(result.attempts).sort(),["A","B"]);
  assert.equal(result.attempts.B.outputText,"out(B\n\nout(A\n\nout(X)))");
  const reused = await run(["A"], { upstreamMode: "reuse" });
  assert.deepEqual(Object.keys(reused.attempts), ["A"]);
  assert.equal(reused.attempts.A.outputText, "out(A\n\nout(X))");
  const refreshed = await run(["A"], { upstreamMode: "rerun" });
  assert.equal(refreshed.attempts.X.state, "succeeded");
  assert.equal(refreshed.attempts.X.reusedFromAttemptId, undefined);
  assert.notEqual(refreshed.attempts.X.id, generated.id);
  await save(nodes.map(node => node.id === "X" ? {...node,config:{...node.config,text:"edited"}} : node));
  assert.equal((await run(["A"])).attempts.A.outputText,"out(A\n\nedited)");
  const restored = { ...source, textPreview: { manual: true, text: originalText, attemptId: randomUUID() } };
  await save([restored, ...nodes.slice(1)]);
  assert.equal((await run(["A"])).attempts.A.outputText, `out(A\n\n${originalText})`);
  const manual = await run(["A"], { upstreamMode: "reuse" });
  assert.equal(manual.attempts.X, undefined);
  assert.equal(manual.attempts.A.outputText, `out(A\n\n${originalText})`);
});

test("a single CLI command consumes an upstream local artifact with a parameterized path", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-scoped-cli-"));
  const args = [];
  const runtime = {
    stateRoot:root, workbenchRuntimeRoot:root, machineId:"machine", generation:"test",
    workbenchBindings:async () => ({workspaces:{test:{
      roots:{runtime:root,output:root,materials:root}, tools:{node:{executable:process.execPath}},
    }}}),
    launchWorkbenchProcess(spec, output) {
      args.push(spec.argv);
      const child = spawn(spec.executable, spec.argv, {cwd:spec.cwd, env:spec.env, windowsHide:true});
      child.stdout.on("data", chunk => output("stdout", String(chunk)));
      child.stderr.on("data", chunk => output("stderr", String(chunk)));
      const settled = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", exitCode => resolve({exitCode,terminated:true}));
      });
      return {id:randomUUID(), settled, cancel:async () => {child.kill(); await settled;}};
    },
  };
  const projects = new VideoProjects(runtime);
  const project = await projects.createProjectV2({id:randomUUID()});
  const owner = new WorkbenchRuns(runtime, projects, {jobs:new Map()}, () => {});
  t.after(async () => {
    await owner.close();
    await fs.rm(root, {recursive:true,force:true});
  });
  const base = await projects.readCanvas(project.id, project.defaultCanvasId);
  const sourcePattern = "上游 ${date}.txt";
  const sourcePath = "上游 2026-12-06.txt";
  const receiptPath = "本地 消费回执.txt";
  const writer = {
    id:"write", kind:"command",
    config:{toolKey:"node",argv:["-e","require('node:fs').writeFileSync(process.argv[1], 'verified source')",`{root:output}/${sourcePattern}`]},
    requirements:[{key:"report",root:"output",path:sourcePattern,freshness:"produced",required:true}],
  };
  const consumer = {
    id:"read", kind:"command",
    config:{toolKey:"node",argv:["-e","require('node:fs').copyFileSync(process.argv[1],process.argv[2])","{input:report_file}",`{root:output}/${receiptPath}`]},
    inputs:[{producerNodeId:writer.id,artifactKey:"report",parameter:"report_file"}],
    requirements:[{key:"receipt",root:"output",path:receiptPath,freshness:"produced",required:true}],
  };
  const saved = await projects.saveCanvas(project.id, base.id, {
    ...base,workspaceBindingKey:"test",variables:[{name:"date",type:"date",value:"2026-12-06"}],
    graph:{nodes:[writer, consumer], edges:[], groups:[]},
  });
  async function run(nodeIds) {
    const receipt = await owner.start(project.id, saved.id, {id:randomUUID(),revision:saved.revision,nodeIds});
    await owner.flights.get(receipt.id);
    return owner.read(receipt.id);
  }

  const upstream = await run(["write"]);
  assert.equal(upstream.attempts.write.state, "succeeded");
  assert.equal(args[0].at(-1), `${root}/${sourcePath}`);
  const downstream = await run(["read"]);
  assert.deepEqual(Object.keys(downstream.attempts), ["read"]);
  assert.equal(downstream.attempts.read.state, "succeeded");
  assert.equal(args[1].at(-2), await fs.realpath(path.join(root, sourcePath)));
  assert.equal(await fs.readFile(path.join(root, receiptPath), "utf8"), "verified source");
  assert.equal(downstream.attempts.read.artifacts[0]?.path, receiptPath);
});
