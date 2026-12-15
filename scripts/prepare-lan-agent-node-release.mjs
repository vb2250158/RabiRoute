import { createHash,createPublicKey,verify } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const [configuration, digest] = process.argv.slice(2);
if (!configuration || !path.isAbsolute(configuration) || !/^[a-f0-9]{64}$/.test(digest)) {
  throw new Error("Usage: node prepare-lan-agent-node-release.mjs <absolute-config-path> <assigned-release-digest>");
}
const configPath = await fs.realpath(configuration);
const config = JSON.parse(await fs.readFile(configPath, "utf8"));
const origin = new URL(config.managerUrl);
if (!config.nodeCredential || !config.nodeId || !config.managerGuid || !/^https?:$/.test(origin.protocol) ||
  origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
  throw new Error("The existing node registration has no verifiable Manager origin.");
}
async function request(route, authenticated = true) {
  const url = new URL(route, origin);
  if (!route.startsWith("/") || url.origin !== origin.origin) throw new Error("Release request escaped its Manager origin.");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60000),
    headers: authenticated ? { authorization: "Bearer " + config.nodeCredential } : {} });
  if (!response.ok) throw new Error("Manager returned HTTP " + response.status + " for " + url.pathname);
  return response;
}
const identity = async () => (await (await request("/.well-known/rabiroute-manager", false)).json()).data;
const first = await identity();
const self = (await (await request("/api/lan-agent/self")).json()).data;
if (first?.guid !== config.managerGuid || self?.guid !== config.managerGuid || self?.nodeId !== config.nodeId ||
  first.applicationGenerationId !== self.applicationGenerationId || first.managerInstanceId !== self.managerInstanceId) {
  throw new Error("Manager or registered node identity changed.");
}
const manifest = (await (await request("/api/lan-agent/releases/manifest")).json()).release;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const payload = Buffer.from(JSON.stringify({ version: manifest.version, platform: manifest.platform,
  minNodeVersion: manifest.minNodeVersion, files: manifest.files.map(file => ({
    path: file.path, sha256: file.sha256, size: file.size, downloadUrl: file.downloadUrl
  })) }));
const key = createPublicKey(manifest.publicKey);
const keyHash = sha256(key.export({ type: "spki", format: "der" }));
if (keyHash !== config.releasePublicKeySha256 || manifest.publicKeySha256 !== keyHash ||
  !verify(null, payload, key, Buffer.from(manifest.signature, "base64")) || sha256(payload) !== digest ||
  !/^\d+\.\d+\.\d+$/.test(manifest.version) || manifest.platform !== "node") {
  throw new Error("Release does not match the selected and trusted signed publication.");
}
const paths = new Set();
for (const file of manifest.files) {
  const key = process.platform === "win32" ? file.path.toLowerCase() : file.path;
  if (!file.path.split("/").every(part => /^[ A-Za-z0-9_.@-]+$/.test(part) && part !== "." && part !== "..") ||
    paths.has(key) || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0 ||
    !file.downloadUrl.startsWith("/api/lan-agent/releases/" + manifest.version + "/node/")) {
    throw new Error("Invalid signed release entry.");
  }
  paths.add(key);
}
if (!paths.has("rabi-agent.mjs")) throw new Error("Release is missing the connector entrypoint.");

const releases = path.join(path.dirname(configPath), "releases");
await fs.mkdir(releases, { recursive: true });
if (await fs.realpath(releases) !== releases) throw new Error("Installed release root is aliased.");
const target = path.join(releases, manifest.version + "-" + digest);
const existing = await fs.lstat(target).catch(error => {
  if (error.code === "ENOENT") return null;
  throw error;
});
if (existing && (!existing.isDirectory() || await fs.realpath(target) !== target)) throw new Error("Candidate path is aliased.");
const staging = existing ? target : await fs.mkdtemp(target + ".preparing-");
const asset = file => path.join(staging, ...file.path.split("/"));
const reusable = existing ? [] : (await fs.readdir(releases, { withFileTypes: true }))
  .filter(item => item.isDirectory() && item.name.startsWith(manifest.version + "-") && item.name !== path.basename(staging))
  .map(item => path.join(releases, item.name)).reverse().slice(0, 4);
// The installed version usually already contains the large runtime assets.
// Read only a direct release child and verify every byte against the new signature.
if (!existing) {
  const current = await fs.readFile(path.join(path.dirname(configPath), "current-release.json"), "utf8")
    .then(source => JSON.parse(source)).catch(() => null);
  if (typeof current?.entrypoint === "string") {
    const directory = path.dirname(current.entrypoint);
    if (path.dirname(directory) === releases && path.basename(current.entrypoint) === "rabi-agent.mjs" &&
      !reusable.includes(directory) && await fs.realpath(directory).catch(() => null) === directory) {
      reusable.unshift(directory);
    }
  }
}
async function existingBytes(file) {
  for (const directory of reusable) {
    const filename = path.join(directory, ...file.path.split("/"));
    try {
      if (await fs.realpath(filename) !== filename) continue;
      const stat = await fs.lstat(filename);
      if (!stat.isFile() || stat.size !== file.size) continue;
      const bytes = await fs.readFile(filename);
      if (sha256(bytes) === file.sha256) return bytes;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
    }
  }
}
async function validate(file) {
  const filename = asset(file);
  if (await fs.realpath(filename) !== filename) throw new Error("Candidate file is aliased: " + file.path);
  const stat = await fs.lstat(filename);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.size ||
    sha256(await fs.readFile(filename)) !== file.sha256) throw new Error("Candidate file failed verification: " + file.path);
}
let position = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (position < manifest.files.length) {
    const file = manifest.files[position++];
    if (existing) await validate(file);
    else {
      const buffer = await existingBytes(file) ?? Buffer.from(await (await request(file.downloadUrl)).arrayBuffer());
      if (buffer.length !== file.size || sha256(buffer) !== file.sha256) throw new Error("Downloaded file failed verification: " + file.path);
      await fs.mkdir(path.dirname(asset(file)), { recursive: true });
      await fs.writeFile(asset(file), buffer, { flag: "wx", mode: 0o600 });
    }
  }
}));
const last = await identity();
if (last.guid !== first.guid || last.applicationGenerationId !== first.applicationGenerationId ||
  last.managerInstanceId !== first.managerInstanceId) throw new Error("Manager changed during staging. Verify the original receipt.");
if (existing) {
  const receipt = JSON.parse(await fs.readFile(path.join(target, "release-identity.json"), "utf8"));
  if (receipt.digest !== digest || receipt.version !== manifest.version) throw new Error("Existing candidate identity differs.");
} else {
  await fs.writeFile(path.join(staging, "release-identity.json"),
    JSON.stringify({ version: manifest.version, digest }) + "\n", { flag: "wx", mode: 0o600 });
  await fs.rename(staging, target);
}
console.log(JSON.stringify({ nodeId: config.nodeId, version: manifest.version, digest, files: manifest.files.length, reused: Boolean(existing) }));
