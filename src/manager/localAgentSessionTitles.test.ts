import assert from "node:assert/strict";
import test from "node:test";
import { LocalAgentSessionTitles, type AgentSessionTitleChange } from "./localAgentSessionTitles.js";

test("a warm title returns before its refresh completes and concurrent reads share the lookup", async t => {
  const changes: AgentSessionTitleChange[] = [];
  const cache = new LocalAgentSessionTitles({ foregroundMs: 60_000, refreshMs: 1_000, refreshIntervalMs: 0,
    onChanged: change => changes.push(change) });
  t.after(() => cache.stop());
  const lookup = (read: Parameters<typeof cache.resolve>[3]) => cache.resolve("codex", "task-id", "", read);
  await cache.resolve("codex", "task-id", "", async () => ({ id: "task-id", title: "Previous title" }), true);

  let reads = 0;
  let allowRefresh!: () => void;
  const blocked = new Promise<void>(resolve => { allowRefresh = resolve; });
  const read = async () => {
    reads++;
    await blocked;
    return { id: "task-id", title: "New title" };
  };
  const cold = await cache.resolve("codex", "cold-id", "", async () => {
    await blocked;
    return { id: "cold-id", title: "cold-id" };
  });
  assert.deepEqual(cold, { title: undefined });
  const deliveries = await Promise.all([lookup(read), lookup(read)]);
  assert.deepEqual(deliveries, [{ title: "Previous title" }, { title: "Previous title" }]);
  const verified = cache.resolve("codex", "task-id", "", read, true);
  allowRefresh();
  assert.equal((await verified).title, "New title");
  assert.equal(reads, 1);
  assert.deepEqual(changes.map(change => change.title), ["Previous title", "New title"]);
});

test("stopping title refreshes only cancels outstanding reads and never starts a late one", async () => {
  const cache = new LocalAgentSessionTitles({ foregroundMs: 2_000, refreshMs: 5_000 });
  let complete!: AbortSignal;
  await cache.resolve("codex", "done", "", async signal => {
    complete = signal;
    return { id: "done", title: "Complete" };
  }, true);
  let started!: (signal: AbortSignal) => void;
  const active = new Promise<AbortSignal>(resolve => { started = resolve; });
  const wait = cache.resolve("codex", "pending", "", signal => new Promise((_, reject) => {
    started(signal);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }), true);
  const pending = await active;
  await cache.stop();
  await wait;
  assert.equal(complete.aborted, false);
  assert.equal(pending.aborted, true);
  let calls = 0;
  await cache.resolve("codex", "late", "", async () => { calls++; return { id: "late", title: "Late" }; }, true);
  assert.equal(calls, 0);
});
