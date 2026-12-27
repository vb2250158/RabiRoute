import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { createDesktopSwitchRecovery } from "./desktopSwitchRecovery.js";

const original = { backendPid: 10, backendStarted: new Date(1000).toISOString(), packageId: "desktop" };
const replacement = { ...original, backendPid: 20, backendStarted: new Date(210_000).toISOString() };
const context = (turn_id = "A") => ({ type: "turn_context", payload: { turn_id }, timestamp: 180_000 });
const event = (type: string, extra = {}, timestamp = 190_000) =>
  ({ type: "event_msg", timestamp, payload: { type, turn_id: "A", ...extra } });
const quota = event("task_complete", { error: { codex_error_info: "UsageLimitExceeded" } });
const settings = (thread_id: string, at = 220_000, thread_settings: unknown = { model: "test" }) =>
  ({ type: "event_msg", timestamp: new Date(at).toISOString(), payload: { type: "thread_settings_applied", thread_id, thread_settings } });
const item = (type: string, call_id: string) => ({ type: "response_item", payload: { type, call_id } });
const line = (record: unknown) => JSON.stringify(record) + "\n";
const valid = async () => true;
type Continue = NonNullable<Parameters<typeof createDesktopSwitchRecovery>[0]["continueOnce"]>;

function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), "switch-recovery-"));
  mkdirSync(path.join(home, "sessions"));
  const signal = new AbortController();
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  const logs = new DatabaseSync(path.join(home, "logs_10.sqlite"));
  t.after(() => {
    signal.abort();
    db.close();
    logs.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, source TEXT, archived INTEGER);" +
    "CREATE TABLE thread_spawn_edges (child_thread_id TEXT)");
  logs.exec("CREATE TABLE logs (ts INTEGER, process_uuid TEXT, target TEXT, thread_id TEXT, feedback_log_body TEXT)");
  const output = (id: string, pid = 20, ts = 212) => logs.prepare("INSERT INTO logs VALUES(?,?,?,?,?)")
    .run(ts, "pid:" + pid + ":local", "codex_core::stream_events_utils", id, "Output item item_type=message");
  const file = (id: string) => path.join(home, "sessions", id + ".jsonl");
  const append = (id: string, ...records: unknown[]) => appendFileSync(file(id), records.map(line).join(""));
  const active = new Set<string>(), idle = new Set<string>();
  const add = (id: string, records: unknown[] = [], running = true, pid = 10) => {
    db.prepare("INSERT INTO threads VALUES(?,?,'vscode',0)").run(id, file(id));
    append(id, { type: "session_meta", payload: { id } }, context(), ...records);
    if (running) active.add(id);
    output(id, pid, 185);
  };
  const delivered: string[] = [];
  const state = {
    owner: original, now: 200_000, current: true, waited: false,
    continue: (async (id, turnId, check) => {
      assert.equal(state.waited, true);
      assert.equal(turnId, "A");
      if (!await check()) return false;
      delivered.push(id);
      return true;
    }) as Continue
  };
  const recovery = createDesktopSwitchRecovery({
    home, signal: signal.signal, now: () => state.now, discover: async () => state.owner,
    activity: async () => ({ activeSessions: [...active].map(id => ({ id })) }),
    isIdle: async (id, turn) => idle.has(id) && turn === "A",
    waitForNative: async () => { state.waited = true; },
    continueOnce: (...args) => state.continue(...args)
  });
  async function switchDesktop() {
    const snapshot = await recovery.capture();
    state.owner = replacement;
    state.now = 220_000;
    active.clear();
    for (const { id } of db.prepare("SELECT id FROM threads").all()) idle.add(String(id));
    return { snapshot, recover: () => recovery.recover({ ...snapshot }, async () => state.current) };
  }
  return { add, file, append, db, logs, output, switchDesktop, active, idle, delivered, state, recovery, signal };
}

test("waits for native recovery, then continues only the exact quota failure and idle orphan once", async t => {
  const f = fixture(t);
  f.add("native");
  f.add("quota", [quota], false);
  f.add("orphan", [item("function_call", "t"), item("function_call_output", "t")]);
  f.add("late-quota");
  f.add("still-live");
  f.add("missing-idle");
  const { recover } = await f.switchDesktop();
  f.output("native");
  f.append("native", event("agent_message", {}, 214_000));
  f.append("late-quota", { ...quota, timestamp: 205_000 });
  f.active.add("still-live");
  f.idle.delete("missing-idle");
  const first = recover();
  assert.equal(first, recover());
  assert.deepEqual(await first, { resumed: 4, pending: 2 });
  assert.deepEqual(await recover(), { resumed: 4, pending: 2 });
  assert.deepEqual(f.delivered.sort(), ["late-quota", "orphan", "quota"]);
});

test("ignores foreign owners, archived tasks, children and transient or unrelated errors", async t => {
  const f = fixture(t);
  f.add("other-pid", [quota], false, 100);
  f.add("child", [quota], false);
  f.add("edge", [quota], false);
  f.add("archived", [quota], false);
  f.db.exec(`UPDATE threads SET source='{"subagent":{"other":"review"}}' WHERE id='child';
    UPDATE threads SET archived=1 WHERE id='archived'; INSERT INTO thread_spawn_edges VALUES('edge')`);
  f.add("old", [{ ...context(), timestamp: 10_000 }, { ...quota, timestamp: 20_000 }], false);
  f.add("text", [event("task_complete", { last_agent_message: "UsageLimitExceeded" })], false);
  f.add("retry", [event("task_failed", { will_retry: true, codex_error_info: "UsageLimitExceeded" })], false);
  f.add("temporary", [event("error", { codex_error_info: "UsageLimitExceeded" })], false);
  f.add("api", [event("task_complete", { error: { codex_error_info: "ApiKeySpendLimitExceeded" } })], false);
  f.add("stopped", [event("turn_aborted", { reason: "interrupted" })]);
  const { recover } = await f.switchDesktop();
  assert.deepEqual(await recover(), { resumed: 0, pending: 0 });
  assert.deepEqual(f.delivered, []);
});

test("never replays after a manual stop, a new turn, completion or additional input", async t => {
  const f = fixture(t);
  for (const id of ["stopped", "new", "done", "input"]) f.add(id);
  const { recover } = await f.switchDesktop();
  f.append("stopped", event("turn_aborted", { reason: "interrupted" }, 205_000));
  f.append("new", context("B"));
  f.output("new");
  f.append("done", event("task_complete"));
  f.append("input", event("user_message"));
  assert.deepEqual(await recover(), { resumed: 0, pending: 1 });
  assert.deepEqual(f.delivered, []);
});

test("approval, unmatched tool calls, unknown rolls and incomplete writes stay pending", async t => {
  const f = fixture(t);
  f.add("pending", [event("request_user_input"), quota]);
  f.add("approval", [event("exec_approval_request"), quota]);
  f.add("tool", [item("function_call", "a"), item("function_call_output", "b"), quota]);
  f.add("open-tool", [event("exec_command_begin", { call_id: "unresolved" })]);
  f.add("wrong-kind", [item("function_call", "tool"), event("exec_command_end", { call_id: "tool" })]);
  f.add("started", [event("item_started", { item: { id: "waiting" } })]);
  f.add("truncated");
  f.add("foreign");
  writeFileSync(f.file("foreign"), line({ type: "session_meta", payload: { id: "other" } }) + line(context()));
  const { recover } = await f.switchDesktop();
  appendFileSync(f.file("truncated"), '{"type":');
  assert.deepEqual(await recover(), { resumed: 0, pending: 8 });
  assert.deepEqual(f.delivered, []);
});

test("uncertain receipt, in-callback races and expired guards cannot produce a second delivery", async t => {
  const f = fixture(t);
  f.add("uncertain", [quota], false);
  f.add("changed", [quota], false);
  const { recover } = await f.switchDesktop();
  let calls = 0;
  let staleGuard: (() => Promise<boolean>) | undefined;
  f.state.continue = async (id, _turnId, check) => {
    calls++;
    staleGuard = check;
    if (id === "changed") {
      f.append(id, context("B"));
      assert.equal(await check(), false);
      return false;
    }
    if (await check()) f.delivered.push(id);
    throw new Error("lost owner receipt");
  };
  assert.deepEqual(await recover(), { resumed: 0, pending: 2 });
  assert.deepEqual(await recover(), { resumed: 0, pending: 2 });
  assert.equal(calls, 2);
  assert.equal(await staleGuard!(), false);
  assert.deepEqual(f.delivered, ["uncertain"]);
});

test("a changed account, cancelled observer, stale generation or replaced snapshot invalidates recovery", async t => {
  for (const mode of ["stale", "aborted", "different-package", "old-process", "replaced", "expired", "logs-missing"]) {
    const f = fixture(t);
    f.add("a");
    const { recover } = await f.switchDesktop();
    if (mode === "stale") f.state.current = false;
    if (mode === "aborted") f.signal.abort();
    if (mode === "different-package") f.state.owner = { ...replacement, packageId: "other" };
    if (mode === "old-process") f.state.owner = original;
    if (mode === "replaced") await f.recovery.capture();
    if (mode === "expired") f.state.now += 180_000;
    if (mode === "logs-missing") f.logs.exec("DROP TABLE logs");
    assert.deepEqual(await recover(), { resumed: 0, pending: 1 }, mode);
    assert.deepEqual(f.delivered, []);
  }
});

test("a closed Desktop cannot produce an actionable switch ticket", async t => {
  const f = fixture(t);
  f.state.owner = { ...original, backendPid: 0 };
  await assert.rejects(f.recovery.capture(), /owner unavailable/);
});

test("only a verified original-thread load can append one settings record between two authorizations", async t => {
  const f = fixture(t);
  for (const id of ["quota", "orphan"]) f.add(id, id === "quota" ? [quota] : []);
  const { recover } = await f.switchDesktop();
  const steps: boolean[] = [];
  f.state.continue = async (id, _turn, check) => {
    steps.push(await check());
    f.append(id, settings(id));
    const allowed = await check({ loadedOriginal: true });
    steps.push(allowed, await check({ loadedOriginal: true }), await check());
    return allowed;
  };
  assert.deepEqual(await recover(), { resumed: 2, pending: 0 });
  assert.deepEqual(steps, [true, true, false, false, true, true, false, false]);
});

test("rejects forged, stale, partial, additional or out-of-order settings and changes to the prior turn", async t => {
  const f = fixture(t);
  const cases = ["no-precheck", "no-event", "no-ack", "other-thread", "old", "future", "empty", "two",
    "manual-stop", "new-input", "new-turn", "partial", "rewritten", "changed-owner"];
  for (const id of cases) f.add(id, [quota]);
  const { recover } = await f.switchDesktop();
  const checks: [string, boolean][] = [];
  f.state.continue = async (id, _turn, check) => {
    if (id !== "no-precheck" && !await check()) return false;
    if (id === "rewritten") {
      const file = f.file(id);
      writeFileSync(file, readFileSync(file, "utf8").replaceAll('"turn_id":"A"', '"turn_id":"B"'));
    }
    if (id === "manual-stop") f.append(id, event("turn_aborted", { reason: "interrupted" }));
    if (id === "new-input") f.append(id, event("user_message"));
    if (id === "new-turn") f.append(id, context("B"));
    if (id === "two") f.append(id, settings(id));
    if (id !== "no-event") f.append(id, settings(id === "other-thread" ? "another" : id,
      id === "old" ? 219_000 : id === "future" ? 221_000 : undefined, id === "empty" ? {} : undefined));
    if (id === "partial") appendFileSync(f.file(id), '{"type":');
    if (id === "changed-owner") f.state.owner = { ...replacement, backendPid: 21 };
    const allowed = await check(id === "no-ack" ? undefined : { loadedOriginal: true });
    checks.push([id, allowed]);
    return allowed;
  };
  assert.deepEqual(await recover(), { resumed: 0, pending: cases.length });
  assert.deepEqual(checks, cases.map(id => [id, false]));
});

test("ticket exposes no local paths or task IDs, and a fresh process alone cannot prove native progress", async t => {
  const f = fixture(t);
  f.add("private-thread");
  const { snapshot, recover } = await f.switchDesktop();
  assert.deepEqual(Object.keys(snapshot).sort(), ["id", "pending"]);
  assert.equal(snapshot.pending, 1);
  f.output("private-thread");
  f.append("private-thread", event("user_message", {}, 214_000));
  assert.deepEqual(await recover(), { resumed: 0, pending: 1 });
  assert.deepEqual(f.delivered, []);
});

test("already confirmed progress survives loss of authorization mid-reconciliation", async t => {
  const f = fixture(t);
  f.add("one");
  f.add("two");
  const { recover } = await f.switchDesktop();
  const originalContinue = f.state.continue;
  f.state.continue = async (...args) => {
    const accepted = await originalContinue(...args);
    f.state.current = false;
    return accepted;
  };
  assert.deepEqual(await recover(), { resumed: 1, pending: 1 });
  assert.deepEqual(f.delivered, ["one"]);
});
