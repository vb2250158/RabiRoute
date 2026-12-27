import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { watchDesktopQuotaEvents } from "./desktopQuotaEvents.js";

const event = "event: account/rateLimits/updated targeted_connections=1";
const target = "codex_app_server::outgoing_message";
const now = () => Math.floor(Date.now() / 1000);
const owner = (pid: number) => ({ backendPid: pid, backendStarted: new Date((now() - 3) * 1000).toISOString() });

async function until(check: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!check() && Date.now() < deadline) await wait(10);
  assert.ok(check(), "expected a change after the WAL commit");
}

function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), "quota-event-fixture-"));
  const abort = new AbortController();
  const connections: DatabaseSync[] = [];
  t.after(() => {
    abort.abort();
    for (const db of connections) db.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  function database(version: number) {
    const db = new DatabaseSync(path.join(home, "logs_" + version + ".sqlite"));
    connections.push(db);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE logs(id INTEGER PRIMARY KEY, ts INTEGER, process_uuid TEXT, target TEXT, feedback_log_body TEXT)");
    const insert = db.prepare("INSERT INTO logs VALUES(NULL, ?, ?, ?, ?)");
    return {
      db,
      add(pid: number, body = event, source = target, timestamp = now()) {
        insert.run(timestamp, "pid:" + pid + ":sample", source, body);
      }
    };
  }
  let calls = 0, discoveries = 0, pid = 45;
  function start(overrides: Partial<Parameters<typeof watchDesktopQuotaEvents>[0]> = {}) {
    return watchDesktopQuotaEvents({
      home, signal: abort.signal, coalesceMs: 25,
      discover: async () => { discoveries++; return owner(pid); },
      alive: candidate => candidate === pid,
      onUpdate: () => { calls++; }, ...overrides
    });
  }
  return { home, abort, database, start, changePid: (value: number) => { pid = value; },
    calls: () => calls, discoveries: () => discoveries };
}

test("ignores history, unrelated messages, other hosts and stale PID events, coalesces bursts", async t => {
  const f = fixture(t);
  const log = f.database(2);
  log.add(45);
  f.start();
  log.add(45, "event: account/rateLimits/read");
  log.add(45, event + " private", "other");
  log.add(45, "event: account/rateLimits/updatedElse");
  writeFileSync(path.join(f.home, "unrelated"), "ignored");
  await wait(140);
  assert.equal(f.discoveries(), 0);
  log.add(450);
  log.add(45, event, target, now() - 60);
  await until(() => f.discoveries() === 1);
  assert.equal(f.calls(), 0);
  for (let i = 0; i < 80; i++) log.add(45);
  await until(() => f.calls() > 0);
  await wait(130);
  assert.equal(f.calls(), 1);
  assert.equal(f.discoveries(), 1);
  log.add(45);
  await until(() => f.calls() === 2);
});

test("follows a replaced Desktop, new log versions and row sequence resets", async t => {
  const f = fixture(t);
  const old = f.database(2);
  f.start();
  old.add(45);
  await until(() => f.calls() === 1);
  f.changePid(56);
  old.add(45);
  await until(() => f.discoveries() === 2);
  assert.equal(f.calls(), 1);
  old.add(56);
  await until(() => f.calls() === 2);
  const log = f.database(10);
  log.add(56);
  log.add(56);
  await until(() => f.calls() === 3);
  old.add(56);
  await wait(150);
  assert.equal(f.calls(), 3);
  log.db.exec("DELETE FROM logs");
  log.add(56);
  await until(() => f.calls() === 4);
});

test("missing logs, transient owner failure and a throwing consumer do not lose later changes", async t => {
  const f = fixture(t);
  let attempts = 0, callbacks = 0;
  const stop = f.start({
    discover: async () => { if (++attempts < 2) throw Error("not ready"); return owner(45); },
    onUpdate() { callbacks++; throw Error("consumer failed"); }
  });
  const log = f.database(2);
  log.add(45);
  await until(() => callbacks === 1);
  log.add(45);
  await until(() => callbacks === 2);
  stop();
  stop();
  log.add(45);
  await wait(100);
  assert.equal(callbacks, 2);
});

test("after sleep, resolve a stale owner even if Windows reports the old PID as live", async t => {
  const f = fixture(t);
  const log = f.database(2);
  let clock = Date.now();
  f.start({ now: () => clock, alive: () => true });
  log.add(45);
  await until(() => f.calls() === 1);
  f.changePid(47);
  clock += 90_000;
  log.add(47);
  await until(() => f.calls() === 2);
  assert.equal(f.discoveries(), 2);
  log.add(45);
  await wait(100);
  assert.equal(f.calls(), 2);
  assert.equal(f.discoveries(), 2);
});

test("shutdown while resolving Desktop suppresses late notifications", async t => {
  const f = fixture(t);
  const log = f.database(2);
  let resolve!: (value: ReturnType<typeof owner>) => void;
  f.start({ discover: () => new Promise(done => { resolve = done; }) });
  log.add(45);
  await until(() => !!resolve);
  f.abort.abort();
  resolve(owner(45));
  f.start();
  log.add(45);
  await wait(100);
  assert.equal(f.calls(), 0);
  assert.equal(f.discoveries(), 0);
});
