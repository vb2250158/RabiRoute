import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const dshOwner = "io.rabiroute.agent.dsh";
const dshSource = `src/plugins/${dshOwner}/apps/rabi-agent/lib/dsh.mjs`;
const dshArtifact = `lib/plugin-owners/${dshOwner}/dsh.mjs`;
const canvasSource = "packages/assistant-runtime/src/visual-canvas.js";
const canvasArtifact = "lib/shared/visual-canvas.mjs";
const sourceImports = new Map([
  ["rabi-agent.mjs", { specifier: `../../${dshSource}`, sourcePath: dshSource, artifactPath: dshArtifact }],
  ["lib/instance-agents.mjs", { specifier: `../../../${dshSource}`, sourcePath: dshSource, artifactPath: dshArtifact }],
  ["lib/computer-visual-canvas.mjs", { specifier: `../../../${canvasSource}`, sourcePath: canvasSource, artifactPath: canvasArtifact }]
]);

// Publisher-only projection. Materialized releases retain their original bytes
// and never load the source parser or look outside their package.
function projectSourceImports(root, relative, bytes, pluginSourceRoot) {
  if (!pluginSourceRoot) return { bytes, projected: false };
  const projection = sourceImports.get(relative);
  if (!projection) return { bytes, projected: false };
  const { specifier, sourcePath, artifactPath } = projection;
  const text = bytes.toString("utf8");
  if (!text.includes(specifier)) return { bytes, projected: false };
  const ts = require("typescript");
  const source = ts.createSourceFile(relative, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits = [];
  for (const statement of source.statements) {
    if ((!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement))
      || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== specifier) continue;
    const importer = fs.realpathSync.native(path.join(root, relative));
    const actualSource = fs.realpathSync.native(path.resolve(path.dirname(importer), specifier));
    const selectedSource = fs.realpathSync.native(path.resolve(pluginSourceRoot, sourcePath));
    if (actualSource !== selectedSource)
      throw new Error("Plugin source root does not match the Agent source import: " + relative);
    let target = path.posix.relative(path.posix.dirname(relative), artifactPath);
    if (!target.startsWith(".")) target = "./" + target;
    edits.push({ start: statement.moduleSpecifier.getStart(source), end: statement.moduleSpecifier.end, text: JSON.stringify(target) });
  }
  let projected = text;
  for (const edit of edits.reverse()) projected = projected.slice(0, edit.start) + edit.text + projected.slice(edit.end);
  return { bytes: edits.length ? Buffer.from(projected) : bytes, projected: edits.length > 0 };
}

function projectedArtifacts(root, pluginSourceRoot) {
  const artifacts = new Map();
  if (!pluginSourceRoot) return artifacts;
  for (const [relative, { sourcePath, artifactPath }] of sourceImports) {
    const file = path.join(root, relative);
    if (fs.existsSync(file) && projectSourceImports(root, relative, fs.readFileSync(file), pluginSourceRoot).projected)
      artifacts.set(artifactPath, sourcePath);
  }
  return artifacts;
}

export function readReleaseAsset(root, relative, { pluginSourceRoot } = {}) {
  relative = normalizeReleaseAssetPath(relative);
  if (pluginSourceRoot && (relative === dshArtifact || relative === canvasArtifact)) {
    const source = projectedArtifacts(root, pluginSourceRoot).get(relative);
    if (source) return fs.readFileSync(path.resolve(pluginSourceRoot, source));
  }
  const bytes = fs.readFileSync(path.join(root, ...relative.split("/")));
  return projectSourceImports(root, relative, bytes, pluginSourceRoot).bytes;
}

export function normalizeReleaseAssetPath(value) {
  const normalized = value.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.split("/").some(part => !part || part === "." || part === ".."))
    throw new Error(`Invalid LAN Agent release asset path: ${value}`);
  return normalized;
}

/** Read the official native builder's finite runtime closure once per inventory. */
function computerTrackingAssets(root) {
  const relative = "dist/native/computer-tracking-assets.json";
  const file = path.join(root, relative);
  if (!fs.existsSync(file)) return new Set();
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  const specPath = "desktop/tracking/asset-spec.json";
  const specBytes = fs.readFileSync(path.join(root,specPath));
  const spec = JSON.parse(specBytes.toString("utf8"));
  if (manifest.schemaVersion !== 1 || manifest.architecture !== "win-x64" || spec.schemaVersion !== 1 || spec.architecture !== manifest.architecture
    || !Array.isArray(manifest.files) || !Array.isArray(manifest.inputs)) throw new Error("Invalid computer tracking asset manifest.");
  const expectedFiles=[...spec.managedFiles,...spec.nativeFiles.map(file=>file.path),...spec.notices.map(file=>file.path)];
  for (const [actual,expected] of [[manifest.files.map(file=>file.path),expectedFiles],[manifest.inputs.map(file=>file.path),spec.inputs]]) {
    if (actual.length!==expected.length || new Set(actual).size!==expected.length || expected.some(name=>!actual.includes(name))) throw new Error("Computer tracking asset closure is incomplete or duplicated.");
  }
  if (manifest.inputs.find(file=>file.path===specPath)?.sha256!==createHash("sha256").update(specBytes).digest("hex")) throw new Error("Computer tracking asset specification changed.");
  const assets = new Set([relative,specPath]);
  for (const item of manifest.files) {
    if (typeof item.path !== "string" || !/^[A-Za-z0-9_.-]+$/.test(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error("Invalid computer tracking asset.");
    const relative = "dist/native/" + item.path;
    const bytes = fs.readFileSync(path.join(root, relative));
    if (bytes.length !== item.size || createHash("sha256").update(bytes).digest("hex") !== item.sha256) throw new Error("Computer tracking runtime closure differs from its builder receipt.");
    assets.add(relative);
  }
  return assets;
}

function computerGamepadAssets(root) {
  const specPath = "desktop/gamepad/asset-spec.json";
  const file = path.join(root, specPath);
  if (!fs.existsSync(file)) return new Set();
  const spec = JSON.parse(fs.readFileSync(file, "utf8"));
  const directory = "dist/native/";
  if (!fs.existsSync(path.join(root, directory, "RabiAgent.Computer.exe"))) return new Set();
  const assets = new Set([specPath, directory + spec.notice, "desktop/gamepad/" + spec.notice]);
  for (const item of spec.files) {
    const relative = directory + item.name;
    const bytes = fs.readFileSync(path.join(root, relative));
    if (createHash("sha256").update(bytes).digest("hex") !== item.sha256) {
      throw new Error("Computer gamepad asset differs from the pinned dependency: " + item.name);
    }
    assets.add(relative);
  }
  return assets;
}

/** The signed source release and explicit Windows bundle share one asset inventory. */
export function collectReleaseAssetPaths(root, relative = "", options = {}) {
  const trackingAssets = options.trackingAssets ?? computerTrackingAssets(root);
  const gamepadAssets = options.gamepadAssets ?? computerGamepadAssets(root);
  const entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
  const assets = entries.flatMap(entry => {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (child === "node_modules" || child === "test" || child === "windows-runtime") return [];
      return collectReleaseAssetPaths(root, child, { ...options, trackingAssets, gamepadAssets });
    }
    if (!entry.isFile()) return [];
    // runtime/ is the native-runtime builder's public output closure, including
    // generated JS, JSON manifests and future package resources.
    if (trackingAssets.has(child) || gamepadAssets.has(child) || child.startsWith("runtime/") || entry.name === "package.json" || child === "package-lock.json" || entry.name.endsWith(".mjs")
      || ["desktop/tray.ps1", "desktop/start-windows.ps1", "desktop/rabi-agent.ico", "desktop/computer.ps1", "desktop/computer-native.cs", "desktop/computer-mac.swift", "terminal/host.ps1"].includes(child)
      || /^dist\/native\/(terminal|computer|tray)-[a-f0-9]{64}\.dll$/.test(child)
      || /^dist\/native\/RabiAgent\.(Terminal|Computer|Tray)\.exe$/.test(child)
      // The Windows launchers are package-relative. Portable packages omit them.
      || entry.name === "rabi-hook.exe" && /^dist\/agent-hooks\/plugins\/rabi-(codex|antigravity|workbuddy)-context\/scripts$/.test(relative)
        && entries.some(worker => worker.name === "windows-hook-worker.mjs" && worker.isFile())
      || child.startsWith("dist/agent-hooks/") && /\.(json|md)$/.test(entry.name)) return [normalizeReleaseAssetPath(child)];
    return [];
  });
  if (!relative) {
    for (const artifact of projectedArtifacts(root, options.pluginSourceRoot).keys()) {
      if (!assets.includes(artifact)) assets.push(artifact);
    }
  }
  return assets;
}
