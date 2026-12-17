import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileScript, compileStyle, parse } from "@vue/compiler-sfc";
import { pluginFamily, pluginMatches, recoveryPackages } from "../src/pluginLibraryView";
import type { AvailablePluginPackage, ManagedPlugin } from "../src/pluginManagementClient";

function plugin(id: string, enabled = true, capabilities: string[] = []): ManagedPlugin {
  return {
    instanceId: id + ":instance", pluginId: id, enabled, installed: true, status: enabled ? "failed" : "inactive",
    manifest: { id, version: "1.0.0", capabilities, hosts: ["manager"] }, missingCapabilities: [],
  };
}

test("plugin filters use capabilities and enabled flags independently of transient runtime status", () => {
  const agent = plugin("custom", true, ["agent.adapter.example@1"]);
  assert.equal(pluginFamily(agent), "agent");
  assert.equal(pluginFamily(plugin("io.rabiroute.agent.example", false)), "agent");
  assert.equal(pluginFamily(plugin("bridge", false, ["endpoint.example@1"])), "endpoint");
  assert.equal(pluginFamily(plugin("io.rabiroute.endpoint.test")), "endpoint");
  assert.equal(pluginFamily(plugin("io.rabiroute.manager.core")), "service");
  assert.equal(pluginMatches(agent, "agent", "enabled"), true);
  assert.equal(pluginMatches(agent, "agent", "disabled"), false);
  assert.equal(pluginMatches(agent, "service", "enabled"), false);
  assert.equal(pluginMatches(plugin("io.rabiroute.endpoint.test", false), "all", "disabled"), true);
});

test("plugin recovery matches only the removed instance's original package, never replacing a live or retiring plugin", () => {
  const original = { pluginId: "test", instanceId: "first", version: "1.0" };
  const pack: AvailablePluginPackage = { pluginId: "test", version: "1.0", source: "local", instanceIds: [], manifest: { hosts: [] } };
  const other = { ...pack, version: "2.0" };
  assert.equal(recoveryPackages([original], [], [other, pack])[0].pack, pack);
  assert.equal(recoveryPackages([original], [], [other])[0].pack, undefined);
  assert.equal(recoveryPackages([original], [], [{ ...pack, instanceIds: ["other"] }])[0].pack, undefined);
  assert.deepEqual(recoveryPackages([original], [plugin("test")], [pack]), []);
  assert.deepEqual(recoveryPackages([original], [{ ...plugin("test"), installed: false, status: "stopping" }], [pack]), []);
  assert.deepEqual(recoveryPackages([original], [{ ...plugin("other"), instanceId: "first" }], [pack]), []);
});

test("runtime and plugin templates compile with the shell tabs, search and update controls", () => {
  for (const path of [
    "../../src/plugins/io.rabiroute.manager.diagnostics/web/pages/RuntimeLogPage.vue",
    "../src/pages/PluginsPage.vue", "../src/components/PluginLibraryToolbar.vue",
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const { descriptor, errors } = parse(source, { filename: path });
    assert.deepEqual(errors, []);
    const script = compileScript(descriptor, { id: "system-page", inlineTemplate: true });
    assert.ok(script.content);
    for (const style of descriptor.styles) {
      assert.deepEqual(compileStyle({ id: "system-page", filename: path, source: style.content, scoped: true }).errors, []);
    }
    if (path.endsWith("PluginsPage.vue")) {
      assert.match(source, /id="update-tools"/);
      assert.match(source, /<UpdateCenter v-if="tab === 'updates'"/);
      assert.match(source, /<v-autocomplete v-model="status"/);
    } else if (path.endsWith("RuntimeLogPage.vue")) {
      assert.match(source, /<DiagnosticsTabs/);
      assert.match(source, /v-model="selectedPlugins"/);
      assert.match(source, /v-model="selectedModules"/);
    }
  }
});
