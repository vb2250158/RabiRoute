import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startQaManager } from "./qa-manager-instance.mjs";

// A disposable executable fixture exercises real pipes, process handles and
// loopback HTTP without ever launching the installed Manager or its plugins.
function fixtureManager() {
  const fs = require("node:fs"), http = require("node:http"), path = require("node:path");
  const env = process.env;
  const root = env.RABIROUTE_STATE_ROOT;
  const [role] = fs.readdirSync(path.join(root, "data", "roles"));
  const applicationGenerationId = env.RABIROUTE_APPLICATION_GENERATION_ID;
  const managerInstanceId = require("node:crypto").randomUUID();
  const pid = process.pid;
  const data = {
    role, namespace: env.RABIROUTE_MANAGER_TEST_OWNERSHIP_NAMESPACE, pid, root,
    profilePath: env.RABIROUTE_PLUGIN_PROFILE,
    isolated: ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "TEMP", "TMP", "TMPDIR"]
      .every(key => env[key] === root) && fs.realpathSync(".") === root
      && ["QA_PRIVATE_VALUE", "NODE_OPTIONS", "RABIROUTE_HOT_PATCH_SOURCE_ROOT", "RABIROUTE_MANAGER_URL", "GATEWAY_MANAGER_URL", "ROLES_DIR"]
        .every(key => !env[key])
      && env.RABIROUTE_MANAGER_INSTANCE_LOCK_DIR === path.join(root, "acceptance-lock")
      && env.RABIROUTE_ACCEPTANCE_TEMP_PARENT === path.dirname(root)
      && env.RABIROUTE_PACKAGE_ROOT === path.resolve(__dirname, "..")
      && env.RABIROUTE_MANAGER_AUTOSTART === "0" && env.REMOTE_AGENT_DISCOVERABLE === "0"
      && env.RABIROUTE_MANAGER_ACCEPTANCE_MODE === "1" && env.RABIROUTE_HOST_ACCEPTANCE === "1" && env.RABIROUTE_HOSTED === "1"
      && env.RABIROUTE_HOT_PATCH_WATCH === "0" && env.GATEWAY_MANAGER_PORT === "auto" && env.GATEWAY_MANAGER_HOST === "127.0.0.1"
      && fs.readFileSync(".rabiroute-acceptance", "utf8") === "RabiRoute isolated acceptance fixture v1"
      && !fs.existsSync(".env")
  };
  fs.writeFileSync("launch.json", JSON.stringify(data));
  const server = http.createServer((request, response) => {
    if (request.url === "/meta") {
      if (role === "HoldMeta") {
        fs.writeFileSync("meta-received", "yes");
        return;
      }
      response.end(JSON.stringify({
        applicationGenerationId, managerInstanceId: role === "WrongId" ? "other" : managerInstanceId,
        managerBaseUrl: ready.baseUrl, health: { state: "degraded", live: true, pid: role === "WrongPid" ? pid + 1 : pid }
      }));
    } else if (request.method === "POST" && request.url === "/_rabiroute/host/shutdown"
      && request.headers["x-rabiroute-host-token"] === env.RABIROUTE_HOST_CONTROL_TOKEN) {
      fs.appendFileSync("stops", "1");
      response.writeHead(202).end();
      server.close(() => process.exit(0));
    } else response.writeHead(404).end();
  });
  const ready = { protocolVersion: 1, applicationGenerationId, managerInstanceId, pid };
  server.listen(0, "127.0.0.1", () => {
    ready.baseUrl = "http://127.0.0.1:" + server.address().port;
    if (env.RABIROUTE_MANAGER_READ_ONLY === "1" && role !== "Writable") {
      console.log("Manager read-only mode enabled: startup reconciliation and mutating HTTP methods are disabled.");
    }
    if (role === "WrongReady") ready.applicationGenerationId = "other";
    if (role === "HoldReady") return;
    process.stdout.write("RABIROUTE_MANAGER_");
    setImmediate(() => console.log("READY:" + JSON.stringify(ready)));
  });
}

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "rabi-qa-instance-"));
  const repoRoot = path.join(root, "repo");
  fs.mkdirSync(path.join(repoRoot, "dist"), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, "dist", "manager.js"), "(" + fixtureManager + ")();\n");
  const handles = [];
  t.after(async () => {
    await Promise.all(handles.map(handle => handle.stop()));
    assert.equal(fs.realpathSync.native(root), root);
    assert.equal(path.dirname(root), parent);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const config = roleId => ({ repoRoot, directory: fs.mkdtempSync(path.join(root, "run-")), roleId });
  const start = async options => {
    const handle = await startQaManager(options);
    handles.push(handle);
    return handle;
  };
  return { config, start };
}

function launch(directory) {
  return JSON.parse(fs.readFileSync(path.join(directory, "launch.json"), "utf8"));
}

test("two scenarios share one build but have independent identities, data, lifetime and ports", async t => {
  const { config, start } = fixture(t);
  const first = config("Qa1"), second = config("Qa2");
  const signal = new AbortController();
  const saved = process.env.QA_PRIVATE_VALUE;
  process.env.QA_PRIVATE_VALUE = "must-not-be-inherited";
  try {
    const [a, b] = await Promise.all([start({ ...first, signal: signal.signal }), start(second)]);
    const x = launch(first.directory), y = launch(second.directory);
    assert.ok(x.isolated && y.isolated);
    assert.equal(x.role, first.roleId);
    assert.equal(y.role, second.roleId);
    assert.equal(x.root, first.directory);
    assert.equal(y.root, second.directory);
    assert.match(x.namespace, /^RabiRoute\.Host\.Acceptance\.[\dA-F]{16}$/);
    assert.notEqual(x.namespace, y.namespace);
    assert.notEqual(a.baseUrl, b.baseUrl);
    assert.notEqual(a.pid, b.pid);
    assert.notEqual(a.identity.applicationGenerationId, b.identity.applicationGenerationId);
    assert.notEqual(a.identity.managerInstanceId, b.identity.managerInstanceId);
    signal.abort();
    assert.equal((await a.exited).code, 0);
    assert.equal(a.stop(), a.stop());
    assert.equal(fs.readFileSync(path.join(first.directory, "stops"), "utf8"), "1");
    assert.equal(fs.existsSync(path.join(second.directory, "stops")), false);
    assert.equal((await b.stop()).code, 0);
    assert.equal(fs.readFileSync(path.join(second.directory, "stops"), "utf8"), "1");
  } finally {
    if (saved === undefined) delete process.env.QA_PRIVATE_VALUE;
    else process.env.QA_PRIVATE_VALUE = saved;
  }
});

test("a duplicate, nonempty directory, invalid role or prior cancellation never displaces a running owner", async t => {
  const { config, start } = fixture(t);
  const args = config("Qa");
  const child = await start(args);
  await assert.rejects(start(args), /empty directory/);
  const dirty = config("Other");
  fs.writeFileSync(path.join(dirty.directory, ".env"), "test");
  await assert.rejects(start(dirty), /empty directory/);
  await assert.rejects(start(config("../outside")), /role ID/);
  const fresh = config("Skipped");
  await assert.rejects(start({ ...fresh, signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.deepEqual(fs.readdirSync(fresh.directory), []);
  assert.equal((await child.stop()).code, 0);
});

test("a scenario profile is a private snapshot, never inherited by a sibling using the default", async t => {
  const { config, start } = fixture(t);
  const scoped = config("Scoped"), full = config("Full");
  const profile = {
    schemaVersion: 2, readyRequires: ["manager.core@1"],
    instances: [{ id: "manager:core", package: "io.rabiroute.manager.core", version: "0.1.1",
      enabled: true, config: { sample: "before" }, grants: [], policy: { resources: { maxChildProcesses: 2 } } }]
  };
  const expected = structuredClone(profile);
  const previous = process.env.RABIROUTE_PLUGIN_PROFILE;
  process.env.RABIROUTE_PLUGIN_PROFILE = path.join(scoped.repoRoot, "external.json");
  try {
    const pending = start({ ...scoped, profile });
    profile.instances[0].config.sample = "after";
    await Promise.all([pending, start(full)]);
    const ownFile = path.join(scoped.directory, ".qa-profile.json");
    assert.equal(launch(scoped.directory).profilePath, ownFile);
    assert.deepEqual(JSON.parse(fs.readFileSync(ownFile, "utf8")), expected);
    assert.equal(launch(full.directory).profilePath, undefined);
    assert.equal(fs.existsSync(path.join(full.directory, ".qa-profile.json")), false);
    assert.equal(fs.existsSync(process.env.RABIROUTE_PLUGIN_PROFILE), false);
  } finally {
    if (previous === undefined) delete process.env.RABIROUTE_PLUGIN_PROFILE;
    else process.env.RABIROUTE_PLUGIN_PROFILE = previous;
  }
});

test("a path or malformed scenario profile is rejected before claiming the directory", async t => {
  const { config, start } = fixture(t);
  const args = config("Invalid");
  const valid = { schemaVersion: 2, readyRequires: [], instances: [] };
  for (const profile of [path.join(args.repoRoot, "external.json"), null, [], { ...valid, schemaVersion: 1 },
    { ...valid, readyRequires: {} }, { ...valid, readyRequires: [null] }, { ...valid, instances: "plugins" },
    { ...valid, instances: [null] }, { ...valid, instances: [{ id: "manager:core" }] }]) {
    await assert.rejects(start({ ...args, profile }), /in-memory v2 plugin profile/);
    assert.deepEqual(fs.readdirSync(args.directory), []);
  }
});

test("READY and /meta must agree, even if an unrelated scenario succeeds", async t => {
  const { config, start } = fixture(t);
  const good = await start(config("Good"));
  for (const role of ["WrongReady", "WrongId", "WrongPid", "Writable"]) {
    const args = config(role);
    await assert.rejects(start(args), /READY/);
    assert.equal(fs.existsSync(path.join(args.directory, "stops")), false, "never send shutdown to an unverified endpoint");
    assert.throws(() => process.kill(launch(args.directory).pid, 0), { code: "ESRCH" });
  }
  await good.stop();
});

test("bounded startup cancels both silent pipes and a stalled identity response", async t => {
  const { config, start } = fixture(t);
  const slow = config("HoldReady");
  await assert.rejects(start({ ...slow, startupTimeoutMs: 500 }), { name: "TimeoutError" });
  const stalled = config("HoldMeta");
  const controller = new AbortController();
  const pending = assert.rejects(start({ ...stalled, signal: controller.signal }), { name: "AbortError" });
  const startDeadline = AbortSignal.timeout(30_000);
  while (!fs.existsSync(path.join(stalled.directory, "meta-received"))) await delay(25, null, { signal: startDeadline });
  controller.abort();
  await pending;
  assert.throws(() => process.kill(launch(stalled.directory).pid, 0), { code: "ESRCH" });
});
