import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createUsageOwner } from "./usage-owner.mjs";
import { usageOperation } from "./usage-operation.mjs";

const range = { from: "2026-12-01", to: "2026-12-01", timeZone: "UTC" };
const anotherRange = { ...range, to: "2026-12-02" };

function fixture(t) {
  const jobs = [];
  const worker = new EventEmitter();
  worker.postMessage = job => jobs.push(job);
  worker.terminate = async () => {};
  const owner = createUsageOwner(undefined, () => worker);
  t.after(() => owner.stop());
  const settled = (job, failed = false) => worker.emit("message", { key: job.key, failed, snapshot: {
    rows: [{ day: job.range.from, input: 10 }], sources: [], checkedAt: new Date().toISOString(), indexedAt: new Date().toISOString()
  } });
  return { owner, worker, jobs, settled };
}

test("returns a preview immediately for old clients and wakes concurrent readers on the same worker completion", async t => {
  const { owner, jobs, settled } = fixture(t);
  const operation = usageOperation(owner);
  const first = await operation.handler({ query: range });
  assert.equal(first.body.data.state, "collecting");
  assert.equal(first.body.data.refreshing, true);
  const request = operation.handler({ query: { ...range, wait: "1" } });
  const second = owner.readSettled(range, false);
  assert.equal(jobs.length, 1);
  settled(jobs[0]);
  assert.equal((await request).body.data.rows[0].input, 10);
  assert.equal((await second).state, "ready");
  assert.equal((await owner.readSettled(range, false)).state, "ready");
  assert.equal(jobs.length, 1);
});

test("abort releases a queued reader, a second range starts after completion, and failure settles the waiter", async t => {
  const { owner, jobs, settled } = fixture(t);
  const first = owner.readSettled(range, false);
  const signal = new AbortController();
  const dropped = owner.readSettled(anotherRange, true, signal.signal);
  const second = owner.readSettled(anotherRange, false);
  signal.abort();
  await assert.rejects(dropped, { name: "AbortError" });
  settled(jobs[0]);
  assert.equal((await first).state, "ready");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(jobs.length, 3);
  assert.equal(jobs[1].preview, true);
  assert.deepEqual(jobs[2].range, anotherRange);
  assert.equal(jobs[2].refresh, false);
  settled(jobs[2], true);
  assert.equal((await second).state, "unavailable");
});

test("a second range previews its own cached days while a scan runs and still obtains final totals", t => {
  const { owner, worker, jobs, settled } = fixture(t);
  owner.read(range);
  owner.read(anotherRange);
  const indexedAt = new Date().toISOString();
  worker.emit("message", { key: jobs[1].key, progress: true, snapshot: {
    indexedAt, checkedAt: indexedAt, rows: [{ input: 7 }], sources: []
  } });
  assert.equal(owner.read(anotherRange).rows[0].input, 7);
  assert.equal(owner.read(range).rows.length, 0);
  assert.equal(jobs.length, 2);
  settled(jobs[0]);
  assert.equal(owner.read(anotherRange).refreshing, true);
  settled(jobs[2]);
  assert.equal(owner.read(anotherRange).rows[0].input, 10);
});
