import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Package contract guard.
 *
 * The Manager, the Gateway and the Web build read these declarative files, so a
 * mismatch between them is a real defect that no unit test of the resolver would
 * catch. This test reads the package's own metadata and the shared profile.
 */
const packageRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const repositoryRoot = path.resolve(packageRoot, "..", "..", "..");

function readJson<T>(relativePath: string): T {
  return JSON.parse(fs.readFileSync(path.join(packageRoot, relativePath), "utf8")) as T;
}

function readText(relativePath: string): string {
  return fs.readFileSync(path.join(packageRoot, relativePath), "utf8");
}

type Descriptor = {
  type: string;
  capability: string;
  manifest: {
    type: string;
    label: string;
    maturity: string;
    description?: string;
    transport: { protocol: string; mode: string };
    host?: { name: string; required: boolean };
    capabilities: Record<string, unknown>;
  };
  sessionBinding: { sessionId: string; sessionName: string; workspace: string };
};
type PluginManifest = { schemaVersion: number; id: string; version: string; provides: string[]; requires: string[]; entries: Record<string, { execution: string; module: string }> };
type PackageJson = { name: string; version: string; type: string; rabi: { manifest: string; sourceLayout: number; webSource: string } };
type RouteConfig = {
  endpointType: string;
  agentType: string;
  capability: string;
  routeKeys: string[];
  runtimeFields: Record<string, { paths: string[]; default?: string | number }>;
  environmentFields: Record<string, string>;
};
type BuildSpec = {
  exports: Array<{ source: string; name: string }>;
  ownedPrefixes: string[];
  packageId: string;
  workers?: Array<{ source: string; target: string; mode: string }>;
  ownedSources?: string[];
};

const descriptor = readJson<Descriptor>("agent-adapter.json");
const pluginManifest = readJson<PluginManifest>("rabi.plugin.json");
const packageJson = readJson<PackageJson>("package.json");
const routeConfig = readJson<RouteConfig>("route-config.json");
const runtimeBuild = readJson<BuildSpec>("runtime.build.json");
const managerBuild = readJson<BuildSpec>("manager-runtime.build.json");

test("every declared package file exists", () => {
  for (const file of [
    "agent-adapter.json", "rabi.plugin.json", "package.json", "manager.mjs", "gateway.mjs",
    "runtime.build.json", "manager-runtime.build.json", "route-config.json",
    "README.md", "README_en.md",
    "web/entry.ts", "web/translations.ts", "web/agentAdapters/AmpAgentCard.vue",
    "web/assets/amp.svg", "web/assets/SOURCES.md"
  ]) {
    assert.equal(fs.existsSync(path.join(packageRoot, file)), true, `${file} is missing`);
  }
});

test("package identity, capability and version agree with the shared profile", () => {
  const directoryName = path.basename(packageRoot);
  assert.equal(pluginManifest.id, directoryName);
  assert.equal(packageJson.name, directoryName);
  assert.equal(packageJson.version, pluginManifest.version);
  assert.equal(descriptor.type, "amp");
  assert.equal(descriptor.manifest.type, descriptor.type);
  assert.equal(routeConfig.agentType, descriptor.type);
  assert.equal(routeConfig.capability, descriptor.capability);
  assert.deepEqual(pluginManifest.provides, [descriptor.capability]);
  assert.equal(routeConfig.endpointType, `agent:${descriptor.type}`);
  assert.equal(pluginManifest.entries.web.module, "./web/client.mjs");
  assert.equal(packageJson.rabi.webSource, "web/entry.ts");

  const profilePath = path.join(repositoryRoot, "plugins", "profiles", "desktop.json");
  const profile = JSON.parse(fs.readFileSync(profilePath, "utf8")) as { instances: Array<{ id: string; package: string; version: string }> };
  const instance = profile.instances.find(item => item.package === directoryName);
  assert.ok(instance, "the shared profile must list this package");
  assert.equal(instance.version, packageJson.version);
  assert.equal(instance.id, `agent:${descriptor.type}`);
});

test("the declared maturity matches every surface that shows it", () => {
  assert.equal(descriptor.manifest.maturity, "experimental");
  assert.match(readText("README.md"), /experimental（实验级）/);
  assert.match(readText("README_en.md"), /Maturity: \*\*experimental\*\*/);
  assert.match(readText("web/agentAdapters/AmpAgentCard.vue"), /实验级/);
});

test("every surface states that the thread lives in Amp's cloud and is not proven real-time visible", () => {
  assert.match(descriptor.manifest.description ?? "", /云端/);
  assert.match(descriptor.manifest.description ?? "", /不保证/);
  assert.match(readText("README.md"), /不保证/);
  assert.match(readText("README.md"), /云端/);
  assert.match(readText("README_en.md"), /does \*\*not\*\* promise/);
  const card = readText("web/agentAdapters/AmpAgentCard.vue");
  assert.match(card, /云端/);
  assert.match(card, /不保证/);
  const scanner = readText("src/agentAdapters/ampManagerApi.ts");
  assert.match(scanner, /云端/);
  assert.match(scanner, /不保证/);
});

test("session binding fields are declared route fields with environment projections", () => {
  const bindings = Object.entries(descriptor.sessionBinding);
  for (const [field, routeKey] of bindings) {
    assert.equal(typeof routeKey, "string", `sessionBinding.${field} must be a route field`);
    assert.ok(routeConfig.routeKeys.includes(routeKey), `${routeKey} must be a route key`);
    assert.ok(routeConfig.runtimeFields[routeKey], `${routeKey} needs a runtime field definition`);
    assert.deepEqual(routeConfig.runtimeFields[routeKey]!.paths, [routeKey]);
  }
  for (const key of routeConfig.routeKeys) {
    assert.ok(routeConfig.runtimeFields[key], `${key} is listed but has no runtime field`);
  }
  const projected = new Set(Object.values(routeConfig.environmentFields));
  for (const key of routeConfig.routeKeys) {
    assert.equal(projected.has(key), true, `${key} has no environment projection`);
  }
  for (const [envName, key] of Object.entries(routeConfig.environmentFields)) {
    assert.match(envName, /^AMP_/, `${envName} must stay in the Amp namespace`);
    assert.ok(routeConfig.routeKeys.includes(key), `${envName} maps to undeclared field ${key}`);
  }
  assert.equal(routeConfig.runtimeFields.ampVisibility?.default, "private");
  assert.equal(routeConfig.runtimeFields.ampAllowAllTools?.default, "false");
});

test("build specs point at real sources and the owner exports", async () => {
  for (const spec of [runtimeBuild, managerBuild]) {
    assert.equal(spec.packageId, pluginManifest.id);
    assert.deepEqual(spec.ownedPrefixes, [`src/plugins/${pluginManifest.id}/`]);
    for (const item of spec.exports) {
      assert.equal(fs.existsSync(path.join(repositoryRoot, item.source)), true, `${item.source} is missing`);
    }
  }
  assert.equal(runtimeBuild.exports.length, 1);
  assert.equal(managerBuild.exports.length, 1);
  assert.equal(runtimeBuild.exports[0]!.name, "createAgentOperations");
  assert.equal(managerBuild.exports[0]!.name, "createManager");
  assert.equal(fs.existsSync(path.join(repositoryRoot, managerBuild.ownedSources?.[0] ?? "")), true);

  const worker = managerBuild.workers?.[0];
  assert.ok(worker, "the manager build must declare its scan worker");
  assert.equal(worker.mode, "host-factory");
  assert.equal(worker.target, "workers/scan.mjs");
  assert.equal(fs.existsSync(path.join(repositoryRoot, worker.source)), true);

  const managerEntry = readText("manager.mjs");
  assert.match(managerEntry, /scannerExport: "scanAmpAgentAdapter"/);
  const scanner = await import("./agentAdapters/ampManagerApi.js");
  assert.equal(typeof scanner.scanAmpAgentAdapter, "function", "the declared scanner export must exist");
  assert.equal(typeof scanner.getAmpStatus, "function");
});

test("the web card registers the same agent type as the settings contribution", () => {
  const managerEntry = readText("manager.mjs");
  assert.match(managerEntry, /"agentType": "amp"/);
  assert.match(managerEntry, /"slot": "amp"/);
  assert.match(managerEntry, /"rendererId": "agent\.amp\.card\.v1"/);
  const webEntry = readText("web/entry.ts");
  assert.match(webEntry, /"amp", \(\) => import\("\.\/agentAdapters\/AmpAgentCard\.vue"\)/);
  const card = readText("web/agentAdapters/AmpAgentCard.vue");
  for (const field of ["ampCliBin", "ampCwd", "ampThreadId", "ampMode", "ampModel", "ampVisibility"]) {
    assert.match(card, new RegExp(field), `the card must edit ${field}`);
  }
});
