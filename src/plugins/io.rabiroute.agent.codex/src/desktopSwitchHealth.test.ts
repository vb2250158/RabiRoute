import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTick } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { createDesktopSwitchHealth } from "./desktopSwitchHealth.js";

const initial = { backendPid: 10, backendStarted: new Date(10_000).toISOString(), packageId: "test" };
const replacement = { ...initial, backendPid: 20, backendStarted: new Date(30_000).toISOString() };
const websocket = "codex_api::endpoint::responses_websocket";
const handshake = "successfully connected to Responses WebSocket status=101";
const output = "codex_core::stream_events_utils";
const item = "Output item item_type=message";
const http = "codex_http_client::client";
const post = "Request completed method=POST url=https://chatgpt.com/backend-api/codex/responses status=";

async function fixture(t: TestContext, discover = async () => replacement) {
  const home = mkdtempSync(path.join(tmpdir(), "switch-health-"));
  const controller = new AbortController();
  const db = new DatabaseSync(path.join(home, "logs_10.sqlite"));
  t.after(() => {
    controller.abort();
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec("CREATE TABLE logs (id INTEGER PRIMARY KEY, ts INTEGER, ts_nanos INTEGER, process_uuid TEXT, target TEXT, thread_id TEXT, feedback_log_body TEXT)");
  function add(target: string, body: string, thread = "other", pid = 20, time = 32) {
    db.prepare("INSERT INTO logs VALUES(NULL, ?, 0, ?, ?, ?, ?)").run(time, "pid:" + pid + ":local", target, thread, body);
  }
  let now = 20_000;
  const observer = createDesktopSwitchHealth({ home, signal: controller.signal, discover, now: () => now,
    activity: async () => ({ activeSessions: [{ id: "prior" }, { id: "second" }] }) });
  await observer.beforeClose(initial);
  assert.equal(observer.readAccountSwitchHealth(), undefined);
  now = 31_000;
  observer.afterStart();
  await Promise.resolve();
  return { add, read: observer.readAccountSwitchHealth, advance: (ms: number) => { now += ms; }, controller, db };
}

test("switch only counts a replacement backend's model events and deduplicates previous sessions", async t => {
  const { add, read, controller } = await fixture(t);
  add(websocket, handshake, "prior", 10);
  add(websocket, handshake, "prior", 20, 24);
  add(http, post + "401", "prior", 201);
  add("unrelated", handshake);
  add("unrelated", item, "prior");
  assert.deepEqual(read(), { transport: "pending", modelResponded: false, previousTasks: 2, resumedTasks: 0 });
  await nextTick();
  add(websocket, handshake);
  assert.equal(read()?.transport, "websocket");
  assert.equal(read()?.modelResponded, false);
  await nextTick();
  add(output, item);
  add(output, item, "prior");
  add(output, item, "prior");
  assert.deepEqual(read(), { transport: "websocket", modelResponded: true, previousTasks: 2, resumedTasks: 1 });
  controller.abort();
  assert.equal(read(), undefined);
});

test("HTTP fallback, rejected login and successful reconnection remain distinguishable", async t => {
  const { add, read } = await fixture(t);
  add(http, post + "200");
  add(output, item, "second");
  assert.equal(read()?.transport, "http");
  await nextTick();
  add(http, post + "401");
  assert.equal(read()?.transport, "rejected");
  assert.equal(read()?.modelResponded, false);
  await nextTick();
  add(websocket, handshake);
  assert.equal(read()?.transport, "websocket");
});

test("ambiguous ownership and unknown log formats expire without false success", async t => {
  const { add, read, advance } = await fixture(t, async () => initial);
  add(websocket, handshake, "prior", 10);
  advance(30_001);
  assert.equal(read()?.transport, "unconfirmed");
  advance(61_000);
  assert.equal(read(), undefined);
  const other = await fixture(t);
  other.db.exec("DROP TABLE logs");
  other.advance(31_000);
  assert.equal(other.read()?.transport, "unconfirmed");
});
