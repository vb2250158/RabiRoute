import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentCallHistory, type CallHistoryQuery } from "./agentCallHistory.js";
import { prepareCallHistoryQuery, readCallHistoryPage } from "./agentCallHistoryQuery.js";
import { advanceDeviceSearch, deviceSearchReady, prepareDeviceSearch } from "./agentCallHistorySearch.js";

async function oldHistory(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-device-search-"));
  const history = new AgentCallHistory(root);
  await history.configure(history.configuration());
  await history.close();
  const file = path.join(history.directory, "calls.sqlite");
  let db = new DatabaseSync(file);
  t.after(async () => {
    if (db.isOpen) db.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  db.exec(`DROP TRIGGER device_call_search_insert;
    DROP TRIGGER device_call_search_update;
    DROP TRIGGER device_call_search_delete;
    DROP TABLE device_call_search;
    DROP TABLE device_call_search_progress;`);
  function add(i: number, device = true) {
    const name = "qa-" + i;
    const stamp = new Date(1_730_000_000_000 + i).toISOString();
    db.prepare(`INSERT INTO calls(call_id, started_at, updated_at, source, operation_id, tool_name, status,
        boundary, pathname, request_id, summary, intent, target_key, agent_type, session_id, execution_key)
        VALUES(?, ?, ?, 'http', ?, 'QA-helper', ?, 'server', '/test/path', ?, ?, ?, ?, 'codex', 'session', ?)`)
      .run(name, stamp, stamp, device ? "manager.device-control.execute" : "unrelated",
        i % 4 === 0 ? "failed" : "succeeded", "req-" + i, i % 3 === 0 ? "input.click · sample" : "screen.capture",
        i % 2 ? "打开窗户 🪟" : "Task 100%_done", i % 3 ? "computer:test" : null, i % 7 ? "group-" + Math.floor(i / 3) : null);
  }
  for (let i = 1; i <= 27; ++i) add(i, i !== 7);
  return { root, file, add, get db() { return db; }, reopen() { db.close(); db = new DatabaseSync(file); } };
}

function pages(file: string, query: CallHistoryQuery) {
  const results = [];
  let cursor: string | undefined;
  do {
    const page = readCallHistoryPage(file, prepareCallHistoryQuery({ ...query, cursor }, 90));
    results.push(page);
    cursor = page.nextCursor ?? undefined;
    assert.ok(results.length < 50, "paging must advance");
  } while (cursor);
  return results;
}

test("old, partial and indexed pages agree for terms, groups and filters", async t => {
  const x = await oldHistory(t);
  const cases: CallHistoryQuery[] = [
    { query: "🪟" }, { query: "打开，FAILED", match: "all" }, { query: "sample、打开  sample", match: "any" },
    { query: "100%_dONE", targetKey: "computer:test" }, { query: "req-20", action: "screen.capture" },
    { query: "manager.device-control.execute", controller: "session:codex:session", status: "failed" },
    { query: "QA-helper", from: new Date(1_730_000_000_010).toISOString(), to: new Date(1_730_000_000_014).toISOString() },
    { query: "QA-1", source: "http", sessionId: "session" }, { query: "qa", groupKey: "group-3" },
    { query: "QA,missing", match: "all" }, { query: "not-present" }, {}
  ];
  const all = () => cases.flatMap(q => [undefined, "1" as const].map(grouped =>
    pages(x.file, { ...q, deviceControl: "1", grouped, limit: 3 })));
  const before = all();
  assert.ok(before[0]!.length > 1 && before[1]!.length > 1);
  assert.equal(prepareDeviceSearch(x.db), true);
  assert.equal(advanceDeviceSearch(x.db, 2), true);
  assert.equal(deviceSearchReady(x.db), false);
  assert.deepEqual(all(), before);
  x.reopen();
  assert.equal(prepareDeviceSearch(x.db), true);
  assert.equal(x.db.prepare("SELECT count(*) n FROM device_call_search").get()?.n, 2);
  while (advanceDeviceSearch(x.db, 3)) { /* limited fixture */ }
  assert.equal(deviceSearchReady(x.db), true);
  assert.deepEqual(all(), before);
  x.reopen();
  assert.equal(prepareDeviceSearch(x.db), false);
  assert.deepEqual(all(), before);
});

test("inserts, edits, rollbacks and device membership changes stay atomic during a rebuild", async t => {
  const x = await oldHistory(t);
  prepareDeviceSearch(x.db);
  assert.throws(() => advanceDeviceSearch(x.db, 0), /batch size/);
  advanceDeviceSearch(x.db, 5);
  x.add(31);
  x.db.exec(`UPDATE calls SET intent='改过了' WHERE sequence IN (2,19);
    UPDATE calls SET operation_id='unrelated' WHERE sequence=4;
    UPDATE calls SET operation_id='manager.device-control.execute' WHERE sequence=7;
    DELETE FROM calls WHERE sequence IN (1,26,27);
    BEGIN; UPDATE calls SET intent='rolled-back'; ROLLBACK;`);
  const query = (term: string) => pages(x.file, { deviceControl: "1", query: term, limit: 50 })[0]!.items.map(i => i.callId);
  const source = query("qa");
  assert.equal(source[0], "qa-31");
  assert.ok(source.includes("qa-7") && !source.includes("qa-4"));
  while (advanceDeviceSearch(x.db, 4)) { /* limited fixture */ }
  assert.equal(deviceSearchReady(x.db), true);
  assert.deepEqual(query("qa"), source);
  assert.deepEqual(query("rolled-back"), []);
  assert.deepEqual(query("改过"), ["qa-19", "qa-2"]);
  x.db.exec(`UPDATE calls SET intent='刷新' WHERE sequence=2; DELETE FROM calls WHERE sequence=19;`);
  assert.deepEqual(query("改过"), []);
  assert.deepEqual(query("刷新"), ["qa-2"]);
  assert.equal(x.db.prepare("SELECT count(*) n FROM device_call_search WHERE call_sequence IN (1,4,19,26,27)").get()?.n, 0);
  x.db.exec(`DROP TRIGGER device_call_search_update; UPDATE calls SET intent='触发器' WHERE sequence=2;`);
  assert.equal(deviceSearchReady(x.db), false);
  assert.deepEqual(query("触发器"), ["qa-2"]);
  assert.equal(prepareDeviceSearch(x.db), true);
  while (advanceDeviceSearch(x.db, 8)) { /* limited fixture */ }
  assert.deepEqual(query("触发器"), ["qa-2"]);
});

test("the recorder resumes on open and stops scheduling batches on close", async t => {
  const x = await oldHistory(t);
  for (let i = 40; i < 310; ++i) x.add(i);
  const first = new AgentCallHistory(x.root);
  await first.configure(first.configuration());
  await first.close();
  const next = new AgentCallHistory(x.root);
  try {
    await next.configure(next.configuration());
    const deadline = performance.now() + 5000;
    while (!deviceSearchReady(x.db) && performance.now() < deadline) await new Promise<void>(ok => setImmediate(ok));
    assert.ok(deviceSearchReady(x.db));
    assert.equal(x.db.prepare("SELECT count(*) n FROM device_call_search").get()?.n, 296);
    assert.equal((await next.list({ deviceControl: "1", query: "qa-309" })).items[0]?.callId, "qa-309");
  } finally { await next.close(); }
});

test("a write failure rolls back its span and the next receipt remains durable", async t => {
  const x = await oldHistory(t);
  x.db.exec(`CREATE TRIGGER reject_one BEFORE INSERT ON calls WHEN NEW.call_id='broken'
    BEGIN SELECT RAISE(ABORT, 'rejected test observation'); END;`);
  const history = new AgentCallHistory(x.root);
  const value = { callId: "broken", spanId: "outer", boundary: "tool", source: "sdk",
    operationId: "manager.device-control.execute", startedAt: new Date().toISOString(), status: "succeeded" };
  try {
    await history.configure(history.configuration());
    const exec = t.mock.method(DatabaseSync.prototype, "exec");
    await assert.rejects(history.ingest(value), /transaction failed/);
    assert.equal(x.db.prepare("SELECT count(*) n FROM spans WHERE call_id='broken'").get()?.n, 0);
    const good = { ...value, callId: "next" };
    const receipts = await Promise.all([history.ingest(good), history.ingest(good), history.ingest({ ...good, status: "failed" })]);
    assert.deepEqual(receipts, [{ stored: true }, { stored: true, duplicate: true, conflict: false },
      { stored: true, duplicate: true, conflict: true }]);
    assert.equal(x.db.prepare("SELECT status FROM calls WHERE call_id='next'").get()?.status, "succeeded");
    assert.equal(x.db.prepare("SELECT conflicts FROM recording_state WHERE id=1").get()?.conflicts, 1);
    assert.equal(exec.mock.calls.some(call => /BEGIN|COMMIT/.test(String(call.arguments[0]))), false,
      "transactions ran on the Manager thread");
    exec.mock.restore();
  } finally { await history.close(); }
  x.reopen();
  assert.equal(x.db.prepare("SELECT count(*) n FROM spans WHERE call_id='next'").get()?.n, 1);
});

test("an unrelated table cannot be overwritten by a derived search index", async t => {
  const x = await oldHistory(t);
  x.db.exec("CREATE TABLE device_call_search(payload TEXT); INSERT INTO device_call_search VALUES('unrelated');");
  assert.throws(() => prepareDeviceSearch(x.db), /Unrecognized/);
  assert.equal(deviceSearchReady(x.db), false);
  assert.equal(x.db.prepare("SELECT payload FROM device_call_search").get()?.payload, "unrelated");
  assert.equal(pages(x.file, { query: "qa-27", deviceControl: "1" })[0]?.items[0]?.callId, "qa-27");
});

test("a burst drains before shutdown and a rejected row cannot discard adjacent commits", async t => {
  const x = await oldHistory(t);
  x.db.exec(`CREATE TRIGGER reject_middle BEFORE INSERT ON calls WHEN NEW.call_id='burst-3'
    BEGIN SELECT RAISE(ABORT, 'rejected test observation'); END;`);
  const history = new AgentCallHistory(x.root);
  await history.configure(history.configuration());
  const input = { spanId: "outer", boundary: "server" as const, source: "http",
    operationId: "manager.device-control.execute", startedAt: new Date().toISOString(), status: "succeeded" };
  for (let i = 1; i <= 55; ++i) history.record({ ...input, callId: i === 4 ? "bad id" : "burst-" + i });
  await history.close();
  x.reopen();
  const rows = x.db.prepare("SELECT call_id FROM calls WHERE call_id LIKE 'burst-%' ORDER BY sequence").all();
  assert.deepEqual(rows.map(row => row.call_id),
    Array.from({ length: 55 }, (_, i) => i + 1).filter(i => i !== 3 && i !== 4).map(i => "burst-" + i));
  assert.equal(x.db.prepare("SELECT count(*) n FROM spans WHERE call_id='burst-3'").get()?.n, 0);
  assert.equal(x.db.prepare("SELECT dropped FROM recording_state WHERE id=1").get()?.dropped, 2);
});
