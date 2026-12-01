import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [configArg, version, digest] = process.argv.slice(2);
if (process.platform !== "darwin" || !configArg || !path.isAbsolute(configArg) ||
  !/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{64}$/.test(digest)) {
  throw new Error("Usage on the Mac node: migrate-lan-agent-macos-owner.mjs <config-path> <version> <verified-release-digest>");
}
const configPath = fs.realpathSync(configArg);
const root = path.dirname(configPath);
const config = JSON.parse(fs.readFileSync(configPath));
const uidDomain = "gui/" + process.getuid();
const label = "com.rabiroute.agent";
const service = uidDomain + "/" + label;
const plist = path.join(os.homedir(), "Library", "LaunchAgents", label + ".plist");
const launcher = path.join(root, "rabi-agent-launcher.mjs");
const pointer = path.join(root, "current-release.json");
const hook = path.join(root, "hook-client.mjs");
const candidate = path.join(root, "releases", version + "-" + digest);
const entry = path.join(candidate, "rabi-agent.mjs");
const release = JSON.parse(fs.readFileSync(path.join(candidate, "release-identity.json")));
const metadata = JSON.parse(fs.readFileSync(path.join(candidate, "package.json")));
if (release.version !== version || release.digest !== digest || metadata.rabiAgentOwnerProtocol !== 2
  || fs.realpathSync(entry) !== entry) throw new Error("The verified v2 candidate is unavailable.");

const run = (binary, args) => execFileSync(binary, args, { encoding: "utf8", timeout: 18000, stdio: ["ignore", "pipe", "ignore"] });
const ctl = (...args) => run("/bin/launchctl", args);
const arg = index => run("/usr/bin/plutil", ["-extract", "ProgramArguments." + index, "raw", "-o", "-", plist]).trim();
if (fs.realpathSync(arg(0)) !== fs.realpathSync(process.execPath) || fs.realpathSync(arg(1)) !== launcher ||
  arg(2) !== "--config" || fs.realpathSync(arg(3)) !== configPath) throw new Error("Registered LaunchAgent owner differs from the selected connector.");
const origin = new URL(config.managerUrl);
async function get(route, authenticate) {
  const response = await fetch(new URL(route, origin), { signal: AbortSignal.timeout(12000), redirect: "error",
    headers: authenticate ? { authorization: "Bearer " + config.nodeCredential } : {} });
  if (!response.ok) throw new Error("Manager returned " + response.status);
  return response.json();
}
async function readNode() {
  const identity = (await get("/.well-known/rabiroute-manager", false)).data;
  const self = (await get("/api/lan-agent/self", true)).data;
  if (identity.guid !== config.managerGuid || self.guid !== config.managerGuid || self.nodeId !== config.nodeId ||
    self.applicationGenerationId !== identity.applicationGenerationId || self.managerInstanceId !== identity.managerInstanceId) {
    throw new Error("Manager identity or node registration differs.");
  }
  return (await get("/api/lan-agent/nodes", true)).nodes.find(node => node.nodeId === config.nodeId);
}
async function waitForVersion(expected) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    try {
      const live = await readNode();
      if (live?.connected && live.version === expected) return true;
    } catch { /* Manager may reconnect while the original service is being switched. */ }
    await delay(2000);
  }
  return false;
}

const original = await readNode();
if (!original?.connected || original.releaseDigest !== digest) throw new Error("Node is unavailable or selected release changed.");
const active = JSON.parse(fs.readFileSync(pointer));
if (original.version === version && active.digest === digest && active.entrypoint === entry) {
  console.log(JSON.stringify({ nodeId: config.nodeId, version, state: "already-reconnected" }));
  process.exit(0);
}
ctl("print", service);
const { ensureNativeTerminalDependencies } = await import(pathToFileURL(path.join(candidate, "lib", "release-dependencies.mjs")));
await ensureNativeTerminalDependencies(entry);
const { __test: owner } = await import(pathToFileURL(entry));

const ownedFiles = [launcher, pointer, hook];
const backup = fs.mkdtempSync(path.join(root, ".launcher-backup-"));
fs.chmodSync(backup, 0o700);
for (const file of ownedFiles) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(file) !== file) throw new Error("Original owner file is aliased.");
  fs.copyFileSync(file, path.join(backup, path.basename(file)), fs.constants.COPYFILE_EXCL);
  fs.chmodSync(path.join(backup, path.basename(file)), 0o600);
}
const result = path.join(root, "launcher-migration-" + digest.slice(0, 12) + ".json");
const report = value => {
  const temporary = result + "." + randomUUID() + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify({ nodeId: config.nodeId, version, digest, ...value }) + "\n",
    { flag: "wx", mode: 0o600 });
  fs.renameSync(temporary, result);
};
function restore(file) {
  const temporary = file + "." + randomUUID() + ".restore";
  fs.writeFileSync(temporary, fs.readFileSync(path.join(backup, path.basename(file))), { flag: "wx", mode: 0o600 });
  fs.renameSync(temporary, file);
}
function registered() {
  try { ctl("print", service); return true; }
  catch { return false; }
}
report({ state: "prepared", originalVersion: original.version });
ctl("bootout", service);
try {
  if (registered()) throw new Error("Old LaunchAgent has not left the job domain.");
  owner.writeLauncher(configPath);
  owner.writeCurrentRelease(configPath, entry, digest);
  ctl("bootstrap", uidDomain, plist);
  if (!await waitForVersion(version)) throw new Error("The v2 connector did not reconnect in time.");
  report({ state: "reconnected" });
} catch (error) {
  if (registered()) ctl("bootout", service);
  if (registered()) throw new Error("Replacement LaunchAgent did not stop; original backup is retained.");
  for (const file of ownedFiles) restore(file);
  ctl("bootstrap", uidDomain, plist);
  const reconnected = await waitForVersion(original.version);
  report({ state: reconnected ? "restored-and-reconnected" : "old-owner-reconnect-unconfirmed", error: error.message });
  process.exitCode = 1;
}
