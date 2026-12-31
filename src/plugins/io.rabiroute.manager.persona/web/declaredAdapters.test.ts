import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { WebPluginCatalog } from "../../../../ribiwebgui/src/pluginCatalogClient";
import { declaredAdapters } from "../../../../ribiwebgui/src/agentSessions/declaredAdapters";

const pluginId = "io.rabiroute.agent.codex";
const prefix = "../../../../src/plugins/" + pluginId + "/";
const descriptor = JSON.parse(readFileSync(new URL("../../" + pluginId + "/" + "agent-adapter.json", import.meta.url), "utf8"));
const instanceId = "adapter";
const plugin = { instanceId, pluginId, status: "inactive", manifest: { id: pluginId, version: "1", capabilities: [descriptor.capability], hosts: ["manager"] } } as const;
const catalog: WebPluginCatalog = { host: "web", schemaVersion: 2, generation: "example", revision: { plugins: 1, contributions: 0 },
  plugins: [plugin], contributions: [] };
const declarations = { [prefix + "agent-adapter.json"]: descriptor };
const versions = { [prefix + "rabi.plugin.json"]: "1" };

test("module support survives inactive adapters and absent usage and state services", () => {
  const result = declaredAdapters(catalog, declarations, versions);
  assert.equal(result.declarations.length, 1);
  const manifest = result.declarations[0]!.manifest;
  assert.equal(manifest.agentStateReporting, true);
  assert.deepEqual(manifest.capabilities.agentServices, descriptor.agentServices);
  assert.deepEqual(manifest.capabilities.turnDelivery, descriptor.turnDelivery);
  assert.deepEqual(manifest.capabilities.rabiEnhancements, descriptor.rabiEnhancements);
  assert.deepEqual(declaredAdapters({ ...catalog, plugins: [] }, declarations, versions).declarations, []);
  assert.deepEqual(declaredAdapters(catalog, declarations, {}).unavailable, [pluginId]);
});

test("external module declarations require a matching catalog owner and capability", () => {
  const item = { instanceId, pluginId, kind: "agent-adapter", ...descriptor };
  const read = (contribution: unknown) => declaredAdapters({ ...catalog, contributions: [contribution] }, {}, {}).declarations.length;
  assert.equal(read(item), 1);
  assert.equal(read({ ...item, pluginId: "other" }), 0);
  assert.equal(read({ ...item, capability: "agent.adapter.other@1" }), 0);
});

test("the support dialog never starts a device check or reads the directory cache", () => {
  const source = readFileSync(new URL("../../../../ribiwebgui/src/agentSessions/components/AgentAdapterCapabilitiesDialog.vue", import.meta.url), "utf8");
  assert.doesNotMatch(source, /agentEndSetup|agentEndPreview|agent-adapters\/setup|installedOnly|仅看本机|stateControlEnabled|usageEnabled/);
});

test("the shared capability dialog reads the matching adapter descriptor and plugin version", () => {
  const dialog = new URL("../../../../ribiwebgui/src/agentSessions/components/AgentAdapterCapabilitiesDialog.vue", import.meta.url);
  const source = readFileSync(dialog, "utf8");
  for (const name of ["agent-adapter.json", "rabi.plugin.json"]) {
    const pattern = prefix + name;
    assert.ok(source.includes(pattern.replace(pluginId, "*")), name);
    assert.equal(new URL(pattern, dialog).href, new URL("../../" + pluginId + "/" + name, import.meta.url).href);
  }
  assert.deepEqual(declaredAdapters(catalog, declarations, { [prefix + "rabi.plugin.json"]: "other" }).unavailable, [pluginId]);
});
