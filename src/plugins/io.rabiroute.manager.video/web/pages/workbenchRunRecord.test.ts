import assert from "node:assert/strict";
import test from "node:test";
import { compareRunParameters, describeRunReason, draftBanner, graphDiff, runThreadBindings, stalledAttempts, summarizeActivity, summarizeRun, verifyArtifactHashes } from "./workbenchRunRecord";

test('the canvas header counts a run without opening the run panel', () => {
  const nodeStates = { pending:{terminal:false}, running:{terminal:false}, waiting_agent:{terminal:false}, succeeded:{terminal:true}, failed:{terminal:true}, blocked:{terminal:true} };
  const runStates = { running:{label:'运行中',terminal:false}, completed_with_errors:{label:'完成，存在错误',terminal:true} };
  const live = summarizeActivity({ state:'running', attemptStates:{ a:'succeeded', b:'running', c:'waiting_agent', d:'failed', e:'pending' } }, nodeStates, runStates, 1);
  assert.deepEqual(live, { state:'running', label:'运行中', live:true, total:5, finished:2, succeeded:1, failed:1, waiting:1, running:1, queued:1, stalled:1 });
  const done = summarizeActivity({ state:'completed_with_errors', attemptStates:{ a:'succeeded', d:'failed' } }, nodeStates, runStates, 0);
  assert.equal(done.live, false); assert.equal(done.label, '完成，存在错误'); assert.equal(done.finished, 2);
});

test('only a running node with no new output for a long time is suspected of being stuck', () => {
  const now = Date.parse('2026-12-13T10:00:00.000Z');
  const minutes = (value: number) => new Date(now - value * 60000).toISOString();
  const activity = { attemptStates:{ quiet:'running', busy:'running', agent:'running', waiting:'waiting_agent', queued:'pending', done:'succeeded' },
    attemptTimes:{ quiet:{startedAt:minutes(40), lastActivityAt:minutes(12)}, busy:{startedAt:minutes(40), lastActivityAt:minutes(1)},
      agent:{startedAt:minutes(40), lastActivityAt:minutes(35)}, waiting:{startedAt:minutes(40)}, queued:{startedAt:minutes(40)}, done:{startedAt:minutes(40), lastActivityAt:minutes(30)} } };
  assert.deepEqual(stalledAttempts(activity, id => id === 'agent' ? 'agent' : 'command', now), { quiet: 12, agent: 35 });
  // Without any recorded activity the start time is the baseline.
  assert.deepEqual(stalledAttempts({ attemptStates:{ a:'running' }, attemptTimes:{ a:{startedAt:minutes(11)} } }, () => 'command', now), { a: 11 });
});

test('a reason code reads as plain wording and an unknown reason stays as written', () => {
  assert.equal(describeRunReason('gate_failed'), '前置闸门未通过');
  assert.equal(describeRunReason('connect ETIMEDOUT 174.37.175.229:443'), 'connect ETIMEDOUT 174.37.175.229:443');
  assert.equal(describeRunReason(undefined), '');
});

test('the summary distinguishes reuse, a root failure, blocked dependents, and unselected cards', () => {
  const result = summarizeRun({state:'completed_with_errors', selected:['b','c','a'], attempts:{
    a:{nodeId:'a', title:'A', state:'succeeded', reusedFromAttemptId:'earlier', artifacts:[{sha256:'abc'},{}]},
    c:{nodeId:'c', state:'blocked'}, b:{nodeId:'b', state:'interrupted'}
  }, snapshot:{graph:{nodes:[{id:'a'}, {id:'b'}, {id:'c'}, {id:'d',title:'Export'}]}}});
  assert.deepEqual(result.outside, ['Export']);
  assert.equal(result.total, 3); assert.equal(result.succeeded, 1); assert.equal(result.reused, 1);
  assert.equal(result.issues.length, 2); assert.equal(result.problem?.nodeId, 'b');
  assert.equal(result.needsCheck, false); assert.equal(result.hasScope, true);
  assert.equal(result.digests, 1); assert.equal(result.files, 2);
});

test('a pending original cannot be mistaken for a closed interruption or missing selection', () => {
  const data = {state:'failed', attempts:{}, selected:['a']};
  assert.equal(summarizeRun({...data, hasUnsettled:true}).needsCheck, true);
  assert.equal(summarizeRun({...data, instances:[{state:'interrupted', uncertain:true}]}).needsCheck, true);
  assert.equal(summarizeRun({...data, state:'interrupted'}).needsCheck, true);
  assert.equal(summarizeRun({...data, selected:undefined}).hasScope, false);
  assert.equal(summarizeRun({...data, selected:[]}).hasScope, false);
});

test('resume compares with the draft while reconstructing values relative to the saved canvas', () => {
  const current = [{name:'date', type:'date',value:'2027-01-02'}, {name:'crop',type:'boolean',value:true},
    {name:'count',type:'number',value:4}, {name:'text',type:'string',value:'keep'}] as const;
  const original = current.map((row,index) => ({...row,value:['2027-01-01',false,0,'keep'][index]!}));
  const params = compareRunParameters(current, original, row => row.name === 'text' ? 'edit' : row.value);
  assert.deepEqual(params.overrides, {date:'2027-01-01',crop:false,count:0});
  assert.deepEqual(params.changed,['date','crop','count','text']);
  assert.deepEqual(compareRunParameters(current, [{name:'old',type:'number',value:5}, {...current[1], type:'string',value:'1'}], row=>row.value).incompatible,
    ['date','crop','count','text','old']);
});
import type { FlowNode } from "./workbenchEditor";

const node = (id: string, extra: Partial<FlowNode> = {}): FlowNode => ({ id, kind: "command", config: {}, ...extra });
const graph = (nodes: FlowNode[]) => ({ nodes, edges: [], groups: [] });

test("a run reports the exact sessions its frozen graph targeted", () => {
  const rows = runThreadBindings(graph([
    node("a", { title: "写稿", config: { target: { agentAdapter: "codex", threadId: "t-1" } } }),
    node("b", { title: "校验", config: { target: { agentAdapter: "dsh", threadId: "t-2", instanceBinding: { instanceId: "i" } } } }),
    node("c", { title: "命令", config: { toolKey: "node" } }),
    node("d", { title: "半截", config: { target: { agentAdapter: "codex" } } }),
  ]));
  assert.deepEqual(rows.map(row => [row.nodeId, row.agentAdapter, row.threadId]), [
    ["a", "codex", "t-1"], ["b", "dsh", "t-2"],
  ]);
  assert.deepEqual(rows[1]!.instanceBinding, { instanceId: "i" });
});

test("a run with no frozen graph reports no sessions instead of throwing", () => {
  assert.deepEqual(runThreadBindings(undefined), []);
});

test("the graph diff names added, removed and modified nodes with the fields that changed", () => {
  const before = graph([
    node("keep", { title: "不变" }),
    node("edit", { title: "改前", config: { toolKey: "node" } }),
    node("gone", { title: "被删" }),
  ]);
  const after = graph([
    node("keep", { title: "不变" }),
    node("edit", { title: "改后", config: { toolKey: "python" } }),
    node("new", { title: "新增" }),
  ]);
  const changes = graphDiff(before, after);
  assert.deepEqual(changes.map(row => [row.id, row.change]), [["edit", "modified"], ["new", "added"], ["gone", "removed"]]);
  assert.deepEqual(changes[0]!.fields?.sort(), ["config", "title"]);
});

test("an unchanged graph produces no diff", () => {
  const same = graph([node("a", { title: "A" }), node("b", { title: "B" })]);
  assert.deepEqual(graphDiff(same, same), []);
});

test("toggling enabled or approval counts as a modification worth reviewing", () => {
  const changes = graphDiff(graph([node("a", { enabled: true })]), graph([node("a", { enabled: false, approval: true })]));
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0]!.fields?.sort(), ["approval", "enabled"]);
});

test("artifact verification passes only when every recorded hash still matches", () => {
  const result = verifyArtifactHashes(
    [{ path: "out/a.txt", sha256: "aa" }, { path: "out/b.md", sha256: "bb" }],
    [{ path: "out/a.txt", sha256: "aa" }, { path: "out/b.md", sha256: "bb" }]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.checks.map(row => row.state), ["ok", "ok"]);
});

test("a changed file is reported as a mismatch with both hashes", () => {
  const result = verifyArtifactHashes([{ path: "out/a.txt", sha256: "aa" }], [{ path: "out/a.txt", sha256: "zz" }]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.checks[0], { path: "out/a.txt", expected: "aa", actual: "zz", state: "mismatch" });
});

test("a missing file is not silently treated as unchanged", () => {
  const result = verifyArtifactHashes([{ path: "out/a.txt", sha256: "aa" }], []);
  assert.equal(result.ok, false);
  assert.equal(result.checks[0]!.state, "missing");
});

test("a file the run never recorded is surfaced as an unexpected writer", () => {
  const result = verifyArtifactHashes([{ path: "out/a.txt", sha256: "aa" }],
    [{ path: "out/a.txt", sha256: "aa" }, { path: "out/stray.txt", sha256: "cc" }]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.checks[1], { path: "out/stray.txt", actual: "cc", state: "unrecorded" });
});

test("a recorded file without a hash cannot vouch for the directory", () => {
  const result = verifyArtifactHashes([{ path: "out/a.txt" }], [{ path: "out/a.txt", sha256: "aa" }]);
  assert.equal(result.ok, false);
  assert.equal(result.checks[0]!.state, "unrecorded");
});

test("a clean canvas shows no banner at all", () => {
  assert.equal(draftBanner({ dirty: false, conflict: false }), undefined);
});

test("a dirty canvas shows one line with the three actions", () => {
  const banner = draftBanner({ dirty: true, conflict: false });
  assert.equal(banner?.kind, "draft");
  assert.deepEqual(banner?.actions.map(row => row.id), ["restore", "diff", "discard"]);
});

test("a conflict wins over a plain draft and offers recovery", () => {
  const banner = draftBanner({ dirty: true, conflict: true });
  assert.equal(banner?.kind, "conflict");
  assert.match(banner!.text, /已被其他端更新/);
  assert.deepEqual(banner?.actions.map(row => row.id), ["restore", "diff", "discard"]);
});
