import { Worker } from "node:worker_threads";

const refreshIntervalMs = 60000;

export function createUsageOwner() {
  const snapshots = new Map();
  let worker;
  let pending;
  let stopped = false;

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
    const owner = new Worker(new URL("./usage-worker.mjs", import.meta.url), { execArgv: [] });
    owner.on("message", ({ key, snapshot, failed, progress }) => {
      if (worker !== owner || pending?.key !== key) return;
      if (progress) {
        store(key, { ...snapshot, incomplete: true });
        return;
      }
      pending = undefined;
      if (failed) {
        store(key, { ...snapshots.get(key), refreshError: true, checkedAt: new Date().toISOString() });
      } else {
        store(key, snapshot);
      }
    });
    owner.on("error", () => fail(owner));
    owner.on("exit", () => fail(owner));
    worker = owner;
    return owner;
  }

  return {
    read(range) {
      const key = `${range.from}/${range.to}/${range.timeZone}`;
      const previous = snapshots.get(key);
      const expired = !previous || Date.now() - Date.parse(previous.checkedAt) >= refreshIntervalMs;
      if (!stopped && expired && !pending) {
        try {
          pending = { key };
          getWorker().postMessage({ key, range });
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
