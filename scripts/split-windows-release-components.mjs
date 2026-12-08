#!/usr/bin/env node
// Splits a built Windows portable distribution into per-component archives so the
// installer can ship a small core payload and fetch optional modules on demand.
//
// Usage:
//   node scripts/split-windows-release-components.mjs --distribution <dir> --output <dir>
//
// The distribution directory is the unpacked portable layout
// (RabiRouteHost.exe + current.json + versions/<releaseId>/...). Every file of the
// distribution lands in exactly one component archive; the split fails closed when
// the component rules leave a file unassigned or assign it twice.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import yazl from "yazl";

const MANIFEST_FILE = "release-manifest.json";
const COMPONENTS_FILE = "components.json";
const COMPUTER_ASSEMBLY_RULE = "apps/rabi-agent/dist/native/computer-*.dll";
const COMPUTER_ASSEMBLY_PATH = /^apps\/rabi-agent\/dist\/native\/computer-[a-f0-9]{64}\.dll$/i;

// Directory rules end in a slash. File rules match an exact path.
// `core` is the fallback and must never be shadowed.
//
// `distributionPrefixes` match paths inside the portable distribution
// (`versions/<releaseId>/...`). `manifestPrefixes` are the same locations
// relative to the release directory, which is what `release-manifest.json` and
// the install transaction use to decide whether an uninstalled component may be
// absent.
// This same trusted, versioned definition is copied beside the transaction script.
const definition = JSON.parse(fs.readFileSync(new URL("./windows-release-components.json", import.meta.url), "utf8"));
if (definition.schemaVersion !== 1 || !Array.isArray(definition.components)) throw new Error("Unsupported component definition.");
const ids = new Set(), prefixes = [];
function matchesRule(relativePath, rule) {
  if (rule === COMPUTER_ASSEMBLY_RULE) return COMPUTER_ASSEMBLY_PATH.test(relativePath);
  return rule.endsWith("/") ? relativePath.startsWith(rule) : relativePath === rule;
}
for (const component of definition.components) {
  if (!/^[a-z][a-z0-9-]*$/.test(component.id) || ids.has(component.id) || typeof component.required !== "boolean" || !Array.isArray(component.manifestPrefixes)) throw new Error("Invalid component definition.");
  ids.add(component.id);
  for (const prefix of component.manifestPrefixes) {
    const syntax = typeof prefix === "string" && /^[A-Za-z0-9@._*-]+(?:\/[A-Za-z0-9@._*-]+)*\/?$/.test(prefix);
    if (!syntax || prefix.split("/").some(part => part === "." || part === "..") ||
        (prefix.includes("*") && prefix !== COMPUTER_ASSEMBLY_RULE &&
          !/^dist\/plugins\/packages\/[A-Za-z0-9._-]+\/\*\/[A-Za-z0-9@._/-]+$/.test(prefix))) {
      throw new Error("Invalid component prefix.");
    }
    const normalized = prefix.toLowerCase();
    for (const other of prefixes) {
      const broad = matchesRule(normalized, other.prefix) ? other.component
        : matchesRule(other.prefix, normalized) ? component : undefined;
      const narrow = broad === component ? other.component : component;
      if (broad && (normalized === other.prefix || narrow.required || (!broad.required && narrow.parent !== broad.id))) {
        throw new Error(`Overlapping component prefix: ${prefix}.`);
      }
    }
    prefixes.push({ prefix: normalized, component });
  }
}
const CORE = definition.components.find(component => component.id === "core");
if (!CORE || !CORE.required || CORE.manifestPrefixes.length !== 0) throw new Error("Invalid core component definition.");
const groups = new Map();
for (const group of definition.groups ?? []) {
  if (!/^[a-z][a-z0-9-]*$/.test(group.id) || ids.has(group.id) || groups.has(group.id)) throw new Error("Invalid component group.");
  groups.set(group.id, group);
}
const byId = new Map(definition.components.map(component => [component.id, component]));
function componentDependencies(component) {
  return [...(byId.has(component.parent) ? [component.parent] : []), ...(component.requires ?? [])];
}
function installerPath(component, parents = new Set()) {
  if (parents.has(component.id)) throw new Error(`Component parent cycle at ${component.id}.`);
  if (component.parent && !byId.has(component.parent) && !groups.has(component.parent)) throw new Error(`Unknown component parent: ${component.parent}.`);
  const parent = byId.get(component.parent) ?? groups.get(component.parent);
  const name = component.id.replaceAll("-", "_");
  return parent ? `${installerPath(parent, new Set([...parents, component.id]))}\\${name}` : name;
}
for (const component of definition.components) {
  if (component.required && component.parent) throw new Error(`Required component has a parent: ${component.id}.`);
  installerPath(component);
}
function dependenciesInOrder(component, visiting = new Set(), visited = new Set(), ordered = []) {
  if (visiting.has(component.id)) throw new Error(`Component dependency cycle at ${component.id}.`);
  if (visited.has(component.id)) return ordered;
  visiting.add(component.id);
  for (const id of componentDependencies(component)) {
    const dependency = byId.get(id);
    if (!dependency) throw new Error(`Unknown component dependency: ${id}.`);
    dependenciesInOrder(dependency, visiting, visited, ordered);
  }
  visiting.delete(component.id);
  visited.add(component.id);
  ordered.push(component);
  return ordered;
}
for (const component of definition.components) dependenciesInOrder(component);
const COMPONENT_RULES = definition.components.filter(component => component.id !== "core")
  .map(component => ({ ...component, distributionPrefixes: component.manifestPrefixes.map(prefix => `versions/*/${prefix}`) }));
CORE.distributionPrefixes = [];

function fail(message) {
  process.stderr.write(`[split-components] ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (!name.startsWith("--") || index + 1 >= argv.length) {
      throw new Error(`Invalid argument: ${name}`);
    }
    values.set(name, argv[index + 1]);
    index += 1;
  }
  const distribution = values.get("--distribution");
  const output = values.get("--output");
  if (!distribution || !output) {
    throw new Error("Usage: split-windows-release-components --distribution <dir> --output <dir>");
  }
  return { distribution: path.resolve(distribution), output: path.resolve(output) };
}

function toPosix(relativePath) {
  return relativePath.split(path.sep).join("/");
}

function listFiles(root) {
  const files = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (entry.isFile()) {
        files.push(toPosix(path.relative(root, absolute)));
      } else {
        throw new Error(`Distribution contains a non-regular entry: ${absolute}`);
      }
    }
  };
  walk(root);
  return files.sort();
}

function prefixToRegExp(prefix) {
  // `versions/*/desktop-runtime/` matches any release id.
  const parts = prefix
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const assemblySuffix = prefix.endsWith("/" + COMPUTER_ASSEMBLY_RULE) ? parts.pop() : undefined;
  const escaped = parts.join("[^/]+") + (assemblySuffix ? "[a-f0-9]{64}" + assemblySuffix : "");
  return new RegExp(`^${escaped}${prefix.endsWith("/") ? "" : "$"}`, "i");
}

const MATCHERS = COMPONENT_RULES.flatMap(component => component.distributionPrefixes.map(prefix => ({ component, prefix })))
  .sort((a, b) => b.prefix.length - a.prefix.length)
  .map(({ component, prefix }) => ({ component, pattern: prefixToRegExp(prefix) }));

function assignComponent(relativePath) {
  for (const entry of MATCHERS) {
    if (entry.pattern.test(relativePath)) {
      return entry.component.id;
    }
  }
  return CORE.id;
}

function writeInstallerIncludes(output, document) {
  const available = new Map(document.components.map(component => [component.id, component]));
  const entries = [], embedded = [], initialization = [];
  const inno = value => `"${String(value).replaceAll('"', '""')}"`;
  const pascal = value => `'${String(value).replaceAll("'", "''")}'`;
  const entriesPath = path.join(output, "installer-component-entries.iss");
  const filesPath = path.join(output, "installer-component-files.iss");
  const initializationPath = path.join(output, "installer-component-init.iss");
  const nodes = [...groups.values(), ...definition.components];
  function appendChildren(parent) {
    for (const node of nodes.filter(node => node.parent === parent)) {
      const component = available.get(node.id);
      const wizardPath = installerPath(node);
      const flags = [];
      if (component?.required) flags.push("fixed");
      if (byId.has(node.parent)) flags.push("dontinheritcheck");
      if (component && nodes.some(child => child.parent === node.id)) flags.push("checkablealone");
      if (component && !component.required) flags.push("disablenouninstallwarning");
      const description = component && !component.required
        ? `${component.title}（${Math.ceil(component.sizeBytes / 1048576)} MB）` : node.title;
      entries.push(`Name: ${inno(wizardPath)}; Description: ${inno(description)}`
        + (component?.required ? "; Types: base custom" : "") + (flags.length ? `; Flags: ${flags.join(" ")}` : ""));
      if (component?.required) {
        embedded.push(`Source: ${inno(path.join(output, component.archive))}; DestName: ${inno(component.archive)}; Flags: dontcopy`);
      }
      appendChildren(node.id);
    }
  }
  // Required archives first, then the visible groups and optional modules.
  nodes.sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required)));
  appendChildren(undefined);
  for (const component of new Set(definition.components.flatMap(item => dependenciesInOrder(item)))) {
    const artifact = available.get(component.id);
    const dependencies = componentDependencies(component).map(id => installerPath(byId.get(id))).join(",");
    const probe = component.manifestPrefixes.find(prefix => prefix.startsWith("dist/plugins/packages/")) ?? component.manifestPrefixes[0] ?? "";
    initialization.push(`  AddComponent(${[component.id, installerPath(component), component.title, artifact.archive, artifact.sha256, dependencies, probe.replaceAll("/", "\\").replace(/\\$/, "")].map(pascal).join(", ")}, ${component.required ? "True" : "False"});`);
  }
  function write(file, lines) { fs.writeFileSync(file, `\uFEFF${lines.join("\r\n")}\r\n`, "utf8"); }
  write(entriesPath, entries);
  write(filesPath, embedded);
  write(initializationPath, initialization);
  write(path.join(output, "installer-components.iss"), [
    `#define ReleaseTag ${inno(`v${document.packageVersion}`)}`,
    `#define ComponentEntries ${inno(entriesPath)}`,
    `#define ComponentFiles ${inno(filesPath)}`,
    `#define ComponentInitialization ${inno(initializationPath)}`,
  ]);
}

function sha256File(absolutePath) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(absolutePath));
  return hash.digest("hex");
}

async function writeArchive({ distribution, output, archiveName, files, baseDirectory }) {
  const archivePath = path.join(output, archiveName);
  await fs.promises.rm(archivePath, { force: true });
  const zip = new yazl.ZipFile();
  for (const relativePath of files) {
    zip.addFile(path.join(distribution, relativePath), relativePath, { mtime: baseDirectory });
  }
  await new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(archivePath);
    zip.outputStream.pipe(stream);
    zip.outputStream.on("error", reject);
    stream.on("error", reject);
    stream.on("close", resolve);
    zip.end();
  });
  return archivePath;
}

async function main() {
  const { distribution, output } = parseArgs(process.argv.slice(2));

  const versionsRoot = path.join(distribution, "versions");
  if (!fs.existsSync(versionsRoot)) {
    fail(`Distribution has no versions directory: ${versionsRoot}`);
  }
  const releaseDirectories = fs
    .readdirSync(versionsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory());
  if (releaseDirectories.length !== 1) {
    fail(`Expected exactly one release directory, found ${releaseDirectories.length}.`);
  }
  const releaseId = releaseDirectories[0].name;
  const versionManifestPath = path.join(versionsRoot, releaseId, MANIFEST_FILE);
  if (!fs.existsSync(versionManifestPath)) {
    fail(`Release manifest is missing: ${versionManifestPath}`);
  }
  const versionManifest = JSON.parse(fs.readFileSync(versionManifestPath, "utf8"));

  const distributionFiles = listFiles(distribution).filter(
    (relativePath) => relativePath !== COMPONENTS_FILE,
  );
  const buckets = new Map([[CORE.id, []], ...COMPONENT_RULES.map((rule) => [rule.id, []])]);
  for (const relativePath of distributionFiles) {
    buckets.get(assignComponent(relativePath)).push(relativePath);
  }

  const assigned = [...buckets.values()].reduce((total, files) => total + files.length, 0);
  if (assigned !== distributionFiles.length) {
    fail(`Component split lost files: assigned ${assigned} of ${distributionFiles.length}.`);
  }

  // The install transaction must know which components were skipped before the
  // optional archives are extracted, so the core archive carries a metadata-only
  // component map. Archive names and hashes are added only to the copy written
  // under the output directory, because they do not exist until packing finishes.
  const componentState = {
    schemaVersion: 1,
    releaseId,
    packageVersion: versionManifest.packageVersion,
    components: [CORE, ...COMPONENT_RULES].map((component) => ({
      id: component.id,
      required: component.required,
      manifestPrefixes: component.manifestPrefixes,
    })),
  };
  fs.writeFileSync(
    path.join(distribution, COMPONENTS_FILE),
    `${JSON.stringify(componentState, null, 2)}\n`,
    "utf8",
  );
  buckets.get(CORE.id).push(COMPONENTS_FILE);

  fs.mkdirSync(output, { recursive: true });
  const mtime = new Date("2020-01-01T00:00:00Z");
  const components = [];
  for (const component of [CORE, ...COMPONENT_RULES]) {
    const files = buckets.get(component.id);
    if (files.length === 0) {
      fail(`Component ${component.id} resolved to zero files; the rules are stale.`);
    }
    const archiveName = `component-${component.id}.zip`;
    const archivePath = await writeArchive({
      distribution,
      output,
      archiveName,
      files,
      baseDirectory: mtime,
    });
    const size = fs.statSync(archivePath).size;
    components.push({
      id: component.id,
      title: component.title,
      description: component.description,
      required: component.required,
      default: component.default,
      manifestPrefixes: component.manifestPrefixes,
      archive: archiveName,
      sha256: sha256File(archivePath),
      sizeBytes: size,
      fileCount: files.length,
    });
    process.stdout.write(
      `[split-components] ${component.id.padEnd(12)} ${files.length
        .toString()
        .padStart(6)} files ${(size / 1048576).toFixed(1).padStart(7)} MB\n`,
    );
  }

  const document = {
    schemaVersion: 1,
    releaseId,
    packageVersion: versionManifest.packageVersion,
    payloadSha256: versionManifest.payloadSha256,
    components,
  };
  const documentPath = path.join(output, COMPONENTS_FILE);
  fs.writeFileSync(documentPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  writeInstallerIncludes(output, document);
  process.stdout.write(`[split-components] wrote ${documentPath}\n`);
  process.stdout.write(`${JSON.stringify(document)}\n`);
}

main().catch((error) => {
  fail(error instanceof Error ? error.stack ?? error.message : String(error));
});
