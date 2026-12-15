import assert from "node:assert/strict";
import { test } from "node:test";
import { readSnapshot, type UsageDevice } from "./usage-client";

const device: UsageDevice = { id: "local", instanceId: "local", local: true, kind: "host", status: "online" };
const range = { from: "2026-12-01", to: "2026-12-07" };

test("publishes indexed totals during a refresh and only forces the initial request", async t => {
  const paths: string[] = [];
  const received: number[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    paths.push(path);
    return Response.json({ code: 0, data: {
      state: "ready", refreshing: paths.length === 1, indexedAt: "2026-12-07T12:00:00Z",
      sources: [], rows: [{ input: paths.length }]
    } });
  });
  const result = await readSnapshot(device, range, "UTC", new AbortController().signal, true,
    snapshot => received.push(snapshot.rows[0].input));
  assert.deepEqual(received, [1]);
  assert.equal(result.snapshot?.rows[0].input, 2);
  assert.match(paths[0], /refresh=1/);
  assert.doesNotMatch(paths[1], /refresh=|wait=/);
});

test("leaving the page stops pending preview checks", async t => {
  const request = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ code: 0, data: {
    state: "collecting", refreshing: true, indexedAt: "2026-12-07T12:00:00Z", sources: [], rows: []
  } }));
  await readSnapshot(device, range, "UTC", request.signal, false, () => request.abort());
  assert.equal(fetch.mock.callCount(), 1);
});
