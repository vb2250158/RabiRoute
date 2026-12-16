import { createPublicKey, verify } from "node:crypto";
import { parsePluginManifest } from "../../plugin-kernel/manifest.js";
import { isPluginCapabilityReference } from "../../plugin-kernel/capabilityReference.js";
import {
  hashPattern, object, parseCompatibility, repository, validId, versionPattern,
  type Artifact, type Catalog, type Channel
} from "./contract.js";

// Only public SPKI keys belong in a release. Rotate by shipping both public keys
// before changing the signing job. No network response may introduce a key.
export const trustedKeys: Readonly<Record<string, string>> = Object.freeze({
  "official-v1": "MCowBQYDK2VwAyEAwOkEsjdtjINtKA8jk26AGq8hhkmEQELuuhSGg1zTQls="
});
export const channelUrl = (channel: Channel) =>
  `https://github.com/${repository}/releases/download/updates-${channel}/catalog.json`;
export type Envelope = { keyId: string; payload: string; signature: string };
export const maxCatalogBytes = 16 * 1024 * 1024;
const sha = /^[a-f0-9]{40}$/;
const filename = /^[A-Za-z0-9][A-Za-z0-9._-]{0,220}$/;
export function assetUrl(value: string) {
  const parsed = new URL(value);
  const [empty, org, repo, releases, download, tag, file, ...tail] = parsed.pathname.split("/");
  if (parsed.origin !== "https://github.com" || parsed.username || parsed.password || parsed.search || parsed.hash ||
      empty || tail.length || org + "/" + repo !== repository || releases !== "releases" || download !== "download" ||
      !tag || !filename.test(tag) || !file || !filename.test(file) || parsed.href !== value) throw new Error("更新包必须来自官方 GitHub Release");
  return parsed;
}
function checkAsset(a: Artifact, type: "zip" | "exe") {
  if (!a || typeof a.url !== "string" || !assetUrl(a.url).pathname.endsWith("." + type) || !hashPattern.test(a.sha256) ||
    !Number.isSafeInteger(a.bytes) || a.bytes < 1 || a.bytes > (type === "zip" ? 512 : 2048) * 1024 * 1024) throw new Error("更新包摘要、格式或大小无效");
}
function unique<T>(items: T[], limit: number, id: (v: T) => string) {
  if (!Array.isArray(items) || items.length > limit || new Set(items.map(id)).size !== items.length) throw new Error("目录包含重复版本或条目过多");
}
function validVersion(v: unknown): v is string {
  return typeof v === "string" && versionPattern.test(v);
}
export function checkCatalog(data: unknown, channel: Channel, now: number, allowExpired = false): Catalog {
  const value = object(data, "catalog") as Catalog;
  const issued = Date.parse(value.issuedAt), expires = Date.parse(value.expiresAt);
  if (value.schemaVersion !== 1 || value.repository !== repository || value.platform !== "win32-x64" || value.channel !== channel ||
      !Number.isSafeInteger(value.sequence) || value.sequence < 1 || !Number.isFinite(issued) || !Number.isFinite(expires) ||
      issued > now + 300000 || expires <= issued || expires - issued > 30 * 86400000) throw new Error("更新目录来源、平台、时间或渠道无效");
  if (expires <= now && !allowExpired) throw new Error("更新目录已过期，请重新检查");
  unique(value.plugins, 8000, p => p.manifest.id + "@" + p.manifest.version);
  unique(value.hosts, 180, h => h.version);
  for (const p of value.plugins) {
    const manifest = parsePluginManifest(p.manifest);
    if (!validId(manifest.id) || !hashPattern.test(p.revision) || !sha.test(p.commit) ||
       (p.sourceTree !== undefined && !sha.test(p.sourceTree)) ||
       (p.instanceId !== undefined && !validId(p.instanceId)) ||
       (p.notes !== undefined && (typeof p.notes !== "string" || p.notes.length > 2048))) throw new Error("插件来源或身份不完整");
    p.manifest = manifest;
    p.rules = parseCompatibility(p.rules, manifest);
    if (p.testedHosts && (!Array.isArray(p.testedHosts) || !p.testedHosts.every(validVersion) ||
      !p.testedHosts.includes(p.rules.host))) throw new Error("旧版插件的测试记录无效");
    checkAsset(p.asset, "zip");
  }
  for (const h of value.hosts) {
    if (!validVersion(h.version) || !hashPattern.test(h.payloadSha256) || !sha.test(h.commit) ||
      h.releaseId !== h.version + "-" + h.payloadSha256.slice(0, 12) ||
      (h.installedBytes !== undefined && (!Number.isSafeInteger(h.installedBytes) || h.installedBytes < 1)) ||
      !Array.isArray(h.capabilities) || !h.capabilities.every(isPluginCapabilityReference)) throw new Error("宿主发布身份或能力列表无效");
    for (const [id, version] of Object.entries(object(h.components, "components"))) {
      if (!validId(id) || !validVersion(version)) throw new Error("宿主组件版本无效");
    }
    unique(h.bundled, 1200, b => b.instanceId);
    unique(h.archives, 256, a => a.id);
    for (const a of h.archives) {
      if (!/^[a-z][a-z0-9-]*$/.test(a.id) || !/^[a-z0-9_]+(?:\\[a-z0-9_]+)*$/.test(a.wizard) ||
          !Array.isArray(a.requires) || !a.requires.every(id => h.archives.some(b => b.id === id)) ||
          typeof a.required !== "boolean") throw new Error("安装组件清单无效");
      if (!a.required) {
        if (!a.asset || !a.asset.url.endsWith("/component-" + a.id + ".zip")) throw new Error("缺少安装组件");
        checkAsset(a.asset, "zip");
      }
    }
    for (const b of h.bundled) {
      if (!validId(b.instanceId) || !validId(b.pluginId) || !validVersion(b.version) || typeof b.enabled !== "boolean") throw new Error("宿主内置插件清单无效");
      if ((b.revision !== undefined && !hashPattern.test(b.revision)) ||
          (b.component !== undefined && !h.archives.some(a => a.id === b.component))) throw new Error("内置插件构建或组件无效");
    }
    checkAsset(h.asset, "exe");
  }
  return value;
}

export function verifyCatalog(raw: string, channel: Channel, options: {
  previous?: Pick<Catalog, "sequence"> & { signature: string }; keys?: Readonly<Record<string, string>>;
  now?: number; allowExpired?: boolean;
} = {}): Catalog {
  if (Buffer.byteLength(raw) > maxCatalogBytes) throw new Error("更新目录过大");
  const signed = object(JSON.parse(raw), "signature", ["keyId", "payload", "signature"]) as Envelope;
  const keys = options.keys ?? trustedKeys;
  if (typeof signed.keyId !== "string" || !Object.hasOwn(keys, signed.keyId) || typeof signed.payload !== "string" ||
      typeof signed.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(signed.signature)) throw new Error("更新目录签名不受信任");
  const pub = createPublicKey({ key: Buffer.from(keys[signed.keyId], "base64"), format: "der", type: "spki" });
  if (pub.asymmetricKeyType !== "ed25519" || !verify(null, Buffer.from(signed.payload), pub, Buffer.from(signed.signature, "base64url"))) throw new Error("更新目录签名校验失败");
  const catalog = checkCatalog(JSON.parse(signed.payload), channel, options.now ?? Date.now(), options.allowExpired);
  if (options.previous && (catalog.sequence < options.previous.sequence ||
    (catalog.sequence === options.previous.sequence && signed.signature !== options.previous.signature))) throw new Error("拒绝过旧或同序号不同内容的目录");
  return catalog;
}
