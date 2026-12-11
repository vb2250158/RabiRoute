import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { activate as activateRouteControl } from "../../src/plugins/io.rabiroute.manager.route-control/web/entry";
import { registerTrustedWebCommand, resolveWebCommandCatalog, webCommandsInSlot } from "../src/pluginCommands";
import { availableWebContributions } from "../src/pluginContributions";
import { registerPluginTranslations } from "../src/i18n/translationRegistry";
import type { WebPluginCatalog } from "../src/pluginCatalogClient";

test("the route-control package exposes role creation without a separate Add Route command", async () => {
  const owner = { instanceId: "manager:route-control", pluginId: "io.rabiroute.manager.route-control" };
  const root = new URL("../../src/plugins/io.rabiroute.manager.route-control/", import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL("rabi.plugin.json", root), "utf8"));
  const manager = fs.readFileSync(new URL("manager.mjs", root), "utf8");
  const declared = manager.match(/for \(const contribution of (\[[\s\S]*?\])\)\s*context\.contributions\.register/);
  assert.ok(declared, "Manager must declare the route-control contributions");
  const contributions = JSON.parse(declared[1]).map((item: any) => ({ kind: item.kind, id: item.id, ...item.value, ...owner }));
  const catalog: WebPluginCatalog = {
    schemaVersion: 2, generation: "generation", host: "web", revision: { plugins: 1, contributions: 1 },
    plugins: [{ ...owner, status: "active", manifest: { id: manifest.id, hosts: Object.keys(manifest.entries), capabilities: [] } }],
    contributions
  };
  assert.deepEqual(manifest.entries.web, { execution: "in_process", module: "./web/client.mjs" });
  const dispose = activateRouteControl({ registerTranslations: catalogs => registerPluginTranslations(owner.pluginId, catalogs), instanceIds: [owner.instanceId], forInstance: () => ({
    registerCommand: input => registerTrustedWebCommand({ ...input, ...owner })
  }) });
  try {
    const commands = resolveWebCommandCatalog(availableWebContributions(catalog));
    assert.equal(contributions.some((item: any) => item.handlerId === "web.add-route"), false);
    assert.deepEqual(webCommandsInSlot(commands, "topbar-primary", "/routes"), []);
    const addPersona = webCommandsInSlot(commands, "sidebar-footer-primary").find(command => command.handlerId === "web.create-role");
    assert.ok(addPersona);
    assert.equal(addPersona.label, "新建角色");
    let openedPersona = 0;
    await addPersona.execute({
      createRole: () => { openedPersona++; },
      openQuickSetup() { throw new Error("Persona creation must not open Route quick setup"); }, openManagerConfig() {},
      savePage: async () => {}, pageSaveState: () => ({}), notify() {}
    });
    assert.equal(openedPersona, 1);
  } finally { dispose(); }
  assert.deepEqual(resolveWebCommandCatalog(availableWebContributions(catalog)), []);
});

test("route-control is built and synchronized as an independent Web entry", () => {
  const vite = fs.readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  const sync = fs.readFileSync(new URL("../../scripts/sync-plugin-web-bundles.mjs", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
  assert.doesNotMatch(vite, /readdirSync/);
  // The app key names the published chunk, and the HTML entry shares the
  // canonical Vite root so Windows aliases cannot give Rollup a second path.
  assert.match(vite, /const root = realpathSync\.native\(fileURLToPath\(new URL\("\.", import\.meta\.url\)\)\)/);
  assert.match(vite, /input: \{ app: path\.join\(root, "index\.html"\) \}/);
  assert.match(vite, /preserveEntrySignatures: "exports-only"/);
  const pkg = JSON.parse(fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.route-control/package.json", import.meta.url), "utf8"));
  assert.equal(pkg.rabi.webSource, "web/entry.ts");
  assert.match(sync, /buildPluginWebPackages/);
  assert.match(sync, /allWeb: true/);
  assert.doesNotMatch(sync, /export \{ activate \} from/);
  assert.match(app, /pageCommands = computed\(\(\) => webCommandsInSlot\(pluginCatalogStore\.commands\.value, "topbar-primary", route\.path\)/);
  assert.match(app, /command\.handlerId !== "web\.save-page"/);
  assert.match(app, /v-for="command in pageCommands"/);
});
