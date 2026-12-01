import type { AvailablePluginPackage, ManagedPlugin } from "./pluginManagementClient";

export const indexUrl = "https://raw.githubusercontent.com/vb2250158/RabiRoute/main/plugins/marketplace.json";

export type MarketPackage = AvailablePluginPackage & {
  release?: { archive: string; sha256: string; repository: string };
};

const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function compareVersions(left: string, right: string): number {
  const a = versionPattern.exec(left);
  const b = versionPattern.exec(right);
  if (!a || !b) return left.localeCompare(right, "en", { numeric: true });
  for (let i = 1; i <= 3; i++) {
    const difference = BigInt(a[i]!) - BigInt(b[i]!);
    if (difference) return difference > 0n ? 1 : -1;
  }
  if (!a[4] || !b[4]) return Number(!a[4]) - Number(!b[4]);
  const x = a[4].split("."), y = b[4].split(".");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i]!, q = y[i]!;
    if (p === q) continue;
    const numericP = /^\d+$/.test(p), numericQ = /^\d+$/.test(q);
    if (numericP !== numericQ) return numericP ? -1 : 1;
    if (!numericP) return p < q ? -1 : 1;
    if (BigInt(p) !== BigInt(q)) return BigInt(p) < BigInt(q) ? -1 : 1;
  }
  return x.length - y.length;
}

export function marketRows(packages: readonly MarketPackage[], instances: readonly ManagedPlugin[]) {
  const latest = new Map<string, MarketPackage>();
  for (const pack of packages) {
    const previous = latest.get(pack.pluginId);
    if (!previous || compareVersions(pack.version, previous.version) > 0) latest.set(pack.pluginId, pack);
  }
  return [...latest.values()].map(pack => {
    const installed = instances.filter(item => item.installed && item.pluginId === pack.pluginId);
    const outdated = installed.filter(item => compareVersions(item.manifest.version, pack.version) < 0);
    const action = !installed.length ? "install" : outdated.length ? "update" : null;
    return { pack, action, outdated };
  });
}

function httpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}

export async function readMarketIndex(): Promise<MarketPackage[]> {
  const response = await fetch(indexUrl, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (body?.schemaVersion !== 1 || !Array.isArray(body.plugins)) throw new Error("Invalid plugin market index");
  return body.plugins.map((item: Record<string, unknown>) => {
    if (!item || typeof item.pluginId !== "string" || !item.pluginId || typeof item.version !== "string"
      || !versionPattern.test(item.version) || !httpsUrl(item.archive) || !httpsUrl(item.repository)
      || typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error("Invalid plugin market release");
    return { pluginId: item.pluginId, version: item.version, source: "market", instanceIds: [],
      manifest: { hosts: [], displayName: typeof item.name === "string" ? item.name : item.pluginId,
        description: typeof item.description === "string" ? item.description : "" },
      release: { repository: item.repository, archive: item.archive, sha256: item.sha256 } };
  });
}
