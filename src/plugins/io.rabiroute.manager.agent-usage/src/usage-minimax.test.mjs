import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readMiniMax } from "./usage-minimax.mjs";

const midnight = Date.parse("2026-03-08T00:00:00+08:00");

function ledger(t) {
  const parent = realpathSync(tmpdir());
  const home = mkdtempSync(join(parent, "rabi-usage-minimax-"));
  const directory = join(home, ".minimax", "v2", "sqlite");
  mkdirSync(directory, { recursive: true });
  const file = join(directory, "runtime-state.sqlite");
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    assert.equal(dirname(realpathSync(home)), parent);
    rmSync(home, { recursive: true });
  });
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE local_runtime_token_usage (
      id INTEGER PRIMARY KEY, session_id TEXT, turn_id TEXT, ts INTEGER, model TEXT,
      input_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
      output_tokens INTEGER, reasoning_tokens INTEGER, raw TEXT
    )`);
  const insert = db.prepare("INSERT INTO local_runtime_token_usage VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  return { home, file, insert };
}

test("MiniMax Code counts each ledger entry once, including calls in one turn and child tasks", t => {
  const { file, insert } = ledger(t);
  insert.run("main", "turn", midnight - 1, "older", 3, 0, 0, 1, 0, null);
  for (let i = 0; i < 2; i++) {
    insert.run("main", "turn", midnight, "provider/model", 3, 50, 4, 6, 0, '{"totalTokens":63}');
  }
  insert.run("child", null, midnight + 1, null, 10, 0, 0, 3, 0, null);
  const health = { invalid: 0 };
  const rows = readMiniMax(file, health, midnight);
  assert.equal(health.invalid, 0);
  assert.equal(new Set(rows.map(row => row.key)).size, 3);
  assert.deepEqual(rows.map(({ key, ...row }) => row), [
    { time: midnight, model: "provider/model", input: 57, cached: 50, cacheWrite: 4, output: 6 },
    { time: midnight, model: "provider/model", input: 57, cached: 50, cacheWrite: 4, output: 6 },
    { time: midnight + 1, model: "", input: 10, cached: 0, cacheWrite: 0, output: 3 }
  ]);
  assert.deepEqual(readMiniMax(file, health, midnight), rows);
  assert.equal(readMiniMax(file, health).length, 4);
});

test("MiniMax Code keeps valid calls around a bad row and includes separate reasoning once", t => {
  const { file, insert } = ledger(t);
  insert.run("main", "turn", midnight, "m", 3, 4, 5, 6, 2, '{"totalTokens":20}');
  insert.run("main", "turn", midnight, "m", -2, 1, 0, 4, 0, null);
  insert.run("main", "turn", midnight, "m", 0, 0, 0, 0, 0, null);
  insert.run("main", "turn", midnight, "m", 1, 2, 0, 0, 3, null);
  const health = { invalid: 0 };
  const rows = readMiniMax(file, health);
  assert.equal(health.invalid, 1);
  assert.deepEqual(rows.map(row => [row.input, row.cached, row.cacheWrite, row.output]), [
    [12, 4, 5, 8], [3, 2, 0, 3]
  ]);
});
