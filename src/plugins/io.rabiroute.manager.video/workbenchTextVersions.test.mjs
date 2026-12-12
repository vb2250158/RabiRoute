import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns } from "./workbenchRuns.mjs";
import { archiveGeneratedTextVersions, queryNodeTextVersions, readNodeTextVersion, WorkbenchTextVersions, recoverVersionText, versionDigest } from "./workbenchTextVersions.mjs";

test("text history is node-scoped, append-only and deduplicates retry receipts rather than content", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-text-versions-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const versions = new WorkbenchTextVersions(root);
  const scope = { projectId: randomUUID(), canvasId: randomUUID(), nodeId: "write" };
  const base = { ...scope, source: "generated", at: "2026-12-06T08:00:00.000Z", key: "report", file: "正文.txt" };
  const body = Buffer.from("原稿");
  const first = await versions.record({ ...base, event: "first-attempt" }, body);
  assert.deepEqual(await versions.record({ ...base, event: "first-attempt" }, body), first);
  const second = await versions.record({ ...base, at: "2026-12-06T08:10:00.000Z", event: "second-attempt" }, body);
  assert.notEqual(second.id, first.id);
  assert.equal(second.revision, first.revision);
  const edit = await versions.prepare({ ...base, source: "edited", at: "2026-12-06T08:11:00.000Z", event: "first-edit" }, Buffer.from("手改"));
  assert.deepEqual((await versions.list(scope)).map(row => row.id), [second.id, first.id]);
  await versions.commit(edit);
  assert.deepEqual((await versions.list(scope)).map(row => row.id), [edit.id, second.id, first.id]);
  assert.equal((await versions.read(scope, first.id)).text, "原稿");
  assert.equal((await versions.read(scope, edit.id)).text, "手改");
  assert.equal(await versions.read({ ...scope, nodeId: "other" }, edit.id), undefined);
});

test("legacy recovery preserves evidence rather than mistaking unrelated text for an old revision", () => {
  const bytes = Buffer.from("\ufeff第一行\r\n第二行\r\n");
  assert.ok(recoverVersionText("第一行\n第二行", { bytes: bytes.length, sha256: versionDigest(bytes) })?.equals(bytes));
  assert.equal(recoverVersionText("替换后的稿件", { bytes: bytes.length, sha256: versionDigest(bytes) }), undefined);
});

test("resource text and a failed CLI run remain readable from history after their source is replaced", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-readonly-versions-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const nodes = [{ id: "resource", kind: "resource", config: { paths: ["guide.md"] } },
    { id: "cli", kind: "command", config: {} }];
  const snapshot = { graph: { nodes } };
  const run = {
    id: randomUUID(), projectId: randomUUID(), canvasId: randomUUID(), snapshot,
    createdAt: "2026-12-11T08:00:00.000Z", binding: { roots: { workbenchProject: root } },
  };
  const evidence = text => ({ bytes: Buffer.byteLength(text), sha256: versionDigest(text) });
  const attempts = {
    resource: { id: randomUUID(), nodeId: "resource", state: "succeeded", artifacts: [
      { artifactId: randomUUID(), key: "guide.md", path: "guide.md", root: "workbenchProject", ...evidence("旧规范") },
    ] },
    cli: { id: randomUUID(), nodeId: "cli", state: "failed", cliResultFile: evidence("退出码 1") },
  };
  run.attempts = attempts;
  const owner = {
    root, textVersions: new WorkbenchTextVersions(root), projects: { readCanvas: async () => snapshot },
    nodeResultLocation: () => ({ root, relative: "cli.txt" }),
    listTextVersionRuns: async (_project, _canvas, _cursor, includeReadOnly) => ({ runs: includeReadOnly ? [run] : [] }),
    readRecord: async id => id === run.id ? run : undefined,
  };
  await fs.writeFile(path.join(root, "guide.md"), "旧规范");
  await fs.writeFile(path.join(root, "cli.txt"), "退出码 1");
  const history = node => queryNodeTextVersions(owner, run.projectId, run.canvasId, { node });
  assert.equal((await history("resource")).versions[0].available, true);
  assert.equal((await history("cli")).versions[0].available, true);
  for (const node of nodes) await archiveGeneratedTextVersions(owner, run, node, attempts[node.id]);
  await fs.writeFile(path.join(root, "guide.md"), "新规范");
  await fs.writeFile(path.join(root, "cli.txt"), "不同执行");
  for (const [node, expected] of [["resource", "旧规范"], ["cli", "退出码 1"]]) {
    const { versions: [version] } = await history(node);
    const result = await queryNodeTextVersions(owner, run.projectId, run.canvasId, { node, version: version.id });
    assert.equal(result.text, expected);
  }
});

test("the first canvas text save creates a real file and later layout saves do not create versions", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-manual-versions-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runtime = { stateRoot: root, workbenchRuntimeRoot: path.join(root, "new-runtime") };
  const projects = new VideoProjects(runtime);
  const project = await projects.createProjectV2({ id: randomUUID() });
  const canvasId = project.defaultCanvasId;
  const scope = { projectId: project.id, canvasId, nodeId: "author" };
  const canvas = await projects.readCanvas(project.id, canvasId);
  const first = await projects.saveCanvas(project.id, canvasId, { ...canvas,
    graph: { nodes: [{ id: "author", kind: "agent", config: { text: "底稿", textOutput: true } }], edges: [], groups: [] } });
  assert.equal(first.graph.nodes[0].textPreview.manual, true);
  const versions = new WorkbenchTextVersions(runtime.workbenchRuntimeRoot);
  const original = (await versions.list(scope))[0];
  assert.equal((await versions.read(scope, original.id)).text, "底稿");
  const moved = structuredClone(first);
  moved.graph.nodes[0].layout = { x: 300, y: 100 };
  const saved = await projects.saveCanvas(project.id, canvasId, moved);
  assert.equal((await versions.list(scope)).length, 1);
  const synced = structuredClone(saved);
  synced.graph.nodes[0].config.text = "自动生成";
  synced.graph.nodes[0].textPreview = { attemptId: randomUUID(), text: "自动生成" };
  const afterSync = await projects.saveCanvas(project.id, canvasId, synced);
  assert.equal((await versions.list(scope)).length, 1);
  afterSync.graph.nodes[0].config.text = "编辑保存";
  await projects.saveCanvas(project.id, canvasId, afterSync);
  const [edit, prior] = await versions.list(scope);
  assert.equal((await versions.read(scope, edit.id)).text, "编辑保存");
  assert.equal(prior.id, original.id);
});

test("legacy product rows keep exact bytes, report lost bodies and enforce canvas membership", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-legacy-versions-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const scope = { projectId: randomUUID(), canvasId: randomUUID(), nodeId: "writer" };
  const node = { id: scope.nodeId, kind: "command", config: {}, requirements: [{ key: "稿件" }] };
  const snapshot = { graph: { nodes: [node] } };
  const known = Buffer.from("\ufeff旧稿\r\n");
  const lost = Buffer.from("已被覆盖的稿件");
  const makeRun = (bytes, when, outputText) => ({ ...scope, id: randomUUID(), createdAt: when, snapshot,
    binding: { roots: { output: root } }, attempts: { writer: { id: randomUUID(), nodeId: scope.nodeId, state: "succeeded", outputText,
      artifacts: [{ artifactId: randomUUID(), key: "稿件", root: "output", path: "稿件.txt", sha256: versionDigest(bytes), bytes: bytes.length }] } } });
  const runs = [makeRun(known, "2026-12-06T08:00:00.000Z", "旧稿"), makeRun(lost, "2026-12-06T09:00:00.000Z")];
  const owner = { textVersions: new WorkbenchTextVersions(root), projects: { readCanvas: async () => snapshot },
    listTextVersionRuns: async () => ({ runs }), readRecord: async id => runs.find(run => run.id === id) };
  await fs.writeFile(path.join(root, "稿件.txt"), "新的稿件");
  const { versions: [newer, older] } = await queryNodeTextVersions(owner, scope.projectId, scope.canvasId, { node: node.id });
  assert.deepEqual([newer.available, older.available, older.key], [false, true, "稿件"]);
  assert.deepEqual((await readNodeTextVersion(owner, scope, older.id)).bytes, known);
  await assert.rejects(queryNodeTextVersions(owner, scope.projectId, scope.canvasId, { node: node.id, version: newer.id }), { status: 410 });
  await assert.rejects(queryNodeTextVersions(owner, scope.projectId, scope.canvasId, { node: "another-node", version: older.id }), { status: 404 });
});

test("pre-upgrade manual edits list separately and only restore exact surviving bytes", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-legacy-edits-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const scope = { projectId: randomUUID(), canvasId: randomUUID(), nodeId: "writer" };
  const node = { id: scope.nodeId, kind: "command", config: {}, requirements: [{ key: "body" }] };
  const snapshot = { graph: { nodes: [node] } };
  const original = Buffer.from("原稿");
  const first = Buffer.from("第一轮改稿");
  const later = Buffer.from("\ufeff第二轮改稿\r\n");
  const artifact = { artifactId: randomUUID(), key: "body", path: "report.txt", root: "output",
    sha256: versionDigest(original), bytes: original.length };
  const run = { ...scope, id: randomUUID(), createdAt: "2026-12-06T08:00:00.000Z", snapshot,
    binding: { roots: { output: root } }, attempts: { writer: { id: randomUUID(), nodeId: scope.nodeId,
      state: "succeeded", outputText: original.toString(), artifacts: [artifact] } } };
  const edits = path.join(root, "artifact-edits", artifact.artifactId);
  const firstDigest = versionDigest(first), laterDigest = versionDigest(later);
  await fs.mkdir(edits, { recursive: true });
  await fs.writeFile(path.join(edits, `${firstDigest}.json`), JSON.stringify({
    editedAt: "2026-12-06T08:10:00.000Z", bytes: first.length, previous: artifact.sha256,
  }));
  await fs.writeFile(path.join(edits, `${laterDigest}.json`), JSON.stringify({
    editedAt: "2026-12-06T08:20:00.000Z", bytes: later.length, previous: firstDigest,
  }));
  await fs.writeFile(path.join(root, "report.txt"), later);
  const owner = { root, textVersions: new WorkbenchTextVersions(root), projects: { readCanvas: async () => snapshot },
    listTextVersionRuns: async () => ({ runs: [run] }), readRecord: async id => id === run.id ? run : undefined };
  const query = options => queryNodeTextVersions(owner, scope.projectId, scope.canvasId, { node: node.id, ...options });
  const { versions: [latest, overwritten, generated] } = await query();
  assert.deepEqual([latest.source, overwritten.source, generated.source], ["edited", "edited", "generated"]);
  assert.deepEqual([latest.available, overwritten.available, generated.available], [true, false, true]);
  assert.equal((await query({ version: latest.id })).text, "第二轮改稿\r\n");
  assert.deepEqual((await readNodeTextVersion(owner, scope, latest.id)).bytes, later);
  await assert.rejects(query({ version: overwritten.id }), { status: 410 });

  await owner.textVersions.record({ ...scope, ...latest }, later);
  const modern = await query();
  assert.deepEqual(modern.versions.map(version => version.id), [latest.id]);
  const legacy = await query({ cursor: modern.nextCursor });
  assert.deepEqual(legacy.versions.map(version => version.id), [overwritten.id, generated.id]);
});

test("legacy history cursors cross empty batches and reach old runs without scanning their bodies on select", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-legacy-cursor-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const scope = { projectId: randomUUID(), canvasId: randomUUID(), nodeId: "writer" };
  const node = { id: scope.nodeId, kind: "agent", config: { textOutput: true } };
  const canvas = { graph: { nodes: [node] } };
  const projects = { id: id => id, readCanvas: async () => canvas };
  const owner = new WorkbenchRuns({ workbenchRuntimeRoot: root }, projects, {}, () => {});
  t.after(() => owner.close());
  await fs.mkdir(path.join(root, "history"));
  const records = new Map();
  for (let index = 0; index < 28; index++) {
    const id = `a0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    const createdAt = new Date(Date.UTC(2026, 11, 6, 0, index)).toISOString();
    const hasVersion = index >= 24;
    const summary = { id, ...scope, createdAt, ...(index === 25 ? { textVersionsTracked: true } : {}) };
    records.set(id, { ...summary, snapshot: canvas, attempts: hasVersion ?
      { writer: { id: randomUUID(), nodeId: node.id, state: "succeeded", outputText: `稿件 ${index}` } } : {} });
    await fs.writeFile(path.join(root, "history", `${id}.json`), JSON.stringify(summary));
  }
  const reads = [];
  owner.readRecord = async id => { reads.push(id); return records.get(id); };
  const query = options => owner.nodeTextVersions(scope.projectId, scope.canvasId, { node: node.id, ...options });
  const first = await query();
  assert.equal(first.versions.length, 0);
  assert.ok(first.nextCursor);
  assert.equal(reads.length, 12);
  const next = await query({ cursor: first.nextCursor });
  assert.equal(next.versions.length, 0);
  assert.ok(next.nextCursor);
  assert.equal(reads.length, 24);
  const last = await query({ cursor: next.nextCursor });
  assert.equal(last.nextCursor, undefined);
  assert.equal(last.versions.length, 3);
  assert.equal(reads.length, 27);
  assert.equal((await query({ version: last.versions.at(-1).id })).text, "稿件 24");
  assert.equal(reads.length, 28);
});


test("opt-in preview uses the exact original run evidence when an archived body is missing", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-archive-preview-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const scope = { projectId: randomUUID(), canvasId: randomUUID(), nodeId: "writer" };
  const node = { id: scope.nodeId, kind: "command", config: {}, requirements: [{ key: "body" }] };
  const body = Buffer.from("\ufeff旧稿\r\n");
  const artifact = { artifactId: randomUUID(), key: "body", root: "output", path: "result.txt",
    sha256: versionDigest(body), bytes: body.length };
  const attempt = { id: randomUUID(), state: "succeeded", nodeId: node.id, outputText: "旧稿", artifacts: [artifact] };
  const snapshot = { graph: { nodes: [node, { ...node, id: "other" }] } };
  const run = { ...scope, id: randomUUID(), createdAt: "2026-12-12T07:00:00.000Z", snapshot,
    binding: { roots: { output: root } }, attempts: { writer: attempt } };
  const store = new WorkbenchTextVersions(root);
  const owner = { root, textVersions: store, projects: { readCanvas: async () => snapshot },
    listTextVersionRuns: async () => ({ runs: [run] }), readRecord: async id => id === run.id ? run : undefined };
  const query = params => queryNodeTextVersions(owner, scope.projectId, scope.canvasId, { node: node.id, ...params });
  await archiveGeneratedTextVersions(owner, run, node, attempt);
  const [row] = (await query()).versions;
  assert.equal(row.available, true);
  assert.deepEqual(await query({ version: row.id, preview: "1" }), { text: "旧稿\r\n", version: row });

  await fs.unlink(path.join(root, store.bodyPath(scope, row.revision)));
  await fs.writeFile(path.join(root, artifact.path), "现在的稿件");
  await assert.rejects(query({ version: row.id }), { status: 410 });
  await assert.rejects(readNodeTextVersion(owner, scope, row.id), { status: 410 });
  assert.deepEqual(await query({ version: row.id, preview: "1" }), {
    text: "旧稿\r\n", version: { ...row, available: false, preview: true },
  });
  await assert.rejects(query({ node: "other", version: row.id, preview: "1" }), { status: 404 });
  attempt.outputText = "不同的运行输出";
  await assert.rejects(query({ version: row.id, preview: "1" }), { status: 410 });
});
