import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createVisualCanvas, createVisualCanvasTools } from "../../../packages/assistant-runtime/src/visual-canvas.js";
import { ComputerControlService } from "../lib/computer-control-service.mjs";
import { resolveComputerCanvas, visualCanvasDocumentSchema } from "../lib/computer-visual-canvas.mjs";
import { collectReleaseAssetPaths, readReleaseAsset } from "../lib/release-assets.mjs";

const fixture = {
  title: "分组说明",
  nodes: [
    { kind: "text", x: 24, y: 25, width: 850, height: 100, text: "卡片位置 <script> · 鱼 & 星" },
    { kind: "ellipse", x: 45, y: 130, width: 170, height: 120 },
    { kind: "arrow", x: 230, y: 130, width: 120, height: 70 },
    { kind: "polyline", x: 370, y: 130, width: 200, height: 70, points: [[1, 2], [150, 60]] },
    { kind: "table", x: 45, y: 280, width: 400, height: 210, columns: ["状态", "备注"], rows: [["可见", "无语音助手"]] },
    { kind: "chart", x: 460, y: 230, width: 450, height: 260, title: "比例", chartType: "pie",
      labels: ["甲", "乙"], series: [{ name: "组", values: [2, 3] }] }
  ],
  sources: [{ label: "来源", url: "https://example.invalid/data" }]
};

test("computer and assistant use the same document schema and validation", () => {
  const voice = createVisualCanvasTools(createVisualCanvas()).tools[0];
  assert.equal(voice.function.parameters.properties.document, visualCanvasDocumentSchema);
  assert.throws(() => resolveComputerCanvas({
    ...fixture, nodes: [{ ...fixture.nodes[0], y: 470 }]
  }), { code: "ASSISTANT_CANVAS_INVALID", path: "nodes[0].height" });
  assert.throws(() => resolveComputerCanvas({
    ...fixture, nodes: [{ ...fixture.nodes[0], href: "file:///secret" }]
  }), { code: "ASSISTANT_CANVAS_INVALID", path: "nodes[0].href" });
});

test("the shared paint output has only local geometry and escaped text", () => {
  const result = resolveComputerCanvas(fixture);
  assert.equal(result.document.nodes[0].fontSize, 28);
  assert.equal(result.document.sources[0].url, fixture.sources[0].url);
  const { mimeType, data, width, height } = result.image;
  assert.deepEqual({ mimeType, width, height }, { mimeType: "image/svg+xml", width: 960, height: 540 });
  const contents = Buffer.from(data, "base64").toString("utf8");
  assert.match(contents, /卡片位置 &lt;script&gt; · 鱼 &amp; 星/);
  assert.match(contents, /<path d="[^"]+A/);
  assert.match(contents, /<mask id="clip-0"/);
  assert.match(contents, /<g mask="url\(#clip-0\)">/);
  assert.match(contents, /无语音助手/);
  assert.doesNotMatch(contents, /<script|<image|<style|href=|example\.invalid/);
});

test("the signed Agent package resolves the same canvas without the source checkout", async t => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const agentRoot = path.join(root, "apps/rabi-agent");
  const options = { pluginSourceRoot: root };
  const output = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-canvas-package-"));
  t.after(() => fs.rm(output, { recursive: true, force: true }));
  const files = collectReleaseAssetPaths(agentRoot, "", { ...options, trackingAssets: new Set(), gamepadAssets: new Set() });
  const adapter = "lib/computer-visual-canvas.mjs";
  const shared = "lib/shared/visual-canvas.mjs";
  assert.ok(files.includes(adapter));
  assert.ok(files.includes(shared));
  for (const relative of [adapter, shared]) {
    const destination = path.join(output, relative);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, readReleaseAsset(agentRoot, relative, options));
  }
  const packaged = await import(pathToFileURL(path.join(output, adapter)).href);
  assert.deepEqual(packaged.resolveComputerCanvas(fixture), resolveComputerCanvas(fixture));
});

test("computer annotation owns canvas admission, updates and automatic cleanup", async t => {
  const requests = [];
  const native = Object.assign(new EventEmitter(), {
    async request(action, body, options) {
      options?.beforeSend?.();
      requests.push({ action, body });
      if (action === "annotation.track.start") return { state: "tracking", canvasBounds: body.canvas.bounds };
      return { state: action === "annotation.clear" ? "cleared" : "visible" };
    },
    async close() {}
  });
  const owner = new ComputerControlService({ native, instanceId: "canvas-computer" });
  t.after(() => owner.stop());
  const layerId = "canvas";
  const bounds = { x: -100, y: 200, width: 480, height: 270 };
  const execute = (action, request = {}) => owner.execute({ action, requestId: randomUUID(), layerId, ...request }, { sourceId: "canvas-agent", taskId: "canvas-task" });
  const show = await execute("annotation.show", { objects: [], durationMs: null,
    source: { kind: "desktop", coordinateSpace: "desktop", instanceId: "canvas-computer" },
    canvas: { document: fixture, bounds } });
  const admittedCanvas = requests.at(-1).body.canvas;
  assert.deepEqual(admittedCanvas.bounds, bounds);
  assert.equal(admittedCanvas.image.mimeType, "image/svg+xml");
  assert.equal(admittedCanvas.document, undefined);
  const visible = await execute("annotation.status");
  assert.deepEqual(visible.canvas.document, resolveComputerCanvas(fixture).document);
  assert.equal(visible.canvas.image, undefined);

  await assert.rejects(execute("annotation.update", { expectedVersion: show.version,
    canvas: { document: { ...fixture, nodes: [] }, bounds } }), { code: "COMPUTER_CANVAS_INVALID", field: "canvas.document.nodes" });
  assert.equal(requests.length, 1);
  assert.deepEqual((await execute("annotation.status")).canvas, visible.canvas);

  await execute("annotation.update", { expectedVersion: show.version, durationMs: 20,
    canvas: { document: { ...fixture, title: "更新后" }, bounds: { ...bounds, x: 180 } } });
  const updated = await execute("annotation.status");
  assert.equal(updated.canvas.document.title, "更新后");
  assert.equal(updated.canvas.bounds.x, 180);
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline && requests.at(-1).action !== "annotation.clear") await wait(10);
  assert.equal(requests.at(-1).action, "annotation.clear");
  assert.equal((await execute("annotation.status")).state, "absent");

  const tracking = { source: { frameId: "observed-frame" }, targets: [{ id: "card", bounds }], taskId: "canvas-task" };
  await assert.rejects(execute("annotation.track.start", { ...tracking,
    canvas: { document: fixture, bounds, targetId: "missing" } }), { code: "COMPUTER_CANVAS_INVALID", field: "canvas.targetId" });
  const tracked = await execute("annotation.track.start", { ...tracking,
    canvas: { document: fixture, bounds, targetId: "card" } });
  assert.equal(requests.at(-1).body.canvas.targetId, "card");
  const moved = { ...bounds, x: bounds.x + 50 };
  native.emit("tracking", { trackingId: tracked.trackingId, state: "tracking", canvasBounds: moved });
  assert.deepEqual((await execute("annotation.status")).canvasBounds, moved);
  native.emit("tracking", { trackingId: tracked.trackingId, state: "lost", canvasBounds: null });
  const lost = await execute("annotation.status");
  assert.equal(lost.canvasBounds, null);
  assert.equal(lost.canvas.document.title, fixture.title);
  await execute("annotation.clear");
  assert.equal((await execute("annotation.status")).state, "absent");
});
