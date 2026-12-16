// Run with node --import tsx. Prepare is read-only on GitHub. Publish accepts
// only a locally re-verified Ed25519 envelope, never an arbitrary asset list.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildCatalog, fileAsset } from "./build-update-catalog.mjs";
import { verifyCatalog, channelUrl } from "../src/manager/updates/catalog.ts";
import { repository, validId, versionPattern } from "../src/manager/updates/contract.ts";
const execute = promisify(execFile);
const gh = async (...args) => (await execute("gh", args, { windowsHide: true, maxBuffer: 24 * 1024 * 1024, timeout: 30 * 60 * 1000 })).stdout;
const read = file => readFile(file, "utf8");
const sha = data => createHash("sha256").update(data).digest("hex");

async function release(tag, optional = false) {
  let row;
  try { row = JSON.parse(await gh("api", `repos/${repository}/releases/tags/${tag}`)); }
  catch (error) {
    if (optional && /HTTP 404\b/.test(error.stderr ?? "")) return;
    throw error;
  }
  // Package releases can span multiple pages. Verify every immutable archive,
  // including those after the first 100, before moving the channel pointer.
  if (tag.startsWith("updates-") && !["updates-main", "updates-stable"].includes(tag)) {
    const pages = JSON.parse(await gh("api", `repos/${repository}/releases/${row.id}/assets?per_page=100`,
      "--paginate", "--slurp"));
    if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw new Error("Incomplete package asset listing");
    row.assets = pages.flat();
  }
  return row;
}
async function tagCommit(tag) {
  return (await gh("api", `repos/${repository}/commits/${tag}`, "--jq", ".sha")).trim();
}
function assetsOf(row) {
  const assets = new Map();
  for (const item of row.assets) {
    const url = `https://github.com/${repository}/releases/download/${row.tag_name}/${item.name}`;
    if (item.state !== "uploaded" || item.browser_download_url !== url || !/^sha256:[a-f0-9]{64}$/.test(item.digest) ||
        !Number.isSafeInteger(item.size) || item.size < 1 || assets.has(item.name)) throw new Error("Invalid GitHub asset " + item.name);
    assets.set(item.name, { url, sha256: item.digest.slice(7), bytes: item.size });
  }
  return assets;
}
export function checkReleaseAssets(assets, checksums, version) {
  const names = new Set();
  for (const line of checksums.trimEnd().split(/\r?\n/)) {
    const [, digest, name] = /^([a-f0-9]{64})  ([A-Za-z0-9._-]+)$/.exec(line) ?? [];
    if (!name || names.has(name) || digest !== assets.get(name)?.sha256) throw new Error("Release checksum mismatch " + name);
    names.add(name);
  }
  for (const name of [...assets.keys()].filter(n => /^component-.*\.zip$/.test(n)).concat(
    `RabiRoute-${version}-windows-x64-portable.zip`, `RabiRoute-${version}-windows-x64-setup.exe`)) {
    if (!names.has(name)) throw new Error("Missing release checksum " + name);
  }
}
async function getAsset(row, name, dir) {
  const asset = assetsOf(row).get(name);
  if (!asset) throw new Error("Missing GitHub asset " + name);
  const file = path.join(dir, name);
  await mkdir(dir, { recursive: true });
  await gh("release", "download", row.tag_name, "--repo", repository, "--pattern", name, "--dir", dir);
  await checkFile(file, asset);
  return file;
}
async function checkFile(file, asset) {
  const local = await fileAsset(file, asset.url);
  if (local.sha256 !== asset.sha256 || local.bytes !== asset.bytes) throw new Error("Local and GitHub bytes differ for " + path.basename(file));
}
async function previous(channel, dir) {
  const row = await release("updates-" + channel, true);
  if (!row) return;
  if (!row.prerelease || row.draft) throw new Error("Reserved channel tag is in use");
  const raw = await read(await getAsset(row, "catalog.json", dir));
  verifyCatalog(raw, channel, { allowExpired: true });
  return raw;
}
export function selectChannel(tag, ids) {
  if (!ids.length && tag.startsWith("v") && versionPattern.test(tag.slice(1))) return "stable";
  if (ids.length && tag === "plugins-preview") return "main";
  if (ids.length && tag === "plugins-stable") return "stable";
  throw new Error("Choose one release tag or an explicit plugin channel with package IDs");
}
async function pluginSourceTrees(commit) {
  // Git tree identities are independent of the build machine's checkout EOL.
  // A host rebuild may replace shared tooling, never a plugin's own sources.
  const rows = await execute("git", ["ls-tree", "-d", "-z", commit + ":src/plugins"], { windowsHide: true, maxBuffer: 4194304 });
  const result = new Map();
  for (const row of rows.stdout.split("\0")) {
    const match = /^040000 tree ([a-f0-9]{40})\t([A-Za-z0-9._-]+)$/.exec(row);
    if (match) result.set(match[2], match[1]);
  }
  return result;
}
async function prepare(dir, commit, tag, ids) {
  const channel = selectChannel(tag, ids);
  if (!/^[a-f0-9]{40}$/.test(commit) || ids.some(id => !validId(id))) throw new Error("Invalid commit or plugin selection");
  const prior = await previous(channel, path.join(dir, "base"));
  const seed = channel === "main" && !prior ? await previous("stable", path.join(dir, "seed")) : undefined;
  let distribution, assets, nodeVersion;
  if (!ids.length) {
    const version = tag.slice(1);
    if (!tag.startsWith("v") || !versionPattern.test(version) || (await tagCommit(tag)) !== commit) throw new Error("Unexpected stable tag commit");
    const row = await release(tag);
    if (row.draft || row.prerelease || row.tag_name !== tag) throw new Error("Expected a published stable Windows release");
    assets = assetsOf(row);
    const sums = await getAsset(row, "SHA256SUMS.txt", dir);
    checkReleaseAssets(assets, await read(sums), version);
    const portable = await getAsset(row, `RabiRoute-${version}-windows-x64-portable.zip`, dir);
    distribution = path.join(dir, "distribution");
    await mkdir(distribution);
    // Extract data from the exact published archive. Never invoke the shipped
    // executables or import its JavaScript in the credentials-bearing job.
    await execute("tar.exe", ["-xf", portable, "-C", distribution, "current.json", "versions/*/package.json",
      "versions/*/release-manifest.json", "versions/*/dist/plugins/*",
      "versions/*/scripts/windows-release-components.json", "versions/*/node.exe"], { windowsHide: true, timeout: 900000 });
    const pointer = JSON.parse(await read(path.join(distribution, "current.json")));
    if (!/^versions\/\d+\.\d+\.\d+-[a-f0-9]{12}$/.test(pointer.versionPath) || !pointer.versionPath.startsWith("versions/" + version + "-")) {
      throw new Error("Unexpected version pointer");
    }
    const node = path.join(distribution, pointer.versionPath, "node.exe");
    nodeVersion = (await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-Item -LiteralPath $env:RABI_NODE_BINARY).VersionInfo.FileVersion"], { windowsHide: true, env: { ...process.env, RABI_NODE_BINARY: node } })).stdout.trim();
  } else if (!prior && !seed) throw new Error("Publish the first signed Windows release before plugin-only packages");
  const result = await buildCatalog({ channel, commit, distribution, assets, nodeVersion, previous: prior, seed, sourceTrees: await pluginSourceTrees(commit),
    packageRoot: process.cwd(), only: ids, output: path.join(dir, "plugins") });
  const payload = JSON.stringify(result.catalog);
  await writeFile(path.join(dir, "payload.json"), payload, { flag: "wx" });
  await writeFile(path.join(dir, "source.json"), JSON.stringify({ commit, channel, baseline: prior ? sha(prior) : null }), { flag: "wx" });
  console.log("Prepared", result.catalog.hosts.length, "hosts,", result.catalog.plugins.length, "packages,", result.files.length, "new archives");
}

async function publish(dir) {
  const { commit, channel, baseline } = JSON.parse(await read(path.join(dir, "source.json")));
  if (!/^[a-f0-9]{40}$/.test(commit) || !["stable", "main"].includes(channel)) throw new Error("Invalid publication target");
  const file = path.join(dir, "catalog.json");
  const raw = await read(file);
  const catalog = verifyCatalog(raw, channel);
  const channelTag = "updates-" + channel;
  const tag = channelTag + "-" + commit;
  const packages = catalog.plugins.filter(item => item.commit === commit &&
    (channel !== "main" || !item.asset.url.includes("/download/updates-stable-")));
  const stage = async () => {
    const row = await release(tag, true);
    if (row && (!row.prerelease || row.draft || (await tagCommit(tag)) !== commit)) throw new Error("Reserved package tag is in use");
    const assets = row ? assetsOf(row) : new Map();
    const pending = [];
    for (const p of packages) {
      const name = p.manifest.id + "-" + p.manifest.version + ".zip";
      if (p.asset.url !== `https://github.com/${repository}/releases/download/${tag}/${name}`) throw new Error("Incorrect immutable package URL");
      const remote = assets.get(name);
      if (remote) {
        if (remote.sha256 !== p.asset.sha256 || remote.bytes !== p.asset.bytes) throw new Error("Published package conflict " + name);
      } else {
        const local = path.join(dir, "plugins", name);
        await checkFile(local, p.asset);
        pending.push(local);
      }
    }
    return { row, pending };
  };
  const fresh = async suffix => {
    const found = await previous(channel, path.join(dir, suffix));
    if (found === raw) return false;
    if ((found ? sha(found) : null) !== baseline) throw new Error("Another publisher changed this channel. Prepare again.");
    if (found && verifyCatalog(found, channel, { allowExpired: true }).sequence >= catalog.sequence) throw new Error("Unexpected catalog sequence");
    return true;
  };
  if (!await fresh("before")) return;
  const { row, pending } = await stage();
  if (pending.length) {
    if (!row) await gh("release", "create", tag, "--repo", repository, "--target", commit, "--prerelease", "--latest=false",
      "--title", "RabiRoute 插件包 · " + commit.slice(0, 10), "--notes", "由更新中心校验和安装。手动安装请使用最新 Windows 正式版。");
    for (let i = 0; i < pending.length; i += 20) await gh("release", "upload", tag, "--repo", repository, ...pending.slice(i, i + 20));
    if ((await stage()).pending.length) throw new Error("A package failed to reach GitHub");
  }
  if (!await fresh("precommit")) return;
  if (!baseline) {
    await gh("release", "create", channelTag, file, "--repo", repository, "--target", commit, "--prerelease", "--latest=false",
      "--title", "RabiRoute 更新目录 · " + channel, "--notes", "供更新中心自动读取的签名目录。");
  } else {
    await gh("release", "upload", channelTag, file, "--repo", repository, "--clobber");
  }
  const readBack = await previous(channel, path.join(dir, "verified"));
  if (readBack !== raw) throw new Error("Post-publication verification failed");
  console.log("Verified", channelUrl(channel), "sequence", catalog.sequence);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, stage, commit, tag = "", only = ""] = process.argv.slice(2);
  if (!stage) throw new Error("A staging directory is required");
  if (process.env.RABIROUTE_UPDATE_SIGNING_KEY) throw new Error("Only the isolated signer should be given the key");
  const dir = path.resolve(stage);
  if (action === "prepare") await prepare(dir, commit, tag, only.split(",").map(s => s.trim()).filter(Boolean));
  else if (action === "publish") await publish(dir);
  else throw new Error("Expected prepare or publish");
}
