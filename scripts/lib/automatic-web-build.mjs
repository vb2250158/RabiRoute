import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import ts from "typescript";
import { getTimeoutMs } from "./timeout-settings.mjs";
import { captureAutomaticInputs, automaticInputsUnchanged, writeAutomaticSnapshot } from "./automatic-update-inputs.mjs";
import { equivalentAutomaticConfiguration } from "./automatic-configuration-compatibility.mjs";
import { webPatchInputs, isWebPatchInput } from "./web-patch-inputs.mjs";

const managerDiscoveryInputs = ["scripts/lib/discover-manager-url.mjs", "scripts/lib/windows-host-discovery.mjs", "scripts/lib/timeout-settings.mjs"];
const viteRuntimeInputs = ["scripts/lib/plugin-web-runtime.mjs", "plugins/contracts/plugin-sdk/web-builder.mjs",
  "plugins/contracts/plugin-sdk/web-runtime.mjs", "plugins/contracts/plugin-sdk/web-runtime.d.mts"];
const sharedWebSources = ["apps/rabi-agent/lib", "packages/assistant-runtime/src", "packages/desktop-voice-service/src"];
const shellWebInputs = webPatchInputs.filter(input => input !== "scripts/sync-plugin-web-bundles.mjs");
export const automaticWebInputs = [...shellWebInputs, "src", "tsconfig.json", ...managerDiscoveryInputs, ...viteRuntimeInputs, ...sharedWebSources];

function extractVueScript(text) {
  return [...text.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .join("\n");
}

export async function captureAutomaticWebInputs(root) {
  const snapshot = await captureAutomaticInputs(root, automaticWebInputs);
  return { ...snapshot, webDigest: automaticWebDigest(root, snapshot) };
}

export function automaticWebDigest(root, snapshot) {
  const isShellInput = relative => isWebPatchInput(relative) && !relative.startsWith("src/plugins/")
    && !/\.test\.[cm]?[jt]sx?$/.test(relative);
  const relevant = new Set([...snapshot.files.keys()].filter(isShellInput));
  const configurationPath = path.join(root, "ribiwebgui/tsconfig.json");
  const configurationText = snapshot.files.get("ribiwebgui/tsconfig.json");
  const raw = configurationText ? ts.parseConfigFileTextToJson(configurationPath, configurationText.toString()).config : {};
  const configuration = ts.parseJsonConfigFileContent(raw ?? {}, ts.sys, path.dirname(configurationPath));
  const host = {
    fileExists: filename => {
      const relative = path.relative(root, filename).replaceAll("\\", "/");
      return relative.startsWith("../") || relative.includes("node_modules/") ? ts.sys.fileExists(filename) : snapshot.files.has(relative);
    },
    readFile: filename => snapshot.files.get(path.relative(root, filename).replaceAll("\\", "/"))?.toString() ?? ts.sys.readFile(filename)
  };
  const queue = [...relevant];
  for (const filename of configuration.fileNames) {
    const relative = path.relative(root, filename).replaceAll("\\", "/");
    if (isShellInput(relative) && snapshot.files.has(relative) && !relevant.has(relative)) { relevant.add(relative); queue.push(relative); }
  }
  while (queue.length) {
    const relative = queue.pop();
    if (!/\.(?:[cm]?[jt]sx?|vue)$/.test(relative)) continue;
    let text = snapshot.files.get(relative)?.toString();
    if (text === undefined) continue;
    if (relative.endsWith(".vue")) {
      text = extractVueScript(text);
    }
    for (const imported of ts.preProcessFile(text, true, true).importedFiles) {
      const resolved = ts.resolveModuleName(imported.fileName, path.join(root, relative), configuration.options, host).resolvedModule?.resolvedFileName;
      if (!resolved) continue;
      const dependency = path.relative(root, resolved).replaceAll("\\", "/");
      const runtime = dependency.replace(/\.d\.([cm]?)ts$/, ".$1js");
      for (const file of new Set([dependency, runtime])) {
        if (!snapshot.files.has(file) || relevant.has(file)) continue;
        relevant.add(file);
        queue.push(file);
      }
    }
  }
  for (const filename of ["tsconfig.json", ...managerDiscoveryInputs, ...viteRuntimeInputs]) {
    if (snapshot.files.has(filename)) relevant.add(filename);
  }
  const inventory = [...relevant].sort().map(filename => [filename, createHash("sha256").update(snapshot.files.get(filename)).digest("hex")]);
  return createHash("sha256").update(JSON.stringify(inventory)).digest("hex");
}

async function runNode(root, arguments_, signal) {
  signal?.throwIfAborted();
  const { launchProtectedProcess } = await import(pathToFileURL(path.join(root, "dist/runtime/protectedProcessLauncher.mjs")).href);
  signal?.throwIfAborted();
  const { child, tree } = launchProtectedProcess({ kind: "spawn", command: process.execPath, args: arguments_,
    options: { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] } });
  let output = "", failure, code, reason, close;
  const closed = new Promise(resolve => { close = resolve; });
  let retiring;
  const retire = () => {
    if (retiring) return retiring;
    const attempt = (async () => {
      if (tree) { tree.terminate(); tree.refresh(); }
      else if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      let timer;
      try { await Promise.race([Promise.all([closed, tree?.settled]), new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Isolated Web compiler tree exit remains unconfirmed.")), getTimeoutMs("worker.terminate", 5000));
      })]); } finally { if (timer) clearTimeout(timer); }
    })();
    retiring = attempt;
    void attempt.then(() => {}, () => { if (retiring === attempt) retiring = undefined; });
    return attempt;
  };
  await new Promise((resolve, reject) => {
    let completing = false;
    const complete = () => {
      if (completing) return;
      completing = true;
      void retire().then(() => {
        signal?.removeEventListener("abort", complete);
        if (signal?.aborted) reject(signal.reason ?? new Error("Isolated Web build aborted."));
        else if (failure) reject(failure);
        else if (code === 0 && !reason) resolve();
        else reject(new Error(`Isolated Web build failed (${code ?? reason}): ${output}`));
      }, cause => {
        signal?.removeEventListener("abort", complete);
        // The caller retains the original tree and may retry only its cleanup;
        // the surrounding workspace must not be retired on this error.
        reject(Object.assign(new Error("Isolated Web compiler retirement remains unconfirmed; its original owner and workspace were retained.", { cause }),
          { code: "RABI_WEB_BUILD_RETIREMENT_UNCONFIRMED", retryCleanup: retire }));
      });
    };
    const append = bytes => { output = (output + bytes.toString()).slice(-32768); };
    child.stdout?.on("data", append); child.stderr?.on("data", append);
    child.once("error", error => { failure = error; });
    child.once("close", (exitCode, signalName) => { code = exitCode; reason = signalName; close(); complete(); });
    signal?.addEventListener("abort", complete, { once: true });
    if (signal?.aborted) complete();
  });
}

export async function buildIsolatedWebUpdate({ sourceRoot, packageRoot, workRoot, expectedInputDigest, signal, run = runNode }) {
  const snapshot = await captureAutomaticWebInputs(sourceRoot);
  if (expectedInputDigest && snapshot.webDigest !== expectedInputDigest) return { state: "superseded" };
  signal?.throwIfAborted();
  const installedManifests = new Map();
  for (const name of ["package.json", "package-lock.json"]) {
    const baseline = await fs.readFile(path.join(packageRoot, name), { signal }).catch(error => {
      signal?.throwIfAborted();
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    const current = snapshot.files.get(name);
    if ((!baseline && !current) || (baseline && current && baseline.equals(current))) continue;
    if (baseline && current) {
      try {
        if (equivalentAutomaticConfiguration(name, baseline, current)) {
          installedManifests.set(name, baseline);
          continue;
        }
      } catch {
        // Malformed or incompatible input leaves the existing Web revision active.
      }
    }
    return { state: "requires_switch", reasons: [{ file: name, reason: "Web package configuration differs from the installed backend baseline." }] };
  }
  signal?.throwIfAborted();
  await fs.mkdir(workRoot, { recursive: true });
  if ((await fs.readdir(workRoot)).filter(name => name.startsWith("web-build-")).length >= 8) throw new Error("Isolated Web workspace retention limit reached; active code was not changed.");
  const workspace = await fs.mkdtemp(path.join(workRoot, "web-build-"));
  const root = path.join(workspace, "package");
  let success = false, retirementUnconfirmed = false;
  try {
    await writeAutomaticSnapshot(root, snapshot);
    // Keep the candidate on the installed backend fingerprint and preserve its
    // patch history. Supersession still checks the original source snapshot.
    for (const [name, bytes] of installedManifests) await fs.writeFile(path.join(root, name), bytes);
    await fs.cp(path.join(packageRoot, "dist"), path.join(root, "dist"), {
      recursive: true,
      filter: async filename => {
        const relative = path.relative(path.join(packageRoot, "dist"), filename).replaceAll("\\", "/");
        if (relative === "web-patches" || relative.startsWith("web-patches/")) return false;
        if ((await fs.lstat(filename)).isSymbolicLink()) throw new Error("Installed Web baseline contains a symbolic link.");
        return true;
      }
    });
    await fs.symlink(await fs.realpath(path.join(sourceRoot, "node_modules")), path.join(root, "node_modules"), "junction");
    for (const arguments_ of [
      ["node_modules/vue-tsc/bin/vue-tsc.js", "-p", "ribiwebgui/tsconfig.json", "--noEmit"],
      ["node_modules/vite/bin/vite.js", "build", "--config", "ribiwebgui/vite.config.ts"]
    ]) {
      signal?.throwIfAborted();
      await run(root, arguments_, signal);
    }
    const { buildWebPatch, verifyWebPatch } = await import(pathToFileURL(path.join(packageRoot, "dist/manager/webPatchCatalog.js")).href);
    const revision = await buildWebPatch(root, path.join(root, "dist/web-patches"));
    const directory = path.join(root, "dist/web-patches", revision);
    await verifyWebPatch(directory, revision);
    signal?.throwIfAborted();
    if (!await automaticInputsUnchanged(sourceRoot, snapshot)) return { state: "superseded" };
    success = true;
    return { state: "prepared", workspace, directory, revision, inputDigest: snapshot.webDigest, sourceDigest: snapshot.digest };
  } catch (error) {
    if (error?.code === "RABI_WEB_BUILD_RETIREMENT_UNCONFIRMED") {
      retirementUnconfirmed = true;
      const retry = error.retryCleanup;
      let recovery;
      error.workspace = workspace;
      error.retryCleanup = () => {
        if (recovery) return recovery;
        const attempt = (async () => { await retry(); await removeIsolatedWebWorkspace(workRoot, workspace); })();
        recovery = attempt;
        void attempt.then(() => {}, () => { if (recovery === attempt) recovery = undefined; });
        return attempt;
      };
    }
    throw error;
  } finally {
    if (!success && !retirementUnconfirmed) await removeIsolatedWebWorkspace(workRoot, workspace);
  }
}

export async function removeIsolatedWebWorkspace(workRoot, workspace) {
  const root = await fs.realpath(workRoot);
  const target = await fs.realpath(workspace);
  if (path.dirname(target) !== root || !path.basename(target).startsWith("web-build-")) throw new Error("Refusing to remove a path outside the isolated build owner.");
  const dependencyLink = path.join(target, "package/node_modules");
  const dependency = await fs.lstat(dependencyLink).catch(error => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (dependency?.isSymbolicLink()) await fs.unlink(dependencyLink);
  await fs.rm(target, { recursive: true, force: true });
}
