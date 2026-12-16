import { isPluginCapabilityReference } from "../../plugin-kernel/capabilityReference.js";
import type { PluginManifest } from "../../plugin-kernel/types.js";

/** The runtime manifest remains the only source of capability edges. update.json
 * adds publisher constraints without making v2 loaders accept unknown fields. */
export type Requirement = { id: string; range: string; optional?: boolean; feature?: string };
export type Compatibility = {
  schemaVersion: 1;
  pluginId: string;
  version: string;
  host: string;
  providers?: Record<string, { id?: string; range: string }>;
  features?: Record<string, string>;
  components?: Requirement[];
  plugins?: Requirement[];
};
export type Artifact = { url: string; sha256: string; bytes: number };
export type Package = { manifest: PluginManifest; rules: Compatibility };
export type PublishedPackage = Package & {
  asset: Artifact; revision: string; commit: string; notes?: string; instanceId?: string; testedHosts?: string[];
  /** Git tree of the plugin's own source, excluding the shared toolchain. */
  sourceTree?: string;
};
export type Host = { version: string; components: Record<string, string>; capabilities: readonly string[] };
export type HostRelease = Host & {
  releaseId: string; payloadSha256: string; asset: Artifact; commit: string;
  installedBytes?: number;
  archives: { id: string; wizard: string; required: boolean; requires: string[]; asset?: Artifact }[];
  /** Complete installation profile, so a host-only plan cannot silently change packages. */
  bundled: { instanceId: string; pluginId: string; version: string; enabled: boolean; revision?: string; component?: string }[];
};
export type Channel = "stable" | "main";
export type Catalog = {
  schemaVersion: 1; repository: string; platform: "win32-x64"; channel: Channel;
  sequence: number; issuedAt: string; expiresAt: string;
  hosts: HostRelease[]; plugins: PublishedPackage[];
};
export type Scope = "all" | "plugins" | "host";
export type Strategy = "manual" | "notify" | "plugins" | "all";
export type Settings = { strategy: Strategy; channel: Channel };
export const repository = "vb2250158/RabiRoute";
export const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export const symbolPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/;
export const hashPattern = /^[a-f0-9]{64}$/;

export function compare(left: string, right: string): number {
  const a = left.split(".").map(Number), b = right.split(".").map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Stable versions and explicit inclusive/exclusive bounds. Fail closed on
 * unknown syntax, empty intersections and prereleases. */
function bounds(range: string) {
  if (typeof range !== "string" || !range.trim() || range.length > 96) throw new Error("请填写版本范围");
  let min = "0.0.0", max = "999999999.999999999.999999999", includeMin = true, includeMax = true;
  for (const term of range.trim().split(/\s+/)) {
    const [, op = "=", v] = /^(>=|<=|>|<|=)?([\d.]+)$/.exec(term) ?? [];
    if (!v || !versionPattern.test(v)) throw new Error(`不支持的版本范围 ${range}，请使用三段版本和比较符`);
    if (op === "=" || op.startsWith(">")) {
      if (compare(v, min) > 0) { min = v; includeMin = op !== ">"; }
      else if (v === min && op === ">") includeMin = false;
    }
    if (op === "=" || op.startsWith("<")) {
      if (compare(v, max) < 0) { max = v; includeMax = op !== "<"; }
      else if (v === max && op === "<") includeMax = false;
    }
  }
  const [a, b, c] = min.split(".").map(Number);
  const first = includeMin ? min : c < 999999999 ? `${a}.${b}.${c + 1}` :
    b < 999999999 ? `${a}.${b + 1}.0` : `${a + 1}.0.0`;
  if (compare(first, max) > 0 || (first === max && !includeMax)) throw new Error(`版本范围 ${range} 没有可用的稳定版`);
  return { min, max, includeMin, includeMax };
}
export function satisfies(version: string, range: string): boolean {
  if (!versionPattern.test(version)) return false;
  const { min, max, includeMin, includeMax } = bounds(range);
  return (includeMin ? compare(version, min) >= 0 : compare(version, min) > 0)
    && (includeMax ? compare(version, max) <= 0 : compare(version, max) < 0);
}
export function object(value: unknown, name: string, fields?: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} 格式错误`);
  for (const key of Object.keys(value)) {
    if (["__proto__", "prototype", "constructor"].includes(key) || (fields && !fields.includes(key))) throw new Error(`${name} 有未知字段 ${key}`);
  }
  return value as Record<string, unknown>;
}
export function validId(value: unknown): value is string {
  return typeof value === "string" && symbolPattern.test(value) && !Object.hasOwn(Object.prototype, value) && !value.endsWith(".");
}
function feature(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 160) throw new Error("请写明联动功能，最多 160 个字符");
}
export function parseCompatibility(raw: unknown, manifest: PluginManifest): Compatibility {
  const rules = object(raw, "update.json", ["schemaVersion", "pluginId", "version", "host", "providers", "features", "plugins", "components"]);
  if (rules.schemaVersion !== 1 || rules.pluginId !== manifest.id || rules.version !== manifest.version ||
      !versionPattern.test(manifest.version)) throw new Error("发布声明和插件的 ID 或版本不一致");
  bounds(rules.host as string);
  if (manifest.requires.some(cap => manifest.optional.includes(cap))) throw new Error("同一能力不能同时标为依赖和联动");
  if (rules.providers !== undefined) for (const [cap, rawProvider] of Object.entries(object(rules.providers, "providers"))) {
    const provider = object(rawProvider, cap, ["range", "id"]);
    if (!isPluginCapabilityReference(cap) || ![...manifest.requires, ...manifest.optional].includes(cap)
      || (provider.id !== undefined && !validId(provider.id))) throw new Error(`能力提供方声明无效 ${cap}`);
    bounds(provider.range as string);
  }
  if (rules.features !== undefined) for (const [cap, text] of Object.entries(object(rules.features, "features"))) {
    if (!manifest.optional.includes(cap)) throw new Error(`运行清单未声明联动 ${cap}`);
    feature(text);
  }
  for (const key of ["components", "plugins"] as const) {
    const rows = rules[key];
    if (rows === undefined) continue;
    if (!Array.isArray(rows) || rows.length > 100) throw new Error(`${key} 格式错误`);
    const seen = new Set<string>();
    for (const row of rows) {
      const item = object(row, key, ["id", "range", "optional", "feature"]);
      if (!validId(item.id) || seen.has(item.id) || (key === "plugins" && item.id === manifest.id)
        || (item.optional !== undefined && typeof item.optional !== "boolean")) throw new Error(`无效或重复的${key} 依赖`);
      seen.add(item.id);
      bounds(item.range as string);
      if (item.optional || item.feature !== undefined) feature(item.feature);
    }
  }
  return rules as Compatibility;
}
export function testedOn(manifest: PluginManifest, version: string): Compatibility {
  return { schemaVersion: 1, pluginId: manifest.id, version: manifest.version, host: version };
}
