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
});
