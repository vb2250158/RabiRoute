import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns } from "./workbenchRuns.mjs";
import { fingerprintHandle } from "./workbenchArtifacts.mjs";
import { openMedia } from "./media.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const requirement = { key: "deliverable", root: "output", path: "result.*", type: "file", freshness: "produced" };
const node = id => ({ id, kind: "human", config: {}, requirements: [requirement] });
const declared = (key, nodeId) => ({ key, nodeId, artifactKey: requirement.key });

async function fixture(t) {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-outputs-"));
  try {
    const output = path.join(stateRoot, "output");
    await fs.mkdir(output);
    const runtime = {
      stateRoot, workbenchRuntimeRoot: path.join(stateRoot, "runs"), machineId: "artifact-host", generation: "test",
      workbenchBindings: async () => ({ workspaces: { test: { roots: { runtime: stateRoot, output, materials: output } } } }),
    };
    const projects = new VideoProjects(runtime);
    const project = await projects.createProjectV2({ id: randomUUID() });
    const canvas = await projects.readCanvas(project.id, project.defaultCanvasId);
    t.after(() => fs.rm(stateRoot, { recursive: true, force: true }));
    return { projects, projectId: project.id, canvas, runtime, output };
  } catch (error) {
    await fs.rm(stateRoot, { recursive: true, force: true });
    throw error;
  }
}

test("canvas file outputs validate and stay connected through old writes, cooperative edits, copy and import", async t => {
  const { projects, projectId, canvas } = await fixture(t);
  const saved = await projects.saveCanvas(projectId, canvas.id, {
    ...canvas, graph: { ...canvas.graph, nodes: [node("one"), node("two")] }, outputs: [declared("package", "one")],
  });
  await assert.rejects(projects.saveCanvas(projectId, saved.id, {
    ...saved, outputs: [declared("package", "one"), declared("package", "two")],
  }), /标识无效或重复/);
  await assert.rejects(projects.saveCanvas(projectId, saved.id, {
    ...saved, outputs: [{ ...saved.outputs[0], artifactKey: "unbound" }],
  }), /节点已声明的文件产物/);
  const { outputs: omitted, ...legacy } = saved;
  const base = await projects.saveCanvas(projectId, saved.id, { ...legacy, name: "旧客户端编辑" });
  assert.deepEqual(base.outputs, saved.outputs);
  await projects.saveCanvas(projectId, saved.id, { base, edited: { ...base, outputs: [...base.outputs, declared("remote", "two")] } }, undefined, true);
  const merged = await projects.saveCanvas(projectId, saved.id, {
    base, edited: { ...base, outputs: [{ ...base.outputs[0], label: "软件包" }] },
  }, undefined, true);
  assert.deepEqual(merged.outputs, [{ ...saved.outputs[0], label: "软件包" }, declared("remote", "two")]);
  const copied = await projects.copyCanvas(projectId, { id: randomUUID(), requestId: randomUUID(), sourceCanvasId: saved.id });
  const imported = await projects.importCanvas(projectId, { id: randomUUID(), source: merged });
  for (const result of [copied, imported]) {
    const readback = await projects.readCanvas(projectId, result.id);
    assert.notEqual(readback.outputs[0].nodeId, "one");
    assert.equal(readback.outputs[0].nodeId, readback.graph.nodes[0].id);
    assert.equal(readback.outputs[1].nodeId, readback.graph.nodes[1].id);
  }
  assert.deepEqual((await projects.saveCanvas(projectId, merged.id, { ...merged, outputs: [] })).outputs, []);
});

test("run artifact listing returns only verified files for the frozen output declarations and discloses paths on the execution machine", async t => {
  const { projects, projectId, canvas, runtime, output } = await fixture(t);
  const owner = new WorkbenchRuns(runtime, projects, { jobs: new Map() }, () => {});
  try {
    const saved = await projects.saveCanvas(projectId, canvas.id, {
      ...canvas, workspaceBindingKey: "test", graph: { ...canvas.graph, nodes: [
        { ...node("producer"), requirements: [requirement, { ...requirement, key: "internal", path: "internal.log" }] }, node("outside"),
      ] },
      outputs: [declared("软件包", "producer"), declared("outside", "outside")],
    });
    const { id: runId } = await owner.start(projectId, saved.id, { id: randomUUID(), revision: saved.revision, nodeIds: ["producer"] });
    await owner.flights.get(runId);
    assert.deepEqual((await owner.listArtifacts(runId)).outputs.map(row => row.status), ["pending", "not-produced"]);
    const binary = Buffer.from([0, 255, 42, 13]);
    const archive = Buffer.from("sample archive");
    const binaryPath = path.join(output, "result.custom");
    const archivePath = path.join(output, "result.zip");
    await fs.writeFile(binaryPath, binary);
    await fs.writeFile(archivePath, archive);
    await fs.writeFile(path.join(output, "result.empty"), "");
    await fs.writeFile(path.join(output, "internal.log"), "private node ledger");
    const attempt = (await owner.read(runId)).attempts.producer;
    await owner.completeHuman(runId, { nodeId: "producer", attemptId: attempt.id, identity: "test" });
    await owner.flights.get(runId);
    await projects.saveCanvas(projectId, saved.id, { ...saved, outputs: [] });

    const local = { assert() {}, localArtifactPathsAllowed: true };
    const sameHost = await owner.listArtifacts(runId, local);
    const remote = await owner.listArtifacts(runId, { assert() {} });
    assert.equal(sameHost.runId, runId);
    assert.equal(sameHost.outputs[0].key, "软件包");
    assert.equal(sameHost.outputs[0].status, "available");
    assert.deepEqual(sameHost.outputs[0].files.map(file => [file.fileName, file.sha256]), [
      ["result.custom", sha256(binary)], ["result.empty", sha256("")], ["result.zip", sha256(archive)],
    ]);
    const [file] = sameHost.outputs[0].files;
    assert.deepEqual(await fs.readFile(file.localPath), binary);
    assert.equal(file.downloadPath, `/api/workbench/v2/runs/${runId}/artifacts/${file.artifactId}`);
    assert.ok(remote.outputs[0].files.every(item => !Object.hasOwn(item, "localPath")));
    const response = await owner.outputArtifactContent(runId, file.artifactId, { headers: {} }, { assert() {} });
    assert.equal(response.headers["content-type"], "application/octet-stream");
    assert.match(response.headers["content-disposition"], /^attachment;/);
    const frames = [];
    for await (const frame of response.frames) frames.push(frame);
    assert.equal(sha256(Buffer.concat(frames)), file.sha256);
    const range = await owner.outputArtifactContent(runId, file.artifactId, { headers: { range: "bytes=1-2" } });
    assert.equal(range.status, 206);
    const rangeFrames = [];
    for await (const frame of range.frames) rangeFrames.push(frame);
    assert.deepEqual(Buffer.concat(rangeFrames), binary.subarray(1, 3));
    const invalid = await owner.outputArtifactContent(runId, file.artifactId, { headers: { range: "bytes=99-" } });
    assert.equal(invalid.status, 416);
    const empty = await owner.outputArtifactContent(runId, sameHost.outputs[0].files[1].artifactId, { headers: {} }, { assert() {} });
    assert.equal(empty.headers["content-length"], "0");
    for await (const frame of empty.frames) assert.fail(`unexpected empty artifact frame: ${frame.length}`);
    const internal = (await owner.read(runId)).attempts.producer.artifacts.find(item => item.key === "internal");
    await assert.rejects(owner.outputArtifactContent(runId, internal.artifactId, { headers: {} }), { status: 404 });
    const legacy = await owner.artifactContent(runId, internal.artifactId, { headers: {} });
    assert.equal(legacy.status, 200);
    assert.match(legacy.headers["content-disposition"], /^inline;/);
    await legacy.cancel();
    runtime.machineId = "other-host";
    assert.ok((await owner.listArtifacts(runId, local)).outputs[0].files.every(item => !Object.hasOwn(item, "localPath")));
    runtime.machineId = "artifact-host";

    await fs.writeFile(binaryPath, Buffer.from([1, 2, 3, 4]));
    await fs.unlink(archivePath);
    const unavailable = (await owner.listArtifacts(runId, local)).outputs[0];
    assert.equal(unavailable.status, "partial");
    assert.deepEqual(unavailable.files.map(item => item.status), ["changed", "available", "missing"]);
    assert.ok(unavailable.files.filter(item => item.status !== "available").every(item => !item.localPath && !item.downloadPath));
    const denied = new Error("connection revoked");
    await assert.rejects(owner.listArtifacts(runId, { assert() { throw denied; } }), denied);
  } finally {
    await owner.close();
  }
});

test("verified streaming uses the opened file and releases it after completion and cancellation", async t => {
  const { output } = await fixture(t);
  const file = path.join(output, "verified.bin");
  const binary = Buffer.from([12, 23, 34]);
  await fs.writeFile(file, binary);
  const unboundPath = path.join(output, "unbound.bin");
  const fileHandle = await fs.open(file, "r");
  try {
    const { verifiedStat } = await fingerprintHandle(fileHandle);
    const media = await openMedia({ headers: {} }, unboundPath, "application/octet-stream", "verified.bin", undefined, {
      fileHandle, verifiedStat, attachment: true,
    });
    const frames = [];
    for await (const frame of media.frames) frames.push(frame);
    assert.deepEqual(Buffer.concat(frames), binary);
    assert.equal(fileHandle.fd, -1);
  } finally {
    await fileHandle.close();
  }
  const cancelledHandle = await fs.open(file, "r");
  try {
    const { verifiedStat } = await fingerprintHandle(cancelledHandle);
    const controller = new AbortController();
    const media = await openMedia({ headers: {} }, unboundPath, "application/octet-stream", "verified.bin", undefined, {
      fileHandle: cancelledHandle, verifiedStat, signal: controller.signal,
    });
    controller.abort();
    await media.cancel();
    assert.equal(cancelledHandle.fd, -1);
  } finally {
    await cancelledHandle.close();
  }
});
