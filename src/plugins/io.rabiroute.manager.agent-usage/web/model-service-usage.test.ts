import assert from "node:assert/strict";
import { test } from "node:test";
import { readModelUsage, toModelCallRow, uniqueModelCalls } from "./model-service-usage";
import { uncachedInput } from "./usage-client";

test("retains measured media and text tokens, separates cache-unknown input, and counts each model call once", () => {
  const base = { id: "request-1", startedAt: "2026-12-04T16:00:00.000Z", status: "succeeded" };
  const text = toModelCallRow({ ...base, model: "example-text", usage: { inputTokens: 850, cachedTokens: 600, outputTokens: 120 } }, "2026-12-05");
  const media = toModelCallRow({ ...base, id: "request-2", kind: "video", usage: { outputTokens: 550 } }, "2026-12-05");
  const unknownCache = toModelCallRow({ ...base, id: "request-3", usage: { inputTokens: 900, outputTokens: 230 } }, "2026-12-05");
  assert.ok(text && media && unknownCache);
  assert.equal(uniqueModelCalls([text, media, { ...text }, unknownCache]).length, 3);
  assert.equal(uncachedInput(text), 250);
  assert.equal(media.output, 550);
  assert.equal(unknownCache.unknownCacheInput, 900);
  assert.equal(uncachedInput(unknownCache), 0);
  assert.equal(toModelCallRow({ ...base, status: "running" }, "2026-12-05"), undefined);
});

test("paginates the original model-call cursor, uses the selected time zone, and reports missing measurements", async t => {
  const id = "counted-call";
  const samples = [
    { id, startedAt: "2026-12-04T16:03:00Z", status: "succeeded", kind: "llm", usage: { inputTokens: 10 } },
    { id: "unreported", startedAt: "2026-12-04T16:02:00Z", status: "succeeded", kind: "llm", usage: {} }
  ];
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    paths.push(path);
    if (!path.includes("cursor=")) return Response.json({ items: samples, nextCursor: "original cursor" });
    return Response.json({ items: [samples[0], { ...samples[0], id: "previous-day", startedAt: "2026-12-04T15:59:00Z" }], nextCursor: "unused" });
  });
  const snapshot = await readModelUsage(
    { id: "here", instanceId: "here", kind: "host", local: true, status: "online" },
    { from: "2026-12-05", to: "2026-12-05" }, "Asia/Hong_Kong", new AbortController().signal
  );
  assert.equal(snapshot.state, "ready");
  assert.equal(snapshot.unreported, 1);
  assert.deepEqual(snapshot.rows.map(row => row.requestId), [id]);
  assert.equal(snapshot.rows[0].day, "2026-12-05");
  assert.equal(paths.length, 2);
  assert.ok(paths[1].endsWith("cursor=original+cursor"));
});
