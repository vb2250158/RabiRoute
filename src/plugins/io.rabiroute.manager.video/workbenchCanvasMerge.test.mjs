import test from "node:test";
import assert from "node:assert/strict";
import { mergeCanvasEdits } from "./workbenchCanvasMerge.mjs";

const canvas = (view, extra = {}) => ({ version: 2, id: "canvas", name: "画布", revision: 1, updatedAt: "2026-12-08T00:00:00.000Z",
  workspaceBindingKey: "", variables: [], graph: { nodes: [], edges: [], groups: [] }, ...(view ? { view } : {}), ...extra });

test("the archived canvas view merges like any other canvas edit", () => {
  const base = canvas({ scale: 1, x: 0, y: 0 });
  // 没改视图的一方保留服务端较新的视图，同时也保留自己改的名称。
  const untouched = mergeCanvasEdits(base, canvas({ scale: 1, x: 0, y: 0 }, { name: "改名" }),
    canvas({ scale: 0.8, x: 40, y: 90 }, { revision: 2 }));
  assert.deepEqual(untouched.view, { scale: 0.8, x: 40, y: 90 });
  assert.equal(untouched.name, "改名");
  // 本地改了视图、服务端没改时采用本地值。
  const local = mergeCanvasEdits(base, canvas({ scale: 0.5, x: 10, y: 20 }), canvas({ scale: 1, x: 0, y: 0 }, { revision: 2 }));
  assert.deepEqual(local.view, { scale: 0.5, x: 10, y: 20 });
  // 两边都改成不同视图时才报原有字段级冲突。
  assert.throws(() => mergeCanvasEdits(base, canvas({ scale: 0.5, x: 10, y: 20 }),
    canvas({ scale: 1.2, x: 3, y: 4 }, { revision: 2 })), error => error.status === 409);
});

test("an old canvas without a view accepts the first archive", () => {
  const legacy = canvas(undefined);
  const merged = mergeCanvasEdits(legacy, canvas({ scale: 0.75, x: -20, y: 30 }), { ...legacy, revision: 2 });
  assert.deepEqual(merged.view, { scale: 0.75, x: -20, y: 30 });
});
