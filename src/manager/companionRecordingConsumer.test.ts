import assert from "node:assert/strict";
import test from "node:test";
import { CompanionRecordingConsumer, type CompanionRecordingPage } from "./companionRecordingConsumer.js";

test("a slow companion catches up after recording the exact expired range, keeping readable media ahead of ASR", async () => {
  const pages: CompanionRecordingPage[] = [
    { cursor: { through: 0, at_s: 0 }, items: [], expired_range: { start_s: 0, end_s: 24 }, acknowledge_through: 8 },
    { cursor: { through: 8, at_s: 24 }, items: [{ seq: 9, start_s: 24, end_s: 27, state: "ready", asr: { status: "pending" } }], acknowledge_through: 9 },
    { cursor: { through: 9, at_s: 27 }, items: [{ seq: 10, start_s: 27, end_s: 30, state: "gap", reason: "source_interrupted" }], acknowledge_through: 10 },
    { cursor: { through: 10, at_s: 30 }, items: [] },
  ];
  const received: unknown[] = [];
  const consumer = new CompanionRecordingConsumer({
    read: async () => pages.shift()!,
    expired: async (range, through) => { received.push({ range, through }); },
    part: async part => { received.push(part); },
    acknowledge: async through => { received.push(through); return {through}; },
  });
  await consumer.drain(new AbortController().signal);
  assert.deepEqual(received, [
    { range: { start_s: 0, end_s: 24 }, through: 8 }, 8,
    { seq: 9, start_s: 24, end_s: 27, state: "ready", asr: { status: "pending" } }, 9,
    { seq: 10, start_s: 27, end_s: 30, state: "gap", reason: "source_interrupted" }, 10,
  ]);
});

test("failed consumption keeps the cursor, and a lost acknowledgement does not apply the same offered part twice", async () => {
  let confirmed = 0, applications = 0, acknowledgements = 0;
  const consumer = new CompanionRecordingConsumer({
    read: async () => confirmed ? { cursor: { through: 1, at_s: 3 }, items: [] }
      : { cursor: { through: 0, at_s: 0 }, items: [{ seq: 1, start_s: 0, end_s: 3, state: "ready" }], acknowledge_through: 1 },
    expired: async () => { assert.fail("unexpected expired part"); },
    part: async () => { if (++applications === 1) throw new Error("busy"); },
    acknowledge: async through => {
      if (++acknowledgements === 1) throw new Error("lost receipt");
      confirmed = through;
      return {through};
    },
  });
  const signal = new AbortController().signal;
  await assert.rejects(consumer.drain(signal), /busy/);
  assert.equal(acknowledgements, 0);
  await assert.rejects(consumer.drain(signal), /lost receipt/);
  await consumer.drain(signal);
  assert.equal(confirmed, 1);
  assert.equal(applications, 2);
  assert.equal(acknowledgements, 2);
});
