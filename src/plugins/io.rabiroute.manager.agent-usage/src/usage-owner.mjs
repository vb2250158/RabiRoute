import { Worker } from "node:worker_threads";
import { usageRefreshInterval } from "./usage-range.mjs";

export function createUsageOwner(cacheDirectory) {
  const snapshots = new Map();
  let worker;
  let pending;
  let stopped = false;
  let latestIndexedAt;

  function store(key, value) {
    snapshots.delete(key);
    snapshots.set(key, value);
    if (snapshots.size > 12) snapshots.delete(snapshots.keys().next().value);
  }

  function fail(owner) {
    if (worker !== owner) return;
    worker = undefined;
    if (!pending) return;
    store(pending.key, {
      ...snapshots.get(pending.key), refreshError: true, checkedAt: new Date().toISOString()
    });
    pending = undefined;
  }

  function getWorker() {
    if (worker) return worker;
    const owner = new Worker(new URL("./usage-worker.mjs", import.meta.url), { execArgv: [], workerData: { cacheDirectory } });
    owner.on("message", ({ key, snapshot, failed, progress }) => {
      if (worker !== owner || pending?.key !== key) return;
      if (progress) {
        const previous = snapshots.get(key);
        if (!previous?.indexedAt || previous.incomplete) store(key, { ...snapshot, incomplete: true });
        return;
      }
      pending = undefined;
      if (failed) {
        store(key, { ...snapshots.get(key), refreshError: true, checkedAt: new Date().toISOString() });
      } else {
        latestIndexedAt = snapshot.indexedAt;
        store(key, snapshot);
      }
    });
    owner.on("error", () => fail(owner));
    owner.on("exit", () => fail(owner));
    worker = owner;
    return owner;
  }

  return {
    read(range, refresh = false) {
      const key = `${range.from}/${range.to}/${range.timeZone}`;
      const previous = snapshots.get(key);
      const now = Date.now();
      const expired = !previous || (!previous.refreshError && previous.indexedAt !== latestIndexedAt) ||
        now - Date.parse(previous.checkedAt) >= (previous.refreshError ? 60000 : usageRefreshInterval(range, now));
      if (!stopped && (refresh || expired) && !pending) {
        try {
          pending = { key };
          getWorker().postMessage({ key, range, refresh });
        } catch {
          pending = undefined;
          store(key, { ...previous, refreshError: true, checkedAt: new Date().toISOString() });
        }
      }
      const snapshot = snapshots.get(key);
      const state = snapshot?.refreshError ? "unavailable" : snapshot && !snapshot.incomplete ? "ready" : "collecting";
      return { rows: [], sources: [], ...snapshot, state, refreshing: pending?.key === key };
    },
    async stop() {
      stopped = true;
      const active = worker;
      worker = undefined;
      pending = undefined;
      if (active) await active.terminate();
    }
  };
}
