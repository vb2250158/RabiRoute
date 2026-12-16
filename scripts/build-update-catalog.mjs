// Run with node --import tsx. Package the exact tested files from a Windows
// distribution. Never rebuild versioned packages while publishing a channel.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";
import { parsePluginManifest } from "../src/plugin-kernel/manifest.ts";
import { hashPluginPackage } from "../src/plugin-kernel/packageLoader.ts";
import { checkCatalog, verifyCatalog } from "../src/manager/updates/catalog.ts";
import { compare, parseCompatibility, repository, satisfies, testedOn, validId, versionPattern } from "../src/manager/updates/contract.ts";
import { describe, relations } from "../src/manager/updates/relations.ts";

const json = async file => JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
export async function fileAsset(file, url) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return { url, sha256: hash.digest("hex"), bytes: (await stat(file)).size };
}

async function archive(root, file) {
  const zip = new yazl.ZipFile();
  const paths = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (["node_modules", ".rabi-runtime", ".git"].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const relative = path.relative(root, full).split(path.sep).join("/");
      if (entry.isSymbolicLink() || /(^|\/)(?:\.env(?:\.|$)|\.\.?(?:\/|$))|[\\:]/.test(relative)) throw new Error("Invalid package entry " + relative);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) paths.push(relative);
      else throw new Error("Unsupported package entry " + relative);
    }
  }
  await visit(root);
  for (const rel of paths.sort()) zip.addFile(path.join(root, rel), rel, {
    mtime: new Date("2020-01-01T00:00:00Z"), forceDosTimestamp: true, mode: 0o100644
  });
  const complete = pipeline(zip.outputStream, createWriteStream(file, { flags: "wx" }));
  zip.on("error", error => zip.outputStream.destroy(error));
  zip.end();
  await complete;
}

export function releaseComponents(definition, assets) {
  const all = new Map([...(definition.groups ?? []), ...definition.components].map(c => [c.id, c]));
  const ids = new Set(definition.components.map(c => c.id));
  function wizard(c, chain = []) {
    if (!c || chain.includes(c.id)) throw new Error("Invalid component graph");
    const name = c.id.replaceAll("-", "_");
    return c.parent ? wizard(all.get(c.parent), [...chain, c.id]) + "\\" + name : name;
  }
  return definition.components.map(c => {
    const asset = assets.get("component-" + c.id + ".zip");
    if (!asset) throw new Error("Unpublished component " + c.id);
    return { id: c.id, wizard: wizard(c), required: c.required,
      requires: [...(ids.has(c.parent) ? [c.parent] : []), ...(c.requires ?? [])], ...(!c.required && { asset }) };
  });
}

export async function buildCatalog({ channel, commit, distribution, output, assets, previous, seed, keys, now = Date.now(),
  packageRoot, only = [], source = process.cwd(), nodeVersion, hostCapabilities, sourceTrees }) {
  if (!/^[a-f0-9]{40}$/.test(commit) || !["stable", "main"].includes(channel)) throw new Error("Invalid update release target");
  const prior = previous ? verifyCatalog(previous, channel, { keys, now, allowExpired: true }) :
    channel === "main" && seed ? verifyCatalog(seed, "stable", { keys, now }) : undefined;
  const hosts = prior?.hosts ?? [], plugins = prior?.plugins ?? [];
  const pointer = distribution && await json(path.join(distribution, "current.json"));
  if (pointer && (pointer.appId !== "io.rabiroute.windows" || !/^\d+\.\d+\.\d+-[a-f0-9]{12}$/.test(pointer.releaseId) ||
    pointer.versionPath !== "versions/" + pointer.releaseId)) throw new Error("Invalid release pointer");
  const root = pointer ? path.join(distribution, pointer.versionPath) : packageRoot;
  const { version } = await json(path.join(root, "package.json"));
  if (!versionPattern.test(version)) throw new Error("Invalid host version");
  const profile = await json(path.join(root, "dist/plugins/profiles/desktop.json"));
  const definition = pointer && await json(path.join(root, "scripts/windows-release-components.json"));
  const bundled = [];
  const wanted = new Set(only);
  const tag = `updates-${channel}-${commit}`;
  const base = `https://github.com/${repository}/releases/download/${tag}/`;
  const files = [];
  const current = [];
  const seen = new Map();
  await mkdir(output, { recursive: true });
  for (const p of profile.instances) {
    if (!validId(p.id) || !validId(p.package) || !versionPattern.test(p.version)) throw new Error("Invalid plugin profile identity");
    const component = definition?.components.find(c => c.manifestPrefixes?.includes("dist/plugins/packages/" + p.package + "/"));
    const bundle = { instanceId: p.id, pluginId: p.package, version: p.version, enabled: p.enabled !== false,
      ...(component && { component: component.id }) };
    bundled.push(bundle);
    if (only.length && !wanted.has(p.package)) continue;
    const directory = path.join(root, "dist", "plugins", "packages", p.package, p.version);
    const manifest = parsePluginManifest(await json(path.join(directory, "rabi.plugin.json")));
    if (manifest.id !== p.package || manifest.version !== p.version) throw new Error("Profile mismatch for " + p.package);
    const file = path.join(source, "plugins", "updates", manifest.id, "update.json");
    const rulesFile = await json(file).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (!pointer && !rulesFile) throw new Error("A plugin-only release needs an explicit host range for " + manifest.id);
    const rules = parseCompatibility(rulesFile ?? testedOn(manifest, version), manifest);
    if (pointer && !satisfies(version, rules.host)) throw new Error("Plugin does not support the tested host " + manifest.id);
    if (!pointer && !hosts.some(h => satisfies(h.version, rules.host))) throw new Error("No published host supports " + manifest.id);
    current.push({ instanceId: p.id, enabled: p.enabled !== false, manifest, rules });
    const key = p.package + "@" + p.version;
    if (seen.has(key)) { bundle.revision = seen.get(key); continue; }
    const revision = await hashPluginPackage(directory);
    bundle.revision = revision;
    seen.set(key, revision);
    const sourceTree = sourceTrees?.get(p.package);
    const priorPackage = plugins.find(item => item.manifest.id === p.package && item.manifest.version === p.version);
    if (priorPackage) {
      // A new Windows release can carry a different, host-specific build of
      // unchanged sources (shared SDK or Web dependencies). Keep the original
      // standalone archive immutable. Only its actual bytes get testedHosts.
      const rebuild = pointer && sourceTree && priorPackage.sourceTree === sourceTree &&
        !hosts.some(h => h.version === version && !h.bundled.some(b =>
          b.pluginId === p.package && b.version === p.version && b.revision === revision));
      if ((priorPackage.revision !== revision && !rebuild) || JSON.stringify(priorPackage.manifest) !== JSON.stringify(manifest) ||
        (rulesFile ? JSON.stringify(priorPackage.rules) !== JSON.stringify(rules) || !!priorPackage.testedHosts : !priorPackage.testedHosts)) {
        throw new Error("Version already published with different bytes or dependency rules. Bump " + key);
      }
      if (!rulesFile && priorPackage.revision === revision && !priorPackage.testedHosts.includes(version)) priorPackage.testedHosts.push(version);
      continue;
    }
    const name = `${manifest.id}-${manifest.version}.zip`;
    const local = path.join(output, name);
    await archive(directory, local);
    const asset = await fileAsset(local, base + name);
    if (revision !== await hashPluginPackage(directory)) throw new Error("Package changed during signing " + key);
    const notes = await readFile(path.join(source, "plugins", "updates", manifest.id, "notes.md"), "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    plugins.push({ manifest, instanceId: p.id, revision, rules, commit, asset, ...(sourceTree && { sourceTree }),
      ...(!rulesFile && { testedHosts: [version] }), ...(notes && { notes: notes.trim().slice(0, 2048) }) });
    files.push(local);
  }
  for (const id of wanted) if (!current.some(p => p.manifest.id === id)) throw new Error("Missing requested plugin " + id);
  if (pointer) {
    if (only.length) throw new Error("A full release must include all bundled packages");
    const release = await json(path.join(root, "release-manifest.json"));
    const archives = releaseComponents(definition, assets);
    if (release.releaseId !== pointer.releaseId || release.payloadSha256 !== pointer.payloadSha256 || release.packageVersion !== version) {
      throw new Error("Release identity mismatch");
    }
    const components = Object.fromEntries(archives.map(a => [a.id, version]));
    if (!hostCapabilities) {
      const runtime = await json(path.join(root, "dist/plugins/update-runtime.json"));
      if (runtime.schemaVersion !== 1 || !runtime.capabilities.includes("host.manager.operations@1") ||
        (nodeVersion && runtime.nodeVersion !== nodeVersion)) throw new Error("Invalid packaged runtime capabilities");
      hostCapabilities = runtime.capabilities;
      nodeVersion = runtime.nodeVersion;
    }
    const installedBytes = release.files?.reduce((size, entry) => size + entry.size, 0);
    const host = { version, releaseId: pointer.releaseId, payloadSha256: pointer.payloadSha256, commit, bundled,
      ...(installedBytes !== undefined && { installedBytes }),
      asset: assets.get(`RabiRoute-${version}-windows-x64-setup.exe`), archives, capabilities: hostCapabilities,
      components: { ...components, node: nodeVersion, rabiroute: version } };
    for (const p of current.filter(item => item.enabled)) {
      const issue = relations(p, host, current).find(r => !r.optional && r.state !== "ready");
      if (issue) throw new Error(`${p.manifest.id} ${describe(issue)}`);
    }
    const priorHost = hosts.find(h => h.version === version);
    if (priorHost && JSON.stringify(priorHost) !== JSON.stringify(host)) throw new Error("This host version is immutable");
    if (!priorHost) hosts.push(host);
  } else if (!only.length) throw new Error("Select plugins explicitly for a plugin-only release");
  const catalog = checkCatalog({ schemaVersion: 1, repository, channel, platform: "win32-x64",
    sequence: Math.max(now, (prior?.sequence ?? 0) + 1), issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 29 * 86400000).toISOString(), hosts: hosts.sort((a,b) => compare(b.version,a.version)), plugins }, channel, now);
  return { catalog, tag, files };
}
