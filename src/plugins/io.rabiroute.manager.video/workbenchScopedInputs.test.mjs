import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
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

test("project resources retain separate paths and feed a command launched in the project folder", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-project-resource-"));
  const runtime = {
    stateRoot: root, workbenchRuntimeRoot: root, machineId: "test", generation: "test",
    workbenchBindings: async () => ({ workspaces: { test: {
      roots: { runtime: root, output: root, materials: root }, tools: { node: { executable: process.execPath } },
    } } }),
    launchWorkbenchProcess(spec, output) {
      const child = spawn(spec.executable, spec.argv, { cwd: spec.cwd, env: spec.env, windowsHide: true });
      child.stdout.on("data", chunk => output("stdout", String(chunk)));
      child.stderr.on("data", chunk => output("stderr", String(chunk)));
      const settled = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", exitCode => resolve({ exitCode, terminated: true }));
      });
      return { id: randomUUID(), settled, cancel: async () => { child.kill(); await settled; } };
    },
  };
  const projects = new VideoProjects(runtime);
  const owner = new WorkbenchRuns(runtime, projects, { jobs: new Map() }, () => {});
  t.after(async () => { await owner.close(); await fs.rm(root, { recursive: true, force: true }); });
  const project = await projects.createProjectV2({ id: randomUUID() });
  const directory = projects.projectDirectory(project.id);
  const files = ["materials/中文 A.txt", "materials/B.txt"];
  await fs.mkdir(path.join(directory, "materials"));
  await fs.writeFile(path.join(directory, files[0]), "A");
  await fs.writeFile(path.join(directory, files[1]), "B");
  assert.deepEqual((await projects.listProjectResources(project.id, "materials")).entries.map(row => row.path).sort(), [...files].sort());
  await assert.rejects(projects.listProjectResources(project.id, "../"), { status: 400 });
  const canvas = await projects.readCanvas(project.id, project.defaultCanvasId);
  const source = { id: "resources", kind: "resource", config: { paths: files } };
  const target = { id: "cli", kind: "command",
    inputs: files.map((file, index) => ({ producerNodeId: source.id, artifactKey: file, parameter: `file${index}` })),
    config: { toolKey: "node", argv: ["-e", "const fs = require('node:fs'); const [a,b,out] = process.argv.slice(1); fs.writeFileSync(out,[process.cwd(),fs.readFileSync(a,'utf8'),fs.readFileSync(b,'utf8')].join('|'));",
      "{input:file0}", "{input:file1}", "{root:output}/receipt.txt"] },
    requirements: [{ key: "receipt", path: "receipt.txt", root: "output", freshness: "produced" }] };
  let saved = await projects.saveCanvas(project.id, canvas.id, { ...canvas, graph: { nodes: [source], edges: [], groups: [] } });
  async function run(nodeId, upstreamMode) {
    const record = await owner.start(project.id, saved.id, { id: randomUUID(), revision: saved.revision, nodeId, upstreamMode });
    await owner.flights.get(record.id);
    return owner.read(record.id);
  }
  const imported = await run(source.id);
  assert.equal(imported.state, "succeeded", imported.attempts.resources.reason);
  assert.deepEqual(imported.attempts.resources.artifacts.map(row => row.path), files);
  saved = await projects.saveCanvas(project.id, canvas.id, { ...saved, workspaceBindingKey: "test", graph: { nodes: [source, target], edges: [], groups: [] } });
  const consumed = await run(target.id, "rerun");
  assert.equal(consumed.state, "succeeded", consumed.attempts.cli.reason);
  const [cwd, ...contents] = (await fs.readFile(path.join(root, "receipt.txt"), "utf8")).split("|");
  assert.equal(await fs.realpath(cwd), await fs.realpath(directory));
  assert.deepEqual(contents, ["A", "B"]);

  function upload(name, folder, content) {
    const request = Object.assign(Readable.from([Buffer.from(content)]), { headers: {} });
    return projects.uploadProjectResource(project.id, name, folder, request, undefined, new AbortController().signal);
  }
  const first = await upload("新增.txt", "materials", "project attachment");
  const second = await upload("新增.txt", "materials", "preserve original");
  assert.equal(first.path, "materials/新增.txt");
  assert.equal(second.path, "materials/新增 (2).txt");
  await assert.rejects(upload("escape.txt", "../", "outside project"), { status: 400 });
  assert.equal(await fs.readFile(path.join(directory, first.path), "utf8"), "project attachment");
  let modelInput = "";
  owner.modelServices = {
    revision: async () => "fixture-revision",
    generate: async ({ input }) => { modelInput = input; return "verified attachment"; },
  };
  const writer = { id: "writer", kind: "agent", config: { apiModelId: "fixture-model", textOutput: true, textPrompt: "Read attachment.",
    attachments: [{ key: "upload", name: first.name, kind: "text", projectPath: first.path }] } };
  saved = await projects.saveCanvas(project.id, canvas.id, { ...saved, workspaceBindingKey: "", graph: { nodes: [writer], edges: [], groups: [] } });
  const access = { modelServicesAllowed: true, assert() {}, beforeMutation() {} };
  const record = await owner.start(project.id, saved.id, { id: randomUUID(), revision: saved.revision, nodeId: writer.id }, access);
  await owner.flights.get(record.id);
  assert.equal((await owner.read(record.id)).state, "succeeded");
  assert.match(modelInput, /新增\.txt\nproject attachment/);
});
