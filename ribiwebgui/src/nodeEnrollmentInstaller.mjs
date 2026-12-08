import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const digest = contents => createHash("sha256").update(contents).digest("hex");
const sha256 = /^[a-f0-9]{64}$/;
const id = /^[a-z0-9][a-z0-9-]{0,79}$/i;
const version = /^\d+\.\d+\.\d+$/;
const noFile = error => {
  if (error.code !== "ENOENT") throw error;
  return null;
};

async function readConfig(filename) {
  const stat = await fs.lstat(filename).catch(noFile);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error("Node setup found a configuration alias. Check the original installation.");
  const value = JSON.parse(await fs.readFile(filename, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid existing node configuration.");
  return value;
}

function dataRoot() {
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "RabiAgent");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "RabiAgent");
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "RabiAgent");
}

async function selectConfig(root, guid, origin) {
  const primary = path.join(root, "config.json");
  const specific = path.join(root, "instances", guid, "config.json");
  const primaryRecovery = await readConfig(primary + ".enrollment.json");
  const specificRecovery = await readConfig(specific + ".enrollment.json");
  const current = await readConfig(primary);
  const instance = await readConfig(specific);
  const matches = config => config && (config.managerGuid ? config.managerGuid === guid : config.managerUrl === origin);
  const primaryMatches = matches(current || primaryRecovery);
  if ((instance || specificRecovery) && (primaryMatches || !matches(instance || specificRecovery))) {
    throw new Error("More than one installation claims this Manager, or its instance belongs to another Manager.");
  }
  if (instance || specificRecovery) return [specific, instance];
  if (primaryMatches) return [primary, current];
  const siblings = await fs.readdir(path.join(root, "instances")).catch(noFile);
  return current || primaryRecovery || siblings?.length ? [specific, null] : [primary, null];
}

function versionAtLeast(required) {
  if (!version.test(required)) return false;
  const have = process.versions.node.split(".").map(Number);
  const need = required.split(".").map(Number);
  const different = have.findIndex((part, index) => part !== need[index]);
  return different === -1 || have[different] > need[different];
}

function verifyManifest(release, pin) {
  if (!release || !version.test(release.version) || release.platform !== "node" || !Array.isArray(release.files)) throw new Error("Invalid connector release.");
  if (!versionAtLeast(release.minNodeVersion)) throw new Error("Install Node.js " + release.minNodeVersion + " or newer and run setup again.");
  const key = createPublicKey(release.publicKey);
  const payload = JSON.stringify({ version: release.version, platform: release.platform, minNodeVersion: release.minNodeVersion,
    files: release.files.map(({ path, sha256, size, downloadUrl }) => ({ path, sha256, size, downloadUrl })) });
  if (key.asymmetricKeyType !== "ed25519" || release.publicKeySha256 !== pin || digest(key.export({ type: "spki", format: "der" })) !== pin ||
    !verify(null, Buffer.from(payload), key, Buffer.from(release.signature, "base64"))) throw new Error("Connector release signature verification failed.");
  const seen = new Set();
  for (const file of release.files) {
    const name = file.path?.toLowerCase();
    if (typeof name !== "string" || !file.path.split("/").every(part => /^[a-z0-9_.@-]+$/i.test(part) && !part.endsWith(".")) ||
      seen.has(name) || !sha256.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0 ||
      !file.downloadUrl?.startsWith("/api/lan-agent/releases/" + release.version + "/node/")) throw new Error("Invalid entry in the signed connector release.");
    seen.add(name);
  }
  if (!seen.has("rabi-agent.mjs") || !seen.has("lib/release-dependencies.mjs")) throw new Error("The signed release is missing setup files.");
  return digest(payload);
}

async function stageRelease(release, hash, configPath, request) {
  const releases = path.join(path.dirname(configPath), "releases");
  await fs.mkdir(releases, { recursive: true, mode: 0o700 });
  const canonical = await fs.realpath(releases);
  if (canonical !== path.join(await fs.realpath(path.dirname(configPath)), "releases")) throw new Error("Node release directory is an alias.");
  const target = path.join(canonical, release.version + "-" + hash);
  const entrypoint = path.join(target, "rabi-agent.mjs");
  const check = async () => {
    if (await fs.realpath(target) !== target) throw new Error("The existing connector release is an alias.");
    for (const file of release.files) {
      const filename = path.join(target, file.path);
      const stat = await fs.lstat(filename);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.size || await fs.realpath(filename) !== filename ||
        digest(await fs.readFile(filename)) !== file.sha256) throw new Error("The existing connector release failed integrity verification.");
    }
    const receipt = await readConfig(path.join(target, "release-identity.json"));
    if (receipt?.digest !== hash || receipt?.version !== release.version) throw new Error("The connector release identity does not match.");
  };
  if (await fs.lstat(target).catch(noFile)) {
    await check();
    return entrypoint;
  }
  const staged = await fs.mkdtemp(target + ".installing-");
  try {
    for (const file of release.files) {
      const response = await request(file.downloadUrl);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length !== file.size || digest(bytes) !== file.sha256) throw new Error("A connector download failed integrity verification.");
      const filename = path.join(staged, file.path);
      await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
      await fs.writeFile(filename, bytes, { flag: "wx", mode: 0o600 });
    }
    await fs.writeFile(path.join(staged, "release-identity.json"), JSON.stringify({ digest: hash, version: release.version }), { flag: "wx", mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(staged, target); break; }
      catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
        if (await fs.lstat(target).catch(noFile)) { await check(); break; }
        if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt === 7) throw error;
        await delay(150 * (attempt + 1));
      }
    }
  } finally {
    await fs.rm(staged, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  }
  return entrypoint;
}

export async function connect({ managerUrl, managerGuid, publicKeySha256, ticket }) {
  if (!["win32", "darwin", "linux"].includes(process.platform) || !versionAtLeast("22.13.0")) throw new Error("Node setup requires Windows, macOS or Linux and Node.js 22.13+.");
  const origin = new URL(managerUrl).origin;
  if (!/^https?:\/\//.test(origin) || origin !== managerUrl || !id.test(managerGuid) || !sha256.test(publicKeySha256) || !ticket) {
    throw new Error("Invalid node invitation. Copy a new one from RabiRoute.");
  }
  const request = async (route, token) => {
    const url = new URL(route, origin);
    if (!route.startsWith("/") || url.origin !== origin || url.username || url.password) throw new Error("Request escaped its Manager origin.");
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000),
      headers: token ? { authorization: "Bearer " + token } : {} });
    if (!response.ok) throw Object.assign(new Error("Manager returned HTTP " + response.status + " for " + url.pathname), { status: response.status });
    return response;
  };
  const identity = (await (await request("/.well-known/rabiroute-manager")).json()).data;
  if (identity?.guid !== managerGuid || !identity.applicationGenerationId || !identity.managerInstanceId) throw new Error("Manager identity does not match the invitation.");
  const [configPath, previous] = await selectConfig(dataRoot(), managerGuid, origin);
  if (previous?.releasePublicKeySha256 && previous.releasePublicKeySha256.toLowerCase() !== publicKeySha256) throw new Error("The release key differs from the original installation.");
  const self = async config => {
    const body = (await (await request("/api/lan-agent/self", config.nodeCredential)).json()).data;
    if (body?.nodeId !== config.nodeId || body.guid !== managerGuid || body.applicationGenerationId !== identity.applicationGenerationId ||
      body.managerInstanceId !== identity.managerInstanceId) throw new Error("Manager or node identity changed during setup.");
    return body;
  };
  const getManifest = async token => {
    const { release } = await (await request("/api/lan-agent/releases/manifest", token)).json();
    return { release, hash: verifyManifest(release, publicKeySha256) };
  };
  const launcher = path.join(path.dirname(configPath), "rabi-agent-launcher.mjs");
  const pointerPath = path.join(path.dirname(configPath), "current-release.json");
  const command = async action => JSON.parse((await run(process.execPath, [launcher, "--config", configPath, "--command", action],
    { windowsHide: true, timeout: 16000, maxBuffer: 2 * 1024 * 1024 })).stdout);
  const status = async () => {
    if (!await fs.lstat(launcher).catch(noFile)) return null;
    try { return await command("status"); }
    catch (error) {
      if (/owner is unavailable|connect ENOENT|connect ECONNREFUSED/.test(error.stderr || "")) return null;
      throw new Error("The existing launcher did not report its state. Check it locally and retry setup.");
    }
  };
  const start = async (entrypoint, args, env = process.env) => {
    const child = spawn(process.execPath, [entrypoint, "--config", configPath, ...args],
      { cwd: path.dirname(entrypoint), env, detached: true, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let diagnostic = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", text => { diagnostic = (diagnostic + text).slice(-4096); });
    child.stderr.unref?.();
    await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
    child.unref();
    return { child, diagnostic: () => diagnostic.replaceAll(ticket, "[ticket]").split(/\r?\n/).filter(Boolean).slice(-3).join(" ") };
  };

  let existing;
  if (previous?.nodeCredential) {
    try { existing = await self(previous); }
    catch (error) { if (![401, 403].includes(error.status)) throw error; }
  }
  const originalStatus = await status();
  const pointer = await readConfig(pointerPath);
  const recovery = await readConfig(configPath + ".enrollment.json");
  let token = existing ? previous.nodeCredential : ticket;
  if (!existing && recovery?.managerUrl === origin && /^[a-z0-9._-]{1,128}$/i.test(recovery.nodeId) &&
    /^[a-z0-9_-]{43}$/i.test(recovery.secret) && (!previous?.nodeId || previous.nodeId === recovery.nodeId)) {
    const recovering = { nodeId: recovery.nodeId, nodeCredential: "lan1:" + recovery.nodeId + ":" + recovery.secret };
    try { await self(recovering); token = recovering.nodeCredential; }
    catch (error) { if (![401, 403].includes(error.status)) throw error; }
  }
  const { release, hash } = await getManifest(token);
  let action = previous || pointer ? "repaired" : "installed";
  let child;
  if (existing && (pointer || originalStatus || existing.connected)) {
    action = existing.connected ? "reused" : "reconnected";
    if (originalStatus) {
      if (!originalStatus.running) await command("start");
      else if (!existing.connected && previous.managerUrl === origin && originalStatus.canReconnect) await command("reconnect");
    } else if (!existing.connected && pointer) {
      if (!await fs.lstat(launcher).catch(noFile)) throw new Error("The installed connector is missing its launcher.");
      child = await start(launcher, []);
    }
  } else {
    const entrypoint = await stageRelease(release, hash, configPath, route => request(route, token));
    const { installReleaseDependencies } = await import(pathToFileURL(path.join(path.dirname(entrypoint), "lib", "release-dependencies.mjs")));
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^RABI_(?:AGENT_|MANAGER_|NODE_ID)/i.test(name)));
    await installReleaseDependencies(entrypoint, { env });
    if (originalStatus) {
      // Pause is guarded by the existing owner while it is busy. Once paused,
      // it can release the configuration without a competing connector.
      await command("pause");
      await run(process.execPath, [launcher, "--config", configPath, "--stop"], { windowsHide: true, timeout: 16000 });
    }
    Object.assign(env, { RABI_MANAGER_URL: origin, RABI_AGENT_MANAGER_GUID: managerGuid,
      RABI_AGENT_RELEASE_PUBLIC_KEY_SHA256: publicKeySha256, RABI_AGENT_BOOTSTRAP_TICKET: ticket,
      RABI_NODE_ID: `node-${randomUUID()}` });
    child = await start(entrypoint, ["--bootstrap"], env);
  }

  let updateRequested = false;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const config = await readConfig(configPath);
    if (config?.nodeCredential) {
      let connected;
      try { connected = (await self(config)).connected; }
      catch (error) { if (![401, 403].includes(error.status)) throw error; }
      if (connected) {
        const current = await readConfig(pointerPath);
        const live = await status();
        if (live?.running && !live.busy && current?.digest === hash && live.details?.split("\n").includes("版本：" + release.version)) {
          return { action: updateRequested ? "updated" : action, nodeId: config.nodeId, connected, version: release.version, digest: hash };
        }
        if (live?.running && previous?.autoUpdate === false) return { action, nodeId: config.nodeId, connected, update: "disabled" };
        if (live?.running && !live.busy && !updateRequested) { await command("check-update"); updateRequested = true; }
      }
    }
    if (child && (child.child.exitCode !== null || child.child.signalCode !== null)) {
      throw new Error("Connector startup failed. " + child.diagnostic());
    }
    await delay(800);
  }
  throw new Error("RabiRoute did not confirm the running connector. Check the existing node or retry the same invitation to recover an interrupted enrollment.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.length !== 3 || process.argv[2] !== "--invitation-stdin") {
    throw new Error("Usage: node node-enrollment.mjs --invitation-stdin (send invitation JSON on stdin)");
  }
  let invitation;
  try { invitation = JSON.parse(readFileSync(0, "utf8")); }
  catch { throw new Error("Read a valid enrollment invitation JSON object from stdin."); }
  console.log(JSON.stringify(await connect(invitation ?? {})));
}
