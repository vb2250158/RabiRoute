import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  agentExecutionControls,
  executionControlsFromManifest,
  manifestDefaultExecutionControls,
  manifestDefaultExecutionTypes,
  registerAgentExecutionControls,
  resetAgentExecutionControlsForTests
} from "./agentExecutionControls.js";

const pluginsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "plugins");

function adapterManifests(): Map<string, Record<string, unknown>> {
  const manifests = new Map<string, Record<string, unknown>>();
  for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("io.rabiroute.agent.")) continue;
    const file = path.join(pluginsRoot, entry.name, "agent-adapter.json");
    if (!fs.existsSync(file)) continue;
    const json = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if (typeof json.type === "string") manifests.set(json.type, json);
  }
  return manifests;
}

test("兜底表与各端 manifest 的 executionControls 完全一致", () => {
  const manifests = adapterManifests();
  for (const type of manifestDefaultExecutionTypes()) {
    const manifest = manifests.get(type);
    assert.ok(manifest, `${type} 在 agent-adapter.json 里不存在`);
    const declared = manifest.executionControls as Record<string, unknown> | undefined;
    const expected = manifestDefaultExecutionControls(type);
    assert.ok(declared, `${type} 的 agent-adapter.json 缺 executionControls`);
    assert.equal(declared?.modelControls === true, expected?.modelControls, `${type} 的 modelControls 不一致`);
    assert.equal(declared?.inheritsRouteDefaults === true, expected?.inheritsRouteDefaults, `${type} 的 inheritsRouteDefaults 不一致`);
    assert.equal(declared?.selfManagedRuntime === true, expected?.selfManagedRuntime, `${type} 的 selfManagedRuntime 不一致`);
    assert.deepEqual([...(declared?.connectionFields as string[] | undefined ?? [])].sort(),
      [...(expected?.connectionFields ?? [])].sort(), `${type} 的 connectionFields 不一致`);
  }
});

test("声明了 executionControls 的端必须同时出现在兜底表里", () => {
  const declared = [...adapterManifests()]
    .filter(([, manifest]) => manifest.executionControls !== undefined)
    .map(([type]) => type)
    .sort();
  assert.deepEqual(declared, manifestDefaultExecutionTypes());
});

test("未声明执行选项能力的端一律拒绝 model / sandbox", () => {
  const declared = new Set(manifestDefaultExecutionTypes());
  for (const type of adapterManifests().keys()) {
    if (declared.has(type)) continue;
    const controls = agentExecutionControls(type);
    assert.equal(controls.modelControls, false, `${type} 不该允许 modelControls`);
    assert.equal(controls.selfManagedRuntime, false, `${type} 不该是自管运行时`);
    assert.deepEqual(controls.connectionFields, [], `${type} 不该有连接字段`);
  }
});

test("全 false 的声明换算成 undefined，不制造空能力对象", () => {
  assert.equal(executionControlsFromManifest({}), undefined);
  assert.equal(executionControlsFromManifest({ modelControls: false }), undefined);
  assert.equal(executionControlsFromManifest(undefined), undefined);
  assert.deepEqual(executionControlsFromManifest({ selfManagedRuntime: true }),
    { modelControls: false, inheritsRouteDefaults: false, selfManagedRuntime: true, connectionFields: [] });
});

test("运行时登记覆盖兜底表，撤销后回落", () => {
  try {
    registerAgentExecutionControls("codex", { modelControls: false, inheritsRouteDefaults: false, selfManagedRuntime: true, connectionFields: [] });
    assert.equal(agentExecutionControls("codex").selfManagedRuntime, true);
    registerAgentExecutionControls("codex", undefined);
    assert.equal(agentExecutionControls("codex").modelControls, true);
  } finally {
    resetAgentExecutionControlsForTests();
  }
});
