import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const maxAgeMs = 24 * 60 * 60 * 1000;
const maxBytes = 256 * 1024;
const maxHosts = 256;

export type ComputerPreviewHost = {
  id: string;
  name: string;
  platform?: string;
  lastSeenAt?: string;
  labels?: { alias: string };
};

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function boundedText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

function previewHost(value: unknown): ComputerPreviewHost | undefined {
  const host = fields(value);
  const id = boundedText(host.id, 256);
  const name = boundedText(host.name, 256);
  if (!id || !name) return;
  const alias = boundedText(fields(host.labels).alias, 80);
  const platform = boundedText(host.platform, 32);
  const lastSeenAt = boundedText(host.lastSeenAt, 64);
  return { id, name, ...(alias ? { labels: { alias } } : {}), ...(platform ? { platform } : {}),
    ...(lastSeenAt && Number.isFinite(Date.parse(lastSeenAt)) ? { lastSeenAt } : {}) };
}

function computerPreviewCacheDirectory(): string {
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), "RabiRoute", "Cache");
  }
  if (process.platform === "darwin") return path.join(homedir(), "Library", "Caches", "RabiRoute");
  return path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache"), "rabiroute");
}

export function createComputerPreviewCache(directory = computerPreviewCacheDirectory()) {
  const fileFor = (owner: string) => path.join(directory,
    "computer-preview-" + createHash("sha256").update(owner).digest("hex") + ".json");
  let writes = Promise.resolve();
  return {
    async read(owner: string, scope: string): Promise<ComputerPreviewHost[]> {
      try {
        const file = fileFor(owner);
        if ((await stat(file)).size > maxBytes) return [];
        const bytes = await readFile(file);
        if (bytes.length > maxBytes) return [];
        const snapshot = fields(JSON.parse(bytes.toString("utf8")));
        const savedAt = Date.parse(String(snapshot.checkedAt ?? ""));
        const now = Date.now();
        if (snapshot.version !== 1 || snapshot.scope !== scope || !Number.isFinite(savedAt)
          || savedAt > now || now - savedAt > maxAgeMs || !Array.isArray(snapshot.hosts)) return [];
        return snapshot.hosts.slice(0, maxHosts).map(previewHost).filter(host => host !== undefined);
      } catch { return []; }
    },
    save(owner: string, scope: string, checkedAt: string, devices: readonly unknown[]): Promise<void> {
      const hosts = devices.filter(value => {
        const device = fields(value);
        return device.isLocal !== true && (device.deviceKind === "pc" || device.kind === "desktop");
      }).slice(0, maxHosts).map(previewHost).filter(host => host !== undefined);
      const data = JSON.stringify({ version: 1, scope, checkedAt, hosts });
      if (Buffer.byteLength(data) > maxBytes) return Promise.resolve();
      const file = fileFor(owner);
      const temporary = file + "." + randomUUID() + ".tmp";
      writes = writes.then(async () => {
        await mkdir(directory, { recursive: true });
        await writeFile(temporary, data, { flag: "wx", mode: 0o600 });
        try { await rename(temporary, file); }
        finally { await rm(temporary, { force: true }).catch(() => {}); }
      }).catch(() => { /* Cache storage is optional. The live directory is still available. */ });
      return writes;
    }
  };
}
