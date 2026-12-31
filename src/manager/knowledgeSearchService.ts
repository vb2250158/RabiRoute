import fs from "node:fs";
import path from "node:path";
import { requiresWorkerFilesystemAccess } from "../shared/pathPolicy.js";
import { RoleKnowledgeSearchIndex, knowledgeReference, subscribeKnowledgeChanges, type KnowledgeChange } from "../roleKnowledgeSearch.js";
import type { KnowledgeInventory, KnowledgeStorageDelta } from "./knowledgeSearchStorage.js";

type RoleState = {
  directory: string; index: RoleKnowledgeSearchIndex; inventory: KnowledgeInventory;
  epoch: number; full: boolean; pending: boolean; flight?: Promise<void>;
  debounce?: NodeJS.Timeout; reconcile?: NodeJS.Timeout; watcher?: fs.FSWatcher;
  errors: number; filesRead: number; refreshedAt?: string;
  committedDuringRefresh?: Map<string, KnowledgeChange>;
};
export type KnowledgeSearchServiceOptions = {
  readDelta: (directory: string, previous: KnowledgeInventory, signal: AbortSignal) => Promise<KnowledgeStorageDelta>;
  reconcileMs?: number; debounceMs?: number; watch?: boolean;
  onError?: (roleId: string, error: unknown) => void;
};

/** One Manager-owned index; workers return deltas, never own the search truth. */
export class KnowledgeSearchService {
  private readonly roles = new Map<string, RoleState>();
  private readonly controller = new AbortController();
  private readonly unsubscribe: () => void;
  private closed = false;
  constructor(private readonly options: KnowledgeSearchServiceOptions) {
    this.unsubscribe = subscribeKnowledgeChanges((directory, change) => this.committed(directory, change));
  }

  ensure(roleId: string, directory: string): RoleKnowledgeSearchIndex {
    if (this.closed) throw new Error("Knowledge search service is closed");
    const key = path.resolve(directory);
    let state = this.roles.get(key);
    if (!state) {
      state = { directory: key, index: new RoleKnowledgeSearchIndex(roleId), inventory: {},
        epoch: 0, full: false, pending: false, errors: 0, filesRead: 0 };
      this.roles.set(key, state);
      this.armWatcher(state);
      this.schedule(state, 0);
      this.armReconciliation(state);
    }
    return state.index;
  }

  status(directory: string) {
    const state = this.roles.get(path.resolve(directory));
    return state ? { ...state.index.status(), refreshing: Boolean(state.flight) || state.pending, errors: state.errors,
      filesRead: state.filesRead, refreshedAt: state.refreshedAt, watchActive: Boolean(state.watcher) } : { ready: false };
  }

  private committed(directory: string, change: KnowledgeChange): void {
    const state = this.roles.get(path.resolve(directory));
    if (!state || this.closed) return;
    state.epoch += 1;
    state.index.upsert(change);
    state.committedDuringRefresh?.set(knowledgeReference(change.kind, change.item.id), structuredClone(change));
    this.schedule(state);
  }

  private armWatcher(state: RoleState): void {
    if (this.options.watch === false || state.watcher || requiresWorkerFilesystemAccess(state.directory)) return;
    try {
      const watcher = fs.watch(state.directory, { recursive: true, persistent: false }, (_event, filename) => {
        const name = filename?.toString().replace(/\\/g, "/");
        if (name && !/^(plans|memory)(\/|$)/i.test(name)) return;
        if (name?.startsWith("plans/") && /\.[^/]+$/.test(name) && !name.endsWith("/plan.json")) return;
        state.epoch += 1;
        this.schedule(state);
      });
      watcher.on("error", error => {
        watcher.close();
        if (state.watcher === watcher) state.watcher = undefined;
        state.errors += 1;
        this.options.onError?.(state.index.roleId, error);
        this.schedule(state);
      });
      state.watcher = watcher;
    } catch (error) { this.options.onError?.(state.index.roleId, error); }
  }

  private armReconciliation(state: RoleState): void {
    if (this.closed) return;
    // Low-frequency metadata repair covers dropped watcher events and remote shares.
    state.reconcile = setTimeout(() => {
      this.armWatcher(state);
      this.schedule(state, 0);
      this.armReconciliation(state);
    }, this.options.reconcileMs ?? 60_000);
    state.reconcile.unref();
  }

  private schedule(state: RoleState, delay = this.options.debounceMs ?? 150): void {
    if (this.closed) return;
    state.pending = true;
    if (state.debounce) clearTimeout(state.debounce);
    state.debounce = setTimeout(() => {
      state.debounce = undefined;
      void this.refresh(state);
    }, delay);
    state.debounce.unref();
  }

  private refresh(state: RoleState): Promise<void> {
    if (state.flight) return state.flight;
    if (this.closed) return Promise.resolve();
    state.pending = false;
    const epoch = state.epoch;
    const full = state.full;
    state.full = false;
    const committed = new Map<string, KnowledgeChange>();
    state.committedDuringRefresh = committed;
    state.flight = this.options.readDelta(state.directory, state.inventory, this.controller.signal)
      .then(delta => {
        if (this.closed) return;
        // Storage checks each file before/after reading. Publish its completed
        // batch even on a busy role, then replay newer committed records and
        // reconcile watcher changes. Discarding the entire batch starves cold
        // initialization whenever another plan or memory changes during a read.
        if (epoch !== state.epoch) state.pending = true;
        state.errors = delta.errors;
        state.filesRead += delta.filesRead;
        // A fulfilled delta can contain valid rows alongside isolated parse failures.
        // Only a fully read rebuild replaces the old index; partial rebuilds retain
        // last-known rows and inventory until a later read can verify their deletion.
        const next = state.index;
        for (const ref of delta.removed) next.remove(ref);
        for (const change of delta.changes) next.upsert(change);
        for (const change of committed.values()) next.upsert(change);
        if (full && !delta.errors) next.completeRefresh(new Set([...Object.values(delta.inventory).map(stamp => stamp.reference),
          ...delta.changes.map(change => knowledgeReference(change.kind, change.item.id)), ...committed.keys()]));
        next.ready = true;
        state.index = next;
        state.inventory = full && delta.errors ? { ...state.inventory, ...delta.inventory } : delta.inventory;
        state.refreshedAt = new Date().toISOString();
        // Any incomplete inventory needs a clean membership-prune before its old
        // references are authoritative again. This does not force another file read.
        if (delta.errors) { state.full = true; state.pending = true; }
      })
      .catch(error => {
        if (this.closed) return;
        state.errors += 1;
        state.full ||= full;
        state.pending = true;
        this.options.onError?.(state.index.roleId, error);
      })
      .finally(() => {
        state.committedDuringRefresh = undefined;
        state.flight = undefined;
        if (state.pending && !this.closed) this.schedule(state, state.errors ? 2_000 : undefined);
      });
    return state.flight;
  }

  /** Startup shares a cold read. Only an explicit reload may request another scan of a ready index. */
  warm(roleId: string, directory: string): Promise<void> {
    const index = this.ensure(roleId, directory);
    const state = this.roles.get(path.resolve(directory))!;
    if (state.flight) return state.flight;
    return index.ready ? Promise.resolve() : this.refreshNow(state);
  }

  private refreshNow(state: RoleState): Promise<void> {
    if (state.debounce) clearTimeout(state.debounce);
    state.debounce = undefined;
    return this.refresh(state);
  }

  async reload(roleId: string, directory: string, full = false, reference?: string): Promise<void> {
    this.ensure(roleId, directory);
    const state = this.roles.get(path.resolve(directory))!;
    state.epoch += 1;
    state.full ||= full;
    if (state.flight) await state.flight;
    if (full || reference) for (const [file, stamp] of Object.entries(state.inventory)) {
      // Force the explicit full/point request once, then retain successful stamps
      // across the original retry so only failed/changed rows are reparsed.
      if (full || stamp.reference === reference) state.inventory[file] = { ...stamp, fingerprint: "" };
    }
    await this.refreshNow(state);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.unsubscribe();
    this.controller.abort();
    for (const state of this.roles.values()) {
      state.watcher?.close();
      if (state.debounce) clearTimeout(state.debounce);
      if (state.reconcile) clearTimeout(state.reconcile);
    }
    await Promise.all([...this.roles.values()].map(state => state.flight));
    this.roles.clear();
  }
}
