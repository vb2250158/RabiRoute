import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { atomicWriteFileSync } from "../../shared/filePersistence.js";
import type { InstalledSourceChoice } from "./installedSource.js";
import type { ReleaseSelections } from "../../plugin-runtime-host/profileSettings.js";
import { verifyCatalog } from "./catalog.js";
import { fetchCatalog } from "./download.js";
import { updateRequest } from "./request.js";
import { repository, type Catalog, type Channel, type Settings } from "./contract.js";
import { finished, type UpdateJob } from "../../shared/updateCenterContract.js";
export { finished, type Phase } from "../../shared/updateCenterContract.js";

export const strategies = ["manual", "notify", "plugins", "all"] as const;
type ExpectedInstance = { id: string; version: string; enabled: boolean; revision?: string; gateways?: string[] };
export type Receipt = UpdateJob & {
  generation: string;
  installedSource?: { choice: InstalledSourceChoice; priorInactive: boolean };
  previousComponents?: string[]; groupBefore?: ReleaseSelections; groupRevision?: string;
  before?: ReleaseSelections; beforeRevision: string; afterRevision?: string;
  expected?: ExpectedInstance[];
  original?: ExpectedInstance[];
  /** Owned outside the Host job while Setup is running. */
  worker?: { pid: number; started: number };
};
export function presentation(job: Receipt): UpdateJob {
  const { before, beforeRevision, afterRevision, generation, expected, worker, original, groupBefore, groupRevision, installedSource, ...result } = job;
  return result;
}
type Cache = { raw: string; etag?: string; checked: number };
export type Feed = { catalog: Catalog; checked?: number; error?: string; valid: boolean };
export function empty(channel: Channel): Catalog {
  return { schemaVersion: 1, repository, channel, platform: "win32-x64", issuedAt: "", expiresAt: "", sequence: 0, hosts: [], plugins: [] };
}

export async function readJson<T>(file: string, absent: T): Promise<T> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return absent; throw error; }
}
export function saveJson(file: string, value: unknown) {
  atomicWriteFileSync(file, JSON.stringify(value) + "\n", { mode: 0o600 });
}
export function message(error: unknown): string {
  const value = error instanceof Error ? error.message : "";
  if (value.includes("PLUGIN_SETTINGS_REVISION_CONFLICT") || value.includes("Plugin settings changed")) return "插件配置已改变，请重新检查更新";
  if (/ENOSPC/.test(value)) return "磁盘空间不足，请释放空间后再试";
  if (/aborted|timeout|fetch failed|network|ECONN/i.test(value)) return "暂时无法连接 GitHub，请稍后重试";
  if (/different bytes/.test(value)) return "本机同版本的内容不同，已保留原文件";
  if (/[\u4e00-\u9fa5]/.test(value) && !/https?:|[\\/]|token|secret|bearer/i.test(value)) return value.slice(0, 240);
  return "更新未能完成，请检查本机服务和插件运行状态";
}

export class UpdateStore {
  readonly directory: string;
  readonly cache: string;
  private feeds = new Map<Channel, Feed>();
  private readonly sourcePointer: string;
  constructor(readonly root: string, readonly request: typeof fetch = updateRequest, readonly keys?: Readonly<Record<string, string>>,
    packageRoot: string = root) {
    const release = createHash("sha256").update(path.resolve(packageRoot).toLowerCase()).digest("hex");
    this.sourcePointer = "installed-source-" + release + ".json";
    this.directory = path.join(root, "data", "updates");
    this.cache = path.join(this.directory, "packages");
  }
  settingsPath() { return path.join(this.directory, "settings.json"); }
  async settings(): Promise<Settings> {
    const value = await readJson<Settings>(this.settingsPath(), { strategy: "notify", channel: "stable" });
    if (!strategies.includes(value.strategy) || !["stable", "main"].includes(value.channel)) throw new Error("本机更新设置无效");
    return value;
  }
  saveSettings(value: Settings) { saveJson(this.settingsPath(), value); }
  feedPath(channel: Channel) { return path.join(this.directory, channel + ".json"); }
  async feed(channel: Channel, refresh = false, signal?: AbortSignal): Promise<Feed> {
    const memory = this.feeds.get(channel);
    if (!refresh && memory && (!memory.valid || Date.parse(memory.catalog.expiresAt) > Date.now())) return memory;
    const file = this.feedPath(channel);
    let cache: Cache | undefined, catalog = empty(channel);
    let error: string | undefined;
    try {
      try {
        cache = await readJson<Cache | undefined>(file, undefined);
        if (cache) catalog = verifyCatalog(cache.raw, channel, { keys: this.keys, allowExpired: true });
      } catch (error) {
        // An unreadable local copy must never supply installation metadata or
        // an ETag. A fresh signed response can repair a damaged cache.
        if (!refresh || (error as NodeJS.ErrnoException).code?.startsWith("EACCES")) throw error;
        cache = undefined;
      }
      if (refresh) {
        const next = await fetchCatalog(channel, { etag: cache?.etag, request: this.request, signal });
        const raw = next?.raw ?? cache?.raw;
        if (!raw) throw new Error("未找到上次检查的目录，请重试");
        const verified = verifyCatalog(raw, channel, { keys: this.keys,
          previous: cache && { sequence: catalog.sequence, signature: JSON.parse(cache.raw).signature } });
        signal?.throwIfAborted();
        cache = { raw, etag: next?.etag ?? (!next ? cache?.etag : undefined), checked: Date.now() };
        saveJson(file, cache);
        catalog = verified;
      }
      if (cache && Date.parse(catalog.expiresAt) <= Date.now()) error = "更新目录已过期，请重新检查";
    } catch (e) { error = message(e); }
    const result = { catalog, checked: cache?.checked, error, valid: !!catalog.sequence && !error };
    this.feeds.set(channel, result);
    return result;
  }
  private jobPath(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("无效的更新任务");
    return path.join(this.directory, "jobs", id + ".json");
  }
  async job(id: string) { return readJson<Receipt | undefined>(this.jobPath(id), undefined); }
  /** Keep the normal installer receipt and its rollback reference intact.
   * A pending source switch participates in the same exclusive update slot. */
  async pendingSource() {
    const id = await readJson<string | undefined>(path.join(this.directory, this.sourcePointer), undefined);
    if (!id) return;
    const job = await this.job(id);
    if (!job?.installedSource || job.id !== id) throw new Error("插件来源切换回执缺失");
    return finished(job.phase) ? undefined : job;
  }
  async current() {
    const source = await this.pendingSource();
    if (source) return source;
    const id = await readJson<string | undefined>(path.join(this.directory, "current.json"), undefined);
    return id ? this.job(id) : undefined;
  }
  record(job: Receipt, start = false) {
    job.updated = Date.now();
    saveJson(this.jobPath(job.id), job);
    if (start) saveJson(path.join(this.directory, job.installedSource ? this.sourcePointer : "current.json"), job.id);
  }
  async history() {
    const dir = path.join(this.directory, "jobs");
    const entries = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []; throw error;
    });
    const jobs = await Promise.all(entries.filter(n => /^[a-f0-9-]{36}\.json$/.test(n)).map(n => this.job(n.slice(0, -5))));
    return jobs.filter((j): j is Receipt => !!j && finished(j.phase)).sort((a, b) => b.created - a.created).slice(0, 20).map(presentation);
  }
}
