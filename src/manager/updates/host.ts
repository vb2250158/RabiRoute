import { randomUUID } from "node:crypto";
import { copyFile, link, lstat, mkdir, rename, rm, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Artifact, Catalog, HostRelease } from "./contract.js";
import type { Inventory, Plan } from "./planner.js";
import { download, matches } from "./download.js";
import type { Receipt, UpdateStore } from "./store.js";

export function componentSet(release: HostRelease, ids: string[]) {
  const selected = new Set([...ids, ...release.archives.filter(a => a.required).map(a => a.id)]);
  for (const id of selected) {
    const archive = release.archives.find(c => c.id === id);
    for (const dep of archive?.requires ?? []) selected.add(dep);
  }
  return release.archives.filter(c => selected.has(c.id));
}

export function hostPair(catalog: Catalog, previous: string | undefined, next: string | undefined) {
  const cached = catalog.hosts.find(h => h.releaseId === previous);
  const target = catalog.hosts.find(h => h.releaseId === next);
  if (!cached || !target || cached.releaseId === target.releaseId) throw new Error("宿主或恢复版本不在签名目录内");
  return { previous: cached, target };
}
export function assetsFor(release: HostRelease, ids: string[]) {
  return [release.asset, ...componentSet(release, ids).flatMap(c => c.asset ? [c.asset] : [])];
}
export function hostBytes(current: Inventory, catalog: Catalog, plan: Plan) {
  if (!plan.releaseId) return 0;
  const pair = hostPair(catalog, current.releaseId, plan.releaseId);
  const ids = Object.keys(current.host.components);
  return assetsFor(pair.target, plan.components ?? ids).slice(1).concat(assetsFor(pair.previous, ids)).reduce((n, a) => n + a.bytes, 0);
}

export function hostFile(store: UpdateStore, release: HostRelease, asset: Artifact) {
  return path.join(store.directory, "host", release.releaseId, path.basename(new URL(asset.url).pathname));
}

// Reclaim only superseded download cache entries named by signed history.
// Never enumerate or change the user's installed versions and configuration.
export async function trimHostDownloads(store: UpdateStore, catalog: Catalog, job: Receipt) {
  const keep = new Set([job.previousRelease, job.plan.releaseId]);
  const all = (h: HostRelease) => assetsFor(h, h.archives.map(c => c.id));
  const hashes = new Set(catalog.hosts.filter(h => keep.has(h.releaseId)).flatMap(h => all(h).map(a => a.sha256)));
  const realDirectory = async (dir: string) => (await lstat(dir).catch(() => undefined))?.isDirectory();
  if (!await realDirectory(store.directory) || !await realDirectory(store.cache) ||
      !await realDirectory(path.join(store.directory, "host"))) return;
  for (const h of catalog.hosts) {
    if (keep.has(h.releaseId)) continue;
    const directory = path.dirname(hostFile(store, h, h.asset));
    if (!await realDirectory(directory)) continue;
    for (const asset of all(h)) {
      await unlink(hostFile(store, h, asset)).catch(() => undefined);
      if (!hashes.has(asset.sha256)) {
        const ext = path.extname(new URL(asset.url).pathname);
        await unlink(path.join(store.cache, asset.sha256 + ext)).catch(() => undefined);
      }
    }
    await rmdir(directory).catch(() => undefined);
  }
}

export async function stageHost(store: UpdateStore, catalog: Catalog, job: Receipt, signal: AbortSignal, report: (bytes: number) => void) {
  const pair = hostPair(catalog, job.previousRelease, job.plan.releaseId);
  let done = 0;
  for (const [release, components] of [[pair.previous, job.previousComponents], [pair.target, job.plan.components]] as const) {
    for (const asset of assetsFor(release, components ?? [])) {
      const source = await download(asset, store.cache, { request: store.request, signal, progress: size => report(done + size) });
      const target = hostFile(store, release, asset);
      await mkdir(path.dirname(target), { recursive: true });
      if (!await matches(target, asset)) {
        const staging = target + "." + randomUUID() + ".part";
        try {
          await link(source, staging).catch(async (error: NodeJS.ErrnoException) => {
            if (!["ENOTSUP", "EXDEV", "EPERM", "ENOSYS"].includes(error.code ?? "")) throw error;
            await copyFile(source, staging);
          });
          if (!await matches(staging, asset)) throw new Error("宿主安装文件校验失败");
          await rename(staging, target);
        } finally { await rm(staging, { force: true }); }
      }
      done += asset.bytes;
    }
  }
}

export async function launchWorker(root: string, packageRoot: string, job: Receipt) {
  const entry = path.join(packageRoot, "scripts", "start-rabilink-host-upgrade.ps1");
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", entry,
    "-InstallRoot", root, "-ReleaseId", job.previousRelease!, "-UpdateId", job.id],
    { cwd: root, windowsHide: true, timeout: 45000 });
}
