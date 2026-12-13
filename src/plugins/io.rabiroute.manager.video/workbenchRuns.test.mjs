import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { validateHeaderValue } from "node:http";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns, parseProgressMarker } from "./workbenchRuns.mjs";
import { scopedDependencies } from "./workbenchScheduler.mjs";
import { createWorkbenchAutomation } from "./workbenchAutomation.mjs";
import { createRoleAutomationScheduler } from "../io.rabiroute.endpoint.heartbeat/src/manager/roleAutomationScheduler.ts";

async function fixture(t, publish = () => {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-run-"));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const output=path.join(root,"output");await fs.mkdir(output);
  const binding={roots:{runtime:root,output,materials:output},tools:{node:{executable:process.execPath}}};
  const runtime={stateRoot:root,workbenchRuntimeRoot:path.join(root,"runtime"),machineId:"test-machine",generation:"test-generation",workbenchBindings:async()=>({workspaces:{test:binding}}),
    launchWorkbenchProcess(request,output){
      const child=spawn(request.executable,request.argv,{cwd:request.cwd,env:request.env,shell:false,windowsHide:true});
      child.stdout.on("data",chunk=>output("stdout",String(chunk)));child.stderr.on("data",chunk=>output("stderr",String(chunk)));
      const settled=new Promise(resolve=>child.once("close",code=>resolve({exitCode:code,terminated:true})));
      return{id:randomUUID(),settled,cancel:async()=>{child.kill();await settled;}};
    }};
  const projects=new VideoProjects(runtime),project=await projects.createProjectV2({id:randomUUID()}),canvas=await projects.readCanvas(project.id,project.defaultCanvasId);
  canvas.workspaceBindingKey="test";
  const owner=new WorkbenchRuns(runtime,projects,{jobs:new Map()},publish);t.after(()=>owner.close());
  const command=(id,text=id)=>({id,kind:"command",config:{toolKey:"node",argv:["-e",`require('fs').writeFileSync(${JSON.stringify(path.join(output,`${id}.txt`))},${JSON.stringify(text)})`]},requirements:[{key:"result",root:"output",path:`${id}.txt`,type:"file",freshness:"produced",required:true}]});
  const edge=(from,to,condition="success")=>({id:randomUUID(),from,to,fromPort:"control",toPort:"control",condition});
  async function start(nodes,edges=[],options={},access,groups=[]) {
    const current=await projects.readCanvas(project.id,canvas.id),saved=await projects.saveCanvas(project.id,canvas.id,{...current,workspaceBindingKey:canvas.workspaceBindingKey,graph:{nodes,edges,groups}});
    const body={id:randomUUID(),revision:saved.revision,...options};
    return owner.start(project.id,canvas.id,body,access);
  }
  async function run(...args) {
    const record=await start(...args);await owner.flights.get(record.id);return owner.read(record.id);
  }
  return{root,output,owner,projects,project,canvas,start,run,command,edge};
}
function deferred() {
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return{promise,resolve};
}

test("reported progress and live output reach the canvas while the node is still running", { timeout: 20000 }, async t => {
  const events = [];
  const f = await fixture(t, (name, data) => { if (name === "workbench.changed") events.push(data); });
  const file = path.join(f.output, "render.txt");
  const node = { id: "render", kind: "command", config: { toolKey: "node", argv: ["-e",
    `console.log('RABI-PROGRESS {"current":3,"total":8,"unit":"帧","label":"渲染"}');console.log('frame 3 done');setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(file)},'done'),1500);`,
  ] }, requirements: [{ key: "result", root: "output", path: "render.txt", type: "file", freshness: "produced", required: true }] };
  const record = await f.start([node]);
  let live;
  for (let attempt = 0; attempt < 80 && !live; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const view = await f.owner.canvasActivity(f.project.id, f.canvas.id);
    if (view.activity?.attemptProgress?.render) live = view.activity;
  }
  await f.owner.flights.get(record.id);
  assert.ok(live, "progress reached the canvas before the node finished");
  assert.equal(live.state, "running");
  assert.equal(live.attemptProgress.render.current, 3);
  assert.equal(live.attemptProgress.render.total, 8);
  assert.equal(live.attemptOutputs.render.text, "frame 3 done");
  assert.ok(events.some(event => event.attemptStates?.render === "running" && event.attemptProgress?.render?.current === 3));
  const run = await f.owner.read(record.id);
  assert.equal(run.attempts.render.state, "succeeded", run.attempts.render.reason);
  assert.equal(run.attempts.render.progress.current, 3);
  assert.equal(run.attempts.render.lastOutput.stream, "status");
  assert.ok(Date.parse(run.attempts.render.lastActivityAt) >= Date.parse(run.attempts.render.startedAt));
  const progress = await f.owner.progress(record.id);
  assert.equal(typeof progress.updatedAt, "string");
  const log = await f.owner.logs(record.id, 0, 200);
  // The start line echoes the command itself; only the node's own output must not carry the marker.
  assert.ok(!log.entries.some(row => row.stream !== "status" && row.text.includes("RABI-PROGRESS")), "the marker is not ordinary output");
});

test("only a well-formed progress marker counts as progress", () => {
  assert.deepEqual(parseProgressMarker('RABI-PROGRESS {"current":2,"total":5,"unit":"段"}'), { current: 2, total: 5, unit: "段" });
  assert.deepEqual(parseProgressMarker('  RABI-PROGRESS {"current":0}  '), { current: 0 });
  for (const line of ["RABI-PROGRESS", "RABI-PROGRESS {bad", 'RABI-PROGRESS {"current":-1}', 'RABI-PROGRESS {"current":"3"}', "RABI-PROGRESS [1,2]", 'progress {"current":1}', 'RABI-PROGRESS {"current":1} trailing'])
    assert.equal(parseProgressMarker(line), undefined, line);
});
test("command auto collection registers changed files, displays them and passes them as scoped input", async t => {
  const f = await fixture(t);
  const directory = path.join(f.output, "generated");
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, "old.txt"), "untouched");
  await fs.writeFile(path.join(directory, "updated.txt"), "before");
  const producer = { id: "produce", kind: "command", config: {
    toolKey: "node", commandArtifactMode: "auto", commandArtifactDirectory: "generated",
    argv: ["-e", `const f=require('node:fs');const p=require('node:path');const d=${JSON.stringify(directory)};f.mkdirSync(p.join(d,'nested'));f.writeFileSync(p.join(d,'nested','new.txt'),'new');f.writeFileSync(p.join(d,'updated.txt'),'updated text');f.writeFileSync(p.join(d,'.hidden'),'private');`],
  }};
  const consumer = { id: "consume", kind: "command", config: {
    toolKey: "node", argv: ["-e", `const f=require('node:fs');if(f.readFileSync(process.argv[1],'utf8')!=='new')process.exit(2)`, "{input:report}"],
  }, inputs: [{ producerNodeId: producer.id, artifactKey: "auto-file/generated/nested/new.txt", parameter: "report" }] };
  const run = await f.run([producer, consumer], [], { nodeId: producer.id });
  assert.equal(run.attempts.produce.state, "succeeded", run.attempts.produce.reason);
  const expected = ["generated/nested/new.txt", "generated/updated.txt"];
  assert.deepEqual(run.attempts.produce.artifacts.map(row => row.path), expected);
  const view = await f.owner.canvasActivity(f.project.id, f.canvas.id);
  assert.deepEqual(view.artifacts.produce.map(row => row.path), expected);
  const next = await f.run([producer, consumer], [], { nodeId: consumer.id, upstreamMode: "auto" });
  assert.deepEqual(Object.keys(next.attempts), [consumer.id]);
  assert.equal(next.attempts.consume.state, "succeeded", next.attempts.consume.reason);
});

test("command auto collection is opt-in and excludes files from unsuccessful executions", async t => {
  const f = await fixture(t);
  const write = id => ({ id, kind: "command", config: { toolKey: "node", argv: ["-e",
    `require('node:fs').writeFileSync(${JSON.stringify(path.join(f.output, `${id}.txt`))},'new');${id === "failed" ? "process.exit(1)" : ""}`,
  ] } });
  const manual = write("manual"), failed = write("failed");
  failed.config.commandArtifactMode = "auto";
  const run = await f.run([manual, failed]);
  assert.equal(run.attempts.manual.state, "succeeded");
  assert.deepEqual(run.attempts.manual.artifacts, []);
  assert.equal(run.attempts.failed.state, "failed");
  assert.ok(!run.attempts.failed.artifacts?.length);
});

test("command collection modes prefer custom checks and deduplicate the same file across roots", async t => {
  const f = await fixture(t);
  const command = { id: "produce", kind: "command", config: { toolKey: "node", argv: ["-e",
    `const fs=require('node:fs'); for(const file of ${JSON.stringify([path.join(f.output,"listed.txt"),path.join(f.output,"extra.txt")])})fs.appendFileSync(file,'new');`,
  ] }, requirements: [{ key: "named", root: "runtime", path: "output/listed.txt", type: "file", freshness: "produced" }] };
  for (const [mode, expected] of [
    ["auto", ["named"]],
    ["manual", ["named"]],
    ["combined", ["named", "auto-file/extra.txt"]],
  ]) {
    const record = await f.run([{ ...command, config: { ...command.config, commandArtifactMode: mode } }]);
    assert.equal(record.attempts.produce.state, "succeeded", record.attempts.produce.reason);
    assert.deepEqual(record.attempts.produce.artifacts.map(file => file.key), expected);
    const view = await f.owner.canvasActivity(f.project.id, f.canvas.id);
    assert.deepEqual(view.artifacts.produce.map(file => file.key), expected);
  }
});
test("stalled model preparation does not block another run or commit after timing out", async t => {
  const f = await fixture(t);
  const checking = deferred(), modelReady = deferred();
  f.owner.runtime.getTimeoutMs = () => 4000;
  f.owner.modelServices = {
    revision: async () => {
      checking.resolve();
      await modelReady.promise;
      return "fixture-revision";
    },
    generate: async () => assert.fail("expired run must not reach the model"),
  };
  t.after(() => modelReady.resolve());
  const api = { id: "api", kind: "agent", config: { textOutput: true, apiModelId: "fixture-model", textPrompt: "test" } };
  const independent = { id: "manual", kind: "agent", config: { textOutput: true, text: "ready" } };
  const saved = await f.projects.saveCanvas(f.project.id, f.canvas.id, { ...f.canvas, graph: { nodes: [api, independent], edges: [], groups: [] } });
  const access = { beforeMutation() {}, assert() {}, modelServicesAllowed: true };
  const stalledId = randomUUID();
  const stalled = assert.rejects(
    f.owner.start(f.project.id, saved.id, { id: stalledId, revision: saved.revision, nodeId: api.id }, access),
    { status: 408 },
  );
  await checking.promise;
  const accepted = await f.owner.start(f.project.id, saved.id, { id: randomUUID(), revision: saved.revision, nodeId: independent.id }, access);
  assert.ok(accepted.attempts[independent.id]);
  await assert.rejects(f.owner.read(stalledId), { status: 404 });
  await stalled;
  modelReady.resolve();
  await f.owner.flights.get(accepted.id);
  await assert.rejects(f.owner.read(stalledId), { status: 404 });
});

test("web search selects each node's service and rejects a service outside the sharing scope", async t => {
  const f = await fixture(t);
  const services = [
    {id:"search-api", name:"Search API", provider:"tavily", kind:"search"},
    {id:"search-subscription", name:"Codex", provider:"codex-subscription", kind:"llm", model:"gpt-6-luna"},
  ];
  const seen = new Map();
  f.owner.modelServices = {
    async listSearch(allowed = () => true) {
      return services.filter(service => allowed("search", "api:" + service.id));
    },
    async selectSearch() { return services[0]; },
    async search({selection, query}) {
      seen.set(query, selection.id);
      return { sources:[{title:"Source", url:"https://example.org/"}] };
    },
  };
  const nodes = [
    {id:"default", kind:"web-search", config:{query:"Automatic"}},
    {id:"specific", kind:"web-search", config:{query:"Explicit", searchServiceId:services[1].id}},
  ];
  const access = {assert(){}, beforeMutation(){}, modelServicesAllowed:true};
  const limited = {...access, modelSharing:(_, id) => id === "api:search-api"};
  assert.deepEqual((await f.owner.listSearchServices(limited)).services.map(service => service.id), ["search-api"]);
  await assert.rejects(f.start(nodes, [], {}, limited), {status:409});
  assert.equal(seen.size, 0);
  const run = await f.run(nodes, [], {}, access);
  assert.equal(run.state, "succeeded");
  assert.deepEqual(seen, new Map([["Automatic", "search-api"], ["Explicit", "search-subscription"]]));
  assert.equal(run.snapshot.graph.nodes.find(node => node.id === "specific").config.searchServiceId, "search-subscription");
});

test("a media save echoed during search admission cannot invalidate a run, but real edits still conflict", async t => {
  const f = await fixture(t);
  const {projects,project,canvas,owner} = f;
  const audio = { id: randomUUID(), kind: 'audio', title: 'Speech', text: 'original' };
  await projects.saveMediaEditor(project.id, canvas.id, {revision:canvas.revision, value:{version:1, items:[audio], drafts:[], active:'', selected:[], positions:{[audio.id]:{x:0,y:0}}}});
  const read = () => projects.readCanvas(project.id,canvas.id);
  const graph = await read();
  graph.graph.nodes.push({id:'search',kind:'web-search',config:{query:'Saved query'}});
  const saved = await projects.saveCanvas(project.id,canvas.id,graph);
  let calls = 0, change = false;
  owner.modelServices = {
    async selectSearch() {
      const body = await projects.readMediaEditor(project.id,canvas.id);
      if (change) body.value.items[0].text = 'new recording';
      await projects.saveMediaEditor(project.id,canvas.id,body);
      return {id:'service',kind:'llm',model:'test'};
    },
    async search() { calls++; return {sources:[{title:'Source',url:'https://example.org/'}]}; },
  };
  const start = () => owner.start(project.id,canvas.id,{id:randomUUID(),revision:saved.revision,nodeId:'search',upstreamMode:'auto',independent:false}, {assert(){},beforeMutation(){},modelServicesAllowed:true});
  const ok = await start();
  await owner.flights.get(ok.id);
  assert.equal((await owner.read(ok.id)).state,'succeeded');
  assert.equal((await read()).revision,saved.revision);
  change = true;
  await assert.rejects(start(), {status:409,message:'画布已更新，请重读后运行。'});
  assert.equal((await read()).revision,saved.revision+1);
  assert.equal(calls,1);
});

test("web search saves and reopens a dotted pool ID from the picker without falling back to automatic", async t => {
  const f = await fixture(t);
  const pool = {id:"codex-search-gpt-6.2-sol", name:"Codex · GPT-6.2-Sol", provider:"codex-subscription", kind:"llm", model:"gpt-6.2-sol"};
  const seen = [];
  f.owner.modelServices = {
    async listSearch(allowed = () => true) { return allowed("search", "api:" + pool.id) ? [pool] : []; },
    async selectSearch() { assert.fail("An explicit pool must not use automatic selection"); },
    async search({selection}) { seen.push(selection.id); return {sources:[{title:"Source", url:"https://example.org/"}]}; },
  };
  const access = {assert(){}, beforeMutation(){}, modelServicesAllowed:true};
  const {services} = await f.owner.listSearchServices(access);
  const {project, canvas, projects} = f;
  const node = {id:"search", kind:"web-search", config:{query:"Search"}};
  const base = await projects.saveCanvas(project.id, canvas.id, {...canvas, graph:{nodes:[node], edges:[], groups:[]}});
  const edited = structuredClone(base);
  edited.graph.nodes[0].config.searchServiceId = services[0].id;
  await projects.saveCanvas(project.id, canvas.id, {base, edited}, access, true);
  const saved = await projects.readCanvas(project.id, canvas.id);
  assert.equal(saved.graph.nodes[0].config.searchServiceId, pool.id);
  const run = await f.run(saved.graph.nodes, [], {}, access);
  assert.equal(run.state, "succeeded");
  await assert.rejects(f.start(saved.graph.nodes, [], {}, {...access, modelSharing:() => false}), {status:409});
  assert.deepEqual(seen, [pool.id]);
});

test("web search rejects malformed service IDs before persisting the canvas", async t => {
  const {projects, project, canvas} = await fixture(t);
  for (const searchServiceId of ["", ".", "a..b", ".hidden", "a.", "../a", "a b", "a/b", "a".repeat(127) + ".b", 1]) {
    const node = {id:"search", kind:"web-search", config:{query:"Search", searchServiceId}};
    await assert.rejects(projects.saveCanvas(project.id, canvas.id, {...canvas, graph:{nodes:[node], edges:[], groups:[]}}), /联网搜索的服务编号无效/);
  }
  assert.equal((await projects.readCanvas(project.id, canvas.id)).revision, canvas.revision);
});

test("a search node saved with a Codex account ID uses the authorized model pool", async t => {
  const f = await fixture(t);
  const pool = {id:"codex-search-gpt-6-luna", name:"Codex · Luna", provider:"codex-subscription", kind:"llm", model:"gpt-6-luna"};
  const seen = [];
  f.owner.modelServices = {
    async listSearch(allowed = () => true, {pooled} = {}) {
      assert.equal(pooled, true);
      return [{...pool, aliases:["codex-sub-first", "codex-sub-second"].filter(id => allowed("search", "api:" + id))}];
    },
    async selectSearch(allowed, options) { return (await this.listSearch(allowed, options))[0]; },
    async search({selection}) {
      seen.push(selection);
      return {sources:[{title:"Source", url:"https://example.org/"}]};
    },
  };
  const node = {id:"search", kind:"web-search", config:{query:"Search", searchServiceId:"codex-sub-first"}};
  const access = {assert(){}, beforeMutation(){}, modelServicesAllowed:true};
  const {services} = await f.owner.listSearchServices(access);
  assert.deepEqual(services.map(({id, aliases}) => ({id, aliases})), [{
    id:pool.id, aliases:["codex-sub-first", "codex-sub-second"],
  }]);
  const run = await f.run([node], [], {}, access);
  assert.equal(run.state, "succeeded");
  assert.equal(seen[0].id, pool.id);
  assert.deepEqual(seen[0].aliases, ["codex-sub-first", "codex-sub-second"]);

  const restricted = {...access, modelSharing:(_, id) => id === "api:codex-sub-second"};
  await assert.rejects(f.start([node], [], {}, restricted), {status:409});
  const restrictedRun = await f.run([{...node, config:{...node.config, searchServiceId:pool.id}}], [], {}, restricted);
  assert.equal(restrictedRun.state, "succeeded");
  assert.deepEqual(seen[1].aliases, ["codex-sub-second"]);
});

test("web search uses the connected query and passes fresh sources to the downstream text node", async t => {
  const f = await fixture(t);
  const selection = {id:"native",kind:"llm",model:"gpt-6-luna"};
  const seen = [];
  f.owner.modelServices = {
    async selectSearch(allowed) { return allowed?.("search", "api:native") === false ? undefined : selection; },
    async search(request) {
      assert.deepEqual(request.selection, selection);
      seen.push(request.query);
      return { provider:"Codex", model:"gpt-6-luna", sources:[{title:"Original source", url:"https://example.org/evidence", snippet:"Current evidence"}] };
    },
    async revision() { return "text-model"; },
    async generate(request) {
      assert.match(request.input, /https:\/\/example\.org\/evidence/);
      assert.match(request.input, /Current evidence/);
      return "已根据来源整理";
    },
  };
  const nodes = [{id:"query",kind:"agent",config:{textOutput:true,text:"RabiRoute 发布记录"}},
    {id:"search",kind:"web-search",config:{query:""}},
    {id:"writer",kind:"agent",config:{apiModelId:"writer-model",textOutput:true,textPrompt:"根据来源整理"}}];
  const saved = await f.projects.saveCanvas(f.project.id,f.canvas.id,{...f.canvas,workspaceBindingKey:"",graph:{nodes,edges:[],groups:[]},
    mediaLinks:[{from:"query",to:"search"},{from:"search",to:"writer"}]});
  const access = {assert(){},beforeMutation(){},modelServicesAllowed:true};
  await assert.rejects(f.owner.start(f.project.id,f.canvas.id,{id:randomUUID(),revision:saved.revision},
    {...access,modelSharing:kind=>kind!=="search"}),{status:409});
  assert.deepEqual(seen,[]);
  const run = await f.owner.start(f.project.id,f.canvas.id,{id:randomUUID(),revision:saved.revision},access);
  await f.owner.flights.get(run.id);
  const result = await f.owner.read(run.id);
  assert.equal(result.state,"succeeded");
  assert.deepEqual(seen,["RabiRoute 发布记录"]);
  assert.equal(result.attempts.search.receipt.sources[0].url,"https://example.org/evidence");
  assert.ok(result.attempts.search.textResultFile);
  assert.equal(result.attempts.writer.outputText,"已根据来源整理");
});
test("independent canvas edits merge while generation uses its original snapshot", { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const started = deferred(), finish = deferred();
  f.owner.modelServices = {
    async revision() { return "test-model"; },
    async generate() {
      started.resolve();
      return finish.promise;
    },
  };
  const source = { id: "text", kind: "agent", config: {
    apiModelId: "test-model", textOutput: true, textPrompt: "生成正文。", text: "初稿",
  } };
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true };
  const run = await f.start([source], [], { nodeId: source.id }, access);
  const running = f.owner.flights.get(run.id);
  try {
    await Promise.race([started.promise, running]);
    assert.equal((await f.owner.read(run.id)).attempts.text.state, "running");
    const base = await f.projects.readCanvas(f.project.id, f.canvas.id);
    const writer = structuredClone(base), designer = structuredClone(base);
    writer.graph.nodes[0].config.text = "人工编辑";
    designer.graph.nodes.push({ id: "added", kind: "agent", config: { textOutput: true } });
    await Promise.all([writer, designer].map(edited =>
      f.projects.saveCanvas(f.project.id, f.canvas.id, { base, edited }, access, true)));
    assert.equal((await f.owner.read(run.id)).state, "running");
  } finally {
    finish.resolve("模型结果");
    await running;
  }
  const [saved, completed] = await Promise.all([
    f.projects.readCanvas(f.project.id, f.canvas.id), f.owner.read(run.id),
  ]);
  assert.equal(completed.attempts.text.outputText, "模型结果");
  assert.equal(completed.snapshot.graph.nodes[0].config.text, "初稿");
  assert.deepEqual(saved.graph.nodes.map(node => node.id), ["text", "added"]);
  assert.equal(saved.graph.nodes[0].config.text, "人工编辑");
});

test("list generation dispatches 0, 2 and 5 instances and retries only the requested item", async t => {
  const f = await fixture(t);
  const sent = [], active = new Set();
  let firstPair = deferred();
  let high = 0, shouldFail = true;
  Object.assign(f.owner.media, {
    catalog: { states: { running: {}, failed: { terminal: true }, succeeded: { terminal: true } } },
    view: job => ({ imageUrl: "/api/video/jobs/" + job.id + "/image" }),
    submit: async (command, id) => {
      sent.push(command.prompt);
      active.add(id);
      high = Math.max(high, active.size);
      const job = { id, status: "running" };
      f.owner.media.jobs.set(id, job);
      if (sent.length === 2) firstPair.resolve();
      void (sent.length === 1 ? firstPair.promise : Promise.resolve()).then(() => {
        active.delete(id);
        job.status = command.prompt === "b:v1" && shouldFail ? "failed" : "succeeded";
        job.error = job.status === "failed" ? "provider rejected b" : undefined;
        f.owner.onMediaChanged(id);
      });
      return job;
    },
  });
  const source = size => ({ id: "source", kind: "agent", config: { textOutput: true,
    text: JSON.stringify(Array.from({ length: size }, (_, index) => ({ name: String.fromCharCode(97 + index), value: "v" + index }))) } });
  const list = { id: "list", kind: "generate", config: { command: { model: "test-image", prompt: "${listKey}:${listValue}" },
    itemList: { source: { producerNodeId: "source" }, keyField: "name", valueField: "value", concurrency: 2 } } };
  for (const size of [0, 2, 5]) {
    sent.length = 0;
    firstPair = deferred();
    const result = await f.run([source(size), list]);
    assert.equal(sent.length, size);
    assert.equal(result.itemAttempts.list.length, size);
    const progress = await f.owner.progress(result.id);
    assert.equal(progress.totalNodes, 2);
    assert.equal(progress.totalInstances, 1 + size);
    assert.equal(progress.finishedInstances, 1 + size);
    if (size === 0) assert.equal(result.attempts.list.reason, "item_list_empty");
    if (size !== 5) continue;
    const rows = result.itemAttempts.list, failed = rows[1];
    assert.deepEqual(rows.map(row => row.state), ["succeeded", "failed", "succeeded", "succeeded", "succeeded"]);
    assert.equal(failed.reason, "provider rejected b");
    assert.match(rows[0].mediaPath, /\/image$/);
    shouldFail = false;
    const request = { id: randomUUID(), revision: result.canvasRevision, resumeRunId: result.id, nodeId: "list",
      instanceKey: failed.instanceKey, attemptId: failed.id };
    await Promise.all([f.owner.start(f.project.id, f.canvas.id, request), f.owner.start(f.project.id, f.canvas.id, request)]);
    await f.owner.flights.get(result.id);
    await f.owner.start(f.project.id, f.canvas.id, request);
    assert.equal(sent.length, 6);
    assert.equal(sent[5], "b:v1");
    const cold = new WorkbenchRuns(f.owner.runtime, f.projects, f.owner.media, () => {});
    const stored = await cold.read(result.id);
    assert.equal(stored.state, "succeeded");
    assert.deepEqual(stored.itemAttempts.list.map(row => row.state), Array(5).fill("succeeded"));
    assert.equal(stored.itemAttempts.list[0].id, rows[0].id);
    assert.equal(stored.itemAttempts.list[1].previousAttemptId, failed.id);
    await cold.close();
  }
  assert.equal(high, 2);
});

test("a consumer of the first item starts before the remaining item finishes", async t => {
  const f = await fixture(t);
  const pathToList = path.join(f.output, "list.json");
  await fs.writeFile(pathToList, JSON.stringify([{ id: "first" }, { id: "second" }]));
  const allowSecond = deferred(), consumer = deferred();
  const list = { id: "list", kind: "generate", config: { command: { model: "test", prompt: "${listKey}" },
    itemList: { source: { ref: { root: "output", path: "list.json" } }, keyField: "id", concurrency: 2 } } };
  f.owner.media.catalog = { states: { succeeded: { terminal: true } } };
  f.owner.media.submit = async (command, id) => {
    const job = { id, status: "running" };
    f.owner.media.jobs.set(id, job);
    void (command.prompt === "second" ? allowSecond.promise : Promise.resolve()).then(() => {
      job.status = "succeeded";
      f.owner.onMediaChanged(id);
    });
    return job;
  };
  const sink = { id: "consumer", kind: "command", config: { toolKey: "node", argv: [] } };
  f.owner.runtime.launchWorkbenchProcess = ({ env }) => {
    consumer.resolve(JSON.parse(env.RABI_WORKBENCH_INSTANCE_INPUTS));
    return { settled: Promise.resolve({ exitCode: 0 }) };
  };
  const run = await f.start([list, sink], [{ ...f.edge("list", "consumer"), waitForItems: 1 }]);
  try {
    const inputs = await Promise.race([consumer.promise, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("consumer did not start early")), 10000);
      timer.unref();
    })]);
    assert.deepEqual(inputs.list.map(row => row.instanceKey), ["first"]);
    const status = await f.owner.progress(run.id);
    assert.equal(status.instances.find(row => row.instanceKey === "second").state, "running");
  } finally {
    allowSecond.resolve();
    await f.owner.flights.get(run.id);
  }
});

test("repair uses validator stderr, archives earlier rounds and opens downstream once or stops at the bound", async t => {
  for (const alwaysFail of [false, true]) {
    const f = await fixture(t);
    const draft = { id: "draft", kind: "command", config: { toolKey: "node", argv: ["draft"] },
      requirements: [{ key: "draft", root: "output", path: "draft.json", freshness: "produced" }] };
    const verify = { id: "verify", kind: "command", gate: true, config: { toolKey: "node", argv: ["verify"], validationOnly: true } };
    const output = { id: "output", kind: "command", config: { toolKey: "node", argv: ["output"] } };
    const calls = [];
    let validationCount = 0;
    f.owner.runtime.launchWorkbenchProcess = ({ argv, env }, emit) => {
      calls.push([argv[0], env.RABI_WORKBENCH_REPAIR_ERROR]);
      const failed = argv[0] === "verify" && (++validationCount === 1 || alwaysFail);
      if (failed) emit("stderr", "draft field title missing\n");
      const settled = (async () => {
        if (argv[0] === "draft") await fs.writeFile(path.join(f.output, "draft.json"), JSON.stringify({ round: validationCount + 1 }));
        return { exitCode: failed ? 2 : 0, terminated: true };
      })();
      return { settled };
    };
    const edges = [f.edge("draft", "verify"), { ...f.edge("verify", "draft", "failure"), maxRounds: 3 }, f.edge("draft", "output", "completed")];
    const result = await f.run([draft, verify, output], edges);
    assert.equal(result.state, alwaysFail ? "failed" : "succeeded");
    assert.equal(validationCount, alwaysFail ? 3 : 2);
    assert.equal(calls.filter(([kind]) => kind === "output").length, alwaysFail ? 0 : 1);
    assert.match(calls[2][1], /draft field title missing/);
    assert.deepEqual(result.instances.filter(row => row.nodeId === "verify").map(row => row.instanceKey), alwaysFail ? ["1", "2", "3"] : ["1", "2"]);
    assert.equal(result.roundHistory.verify[0].state, "failed");
    const historic = await f.owner.runArtifact(result.id, result.roundHistory.draft[0].artifacts[0].artifactId);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(historic.root, historic.artifact.path))), { round: 1 });
    assert.equal(result.attempts.output.state, alwaysFail ? "blocked" : "succeeded");
  }
});
test("canvas activity restores a running node and its last verified artifact", async t => {
  const f = await fixture(t);
  const earlier = await f.run([f.command("report", "first result")]);
  const produced = earlier.attempts.report.artifacts[0];
  const started = deferred();
  const finished = deferred();
  f.owner.runtime.launchWorkbenchProcess = () => {
    started.resolve();
    return { settled:finished.promise, cancel:async () => finished.resolve({ exitCode:1 }) };
  };
  const current = await f.start([f.command("report", "next result")]);
  try {
    await started.promise;
    await f.owner.writes.get(current.id);
    const result = await f.owner.canvasActivity(f.project.id, f.canvas.id);
    const running = (await f.owner.read(current.id)).attempts.report;
    const { createdAt, updatedAt, attemptOutputs, attemptProgress, attemptReasons, attemptReused, attemptTimes, ...activity } = result.activity;
    assert.deepEqual(activity, { runId: current.id, state: "running", canvasRevision: current.canvasRevision, attemptStates: { report: "running" } });
    assert.equal(attemptTimes.report.startedAt, running.startedAt);
    assert.ok(Date.parse(attemptTimes.report.lastActivityAt) >= Date.parse(running.startedAt));
    assert.equal(typeof createdAt, "string");
    assert.equal(typeof updatedAt, "string");
    assert.equal(attemptOutputs.report.text, running.lastOutput.text);
    assert.deepEqual({ attemptProgress, attemptReasons, attemptReused }, { attemptProgress: {}, attemptReasons: {}, attemptReused: {} });
    assert.deepEqual(result.artifacts.report, [{
      runId:earlier.id, artifactId:produced.artifactId, key:"result", path:"report.txt"
    }]);
  } finally {
    finished.resolve({ exitCode:1 });
    await f.owner.flights.get(current.id);
  }
});
test("parallel scoped attempts expose individual start and finish times through canvas activity and SSE", async t => {
  const f = await fixture(t);
  const launching = new Map(), bothStarted = deferred(), firstFinished = deferred();
  const changes = [];
  f.owner.publish = (name, data) => {
    if (name !== "workbench.changed") return;
    changes.push(data);
    if (data.attemptStates.first === "succeeded") firstFinished.resolve();
  };
  f.owner.runtime.launchWorkbenchProcess = ({ argv }) => {
    const finished = deferred();
    launching.set(argv[0], finished);
    if (launching.size === 2) bothStarted.resolve();
    return { id: randomUUID(), settled: finished.promise, cancel: async () => finished.resolve({ exitCode: 1 }) };
  };
  const nodes = ["first", "second", "outside"].map(id => ({ id, kind: "command", config: { toolKey: "node", argv: [id] } }));
  const run = await f.start(nodes, [], { nodeIds: ["first", "second"] }, undefined, [
    { id: "first-group", name: "First group", nodeIds: ["first", "outside"] },
    { id: "second-group", name: "Second group", nodeIds: ["second"] },
  ]);
  try {
    await bothStarted.promise;
    await f.owner.writes.get(run.id);
    const running = (await f.owner.canvasActivity(f.project.id, f.canvas.id)).activity;
    const read = await f.owner.read(run.id);
    const progress = await f.owner.progress(run.id);
    assert.equal(progress.runId, run.id);
    assert.equal(progress.totalNodes, 2);
    assert.equal(progress.finishedNodes, 0);
    assert.equal(progress.remainingNodes, 2);
    assert.deepEqual(progress.nodeStateCounts, { running: 2 });
    assert.deepEqual(progress.runningNodes.map(node => node.nodeId), ["first", "second"]);
    assert.deepEqual(progress.runningGroups, [
      { groupId: "first-group", name: "First group", runningNodeIds: ["first"] },
      { groupId: "second-group", name: "Second group", runningNodeIds: ["second"] },
    ]);
    const reasons = Object.fromEntries(Object.entries(read.attempts).map(([nodeId, attempt]) => [nodeId, attempt.reason]));
    assert.deepEqual(running.attemptStates, { first: "running", second: "running" }, JSON.stringify(reasons));
    assert.deepEqual(Object.fromEntries(Object.entries(running.attemptTimes).map(([nodeId, time]) => [nodeId, time.startedAt])), {
      first: read.attempts.first.startedAt,
      second: read.attempts.second.startedAt,
    });
    for (const nodeId of ["first", "second"]) assert.ok(Date.parse(running.attemptTimes[nodeId].lastActivityAt) >= Date.parse(running.attemptTimes[nodeId].startedAt));
    launching.get("first").resolve({ exitCode: 0 });
    await firstFinished.promise;
    const middle = changes.at(-1);
    const middleProgress = await f.owner.progress(run.id);
    assert.equal(middleProgress.remainingNodes, 1);
    assert.deepEqual(middleProgress.runningGroups.map(group => group.groupId), ["second-group"]);
    assert.equal(middle.attemptStates.second, "running");
    assert.ok(Date.parse(middle.attemptTimes.first.finishedAt) >= Date.parse(running.attemptTimes.first.startedAt));
    assert.equal(middle.attemptTimes.second.finishedAt, undefined);
  } finally {
    for (const launch of launching.values()) launch.resolve({ exitCode: 1 });
    await f.owner.flights.get(run.id);
  }
  const finished = (await f.owner.canvasActivity(f.project.id, f.canvas.id)).activity;
  const receipt = await f.owner.read(run.id);
  f.owner.runs.delete(run.id);
  const finalProgress = await f.owner.progress(run.id);
  assert.equal(finalProgress.terminal, true);
  assert.equal(finalProgress.finishedNodes, 2);
  assert.equal(finalProgress.remainingNodes, 0);
  assert.deepEqual(finalProgress.runningNodes, []);
  assert.deepEqual(finalProgress.runningGroups, []);
  assert.deepEqual(finalProgress.nodeStateCounts, { succeeded: 1, failed: 1 });
  assert.deepEqual(finished.attemptStates, { first: "succeeded", second: "failed" });
  const times = row => Object.fromEntries(Object.entries(row).map(([nodeId, time]) => [nodeId, { startedAt: time.startedAt, finishedAt: time.finishedAt }]));
  assert.deepEqual(times(finished.attemptTimes), {
    first: { startedAt: receipt.attempts.first.startedAt, finishedAt: receipt.attempts.first.finishedAt },
    second: { startedAt: receipt.attempts.second.startedAt, finishedAt: receipt.attempts.second.finishedAt },
  });
  assert.deepEqual(times(changes.at(-1).attemptTimes), times(finished.attemptTimes));
});
test("artifact edits persist to the verified file and pass through scoped inputs", async t => {
  const f = await fixture(t);
  const captured = [];
  f.owner.modelServices = {
    async revision() { return "test-model"; },
    async generate(input) { captured.push(input); return "审核完成"; },
  };
  const originalBytes = Buffer.from("\ufeff第一行\r\n原稿\r\n");
  const writer = f.command("report", originalBytes.toString("utf8"));
  const reviewer = {
    id: "reviewer", kind: "agent",
    config: { apiModelId: "registered-text", textOutput: true, textPrompt: "核对产物。" },
    inputs: [{ producerNodeId: "report", artifactKey: "result" }],
  };
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true };
  const run = await f.run([writer, reviewer], [], { nodeIds: ["report"] }, access);
  const original = run.attempts.report.artifacts[0];
  const open = await f.owner.readArtifactText(run.id, original.artifactId, access);
  assert.equal(open.text, "第一行\r\n原稿\r\n");
  const saved = await f.owner.saveArtifactText(run.id, original.artifactId, { ...open, text: "第一行\n人工改稿\n" }, access);
  assert.notEqual(saved.revision, open.revision);
  assert.equal(await fs.readFile(path.join(f.output, "report.txt"), "utf8"), "\ufeff第一行\r\n人工改稿\r\n");
  assert.deepEqual(await f.owner.readArtifactText(run.id, original.artifactId, access), saved);
  assert.deepEqual((await f.owner.read(run.id)).attempts.report.artifacts[0], original);
  await assert.rejects(f.owner.saveArtifactText(run.id, original.artifactId, { ...open, text: "旧草稿" }, access), { status: 409 });
  const download = await f.owner.artifactContent(run.id, original.artifactId, { headers: {} }, access);
  const chunks = [];
  for await (const chunk of download.frames) chunks.push(Buffer.from(chunk));
  assert.equal(Buffer.concat(chunks).toString("utf8"), "\ufeff" + saved.text);

  const next = await f.run([writer, reviewer], [], { nodeIds: ["reviewer"] }, access);
  assert.equal(next.state, "succeeded");
  assert.match(JSON.stringify(captured.at(-1)), /人工改稿/);

  const history = query => f.owner.nodeTextVersions(f.project.id, f.canvas.id, { node: writer.id, ...query }, access);
  const { versions } = await history();
  const initial = versions.find(version => version.source === "generated");
  assert.equal(initial.key, original.key);
  assert.equal(initial.revision, open.revision);
  assert.equal(versions.find(version => version.source === "edited").revision, saved.revision);
  assert.equal((await history({ version: initial.id })).text, open.text);
  const restored = await f.owner.saveArtifactText(run.id, original.artifactId, { ...saved, version: initial.id }, access);
  assert.equal(restored.revision, open.revision);
  assert.deepEqual(await fs.readFile(path.join(f.output, "report.txt")), originalBytes);
  const { versions: afterRestore } = await history();
  assert.equal(afterRestore.length, 3);
  assert.equal(afterRestore.filter(version => version.source === "edited").length, 2);
  const downstream = await f.run([writer, reviewer], [], { nodeIds: ["reviewer"], updatedFromNodeId: writer.id }, access);
  assert.equal(downstream.state, "succeeded");
  assert.match(JSON.stringify(captured.at(-1)), /原稿/);

  await fs.writeFile(path.join(f.output, "report.txt"), "外部写入");
  await assert.rejects(f.owner.readArtifactText(run.id, original.artifactId, access), { status: 409 });
  await assert.rejects(f.owner.saveArtifactText(run.id, original.artifactId, { ...saved, text: "不可覆盖" }, access), { status: 409 });
  assert.equal(await fs.readFile(path.join(f.output, "report.txt"), "utf8"), "外部写入");
});
test("historical text remains readable but cannot restore to a different filename with the same product key", async t => {
  const f = await fixture(t);
  const original = await f.run([f.command("writer", "旧报告")]);
  const replacement = f.command("writer", "当前台词");
  replacement.config.argv[1] = replacement.config.argv[1].replace("writer.txt", "script.txt");
  replacement.requirements[0].path = "script.txt";
  const active = await f.run([replacement]);
  const artifact = active.attempts.writer.artifacts[0];
  const access = { assert() {}, beforeMutation() {} };
  const history = query => f.owner.nodeTextVersions(f.project.id, f.canvas.id, { node: "writer", ...query }, access);
  const { versions } = await history();
  const oldVersion = versions.find(version => version.revision === original.attempts.writer.artifacts[0].sha256);
  const currentVersion = versions.find(version => version.revision === artifact.sha256);
  assert.deepEqual([oldVersion.key, currentVersion.key], ["result", "result"]);
  assert.deepEqual([oldVersion.file, currentVersion.file], ["writer.txt", "script.txt"]);
  assert.equal((await history({ version: oldVersion.id })).text, "旧报告");
  const current = await f.owner.readArtifactText(active.id, artifact.artifactId, access);
  await assert.rejects(f.owner.saveArtifactText(active.id, artifact.artifactId, { ...current, version: oldVersion.id }, access),
    { status: 409, message: "该文字版本属于另一项产物。" });
  assert.equal(await fs.readFile(path.join(f.output, "script.txt"), "utf8"), "当前台词");
  const edited = await f.owner.saveArtifactText(active.id, artifact.artifactId, { ...current, text: "手改台词" }, access);
  const restored = await f.owner.saveArtifactText(active.id, artifact.artifactId, { ...edited, version: currentVersion.id }, access);
  assert.deepEqual(restored, current);
  assert.equal(await fs.readFile(path.join(f.output, "script.txt"), "utf8"), "当前台词");
});
test("an updated artifact runs its explicit downstreams together and honors external control evidence", async t => {
  const f = await fixture(t);
  const modelInputs = [];
  f.owner.modelServices = {
    async revision() { return "v1"; },
    async generate(input) { modelInputs.push(input.input); return "已核查"; },
  };
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true };
  const source = f.command("source", "当前稿");
  const gate = f.command("gate", "检查通过");
  const reader = { id: "reader", kind: "agent", config: { apiModelId: "model", textOutput: true, textPrompt: "核对" },
    inputs: [{ producerNodeId: "source", artifactKey: "result" }] };
  const cli = { id: "cli", kind: "command", config: { toolKey: "node", argv: ["-e",
    "console.log(require('node:fs').readFileSync(process.argv[1], 'utf8'))", "{input:report}"] },
    inputs: [{ producerNodeId: "source", artifactKey: "result", parameter: "report" }] };
  const nodes = [source, gate, reader, cli];
  const edges = [f.edge("gate", "reader")];
  const prior = await f.run(nodes, edges, { nodeIds: ["source", "gate"] }, access);
  const output = prior.attempts.source.artifacts[0];
  assert.equal(prior.state, "succeeded");
  const current = await f.owner.readArtifactText(prior.id, output.artifactId, access);
  await f.owner.saveArtifactText(prior.id, output.artifactId, { ...current, text: "恢复的历史正文" }, access);
  const options = { nodeIds: ["reader", "cli"], updatedFromNodeId: "source" };
  const restored = await f.run(nodes, edges, options, access);
  assert.equal(restored.state, "succeeded");
  assert.deepEqual(Object.keys(restored.attempts).sort(), ["cli", "reader"]);
  assert.equal(modelInputs[0].split("恢复的历史正文").length, 2);
  assert.ok(!modelInputs[0].includes('"attemptId":'));
  assert.equal((await f.owner.cliRunResults(restored.id)).results.cli.lines[0].text, "恢复的历史正文");
  await assert.rejects(f.run(nodes, edges, { ...options, nodeIds: ["gate"] }, access), { status: 400 });

  const invalidGate = f.command("gate", "检查已变更");
  const withChangedGate = [source, invalidGate, reader, cli];
  const blocked = await f.run(withChangedGate, edges, options, access);
  assert.equal(blocked.attempts.reader.state, "blocked");
  assert.match(blocked.attempts.reader.reason, /前置节点「gate」缺少有效运行结果/);
  assert.equal(modelInputs.length, 1);
  assert.equal(blocked.attempts.reader.startedAt, undefined);
  assert.equal(blocked.attempts.gate, undefined);
  assert.equal(blocked.attempts.cli.state, "succeeded");
});
test("a plain generated text result is an exact local file without an implicit linked artifact", async t => {
  const f = await fixture(t);
  const output = "第一行\n第二行\n";
  f.owner.modelServices = {
    async revision() { return "fixture-model"; },
    async generate() { return output; },
  };
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true };
  const node = { id: "text", kind: "agent", config: { apiModelId: "registered-text", textOutput: true, textPrompt: "输出正文" } };
  const declared = { ...node, id: "declared", requirements: [{ key: "answer", root: "output", path: "answer.txt", required: true, freshness: "produced" }] };
  const run = await f.run([node, declared], [], {}, access);
  assert.equal(run.state, "succeeded");
  const attempt = run.attempts.text;
  assert.equal(attempt.textResultFile.bytes, Buffer.byteLength(output));
  assert.deepEqual(attempt.artifacts, []);
  const file = path.join(f.owner.root, "runs", run.id, "results", `${attempt.id}.txt`);
  assert.equal(await fs.readFile(file, "utf8"), output);
  const history = query => f.owner.nodeTextVersions(f.project.id, f.canvas.id, { node: node.id, ...query }, access);
  const { versions: initialVersions } = await history();
  assert.equal(initialVersions.length, 1);
  assert.equal(initialVersions[0].available, true);
  assert.deepEqual({ ...(await f.owner.canvasActivity(f.project.id, f.canvas.id, access)).textResults }, {
    text: { runId: run.id, attemptId: attempt.id, versionId: initialVersions[0].id },
  });
  const download = await f.owner.nodeResultContent(run.id, node.id, { headers: {} }, access);
  const chunks = [];
  for await (const chunk of download.frames) chunks.push(Buffer.from(chunk));
  assert.equal(Buffer.concat(chunks).toString("utf8"), output);
  await assert.rejects(f.owner.cliResultContent(run.id, node.id, { headers: {} }, access), { status: 404 });
  assert.equal(run.attempts.declared.textResultFile, undefined);
  assert.equal(run.attempts.declared.artifacts[0].key, "answer");
  assert.equal(await fs.readFile(path.join(f.output, "answer.txt"), "utf8"), output);
  const later = await f.run([node, declared], [], { nodeIds: [node.id] }, access);
  assert.equal(later.state, "succeeded");
  const { versions } = await history();
  assert.equal(versions.length, 2);
  assert.notEqual(versions[0].id, versions[1].id);
  assert.equal(versions[0].revision, versions[1].revision);
  assert.ok(versions.every(version => version.source === "generated" && !version.key));
  assert.equal((await history({ version: versions[1].id })).text, output);
});
test("run history atomically retries a Windows sharing error before publishing the receipt", async t => {
  const { owner } = await fixture(t);
  const file = path.join(owner.root, "history", "test.json");
  const rename = fs.rename;
  let tries = 0;
  t.mock.method(fs, "rename", async (source, destination) => {
    if (destination === file && ++tries <= 2) {
      const code = tries === 1 ? "EPERM" : "EBUSY";
      throw Object.assign(new Error("fixture sharing failure"), { code });
    }
    return rename(source, destination);
  });
  await owner.atomic(file, { state: "succeeded" });
  assert.equal(tries, 3);
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { state: "succeeded" });
  assert.deepEqual(await fs.readdir(path.dirname(file)), ["test.json"]);
});
test("CLI result previews recover bounded per-attempt output across scoped runs", async t => {
  const f = await fixture(t);
  const command = (id, script) => ({ id, kind: "command", config: { toolKey: "node", argv: ["-e", script] } });
  const nodes = [
    command("checks", 'for (let i = 0; i < 22; i++) console.log("检查 " + i)'),
    command("quiet", "process.exit(0)"),
    command("failed", 'console.error("缺少输入"); process.exit(3)'),
    command("pending", 'console.log("还没运行")'),
  ];
  const first = await f.run(nodes, [], { nodeIds: ["checks", "quiet"] });
  const second = await f.run(nodes, [], { nodeIds: ["failed"] });
  const reader = new WorkbenchRuns(f.owner.runtime, f.projects, { jobs: new Map() }, () => {});
  t.after(() => reader.close());
  const activity = await reader.canvasActivity(f.project.id, f.canvas.id);
  assert.deepEqual({ ...activity.cliResults }, {
    checks: { runId: first.id, attemptId: first.attempts.checks.id },
    quiet: { runId: first.id, attemptId: first.attempts.quiet.id },
    failed: { runId: second.id, attemptId: second.attempts.failed.id },
  });
  assert.deepEqual(Object.keys(activity.artifacts), []);
  const { results } = await reader.cliRunResults(first.id);
  assert.deepEqual(Object.keys(results), ["checks", "quiet"]);
  assert.equal(results.checks.lines.length, 18);
  assert.deepEqual(results.checks.lines.at(-1), { stream: "stdout", text: "检查 21" });
  assert.equal(results.checks.truncated, true);
  assert.equal(results.quiet.exitCode, 0);
  assert.equal(results.quiet.logAvailable, true);
  assert.equal(results.quiet.fileAvailable, true);
  assert.deepEqual(results.quiet.lines, []);
  const local = await fs.readFile(path.join(f.owner.root, "runs", first.id, "results", `${first.attempts.quiet.id}.txt`), "utf8");
  assert.match(local, /退出码：0[\s\S]*未输出内容/);
  const download = await reader.cliResultContent(first.id, "quiet", { headers: {} });
  const body = [];
  for await (const chunk of download.frames) body.push(Buffer.from(chunk));
  assert.equal(Buffer.concat(body).toString("utf8"), local);
  await assert.rejects(reader.cliResultContent(first.id, "failed", { headers: {} }), { status: 404 });
  const failure = (await reader.cliRunResults(second.id)).results.failed;
  assert.deepEqual(failure.lines, [{ stream: "stderr", text: "缺少输入" }]);
  assert.match(failure.error, /命令退出码：3/);
  assert.equal(failure.state, "failed");
});
test("a CLI run with an unchanged optional file points to its own log, not the old file", async t => {
  const f = await fixture(t);
  const writer = f.command("report", "older verified report");
  const first = await f.run([writer], [], { nodeIds: ["report"] });
  const noNewFile = {
    ...writer, config: { ...writer.config, argv: ["-e", 'console.log("检查结束，无新增内容")'] },
    requirements: writer.requirements.map(requirement => ({ ...requirement, required: false })),
  };
  const second = await f.run([noNewFile], [], { nodeIds: ["report"] });
  assert.equal(second.attempts.report.validation[0].passed, false);
  const activity = await f.owner.canvasActivity(f.project.id, f.canvas.id);
  assert.deepEqual(activity.cliResults.report, { runId: second.id, attemptId: second.attempts.report.id });
  assert.deepEqual(activity.artifacts.report.map(artifact => artifact.runId), [first.id]);
  assert.equal((await f.owner.cliRunResults(second.id)).results.report.lines[0].text, "检查结束，无新增内容");
});
test("declared existing audio can play ahead of older verified metadata", async t => {
  const f = await fixture(t);
  const voice = f.command("voice", "{}");
  const run = await f.run([voice]);
  const metadata = run.attempts.voice.artifacts[0];
  const current = await f.projects.readCanvas(f.project.id, f.canvas.id);
  const narration = { key: "narration", root: "output", path: "narration.wav", freshness: "produced", previewExistingAudio: true };
  current.graph.nodes[0].requirements.unshift(narration);
  await f.projects.saveCanvas(f.project.id, f.canvas.id, current);
  const fallback = await f.owner.canvasActivity(f.project.id, f.canvas.id);
  assert.deepEqual(fallback.artifacts.voice, [{ runId: run.id, artifactId: metadata.artifactId, key: "result", path: "voice.txt" }]);
  await fs.writeFile(path.join(f.output, "narration.wav"), "RIFFfixtureWAVE");
  const available = await f.owner.canvasActivity(f.project.id, f.canvas.id);
  assert.deepEqual(available.artifacts.voice, [
    { runId: run.id, existingNodeId: "voice", key: "narration", path: "narration.wav" },
    ...fallback.artifacts.voice,
  ]);
  const audio = await f.owner.existingAudioContent(run.id, "voice", "narration", { headers: { range: "bytes=0-3" } });
  assert.equal(audio.status, 206);
  assert.equal(audio.headers["content-type"], "audio/wav");
  const chunks = [];
  for await (const chunk of audio.frames) chunks.push(Buffer.from(chunk));
  assert.equal(Buffer.concat(chunks).toString("utf8"), "RIFF");
  await assert.rejects(f.owner.existingAudioContent(run.id, "voice", "result", { headers: {} }), { status: 404 });
  assert.deepEqual((await f.owner.read(run.id)).attempts.voice.artifacts, [metadata]);
});
test("a role schedule runs the saved Workbench canvas and reconciles the same run", async t => {
  const { canvas, command, owner, output, project, projects } = await fixture(t);
  const target = { type: "run_workflow", projectId: project.id, canvasId: canvas.id };
  await projects.saveCanvas(project.id, canvas.id, {
    ...canvas, graph: { nodes: [command("automated")], edges: [], groups: [] }
  });
  const workbench = createWorkbenchAutomation({ owner: () => owner, assertReady() {} });
  const task = { sourceRoleId: "Example", rawRuleId: "once", storageOwner: "local", rule: {
    id: "once", trigger: { type: "schedule", schedule: { id: "once", type: "once_at", onceAt: "2026-11-11T10:00:01" } }, action: target
  } };
  let now = new Date("2026-11-11T10:00:00"), fire;
  const accepted = deferred();
  const scheduler = createRoleAutomationScheduler({
    source: {
      async readScheduleSnapshot() { return { revision: "1", tasks: [task], warnings: [] }; },
      subscribeChanged() { return () => {}; },
      async acquireTaskLease() { return { assertCurrent() {}, async release() {} }; }
    },
    now: () => now, setTimer(callback) { fire = callback; return {}; }, clearTimer() {},
    claim: () => true, readPending: async () => [],
    finish(runId, status, metadata) { if (status === "accepted") accepted.resolve({ runId, metadata }); },
    diagnostic(event, detail) { assert.fail(JSON.stringify({ event, detail })); },
    reconcile: (task, id, guard) => workbench.reconcile(task.rule.action, id, guard),
    deliver: (task, id, guard) => workbench.start(task.rule.action, id, guard)
  });
  t.after(() => scheduler.stop());
  await scheduler.start();
  now = new Date("2026-11-11T10:00:01");
  fire();
  const { runId, metadata } = await Promise.race([accepted.promise, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(new Error("No scheduled Workbench receipt")), 10_000);
    timeout.unref();
  })]);
  const workflowRunId = metadata.workflowRunId;
  await owner.flights.get(workflowRunId);
  assert.equal((await owner.read(workflowRunId)).state, "succeeded");
  const progress = await owner.progress(workflowRunId);
  assert.equal(progress.runId, workflowRunId);
  assert.equal(progress.terminal, true);
  assert.equal(progress.remainingNodes, 0);
  assert.equal(await fs.readFile(path.join(output, "automated.txt"), "utf8"), "automated");
  assert.equal((await workbench.reconcile(target, runId, () => {})).data.workflowRunId, workflowRunId);
  assert.equal((await workbench.start(target, runId, () => {})).data.workflowRunId, workflowRunId);
  const missing = await workbench.start({ ...target, canvasId: randomUUID() }, "missing", () => {});
  assert.equal(missing.data.workflowStatus, "rejected");
  assert.equal(missing.statusCode, 404);
});
test("shared CLI catalogue preserves the exact permitted variants and inference uses a clean workspace", async t => {
  const { owner } = await fixture(t);
  const providers = [{ id: "codex", defaultModel: "gpt-private", models: [{ id: "gpt-shared" }, { id: "gpt-private" }], imageModels: [{ id: "default" }] }];
  let resolutions = 0;
  owner.cli = {
    list: async () => ({ providers }),
    async resolve(selection, cwd, output, options) {
      resolutions++;
      assert.deepEqual(selection, { provider: "codex", model: "gpt-shared" });
      assert.deepEqual(options, { textOnly: true, isolated: true });
      assert.equal(output, undefined);
      assert.ok(path.basename(cwd).startsWith(".cli-inference-"));
      assert.deepEqual(await fs.readdir(cwd), []);
      return { executable: "fixture", argv: [], env: {}, textOnly: true };
    },
  };
  owner.runtime.launchWorkbenchProcess = ({ stdin }, output) => {
    assert.equal(stdin, "Reply once.");
    output("stdout", '{"type":"item.completed","item":{"type":"agent_message","text":"re');
    output("stdout", 'ply"}}\n{"type":"turn.completed"}');
    return { settled: Promise.resolve({ exitCode: 0 }), cancel: async () => {} };
  };
  const sharing = (kind, id) => kind === "llm" && id === "cli:codex:gpt-shared";
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true, modelSharing: sharing };
  assert.deepEqual((await owner.listCli(false, sharing)).providers, [{ id: "codex", models: [{ id: "gpt-shared" }], imageModels: [] }]);
  assert.equal((await owner.listCli(false, () => true)).providers[0].defaultModel, "gpt-private");
  assert.deepEqual((await owner.listCli()).providers, providers);
  const signal = new AbortController().signal;
  await assert.rejects(owner.generateCliText({ provider: "codex", model: "gpt-shared", input: "Reply once." }, access, signal), { status: 503 });
  owner.runtime.modelSharingAvailable = true;
  await assert.rejects(owner.generateCliText({ provider: "codex", model: "gpt-private", input: "Reply once." }, access, signal), { status: 403 });
  assert.equal(resolutions, 0);
  assert.deepEqual(await owner.generateCliText({ provider: "codex", model: "gpt-shared", input: "Reply once." }, access, signal), { text: "reply" });
  assert.equal(resolutions, 1);
  assert.deepEqual(await fs.readdir(owner.root), []);
});
test("published text CLI uses new model IDs in both the inference operation and canvas graph", async t => {
  const f = await fixture(t);
  const { owner } = f;
  const id = "fixture-text-cli";
  let model = "model-new-xhigh";
  const calls = [];
  owner.cli = { list: async () => ({ providers: [] }), resolve() { throw new Error("unexpected legacy lookup"); } };
  owner.runtime.modelSharingAvailable = true;
  owner.runtime.workbenchTextAdapters = {
    has: provider => provider === id,
    read: async () => ({ id, installed: true, ready: true, workbenchTextModel: 1, models: [{ id: model, label: "Model" }] }),
    async list() { return [await this.read()]; },
    async run(provider, selected, input, { execute }) {
      calls.push({ provider, selected, input });
      let text;
      const receipt = await execute({ executable: process.execPath, argv: [], env: {}, stdin: input }, line => { text = JSON.parse(line).response; });
      assert.equal(receipt.exitCode, 0);
      return { text };
    }
  };
  owner.runtime.launchWorkbenchProcess = ({ cwd }, output) => {
    if (calls.length === 1) assert.match(path.basename(cwd), /^\.cli-inference-/);
    else assert.equal(cwd, f.projects.projectDirectory(f.project.id));
    output("stdout", '{"response":"fixture');
    output("stdout", ' reply"}\n');
    return { settled: Promise.resolve({ exitCode: 0 }), cancel: async () => {} };
  };
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true,
    modelSharing: (kind, key) => kind === "llm" && key === `cli:${id}:${model}` };
  assert.equal((await owner.listCli(false, access.modelSharing)).providers[0].models[0].id, model);
  const body = { provider: id, model, input: "Literal text." };
  assert.deepEqual(await owner.generateCliText(body, access), { text: "fixture reply" });
  model = "model-future";
  await assert.rejects(owner.generateCliText(body, access), { status: 403 });
  const run = await f.run([{ id: "text", kind: "agent", config: {
    cli: { provider: id, model }, textOutput: true, textPrompt: "Canvas text."
  } }], [], {}, access);
  assert.equal(run.state, "succeeded");
  assert.equal(run.attempts.text.outputText, "fixture reply");
  assert.deepEqual(calls.map(({ provider, selected }) => [provider, selected]), [[id, body.model], [id, model]]);
});
test("registered API text requires local model authority and uses only the selected ID and text", async t => {
  const f = await fixture(t);
  const checks = [], calls = [];
  f.owner.modelServices = {
    async revision(id) { checks.push(id); return "model-revision"; },
    async generate({ onPreview, ...input }, signal) {
      assert.equal(typeof onPreview, "function");
      calls.push(input); assert.equal(signal.aborted, false); return "工作台 API 回复";
    },
  };
  const node = { id: "text", kind: "agent", config: {
    apiModelId: "registered-text", textOutput: true, textPrompt: "仅发送该提示词",
    context: { path: f.root },
  } };
  const denied = { assert() {}, beforeMutation() {}, modelServicesAllowed: false };
  const allowed = { ...denied, modelServicesAllowed: true };
  await assert.rejects(f.start([node], [], {}, denied), { status: 403 });
  assert.deepEqual(checks, []);
  const result = await f.run([node], [], {}, allowed);
  assert.equal(result.state, "succeeded");
  assert.equal(result.attempts.text.outputText, "工作台 API 回复");
  const resumed = await f.run([node], [], { resumeRunId: result.id }, allowed);
  assert.equal(resumed.attempts.text.outputText, result.attempts.text.outputText);
  assert.equal(resumed.attempts.text.reusedFromAttemptId, result.attempts.text.id);
  assert.deepEqual(checks, ["registered-text", "registered-text"]);
  assert.deepEqual(calls, [{ id: "registered-text", revision: "model-revision", input: "仅发送该提示词", callContext: { caller: "text", reference: result.id } }]);
  await assert.rejects(f.start([{...node, config:{...node.config, cli:{provider:"codex"}}}], [], {}, allowed), /已登记 API/);
});

for (const outcome of ["succeeded", "failed", "cancelled"]) test(`registered API text previews are temporary when the run ${outcome}`, async t => {
  const f = await fixture(t);
  const visible = deferred(), finish = deferred();
  const notices = [];
  f.owner.publish = (name, data) => {
    if (name !== "workbench.text-preview-changed") return;
    notices.push(data);
    visible.resolve();
  };
  let calls = 0;
  f.owner.modelServices = {
    async revision() { return "model-revision"; },
    async generate({ onPreview }, signal) {
      calls++;
      onPreview("首段");
      onPreview("首段和次段");
      if (outcome === "cancelled") {
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      await finish.promise;
      if (outcome === "failed") throw Error("MODEL_SERVICE_LLM_REQUEST_FAILED");
      return "最终正文";
    },
  };
  const run = await f.start([{ id:"text", kind:"agent", config:{apiModelId:"registered-text", textOutput:true, textPrompt:"测试"} }], [], {},
    { assert() {}, beforeMutation() {}, modelServicesAllowed:true });
  await visible.promise;
  assert.deepEqual(notices, [{projectId:f.project.id, canvasId:f.canvas.id}]);
  assert.deepEqual(f.owner.readTextPreviews(f.project.id, f.canvas.id), {texts:{text:"首段和次段"}});
  assert.deepEqual(f.owner.readTextPreviews(f.project.id, randomUUID()), {texts:{}});
  assert.equal((await f.owner.read(run.id)).attempts.text.outputText, undefined);
  assert.doesNotMatch(await fs.readFile(f.owner.file(run.id), "utf8"), /首段/);
  const flight = f.owner.flights.get(run.id);
  if (outcome === "cancelled") await f.owner.cancel(run.id);
  else finish.resolve();
  await flight;
  const final = await f.owner.read(run.id);
  assert.equal(final.attempts.text.state, outcome);
  assert.equal(final.attempts.text.outputText, outcome === "succeeded" ? "最终正文" : undefined);
  assert.deepEqual(f.owner.readTextPreviews(f.project.id, f.canvas.id), {texts:{}});
  assert.equal(calls, 1);
});

test("a declared command receives only this run's previous evidence and then releases the file", async t => {
  const f = await fixture(t);
  const check = { id: "check", kind: "command", config: { toolKey: "node", importedNodeId: "check", argv: ["-e", "console.log('[WARN] verified check')"] } };
  const report = { id: "report", kind: "command", config: {
    toolKey: "node", importedNodeId: "report", runEvidence: "linear",
    argv: ["-e", "const fs=require('node:fs'),p=process.env.RABI_WORKBENCH_RUN_EVIDENCE; fs.writeFileSync(process.argv[1],JSON.stringify({path:p,evidence:JSON.parse(fs.readFileSync(p))}))", path.join(f.output, "report.txt")]
  }, requirements: [{ key: "report", root: "output", path: "report.txt", type: "file", required: true, freshness: "produced" }] };
  const result = await f.run([check, report], [f.edge("check", "report")]);
  assert.equal(result.state, "succeeded");
  const written = JSON.parse(await fs.readFile(path.join(f.output, "report.txt"), "utf8"));
  assert.deepEqual(Object.keys(written.evidence.nodes), ["check"]);
  assert.match(written.evidence.nodes.check.log, /verified check/);
  await assert.rejects(fs.stat(written.path), { code: "ENOENT" });
});

test("Chinese warning reports are served with their original file name", async t => {
  const f = await fixture(t);
  const filename = "警告（审稿前）.md";
  const text = "已核验的警告";
  const node = {
    id: "report", kind: "command",
    config: { toolKey: "node", argv: ["-e", "require('node:fs').writeFileSync(process.argv[1], process.argv[2])", path.join(f.output, filename), text] },
    requirements: [{ key: "report", root: "output", path: filename, type: "file", required: true, freshness: "produced" }]
  };
  const run = await f.run([node]);
  assert.equal(run.state, "succeeded");
  const artifact = run.attempts.report.artifacts[0];
  const response = await f.owner.artifactContent(run.id, artifact.artifactId, { headers: {} });
  const disposition = response.headers["content-disposition"];
  assert.equal(response.status, 200);
  assert.equal(response.headers["content-type"], "text/plain; charset=utf-8");
  validateHeaderValue("content-disposition", disposition);
  assert.equal(decodeURIComponent(disposition.split("filename*=UTF-8''")[1]), filename);
  const chunks = [];
  for await (const chunk of response.frames) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString("utf8"), text);
});

test("real command completion requires every produced artifact, not exit zero or an old file",async t=>{
  const f=await fixture(t),node=f.command("a");
  let run=await f.run([node]);assert.equal(run.state,"succeeded");assert.equal(run.attempts.a.artifacts[0].bytes,1);
  run=await f.run([node]);assert.equal(run.state,"completed_with_errors");assert.match(run.attempts.a.reason,/产物校验失败/);
  const missing={...f.command("b"),requirements:[...f.command("b").requirements,{key:"absent",root:"output",path:"missing.txt",freshness:"produced"}]};
  run=await f.run([missing]);assert.equal(run.state,"completed_with_errors");assert.match(run.attempts.b.reason,/absent/);
});
test("diamond joins, non-gate completed edges and mandatory gate failure use one scheduler",async t=>{
  const f=await fixture(t);
  let run=await f.run([f.command("a"),f.command("b"),f.command("c"),f.command("d")],[f.edge("a","b"),f.edge("a","c"),f.edge("b","d"),f.edge("c","d")]);
  assert.equal(run.state,"succeeded");assert.ok(run.attempts.d.startedAt>=run.attempts.c.finishedAt);
  const fail={id:"bad",kind:"command",config:{toolKey:"node",argv:["-e","process.exit(1)"]}};
  run=await f.run([fail,f.command("diagnostic")],[f.edge("bad","diagnostic","completed")]);assert.equal(run.state,"completed_with_errors");assert.equal(run.attempts.diagnostic.state,"succeeded");
  run=await f.run([{...fail,gate:true},f.command("stopped")],[f.edge("bad","stopped","completed")]);assert.equal(run.state,"failed");assert.equal(run.attempts.stopped.state,"blocked");
});
test("resume reuses matching evidence and invalidates changed nodes and their descendants",async t=>{
  const f=await fixture(t),nodes=[f.command("a"),f.command("b")],edges=[f.edge("a","b")];
  const original=await f.run(nodes,edges),resumed=await f.run(nodes,edges,{resumeRunId:original.id});
  assert.equal(resumed.state,"succeeded");assert.equal(resumed.attempts.a.reusedFromAttemptId,original.attempts.a.id);assert.equal(resumed.attempts.b.reusedFromAttemptId,original.attempts.b.id);
  const changed=await f.run([f.command("a","changed"),f.command("b","changed too")],edges,{resumeRunId:resumed.id});
  assert.equal(changed.state,"succeeded");assert.equal(changed.attempts.b.reusedFromAttemptId,undefined);
});
test("single-node runs only execute the requested node and preserve prior prerequisite statuses", async t => {
  const f = await fixture(t);
  const written = (id, marker) => {
    const output = JSON.stringify(path.join(f.output, id + ".txt"));
    const node = f.command(id);
    node.config.argv = ["-e", "require('node:fs').appendFileSync(" + output + "," + JSON.stringify(marker) + ")"];
    return node;
  };
  const source = written("source", "a");
  const middle = written("middle", "b");
  middle.inputs = [{ producerNodeId: "source", artifactKey: "result" }];
  const target = written("target", "c");
  target.inputs = [{ producerNodeId: "middle", artifactKey: "result" }];
  const nodes = [source, middle, target];
  const edges = [f.edge("middle", "target")];
  const blocked = await f.run(nodes, edges, { nodeId: "target" });
  assert.deepEqual(Object.keys(blocked.attempts), ["target"]);
  assert.equal(blocked.attempts.target.state, "blocked");
  assert.match(blocked.attempts.target.reason, /前置节点「middle」/);
  const first = await f.run(nodes, edges, { nodeId: "target", upstreamMode: "rerun" });
  assert.equal(first.state, "succeeded");
  source.layout = { x: 500, y: 200 };
  const normal = await f.run(nodes, edges, { nodeId: "target" });
  assert.equal(normal.state, "succeeded");
  assert.deepEqual(Object.keys(normal.attempts), ["target"]);
  assert.equal(normal.attempts.target.inputEvidence[0].attemptId, first.attempts.middle.id);
  assert.equal(await fs.readFile(path.join(f.output, "target.txt"), "utf8"), "cc");
  assert.equal(await fs.readFile(path.join(f.output, "source.txt"), "utf8"), "a");
  assert.equal(await fs.readFile(path.join(f.output, "middle.txt"), "utf8"), "b");
  const { activity } = await f.owner.canvasActivity(f.project.id, f.canvas.id);
  assert.equal(activity.runId, normal.id);
  assert.deepEqual({ ...activity.attemptStates }, { source: "succeeded", middle: "succeeded", target: "succeeded" });
  assert.equal(activity.attemptTimes.middle.startedAt, first.attempts.middle.startedAt);
  const exact = await f.run(nodes, edges, { nodeIds: ["target"], upstreamMode: "reuse" });
  assert.deepEqual(Object.keys(exact.attempts), ["target"]);
  const force = await f.run(nodes, edges, { nodeIds: ["target"], upstreamMode: "rerun" });
  assert.equal(force.state, "succeeded");
  assert.deepEqual(Object.keys(force.attempts).sort(), ["middle", "source", "target"]);
  assert.equal(await fs.readFile(path.join(f.output, "source.txt"), "utf8"), "aa");
  assert.equal(await fs.readFile(path.join(f.output, "middle.txt"), "utf8"), "bb");
  await assert.rejects(f.start(nodes, edges, { nodeIds: ["source", "middle"], upstreamMode: "rerun" }), { status: 400 });
});
test("a stale prerequisite blocks a single-node run without starting predecessors", async t => {
  const f = await fixture(t);
  const material = path.join(f.output, "material.txt");
  await fs.writeFile(material, "before");
  const source = f.command("source");
  const output = JSON.stringify(path.join(f.output, "source.txt"));
  source.config.argv = ["-e", "const fs=require('node:fs');fs.appendFileSync(" + output + ",fs.readFileSync(" + JSON.stringify(material) + "));"];
  source.inputs = [{ ref: { root: "materials", path: "material.txt" } }];
  const target = { id:"target", kind:"command", config:{toolKey:"node", argv:["-e", "process.exit(0)"]} };
  const nodes = [source, target], edges = [f.edge("source", "target", "completed")];
  await f.run(nodes, edges, { nodeId: "target", upstreamMode: "rerun" });
  await fs.writeFile(material, "after");
  const changed = await f.run(nodes, edges, { nodeId: "target" });
  assert.deepEqual(Object.keys(changed.attempts), ["target"]);
  assert.equal(changed.attempts.target.state, "blocked");
  assert.equal(await fs.readFile(path.join(f.output, "source.txt"), "utf8"), "before");
  const next = await f.run(nodes, edges, { nodeId: "target", upstreamMode: "rerun" });
  assert.equal(next.state, "succeeded");
  assert.equal(await fs.readFile(path.join(f.output, "source.txt"), "utf8"), "beforeafter");
});

test("ordinary canvas execution fills missing dependencies, reuses good output, and resets only on request", async t => {
  const f = await fixture(t);
  const available = f.command("available"), missing = f.command("missing"), unused = f.command("unused");
  const shared = f.command("shared");
  missing.inputs = [{ producerNodeId: "shared", artifactKey: "result" }];
  const target = f.command("target");
  target.config.argv = ["-e", `require('node:fs').appendFileSync(${JSON.stringify(path.join(f.output, "target.txt"))},'x')`];
  target.inputs = [available, missing, shared].map(node => ({ producerNodeId: node.id, artifactKey: "result" }));
  const nodes = [shared, available, missing, unused, target];
  const edges = [f.edge("available", "target"), f.edge("missing", "target")];
  const ready = await f.run(nodes, edges, { nodeId: "available" });
  assert.equal(ready.attempts.available.state,"succeeded");
  const first = await f.run(nodes, edges, { nodeIds: ["target"], upstreamMode: "auto" });
  assert.equal(first.state, "succeeded");
  assert.deepEqual(Object.keys(first.attempts), ["shared", "missing", "target"]);
  assert.equal(first.attempts.target.inputEvidence[0].attemptId, ready.attempts.available.id);
  const normal = await f.run(nodes, edges, { nodeId: "target", upstreamMode: "auto" });
  assert.deepEqual(Object.keys(normal.attempts), ["target"]);
  assert.equal(normal.state, "succeeded");
  for (const node of [shared, available, missing]) {
    node.config.argv = ["-e", `require('node:fs').appendFileSync(${JSON.stringify(path.join(f.output, node.id + ".txt"))},'r')`];
  }
  const reset = await f.run(nodes, edges, { nodeId: "target", upstreamMode: "rerun" });
  assert.deepEqual(Object.keys(reset.attempts), ["shared", "available", "missing", "target"]);
  assert.equal(reset.state, "succeeded");
});

test("after a producer overwrites its output and fails, normal run and download use the verified text version", async t => {
  const f = await fixture(t);
  const source = f.command("source", "verified material");
  const consumer = { id: "consumer", kind: "agent", config: { textOutput: true, textPrompt: "Summarize", apiModelId: "fixture" },
    inputs: [{ producerNodeId: "source", artifactKey: "result" }] };
  const execution = [];
  f.owner.modelServices = { revision: async () => "fixture", generate: async ({ input }) => {
    execution.push(input);
    return "done";
  }};
  const access = { beforeMutation() {}, assert() {}, modelServicesAllowed: true };
  const nodes = [source, consumer], edges = [f.edge("source", "consumer")];
  const good = await f.run(nodes, edges, { nodeId: "source" });
  const artifact = good.attempts.source.artifacts[0];
  const file = path.join(f.output, "source.txt");
  source.config.argv = ["-e", `require('node:fs').writeFileSync(${JSON.stringify(file)},'partial');process.exit(1)`];
  const failed = await f.run(nodes, edges, { nodeId: "consumer", upstreamMode: "rerun" }, access);
  assert.equal(failed.attempts.source.state, "failed");
  assert.equal(failed.attempts.consumer.state, "blocked");
  assert.deepEqual(execution, []);
  const reused = await f.run(nodes, edges, { nodeId: "consumer", upstreamMode: "auto" }, access);
  assert.deepEqual(Object.keys(reused.attempts), ["consumer"]);
  assert.equal(reused.attempts.consumer.state, "succeeded");
  assert.equal(reused.attempts.consumer.inputEvidence[0].sha256, artifact.sha256);
  assert.match(execution[0], /verified material/);
  assert.doesNotMatch(execution[0], /partial/);
  const opened = await f.owner.artifactContent(good.id, artifact.artifactId, { headers: {} }, access);
  const pieces = [];
  for await (const chunk of opened.frames) pieces.push(chunk);
  assert.equal(Buffer.concat(pieces).toString(), "verified material");
  assert.equal(await fs.readFile(file, "utf8"), "partial");
});
test("a failed earlier check never restarts the completed prerequisite chain for a single-node run", async t => {
  const f = await fixture(t);
  const command = (id, code = 0) => ({ id, kind:"command", config:{toolKey:"node", argv:["-e", `process.exit(${code})`]} });
  const nodes = [command("check", 1), command("middle"), command("write")];
  const edges = [f.edge("check", "middle", "completed"), f.edge("middle", "write")];
  const original = await f.run(nodes, edges, { nodeId: "write", upstreamMode: "rerun" });
  assert.equal(original.attempts.check.state, "failed");
  assert.equal(original.attempts.middle.state, "succeeded");
  const only = await f.run(nodes, edges, { nodeId: "write", upstreamMode: "reuse" });
  assert.equal(only.state, "succeeded");
  assert.deepEqual(Object.keys(only.attempts), ["write"]);
  const afterFailure = await f.run(nodes, edges, { nodeId: "middle", upstreamMode: "reuse" });
  assert.equal(afterFailure.state, "succeeded");
  assert.deepEqual(Object.keys(afterFailure.attempts), ["middle"]);
  const requiresSuccess = [f.edge("check", "middle"), edges[1]];
  const afterSuccess = await f.run(nodes, requiresSuccess, { nodeId: "middle" });
  assert.equal(afterSuccess.attempts.middle.state, "blocked");
});

test("double submission is idempotent and a waiting run retains its resource lease",async t=>{
  const f=await fixture(t),saved=await f.projects.saveCanvas(f.project.id,f.canvas.id,{...f.canvas,graph:{nodes:[{id:"human",kind:"human",config:{}}],edges:[],groups:[]}}),body={id:randomUUID(),revision:saved.revision};
  const first=await f.owner.start(f.project.id,f.canvas.id,body);await f.owner.flights.get(first.id);
  assert.equal((await f.owner.start(f.project.id,f.canvas.id,body)).id,first.id);
  await assert.rejects(f.owner.start(f.project.id,f.canvas.id,{...body,id:randomUUID()}),error=>error.status===409);
  const before=await f.owner.read(first.id);assert.equal(before.state,"waiting_human");
  await f.owner.completeHuman(first.id,{nodeId:"human",attemptId:before.attempts.human.id,identity:"reviewer",evidence:{review:"approved"}});await f.owner.flights.get(first.id);
  assert.equal((await f.owner.read(first.id)).state,"succeeded");
});
test("an occupied canvas rejects a new submission before the preflight queue", { timeout: 5000 }, async t => {
  const f = await fixture(t);
  const previous = await f.run([f.command("report")]);
  const accepted = await f.start([{ id: "approval", kind: "human", config: {} }]);
  await f.owner.flights.get(accepted.id);
  const queue = deferred();
  f.owner.serial = queue.promise;
  try {
    const existing = await f.owner.start(f.project.id, f.canvas.id, { id: previous.id, revision: previous.canvasRevision });
    assert.equal(existing.id, previous.id);
    const id = randomUUID();
    await assert.rejects(
      f.owner.start(f.project.id, f.canvas.id, { id, revision: accepted.canvasRevision }),
      error => error.status === 409 && /画布仍被原运行占用/.test(error.message)
    );
    await assert.rejects(f.owner.read(id), error => error.status === 404);
  } finally {
    queue.resolve();
  }
});
test("restart preserves unknown execution locks instead of rerunning",async t=>{
  const f=await fixture(t),run=await f.run([{id:"agent",kind:"agent",config:{target:{provider:"test",sessionId:"original"}}}]);
  assert.equal(run.state,"waiting_agent");
  const next=new WorkbenchRuns(f.owner.runtime,f.projects,{jobs:new Map()},()=>{});await next.initialize();
  assert.equal((await next.read(run.id)).state,"interrupted");
  await assert.rejects(next.start(f.project.id,f.canvas.id,{id:randomUUID(),revision:run.canvasRevision}),error=>error.status===409);
});
test("selected Agent CLI receives the prompt on stdin and supplies text and fresh artifacts without a Desktop delivery", async t => {
  const f = await fixture(t);
  const target = path.join(f.output,"cli-output.txt");
  const choices = [];
  f.owner.cli = { resolve: async (selection, _cwd, _output, options) => {
    assert.equal(options.textOnly, false);
    choices.push(selection);
    return { executable: process.execPath, argv: ["cli-fixture"], cwd: f.output, env: {} };
  } };
  f.owner.runtime.agentTasks = { send() { throw new Error("CLI execution called the Desktop transport"); } };
  let launches = 0;
  f.owner.runtime.launchWorkbenchProcess = (request,output) => {
    launches++;
    assert.equal(request.cwd,f.output);
    assert.ok(request.stdin.startsWith("Write the isolated result"));
    assert.deepEqual(request.argv,["cli-fixture"]);
    const settled = (async () => {
      await fs.writeFile(target,"this run");
      const result = { type:"result", subtype:"success", result:JSON.stringify({status:"succeeded",text:"CLI answer"}) };
      await output("stdout",JSON.stringify(result)+"\n");
      return { exitCode:0, terminated:true };
    })();
    return { id:randomUUID(), settled };
  };
  const run = await f.run([{id:"cli",kind:"agent",config:{cli:{provider:"workbuddy",model:"fixture"},textPrompt:"Write the isolated result",textOutput:true},
    requirements:[{key:"output",root:"output",path:"cli-output.txt",freshness:"produced",required:true}]}]);
  assert.equal(run.state,"succeeded");
  assert.equal(run.attempts.cli.outputText,"CLI answer");
  assert.equal(run.attempts.cli.receipt.provider,"workbuddy");
  assert.equal(run.attempts.cli.artifacts.length,1);
  assert.equal(launches,1);
  assert.ok(choices.every(choice => choice.provider === "workbuddy" && choice.model === "fixture"));
});

test("an authorized WorkBuddy text node strips credentials from its receipt and logs", async t => {
  const f = await fixture(t);
  const secret = "fixture-workbuddy-secret";
  f.owner.cli = { resolve: async (_selection, _cwd, _output, options) => {
    assert.equal(options.textOnly, true);
    return {executable:process.execPath,argv:[],cwd:f.root,env:{CODEBUDDY_AUTH_TOKEN:secret},textOnly:true};
  } };
  const log = f.owner.log.bind(f.owner);
  f.owner.log = async (run,event) => {
    assert.ok(!event.text?.includes(secret));
    return log(run,event);
  };
  f.owner.runtime.launchWorkbenchProcess = (request,output) => {
    assert.match(request.stdin,/按任务书生成文字/);
    const settled = (async () => {
      await output("stderr",secret+"\n");
      const result = {type:"result",subtype:"success",result:"reply "+secret};
      await output("stdout",JSON.stringify(result)+"\n");
      return {exitCode:0,terminated:true};
    })();
    return {id:randomUUID(),settled};
  };
  const run = await f.run([{id:"cli",kind:"agent",config:{cli:{provider:"workbuddy",model:"fixture"},textPrompt:"Example",textOutput:true},requirements:[]}]);
  assert.equal(run.state,"succeeded");
  assert.equal(run.attempts.cli.outputText,"reply [redacted]");
});

test("a CLI agent that finished its answer keeps the result even when the driver exits non-zero", async t => {
  // Codex CLI exits 1 whenever any command it ran inside the turn failed, even though
  // the model produced a completed answer. The task's own status field is the contract,
  // so a non-zero driver exit must not throw away a finished answer and its artifacts.
  const f = await fixture(t);
  const target = path.join(f.output, "cli-nonzero.txt");
  f.owner.cli = { resolve: async () => ({ executable: process.execPath, argv: ["cli-fixture"], cwd: f.output, env: {} }) };
  f.owner.runtime.agentTasks = { send() { throw new Error("CLI execution called the Desktop transport"); } };
  f.owner.runtime.launchWorkbenchProcess = (_request, output) => {
    const settled = (async () => {
      await fs.writeFile(target, "written before the driver failed");
      const answer = { type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ status: "succeeded", text: "已写出" }) } };
      await output("stdout", JSON.stringify(answer) + "\n");
      await output("stdout", JSON.stringify({ type: "turn.completed" }) + "\n");
      return { exitCode: 1, terminated: true };
    })();
    return { id: randomUUID(), settled };
  };
  const run = await f.run([{ id: "cli", kind: "agent", config: { cli: { provider: "codex", model: "fixture" }, textPrompt: "写一份结果", textOutput: true },
    requirements: [{ key: "output", root: "output", path: "cli-nonzero.txt", freshness: "produced", required: true }] }]);
  assert.equal(run.state, "succeeded");
  assert.equal(run.attempts.cli.outputText, "已写出");
  assert.equal(run.attempts.cli.artifacts.length, 1);
});

test("a Codex config startup error is shown in the node failure receipt", async t => {
  const f = await fixture(t);
  f.owner.cli = { resolve: async () => ({ executable: process.execPath, argv: ["cli-fixture"], cwd: f.output, env: {} }) };
  f.owner.runtime.launchWorkbenchProcess = (_request, output) => ({
    id: randomUUID(),
    settled: (async () => {
      await output("stderr", "Error loading config.toml: model_providers.missing: provider name must not be empty\n");
      return { exitCode: 1, terminated: true };
    })(),
  });
  const run = await f.run([{ id: "cli", kind: "agent", config: { cli: { provider: "codex" }, textPrompt: "Fixture prompt" } }]);
  assert.equal(run.state, "completed_with_errors");
  assert.equal(run.attempts.cli.reason, "Codex CLI 无法读取 config.toml。请查看本次运行日志中的配置错误。");
  const results = await f.owner.cliRunResults(run.id);
  assert.ok(results.results.cli.lines.some(line => line.stream === "stderr" && line.text.includes("provider name must not be empty")));
});

test("Agent reply artifacts follow Auto, Include and Exclude on each turn", async t => {
  const f = await fixture(t);
  const key = "agent-final-reply";
  const rounds = [
    { input: "Describe a cat", reply: "A tabby is sleeping.", file: false, mode: undefined, keys: [key] },
    { input: "Write it to a file", reply: "A sleeping tabby.", file: true, mode: undefined, keys: ["result"] },
    { input: "Include both", reply: "A sleeping kitten.", file: true, mode: "include", keys: ["result", key] },
    { input: "Leave it in chat", reply: "A quiet kitten.", file: false, mode: "exclude", keys: [] },
  ];
  let prompt;
  f.owner.cli = { resolve: async () => ({ executable: process.execPath, argv: ["cli-fixture"], cwd: f.output, env: {} }) };
  let turn;
  f.owner.runtime.launchWorkbenchProcess = (request, output) => ({
    id: randomUUID(),
    settled: (async () => {
      prompt = request.stdin;
      if (turn.file) await fs.writeFile(path.join(f.output, "result.txt"), turn.reply);
      await output("stdout", JSON.stringify({ type: "item.completed", item: { type: "agent_message",
        text: JSON.stringify({ status: "succeeded", text: turn.reply }) } }) + "\n");
      await output("stdout", '{"type":"turn.completed"}\n');
      return { exitCode: 0, terminated: true };
    })(),
  });
  const artifacts = [];
  for (const round of rounds) {
    turn = round;
    const run = await f.run([{ id: "agent", kind: "agent", config: { cli: { provider: "codex" },
      textPrompt: round.input, finalReplyArtifact: round.mode, multiTurn: true,
      ...(artifacts.length ? { conversation: [{ role: "assistant", text: rounds[0].reply }] } : {}) },
      requirements: round.file ? [{ key: "result", root: "output", path: "result.txt", freshness: "produced", required: true }] : [] }]);
    assert.equal(run.state, "succeeded");
    assert.match(prompt, new RegExp(round.input));
    assert.equal(run.attempts.agent.receipt.agentReply, round.reply);
    assert.deepEqual(run.attempts.agent.artifacts.map(file => file.key), round.keys);
    const reply = run.attempts.agent.artifacts.find(file => file.key === key);
    if (reply) {
      const file = await f.owner.runArtifact(run.id, reply.artifactId);
      artifacts.push(path.join(file.root, file.artifact.path));
    }
  }
  assert.match(prompt, /A tabby is sleeping/);
  assert.equal(await fs.readFile(artifacts[0], "utf8"), rounds[0].reply);
});

test("long Agent CLI prompts and structured replies reach the run and archive intact", async t => {
  const f = await fixture(t);
  const textPrompt = "请给出完整正文。" + "原".repeat(21000) + "输入结尾";
  const reply = "回".repeat(520000) + "回复结尾";
  f.owner.cli = { resolve: async () => ({ executable: process.execPath, argv: ["cli-fixture"], cwd: f.output, env: {} }) };
  f.owner.runtime.launchWorkbenchProcess = (request, output) => ({
    id: randomUUID(),
    settled: (async () => {
      assert.ok(request.stdin.includes(textPrompt));
      const event = JSON.stringify({ type: "item.completed", item: {
        type: "agent_message", text: JSON.stringify({ status: "succeeded", text: reply }),
      } });
      for (let offset = 0; offset < event.length; offset += 50000) {
        await output("stdout", event.slice(offset, offset + 50000));
      }
      await output("stdout", '\n{"type":"turn.completed"}\n');
      return { exitCode: 0, terminated: true };
    })(),
  });
  const run = await f.run([{ id: "cli", kind: "agent", config: { cli: { provider: "codex" }, textPrompt } }]);
  assert.equal(run.state, "succeeded");
  assert.equal(run.attempts.cli.receipt.agentReply, reply);
  const artifact = run.attempts.cli.artifacts.find(row => row.key === "agent-final-reply");
  assert.ok(artifact);
  const file = await f.owner.runArtifact(run.id, artifact.artifactId);
  assert.equal(await fs.readFile(path.join(file.root, file.artifact.path), "utf8"), reply);
});

test("a native tool command still fails the node when it exits non-zero", async t => {
  // The relaxation above is scoped to CLI drivers: a plain command's exit code stays
  // authoritative, otherwise a broken tool would silently count as success.
  const f = await fixture(t);
  const run = await f.run([{ id: "cmd", kind: "command",
    config: { toolKey: "node", argv: ["-e", "process.exit(3)"] }, requirements: [] }]);
  assert.equal(run.state, "completed_with_errors");
  assert.equal(run.attempts.cmd.state, "failed");
  assert.match(run.attempts.cmd.reason, /命令退出码：3/);
});

test("Agent delivery uncertainty queries the same request and requires a formal completion",async t=>{
  const f=await fixture(t);await fs.writeFile(path.join(f.output,"brief.txt"),"示例任务书");let sends=0,completed=false,requestId;
  f.owner.runtime.agentTasks={send:async request=>{sends++;requestId=request.deliveryId;assert.equal(request.threadId,"exact-task");throw new Error("response lost");},inspect:async id=>{
    assert.equal(id,requestId);return completed?{deliveryId:"native-receipt",request:{id:"native-request",status:"responded",response:{by:{threadId:"exact-task",agentAdapter:"test"},result:JSON.stringify({status:"succeeded",text:"本轮回复"})}}}:{state:"accepted",request:{status:"awaiting_response"}};
  }};
  const run=await f.run([{id:"agent",kind:"agent",config:{target:{threadId:"exact-task",agentAdapter:"test"},source:{sourceThreadId:"source",sourceAgentType:"codex",threadId:"must-not-override-target"},briefRef:{root:"output",path:"brief.txt"}}}]);
  assert.equal(run.state,"running");assert.equal(sends,1);
  assert.equal(run.attempts.agent.reason,"original_agent_completion_pending");
  await f.owner.refresh(run.id);await f.owner.flights.get(run.id);assert.equal(sends,1);
  completed=true;await f.owner.refresh(run.id);await f.owner.flights.get(run.id);
  const finished=await f.owner.read(run.id);
  assert.equal(finished.state,"succeeded");assert.equal(sends,1);
  assert.equal(finished.attempts.agent.reason,undefined);
  assert.equal(finished.attempts.agent.receipt.agentReply,"本轮回复");
  assert.equal(finished.attempts.agent.artifacts[0]?.key,"agent-final-reply");
});

test("a proven unsent Agent request can be recovered on an explicit refresh", async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.output, "brief.txt"), "原任务书");
  const sends = [];
  const deliveryId = "native-delivery";
  const requestId = "native-request";
  let inspected = { deliveryId, state: "prepared", request: { id: requestId, status: "pending_delivery" } };
  f.owner.runtime.agentTasks = {
    async send(request) {
      sends.push(request);
      if (sends.length === 1) return {
        statusCode: 503,
        data: {
          delivery: { deliveryId, status: "prepared", retryable: true },
          communication: { deliveryId, requestId },
          error: { stage: "target_verification" },
        },
      };
      inspected = { deliveryId, state: "accepted", request: { id: requestId, status: "awaiting_response" } };
      return { statusCode: 200, data: { status: "delivered" } };
    },
    async inspect(attemptId) {
      assert.equal(attemptId, sends[0].deliveryId);
      return inspected;
    },
  };
  const node = { id: "agent", kind: "agent", config: {
    target: { threadId: "original", agentAdapter: "test" },
    source: { sourceThreadId: "source", sourceAgentType: "codex" },
    briefRef: { root: "output", path: "brief.txt" },
  } };
  const original = await f.run([node]);
  assert.equal(original.state, "waiting_agent");
  assert.match(original.attempts.agent.reason, /尚未送达/);
  await f.owner.pump(f.owner.runs.get(original.id));
  assert.equal(sends.length, 1, "background observation cannot resend");

  inspected = { ...inspected, deliveryId: "different-owner-receipt" };
  await f.owner.refresh(original.id);
  await f.owner.flights.get(original.id);
  assert.equal(sends.length, 1, "the previous result cannot authorize a different receipt");

  inspected = { ...inspected, deliveryId };
  await fs.writeFile(path.join(f.output, "brief.txt"), "变更后的任务书");
  await f.owner.refresh(original.id);
  await f.owner.flights.get(original.id);
  assert.equal(sends.length, 1, "the original identifier cannot authorize a changed prompt");
  assert.match((await f.owner.read(original.id)).attempts.agent.reason, /原任务书内容已变化/);

  await fs.writeFile(path.join(f.output, "brief.txt"), "原任务书");
  await f.owner.refresh(original.id);
  await f.owner.flights.get(original.id);
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[1], sends[0]);
  assert.equal((await f.owner.read(original.id)).attempts.agent.state, "running");

  inspected = { deliveryId, state: "accepted", request: {
    id: requestId, status: "responded",
    response: { by: { threadId: "original", agentAdapter: "test" }, result: '{"status":"succeeded"}' },
  } };
  await f.owner.refresh(original.id);
  await f.owner.flights.get(original.id);
  const finished = await f.owner.read(original.id);
  assert.equal(finished.state, "succeeded");
  assert.equal(finished.attempts.agent.receipt.requestId, requestId);
  assert.equal(sends.length, 2);
});

test("an invalid formal Agent result fails the gate and releases the run for retry", async t => {
  for (const result of ["unstructured text", '{"status":"unknown"}']) {
    await t.test(result, async t => {
      const f = await fixture(t);
      let response, sendCount = 0;
      f.owner.runtime.agentTasks = {
        async send(request) {
          sendCount++;
          assert.match(request.responseInstruction, /submit the result field for this request/);
        },
        async inspect(deliveryId) {
          const request = response === undefined ? { status: "awaiting_response" } : {
            id: deliveryId, status: "responded",
            response: { by: { threadId: "target", agentAdapter: "test" }, result: response }
          };
          return { deliveryId, request };
        }
      };
      const agent = { id: "agent", kind: "agent", gate: true, config: {
        target: { threadId: "target", agentAdapter: "test" },
        source: { sourceThreadId: "source", sourceAgentType: "codex" },
        textPrompt: "Return the fixture result."
      } };
      const run = await f.run([agent, f.command("downstream")], [f.edge("agent", "downstream")]);
      assert.equal(run.state, "running");

      response = result;
      await f.owner.refresh(run.id);
      await f.owner.flights.get(run.id);
      const failed = await f.owner.read(run.id);
      assert.equal(failed.state, "failed");
      assert.equal(failed.attempts.agent.state, "failed");
      assert.equal(failed.attempts.agent.reason, "structured_completion_receipt_required");
      assert.equal(failed.attempts.downstream.state, "blocked");
      assert.equal(sendCount, 1);
      await assert.rejects(fs.stat(path.join(f.output, "downstream.txt")), { code: "ENOENT" });

      response = '{"status":"succeeded"}';
      const retry = await f.owner.start(f.project.id, f.canvas.id, { id: randomUUID(), revision: run.canvasRevision });
      await f.owner.flights.get(retry.id);
      assert.equal((await f.owner.read(retry.id)).state, "succeeded");
      assert.equal(sendCount, 2);
      assert.equal(await fs.readFile(path.join(f.output, "downstream.txt"), "utf8"), "downstream");
    });
  }
});
test("cancellation waits for real command exit and keeps the durable result",async t=>{
  const f=await fixture(t),saved=await f.projects.saveCanvas(f.project.id,f.canvas.id,{...f.canvas,graph:{nodes:[{id:"long",kind:"command",config:{toolKey:"node",argv:["-e","setTimeout(()=>{},60000)"]}}],edges:[],groups:[]}});
  const run=await f.owner.start(f.project.id,f.canvas.id,{id:randomUUID(),revision:saved.revision});
  for(let tries=0;tries<50&&!f.owner.processes.size;tries++)await new Promise(resolve=>setTimeout(resolve,10));
  const stopped=await f.owner.cancel(run.id);await f.owner.flights.get(run.id);
  assert.equal(stopped.state,"cancelled");assert.equal((await f.owner.read(run.id)).state,"cancelled");
});
test("a command lease save failure waits for its original process before allowing another writer", async t => {
  const f = await fixture(t);
  const abortRequested = deferred(), exited = deferred(), failureSeen = deferred();
  let saveFailed = false;
  f.owner.runtime.launchWorkbenchProcess = () => ({ id: randomUUID(), settled: exited.promise,
    cancel: async () => { abortRequested.resolve(true); await exited.promise; } });
  const persist = f.owner.persist.bind(f.owner);
  f.owner.persist = async run => {
    if (!saveFailed && run.attempts.long?.leaseId) {
      saveFailed = true;
      failureSeen.resolve();
      throw new Error("fixture disk failure after launch");
    }
    return persist(run);
  };
  const node = { ...f.command("long"), resourceKey: "production" };
  const run = await f.start([node]);
  try {
    await failureSeen.promise;
    const terminatedBeforeUnlock = await Promise.race([f.owner.flights.get(run.id).then(() => false), abortRequested.promise]);
    assert.equal(terminatedBeforeUnlock, true, "the writer must stay locked until the original process exits");
    assert.ok((await fs.readdir(path.join(f.owner.root, "locks"))).length > 0);
    await assert.rejects(f.owner.start(f.project.id, f.canvas.id, { id: randomUUID(), revision: run.canvasRevision }), error => error.status === 409);
  } finally {
    exited.resolve({ exitCode: null, terminated: true });
    await f.owner.flights.get(run.id);
  }
  const result = await f.owner.read(run.id);
  assert.equal(result.attempts.long.state, "failed");
  assert.match(result.attempts.long.reason, /fixture disk failure after launch/);
  assert.deepEqual(await fs.readdir(path.join(f.owner.root, "locks")), []);
});

test("recovery retains the original command lock until the host proves its exact older job empty", async t => {
  const f = await fixture(t);
  const launched = deferred();
  const settled = deferred();
  const leaseId = randomUUID();
  f.owner.runtime.launchWorkbenchProcess = () => {
    launched.resolve();
    return { id: leaseId, settled: settled.promise, cancel: async () => settled.resolve({ exitCode: null, terminated: true }) };
  };
  const run = await f.start([{ ...f.command("long"), resourceKey: "production" }]);
  await launched.promise;
  const attempt = f.owner.runs.get(run.id).attempts.long;
  await f.owner.writes.get(run.id);
  const file = f.owner.file(run.id);
  const stored = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(stored.attempts.long.leaseId, leaseId);
  stored.cancelRequested = true;
  stored.state = "cancelling";
  stored.attempts.long.state = "interrupted";
  stored.attempts.long.uncertain = true;
  await fs.writeFile(file, JSON.stringify(stored));
  const current = { ...f.owner.runtime, generation: "new-generation",
    launchWorkbenchProcess: () => assert.fail("reconciliation must not launch anything"),
    queryWorkbenchProcess: () => ({ state: "unknown" }) };
  const recovered = new WorkbenchRuns(current, f.projects, { jobs: new Map() }, () => {});
  await recovered.initialize();
  assert.equal((await recovered.read(run.id)).state, "cancelling");
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), stored);
  await assert.rejects(recovered.start(f.project.id, f.canvas.id, {
    id: randomUUID(), revision: run.canvasRevision,
  }), error => error.status === 409);
  assert.equal((await recovered.refresh(run.id)).state, "cancelling");
  const query = { generation: run.generation, machineId: run.machineId, attemptId: attempt.id, leaseId, startedAt: attempt.startedAt };
  // A live registry observation also needs to match the original generation and lease.
  current.queryWorkbenchProcess = () => ({ state: "exited", leaseId });
  assert.equal((await recovered.refresh(run.id)).state, "cancelling");
  current.queryWorkbenchProcess = () => ({ state: "unknown" });
  const evidence = { kind: "host_generation_job_empty", ...query, hostOperationId: "old-host-operation", stoppedAt: new Date().toISOString() };
  current.queryWorkbenchProcessRetirement = async () => ({ ...evidence, stoppedAt: "9999-12-31T00:00:00Z" });
  assert.equal((await recovered.refresh(run.id)).state, "cancelling");
  current.queryWorkbenchProcessRetirement = async input => {
    assert.deepEqual(input, query);
    return { ...evidence, leaseId: "another-lease" };
  };
  assert.equal((await recovered.refresh(run.id)).state, "cancelling");
  current.queryWorkbenchProcessRetirement = async input => {
    assert.deepEqual(input, query);
    return evidence;
  };
  const result = await recovered.refresh(run.id);
  assert.equal(result.state, "cancelled");
  assert.deepEqual(result.attempts.long.cancellationEvidence, evidence);
  assert.equal(result.attempts.long.exitCode, undefined);
  assert.deepEqual(await fs.readdir(path.join(recovered.root, "locks")), []);
  assert.deepEqual((await recovered.refresh(run.id)).attempts.long.cancellationEvidence, evidence);
});

test("independent branches overlap by default while shared resource keys serialize",async t=>{
  const f=await fixture(t);let active=0,maximum=0;const launch=f.owner.runtime.launchWorkbenchProcess;
  f.owner.runtime.launchWorkbenchProcess=(...args)=>{active++;maximum=Math.max(active,maximum);const process=launch(...args);process.settled.finally(()=>active--);return process;};
  const nodes=["a","b","c"].map(id=>({id,kind:"command",resourceKey:id==="c"?"other":"shared",config:{toolKey:"node",argv:["-e","setTimeout(()=>{},100)"]}}));
  const result=await f.run(nodes,[]);assert.equal(result.state,"succeeded");assert.equal(maximum,2);assert.ok(result.attempts.b.startedAt>=result.attempts.a.finishedAt);
});
test("media card aliases participate in dependency order and mixed-cycle validation within the selection", () => {
  const snapshot = {graph:{nodes:[{id:"image-step",config:{legacyCardId:"image-card"}},{id:"text",config:{}}]},
    mediaLinks:[{from:"image-card",to:"text"}]};
  const incoming = new Map([["image-step",[]],["text",[]]]);
  assert.deepEqual([...scopedDependencies(snapshot, ["text","image-step"], incoming).get("text")], ["image-step"]);
  incoming.get("image-step").push({from:"text"});
  assert.throws(() => scopedDependencies(snapshot, ["text","image-step"], incoming), {status:409});
  assert.deepEqual([...scopedDependencies(snapshot, ["text"], incoming).get("text")], []);
});
test("a failed gate in a selection leaves an independent human branch available to finish", async t => {
  const f = await fixture(t);
  const nodes = [{id:"bad",kind:"command",gate:true,config:{toolKey:"node",argv:["-e","process.exit(1)"]}},
    {id:"review",kind:"human",config:{}}, f.command("tail")];
  const result = await f.run(nodes, [f.edge("review","tail")], {nodeIds:nodes.map(node=>node.id)});
  assert.equal(result.state,"waiting_human");
  await f.owner.completeHuman(result.id,{nodeId:"review",attemptId:result.attempts.review.id,identity:"test"});
  await f.owner.flights.get(result.id);
  const completed = await f.owner.read(result.id);
  assert.equal(completed.attempts.tail.state,"succeeded");
  assert.equal(completed.state,"failed");
});
test("a successor starts as soon as its own parent finishes, including after human confirmation", async t => {
  const f = await fixture(t);
  const releaseSlow = deferred(), startedSlow = deferred(), startedTail = deferred();
  f.owner.runtime.launchWorkbenchProcess = ({argv}) => {
    const slow = argv.includes("slow");
    (slow ? startedSlow : startedTail).resolve();
    return {id:randomUUID(), settled:(slow ? releaseSlow.promise : Promise.resolve()).then(() => ({exitCode:0,terminated:true})),
      cancel:async () => { releaseSlow.resolve(); }};
  };
  const command = id => ({id, kind:"command", config:{toolKey:"node",argv:[id]}});
  const run = await f.start([{id:"approval",kind:"human",config:{}}, command("tail"), command("slow")], [f.edge("approval","tail")]);
  const flight = f.owner.flights.get(run.id);
  const deadline = AbortSignal.timeout(5000);
  const timedOut = new Promise((_,reject) => deadline.addEventListener("abort", () => reject(Error("successor waited for independent branch"))));
  try {
    await Promise.race([startedSlow.promise, timedOut]);
    while ((await f.owner.read(run.id)).attempts.approval.state !== "waiting_human") {
      deadline.throwIfAborted();
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    await f.owner.completeHuman(run.id,{nodeId:"approval",attemptId:run.attempts.approval.id,identity:"test"});
    await Promise.race([startedTail.promise,timedOut]);
    assert.equal((await f.owner.read(run.id)).attempts.slow.state,"running");
  } finally {
    releaseSlow.resolve();
    await flight;
  }
  assert.equal((await f.owner.read(run.id)).state,"succeeded");
});
test("a new command template executes by changing definition data only",async t=>{
  const f=await fixture(t),command=f.command("templated");f.projects.definition=structuredClone(f.projects.definition);
  f.projects.definition.templates.push({id:"example-command",version:1,kind:"command",config:command.config,requirements:command.requirements});
  const result=await f.run([{id:"template-instance",kind:"command",template:{id:"example-command",version:1},config:{}}]);
  assert.equal(result.state,"succeeded");assert.equal(result.snapshot.graph.nodes[0].config.toolKey,"node");
});
test("generate nodes dispatch once through the original media job owner and await its completion",async t=>{
  const f=await fixture(t);let submissions=0;
  f.owner.media.catalog={states:{queued:{terminal:false},succeeded:{terminal:true}}};
  f.owner.media.submit=async()=>{submissions++;const job={id:randomUUID(),status:"queued"};f.owner.media.jobs.set(job.id,job);setTimeout(()=>{job.status="succeeded";f.owner.onMediaChanged(job.id);},20);return job;};
  const result=await f.run([{id:"generate",kind:"generate",config:{legacyCardId:"image-card",mediaKind:"image",command:{model:"fixture",prompt:"example"}}}]);
  assert.equal(result.state,"succeeded");assert.equal(submissions,1);assert.ok(result.attempts.generate.receipt.jobId);
});
test("workflow CLI image nodes require admission and keep it on the accepted run",async t=>{
  const f=await fixture(t);
  const node={id:"image",kind:"generate",config:{command:{model:"cli:codex:default",prompt:"fixture"}}};
  let submissions=0;
  f.owner.media.catalog={states:{succeeded:{terminal:true}}};
  f.owner.media.submit=async(command,key,access,options)=>{
    assert.equal(command.model,node.config.command.model);
    assert.equal(access,undefined);
    assert.equal(options.cliImageAllowed,true);
    submissions++;
    const job={id:randomUUID(),status:"succeeded"};
    f.owner.media.jobs.set(job.id,job);
    return job;
  };
  await assert.rejects(f.start([node]),error=>error.status===403);
  assert.equal(submissions,0);
  const access={assert(){},beforeMutation(){},cliImageAllowed:true};
  const run=await f.run([node],[],{},access);
  assert.equal(run.state,"succeeded");
  assert.equal(submissions,1);
});
test("hosted video admission uses the selected record and only trusted model authority",async t=>{
  const f=await fixture(t), calls=[];
  const command={model:'api:configured-record',prompt:'fixture',duration:1,resolution:'480p竖'};
  const node={id:'clip',kind:'generate',config:{command}};
  const allowed={assert(){},beforeMutation(){},modelServicesAllowed:true};
  let listed=0;
  f.owner.media.videoModels={async listModels(){listed++;return [{id:'configured-record',model:'minimax_h3_lightx2v_no_pic',providerType:'autodl-comfyui'}];}};
  f.owner.media.catalog={states:{succeeded:{terminal:true}}};
  f.owner.media.submit=async(input,key,access,options)=>{calls.push({input,options});const job={id:randomUUID(),status:'succeeded'};f.owner.media.jobs.set(job.id,job);return job;};
  await assert.rejects(f.start([node],[],{modelServicesAllowed:true}),{status:403});
  assert.equal(listed,0);
  await assert.rejects(f.start([{...node,config:{command:{...command,model:'api:minimax_h3_lightx2v_no_pic'}}}],[],{},allowed),{status:400});
  await assert.rejects(f.start([{...node,config:{command,deviceId:'other'}}],[],{},allowed),{status:400});
  await assert.rejects(f.start([{...node,config:{command:{...command,duration:-1}}}],[],{},allowed),{status:400});
  assert.equal(calls.length,0);
  const run = await f.run([node], [], {}, allowed);
  assert.equal(run.state, "succeeded");
  assert.deepEqual(calls,[{input:{model:command.model,workflowId:'minimax_h3_lightx2v_no_pic',parameters:{prompt:command.prompt,duration:1,resolution:command.resolution}},options:{deviceId:'',modelServicesAllowed:true,modelCall:{source:"workbench",caller:"clip",reference:run.id}}}]);
});
test('hosted media link maps only a matching public asset to its named workflow input',async t=>{
  const f=await fixture(t), workflowId='minimax_h3_adl_int8', access={assert(){},beforeMutation(){},modelServicesAllowed:true};
  const mediaUrl='http://media.example.org/ref.png';
  const asset={id:'source',kind:'asset',config:{legacyCardId:'source',mediaKind:'image',providerUrl:mediaUrl}};
  const clip={id:'clip',kind:'generate',config:{legacyCardId:'clip',mediaKind:'video',command:{model:'api:configured',workflowId,parameters:{prompt:'test'}}}};
  const canvas={...f.canvas,graph:{nodes:[asset,clip],edges:[],groups:[]},mediaLinks:[{from:'source',to:'clip',parameter:'ref_image_0'}]};
  const saved=await f.projects.saveCanvas(f.project.id,canvas.id,canvas);
  f.owner.media.videoModels={listModels:async()=>[{id:'configured',model:workflowId}]};
  const calls=[];f.owner.media.catalog={states:{succeeded:{terminal:true}}};
  f.owner.media.submit=async command=>{calls.push(command);const job={id:randomUUID(),status:'succeeded'};f.owner.media.jobs.set(job.id,job);return job;};
  const start=revision=>f.owner.start(f.project.id,canvas.id,{revision,id:randomUUID()},access);
  const run=await start(saved.revision);await f.owner.flights.get(run.id);
  assert.equal(calls.length,1,JSON.stringify(await f.owner.read(run.id)));assert.equal(calls[0].parameters.ref_image_0,mediaUrl);
  const conflicting=structuredClone(canvas);conflicting.graph.nodes[1].config.command.parameters.ref_image_0=mediaUrl;
  await assert.rejects(f.projects.saveCanvas(f.project.id,canvas.id,{...conflicting,revision:saved.revision}),/ref_image_0.*解除连线/);
  asset.config.mediaKind='audio';const mismatch=await f.projects.saveCanvas(f.project.id,canvas.id,{...canvas,revision:saved.revision});
  await assert.rejects(start(mismatch.revision),/类型/);assert.equal(calls.length,1);
});
test("environment references are redacted across stdout chunk boundaries",async t=>{
  const f=await fixture(t),secret="fixture-only-value-that-must-not-be-logged",previous=process.env.WORKBENCH_TEST_SECRET;
  process.env.WORKBENCH_TEST_SECRET=secret;t.after(()=>{if(previous===undefined)delete process.env.WORKBENCH_TEST_SECRET;else process.env.WORKBENCH_TEST_SECRET=previous;});
  const binding=(await f.owner.runtime.workbenchBindings()).workspaces.test;binding.tools.node.envRefs={WORKBENCH_TEST_SECRET:"WORKBENCH_TEST_SECRET"};
  const run=await f.run([{id:"log",kind:"command",config:{toolKey:"node",argv:["-e","const value=process.env.WORKBENCH_TEST_SECRET;process.stdout.write(value.slice(0,10));setTimeout(()=>console.log(value.slice(10)),10)"]}}]);
  assert.equal(run.state,"succeeded");const logs=await f.owner.logs(run.id);const text=logs.entries.map(row=>row.text).join("\n");assert.ok(!text.includes(secret));assert.match(text,/redacted/);
});
test("an unreadable original run is isolated without releasing its resource lock",async t=>{
  const f=await fixture(t),run=await f.run([{id:"agent",kind:"agent",config:{}}]);
  await fs.writeFile(f.owner.file(run.id),"{broken record");
  const recovered=new WorkbenchRuns(f.owner.runtime,f.projects,{jobs:new Map()},()=>{});await recovered.initialize();
  assert.ok(recovered.recordIssues.some(issue=>issue.id===run.id));
  await assert.rejects(recovered.read(run.id),error=>error.status===409);
  await assert.rejects(recovered.start(f.project.id,f.canvas.id,{id:randomUUID(),revision:run.canvasRevision}),error=>error.status===409);
});
test("cancellation during asynchronous preparation prevents every undispatched side effect",async t=>{
  for(const boundary of ["input fingerprint","artifact baseline","command validation","running persistence","agent brief","agent persistence","media persistence"])await t.test(boundary,async t=>{
    const f=await fixture(t),entered=deferred(),resume=deferred();t.after(()=>resume.resolve());
    let launches=0,sends=0,submissions=0,paused=false;
    f.owner.runtime.launchWorkbenchProcess=()=>{launches++;return{id:randomUUID(),settled:Promise.resolve({exitCode:0}),cancel:async()=>{}};};
    f.owner.runtime.agentTasks={send:async()=>{sends++;return{};},inspect:async()=>({request:{status:"awaiting_response"}})};
    f.owner.media.submit=async()=>{submissions++;return{id:"unexpected-job",status:"succeeded"};};
    f.owner.media.jobs.set("unexpected-job",{id:"unexpected-job",status:"succeeded"});
    const pause=async()=>{paused=true;entered.resolve();await resume.promise;};
    const node={id:"work",kind:"command",config:{toolKey:"node",argv:[]}};
    const input=path.join(f.output,"input.txt");await fs.writeFile(input,"fixture input");
    const canonicalInput=await fs.realpath(input);
    if(boundary==="input fingerprint" || boundary==="artifact baseline") {
      if(boundary==="input fingerprint")node.inputs=[{ref:{root:"output",path:"input.txt"}}];
      else node.requirements=[{key:"existing",root:"output",path:"input.txt",freshness:"reused"}];
      const open=fs.open;let reads=0;
      t.mock.method(fs,"open",async(file,...args)=>{
        if(file===canonicalInput && ++reads===(boundary==="input fingerprint"?2:1))await pause();
        return open(file,...args);
      });
    }
    if(boundary==="command validation")f.owner.runtime.validateWorkbenchExecutable=pause;
    if(boundary.startsWith("agent")) {
      node.kind="agent";node.config={target:{threadId:"original-target",agentAdapter:"test"},source:{sourceThreadId:"source",sourceAgentType:"codex"},briefRef:{root:"output",path:"input.txt"}};
      if(boundary==="agent brief") {
        const readFile=fs.readFile;
        t.mock.method(fs,"readFile",async(file,...args)=>{if(file===canonicalInput&&!paused)await pause();return readFile(file,...args);});
      }
    }
    if(boundary==="media persistence") {node.kind="generate";node.config={command:{model:"fixture",prompt:"example"}};}
    if(boundary.endsWith("persistence")) {
      const persist=f.owner.persist.bind(f.owner);
      f.owner.persist=async run=>{
        await persist(run);
        const attempt=run.attempts.work;
        const matches=boundary==="agent persistence"?attempt.dispatchStarted:boundary==="media persistence"?attempt.mediaRequestStarted:attempt.state==="running";
        if(matches&&!paused)await pause();
      };
    }
    const run=await f.start([node]);await entered.promise;
    await f.owner.cancel(run.id);resume.resolve();await f.owner.flights.get(run.id);
    assert.deepEqual({launches,sends,submissions},{launches:0,sends:0,submissions:0});
    const stopped=await f.owner.read(run.id);assert.equal(stopped.state,"cancelled");assert.equal(stopped.attempts.work.state,"cancelled");
    assert.ok(!stopped.attempts.work.uncertain);
    assert.deepEqual(await fs.readdir(path.join(f.owner.root,"locks")),[]);
  });
});
test("cancel returns while original Agent and media submissions are in flight and retains their locks",async t=>{
  for(const kind of ["agent","generate"])await t.test(kind,async t=>{
    const f=await fixture(t),entered=deferred(),resume=deferred();t.after(()=>resume.resolve());
    let completed=false,calls=0;
    const node={id:"work",kind,config:{}};
    if(kind==="agent") {
      await fs.writeFile(path.join(f.output,"brief.txt"),"fixture brief");
      node.config={target:{threadId:"original-target",agentAdapter:"test"},source:{sourceThreadId:"source",sourceAgentType:"codex"},briefRef:{root:"output",path:"brief.txt"}};
      f.owner.runtime.agentTasks={send:async()=>{calls++;entered.resolve();await resume.promise;return{};},inspect:async()=>({request:{status:completed?"responded":"awaiting_response"}})};
    } else {
      node.config={command:{model:"fixture",prompt:"example"}};
      f.owner.media.catalog={states:{running:{terminal:false},succeeded:{terminal:true}}};
      f.owner.media.submit=async()=>{calls++;entered.resolve();await resume.promise;const job={id:"original-job",status:"running"};f.owner.media.jobs.set(job.id,job);return job;};
      f.owner.media.cancel=async()=>{throw Object.assign(new Error("original job is running"),{status:409});};
    }
    const run=await f.start([node]);await entered.promise;
    assert.equal((await f.owner.cancel(run.id)).state,"cancelling");
    assert.ok((await fs.readdir(path.join(f.owner.root,"locks"))).length>0);
    await assert.rejects(f.owner.start(f.project.id,f.canvas.id,{id:randomUUID(),revision:run.canvasRevision}),error=>error.status===409);
    resume.resolve();
    if(kind==="agent") {
      await f.owner.flights.get(run.id);completed=true;await f.owner.refresh(run.id);
    } else {
      while(!f.owner.media.jobs.has("original-job"))await new Promise(resolve=>setImmediate(resolve));
      assert.equal((await f.owner.read(run.id)).state,"cancelling");
      f.owner.media.jobs.get("original-job").status="succeeded";f.owner.onMediaChanged("original-job");await f.owner.flights.get(run.id);await f.owner.refresh(run.id);
    }
    assert.equal(calls,1);assert.equal((await f.owner.read(run.id)).state,"cancelled");
    assert.deepEqual(await fs.readdir(path.join(f.owner.root,"locks")),[]);
  });
});
test("cancelling a prepared Agent attempt retains its lock until the original delivery owner confirms a durable freeze", async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.output, "brief.txt"), "original brief");
  const request = { id: "original-request", status: "pending_delivery" };
  const deliveryId = "original-delivery";
  const frozenAt = "2026-11-21T00:00:00.000Z";
  let callerDeliveryId;
  let sends = 0;
  let ownerConfirmed = false;
  let reservedState = "prepared";
  const verificationCalls = [];
  f.owner.runtime.agentTasks = {
    async send(input) {
      sends++;
      callerDeliveryId = input.deliveryId;
      return {
        statusCode: 503,
        data: {
          delivery: { deliveryId, status: "prepared", retryable: true },
          communication: { deliveryId, requestId: request.id },
          error: { stage: "target_verification" },
        },
      };
    },
    async inspect(id) {
      assert.equal(id, callerDeliveryId);
      return { deliveryId, state: reservedState, request: { ...request } };
    },
    async freezeUnsent(binding) {
      verificationCalls.push(binding);
      if (!ownerConfirmed) return undefined;
      reservedState = "frozen";
      return { deliveryId, requestId: request.id, callerDeliveryId, frozenAt };
    },
  };
  const run = await f.run([{ id: "agent", kind: "agent", config: {
    target: { threadId: "original-target", agentAdapter: "test" },
    source: { sourceThreadId: "original-source", sourceAgentType: "codex" },
    briefRef: { root: "output", path: "brief.txt" },
  } }]);
  assert.equal((await f.owner.cancel(run.id)).state, "cancelling");
  assert.equal((await f.owner.refresh(run.id)).state, "cancelling");
  const locks = path.join(f.owner.root, "locks");
  assert.ok((await fs.readdir(locks)).length > 0);

  ownerConfirmed = true;
  const finished = await f.owner.refresh(run.id);
  assert.equal(finished.state, "cancelled");
  assert.equal(finished.attempts.agent.state, "cancelled");
  assert.deepEqual(await fs.readdir(locks), []);
  const originalBinding = { deliveryId, requestId: request.id, callerDeliveryId,
    sourceThreadId: "original-source", targetThreadId: "original-target", targetProvider: "test" };
  assert.deepEqual(verificationCalls, [originalBinding, originalBinding, originalBinding]);
  assert.deepEqual(finished.attempts.agent.cancellationEvidence, {
    kind: "original_agent_delivery_frozen", deliveryId, requestId: request.id, callerDeliveryId, frozenAt,
  });
  assert.equal((await f.owner.runtime.agentTasks.inspect(callerDeliveryId)).request.status, "pending_delivery");
  assert.equal(sends, 1);
});

test("old connection-attributed Agent attempts freeze only against their original reservation", async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.output, "brief.txt"), "original brief");
  const deliveryId = "original-delivery";
  const connection = { kind: "connection", transport: "local", managerInstanceId: "former-manager", id: "former-manager" };
  const request = { id: "original-request", status: "pending_delivery", source: { threadId: "", connection } };
  let callerDeliveryId, changedSource, sealed = false;
  let sends = 0;
  const calls = [];
  f.owner.runtime.agentTasks = {
    async send(input) {
      sends++;
      callerDeliveryId = input.deliveryId;
      return { statusCode: 503, data: { delivery: { deliveryId, status: "prepared", retryable: true },
        communication: { deliveryId, requestId: request.id }, error: { stage: "target_verification" } } };
    },
    async inspect(id) {
      assert.equal(id, callerDeliveryId);
      return { deliveryId, state: sealed ? "frozen" : "prepared", request: { ...request,
        source: { ...request.source, connection: changedSource ?? connection } } };
    },
    async freezeUnsent(binding) {
      calls.push(binding);
      if (binding.sourceThreadId !== "") return undefined;
      sealed = true;
      return { deliveryId, requestId: request.id, callerDeliveryId, frozenAt: "2026-11-21T00:00:00.000Z" };
    },
  };
  const run = await f.run([{ id: "agent", kind: "agent", config: {
    target: { threadId: "original-target", agentAdapter: "test" },
    source: { sourceThreadId: "configured-thread", sourceAgentType: "codex" },
    briefRef: { root: "output", path: "brief.txt" },
  } }]);
  await f.owner.refresh(run.id);
  await f.owner.flights.get(run.id);
  assert.equal(sends, 1, "ordinary refresh must not replace the older connection's reservation");
  changedSource = { ...connection, id: "another-local-owner" };
  assert.equal((await f.owner.cancel(run.id)).state, "cancelling");
  assert.equal(calls.length, 0);
  changedSource = undefined;
  const restored = await f.owner.refresh(run.id);
  assert.equal(restored.state, "cancelled");
  assert.equal(restored.attempts.agent.cancellationEvidence.kind, "original_agent_delivery_frozen");
  assert.deepEqual(calls, [{ callerDeliveryId, deliveryId, requestId: request.id, sourceThreadId: "",
    targetThreadId: "original-target", targetProvider: "test" }]);
});

test("queued or preparing starts recheck authorization and owner availability before durable acceptance",async t=>{
  for(const boundary of ["queued","bindings","input fingerprint","lock persistence"])for(const restriction of ["revoked","readOnly","closing"])await t.test(`${boundary} ${restriction}`,async t=>{
    const f=await fixture(t),entered=deferred(),resume=deferred();t.after(()=>resume.resolve());
    let revoked=false,blocked=false;
    const access={assert(){},beforeMutation(){if(revoked)throw Object.assign(new Error("fixture authorization revoked"),{status:403});}};
    if(boundary==="queued")f.owner.serial=resume.promise;
    if(boundary==="bindings") {
      const bindings=f.owner.runtime.workbenchBindings;
      f.owner.runtime.workbenchBindings=async()=>{entered.resolve();await resume.promise;return bindings();};
    }
    if(boundary==="lock persistence") {
      const atomic=f.owner.atomic.bind(f.owner);
      f.owner.atomic=async(file,value)=>{await atomic(file,value);if(file.endsWith(`${path.sep}owner.json`)&&!blocked){blocked=true;entered.resolve();await resume.promise;}};
    }
    const node={id:"human",kind:"human",config:{}};
    if(boundary==="input fingerprint") {
      const file=path.join(f.output,"input.txt");await fs.writeFile(file,"fixture input");const canonicalFile=await fs.realpath(file),open=fs.open;
      node.inputs=[{ref:{root:"output",path:"input.txt"}}];
      t.mock.method(fs,"open",async(file,...args)=>{if(file===canonicalFile&&!blocked){blocked=true;entered.resolve();await resume.promise;}return open(file,...args);});
    }
    const current=await f.projects.saveCanvas(f.project.id,f.canvas.id,{...f.canvas,graph:{nodes:[node],edges:[],groups:[]}});
    const id=randomUUID(),pending=f.owner.start(f.project.id,f.canvas.id,{id,revision:current.revision},access);
    const rejected=assert.rejects(pending,error=>error.status===(restriction==="revoked"?403:423));
    if(boundary!=="queued")await entered.promise;
    if(restriction==="revoked")revoked=true;
    else if(restriction==="readOnly")f.owner.runtime.readOnly=true;
    else f.owner.closing=true;
    resume.resolve();await rejected;
    assert.ok(!f.owner.runs.has(id));
    await assert.rejects(fs.stat(f.owner.file(id)),error=>error.code==="ENOENT");
    assert.deepEqual(await fs.readdir(path.join(f.owner.root,"locks")).catch(error=>{if(error.code==="ENOENT")return[];throw error;}),[]);
  });
});
test("an accepted background run retains its original authorization after the requesting client is revoked",async t=>{
  const f=await fixture(t),entered=deferred(),resume=deferred();t.after(()=>resume.resolve());let revoked=false,launches=0;
  const access={assert(){if(revoked)throw new Error("fixture client revoked");},beforeMutation(){this.assert();}};
  f.owner.runtime.validateWorkbenchExecutable=async()=>{entered.resolve();await resume.promise;};
  f.owner.runtime.launchWorkbenchProcess=()=>{launches++;return{id:randomUUID(),settled:Promise.resolve({exitCode:0}),cancel:async()=>{}};};
  const run=await f.start([{id:"work",kind:"command",config:{toolKey:"node",argv:[]}}],[],{},access);
  await entered.promise;revoked=true;resume.resolve();await f.owner.flights.get(run.id);
  assert.equal(launches,1);assert.equal((await f.owner.read(run.id)).state,"succeeded");
});
test("close reconciles a cancelled in-flight media submission with the original job without waiting for generation",async t=>{
  for(const cancellable of [true,false])await t.test(cancellable?"queued cancellation confirmed":"running cancellation unconfirmed",async t=>{
    const f=await fixture(t),entered=deferred(),resume=deferred();t.after(()=>resume.resolve());let submissions=0,cancellations=0;
    f.owner.media.catalog={states:{queued:{terminal:false},running:{terminal:false},cancelled:{terminal:true},succeeded:{terminal:true}}};
    f.owner.media.submit=async()=>{
      submissions++;entered.resolve();await resume.promise;
      const job={id:"original-job",status:cancellable?"queued":"running"};f.owner.media.jobs.set(job.id,job);return job;
    };
    f.owner.media.cancel=async id=>{
      assert.equal(id,"original-job");cancellations++;
      if(!cancellable)throw Object.assign(new Error("original media job already running"),{status:409});
      const job=f.owner.media.jobs.get(id);job.status="cancelled";return job;
    };
    const run=await f.start([{id:"work",kind:"generate",config:{command:{model:"fixture",prompt:"example"}}}]);await entered.promise;
    await f.owner.cancel(run.id);
    const uncertainDuringSubmit=(await f.owner.read(run.id)).attempts.work.uncertain;
    const closing=f.owner.close();resume.resolve();let timer;
    const closed=await Promise.race([closing.then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),1000);})]);clearTimeout(timer);
    const beforeCompletion=await f.owner.read(run.id),locksBeforeCompletion=await fs.readdir(path.join(f.owner.root,"locks"));
    // Release the controlled owner even when the old implementation still waits for natural completion.
    f.owner.media.jobs.get("original-job").status="succeeded";f.owner.onMediaChanged("original-job");await closing;await f.owner.refresh(run.id);
    assert.equal(uncertainDuringSubmit,true);assert.equal(closed,true);assert.equal(submissions,1);assert.equal(cancellations,1);
    assert.equal(beforeCompletion.state,cancellable?"cancelled":"cancelling");
    assert.equal(Boolean(beforeCompletion.attempts.work.uncertain),!cancellable);
    assert.equal(locksBeforeCompletion.length>0,!cancellable);
    assert.equal((await f.owner.read(run.id)).state,"cancelled");assert.deepEqual(await fs.readdir(path.join(f.owner.root,"locks")),[]);
  });
});
test("cancelled media submissions preserve unknown receipts and release confirmed rejections",async t=>{
  for(const knownRejected of [false,true])await t.test(knownRejected?"confirmed rejection":"unknown receipt",async t=>{
    const f=await fixture(t),entered=deferred(),resume=deferred();t.after(()=>resume.resolve());let submissions=0;
    f.owner.media.submit=async()=>{submissions++;entered.resolve();await resume.promise;throw Object.assign(new Error("fixture submission outcome"),knownRejected?{status:503}:{});};
    const run=await f.start([{id:"work",kind:"generate",config:{command:{model:"fixture",prompt:"example"}}}]);await entered.promise;
    await f.owner.cancel(run.id);resume.resolve();await f.owner.close();await f.owner.refresh(run.id);
    const stopped=await f.owner.read(run.id);assert.equal(submissions,1);assert.equal(stopped.state,knownRejected?"cancelled":"cancelling");
    assert.equal(Boolean(stopped.attempts.work.uncertain),!knownRejected);
    assert.equal((await fs.readdir(path.join(f.owner.root,"locks"))).length>0,!knownRejected);
  });
});
test("cancellation of an already accepted media job ends this run's waiter while its original job retains the lease",async t=>{
  const f=await fixture(t),entered=deferred();let cancellations=0;
  f.owner.media.catalog={states:{running:{terminal:false},succeeded:{terminal:true}}};
  f.owner.media.submit=async()=>{const job={id:"original-job",status:"running"};f.owner.media.jobs.set(job.id,job);return job;};
  f.owner.media.cancel=async()=>{cancellations++;throw Object.assign(new Error("original job is running"),{status:409});};
  const waitForMedia=f.owner.waitForMedia.bind(f.owner);
  f.owner.waitForMedia=(...args)=>{const waiting=waitForMedia(...args);entered.resolve();return waiting;};
  const run=await f.start([{id:"work",kind:"generate",config:{command:{model:"fixture",prompt:"example"}}}]);await entered.promise;
  await f.owner.cancel(run.id);await f.owner.flights.get(run.id);
  assert.equal(cancellations,1);assert.equal((await f.owner.read(run.id)).state,"cancelling");assert.equal(f.owner.mediaWaiters.size,0);
  assert.ok((await fs.readdir(path.join(f.owner.root,"locks"))).length>0);
  f.owner.media.jobs.get("original-job").status="succeeded";await f.owner.refresh(run.id);
  assert.equal((await f.owner.read(run.id)).state,"cancelled");assert.deepEqual(await fs.readdir(path.join(f.owner.root,"locks")),[]);
});
test("cancelling one canvas isolates its waiter while other canvases observe the original shared media job",async t=>{
  for(const cancellable of [false,true])await t.test(cancellable?"shared job reaches cancelled":"shared job remains running",async t=>{
    const f=await fixture(t),bothWaiting=deferred();let waits=0,cancellations=0;
    const job={id:"shared-job",status:cancellable?"queued":"running"};f.owner.media.jobs.set(job.id,job);
    f.owner.media.catalog={states:{queued:{terminal:false},running:{terminal:false},cancelled:{terminal:true},succeeded:{terminal:true}}};
    f.owner.media.cancel=async id=>{
      assert.equal(id,job.id);cancellations++;
      if(!cancellable)throw Object.assign(new Error("original shared job is running"),{status:409});
      job.status="cancelled";return job;
    };
    const waitForMedia=f.owner.waitForMedia.bind(f.owner);
    f.owner.waitForMedia=(...args)=>{const waiting=waitForMedia(...args);if(++waits===2)bothWaiting.resolve();return waiting;};
    const nodes=[{id:"work",kind:"generate",config:{jobId:job.id}}],first=await f.start(nodes);
    const canvas=await f.projects.createCanvas(f.project.id,{id:randomUUID(),name:"Second observer"});
    const saved=await f.projects.saveCanvas(f.project.id,canvas.id,{...canvas,workspaceBindingKey:"test",graph:{nodes,edges:[],groups:[]}});
    const second=await f.owner.start(f.project.id,canvas.id,{id:randomUUID(),revision:saved.revision});await bothWaiting.promise;
    const secondFlight=f.owner.flights.get(second.id);
    await f.owner.cancel(first.id);await f.owner.flights.get(first.id);
    const beforeCompletion=await f.owner.read(second.id),remainingWaiters=f.owner.mediaWaiters.get(job.id)?.size||0;
    if(!cancellable){job.status="succeeded";f.owner.onMediaChanged(job.id);}
    await secondFlight;await f.owner.refresh(first.id);
    assert.equal(cancellations,1);
    if(!cancellable){assert.equal(beforeCompletion.attempts.work.state,"running");assert.equal(remainingWaiters,1);}
    const completed=await f.owner.read(second.id);assert.equal(completed.state,cancellable?"completed_with_errors":"succeeded");
    assert.equal((await f.owner.read(first.id)).state,"cancelled");assert.equal(f.owner.mediaWaiters.size,0);
  });
});

test('event retry reuses one dated canvas and the accepted original run',async t=>{
 const f=await fixture(t),current=await f.projects.readCanvas(f.project.id,f.canvas.id);
 await f.projects.saveCanvas(f.project.id,f.canvas.id,{...current,workspaceBindingKey:'test',graph:{nodes:[{id:'human',kind:'human',config:{}}],edges:[],groups:[]}});
 const body={id:randomUUID(),date:'2026-11-17'};
 const first=await f.owner.trigger(f.project.id,f.canvas.id,body);await f.owner.flights.get(first.run.id);
 const again=await f.owner.trigger(f.project.id,f.canvas.id,body);assert.equal(again.run.id,first.run.id);assert.equal(again.trigger.canvasId,first.trigger.canvasId);assert.notEqual(first.trigger.canvasId,f.canvas.id);
 await assert.rejects(f.owner.trigger(f.project.id,f.canvas.id,{...body,date:'2026-11-18'}),error=>error.status===409);
 const copied=await f.projects.readCanvas(f.project.id,first.trigger.canvasId);assert.equal(copied.variables.find(row=>row.name==='date').value,'2026-11-17');
});

test('until boundary executes its complete dependency closure and excludes later side effects',async t=>{
 const f=await fixture(t),run=await f.run([f.command('a'),f.command('b'),f.command('later')],[f.edge('a','b'),f.edge('b','later')],{untilNodeId:'b'});
 assert.equal(run.state,'succeeded');assert.deepEqual(run.selected,['b','a']);assert.equal(run.attempts.later,undefined);await assert.rejects(fs.stat(path.join(f.output,'later.txt')),error=>error.code==='ENOENT');
});

test('plain resume preserves the old boundary even on receipts that had scoped=false', async t => {
  const f = await fixture(t);
  const nodes = [f.command('prepare'), f.command('render'), f.command('later')];
  const edges = [f.edge('prepare', 'render'), f.edge('render', 'later')];
  for (const options of [{untilNodeId:'render'}, {nodeId:'render', upstreamMode:'rerun'}]) {
    const first = await f.run(nodes, edges, options);
    assert.deepEqual(first.selected, ['render','prepare']);
    const resumed = await f.run(nodes, edges, {resumeRunId:first.id, independent:false});
    assert.deepEqual(resumed.selected, first.selected);
    assert.equal(resumed.attempts.later, undefined);
    await assert.rejects(fs.stat(path.join(f.output,'later.txt')), {code:'ENOENT'});
  }
});

test('unsettled list items block new resumes behind a queue but not accepted receipt replay', async t => {
  const f = await fixture(t);
  const source = { id: 'source', kind: 'agent', config: { textOutput: true, text: '[{"id":"one"}]' } };
  const list = { id: 'list', kind: 'generate', config: { command: { model: 'test', prompt: '${listKey}' },
    itemList: { source: { producerNodeId: 'source' }, keyField: 'id' } } };
  let calls = 0;
  f.owner.media.submit = async () => { calls++; throw Object.assign(new Error('rejected'), { status: 400 }); };
  const original = await f.run([source, list, { id: 'hold', kind: 'human', config: {} }], [], { nodeIds: ['source', 'list'] });
  assert.equal(original.state, 'completed_with_errors');
  assert.equal(original.hasUnsettled, false);
  const start = body => f.owner.start(f.project.id, f.canvas.id, body);
  const request = { id: randomUUID(), revision: original.canvasRevision, independent: false, resumeRunId: original.id };
  const hold = await start({ id: randomUUID(), revision: request.revision, nodeId: 'hold' });
  await f.owner.flights.get(hold.id);
  assert.equal((await start(request)).state, 'queued');

  // A list item may need reconciliation even when the parent status looks terminal.
  const prior = await f.owner.readRecord(original.id);
  Object.assign(prior.itemAttempts.list[0], { state: 'interrupted', uncertain: true });
  await f.owner.persist(prior);
  assert.equal((await f.owner.read(original.id)).hasUnsettled, true);
  const replay = await start(request);
  assert.equal(replay.id, request.id);
  assert.equal(replay.state, 'queued');
  await assert.rejects(start({ ...request, independent: true }), { status: 409, message: /不同参数/ });
  const next = { ...request, id: randomUUID() };
  await assert.rejects(start(next), { status: 409, message: /原执行.*未确认/ });
  await assert.rejects(f.owner.read(next.id), { status: 404 });
  assert.deepEqual(f.owner.queuedRuns().map(run => run.id), [request.id]);
  assert.equal(calls, 1);
  await f.owner.cancel(request.id);
});

test('resuming a bounded run keeps its mandatory gate and ignores newly added nodes', async t => {
  const f = await fixture(t);
  const gate = {id:'verify',kind:'command',gate:true,config:{toolKey:'node',argv:['-e','process.exit(1)']}};
  const nodes = [gate, f.command('render')];
  const edges = [f.edge('verify', 'render', 'completed')];
  const first = await f.run(nodes, edges, {untilNodeId:'render'});
  assert.equal(first.attempts.render.reason, 'gate_failed');
  const resumed = await f.run([...nodes, f.command('added')], edges, {resumeRunId:first.id});
  assert.equal(resumed.attempts.render.reason, 'gate_failed');
  assert.equal(resumed.attempts.added, undefined);
  assert.equal(resumed.scoped, first.scoped);
  assert.equal(resumed.state, 'failed');
});

test('trusted check document overrides reach the command and preserve unrelated configuration',async t=>{
 const f=await fixture(t),file=path.join(f.output,'checks.json');await fs.writeFile(file,JSON.stringify({group:{items:[{key:'limit',limit:1},{key:'other',limit:9}]}}));
 const original=f.owner.runtime.workbenchBindings;f.owner.runtime.workbenchBindings=async()=>{const value=await original();value.workspaces.test.parameterDocuments={checks:{ref:{root:'output',path:'checks.json'},group:'group'}};return value;};
 const node={id:'check',kind:'command',config:{toolKey:'node',argv:['-e',"const d=JSON.parse(require('fs').readFileSync("+JSON.stringify(file)+",'utf8'));if(d.group.items[0].limit!==3)process.exit(8)"],parameterSchema:[{name:'limit',type:'number',kind:'check',default:1,min:1,max:5}],parameterValues:{limit:3},checkParameterSink:'checks'}};
 const run=await f.run([node]);assert.equal(run.state,'succeeded');const saved=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(saved.group.items[0].limit,3);assert.equal(saved.group.items[1].limit,9);assert.ok(run.attempts.check.parameterDocument.sha256);
});
test('agent binding and structured context deliver only declared fields from the selected input',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.output,'brief.txt'),'Task for this edition');await fs.writeFile(path.join(f.output,'input.json'),JSON.stringify({picks:[{subject:'subject',number:'42',ignored:'must-not-project'}]}));
 const original=f.owner.runtime.workbenchBindings;f.owner.runtime.workbenchBindings=async()=>{const value=await original();value.workspaces.test.agents={reviewer:{target:{agentAdapter:'test',threadId:'original-reviewer'},source:{sourceAgentType:'codex',sourceThreadId:'original-source'}}};return value;};
 let observed;
 f.owner.runtime.agentTasks={send:async req=>{observed=req;return{};},inspect:async()=>({request:{id:'request',status:'responded',response:{by:{threadId:'original-reviewer',agentAdapter:'test'},result:JSON.stringify({status:'succeeded'})}}})};
 const run=await f.run([{id:'agent',kind:'agent',config:{agentBindingKey:'reviewer',briefRef:{root:'output',path:'brief.txt'},contextProjection:{ref:{root:'output',path:'input.json'},list:'picks',fields:['subject','number']}}}]);
 assert.equal(run.state,'succeeded');assert.equal(observed.threadId,'original-reviewer');assert.match(observed.prompt,/42/);assert.doesNotMatch(observed.prompt,/must-not-project/);
});

test('formal Agent events resume the original request and retirement drains the subscription',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.output,'event-brief.txt'),'event-driven task');
 const queued=[],finished=deferred();let wake,closed=false,completed=false,sends=0,workingDirectory;
 const push=event=>{queued.push(event);wake?.();wake=undefined;};
 f.owner.runtime.agentTasks={events:()=>({frames:(async function*(){while(!closed){if(queued.length)yield queued.shift();else await new Promise(resolve=>{wake=resolve;});}})(),cancel(){closed=true;wake?.();}}),send:async({cwd})=>{workingDirectory=cwd;sends++;return{};},inspect:async()=>({request:completed?{id:'original',status:'responded',response:{by:{threadId:'target',agentAdapter:'test'},result:JSON.stringify({status:'succeeded'})}}:{status:'awaiting_response'}})};
 f.owner.publish=(_name,event)=>{if(event.state==='succeeded')finished.resolve();};f.owner.observeAgentEvents();
 const run=await f.run([{id:'agent',kind:'agent',config:{target:{threadId:'target',agentAdapter:'test'},source:{sourceThreadId:'source',sourceAgentType:'codex'},briefRef:{root:'output',path:'event-brief.txt'}}}]);
 assert.equal(run.state,'running');completed=true;push({event:'agent_requests_changed',data:{requestId:'original'}});
 let timer;try{await Promise.race([finished.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('completion event did not resume graph')),2000);})]);}finally{clearTimeout(timer);}
 assert.equal((await f.owner.read(run.id)).state,'succeeded');assert.equal(sends,1);
 assert.equal(workingDirectory, f.projects.projectDirectory(f.project.id));
 await f.owner.close();assert.equal(closed,true);assert.equal(f.owner.agentEventFlight,undefined);
});

test("environment references redact multiline values and longer overlapping secrets first", async t => {
  const f = await fixture(t);
  const values = { WORKBENCH_TEST_SHORT: "fixture-prefix", WORKBENCH_TEST_LONG: "fixture-prefix-extended", WORKBENCH_TEST_MULTILINE: "fixture-first-line\nfixture-second-line" };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const binding = (await f.owner.runtime.workbenchBindings()).workspaces.test;
  binding.tools.node.envRefs = Object.fromEntries(Object.keys(values).map(key => [key, key]));
  const result = await f.run([{ id: "multiline-log", kind: "command", config: { toolKey: "node", argv: ["-e", "console.log(process.env.WORKBENCH_TEST_LONG);console.log(process.env.WORKBENCH_TEST_MULTILINE)"] } }]);
  assert.equal(result.state, "succeeded");
  const logs = await f.owner.logs(result.id);
  assert.equal(logs.entries.filter(row => row.stream === "stdout").map(row => row.text).join("\n"), "[redacted]\n[redacted]\n[redacted]");
});


test("creative node receives both canvas texts and returns a reusable result without running media cards", async t => {
  const f = await fixture(t);
  const { id: projectId } = f.project, { id: canvasId } = f.canvas;
  const target = { agentAdapter: "test", threadId: "creative-test" };
  const source = { sourceAgentType: "test", sourceThreadId: "creative-source" };
  const generated = "大肥鱼穿红雨衣。";
  let observed;
  f.owner.runtime.agentTasks = {
    send: async request => { observed = request; return {}; },
    inspect: async () => ({ request: { id: "receipt", status: "responded", response: {
      by: target, result: JSON.stringify({ status: "succeeded", text: generated })
    } } })
  };
  await f.projects.saveMediaEditor(projectId, canvasId, { revision: 0, value: {
    version: 1, active: "", drafts: [], items: [
      { id: "subject", kind: "text", text: "大肥鱼" },
      { id: "costume", kind: "text", text: "红雨衣" }
    ]
  } });
  const current = await f.projects.readCanvas(projectId, canvasId);
  const node = { id: "creative", kind: "agent", config: { target, source, textOutput: true, textPrompt: "写成一句 {{literal}}。" } };
  const saved = await f.projects.saveCanvas(projectId, canvasId, {
    ...current, workspaceBindingKey: "test",
    variables: [{ name: "literal", type: "string", value: "should not replace a free prompt" }],
    graph: { ...current.graph, nodes: [...current.graph.nodes, node] },
    mediaLinks: [{ from: "subject", to: node.id }, { from: "costume", to: node.id }]
  });
  const run = await f.owner.start(projectId, canvasId, { id: randomUUID(), revision: saved.revision, nodeId: node.id });
  await f.owner.flights.get(run.id);
  const done = await f.owner.read(run.id);
  assert.equal(done.state, "succeeded");
  assert.deepEqual(Object.keys(done.attempts), ["creative"]);
  assert.equal(done.attempts.creative.outputText, generated);
  assert.ok(observed.prompt.includes("写成一句 {{literal}}。"));
  assert.match(observed.prompt, /大肥鱼\n\n红雨衣/u);
  assert.match(observed.responseInstruction, /"text"/u);
});

test("a human step can be marked done without evidence and only releases its successors", async t => {
  const f = await fixture(t);
  const human = { id: "review", kind: "human", config: { instructions: "看一眼再继续" } };
  const run = await f.run([f.command("before"), human, f.command("after")], [f.edge("before", "review"), f.edge("review", "after")]);
  assert.equal(run.state, "waiting_human");
  assert.equal(run.attempts.review.state, "waiting_human");
  assert.equal(run.attempts.before.state, "succeeded");
  assert.equal(run.attempts.after.state, "pending");
  await assert.rejects(fs.stat(path.join(f.output, "after.txt")), { code: "ENOENT" });

  await assert.rejects(f.owner.completeHuman(run.id, { nodeId: "review", attemptId: run.attempts.review.id, identity: " " }), error => error.status === 409);
  await assert.rejects(f.owner.completeHuman(run.id, { nodeId: "review", attemptId: randomUUID(), identity: "复核同学" }), error => error.status === 409);
  assert.equal((await f.owner.read(run.id)).attempts.review.state, "waiting_human");

  const upstream = JSON.stringify(run.attempts.before);
  await f.owner.completeHuman(run.id, { nodeId: "review", attemptId: run.attempts.review.id, identity: "复核同学" });
  await f.owner.flights.get(run.id);
  const done = await f.owner.read(run.id);
  assert.equal(done.state, "succeeded");
  assert.equal(done.attempts.review.state, "succeeded");
  assert.equal(done.attempts.review.confirmation.mode, "confirm");
  assert.equal(done.attempts.review.confirmation.identity, "复核同学");
  assert.match(done.attempts.review.confirmation.confirmedAt, /^\d{4}-\d{2}-\d{2}T/u);
  assert.deepEqual(done.attempts.review.confirmation.basis.map(row => [row.source, row.path]), [["upstream", "before.txt"]]);
  assert.equal(JSON.stringify(done.attempts.before), upstream, "the finished upstream attempt is never re-executed");
  assert.equal(done.attempts.after.state, "succeeded");
  assert.equal(await fs.readFile(path.join(f.output, "after.txt"), "utf8"), "after");
  await assert.rejects(f.owner.completeHuman(run.id, { nodeId: "review", attemptId: run.attempts.review.id, identity: "再来一次" }), error => error.status === 409);
});

test("an approval command pauses before dispatch and runs only after the confirmation", async t => {
  const f = await fixture(t);
  f.projects.definition = structuredClone(f.projects.definition);
  delete f.projects.definition.nodeStates.waiting_approval;
  const gated = { ...f.command("gated"), approval: true }, tail = f.command("tail");
  const run = await f.run([f.command("head"), gated, tail], [f.edge("head", "gated"), f.edge("gated", "tail")]);
  assert.equal(run.state, "waiting_human");
  assert.equal(run.attempts.gated.state, "waiting_human", "an undeclared approval state falls back to the existing human wait");
  assert.equal(run.attempts.gated.approval.required, true);
  assert.equal(run.attempts.gated.startedAt, undefined);
  assert.ok(run.waiting.some(row => row.nodeId === "gated"));
  await assert.rejects(fs.stat(path.join(f.output, "gated.txt")), { code: "ENOENT" });
  const upstream = JSON.stringify(run.attempts.head);

  await f.owner.pump(f.owner.runs.get(run.id));
  await f.owner.flights.get(run.id);
  await assert.rejects(fs.stat(path.join(f.output, "gated.txt")), { code: "ENOENT" }, "a background repump cannot approve itself");

  await f.owner.completeHuman(run.id, { nodeId: "gated", attemptId: run.attempts.gated.id, identity: "值班同学" });
  await f.owner.flights.get(run.id);
  const done = await f.owner.read(run.id);
  assert.equal(done.state, "succeeded");
  assert.equal(done.attempts.gated.state, "succeeded");
  assert.equal(done.attempts.gated.confirmation.mode, "approval");
  assert.equal(done.attempts.gated.receipt.completed, true);
  assert.equal(JSON.stringify(done.attempts.head), upstream);
  assert.equal(await fs.readFile(path.join(f.output, "gated.txt"), "utf8"), "gated");
  assert.equal(await fs.readFile(path.join(f.output, "tail.txt"), "utf8"), "tail");
});

test("an approval declared on the node config uses the new state once the definition declares it", async t => {
  const f = await fixture(t);
  f.projects.definition = structuredClone(f.projects.definition);
  f.projects.definition.nodeStates.waiting_approval = { label: "等待确认", terminal: false };
  const gated = { id: "gated", kind: "command", config: { toolKey: "node", approval: true, argv: ["-e", "console.log('ran')"] } };
  const run = await f.run([gated]);
  assert.equal(run.state, "waiting_human", "the run still reports the existing 等待人工 summary");
  assert.equal(run.attempts.gated.state, "waiting_approval");
  await f.owner.completeHuman(run.id, { nodeId: "gated", attemptId: run.attempts.gated.id, identity: "值班同学" });
  await f.owner.flights.get(run.id);
  const done = await f.owner.read(run.id);
  assert.equal(done.state, "succeeded");
  assert.equal(done.attempts.gated.state, "succeeded");
  assert.equal(done.attempts.gated.confirmation.mode, "approval");
});

test("the original evidence submission still passes and records the confirmation basis", async t => {
  const f = await fixture(t);
  const human = { id: "review", kind: "human", config: { instructions: "核对截图" },
    requirements: [{ key: "shot", root: "output", path: "shot.txt", type: "file", freshness: "produced", required: true }] };
  const run = await f.run([human, f.command("after")], [f.edge("review", "after")]);
  assert.equal(run.attempts.review.state, "waiting_human");
  await fs.writeFile(path.join(f.output, "shot.txt"), "人工截图");
  await f.owner.completeHuman(run.id, { nodeId: "review", attemptId: run.attempts.review.id, identity: "检查人", evidence: { review: "approved" } });
  await f.owner.flights.get(run.id);
  const done = await f.owner.read(run.id);
  assert.equal(done.state, "succeeded");
  assert.equal(done.attempts.review.confirmation.mode, "evidence");
  assert.equal(done.attempts.review.confirmation.identity, "检查人");
  assert.deepEqual(done.attempts.review.receipt.evidence, { review: "approved" });
  assert.equal(done.attempts.review.artifacts[0].key, "shot");
  assert.equal(done.attempts.review.validation[0].passed, true);
  assert.ok(done.attempts.review.confirmation.basis.some(row => row.source === "confirmed" && row.path === "shot.txt"));
});

test("direct starts queue in order while independent copies run without taking over the source canvas", async t => {
  const f = await fixture(t);
  const gates = new Map([["first", deferred()], ["second", deferred()], ["third", deferred()],
    ["copy 1", deferred()], ["copy 2", deferred()]]);
  const entered = new Map([...gates.keys()].map(name => [name, deferred()]));
  const calls = [];
  f.owner.modelServices = {
    revision: async () => "r1",
    async generate({ input }) {
      calls.push(input);
      assert.ok(entered.has(input), `Unexpected model input: ${input}`);
      entered.get(input).resolve();
      await gates.get(input).promise;
      return input;
    },
  };
  t.after(() => { for (const gate of gates.values()) gate.resolve(); });
  const canvas = await f.projects.saveCanvas(f.project.id, f.canvas.id, {
    ...f.canvas, variables: [{ name: "idea", type: "string", value: "default" }],
    graph: { nodes: [{ id: "text", kind: "agent", config: {
      textOutput: true, apiModelId: "model", textPrompt: "@idea",
      attachments: [{ key: "idea", name: "idea", kind: "text", parameterName: "idea" }],
    } }], edges: [], groups: [] },
  });
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true };
  const submit = (idea, independent) => {
    const body = { id: randomUUID(), revision: canvas.revision, variables: { idea }, independent };
    return f.owner.start(f.project.id, canvas.id, body, access).then(run => ({ run, body }));
  };
  const { run: first } = await submit("first", false);
  await entered.get("first").promise;
  const { run: second, body } = await submit("second", false);
  const { run: third } = await submit("third", false);
  assert.equal(second.state, "queued");
  assert.equal(third.state, "queued");
  assert.equal((await f.owner.start(f.project.id, canvas.id, body, access)).id, second.id);
  const copies = await Promise.all([submit("copy 1", true), submit("copy 2", true)]);
  await Promise.all(copies.map((_, index) => entered.get("copy " + (index + 1)).promise));
  assert.notEqual(copies[0].run.binding.roots.canvas, copies[1].run.binding.roots.canvas);
  assert.notEqual(copies[0].run.binding.roots.output, copies[1].run.binding.roots.output);
  for (const { run } of copies) {
    assert.match(run.independentDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(run.snapshot.id, run.id);
    assert.equal(run.canvasId, canvas.id);
    await assert.rejects(f.projects.readCanvas(f.project.id, run.snapshot.id), { status: 404 });
  }
  const activity = await f.owner.canvasActivity(f.project.id, canvas.id);
  assert.equal(activity.queuedRuns, 2);
  assert.equal(activity.activity.runId, first.id);
  const edited = await f.projects.saveCanvas(f.project.id, canvas.id, { ...canvas, name: "Edit during run" });
  assert.equal(edited.variables[0].value, "default");
  gates.get("first").resolve();
  await entered.get("second").promise;
  assert.equal((await f.owner.read(third.id)).state, "queued");
  gates.get("second").resolve();
  await entered.get("third").promise;
  gates.get("third").resolve();
  gates.get("copy 1").resolve();
  gates.get("copy 2").resolve();
  await Promise.all([third, ...copies.map(item => item.run)].map(run => f.owner.flights.get(run.id)));
  assert.deepEqual(calls.filter(input => !input.startsWith("copy")), ["first", "second", "third"]);
  assert.equal((await f.owner.read(third.id)).canvasRevision, canvas.revision);
  assert.equal((await f.owner.canvasActivity(f.project.id, canvas.id)).queuedRuns, 0);
});

test("queued direct runs survive owner retirement and can be cancelled before dispatch", async t => {
  const f = await fixture(t);
  const first = await f.start([{ id: "approve", kind: "human", config: {} }], [], { independent: false });
  await f.owner.flights.get(first.id);
  assert.equal((await f.owner.read(first.id)).state, "waiting_human");
  const queued = await f.owner.start(f.project.id, f.canvas.id, {
    id: randomUUID(), revision: first.canvasRevision, independent: false,
  });
  const dropped = await f.owner.start(f.project.id, f.canvas.id, {
    id: randomUUID(), revision: first.canvasRevision, independent: false,
  });
  assert.equal(queued.state, "queued");
  assert.equal((await f.owner.cancel(dropped.id)).state, "cancelled");
  await f.owner.close();
  assert.equal((await f.owner.read(queued.id)).state, "queued");

  const newOwner = new WorkbenchRuns({ ...f.owner.runtime, generation: "new-generation" },
    f.projects, { jobs: new Map() }, () => {});
  t.after(() => newOwner.close());
  await newOwner.initialize();
  await newOwner.serial;
  await newOwner.flights.get(queued.id);
  assert.equal((await newOwner.read(queued.id)).state, "waiting_human");
  assert.equal((await newOwner.read(dropped.id)).state, "cancelled");
  assert.equal((await newOwner.canvasActivity(f.project.id, f.canvas.id)).activity.runId, queued.id);
});

test("a sub-canvas node passes parameters to the target canvas and waits for its run", async t => {
  const f = await fixture(t);
  // The child canvas writes a marker so the parent only succeeds once the child really ran.
  const childCanvas = await f.projects.createCanvas(f.project.id, { id: randomUUID(), name: "Child" });
  const marker = path.join(f.output, "child.txt");
  const recorder = { id: "record", kind: "command", config: { toolKey: "node",
    argv: ["-e", `require('fs').writeFileSync(${JSON.stringify(marker)}, "ran")`] } };
  await f.projects.saveCanvas(f.project.id, childCanvas.id, { ...childCanvas,
    workspaceBindingKey: "test",
    variables: [{ name: "date", type: "date", value: "2026-11-01" }],
    graph: { nodes: [recorder], edges: [], groups: [] } });

  const parent = { id: "call", kind: "canvas", config: { canvasId: childCanvas.id, inputs: ["date=2026-11-29"] } };
  const run = await f.run([parent]);
  assert.equal(run.state, "succeeded", run.reason ?? "");
  const childRunId = run.attempts.call.subRunId;
  assert.ok(childRunId, "父节点应记录子运行 ID");
  const child = await f.owner.read(childRunId);
  assert.equal(child.state, "succeeded");
  assert.equal(child.snapshot.id, child.id);
  assert.ok(child.independentDate);
  assert.deepEqual(child.snapshot.variables.find(row => row.name === "date"),
    { name: "date", type: "date", value: "2026-11-29" });
  assert.equal(await fs.readFile(marker, "utf8"), "ran");
  // The override belongs to this run only: the child canvas keeps its declared default,
  // so two callers can run the same canvas at once without fighting over one file.
  const reread = await f.projects.readCanvas(f.project.id, childCanvas.id);
  assert.deepEqual(reread.variables, [{ name: "date", type: "date", value: "2026-11-01" }]);
});

test("a sub-canvas node rejects an unknown parameter before the child starts", async t => {
  const f = await fixture(t);
  const childCanvas = await f.projects.createCanvas(f.project.id, { id: randomUUID(), name: "Child" });
  await f.projects.saveCanvas(f.project.id, childCanvas.id, { ...childCanvas, workspaceBindingKey: "test",
    variables: [{ name: "date", type: "date", value: "2026-11-01" }],
    graph: { nodes: [], edges: [], groups: [] } });
  const parent = { id: "call", kind: "canvas", config: { canvasId: childCanvas.id, inputs: ["edition=2026-11-29"] } };
  const run = await f.run([parent]);
  assert.equal(run.state, "completed_with_errors");
  assert.match(run.attempts.call.reason, /没有变量：edition/u);
});

test("a sub-canvas node refuses to call the canvas it is already running in", async t => {
  const f = await fixture(t);
  const self = { id: "call", kind: "canvas", config: { canvasId: f.canvas.id } };
  await assert.rejects(f.start([self]), error => error.status === 409 && /不能调用自己/u.test(error.message));
});

test("an evidence-free confirmation still checks declared artifacts and never advances silently", async t => {
  const f = await fixture(t);
  const human = { id: "review", kind: "human", config: {},
    requirements: [{ key: "shot", root: "output", path: "shot.txt", type: "file", freshness: "produced", required: true }] };
  const run = await f.run([human, f.command("after")], [f.edge("review", "after")]);
  await assert.rejects(f.owner.completeHuman(run.id, { nodeId: "review", attemptId: run.attempts.review.id, identity: "检查人" }),
    error => error.status === 409 && /产物校验失败：shot/u.test(error.message));
  const waiting = await f.owner.read(run.id);
  assert.equal(waiting.state, "waiting_human");
  assert.equal(waiting.attempts.review.state, "waiting_human");
  assert.equal(waiting.attempts.after.state, "pending");
  await fs.writeFile(path.join(f.output, "shot.txt"), "人工截图");
  await f.owner.completeHuman(run.id, { nodeId: "review", attemptId: run.attempts.review.id, identity: "检查人" });
  await f.owner.flights.get(run.id);
  const done = await f.owner.read(run.id);
  assert.equal(done.state, "succeeded");
  assert.equal(done.attempts.review.confirmation.mode, "confirm");
  assert.equal(done.attempts.review.artifacts[0].key, "shot");
});

test("handwritten text runs as a source without opening an Agent session", async t=>{
  const f=await fixture(t);
  const result=await f.run([{id:"note",kind:"agent",config:{textOutput:true,textPrompt:"",text:"手写正文"}}]);
  assert.equal(result.attempts.note.outputText,"手写正文");
  assert.equal(result.state,"succeeded");
});
test("model attachments preserve literal text and submit owned image bytes",async t=>{
  const f=await fixture(t), assetId=randomUUID(), file=path.join(f.root,"sample.png"), calls=[];
  await fs.writeFile(file,Buffer.from([1,2,3]));
  f.owner.media.assets={async file(id){assert.equal(id,assetId);return {record:{kind:"image",size:3},file};}};
  f.owner.modelServices={async revision(){return "r1";},async generateWithAttachments(payload){calls.push(payload);return "ok";}};
  const result=await f.run([{id:"text",kind:"agent",config:{textOutput:true,textPrompt:"说明",apiModelId:"model",
    attachments:[{key:"t",kind:"text",name:"a.txt",text:"参考正文 ${literal}"},{key:"i",kind:"image",name:"i.png",assetId}]}}],[],{}, {assert(){},beforeMutation(){},modelServicesAllowed:true});
  assert.equal(result.state,"succeeded");
  assert.equal(calls[0].input, "说明\n\na.txt\n参考正文 ${literal}");
  assert.deepEqual(calls[0].parts,[{type:"image_url",image_url:{url:"data:image/png;base64,AQID"}}]);
});

test("registered API text preserves the configured task brief without private metadata", async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.output, "brief.md"), "执行任务书");
  let input;
  f.owner.modelServices = {
    async revision() { return "model-revision"; },
    async generate(request) { input = request.input; return "已完成"; },
  };
  const model = { id: "text", kind: "agent", config: {
    apiModelId: "registered-text", textOutput: true, textPrompt: "按任务书生成",
    briefRef: { root: "materials", path: "brief.md" },
    context: { internal: "工作台内部字段" },
  } };
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true };
  const run = await f.run([model], [], { nodeIds: ["text"] }, access);
  assert.equal(run.state, "succeeded");
  assert.equal(input, "执行任务书\n\n## 本次要求\n\n按任务书生成");
});

test("text node @ references use the run's parameter values and preserve unreferenced content", async t => {
  const f = await fixture(t);
  const variables = [
    { name: "idea", type: "string", value: "default" },
    { name: "draft", type: "boolean", value: true },
    { name: "count", type: "number", value: 0 },
    { name: "unused", type: "string", value: "without an inline reference" },
  ];
  await f.projects.saveCanvas(f.project.id, f.canvas.id, { ...f.canvas, variables });
  const calls = [];
  f.owner.modelServices = {
    async revision() { return "r1"; },
    async generate(request) { calls.push(request.input); return "ok"; },
  };
  const node = { id: "text", kind: "agent", config: {
    textOutput: true, apiModelId: "model",
    textPrompt: "题材：@idea，草稿：@draft，数量：@count。@unknown mail@idea；查阅 @{a b.txt}。",
    attachments: [
      ...variables.map(({ name }) => ({ key: name, kind: "text", name, parameterName: name })),
      { key: "note", kind: "text", name: "a b.txt", text: "正文中的 @idea" },
    ],
  } };
  const access = { assert() {}, beforeMutation() {}, modelServicesAllowed: true };
  const first = await f.run([node], [], { variables: { idea: "本次 @count", draft: false } }, access);
  const second = await f.run([node], [], {}, access);
  assert.equal(first.state, "succeeded");
  assert.equal(second.state, "succeeded");
  assert.deepEqual(calls, [
    "题材：本次 @count，草稿：false，数量：0。@unknown mail@idea；查阅 「a b.txt」。\n\na b.txt\n正文中的 @idea",
    "题材：default，草稿：true，数量：0。@unknown mail@idea；查阅 「a b.txt」。\n\na b.txt\n正文中的 @idea",
  ]);
  const cliBrief = await f.owner.agentBrief(second, node, second.attempts.text);
  assert.match(cliBrief, /^题材：default/);
  assert.doesNotMatch(cliBrief, /without an inline reference/);
  const saved = await f.projects.readCanvas(f.project.id, f.canvas.id);
  assert.deepEqual(saved.variables, variables);
  assert.equal(saved.graph.nodes[0].config.textPrompt, node.config.textPrompt);
});

for (const provider of ["codex", "workbuddy"]) test(provider + " generates node text from parameters, literal attachments and an image on an unbound canvas", async t => {
  const f = await fixture(t);
  delete f.canvas.workspaceBindingKey;
  const assetId = randomUUID(), file = path.join(f.root, "input.png");
  await fs.writeFile(file, Buffer.from([1,2,3]));
  f.owner.media.assets = {async file(id) { assert.equal(id,assetId); return {record:{kind:"image",size:3},file}; }};
  f.owner.cli = {resolve:async (choice,cwd) => ({executable:process.execPath,argv:provider === "codex" ? ["-"] : [],env:{},cwd,textOnly:true})};
  f.owner.runtime.launchWorkbenchProcess = (request,output) => {
    assert.match(request.stdin,/蓝色/);
    assert.match(request.stdin,/附件正文/);
    if (provider === "codex") assert.deepEqual(request.argv,["--image",file,"-"]);
    else assert.equal(JSON.parse(request.stdin).message.content[1].source.data,"AQID");
    const text = '{"answer":"这是节点正文"}';
    const events = provider === "codex" ? [{type:"item.completed",item:{type:"agent_message",text}},{type:"turn.completed"}]
      : [{type:"result",subtype:"success",result:text}];
    const settled = (async () => {
      for (const event of events) await output("stdout",JSON.stringify(event)+"\n");
      return {exitCode:0,terminated:true};
    })();
    return {id:randomUUID(),settled};
  };
  const result = await f.run([{id:"text",kind:"agent",config:{textOutput:true,textPrompt:"描述图片",cli:{provider},context:{color:"蓝色"},
    attachments:[{key:"t",kind:"text",name:"a.txt",text:"附件正文"},{key:"i",kind:"image",name:"a.png",assetId}]}}],[],{nodeId:"text"},
    {assert(){},beforeMutation(){},modelServicesAllowed:true});
  assert.equal(result.attempts.text.outputText,'{"answer":"这是节点正文"}', result.attempts.text.reason);
});

test("explicit scope validates node IDs and leaves unrelated nodes outside the run", async t => {
  const f = await fixture(t);
  const nodes = ["a", "b", "outside"].map(id => f.command(id));
  for (const nodeIds of [[], ["unknown"], "a"]) {
    await assert.rejects(f.start(nodes, [], {nodeIds}), error => error.status === 400);
  }
  await assert.rejects(f.start(nodes, [], {nodeIds:["a"], nodeId:"a"}), error => error.status === 400);
  const result = await f.run(nodes, [f.edge("a", "b")], {nodeIds:["b","a","b"]});
  assert.equal(result.state, "succeeded");
  assert.deepEqual(Object.keys(result.attempts).sort(), ["a","b"]);
  await assert.rejects(fs.access(path.join(f.output, "outside.txt")), {code:"ENOENT"});
});

test("a new canvas can run self-contained selected nodes without a machine workspace", async t => {
  const f = await fixture(t);
  const nodes = [{id:"note",kind:"agent",config:{textOutput:true,textPrompt:"",text:"hello"}}, f.command("outside")];
  const saved = await f.projects.saveCanvas(f.project.id,f.canvas.id,{...f.canvas,workspaceBindingKey:"",graph:{nodes,edges:[],groups:[]}});
  const run = await f.owner.start(f.project.id,f.canvas.id,{id:randomUUID(),revision:saved.revision,nodeIds:["note"]});
  await f.owner.flights.get(run.id);
  assert.equal((await f.owner.read(run.id)).attempts.note.outputText, "hello");
  await assert.rejects(f.owner.start(f.project.id,f.canvas.id,{id:randomUUID(),revision:saved.revision,nodeIds:["outside"]}), /绑定/);
});
