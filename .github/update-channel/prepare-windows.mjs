// Windows signing runs on a separate machine. Read names in the ZIP, never
// through the runner's ANSI code page. Do not execute files from the release.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import yauzl from "yauzl";
import { buildCatalog, fileAsset } from "../../scripts/build-update-catalog.mjs";
import { checkReleaseAssets, selectChannel } from "../../scripts/publish-update-channel.mjs";
import { verifyCatalog } from "../../src/manager/updates/catalog.ts";
import { repository } from "../../src/manager/updates/contract.ts";

const execute = promisify(execFile);
const run = async (command, args, env = process.env) => (await execute(command, args, {
  env, windowsHide: true, timeout: 30 * 60 * 1000, maxBuffer: 24 * 1024 * 1024
})).stdout;
const hash = value => createHash("sha256").update(value).digest("hex");
const read = file => readFile(file, "utf8");
const gh = (...args) => run("gh", args);
const selected = /^(?:package\.json|node\.exe|scripts\/windows-release-components\.json|dist\/plugins\/.+)$/;

export async function readDistribution(zip, output, version) {
  await mkdir(output);
  const archive = await yauzl.openPromise(zip, { lazyEntries: true, strictFileNames: true });
  const files = new Map();
  try {
    for await (const entry of archive.eachEntry()) await writeEntry(entry);
  } finally { archive.close(); }

  async function writeEntry(entry) {
    const name = entry.fileName;
    if (name.endsWith("/")) return;
    const versioned = /^versions\/(\d+\.\d+\.\d+-[a-f0-9]{12})\/(.+)$/.exec(name);
    if (name !== "current.json" && (!versioned || (versioned[2] !== "release-manifest.json" && !selected.test(versioned[2])))) return;
    const segments = name.split("/");
    if (segments.some(s => !s || /[\x00-\x1f<>:"\\|?*]|[. ]$/.test(s) || /^(?:con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(s)) ||
        ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000 || files.has(name.toLowerCase())) {
      throw new Error("Unsafe or duplicate catalog input");
    }
    const file = path.join(output, ...segments);
    await mkdir(path.dirname(file), { recursive: true });
    const stream = await archive.openReadStreamPromise(entry);
    const digest = createHash("sha256");
    await pipeline(stream, async function* (chunks) {
      for await (const chunk of chunks) { digest.update(chunk); yield chunk; }
    }, createWriteStream(file, { flags: "wx" }));
    files.set(name.toLowerCase(), { name, size: entry.uncompressedSize, sha256: digest.digest("hex") });
  }

  const pointer = JSON.parse(await read(path.join(output, "current.json")));
  if (!/^\d+\.\d+\.\d+$/.test(version) || pointer.appId !== "io.rabiroute.windows" || !/^[a-f0-9]{64}$/.test(pointer.payloadSha256) ||
      pointer.releaseId !== version + "-" + pointer.payloadSha256.slice(0, 12) ||
      pointer.versionPath !== "versions/" + pointer.releaseId) throw new Error("Unexpected version pointer");
  const root = path.join(output, pointer.versionPath);
  const manifest = JSON.parse(await read(path.join(root, "release-manifest.json")));
  if (manifest.payloadSha256 !== pointer.payloadSha256 || manifest.releaseId !== pointer.releaseId ||
      manifest.packageVersion !== version) throw new Error("Unexpected release manifest");
  files.delete("current.json");
  files.delete((pointer.versionPath + "/release-manifest.json").toLowerCase());
  for (const item of manifest.files) {
    if (!selected.test(item.path)) continue;
    const name = pointer.versionPath + "/" + item.path;
    const actual = files.get(name.toLowerCase());
    if (!actual || actual.name !== name || actual.size !== item.size || actual.sha256 !== item.sha256) {
      throw new Error("Release manifest mismatch for " + name);
    }
    files.delete(name.toLowerCase());
  }
  if (files.size) throw new Error("Unlisted files in the selected release");
  return root;
}

async function download(tag, dir, names, optional = false) {
  let row;
  try { row = JSON.parse(await gh("api", `repos/${repository}/releases/tags/${tag}`)); }
  catch (error) {
    if (optional && /HTTP 404\b/.test(error.stderr ?? "")) return;
    throw error;
  }
  if (row.draft || row.tag_name !== tag || row.prerelease !== (tag === "updates-stable")) throw new Error("Unexpected release");
  const assets = new Map();
  for (const item of row.assets) {
    const url = `https://github.com/${repository}/releases/download/${tag}/${item.name}`;
    if (item.state !== "uploaded" || item.browser_download_url !== url || !/^sha256:[a-f0-9]{64}$/.test(item.digest) ||
        !Number.isSafeInteger(item.size) || item.size < 1 || assets.has(item.name)) throw new Error("Invalid release asset");
    assets.set(item.name, { url, sha256: item.digest.slice(7), bytes: item.size });
  }
  await gh("release", "download", tag, "--repo", repository, "--dir", dir, ...names.flatMap(name => ["--pattern", name]));
  for (const name of names) {
    const expected = assets.get(name);
    if (!expected) throw new Error("Missing release asset " + name);
    const actual = await fileAsset(path.join(dir, name), expected.url);
    if (expected.sha256 !== actual.sha256 || expected.bytes !== actual.bytes) throw new Error("Asset mismatch for " + name);
  }
  return assets;
}

async function prepare(dir, commit, tag) {
  if (process.env.RABIROUTE_UPDATE_SIGNING_KEY || !/^[a-f0-9]{40}$/.test(commit) || selectChannel(tag, []) !== "stable" ||
      (await run("git", ["rev-parse", "HEAD"])).trim() !== commit ||
      (await gh("api", `repos/${repository}/commits/${tag}`, "--jq", ".sha")).trim() !== commit) {
    throw new Error("Expected the tested Windows release checkout without signing credentials");
  }
  await mkdir(dir, { recursive: true });
  const version = tag.slice(1);
  const portable = `RabiRoute-${version}-windows-x64-portable.zip`;
  const assets = await download(tag, dir, ["SHA256SUMS.txt", portable]);
  checkReleaseAssets(assets, await read(path.join(dir, "SHA256SUMS.txt")), version);
  const distribution = path.join(dir, "distribution");
  const root = await readDistribution(path.join(dir, portable), distribution, version);
  const nodeVersion = (await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "(Get-Item -LiteralPath $env:RABI_NODE_BINARY).VersionInfo.FileVersion"], { RABI_NODE_BINARY: path.join(root, "node.exe"),
    SystemRoot: process.env.SystemRoot, PATH: process.env.PATH })).trim();

  const trees = await run("git", ["ls-tree", "-d", "-z", commit + ":src/plugins"]);
  const sourceTrees = new Map(trees.split("\0").filter(Boolean).map(row => {
    const [, tree, name] = /^040000 tree ([a-f0-9]{40})\t(.+)$/.exec(row) ?? [];
    if (!name) throw new Error("Unexpected plugin source tree");
    return [name, tree];
  }));
  const base = path.join(dir, "base");
  let previous;
  if (await download("updates-stable", base, ["catalog.json"], true)) {
    previous = await read(path.join(base, "catalog.json"));
    verifyCatalog(previous, "stable", { allowExpired: true });
  }
  const { catalog, files } = await buildCatalog({ channel: "stable", commit, distribution, assets, nodeVersion,
    previous, sourceTrees, packageRoot: process.cwd(), output: path.join(dir, "plugins") });
  await writeFile(path.join(dir, "payload.json"), JSON.stringify(catalog), { flag: "wx" });
  await writeFile(path.join(dir, "source.json"), JSON.stringify({ commit, channel: "stable", baseline: previous ? hash(previous) : null }), { flag: "wx" });
  console.log("Prepared", catalog.hosts.length, "hosts,", catalog.plugins.length, "packages,", files.length, "new archives");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepare(path.resolve(process.argv[2]), process.argv[3], process.argv[4]);
}
