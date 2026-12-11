import test from "node:test";
import assert from "node:assert/strict";
import { deliverAmpMessage, type AmpDeliveryDeps, type AmpDeliveryOptions } from "./ampDelivery.js";
import { ampThreadEntries, emptyAmpThreadLedger, recordAmpThreadDelivery, reserveAmpThread } from "./ampThreads.js";
import type { AmpThreadEntry, AmpThreadLedger } from "./ampThreads.js";

const THREAD_ID = "T-abc123-def456";

type Harness = {
  ledger: AmpThreadLedger;
  executions: Array<{ message: string; threadId: string }>;
  creates: number;
  records: Array<{ threadId: string; deliveredAt: string }>;
  events: string[];
  deps: AmpDeliveryDeps;
};

function harness(options: { created?: string; failExecuteTimes?: number; entries?: AmpThreadEntry[] } = {}): Harness {
  const ledger = emptyAmpThreadLedger();
  for (const item of options.entries ?? []) ledger.threads[item.threadId] = item;
  const executions: Array<{ message: string; threadId: string }> = [];
  const records: Array<{ threadId: string; deliveredAt: string }> = [];
  const events: string[] = [];
  const state: Harness = { ledger, executions, creates: 0, records, events, deps: {} };
  const deps: AmpDeliveryDeps = {
    createThread: async () => {
      state.creates += 1;
      events.push("create");
      return options.created ?? "T-new999";
    },
    execute: async (message, target) => {
      events.push("execute");
      executions.push({ message, threadId: target.threadId });
      if (executions.length <= (options.failExecuteTimes ?? 0)) throw new Error("turn failed");
    },
    readEntries: async () => ampThreadEntries(state.ledger),
    reserveThread: async record => {
      events.push("reserve");
      state.ledger = reserveAmpThread(state.ledger, record);
    },
    recordDelivery: async record => {
      events.push("record");
      records.push({ threadId: record.threadId, deliveredAt: record.deliveredAt });
      state.ledger = recordAmpThreadDelivery(state.ledger, record);
    },
    now: () => new Date("2026-12-09T00:00:00.000Z")
  };
  (state as { deps: AmpDeliveryDeps }).deps = deps;
  return state;
}

function options(state: Harness, env: AmpDeliveryOptions["env"]): AmpDeliveryOptions {
  return { env, deps: state.deps };
}

test("two consecutive deliveries into a bound thread reuse the same thread and never create", async () => {
  const state = harness();
  const env = { threadId: THREAD_ID, threadName: "Rabi" };

  const first = await deliverAmpMessage("first", options(state, env));
  const second = await deliverAmpMessage("second", options(state, env));

  assert.equal(first.mode, "resume");
  assert.equal(first.reason, "id");
  assert.deepEqual(second, first);
  assert.deepEqual(state.executions.map(item => item.threadId), [THREAD_ID, THREAD_ID]);
  assert.equal(state.creates, 0);
  assert.deepEqual(state.records.map(item => item.threadId), [THREAD_ID, THREAD_ID]);
});

test("an unbound Route mints one thread, then the ledger keeps the next delivery on it", async () => {
  const state = harness({ created: "T-minted123" });

  const first = await deliverAmpMessage("first", options(state, {}));
  const second = await deliverAmpMessage("second", options(state, {}));

  assert.equal(first.mode, "create");
  assert.equal(first.reason, "no-id");
  assert.equal(first.threadId, "T-minted123");
  assert.equal(second.mode, "resume");
  assert.equal(second.reason, "route-latest");
  assert.equal(second.threadId, "T-minted123");
  assert.equal(state.creates, 1, "a second delivery must not create another thread");
  assert.deepEqual(state.executions.map(item => item.threadId), ["T-minted123", "T-minted123"]);
  assert.deepEqual(state.events.slice(0, 4), ["create", "reserve", "execute", "record"]);
});

test("a failed first turn keeps the created thread so a retry does not create a second one", async () => {
  const state = harness({ created: "T-minted456", failExecuteTimes: 1 });
  await assert.rejects(() => deliverAmpMessage("first", options(state, {})), /turn failed/);
  assert.equal(state.creates, 1);
  assert.equal(state.ledger.threads["T-minted456"]!.deliveries, 0);
  assert.equal(state.ledger.threads["T-minted456"]!.updatedAt, "");

  const retried = await deliverAmpMessage("retry", options(state, {}));
  assert.equal(retried.mode, "resume");
  assert.equal(retried.threadId, "T-minted456");
  assert.equal(state.creates, 1);
  assert.equal(state.ledger.threads["T-minted456"]!.deliveries, 1);
});

test("a saved name resolves to the newest matching thread, and a tie stops with candidates", async () => {
  const newest = harness({
    entries: [
      { threadId: "T-old111", name: "Rabi", updatedAt: "2026-12-01T00:00:00.000Z", deliveries: 1 },
      { threadId: "T-new222", name: "Rabi", updatedAt: "2026-12-05T00:00:00.000Z", deliveries: 1 }
    ]
  });
  const resolved = await deliverAmpMessage("hello", options(newest, { threadName: "Rabi" }));
  assert.equal(resolved.mode, "resume");
  assert.equal(resolved.reason, "name");
  assert.equal(resolved.threadId, "T-new222");

  const tied = harness({
    entries: [
      { threadId: "T-aaa111", name: "Rabi", updatedAt: "2026-12-05T00:00:00.000Z", deliveries: 1 },
      { threadId: "T-bbb222", name: "Rabi", updatedAt: "2026-12-05T00:00:00.000Z", deliveries: 1 }
    ]
  });
  await assert.rejects(
    () => deliverAmpMessage("hello", options(tied, { threadName: "Rabi" })),
    /匹配到多个 Amp 线程|更新时间并列/
  );
  assert.equal(tied.executions.length, 0);
});

test("an invalid saved ID falls back to name or creation instead of being used verbatim", async () => {
  const state = harness({ created: "T-minted789" });
  const outcome = await deliverAmpMessage("hello", options(state, { threadId: "T-", threadName: "Rabi" }));
  assert.equal(outcome.mode, "create");
  assert.equal(outcome.threadId, "T-minted789");
  assert.equal(state.executions[0]!.threadId, "T-minted789");
});

test("a pasted thread URL is normalized to the bound thread ID", async () => {
  const state = harness();
  const outcome = await deliverAmpMessage("hello", options(state, { threadId: `https://ampcode.com/threads/${THREAD_ID}` }));
  assert.equal(outcome.threadId, THREAD_ID);
  assert.equal(state.executions[0]!.threadId, THREAD_ID);
});

test("an unusable create result is reported instead of being executed", async () => {
  const state = harness({ created: "not-a-thread-id" });
  await assert.rejects(() => deliverAmpMessage("hello", options(state, {})), /无法识别的线程 ID/);
  assert.equal(state.executions.length, 0);
});

test("a Route that cannot create threads reports the missing binding", async () => {
  const deps: AmpDeliveryDeps = {
    execute: async () => undefined,
    readEntries: async () => [],
    recordDelivery: async () => undefined
  };
  await assert.rejects(() => deliverAmpMessage("hello", { env: {}, deps }), /尚未绑定 Amp 线程/);
});
