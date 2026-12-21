import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, lstat, mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { discoverManagerIdentity } from "./discover-manager-url.mjs";

const READY = "RABIROUTE_MANAGER_READY:";
const READ_ONLY = "Manager read-only mode enabled: startup reconciliation and mutating HTTP methods are disabled.";

// Snapshot before the first await. Only check the shape of the fixture here.
// The real Manager still owns version selection, grants and dependency validation.
function snapshotProfile(profile) {
  if (profile === undefined) return undefined;
  const body = JSON.stringify(profile);
  const value = body && JSON.parse(body);
  const text = field => typeof field === "string" && field.trim().length > 0;
  if (value?.schemaVersion !== 2 || !Array.isArray(value.readyRequires) || !value.readyRequires.every(text)
    || !Array.isArray(value.instances) || !value.instances.every(row => text(row?.id) && text(row.package) && text(row.version))) {
    throw new Error("QA profile must be an in-memory v2 plugin profile with readyRequires and instances.");
  }
  return body;
}

async function prepareFixture(directory, roleId) {
  if (typeof roleId !== "string" || !/^[\p{L}\p{N}_-]+$/u.test(roleId)) throw new Error("Invalid QA role ID.");
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (await readdir(directory)).length) {
    throw new Error("QA Manager requires a separate empty directory.");
  }
  const root = await realpath(directory);
  // Exclusive marker also arbitrates two runners accidentally given the same directory.
  await writeFile(path.join(root, ".rabiroute-acceptance"), "RabiRoute isolated acceptance fixture v1", { flag: "wx" });
  const role = path.join(root, "data", "roles", roleId);
  await mkdir(role, { recursive: true });
  await mkdir(path.join(root, "data", "route"));
  await writeFile(path.join(role, "persona.md"), "# " + roleId + "\n\nIsolated QA persona.\n", { flag: "wx" });
  await writeFile(path.join(role, "personaConfig.json"), JSON.stringify({ automationRules: [], speechTriggerKeywords: [] }), { flag: "wx" });
  return root;
}

function fixtureEnvironment(packageRoot, root, executable) {
  const systemRoot = process.env.SystemRoot;
  const system = process.platform === "win32"
    ? { SystemRoot: systemRoot, WINDIR: systemRoot, PATH: [path.dirname(executable), path.join(systemRoot, "System32")].join(path.delimiter) }
    : { PATH: [path.dirname(executable), "/usr/bin", "/bin"].join(path.delimiter) };
  // Match permitsAcceptanceOwnership. Never inherit personal Agent credentials,
  // configuration roots, NODE_OPTIONS, a Manager URL or a developer patch source.
  return {
    ...system,
    HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, PROGRAMDATA: root,
    TEMP: root, TMP: root, TMPDIR: root, XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, XDG_DATA_HOME: root,
    GATEWAY_MANAGER_HOST: "127.0.0.1", GATEWAY_MANAGER_PORT: "auto",
    REMOTE_AGENT_DISCOVERABLE: "0", RABIROUTE_HOT_PATCH_WATCH: "0",
    RABIROUTE_PACKAGE_ROOT: packageRoot, RABIROUTE_STATE_ROOT: root,
    RABIROUTE_MANAGER_AUTOSTART: "0", RABIROUTE_MANAGER_READ_ONLY: "1",
    RABIROUTE_HOSTED: "1", RABIROUTE_HOST_ACCEPTANCE: "1", RABIROUTE_MANAGER_ACCEPTANCE_MODE: "1",
    RABIROUTE_MANAGER_INSTANCE_LOCK_DIR: path.join(root, "acceptance-lock"),
    RABIROUTE_ACCEPTANCE_TEMP_PARENT: path.dirname(root),
    RABIROUTE_MANAGER_TEST_OWNERSHIP_NAMESPACE: "RabiRoute.Host.Acceptance." + randomBytes(8).toString("hex").toUpperCase(),
    RABIROUTE_APPLICATION_GENERATION_ID: randomBytes(16).toString("hex"),
    RABIROUTE_HOST_CONTROL_TOKEN: randomBytes(32).toString("hex"),
    ...(process.platform === "linux" ? { RABIROUTE_HOST_TRANSPORT: "node-ipc" } : {})
  };
}

// Never route a QA request or its ephemeral shutdown credential via an environment proxy.
function localRequest(url, { method, headers, signal }) {
  return new Promise((resolve, reject) => {
    http.request(url, { method, headers, signal, agent: false }, response => {
      const { statusCode: status } = response;
      if (method === "POST" || status !== 200) response.resume();
      resolve({ status, ok: status === 200, json: async () => {
        let body = "";
        response.setEncoding("utf8");
        for await (const chunk of response) body += chunk;
        return JSON.parse(body);
      } });
    }).once("error", reject).end();
  });
}

async function verify(ready, signal, timeoutMs) {
  const { applicationGenerationId, managerInstanceId, meta } = await discoverManagerIdentity({
    explicit: ready.baseUrl, includeMeta: true, timeoutMs,
    fetch: (url, options) => localRequest(url, { ...options, signal: AbortSignal.any([options.signal, signal]) })
  });
  if (applicationGenerationId !== ready.applicationGenerationId || managerInstanceId !== ready.managerInstanceId || meta.health.pid !== ready.pid) {
    throw new Error("QA Manager READY and /meta identities differ.");
  }
}

async function waitReady(child, generation, signal) {
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const abort = () => lines.close();
  signal.addEventListener("abort", abort, { once: true });
  let readOnly = false;
  try {
    signal.throwIfAborted();
    for await (const line of lines) {
      if (line === READ_ONLY) readOnly = true;
      if (!line.startsWith(READY)) continue;
      const ready = JSON.parse(line.slice(READY.length));
      if (!readOnly || ready?.protocolVersion !== 1 || ready.pid !== child.pid || ready.applicationGenerationId !== generation
        || !ready.managerInstanceId || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(ready.baseUrl)) {
        throw new Error("QA Manager did not confirm its own read-only loopback READY identity.");
      }
      return ready;
    }
    signal.throwIfAborted();
    throw new Error("QA Manager closed before READY. Check the scenario's logs/manager directory.");
  } finally {
    signal.removeEventListener("abort", abort);
    lines.close();
    child.stdout.resume();
  }
}

async function waitForExit(exited, timeoutMs) {
  let timer;
  try {
    return await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Start the caller's built Manager in a newly allocated, empty scenario directory.
 * Optional profile is a JSON object, never a path. Omit it for the bundled profile.
 * READY proves control-plane identity and liveness only. Each scenario must probe
 * its own capabilities and finally await stop() before removing its directory.
 */
export async function startQaManager({ repoRoot, directory, roleId, profile, signal, startupTimeoutMs = 120_000, nodePath = process.execPath }) {
  signal?.throwIfAborted();
  const profileBody = snapshotProfile(profile);
  if (!Number.isInteger(startupTimeoutMs) || startupTimeoutMs < 1 || startupTimeoutMs > 2_147_483_647) throw new Error("Invalid QA startup timeout.");
  const deadline = AbortSignal.timeout(startupTimeoutMs);
  const startup = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const packageRoot = await realpath(repoRoot);
  const entry = path.join(packageRoot, "dist", "manager.js");
  await access(entry);
  const executable = await realpath(nodePath);
  const root = await prepareFixture(directory, roleId);
  const env = fixtureEnvironment(packageRoot, root, executable);
  if (profileBody !== undefined) {
    const profileFile = path.join(root, ".qa-profile.json");
    await writeFile(profileFile, profileBody, { flag: "wx", mode: 0o600 });
    env.RABIROUTE_PLUGIN_PROFILE = profileFile;
  }
  startup.throwIfAborted();
  const child = spawn(executable, [entry], {
    cwd: root, env, windowsHide: true,
    stdio: process.platform === "linux" ? ["ignore", "pipe", "ignore", "ipc"] : ["ignore", "pipe", "ignore"]
  });
  const failed = new AbortController();
  const startupSignal = AbortSignal.any([startup, failed.signal]);
  const alive = () => child.pid && child.exitCode === null && child.signalCode === null;
  const terminate = () => { if (alive()) child.kill("SIGKILL"); };
  process.once("exit", terminate);
  child.on("error", error => failed.abort(error));
  const exited = new Promise(resolve => child.once("close", (code, reason) => {
    process.off("exit", terminate);
    signal?.removeEventListener("abort", cancel);
    failed.abort(new Error("QA Manager exited during startup (code " + code + ", signal " + reason + ")."));
    resolve({ code, signal: reason });
  }));

  let ready;
  let stopping;
  async function shutdown() {
    if (ready && alive()) {
      const timeout = AbortSignal.timeout(10_000);
      try {
        await verify(ready, timeout, 10_000);
        if (alive()) {
          const response = await localRequest(ready.baseUrl + "/_rabiroute/host/shutdown", {
            method: "POST", signal: timeout, headers: { "x-rabiroute-host-token": env.RABIROUTE_HOST_CONTROL_TOKEN }
          });
          if (response.status === 202) await waitForExit(exited, 125_000);
        }
      } catch {
        // No replay. Only the ChildProcess handle we created may be terminated.
      }
    }
    terminate();
    const result = await waitForExit(exited, 10_000);
    if (!result) throw Object.assign(new Error("QA Manager exit is unconfirmed. Keep its directory for inspection."), { code: "QA_EXIT_UNCONFIRMED" });
    if (ready && result.code !== 0) throw new Error("QA Manager did not shut down cleanly (code " + result.code + ", signal " + result.signal + ").");
    return result;
  }
  const stop = () => stopping ??= shutdown();
  function cancel() { void stop().catch(() => {}); }
  try {
    const record = await waitReady(child, env.RABIROUTE_APPLICATION_GENERATION_ID, startupSignal);
    await verify(record, startupSignal, startupTimeoutMs);
    startupSignal.throwIfAborted();
    ready = record;
    signal?.addEventListener("abort", cancel, { once: true });
    const { baseUrl, pid, applicationGenerationId, managerInstanceId } = ready;
    return Object.freeze({ baseUrl, pid, identity: Object.freeze({ applicationGenerationId, managerInstanceId }), exited, stop });
  } catch (error) {
    await stop();
    throw error;
  }
}
