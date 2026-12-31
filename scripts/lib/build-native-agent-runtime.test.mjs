import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { buildInstanceAgentRuntime } from "./build-native-agent-runtime.mjs";

async function fixture(t, entry) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "native-agent-module-urls-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (relative, contents) => {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof contents === "string" ? contents : JSON.stringify(contents));
  };
  await write("package.json", { name: "native-runtime-fixture", version: "0.7.0", type: "module" });
  await write("apps/rabi-agent/package.json", { name: "fixture-agent", dependencies: {} });
  await write("plugins/contracts/plugin-sdk/index.mjs", "export const fixture = true;\n");
  await write("plugins/profiles/package-migrations.json", { schemaVersion: 1, packages: [] });
  await write("dist/agent-hooks/fixture.mjs", "export const hook = true;\n");
  const plugin = "dist/plugins/packages/io.test.agent/1.0.0/";
  await write(plugin + "rabi.plugin.json", { schemaVersion: 2, id: "io.test.agent", version: "1.0.0",
    entries: { manager: { execution: "in_process", module: "./manager.mjs" } }, provides: ["agent.adapter.fixture@1"] });
  await write(plugin + "agent-adapter.json", { type: "fixture", capability: "agent.adapter.fixture@1", manifest: { type: "fixture" } });
  await write(plugin + "runtime.mjs", "export const hostModules = [];\n");
  await write("dist/plugins/profiles/desktop.json", { schemaVersion: 2, readyRequires: [], instances: [
    { id: "fixture:agent", package: "io.test.agent", version: "1.0.0", enabled: true, config: {}, grants: [] }
  ] });
  for (const [module, names] of [
    ["agentAdapters/remoteAgentManager", ["mountRemoteAgentManager"]],
    ["runtime/agentPluginRuntime", ["mountAgentPluginRuntime"]],
    ["runtime/agentAdapterHostPorts", ["createAgentAdapterHostPorts"]],
    ["manager/agentManagerProviders", ["resolvePublishedAgentManagerProviders", "invokeAgentManagerOperation"]],
    ["manager/agentAdapterCatalogWorker", ["executeAgentAdapterCatalogWorkerTask"]]
  ]) await write("src/" + module + ".ts", names.map(name => `export function ${name}() {}`).join("\n"));
  await write("src/agentAdapters/instanceManagement.ts", entry);
  return { root, write, output: path.join(root, "apps/rabi-agent/runtime") };
}

test("directory module URLs remain locators while actual module imports and resource bytes are copied", async t => {
  const f = await fixture(t, 'export { value } from "./fixture-helper.js"; export const packageUrl = new URL("../../", import.meta.url).href; export const assetsUrl = new URL("../../assets/", import.meta.url).href; export const resourceUrl = new URL("../../resources/value.txt", import.meta.url);');
  await f.write("src/agentAdapters/fixture-helper.ts", 'export const value = { original: "shared module" };\n');
  await f.write("assets/unreferenced.txt", "Directory locators do not copy a whole tree.");
  await f.write("resources/value.txt", Buffer.from("original resource bytes\r\n").toString());
  await buildInstanceAgentRuntime(f.root);
  const owner = await import(pathToFileURL(path.join(f.output, "management.mjs")).href);
  const helper = await import(pathToFileURL(path.join(f.output, "backend/src/agentAdapters/fixture-helper.js")).href);
  assert.equal(owner.value, helper.value, "native module boundaries preserve the original shared object");
  assert.equal(owner.packageUrl, pathToFileURL(path.join(f.output, "backend") + path.sep).href);
  assert.equal(await fs.readFile(owner.resourceUrl, "utf8"), "original resource bytes\r\n");
  await assert.rejects(fs.access(path.join(f.output, "backend/assets/unreferenced.txt")), { code: "ENOENT" });
  const evidence = JSON.parse(await fs.readFile(path.join(f.output, "native-runtime-build.json"), "utf8"));
  assert.ok(evidence.modules.includes("src/agentAdapters/fixture-helper.ts"));
  assert.ok(!evidence.modules.includes("") && !evidence.modules.includes("assets"));
});

test("a directory used by both import and URL remains an invalid real module dependency", async t => {
  const f = await fixture(t, 'import "./directory"; export const locator = new URL("./directory", import.meta.url);');
  await f.write("src/agentAdapters/directory/index.ts", "export const value = 1;\n");
  await assert.rejects(buildInstanceAgentRuntime(f.root), /Remote module dependency is a directory/);
  await assert.rejects(fs.access(f.output), { code: "ENOENT" });
});

test("a missing real import is not hidden by a matching optional resource URL", async t => {
  const f = await fixture(t, 'import "./missing.js"; export const locator = new URL("./missing.js", import.meta.url);');
  await assert.rejects(buildInstanceAgentRuntime(f.root), /Missing remote dependency/);
});

test("outside-workspace directory and missing resource URLs remain rejected", async t => {
  const f = await fixture(t, 'export const locator = new URL("../../../", import.meta.url);');
  await assert.rejects(buildInstanceAgentRuntime(f.root), /Remote source escapes workspace/);
  await f.write("src/agentAdapters/instanceManagement.ts", 'export const locator = new URL("../../../not-a-local-resource.json", import.meta.url);');
  await assert.rejects(buildInstanceAgentRuntime(f.root), /Remote source escapes workspace/);
});

test("embedded SDK runtime copies omit development tests and preserve Host API manifests and types", async t => {
  const f = await fixture(t, "export const ready = true;\n");
  await f.write("plugins/contracts/plugin-sdk/builder.test.mjs", "development SDK test");
  await f.write("plugins/contracts/plugin-sdk/src/auth/authorize.ts", "public SDK implementation");
  await f.write("plugins/contracts/host-api/modules.json", { schemaVersion: 1, modules: {} });
  await f.write("plugins/contracts/host-api/types/public.d.ts", "export type Public = string;\n");
  await buildInstanceAgentRuntime(f.root);
  for (const relative of ["backend/node_modules/@rabiroute/plugin-sdk", "plugins/contracts/plugin-sdk"]) {
    await assert.rejects(fs.access(path.join(f.output, relative, "builder.test.mjs")), { code: "ENOENT" });
    assert.equal(await fs.readFile(path.join(f.output, relative, "index.mjs"), "utf8"), "export const fixture = true;\n");
    assert.equal(await fs.readFile(path.join(f.output, relative, "src/auth/authorize.ts"), "utf8"), "public SDK implementation");
  }
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.output, "plugins/contracts/host-api/modules.json"), "utf8")), { schemaVersion: 1, modules: {} });
  assert.equal(await fs.readFile(path.join(f.output, "plugins/contracts/host-api/types/public.d.ts"), "utf8"), "export type Public = string;\n");
  assert.equal((await import(pathToFileURL(path.join(f.output, "management.mjs")).href)).ready, true);
});

test("full Web builds refresh the remote Agent package before publishing, Web-only builds leave it alone", async t => {
  const f = await fixture(t, "export const ready = true;\n");
  const pack = "plugins/packages/io.test.agent/1.0.0/web";
  const runtime = path.join(f.output, pack);
  await f.write("dist/" + pack + "/stale.mjs", "stale");
  await buildInstanceAgentRuntime(f.root);
  await f.write("apps/rabi-agent/runtime/desktop-video/preserved.bin", "video");
  const latest = path.join(f.root, "dist/web-patches/latest.json");
  await f.write("dist/web-patches/latest.json", "initial");
  await fs.mkdir(path.join(f.root, "ribiwebgui"));
  await f.write("node_modules/vue-tsc/bin/vue-tsc.js", "");
  await f.write("node_modules/vite/bin/vite.js", "");
  await f.write("dist/manager/webPatchCatalog.js", `
    import fs from "node:fs/promises";
    export const buildWebPatch = () => "fixture";
    export const writeWebPatchJson = (file, data) => fs.writeFile(file, JSON.stringify(data));
  `);
  await f.write("scripts/lib/web-patch-inputs.mjs", 'export const webPatchInputHash = () => "input";');
  await f.write("scripts/build-plugin-packages.mjs", 'export const finalizePluginBuildWebArtifacts = async () => {};');
  // Simulate the Vite outputs. Run both the real orchestrator and the actual runtime owner.
  await f.write("scripts/sync-plugin-web-bundles.mjs", `
    import fs from "node:fs/promises";
    const web = "dist/${pack}";
    await fs.rm(web, { recursive: true, force: true });
    await fs.mkdir(web + "/assets", { recursive: true });
    await fs.writeFile(web + "/module.json", '{"entry":"client.mjs"}');
    await fs.writeFile(web + "/client.mjs", 'export * from "./assets/scene.mjs";');
    await fs.writeFile(web + "/assets/scene.mjs", "export const ready = true;");
  `);
  await f.write("scripts/lib/build-native-agent-runtime.mjs",
    `export { buildInstanceAgentRuntime } from ${JSON.stringify(new URL("./build-native-agent-runtime.mjs", import.meta.url).href)};`);
  for (const name of ["build-web-patch.mjs", "build-instance-agent-runtime.mjs"]) {
    await fs.copyFile(new URL("../" + name, import.meta.url), path.join(f.root, "scripts", name));
  }
  const run = (...flags) => promisify(execFile)(process.execPath, ["scripts/build-web-patch.mjs", ...flags], {
    cwd: f.root, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, HOME: f.root, USERPROFILE: f.root }
  });
  await run("--build", "--finalize-plugin-build");
  assert.equal(JSON.parse(await fs.readFile(latest, "utf8")).revision, "fixture");
  for (const file of ["module.json", "client.mjs", "assets/scene.mjs"]) {
    assert.deepEqual(await fs.readFile(path.join(runtime, file)), await fs.readFile(path.join(f.root, "dist", pack, file)));
  }
  await assert.rejects(fs.access(path.join(runtime, "stale.mjs")), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(f.output, "desktop-video/preserved.bin"), "utf8"), "video");

  // A failed Agent projection must not advertise completion. Neither single flag owns the runtime.
  await f.write("src/agentAdapters/instanceManagement.ts", 'import "./missing.js";');
  const published = await fs.readFile(latest);
  await assert.rejects(run("--build", "--finalize-plugin-build"), /Missing remote dependency/);
  assert.deepEqual(await fs.readFile(latest), published);
  await run("--build");
  await run("--finalize-plugin-build");
});
