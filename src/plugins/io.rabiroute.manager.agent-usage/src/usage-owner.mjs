import { Worker } from "node:worker_threads";
import { EventEmitter, once } from "node:events";
import { usageRefreshInterval } from "./usage-range.mjs";

export function createUsageOwner(cacheDirectory, startWorker = (url, options) => new Worker(url, options)) {
  const snapshots = new Map();
  let worker;
  let pending;
  let stopped = false;
  let latestIndexedAt;

  function finishPending() {
    const current = pending;
    pending = undefined;
    current?.completion.emit("settled");
  }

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
    finishPending();
  }

  function getWorker() {
    if (worker) return worker;
    const owner = startWorker(new URL("./usage-worker.mjs", import.meta.url), { execArgv: [], workerData: { cacheDirectory } });
    owner.on("message", ({ key, snapshot, failed, progress }) => {
      if (worker !== owner) return;
      if (progress) {
        if (pending?.key !== key && !pending?.previews.has(key)) return;
        const previous = snapshots.get(key);
        if (!previous?.indexedAt || previous.incomplete) store(key, { ...snapshot, incomplete: true });
        return;
      }
      if (pending?.key !== key) return;
      if (failed) {
        store(key, { ...snapshots.get(key), refreshError: true, checkedAt: new Date().toISOString() });
      } else {
        latestIndexedAt = snapshot.indexedAt;
        store(key, snapshot);
      }
      finishPending();
    });
    owner.on("error", () => fail(owner));
    owner.on("exit", () => fail(owner));
    worker = owner;
    return owner;
  }

  const keyForRange = range => `${range.from}/${range.to}/${range.timeZone}`;

  function currentSnapshot(key) {
    const snapshot = snapshots.get(key);
    const state = snapshot?.refreshError ? "unavailable" : snapshot && !snapshot.incomplete ? "ready" : "collecting";
    return { rows: [], sources: [], ...snapshot, state, refreshing: pending?.key === key };
  }

  function needsRefresh(previous, range, time) {
    return !previous || (!previous.refreshError && (previous.incomplete || previous.indexedAt !== latestIndexedAt)) ||
      time - Date.parse(previous.checkedAt) >= (previous.refreshError ? 60000 : usageRefreshInterval(range, time));
  }

  function read(range, refresh = false) {
    const key = keyForRange(range);
    const previous = snapshots.get(key);
    const recheck = refresh || needsRefresh(previous, range, Date.now());
    if (pending && pending.key !== key && recheck) {
      // The default week may still be scanning when the user selects a month.
      // Serve an indexed preview without starting another filesystem scan.
      if (!previous && !pending.previews.has(key) && pending.previews.size < 12) {
        pending.previews.add(key);
        worker.postMessage({ key, range, preview: true });
      }
      return { ...currentSnapshot(key), state: "collecting" };
    }
    if (!stopped && !pending && recheck) {
      try {
        pending = { key, previews: new Set(), completion: new EventEmitter().setMaxListeners(0) };
        getWorker().postMessage({ key, range, refresh });
      } catch {
        store(key, { ...previous, refreshError: true, checkedAt: new Date().toISOString() });
        finishPending();
      }
    }
    return currentSnapshot(key);
  }

  return {
    read,
    async readSettled(range, refresh, signal) {
      const key = keyForRange(range);
      while (!stopped) {
        signal?.throwIfAborted();
        const snapshot = read(range, refresh);
        const current = pending;
        if (!current || (!snapshot.refreshing && !refresh && !needsRefresh(snapshots.get(key), range, Date.now()))) return snapshot;
        await once(current.completion, "settled", { signal });
        if (current.key === key) return currentSnapshot(key);
      }
      return currentSnapshot(key);
    },
    async stop() {
      stopped = true;
      const active = worker;
      worker = undefined;
      finishPending();
      if (active) await active.terminate();
    }
  };
}
