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

async function recoverMacMigration(configPath, nodeId, readOnline, confirmVersion) {
  const root = path.dirname(configPath);
  const names = await fs.readdir(root);
  const pending = [];
  for (const name of names) {
    const prefix = /^launcher-migration-([a-f0-9]{12})\.json$/.exec(name)?.[1];
    if (!prefix) continue;
    const filename = path.join(root, name);
    const record = await readConfig(filename);
    if (record?.nodeId === nodeId && ["prepared", "restoring", "old-owner-reconnect-unconfirmed"].includes(record.state)) {
      if (!sha256.test(record.digest) || !record.digest.startsWith(prefix) || !version.test(record.originalVersion)) {
        throw new Error("The interrupted macOS migration record is invalid; its files have been retained.");
      }
      pending.push({ filename, prefix, record });
    }
  }
  if (pending.length === 0) return null;
  if (pending.length !== 1) throw new Error("More than one interrupted macOS migration needs review; its files have been retained.");
  const { filename, prefix, record } = pending[0];
  const files = ["rabi-agent-launcher.mjs", "hook-client.mjs", "current-release.json"];
  const label = "com.rabiroute.agent";
  const plist = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
  const plistValue = async key => (await run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist], { timeout: 10000 })).stdout.trim();
  const [actualLabel, executable, launcher, flag, configuration] = await Promise.all([
    plistValue("Label"), ...[0, 1, 2, 3].map(index => plistValue(`ProgramArguments.${index}`))
  ]);
  if (actualLabel !== label || !path.isAbsolute(executable) || path.basename(executable) !== "node" ||
    launcher !== path.join(root, files[0]) || flag !== "--config" || configuration !== configPath) {
    throw new Error("The macOS LaunchAgent does not belong to the selected node configuration.");
  }
  await fs.access(executable, fs.constants.X_OK);

  const backupNames = record.backup ? [record.backup] : names.filter(name => name.startsWith(".launcher-backup-"));
  const backups = [];
  for (const name of backupNames) {
    if (!/^\.launcher-backup-[A-Za-z0-9]+$/.test(name)) continue;
    const backup = path.join(root, name);
    if (!(await fs.lstat(backup).catch(noFile))?.isDirectory() || await fs.realpath(backup) !== backup) continue;
    const pointer = await readConfig(path.join(backup, files[2]));
    if (typeof pointer?.entrypoint !== "string") continue;
    const entrypoint = pointer.entrypoint;
    const installed = path.dirname(entrypoint);
    const releaseDirectory = path.basename(installed);
    const digest = releaseDirectory.slice(record.originalVersion.length + 1);
    if (path.dirname(installed) !== path.join(root, "releases") || !releaseDirectory.startsWith(record.originalVersion + "-") ||
      !sha256.test(digest) || (pointer.digest !== undefined && pointer.digest !== digest) ||
      path.basename(entrypoint) !== "rabi-agent.mjs" || await fs.realpath(entrypoint).catch(noFile) !== entrypoint) continue;
    const receipt = await readConfig(path.join(installed, "release-identity.json"));
    if (receipt?.version !== record.originalVersion || receipt.digest !== digest) continue;
    const contents = await Promise.all(files.map(async name => {
      const source = path.join(backup, name);
      const stat = await fs.lstat(source);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0) {
        throw new Error("A macOS rollback backup file is not owned by the current user or has unsafe permissions.");
      }
      return fs.readFile(source);
    }));
    backups.push({ name, contents, digest });
  }
  const backup = backups[0];
  if (!backup || backups.some(candidate => candidate.contents.some((bytes, index) => !bytes.equals(backup.contents[index])))) {
    throw new Error("A unique verified macOS rollback backup could not be resolved; its files have been retained.");
  }

  const atomicWrite = async (destination, contents) => {
    const temporary = destination + "." + randomUUID() + ".tmp";
    await fs.writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
    try { await fs.rename(temporary, destination); }
    finally { await fs.unlink(temporary).catch(noFile); }
  };
  const report = state => atomicWrite(filename, JSON.stringify({ ...record, backup: backup.name, state }) + "\n");
  const domain = `gui/${process.getuid()}`;
  const launchctl = args => run("/bin/launchctl", args, { timeout: 10000 });
  const registration = async service => {
    try { return (await launchctl(["print", service])).stdout; }
    catch (error) {
      if (/Could not find (?:specified )?service|No such process/i.test(error.stderr || "")) return null;
      throw error;
    }
  };
  const idleRegistration = async (service, ownsRegistration) => {
    const details = await registration(service);
    if (details === null) return false;
    if (!ownsRegistration(details)) throw new Error("The loaded macOS job does not match this node: " + service);
    if (!/^\s*state\s*=\s*not running\s*$/m.test(details) || /^\s*pid\s*=\s*[1-9]\d*\s*$/m.test(details)) {
      throw new Error("The macOS job is still running or its idle state is unconfirmed. Its files have been retained: " + service);
    }
    return true;
  };
  const stop = async (service, ownsRegistration) => {
    if (!await idleRegistration(service, ownsRegistration)) return;
    try { await launchctl(["bootout", service]); }
    catch (error) { if (await registration(service) !== null) throw error; }
    const deadline = Date.now() + 10000;
    while (await registration(service) !== null) {
      if (Date.now() >= deadline) throw new Error("macOS did not unload " + service + "; the rollback backup has been retained.");
      await delay(250);
    }
  };
  const lockPath = path.join(root, ".enrollment-rollback.lock");
  const lock = await fs.open(lockPath, "wx", 0o600).catch(error => {
    if (error.code === "EEXIST") throw new Error("Another macOS rollback owns the enrollment lock; check the prior attempt before retrying.");
    throw error;
  });
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, nodeId }) + "\n");
    if (await readOnline()) return null;
    if (JSON.stringify(await readConfig(filename)) !== JSON.stringify(record)) {
      throw new Error("The original macOS migration record changed during recovery; rerun setup to check its new state.");
    }
    const ownsMigration = details => details.includes(configPath) && details.includes(record.digest);
    const ownsLauncher = details => details.includes(launcher) && details.includes(configPath);
    const jobs = [
      ...["", ".file", ".verified"].map(suffix => [`${domain}/${label}.migrate.${prefix}${suffix}`, ownsMigration]),
      [`${domain}/${label}`, ownsLauncher]
    ];
    const workerRunning = async () => {
      const { stdout } = await run("/bin/ps", ["-axo", "pid=,command="], { timeout: 10000 });
      return stdout.split("\n").some(line => line.includes(root) && /rabi-agent(?:-launcher)?\.mjs/.test(line));
    };
    if (await workerRunning()) throw new Error("The prior Rabi Agent worker is still running; the rollback backup has been retained.");
    for (const [service, ownsRegistration] of jobs) await idleRegistration(service, ownsRegistration);
    for (const [service, ownsRegistration] of jobs) await stop(service, ownsRegistration);
    const exitDeadline = Date.now() + 10000;
    while (await workerRunning()) {
      if (Date.now() >= exitDeadline) throw new Error("The prior Rabi Agent worker is still running; the rollback backup has been retained.");
      await delay(250);
    }
    await report("restoring");
    for (const [index, name] of files.entries()) await atomicWrite(path.join(root, name), backup.contents[index]);
    await launchctl(["bootstrap", domain, plist]);
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const connected = await confirmVersion(record.originalVersion).catch(error => {
        if (error.status === 429 || error.status >= 500 || error.name === "TimeoutError" ||
          error instanceof TypeError && error.cause?.code) return false;
        throw error;
      });
      if (connected) {
        await report("restored-and-reconnected");
        return { version: record.originalVersion, digest: backup.digest };
      }
      await delay(800);
    }
    await report("old-owner-reconnect-unconfirmed");
    throw new Error("The original macOS connector has been restored, but Manager did not confirm its reconnection.");
  } finally {
    await lock.close();
    await fs.unlink(lockPath);
  }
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

export async function connect({ managerUrl, managerGuid, publicKeySha256, ticket }, { recoverExistingMac = false } = {}) {
  if (!["win32", "darwin", "linux"].includes(process.platform) || !versionAtLeast("22.13.0")) throw new Error("Node setup requires Windows, macOS or Linux and Node.js 22.13+.");
  const origin = new URL(managerUrl).origin;
  if (!/^https?:\/\//.test(origin) || origin !== managerUrl || !id.test(managerGuid) || !sha256.test(publicKeySha256) || (!ticket && !recoverExistingMac)) {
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
  const originalMac = process.platform === "darwin" && existing && configPath === path.join(dataRoot(), "config.json");
  const readExistingNode = async () => {
    const { nodes } = await (await request("/api/lan-agent/nodes", previous.nodeCredential)).json();
    return nodes.find(node => node.nodeId === previous.nodeId);
  };
  if (originalMac && !existing.connected) {
    const readOnline = async () => (await self(previous)).connected;
    const recovered = await recoverMacMigration(configPath, previous.nodeId, readOnline, async expectedVersion => {
      if (!await readOnline()) return false;
      const node = await readExistingNode();
      return node?.connected && node.version === expectedVersion;
    });
    if (recovered) return { action: "recovered", nodeId: previous.nodeId, connected: true, ...recovered, update: "pending" };
  }
  if (recoverExistingMac) {
    const node = originalMac ? await readExistingNode() : null;
    if (node?.connected) return { action: "reused", nodeId: previous.nodeId, connected: true, version: node.version };
    throw new Error("No recoverable interrupted migration was found for the original authenticated macOS node.");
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
        const runningVersion = live?.running && typeof live.details === "string"
          ? live.details.match(/^版本：(\d+\.\d+\.\d+)\r?$/m)?.[1] : undefined;
        if (live?.running && current?.digest === hash && runningVersion === release.version) {
          return { action: updateRequested ? "updated" : action, nodeId: config.nodeId, connected, version: release.version, digest: hash };
        }
        if (existing) {
          const update = previous.autoUpdate === false ? "disabled" : !live?.running || live.busy ? "pending" : undefined;
          if (update) return { action, nodeId: config.nodeId, connected, ...(runningVersion ? { version: runningVersion } : {}), update };
        }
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
  if (process.argv.length === 3 && process.argv[2] === "--recover-existing-mac") {
    if (process.platform !== "darwin") throw new Error("Existing Mac node recovery must run on that Mac.");
    const config = await readConfig(path.join(dataRoot(), "config.json"));
    if (!config?.managerUrl || !config.managerGuid || !config.releasePublicKeySha256 || !config.nodeCredential) {
      throw new Error("The original macOS node configuration and its pinned Manager identity are required.");
    }
    const { managerGuid, releasePublicKeySha256: publicKeySha256 } = config;
    const url = new URL(config.managerUrl);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Invalid original Manager origin.");
    console.log(JSON.stringify(await connect({ managerUrl: url.origin, managerGuid, publicKeySha256 }, { recoverExistingMac: true })));
  } else {
    if (process.argv.length !== 3 || process.argv[2] !== "--invitation-stdin") {
      throw new Error("Usage: node node-enrollment.mjs --invitation-stdin (enroll) or --recover-existing-mac (restore the original Mac node)");
    }
    let invitation;
    try { invitation = JSON.parse(readFileSync(0, "utf8")); }
    catch { throw new Error("Read a valid enrollment invitation JSON object from stdin."); }
    console.log(JSON.stringify(await connect(invitation ?? {})));
  }
}
