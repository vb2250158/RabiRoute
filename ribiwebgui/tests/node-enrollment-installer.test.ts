import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createHash, sign } from "node:crypto";
import { createServer } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const run = promisify(execFile);
const installer = new URL("../src/nodeEnrollmentInstaller.mjs", import.meta.url);
const key = generateKeyPairSync("ed25519");
const identity = { guid: "fixture-host", applicationGenerationId: "generation", managerInstanceId: "manager" };
const configName = process.platform === "win32" ? "LOCALAPPDATA" : "XDG_DATA_HOME";

test("installer verifies the signed release, starts a new node and reuses it without a live ticket", { skip: process.platform === "darwin" }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-node-enrollment-fixture-"));
  const statePath = path.join(root, "RabiAgent", "config.json");
  const assets = {
    "rabi-agent.mjs": `
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const configPath = process.argv[process.argv.indexOf("--config") + 1];
if (!/^node-[a-f0-9-]{36}$/.test(process.env.RABI_NODE_ID || "")) throw new Error("New node ID is missing or invalid.");
const dir = path.dirname(configPath);
const entrypoint = fileURLToPath(import.meta.url);
const release = JSON.parse(fs.readFileSync(path.join(path.dirname(entrypoint), "release-identity.json")));
fs.writeFileSync(path.join(dir, "current-release.json"), JSON.stringify({ entrypoint, digest: release.digest }));
fs.writeFileSync(path.join(dir, "rabi-agent-launcher.mjs"), 'console.log(JSON.stringify({ ok: true, running: true, details: "版本：1.2.3" }));');
fs.writeFileSync(configPath, JSON.stringify({ nodeId: "fixture-node", managerUrl: process.env.RABI_MANAGER_URL, managerGuid: process.env.RABI_AGENT_MANAGER_GUID, nodeCredential: "fixture-node-credential", agents: [{ id: "keep" }], releasePublicKeySha256: process.env.RABI_AGENT_RELEASE_PUBLIC_KEY_SHA256 }));
setTimeout(() => {}, 5000);
`,
    "lib/release-dependencies.mjs": "export async function installReleaseDependencies() {}"
  };
  const version = "1.2.3";
  const routes = Object.fromEntries(Object.entries(assets).map(([name, content]) => ["/api/lan-agent/releases/" + version + "/node/" + name, content]));
  const files = Object.entries(assets).map(([name, content]) => ({ path: name, sha256: hash(content),
    size: Buffer.byteLength(content), downloadUrl: "/api/lan-agent/releases/" + version + "/node/" + name }));
  const payload = JSON.stringify({ version, platform: "node", minNodeVersion: "22.13.0", files });
  const publicKeySha256 = hash(key.publicKey.export({ type: "spki", format: "der" }));
  const release = { ...JSON.parse(payload), publicKeySha256, publicKey: key.publicKey.export({ type: "spki", format: "pem" }),
    signature: sign(null, Buffer.from(payload), key.privateKey).toString("base64") };
  let downloads = 0;
  let changed = true;

  const server = createServer((request, response) => {
    const json = (body: unknown) => response.end(JSON.stringify(body));
    const auth = request.headers.authorization;
    switch (request.url) {
      case "/.well-known/rabiroute-manager": return json({ code: 0, data: identity });
      case "/api/lan-agent/self":
        if (auth !== "Bearer fixture-node-credential") { response.statusCode = 403; return response.end(); }
        return json({ code: 0, data: { ...identity, nodeId: "fixture-node", connected: true } });
      case "/api/lan-agent/releases/manifest":
        if (!["Bearer fixture-ticket", "Bearer fixture-node-credential"].includes(auth || "")) { response.statusCode = 403; return response.end(); }
        return json({ code: 0, release: { ...release, signature: changed ? "invalid" : release.signature } });
      default:
        if (request.url && request.url in routes) {
          downloads++;
          return response.end(routes[request.url]);
        }
        response.statusCode = 404;
        return response.end();
    }
  });
  t.after(async () => { server.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const managerUrl = "http://127.0.0.1:" + address.port;
  const invokeCli = (input: string) => {
    const invocation = run(process.execPath, [fileURLToPath(installer), "--invitation-stdin"],
      { env: { ...process.env, [configName]: root }, cwd: root, timeout: 15000 });
    invocation.child.stdin!.end(input);
    return invocation;
  };
  const invoke = (ticket: string) => {
    const source = `import fs from "node:fs/promises";
      import { connect } from ${JSON.stringify(installer.href)};
      if (process.platform === "win32") {
        const rename = fs.rename;
        let blocked = false;
        fs.rename = async (from, to) => {
          if (!blocked && from.includes(".installing-")) {
            blocked = true;
            throw Object.assign(new Error("Fixture scanner briefly holds the staged folder"), { code: "EPERM" });
          }
          return rename(from, to);
        };
      }
      console.log(JSON.stringify(await connect(${JSON.stringify({ managerUrl, managerGuid: identity.guid, publicKeySha256, ticket })})))`;
    return run(process.execPath, ["--input-type=module", "--eval", source],
      { env: { ...process.env, [configName]: root }, cwd: root, timeout: 15000 });
  };
  await assert.rejects(invoke("fixture-ticket"), /release signature verification failed/);
  assert.equal(downloads, 0);
  await assert.rejects(fs.stat(statePath), { code: "ENOENT" });
  await assert.rejects(invokeCli('"fixture-private-ticket" trailing'), error => {
    const message = (error as Error).message;
    assert.match(message, /valid enrollment invitation JSON/);
    assert.doesNotMatch(message, /fixture-private-ticket/);
    return true;
  });

  changed = false;
  assert.deepEqual(JSON.parse((await invoke("fixture-ticket")).stdout), {
    action: "installed", nodeId: "fixture-node", connected: true, version, digest: hash(payload)
  });
  assert.equal(downloads, Object.keys(assets).length);
  const original = await fs.readFile(statePath, "utf8");
  const invitation = JSON.stringify({ managerUrl, managerGuid: identity.guid, publicKeySha256, ticket: "expired-fixture-ticket" });
  assert.equal(JSON.parse((await invokeCli(invitation)).stdout).action, "reused");
  assert.equal(downloads, Object.keys(assets).length);
  assert.equal(await fs.readFile(statePath, "utf8"), original);

  const launcher = path.join(path.dirname(statePath), "rabi-agent-launcher.mjs");
  const busyLauncher = nodeVersion => `
    if (process.argv.at(-1) !== "status") throw Error("Online nodes must not hand off while busy");
    console.log(JSON.stringify({ running: true, busy: true, details: "版本：${nodeVersion}" }));`;
  await fs.writeFile(launcher, busyLauncher(version));
  assert.deepEqual(JSON.parse((await invokeCli(invitation)).stdout), {
    action: "reused", nodeId: "fixture-node", connected: true, version, digest: hash(payload)
  });
  await fs.writeFile(launcher, busyLauncher("1.2.2"));
  assert.deepEqual(JSON.parse((await invokeCli(invitation)).stdout), {
    action: "reused", nodeId: "fixture-node", connected: true, version: "1.2.2", update: "pending"
  });
  const legacy = JSON.parse(original);
  delete legacy.managerGuid;
  await fs.writeFile(statePath, JSON.stringify(legacy));
  await fs.unlink(launcher);
  assert.deepEqual(JSON.parse((await invokeCli(invitation)).stdout), {
    action: "reused", nodeId: "fixture-node", connected: true, update: "pending"
  });
  assert.equal(downloads, Object.keys(assets).length);
  assert.deepEqual(JSON.parse(await fs.readFile(statePath, "utf8")), legacy);
});

test("Mac setup rolls back an interrupted migration with the existing node identity", async t => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rabi-mac-recovery-fixture-")));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const root = path.join(home, "Library", "Application Support", "RabiAgent");
  const configPath = path.join(root, "config.json");
  const launcher = path.join(root, "rabi-agent-launcher.mjs");
  const hook = path.join(root, "hook-client.mjs");
  const pointer = path.join(root, "current-release.json");
  const oldDigest = "a".repeat(64);
  const targetDigest = "b".repeat(64);
  const oldRelease = path.join(root, "releases", `0.2.13-${oldDigest}`);
  const oldEntry = path.join(oldRelease, "rabi-agent.mjs");
  const statePath = path.join(root, `launcher-migration-${targetDigest.slice(0, 12)}.json`);
  const backup = path.join(root, ".launcher-backup-Original");
  const otherBackup = path.join(root, ".launcher-backup-Other");
  const executable = path.join(home, "node");
  const managerUrl = "http://192.0.2.1:1234";
  const nodeId = "fixture-mac";
  const publicKeySha256 = "c".repeat(64);
  const config = JSON.stringify({ managerUrl, managerGuid: identity.guid, releasePublicKeySha256: publicKeySha256, nodeId, nodeCredential: "fixture-existing-node" });
  const state = { nodeId, version: "0.4.19", digest: targetDigest, state: "prepared", originalVersion: "0.2.13" };
  const originalPointer = JSON.stringify({ entrypoint: oldEntry });
  await fs.mkdir(oldRelease, { recursive: true });
  await fs.mkdir(backup);
  await fs.writeFile(executable, "fixture executable", { mode: 0o700 });
  for (const [file, bytes] of [
    [configPath, config], [launcher, "interrupted launcher"], [hook, "interrupted hook"], [pointer, "{}"],
    [statePath, JSON.stringify(state)], [oldEntry, "verified old entry"],
    [path.join(oldRelease, "release-identity.json"), JSON.stringify({ version: "0.2.13", digest: oldDigest })],
    [path.join(backup, "rabi-agent-launcher.mjs"), "original launcher"], [path.join(backup, "hook-client.mjs"), "original hook"],
    [path.join(backup, "current-release.json"), originalPointer]
  ]) await fs.writeFile(file, bytes, { mode: 0o600 });
  await fs.cp(backup, otherBackup, { recursive: true });
  await fs.writeFile(path.join(otherBackup, "hook-client.mjs"), "different hook");
  const invoke = (recoverExisting = false, running = false) => run(process.execPath, ["--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    import { syncBuiltinESMExports } from "node:module";
    import { promisify } from "node:util";
    import os from "node:os";
    import fs from "node:fs/promises";
    import childProcess from "node:child_process";
    const uid = process.getuid?.() ?? 0;
    const lstat = fs.lstat;
    fs.lstat = async (...args) => {
      const stat = await lstat(...args);
      return Object.assign(stat, { uid, mode: (stat.mode & ~0o777) | 0o600 });
    };
    Object.defineProperty(process, "platform", { value: "darwin" });
    Object.defineProperty(process, "getuid", { value: () => uid });
    os.homedir = () => ${JSON.stringify(home)};
    const label = "com.rabiroute.agent";
    const migrationJob = "gui/" + uid + "/" + label + ".migrate.${targetDigest.slice(0, 12)}.verified";
    const values = { Label: label, "ProgramArguments.0": ${JSON.stringify(executable)}, "ProgramArguments.1": ${JSON.stringify(launcher)},
      "ProgramArguments.2": "--config", "ProgramArguments.3": ${JSON.stringify(configPath)} };
    let online = false;
    let offlineReads = 0;
    const calls = [];
    const jobs = new Set([migrationJob]);
    childProcess.execFile = () => assert.fail("Only the mocked commands may run");
    childProcess.execFile[promisify.custom] = async (program, args) => {
      if (program === "/usr/bin/plutil") return { stdout: values[args[1]] };
      if (program === "/bin/ps") return { stdout: "" };
      assert.equal(program, "/bin/launchctl");
      if (args[0] === "print" && !jobs.has(args[1])) throw Object.assign(Error(), { stderr: "Could not find service" });
      if (args[0] === "print") return { stdout: ${JSON.stringify(configPath + "\n" + targetDigest)} + (${running} ? "\\nstate = running\\npid = 714" : "\\nstate = not running") };
      if (args[0] === "bootout") { calls.push(args[0]); jobs.delete(args[1]); }
      if (args[0] === "bootstrap") { calls.push(args[0]); assert.equal(jobs.size, 0); online = true; }
      return { stdout: "" };
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (url, options) => {
      const pathname = new URL(url).pathname;
      const identity = ${JSON.stringify(identity)};
      if (pathname === "/.well-known/rabiroute-manager") return Response.json({ data: identity });
      assert.equal(options.headers.authorization, "Bearer fixture-existing-node");
      const nodeId = ${JSON.stringify(nodeId)};
      if (pathname === "/api/lan-agent/self") return Response.json({ data: { ...identity, nodeId, connected: online } });
      if (pathname === "/api/lan-agent/nodes") {
        if (offlineReads++ === 0) return Response.json({}, { status: 503 });
        return Response.json({ nodes: [{ nodeId, connected: online, version: "0.2.13" }] });
      }
      assert.fail("Unexpected request: " + pathname);
    };
    const recoverExisting = ${recoverExisting};
    if (recoverExisting) {
      process.argv = [process.execPath, ${JSON.stringify(fileURLToPath(installer))}, "--recover-existing-mac"];
      console.log = line => process.stdout.write(JSON.stringify({ result: JSON.parse(line), calls }) + "\\n");
    }
    try {
      const { connect } = await import(${JSON.stringify(installer.href)});
      if (!recoverExisting) console.log(JSON.stringify({ result: await connect(${JSON.stringify({ managerUrl, managerGuid: identity.guid, publicKeySha256, ticket: "fixture-ticket" })}), calls }));
    }
    catch (error) { process.stdout.write(JSON.stringify({ error: error.message, calls }) + "\\n"); }
  `], { timeout: 15000 });

  const ambiguous = JSON.parse((await invoke()).stdout);
  assert.match(ambiguous.error, /unique verified macOS rollback backup/);
  assert.deepEqual(ambiguous.calls, []);
  assert.equal(await fs.readFile(launcher, "utf8"), "interrupted launcher");
  await fs.writeFile(path.join(otherBackup, "hook-client.mjs"), "original hook");
  const pending = JSON.parse((await invoke(true, true)).stdout);
  assert.match(pending.error, /macOS job is still running/);
  assert.deepEqual(pending.calls, []);
  assert.equal(await fs.readFile(launcher, "utf8"), "interrupted launcher");
  assert.deepEqual(JSON.parse(await fs.readFile(statePath, "utf8")), state);
  const recovered = JSON.parse((await invoke(true)).stdout);
  assert.deepEqual(recovered, {
    result: { action: "recovered", nodeId, connected: true, version: "0.2.13", digest: oldDigest, update: "pending" }, calls: ["bootout", "bootstrap"]
  });
  assert.equal(await fs.readFile(configPath, "utf8"), config);
  assert.equal(await fs.readFile(launcher, "utf8"), "original launcher");
  assert.equal(await fs.readFile(hook, "utf8"), "original hook");
  assert.equal(await fs.readFile(pointer, "utf8"), originalPointer);
  assert.equal(JSON.parse(await fs.readFile(statePath, "utf8")).state, "restored-and-reconnected");
});
