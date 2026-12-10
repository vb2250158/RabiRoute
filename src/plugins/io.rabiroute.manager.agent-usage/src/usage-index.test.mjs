import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import * as compression from "node:zlib";
import { createUsageIndex } from "./usage-index.mjs";
import { parseUsageRange } from "./usage-range.mjs";

test("calendar range spans the real local day across daylight saving", () => {
  const range = parseUsageRange({ from: "2026-03-08", to: "2026-03-08", timeZone: "America/New_York" });
  assert.equal(range.end - range.start, 23 * 3600000);
  assert.equal(parseUsageRange({ from: "2026-02-30", to: "2026-03-03", timeZone: "UTC" }), null);
  assert.equal(parseUsageRange({ from: "2026-01-01", to: "2026-06-30", timeZone: "UTC" }), null);
});

test("index deduplicates archived Codex and separates DSH inherited history, cache and actual model", async t => {
  const home = await mkdtemp(join(tmpdir(), "rabi-usage-index-"));
  const index = createUsageIndex({ home, env: {} });
  t.after(async () => { index.close(); await rm(home, { recursive: true, force: true }); });
  const now = new Date();
  const time = now.toISOString();
  const day = time.slice(0, 10);
  const range = parseUsageRange({ from: day, to: day, timeZone: "UTC" });
  const codexFile = join(home, ".codex", "sessions", "rollout.jsonl");
  async function write(path, bytes) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  const jsonLine = obj => JSON.stringify(obj) + "\n";
  const token = { input_tokens: 100, cached_input_tokens: 65, output_tokens: 10, total_tokens: 110 };
  const codex = [
    { type: "session_meta", payload: { id: "example" } },
    { type: "turn_context", payload: { model: "example-codex" } },
    { timestamp: time, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: token, last_token_usage: token } } },
    { timestamp: time, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: token, last_token_usage: token } } }
  ].map(jsonLine).join("");
  await write(codexFile, codex);
  await write(join(home, ".codex", "archived_sessions", "rollout.jsonl"), codex);
  const assistant = seq => ({
    type: "assistant/message", time: now.valueOf(), seq,
    data: { turn: seq, step: 0, usage: { inputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 5, outputTokens: 8 } }
  });
  const dsh = [
    assistant(1), { type: "session/end-seed", data: { inherited: true } },
    { type: "model/selection", data: { model: { id: "example-dsh" } } },
    assistant(2), { type: "session/end-seed", data: {} }, assistant(3)
  ];
  const compressed = dsh.map(item => compression.zstdCompressSync(Buffer.from(jsonLine(item))));
  await write(join(home, ".dsh", "sessions", "example", "session.v4.jsonl.zstd"), Buffer.concat(compressed));
  await write(join(home, ".workbuddy", "projects", "example.jsonl"), '{"rawUsage": invalid}\n');
  const summary = await index.query(range);
  assert.deepEqual(summary.rows.map(({ agent, model, input, cached, output, cacheWrite, requests }) =>
    [agent, model, input, cached, output, cacheWrite, requests]).sort(), [
    ["Codex", "example-codex", 100, 65, 10, 0, 1],
    ["DSH", "example-dsh", 130, 80, 16, 10, 2]
  ]);
  assert.equal(summary.sources.find(source => source.agent === "WorkBuddy").state, "partial");
  assert.equal(summary.sources.find(source => source.agent === "Claude Code").state, "missing");

  await appendFile(codexFile, jsonLine({
    timestamp: time, type: "event_msg", payload: { type: "token_count",
      info: { total_token_usage: { input_tokens: 140, cached_input_tokens: 65, output_tokens: 14, total_tokens: 154 } } }
  }));
  const refreshed = await index.query(range, Date.now() + 61000);
  assert.equal(refreshed.rows.find(row => row.agent === "Codex").input, 140);
});
