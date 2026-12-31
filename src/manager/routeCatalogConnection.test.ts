import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ManagerConfigRepository } from "./configRepository.js";
import { readStartupRoleConnection, readStartupRoute } from "./routeCatalogConnection.js";
import { ProgressiveRouteCatalogStartup } from "./progressiveRouteCatalogStartup.js";
import { executeRouteCatalogTransaction, readRouteCatalogPersona, type RouteCatalogTransactionInput } from "./routeCatalogTransaction.js";

function fixture(t: TestContext): RouteCatalogTransactionInput {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "route-read-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  return {
    requestId: "read", operationId: "read", attemptToken: "read", operation: { kind: "capture" },
    rootDir, rolesRoot: path.join(rootDir, "roles"), routeRoot: path.join(rootDir, "routes"),
    managerPort: 19001, readOnly: true
  };
}

function put(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, "utf8");
}

test("startup reads only configured files and never treats an extra argument as a connection", async t => {
  const input = fixture(t);
  const repo = new ManagerConfigRepository(input);
  const other = JSON.stringify({ agentAdapters: ["copilotCli"], runtimeId: "other", gatewayPort: 19011 });
  for (const [method, id] of [["readLegacyConnection", "main"], ["readRoleConnection", "Example"]] as const) {
    assert.equal(Reflect.apply(repo[method], repo, [id, other]), null);
    const blocked = new ManagerConfigRepository({ ...input, routeRoot: "", rolesRoot: "" });
    assert.throws(() => Reflect.apply(blocked[method], blocked, [id, null]), { code: "MANAGER_DIRECTORY_INVALID" });
  }
  await assert.rejects(readStartupRoute(input, "../main"), /Invalid startup config identity/);
  assert.throws(() => readRouteCatalogPersona(input.rolesRoot, " Example ", []), /Invalid startup role identity/);
  await assert.rejects(readStartupRoute({ ...input, routeRoot: "" }, "main"), { code: "MANAGER_DIRECTORY_INVALID" });
  await assert.rejects(readStartupRoleConnection({ ...input, rolesRoot: input.rolesRoot + "\0" }, "Example"),
    { code: "MANAGER_DIRECTORY_INVALID" });
});

test("only an absent file skips startup projection, with no cached absence or fallback on errors", async t => {
  const input = fixture(t);
  const legacy = path.join(input.routeRoot, "main", "adapterConfig.json");
  const role = path.join(input.rolesRoot, "Example", "connections.json");
  const raw = JSON.stringify({ gatewayPort: 19011, agentAdapters: ["copilotCli"], codexThreadName: "sample" });
  assert.equal(await readStartupRoute(input, "main"), null);
  assert.equal(await readStartupRoleConnection(input, "Example"), null);
  put(legacy, raw);
  put(role, raw);
  assert.equal((await readStartupRoute(input, "main"))?.copilotThreadName, "sample");
  assert.equal((await readStartupRoleConnection(input, "Example"))?.agentRoleId, "Example");
  assert.equal(fs.readFileSync(legacy, "utf8"), raw);
  assert.equal(fs.readFileSync(role, "utf8"), raw);
  put(legacy, "{broken");
  put(role, JSON.stringify({ runtimeId: "../invalid" }));
  await assert.rejects(readStartupRoute(input, "main"), SyntaxError);
  await assert.rejects(readStartupRoleConnection(input, "Example"), /Invalid role connection runtime ID/);
  fs.mkdirSync(path.join(input.routeRoot, "dir", "adapterConfig.json"), { recursive: true });
  fs.mkdirSync(path.join(input.rolesRoot, "Dir", "connections.json"), { recursive: true });
  await assert.rejects(readStartupRoute(input, "dir"));
  await assert.rejects(readStartupRoleConnection(input, "Dir"));
});

test("explicit roots skip manager settings while a missing root still resolves the saved directory", async t => {
  const input = fixture(t);
  const file = path.join(input.rootDir, "data", "manager.json");
  put(file, JSON.stringify({ routeDir: "custom-routes", rolesDir: "custom-roles" }));
  const read = t.mock.method(ManagerConfigRepository.prototype, "readManagerConfig");
  put(path.join(input.routeRoot, "main", "adapterConfig.json"),
    JSON.stringify({ gatewayPort: 19010, agentRoleId: "Example", agentRoleDeviceId: "test-device" }));
  put(path.join(input.rolesRoot, "Example", "personaConfig.json"), "{broken");
  const route = await readStartupRoute({ ...input, routeRoot: "routes" }, "main");
  assert.equal(route?.agentRoleDeviceId, "test-device");
  assert.equal(read.mock.callCount(), 0);
  const repo = new ManagerConfigRepository({ ...input, rolesRoot: undefined });
  assert.equal(repo.rolesRoot, path.join(input.rootDir, "custom-roles"));
  assert.equal(repo.routeRoot, input.routeRoot);
  assert.equal(read.mock.callCount(), 1);
});

test("the first capture includes the current local connection document and forgets old references", async t => {
  const defaults = fixture(t);
  const input = { ...defaults, rolesRoot: path.join(defaults.rootDir, "profiles") };
  const role = path.join(input.rolesRoot, "Example");
  const file = path.join(role, "connections.json");
  put(path.join(role, "guide.md"), "# Local\nGuide.");
  put(path.join(role, "current.md"), "# Current\nRevised.");
  put(path.join(defaults.rolesRoot, "Example", "guide.md"), "# Other\nDo not select.");
  const configure = (agentRoleFile: string) => put(file, JSON.stringify({
    runtimeId: "example", gatewayPort: 19011, agentRoleFile, rolesDir: "roles"
  }));
  // This projection test cold-starts a real TypeScript child for each read.
  // Timeout and cancellation behavior is covered by routeCatalogStorageIssue.test.ts.
  const loader = new ProgressiveRouteCatalogStartup({ limits: { itemTimeoutMs: 60_000, batchTimeoutMs: 90_000 } });
  const capture = async (baseline?: ReturnType<typeof executeRouteCatalogTransaction>) => {
    const attempt = loader.attempt(input, () => {}, baseline);
    const result = await attempt.result;
    assert.equal(result.startupIncomplete, false, attempt.storageError?.message);
    const expected = executeRouteCatalogTransaction(input);
    assert.deepEqual(result.personas, JSON.parse(JSON.stringify(expected.personas)));
    assert.equal(result.contentHash, expected.contentHash);
    return result;
  };
  configure("guide.md");
  const cold = await capture();
  assert.equal(cold.personas[0]?.files[0]?.title, "Local");
  configure("current.md");
  const updated = await capture(cold);
  assert.deepEqual(updated.personas[0]?.files.map(f => f.fileName), ["current.md"]);
  fs.unlinkSync(file);
  const removed = await capture(updated);
  assert.deepEqual(removed.personas, []);
  assert.deepEqual(removed.gateways, []);
});
