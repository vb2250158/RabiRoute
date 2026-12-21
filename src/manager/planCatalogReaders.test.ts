import assert from "node:assert/strict";
import test from "node:test";
import { PlanCatalogReaders } from "./planCatalogReaders.js";

test("catalog slots and physical readers have separate bounds", async () => {
  let created = 0, stopped = 0;
  const removed: string[] = [];
  const readers = new PlanCatalogReaders(2, 3, () => ({
    id: ++created,
    async run(task: { type: "role_plan_release"; roleDir: string }) { removed.push(task.roleDir); },
    async stop() { stopped++; }
  }));
  const entries = Array.from({ length: readers.maxRoles }, (_, i) => readers.acquire("role-" + i));
  assert.equal(created, 2);
  assert.deepEqual(entries.map(entry => entry.pool.id), [1, 2, 1, 2, 1, 2]);
  assert.throws(() => readers.acquire("overflow"), /CAPACITY/);
  await Promise.all([entries[2].release(), entries[2].release()]);
  assert.deepEqual(removed, ["role-2"]);
  assert.equal(stopped, 0);
  const next = readers.acquire("next");
  assert.equal(next.pool.id, entries[2].pool.id);
  await Promise.all([next, ...entries].map(entry => entry.release()));
  assert.equal(stopped, 2);
});

test("a failed cleanup keeps its slot until the role can be released", async () => {
  let fail = true;
  const readers = new PlanCatalogReaders(1, 2, () => ({
    async run() { if (fail) throw new Error("failed to close watchers"); },
    async stop() {}
  }));
  const first = readers.acquire("first"), second = readers.acquire("second");
  await assert.rejects(first.release(), /failed to close/);
  assert.throws(() => readers.acquire("overflow"), /CAPACITY/);
  fail = false;
  await first.release();
  const replacement = readers.acquire("replacement");
  assert.equal(replacement.pool, second.pool);
  await replacement.release();
  await second.release();
});

test("releasing a group waits for confirmed shutdown while its pending role cleanup is cancelled", async () => {
  let interrupt!: (reason: Error) => void;
  let finish!: () => void;
  let stops = 0;
  const readers = new PlanCatalogReaders(1, 3, () => ({
    run() { return new Promise<void>((_, reject) => { interrupt = reject; }); },
    stop() {
      stops++;
      interrupt(new Error("stopping"));
      return new Promise<void>(resolve => { finish = resolve; });
    }
  }));
  const a = readers.acquire("a"), b = readers.acquire("b");
  let released = 0;
  const stopping = Promise.all([a.release(), b.release()].map(result => result.then(() => released++)));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stops, 1);
  assert.equal(released, 0);
  assert.throws(() => readers.acquire("overflow"), /CAPACITY/);
  finish();
  await stopping;
  assert.equal(released, 2);
});

test("retirement failure can be retried without reusing an unconfirmed process", async () => {
  let stops = 0;
  const readers = new PlanCatalogReaders(1, 2, () => ({
    async run() {},
    async stop() { if (++stops === 1) throw new Error("unconfirmed"); }
  }));
  const owner = readers.acquire("original");
  await assert.rejects(owner.release(), /unconfirmed/);
  assert.throws(() => readers.acquire("overflow"), /CAPACITY/);
  await owner.release();
  const next = readers.acquire("next");
  assert.notEqual(next.pool, owner.pool);
  await next.release();
});
