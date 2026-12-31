import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { installWebRuntime } from "../src/webRuntime";
import type { WebPluginCatalog } from "../src/pluginCatalogClient";

register(new URL("./fixtures/web-module-lifecycle-loader.mjs", import.meta.url));
const api = await import("../src/pluginModules");
const { refreshWebPluginModules, disposeWebPluginModules } = api;
const { webPluginRecoverySnapshot } = await import("../src/pluginCatalogRecovery");

test("the recovery snapshot stays out of the public plugin runtime", () => {
  assert.equal("webPluginRecoverySnapshot" in api, false);
});

const snapshot = { generation: "current", revision: { plugins: 3, contributions: 4 } };
const ids = ["adapter", "page", "theme", "tools"];
const descriptors = ids.map(id => ({
  id, pluginId: "test." + id, version: "1", rev: "a".repeat(64), resourceMode: "package",
  entryPath: "web/client.mjs", instances: [{ instanceId: id }]
}));
const presentation: WebPluginCatalog = {
  ...snapshot, host: "web", schemaVersion: 2,
  plugins: descriptors.map(({ id, pluginId, version }) => ({
    instanceId: id, pluginId, status: "active",
    manifest: { id: pluginId, version, capabilities: [], hosts: ["web"] }
  })),
  contributions: [
    { kind: "theme", pluginId: "test.other", instanceId: "adapter", hosts: ["web"] },
    { kind: "page", pluginId: "test.page", instanceId: "page", hosts: ["web"] },
    { kind: "theme", pluginId: "test.theme", instanceId: "theme", hosts: ["web"] },
    { kind: "page", pluginId: "test.tools", instanceId: "tools", hosts: ["desktop"] }
  ]
};

for (const mode of ["match", "different generation", "different contributions", "older host", "no hints"] as const) {
  test("startup scheduling honors ownership and snapshot identity: " + mode, async t => {
    installWebRuntime({});
    const calls: [string, RequestPriority | undefined][] = [];
    const owners: string[] = [];
    const scope = globalThis as typeof globalThis & { __webModuleLifecycleTest?: unknown };
    scope.__webModuleLifecycleTest = { activate(id: string) { owners.push(id); } };
    const catalogSnapshot = mode === "different generation" ? { ...snapshot, generation: "earlier" }
      : mode === "different contributions" ? { ...snapshot, revision: { ...snapshot.revision, contributions: 3 } }
      : mode === "older host" ? undefined : snapshot;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.endsWith("/web/module.json")) return Response.json({ code: 0, data: { modules: descriptors, catalogSnapshot } });
      const id = url.split("/")[4]!;
      calls.push([id, init?.priority]);
      const pluginId = "test." + id, version = "1";
      return Response.json({ schemaVersion: 1, pluginId, version, entry: "client.mjs", styles: [],
        backend: { pluginId, version }, runtime: { abi: "rabi-web-runtime/1", imports: [] } });
    });
    try {
      await refreshWebPluginModules({ presentation: mode === "no hints" ? undefined : presentation });
      assert.deepEqual(calls, mode === "match"
        ? [["theme", "high"], ["page", "high"], ["adapter", "low"], ["tools", "low"]]
        : ids.map(id => [id, undefined]));
      assert.equal(webPluginRecoverySnapshot.value?.retained.size ?? 0, 0, "first activation uses the registration event");
      await refreshWebPluginModules({ presentation });
      assert.deepEqual([...(webPluginRecoverySnapshot.value?.retained ?? [])], mode === "match" || mode === "no hints" ? ["page"] : [],
        "only an unchanged owner confirmed by both snapshots can resume a page");
      assert.equal(calls.length, ids.length);
      assert.deepEqual(owners.sort(), [...ids].sort());
    } finally {
      await disposeWebPluginModules();
      assert.equal(webPluginRecoverySnapshot.value, undefined);
      delete scope.__webModuleLifecycleTest;
    }
  });
}
