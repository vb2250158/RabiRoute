import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hashPluginPackage } from "../plugin-kernel/packageLoader.js";
import { PluginProfileSettings } from "../plugin-runtime-host/profileSettings.js";
import { createAgentAdapterHostPorts } from "./agentAdapterHostPorts.js";
import { mountAgentPluginRuntime } from "./agentPluginRuntime.js";
import { RabiCordisHost } from "./cordisHost.js";
import { mountGatewayEndpointPlugins } from "./gatewayEndpointPlugins.js";

for (const kind of ["agent", "gateway"]) test(kind + " follows the release selection without restarting", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "runtime-selection-"));
  const host = new RabiCordisHost();
  let agent: Awaited<ReturnType<typeof mountAgentPluginRuntime>> | undefined;
  t.after(async () => {
    await agent?.dispose();
    await host.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const managed = path.join(root, "data/plugins/packages"), shipped = path.join(root, "versions/fixture/dist/plugins/packages");
  const profilePath = path.join(shipped, "../profiles/desktop.json"), settingsRoot = path.join(root, "data/plugins/settings");
  const migrationsPath = path.join(shipped, "../profiles/package-migrations.json");
  const plugin = "io.test.local", version = "1.0.0", id = "unit", key = plugin + "@" + version;
  const options = { profilePath, settingsRoot, migrationsPath, stateRoot: root, packageRoots: [managed, shipped],
    runtimeRoot: path.join(root, "runtime"), watch: false };
  const settings = new PluginProfileSettings(options);
  const capability = "agent.adapter.unit@1";
  await fs.mkdir(path.dirname(profilePath), { recursive: true });
  await fs.writeFile(profilePath, JSON.stringify({ schemaVersion: 2, readyRequires: [],
    instances: [{ id, package: plugin, version, enabled: true, config: {}, grants: [] }] }));
  for (const base of [managed, shipped]) {
    const folder = path.join(base, plugin, version);
    await fs.mkdir(folder, { recursive: true });
    const entry = { execution: "in_process", module: "./plugin.mjs" };
    await fs.writeFile(path.join(folder, "rabi.plugin.json"), JSON.stringify({ schemaVersion: 2, id: plugin, version,
      entries: { manager: entry, gateway: entry }, provides: [capability], requires: [], optional: [], permissions: [] }));
    await fs.writeFile(path.join(folder, "agent-adapter.json"), JSON.stringify({ type: id, capability, sessionBinding: {},
      manifest: { type: id, label: id, maturity: "experimental", transport: { protocol: "test", mode: "test" }, capabilities: {} } }));
    await fs.writeFile(path.join(folder, "plugin.mjs"),
      "export function activate(ctx){ctx.services.provide('agent.adapter.unit@1', {shipped: " + (base === shipped) + "})}");
  }
  const runtime = kind === "agent"
    ? await mountAgentPluginRuntime({ ...options, host: "manager", hostPorts: createAgentAdapterHostPorts() })
    : await mountGatewayEndpointPlugins(host, { ...options, agentsOnly: true, adapterTypes: [] });
  if ("dispose" in runtime) agent = runtime;
  const current = () => {
    const item = runtime.current().records.find(row => row.identity.instanceId === id);
    assert.equal(item?.status, "active", JSON.stringify(runtime.diagnostics()));
    return item!.identity.revision;
  };
  const original = await hashPluginPackage(path.join(managed, plugin, version));
  const bundled = await hashPluginPackage(path.join(shipped, plugin, version));
  assert.equal(current(), original);
  const prior = await settings.selections();
  const selected = await settings.selectVersions({ ...prior, bundled: [key],
    managedRecovery: { [key]: { instanceId: id, owner: "6d774425-466b-4d80-9981-f703b30db171", managed: original, bundled } } }, (await settings.snapshot()).revision, () => {});
  await runtime.reconcile();
  assert.equal(current(), bundled);
  const { managedRecovery } = await settings.selections();
  await settings.selectVersions({ ...prior, managedRecovery }, selected.revision, () => {});
  await runtime.reconcile();
  assert.equal(current(), original);
});
