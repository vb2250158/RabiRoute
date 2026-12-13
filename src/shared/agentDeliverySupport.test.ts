import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  agentDeliveryFieldOwner,
  agentDeliveryFields,
  agentDeliverySupport,
  deliverySupportFromManifest,
  manifestDefaultDeliverySupport,
  manifestDefaultDeliveryTypes,
  registerAgentDeliverySupport,
  resetAgentDeliverySupportForTests
} from "./agentDeliverySupport.js";

const pluginsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "plugins");

/** 读所有 agent 端的 manifest，按 `type` 建索引。目录名与 type 不一一对应，所以按内容取。 */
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

test("兜底表与各端 manifest 的 turnDelivery 完全一致", () => {
  const manifests = adapterManifests();
  for (const type of manifestDefaultDeliveryTypes()) {
    const manifest = manifests.get(type);
    assert.ok(manifest, `${type} 在 agent-adapter.json 里不存在`);
    const declared = manifest.turnDelivery as Record<string, unknown> | undefined;
    const expected = manifestDefaultDeliverySupport(type);
    assert.ok(declared, `${type} 的 agent-adapter.json 缺 turnDelivery`);
    assert.equal(declared?.insert === true, expected?.insert, `${type} 的 insert 不一致`);
    assert.equal(declared?.queue === true, expected?.queue, `${type} 的 queue 不一致`);
    assert.equal(declared?.field, expected?.field, `${type} 的 field 不一致`);
    assert.equal(declared?.fallbackMode, expected?.fallbackMode, `${type} 的 fallbackMode 不一致`);
  }
});

test("声明了 turnDelivery 的端必须同时出现在兜底表里，否则发布后判定会漏", () => {
  const declared = [...adapterManifests()]
    .filter(([, manifest]) => manifest.turnDelivery !== undefined)
    .map(([type]) => type)
    .sort();
  assert.deepEqual(declared, manifestDefaultDeliveryTypes());
});

test("每个端专属字段只归一个端所有", () => {
  const owners = new Map<string, string>();
  for (const field of agentDeliveryFields()) {
    const owner = agentDeliveryFieldOwner(field);
    assert.ok(owner, `${field} 没有归属端`);
    assert.equal(owners.get(field) ?? owner.type, owner.type, `${field} 被多个端声明`);
    owners.set(field, owner.type);
  }
});

test("未声明 turnDelivery 的端一律视为不支持选择投递方式", () => {
  const declared = new Set(manifestDefaultDeliveryTypes());
  for (const type of adapterManifests().keys()) {
    if (declared.has(type)) continue;
    assert.equal(agentDeliverySupport(type), undefined, `${type} 不该拿到投递能力`);
  }
});

test("manifest 声明的换算不把 followsAgentSetting 当成能力", () => {
  assert.equal(deliverySupportFromManifest({ followsAgentSetting: true }), undefined);
  assert.equal(deliverySupportFromManifest({ insert: false, queue: false }), undefined);
  assert.deepEqual(deliverySupportFromManifest({ insert: true, queue: true }),
    { insert: true, queue: true });
});

test("运行时登记覆盖兜底表，撤销登记后回落到兜底", () => {
  try {
    registerAgentDeliverySupport("codex", { insert: true, queue: false, field: "codexDeliveryMode", label: "Codex (test)" });
    assert.equal(agentDeliverySupport("codex")?.queue, false);
    assert.equal(agentDeliveryFieldOwner("codexDeliveryMode")?.label, "Codex (test)");
    registerAgentDeliverySupport("codex", undefined);
    assert.equal(agentDeliverySupport("codex")?.queue, true);
  } finally {
    resetAgentDeliverySupportForTests();
  }
});
