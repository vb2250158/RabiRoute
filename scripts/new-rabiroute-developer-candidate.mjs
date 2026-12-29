import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { assertDeveloperLocksCompatible } from "./lib/developer-lock-compatibility.mjs";
import { isPluginRuntimeInput } from "../plugins/contracts/plugin-sdk/public-source.mjs";

import { writeManifest } from "./create-windows-release-manifest.mjs";

const sharedRuntimeFiles = Object.freeze([
  "packages/rabi-knowledge-contract/schema.mjs",
  "packages/rabi-knowledge-contract/tools.mjs",
  "packages/rabi-knowledge-contract/receipt.mjs",
  "packages/rabi-api-contract/request.mjs",
  "packages/assistant-runtime/src/visual-canvas.js",
  "packages/rabilink-agent-contract/profile.mjs",
  "packages/rabilink-agent-contract/state.mjs",
  "packages/rabilink-agent-contract/persona.mjs",
  "apps/rabi-mcp/knowledge-mcp.mjs",
  "apps/rabi-mcp/package.json",
  "apps/rabi-mcp/lib/operation-tools.mjs",
  "apps/rabi-mcp/lib/api-tools.mjs",
  "apps/rabi-mcp/lib/manager-client.mjs",
  "apps/rabi-mcp/lib/host-endpoint.mjs",
  "apps/rabi-mcp/lib/manager-discovery.mjs",
  "apps/rabi-mcp/lib/endpoint-session.mjs",
  "apps/rabi-mcp/lib/knowledge-mcp-server.mjs",
  "apps/rabi-mcp/lib/computer-handoff.mjs",
  "apps/rabi-mcp/lib/knowledge-http-server.mjs",
  "apps/rabi-mcp/lib/knowledge-tools.mjs",
  "apps/rabi-mcp/lib/knowledge-receipt.mjs"
]);
const relayManifestPath = 'scripts/rabilink-relay-runtime-files.json';
const relayRuntimePathRules = JSON.parse(fs.readFileSync(new URL('./lib/rabilink-relay-runtime-paths.json', import.meta.url), 'utf8'));
const relayRuntimePath = new RegExp(relayRuntimePathRules.runtime, 'i');
const retiredRelayFiles = Object.freeze(['scripts/rabilink-knowledge-grant.mjs', 'scripts/rabilink-knowledge-grant-ui.mjs']);
const windowsSetupFiles = [
  'scripts/Install-RabiRouteReleaseTransaction.ps1',
  'scripts/windows-release-components.json',
  'scripts/windows-release-component-selection.ps1',
  'scripts/Uninstall-RabiRouteReleaseTransaction.ps1',
  'scripts/Stop-RabiRouteHostFenced.ps1',
  'scripts/Stop-LegacyRabiRouteRuntime.ps1',
  'scripts/Migrate-LegacyWearableHealthTask.ps1',
  'scripts/Configure-WindowsAutostart.ps1',
];

// Keep the installer transaction and its helpers on one build. A runtime-only
// input can omit the developer tools and regression fixtures.
const developerToolingFiles = [
  'scripts/build-windows-release.ps1',
  'scripts/create-windows-release-manifest.mjs',
  'scripts/create-windows-release-manifest.test.mjs',
  'scripts/build-packaged-web-release.mjs',
  'scripts/build-packaged-web-release.test.mjs',
  'scripts/audit-rabi-mobile-endpoint.mjs',
  'scripts/bump-plugin-version.mjs',
  'scripts/developer-channel.test.mjs',
  'scripts/windows-desktop-contract.test.mjs',
  'scripts/windows-release-transaction.test.mjs',
  'scripts/audit-rabi-mobile-endpoint.test.mjs',
  'scripts/plugin-source-release.test.mjs',
  'scripts/rabilink-relay-outbox-retention.test.mjs',
  'scripts/runtime-package-closure.test.mjs',
  'scripts/rabilink-relay-agent-workspaces.test.mjs',
  'scripts/source-patch-fences.test.mjs',
];

const sourcePatchPreflight = "scripts/check-source-patch-upgrade.mjs";
const sourcePatchInputs = [sourcePatchPreflight, "dist/manager/sourcePatchService.js", "dist/source-patches/catalog.json"];

const developerMaintenanceFiles = Object.freeze([
  ...windowsSetupFiles,
  'scripts/connect-chatgpt-plan.mjs', 'packages/desktop-voice-service/src/windows-secrets.mjs', 'scripts/update-lan-agent-nodes.mjs', 'scripts/restore-lan-agent-nodes.mjs', 'scripts/deploy-rabilink-relay-windows.ps1', 'scripts/automatic-update-worker.mjs',
  'scripts/new-rabiroute-developer-candidate.mjs',
  'scripts/lib/rabilink-relay-runtime-paths.ps1',
  'scripts/lib/rabilink-relay-runtime-paths.json',
  'scripts/Invoke-RabiRouteDeveloperApply.ps1',
  'scripts/Publish-RabiRouteDeveloperCandidate.ps1',
  'scripts/windows/home-assistant/Install-HomeAssistantOs.ps1',
  'scripts/windows/home-assistant/HomeAssistantOsAuthorization.ps1'
]);

function readRelayRuntimeFiles(root) {
  const files = JSON.parse(fs.readFileSync(requireFile(root, relayManifestPath), 'utf8'));
  if (!Array.isArray(files) || !files.length || new Set(files).size !== files.length
    || !files.includes('scripts/rabilink-relay-server.mjs')
    || files.some(relative => typeof relative !== 'string'
      || !relayRuntimePath.test(relative))) {
    throw new Error('Invalid Relay runtime manifest.');
  }
  for (const relative of files) requireFile(root, relative);
  return files;
}

function requireFile(root, relativePath) {
  const target = path.join(root, ...relativePath.split("/"));
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Developer candidate input is missing: ${relativePath}`);
  }
  return target;
}

function replaceDirectory(source, destination, filter) {
  if (!fs.statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Developer candidate input directory is missing: ${source}`);
  }
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true, dereference: false, errorOnExist: false, filter });
}

// Match the public source selection of the Windows installer. Never traverse
// untracked plugin directories or inherit a deleted module from the base.
function pluginSourceList(buildRoot, manifestPath) {
  let files;
  if (manifestPath) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""));
    if (manifest.version !== 1 || !Array.isArray(manifest.files)) throw new Error("Invalid tracked source manifest.");
    files = manifest.files.filter(entry => entry.path.startsWith("src/plugins/"));
  } else if (fs.existsSync(path.join(buildRoot, ".git"))) {
    const names = execFileSync("git", ["-C", buildRoot, "ls-files", "-z", "--", "src/plugins/"], { encoding: "utf8", windowsHide: true });
    files = names.split("\0").filter(Boolean).map(name => ({ path: name }));
  } else {
    // A compiled-only overlay has no repository ownership of plugin sources.
    return;
  }
  const seen = new Set();
  const entries = files.filter(({ path: name, sha256 }) => {
    const key = name.toLowerCase();
    if (!name.startsWith("src/plugins/") || name.split("/").length < 4 || /[\\:\x00-\x1f\x7f]/.test(name)
      || name.split("/").some(p => !p || /[. ]$/.test(p)) || seen.has(key)
      || (manifestPath && !/^[a-f0-9]{64}$/i.test(sha256))) throw new Error("Invalid or duplicate tracked plugin source.");
    seen.add(key);
    return isPluginRuntimeInput(name) && !/(^|\/)(?:\.env[^/]*|data|logs|recordings|transcripts)(?:\/|$)/i.test(name);
  });
  if (!entries.length) throw new Error("Empty tracked plugin source list.");
  return entries;
}

function copyPluginInputs(buildRoot, stagingRoot, entries) {
  const checked = new Set();
  if (fs.lstatSync(buildRoot).isSymbolicLink()) throw new Error("Linked plugin source root.");
  for (const { path: name, sha256 } of entries) {
    let source = buildRoot;
    for (const segment of name.split("/")) {
      source = path.join(source, segment);
      if (checked.has(source)) continue;
      if (fs.lstatSync(source).isSymbolicLink()) throw new Error("Linked plugin source: " + name);
      checked.add(source);
    }
    const bytes = fs.readFileSync(source);
    if (sha256 && createHash("sha256").update(bytes).digest("hex") !== sha256.toLowerCase()) {
      throw new Error("Tracked plugin source hash mismatch: " + name);
    }
    const target = path.join(stagingRoot, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: "wx" });
  }
}

function assertWebPluginEntries(root, resourceOwnerRoot = root) {
  let readResources;
  const profile = JSON.parse(fs.readFileSync(requireFile(root, "dist/plugins/profiles/desktop.json"), "utf8"));
  if (!Array.isArray(profile.instances) || !profile.instances.some(instance => instance.enabled !== false)) {
    throw new Error("Developer candidate plugin profile has no enabled instances.");
  }
  for (const instance of profile.instances) {
    if (instance.enabled === false) continue;
    if (typeof instance.package !== "string" || !/^[a-zA-Z0-9._-]+$/.test(instance.package)
      || typeof instance.version !== "string" || !/^[a-zA-Z0-9._+-]+$/.test(instance.version)) {
      throw new Error("Developer candidate plugin profile has an invalid package identity.");
    }
    const relativeRoot = `dist/plugins/packages/${encodeURIComponent(instance.package)}/${instance.version}`;
    const manifest = JSON.parse(fs.readFileSync(requireFile(root, `${relativeRoot}/rabi.plugin.json`), "utf8"));
    if (manifest.id !== instance.package || manifest.version !== instance.version) {
      throw new Error(`Developer candidate plugin identity mismatch: ${instance.package}`);
    }
    for (const entry of Object.values(manifest.entries ?? {})) {
      const module = entry.module?.replace(/^\.\//, "");
      if (typeof module !== "string" || module.includes("\\") || module.startsWith("/")
        || /^[a-z]:/i.test(module) || module.split("/").some(part => !part || part === "." || part === "..")) {
        throw new Error(`Developer candidate plugin entry is invalid: ${instance.package}`);
      }
      requireFile(root, `${relativeRoot}/${module}`);
    }
  }
  const packages = path.join(root, "dist/plugins/packages");
  for (const item of fs.readdirSync(packages, { recursive: true, withFileTypes: true })) {
    if (!item.isFile() || item.name !== "rabi.plugin.json") continue;
    const manifestPath = path.join(item.parentPath, item.name);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const entry = manifest.entries?.web?.module;
    if (!entry) continue;
    const entryPath = path.resolve(path.dirname(manifestPath), entry);
    const relative = path.relative(path.dirname(manifestPath), entryPath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`Invalid Web Bundle entry: ${manifest.id}`);
    if (!fs.statSync(entryPath, { throwIfNoEntry: false })?.isFile()) throw new Error(`Web Bundle entry is missing: ${manifest.id}`);
    if (fs.existsSync(path.join(path.dirname(manifestPath), "web/module.json"))) {
      // Keep the synchronous public producer API and reuse the matching compiled
      // resource owner. Legacy-only candidates need no additional compiled owner.
      readResources ??= createRequire(path.join(resourceOwnerRoot, "package.json"))(requireFile(resourceOwnerRoot, "dist/manager/webPluginModules.js")).readPackagedWebResources;
      if (typeof readResources !== "function") throw new Error("The built Web resource declaration owner is unavailable.");
      const resources = readResources(path.dirname(manifestPath), { id: manifest.id, version: manifest.version, entry });
      if (resources) {
        if (resources.issue) throw new Error(`Web package resources are invalid: ${manifest.id}: ${resources.issue}`);
        continue;
      }
    }
    const source = fs.readFileSync(entryPath, "utf8");
    const match = source.match(/^export \{ activate \} from "\/(assets\/[A-Za-z0-9._/-]+)";\s*$/);
    if (!match) throw new Error(`Web Bundle wrapper is not supported: ${manifest.id}`);
    if (match[1].split("/").some(segment => !segment || segment === "." || segment === "..")) throw new Error(`Invalid Web Bundle asset: ${manifest.id}`);
    requireFile(root, `ribiwebgui/dist/${match[1]}`);
  }
}

function createDeveloperCandidate(options) {
  const baseRoot = path.resolve(options.baseRoot);
  const buildRoot = path.resolve(options.buildRoot);
  const traySourceRoot = path.resolve(options.traySourceRoot);
  const hostCoreRoot = path.resolve(options.hostCoreRoot);
  const versionsRoot = path.resolve(options.versionsRoot);
  const packageVersion = String(options.packageVersion ?? "").trim();
  if (!packageVersion) throw new Error("Developer candidate packageVersion is required.");
  for (const root of [baseRoot, buildRoot, traySourceRoot, hostCoreRoot]) {
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Developer candidate root is missing: ${root}`);
    }
  }
  requireFile(baseRoot, "node.exe");
  requireFile(buildRoot, "dist/manager.js");
  requireFile(buildRoot, "ribiwebgui/dist/index.html");
  requireFile(traySourceRoot, "main.py");
  requireFile(buildRoot, "package.json");
  const baseLock = fs.readFileSync(requireFile(baseRoot, "package-lock.json"));
  const buildLock = fs.readFileSync(requireFile(buildRoot, "package-lock.json"));
  assertDeveloperLocksCompatible(baseLock.toString("utf8"), buildLock.toString("utf8"));
  requireFile(hostCoreRoot, "RabiRouteHost.Core.dll");
  for (const relative of sharedRuntimeFiles) requireFile(buildRoot, relative);
  requireFile(buildRoot, "packages/rabi-companion/presets.json");
  requireFile(buildRoot, "packages/rabi-companion/scene-rules.json");
  const relayRuntimeFiles = readRelayRuntimeFiles(buildRoot);
  for (const relative of developerMaintenanceFiles) requireFile(buildRoot, relative);
  // A legacy pair can predate source patches. Otherwise ship the preflight
  // together with the service it imports and the catalog it reads.
  const hasSourcePatches = sourcePatchInputs.some(name =>
    fs.existsSync(path.join(buildRoot, name)) || fs.existsSync(path.join(baseRoot, name)));
  if (hasSourcePatches) for (const name of sourcePatchInputs) requireFile(buildRoot, name);
  assertWebPluginEntries(buildRoot);
  const pluginSources = pluginSourceList(buildRoot, options.trackedManifest);
  const webArtifacts = ["web-release.json", "web-release-info.json", "web-release.zip"]
    .map(name => path.join(baseRoot, "ribiwebgui", name));
  // Legacy runtime-only inputs may predate both the catalog and the Web archive.
  const catalog = "dist/manager/webPatchCatalog.js";
  const rebuildWeb = fs.existsSync(path.join(buildRoot, catalog)) || webArtifacts.some(name => fs.existsSync(name));
  if (rebuildWeb) {
    requireFile(buildRoot, catalog);
    requireFile(buildRoot, "scripts/build-packaged-web-release.mjs");
  }

  fs.mkdirSync(versionsRoot, { recursive: true });
  const stagingRoot = path.join(versionsRoot, `.developer-staging-${randomUUID()}`);
  try {
    // Prune only the exact roots rebuilt below. Other siblings still belong to the base.
    const runtimeTrees = ["dist", "ribiwebgui/dist", "assets", "packages/rabi-companion"];
    const contextTrees = ["docs", "plugins", "skills", "source-patches"];
    const replaced = new Set([...runtimeTrees, ...contextTrees, "desktop-runtime"].map(name => path.join(baseRoot, name)));
    for (const artifact of webArtifacts) replaced.add(artifact);
    if (hasSourcePatches) replaced.add(path.join(baseRoot, sourcePatchPreflight));
    if (pluginSources) replaced.add(path.join(baseRoot, "src", "plugins"));
    const agentSource = path.join(buildRoot, "apps", "rabi-agent");
    const agent = fs.lstatSync(agentSource, { throwIfNoEntry: false });
    if (agent?.isSymbolicLink()) throw new Error("Linked Agent source root.");
    if (agent?.isDirectory()) replaced.add(path.join(baseRoot, "apps", "rabi-agent"));
    fs.cpSync(baseRoot, stagingRoot, { recursive: true, dereference: false, errorOnExist: true,
      filter: input => !replaced.has(input) });
    fs.rmSync(path.join(stagingRoot, "release-manifest.json"), { force: true });
    for (const name of ["package.json", "package-lock.json"]) {
      fs.copyFileSync(path.join(buildRoot, name), path.join(stagingRoot, name));
    }
    for (const name of runtimeTrees) {
      const source = path.join(buildRoot, name);
      replaceDirectory(source, path.join(stagingRoot, name), name === "dist"
        ? input => input !== path.join(source, "web-patches") : undefined);
    }
    // Keep the embedded MCP server, card, package metadata and shared contracts on one build.
    for (const relative of sharedRuntimeFiles) {
      const destination = path.join(stagingRoot, ...relative.split("/"));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(requireFile(buildRoot, relative), destination);
    }
    const speechRelative = "src/plugins/rabi-speech";
    if (pluginSources) {
      copyPluginInputs(buildRoot, stagingRoot, pluginSources);
      const native = path.join(speechRelative, "runtime", "RabiSpeech.exe");
      if (fs.existsSync(path.join(baseRoot, native))) {
        fs.mkdirSync(path.join(stagingRoot, path.dirname(native)), { recursive: true });
        fs.copyFileSync(path.join(baseRoot, native), path.join(stagingRoot, native), fs.constants.COPYFILE_EXCL);
      }
    }
    if (fs.existsSync(path.join(baseRoot, speechRelative, "rabispeech"))) {
      const baseRequirements = fs.readFileSync(requireFile(baseRoot, `${speechRelative}/requirements.txt`));
      const nextRequirements = fs.readFileSync(requireFile(buildRoot, `${speechRelative}/requirements.txt`));
      if (baseRequirements.toString("utf8").replace(/\r\n/g,"\n") !== nextRequirements.toString("utf8").replace(/\r\n/g,"\n")) throw new Error("Speech dependency changes require a full release");
      if (!pluginSources) {
        replaceDirectory(path.join(buildRoot, speechRelative, "rabispeech"), path.join(stagingRoot, speechRelative, "rabispeech"),
          source => path.basename(source) !== "__pycache__" && !source.endsWith(".pyc"));
        replaceDirectory(path.join(buildRoot, speechRelative, "scripts"), path.join(stagingRoot, speechRelative, "scripts"));
      }
      requireFile(stagingRoot, speechRelative + "/requirements.txt");
      requireFile(stagingRoot, speechRelative + "/rabispeech/all_day_capture.py");
    }
    if (agent?.isDirectory()) {
      const agentTarget = path.join(stagingRoot, "apps", "rabi-agent");
      fs.rmSync(agentTarget, { recursive: true, force: true });
      fs.mkdirSync(agentTarget, { recursive: true });
      for (const filename of ["package.json", "rabi-agent.mjs", "README.md", "README_en.md"]) {
        fs.copyFileSync(requireFile(agentSource, filename), path.join(agentTarget, filename));
      }
      // Older build snapshots predate these signed Agent files. Use only the current build's copies.
      for (const filename of ["package-lock.json", "rabi-cli.mjs", "recover-release.mjs"]) {
        const source = path.join(agentSource, filename);
        const file = fs.lstatSync(source, { throwIfNoEntry: false });
        if (!file) continue;
        if (!file.isFile()) throw new Error(`Invalid Agent release input: ${filename}`);
        fs.copyFileSync(source, path.join(agentTarget, filename));
      }
      for (const directory of ["lib", "runtime", "dist", "terminal", "desktop"]) {
        replaceDirectory(path.join(agentSource, directory), path.join(agentTarget, directory));
      }
    }
    // Runtime context links and plugin entrypoints must match the new Manager build.
    for (const name of contextTrees) {
      replaceDirectory(path.join(buildRoot, name), path.join(stagingRoot, name));
    }
    for (const name of ["README.md", "README_zh.md", "INSTALL.md", "INSTALL_en.md", "版本更新日志.md", "版本更新日志_en.md"]) {
      fs.copyFileSync(requireFile(buildRoot, name), path.join(stagingRoot, name));
    }
    // Runtime launchers must match this build; keep unrelated maintenance scripts intact.
    const suppliedTools = developerToolingFiles.filter(relative =>
      fs.existsSync(path.join(buildRoot, relative)));
    if (hasSourcePatches) suppliedTools.push(sourcePatchPreflight);
    for (const relative of [...relayRuntimeFiles, relayManifestPath, ...developerMaintenanceFiles, ...suppliedTools]) {
      const destination = path.join(stagingRoot, ...relative.split('/'));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(requireFile(buildRoot, relative), destination);
    }
    for (const relative of retiredRelayFiles) fs.rmSync(path.join(stagingRoot, ...relative.split('/')), { force: true });
    // An installed tray can regenerate bytecode after launch. Keep its writable
    // cache out of the sealed release, as the clean desktop runtime builder does.
    replaceDirectory(traySourceRoot, path.join(stagingRoot, "desktop-runtime"),
      source => path.basename(source) !== "__pycache__");
    for (const name of ["RabiRouteHost.Core.dll", "RabiRouteHost.Core.deps.json"]) {
      const source = path.join(hostCoreRoot, name);
      if (fs.statSync(source, { throwIfNoEntry: false })?.isFile()) {
        fs.copyFileSync(source, path.join(stagingRoot, name));
      }
    }
    // Validate the copied snapshot, not the mutable source tree, before sealing it.
    assertWebPluginEntries(stagingRoot, buildRoot);
    if (rebuildWeb) {
      execFileSync(process.execPath, [
        path.join(buildRoot, "scripts/build-packaged-web-release.mjs"), "--package-root", stagingRoot, "--archive",
      ], { cwd: buildRoot, windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
      for (const name of webArtifacts) requireFile(stagingRoot, "ribiwebgui/" + path.basename(name));
    }
    const manifest = writeManifest(stagingRoot, packageVersion);
    const packageRoot = path.join(versionsRoot, manifest.releaseId);
    if (fs.existsSync(packageRoot)) {
      const existing = JSON.parse(fs.readFileSync(path.join(packageRoot, "release-manifest.json"), "utf8"));
      if (existing.payloadSha256 !== manifest.payloadSha256) {
        throw new Error(`Developer releaseId collision: ${manifest.releaseId}`);
      }
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    } else {
      fs.renameSync(stagingRoot, packageRoot);
    }
    return Object.freeze({
      packageRoot,
      releaseId: manifest.releaseId,
      payloadSha256: manifest.payloadSha256,
      manifest
    });
  } catch (error) {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name?.startsWith("--") || value === undefined) throw new Error(`Invalid argument: ${name ?? ""}`);
    values.set(name, value);
  }
  const required = ["--base", "--build", "--tray", "--host-core", "--versions", "--version"];
  for (const name of required) if (!values.get(name)) throw new Error(`Missing argument: ${name}`);
  return {
    baseRoot: values.get("--base"),
    buildRoot: values.get("--build"),
    trackedManifest: values.get("--tracked-manifest"),
    traySourceRoot: values.get("--tray"),
    hostCoreRoot: values.get("--host-core"),
    versionsRoot: values.get("--versions"),
    packageVersion: values.get("--version")
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = createDeveloperCandidate(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify({
      packageRoot: result.packageRoot,
      releaseId: result.releaseId,
      payloadSha256: result.payloadSha256
    })}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

export { createDeveloperCandidate };
