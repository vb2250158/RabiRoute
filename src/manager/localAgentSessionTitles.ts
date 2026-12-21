import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToIo } from "node:timers/promises";
import { withoutAgentManagerInvocation } from "../agentAdapters/managerInvocation.js";
import type { AgentAdapterType } from "../agentAdapters/types.js";
import type { AgentThreadSummary } from "../agentThreads.js";
import { renameFileWithRetry } from "../shared/filePersistence.js";

export type AgentSessionTitleChange = { provider: AgentAdapterType; sessionId: string; title: string };
type SourceDetails = { summary?: AgentThreadSummary; title?: string; displayWorkspace?: string };
type CachedTitle = { title: string; displayWorkspace?: string; checkedAt?: number };

const maxEntries = 1_024;
const maxFileBytes = 1024 * 1024;
const maxRefreshing = 32;

function within<T>(work: Promise<T>, ms: number, onTimeout?: () => void): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<undefined>(resolve => {
    timer = setTimeout(() => { resolve(undefined); onTimeout?.(); }, ms);
  })]).finally(() => clearTimeout(timer));
}

/** Local host metadata for display. Workspace and execution authority still come from live owners. */
export class LocalAgentSessionTitles {
  private readonly titles = new Map<string, CachedTitle>();
  private readonly refreshing = new Map<string, Promise<AgentThreadSummary | undefined>>();
  private stopped = false;
  private readonly pending = new Set<AbortController>();
  private readonly loaded: Promise<void>;
  private write?: Promise<void>;
  private dirty = false;

  constructor(private readonly options: {
    file?: string;
    onChanged?: (change: AgentSessionTitleChange) => void;
    foregroundMs?: number;
    refreshMs?: number;
    refreshIntervalMs?: number;
  } = {}) {
    this.loaded = this.load(options.file);
  }

  ready(): Promise<void> { return this.loaded; }

  async resolve(provider: AgentAdapterType, sessionId: string, ownerScope: string,
    read: (signal: AbortSignal) => Promise<AgentThreadSummary>, requireLive = false): Promise<SourceDetails> {
    const key = JSON.stringify([provider, ownerScope, sessionId]);
    const cached = this.titles.get(key);
    const refreshDue = requireLive || !cached?.checkedAt
      || Date.now() - cached.checkedAt >= (this.options.refreshIntervalMs ?? 5_000);
    const refresh = refreshDue ? this.refresh(key, provider, sessionId, read) : undefined;
    if (!requireLive) {
      return { title: cached?.title, ...(cached?.displayWorkspace ? { displayWorkspace: cached.displayWorkspace } : {}) };
    }
    const summary = await within(Promise.all([refresh, this.loaded]).then(([summary]) => summary), this.options.foregroundMs ?? 50);
    const updated = this.titles.get(key);
    return { summary, title: updated?.title, displayWorkspace: updated?.displayWorkspace };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const controller of this.pending) controller.abort();
    await Promise.allSettled([...this.refreshing.values(), this.loaded]);
    await this.write;
  }

  private refresh(key: string, provider: AgentAdapterType, sessionId: string,
    read: (signal: AbortSignal) => Promise<AgentThreadSummary>): Promise<AgentThreadSummary | undefined> {
    const existing = this.refreshing.get(key);
    if (existing) return existing;
    if (this.stopped || this.refreshing.size >= maxRefreshing) return Promise.resolve(undefined);
    const cached = this.titles.get(key);
    if (cached) cached.checkedAt = Date.now();
    const controller = new AbortController();
    this.pending.add(controller);
    const signal = controller.signal;
    const readInBackground = withoutAgentManagerInvocation(async () => {
      await yieldToIo(undefined, { signal });
      return read(signal);
    });
    const task = within(readInBackground, this.options.refreshMs ?? 10_000, () => controller.abort())
      .then(async summary => {
        if (signal.aborted || summary?.id !== sessionId) return undefined;
        await this.loaded;
        if (signal.aborted) return undefined;
        const title = summary.title?.replace(/[\0\r\n\u2028\u2029]/g, " ").trim().slice(0, 500);
        const cached = this.titles.get(key);
        if (cached) cached.displayWorkspace = summary.cwd;
        if (title && title !== sessionId && title !== "未知" && title !== cached?.title) {
          this.titles.delete(key);
          this.titles.set(key, { title, displayWorkspace: summary.cwd, checkedAt: Date.now() });
          if (this.titles.size > maxEntries) this.titles.delete(this.titles.keys().next().value!);
          this.persist();
          this.options.onChanged?.({ provider, sessionId, title });
        }
        return summary;
      }).catch(() => undefined).finally(() => { this.pending.delete(controller); this.refreshing.delete(key); });
    this.refreshing.set(key, task);
    return task;
  }

  private async load(file?: string): Promise<void> {
    if (!file) return;
    try {
      if ((await stat(file)).size > maxFileBytes) return;
      const bytes = await readFile(file);
      if (bytes.length > maxFileBytes) return;
      const { version, entries } = JSON.parse(bytes.toString("utf8"));
      if (version !== 1 || !Array.isArray(entries)) return;
      for (const row of entries.slice(-maxEntries)) {
        if (Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string"
          && row[1].trim() && row[1].length <= 500 && !/[\0\r\n\u2028\u2029]/.test(row[1])) this.titles.set(row[0], { title: row[1] });
      }
    } catch { /* The native owner can repopulate a missing or damaged display cache. */ }
  }

  private persist(): void {
    const file = this.options.file;
    if (!file) return;
    this.dirty = true;
    this.write ??= this.save(file).finally(() => {
      this.write = undefined;
      if (this.dirty) this.persist();
    });
  }

  private async save(file: string): Promise<void> {
    while (this.dirty) {
      this.dirty = false;
      let entries = [...this.titles].map(([key, cached]) => [key, cached.title]);
      let bytes = JSON.stringify({ version: 1, entries });
      while (Buffer.byteLength(bytes) > maxFileBytes) {
        entries = entries.slice(Math.ceil(entries.length / 2));
        bytes = JSON.stringify({ version: 1, entries });
      }
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
        await renameFileWithRetry(temporary, file);
      } catch { /* A failed display-cache write leaves the in-memory title available. */ }
      finally { await rm(temporary, { force: true }).catch(() => {}); }
    }
  }
}
