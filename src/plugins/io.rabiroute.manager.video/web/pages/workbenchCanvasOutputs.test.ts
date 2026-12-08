import { strict as assert } from "node:assert";
import { test } from "node:test";
import { canvasOutputSources, validatedCanvasOutputs } from "./workbenchCanvasOutputs.ts";
import type { FlowNode } from "./workbenchEditor";

const nodes: FlowNode[] = [{ id: "build", kind: "command", title: "构建游戏", config: {}, requirements: [
  { key: "bundle", root: "output", path: "build/*.zip", type: "file" },
  { key: "receipt", root: "output", path: "receipt.binary" },
  { key: "directory", root: "output", path: "build", type: "directory" },
] }, { id: "old", kind: "agent", config: {} }];

test("public output sources use stable node and requirement keys for arbitrary files", () => {
  assert.deepEqual(canvasOutputSources(nodes).map(({ title, path, value }) => ({ title, path, value })), [
    { title: "构建游戏 · bundle", path: "output/build/*.zip", value: '["build","bundle"]' },
    { title: "构建游戏 · receipt", path: "output/receipt.binary", value: '["build","receipt"]' },
  ]);
  assert.deepEqual(validatedCanvasOutputs([{ key: "  游戏压缩包  ", label: "  ", nodeId: "build", artifactKey: "bundle" }], nodes), [
    { key: "游戏压缩包", nodeId: "build", artifactKey: "bundle" },
  ]);
  assert.deepEqual(validatedCanvasOutputs([], nodes), []);
});

test("public output editor rejects whitespace duplicates and missing file declarations", () => {
  const result = { key: "game", nodeId: "build", artifactKey: "bundle" };
  assert.throws(() => validatedCanvasOutputs([result, { ...result, key: " game " }], nodes), /标识「game」重复/);
  assert.throws(() => validatedCanvasOutputs([{ ...result, nodeId: "old" }], nodes), /对应的节点文件/);
  assert.throws(() => validatedCanvasOutputs([{ ...result, artifactKey: "directory" }], nodes), /对应的节点文件/);
});
