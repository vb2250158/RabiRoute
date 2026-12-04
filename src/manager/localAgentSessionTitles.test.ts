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
