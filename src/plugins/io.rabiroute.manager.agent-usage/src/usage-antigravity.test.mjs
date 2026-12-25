import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readAntigravity } from "./usage-antigravity.mjs";
import { readLogUpdate } from "./usage-cursor.mjs";

async function transcriptFixture(t) {
  const parent = await realpath(tmpdir());
  const home = await mkdtemp(join(parent, "rabi-usage-antigravity-"));
  t.after(async () => {
    assert.equal(dirname(await realpath(home)), parent);
    await rm(home, { recursive: true, force: true });
  });
  return async (session, name, contents) => {
    const dir = join(home, "brain", session, ".system_generated", "logs");
    await mkdir(dir, { recursive: true });
    const file = join(dir, name);
    await writeFile(file, contents);
    return file;
  };
}

const line = overrides => JSON.stringify({
  source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", step_index: 1,
  created_at: "2026-12-01T05:30:00Z", model: "example",
  input_tokens: 19, cache_read_tokens: 300, output_tokens: 6, ...overrides
}) + "\n";

test("Antigravity combines cache and fresh input and identifies the same step in both transcripts", async t => {
  const write = await transcriptFixture(t);
  const full = await write("a", "transcript_full.jsonl", line() + line());
  const compact = await write("a", "transcript.jsonl", line());
  const other = await write("b", "transcript.jsonl", line());
  const health = { invalid: 0 };
  const rows = await readAntigravity(full, health);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    key: rows[0].key, time: Date.parse("2026-12-01T05:30:00Z"), model: "example",
    input: 319, cached: 300, output: 6, cacheWrite: 0
  });
  assert.deepEqual(await readAntigravity(compact, health), rows);
  assert.notEqual((await readAntigravity(other, health))[0].key, rows[0].key);
  assert.equal(health.invalid, 0);
});

test("Antigravity keeps valid steps and reports missing usage across incremental reads", async t => {
  const write = await transcriptFixture(t);
  const old = { input_tokens: undefined, cache_read_tokens: undefined, output_tokens: undefined };
  const path = await write("a", "transcript.jsonl",
    line({ source: "USER" }) + line({ ...old, status: "RUNNING" }) + line({ ...old, status: "ERROR" })
    + line({ ...old, step_index: 2 }) + line({ step_index: 3, input_tokens: -1 })
    + line({ step_index: 4, created_at: "invalid" }) + line());
  const first = await readLogUpdate(path, await stat(path), readAntigravity);
  assert.equal(first.invalid, 3);
  assert.equal(first.events.length, 1);
  await appendFile(path, line({ step_index: 5, cache_read_tokens: 0, model: undefined }));
  const next = await readLogUpdate(path, await stat(path), readAntigravity, first);
  assert.equal(next.append, true);
  assert.equal(next.invalid, 3);
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].input, 19);
  assert.equal(next.events[0].model, "");
  assert.notEqual(next.events[0].key, first.events[0].key);
});
