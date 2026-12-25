import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile, appendFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { readLogUpdate } from "./usage-cursor.mjs";
import { readCodex } from "./usage-readers.mjs";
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

async function sandbox(t) {
  const parent = await realpath(tmpdir());
  const home = await mkdtemp(join(parent, "rabi-usage-replay-"));
  t.after(async () => {
    assert.equal(dirname(await realpath(home)), parent);
    await rm(home, { recursive: true, force: true });
  });
  const root = join(home, ".codex", "sessions");
  await mkdir(root, { recursive: true });
  return { home, path: join(root, "example.jsonl"), filename: join(home, "usage.sqlite") };
}

const tokenLine = (input, timestamp = "2026-03-08T08:00:00Z") => JSON.stringify({
  type: "event_msg", timestamp, payload: { type: "token_count",
    info: { total_token_usage: { input_tokens: input, output_tokens: 1 } } }
}) + "\n";

test("Antigravity indexes only native logs, merges IDE mirrors and keeps CLI and Gemini separate", async t => {
  const { home } = await sandbox(t);
  const index = createUsageIndex({ home, env: {} });
  t.after(() => index.close());
  const range = parseUsageRange({ from: "2026-03-08", to: "2026-03-08", timeZone: "Asia/Shanghai" });
  const line = step => JSON.stringify({ source: "MODEL", status: "DONE", type: "PLANNER_RESPONSE",
    step_index: step, created_at: "2026-03-07T16:00:00Z", input_tokens: 4, cache_read_tokens: 50, output_tokens: 2 }) + "\n";
  const write = async (profile, name, step) => {
    const file = join(home, ".gemini", profile, "brain", "session", ".system_generated", name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, line(step));
    return file;
  };
  const full = await write("antigravity", "logs/transcript_full.jsonl", 1);
  await write("antigravity", "logs/transcript.jsonl", 1);
  await write("antigravity-ide", "logs/transcript.jsonl", 1);
  await write("antigravity-cli", "logs/transcript.jsonl", 1);
  await write("antigravity", "transcript.jsonl", 2);
  await write("antigravity", "debug/transcript.jsonl", 3);
  const first = await index.query(range);
  assert.deepEqual(first.rows.map(row => [row.agent, row.model, row.input, row.cached, row.requests]).sort(([a], [b]) => a.localeCompare(b)), [
    ["Antigravity", "", 54, 50, 1], ["Antigravity CLI", "", 54, 50, 1]
  ]);
  assert.deepEqual(first.sources.filter(s => s.agent.startsWith("Antigravity")).map(s => s.state), ["ready", "ready"]);
  await appendFile(full, line(2) + '{"source":"MODEL","status":"DONE","step_index":3}\n');
  const next = await index.query(range, Date.now(), undefined, true);
  assert.equal(next.rows.find(row => row.agent === "Antigravity").requests, 2);
  assert.equal(next.sources.find(s => s.agent === "Antigravity").state, "partial");
});

test("MiniMax Code follows the configured v2 database, including WAL updates and historical backfill", async t => {
  const { home } = await sandbox(t);
  const directory = join(home, "custom", "v2", "sqlite");
  await mkdir(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, "runtime-state.sqlite"));
  const index = createUsageIndex({ home, env: { MINIMAX_DATA_DIR: " ~/custom ", MAVIS_DATA_DIR: "~/legacy" } });
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE local_runtime_token_usage (id INTEGER PRIMARY KEY, ts INTEGER, model TEXT," +
      " input_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER)");
    const add = db.prepare("INSERT INTO local_runtime_token_usage VALUES (NULL, ?, 'example', 4, 25, 2, 3, 1)");
    const day = "2026-03-08";
    const range = parseUsageRange({ from: day, to: day, timeZone: "UTC" });
    add.run(Date.parse("2026-03-01"));
    add.run(range.start);
    assert.equal((await index.query(range)).rows[0].requests, 1);
    add.run(range.end - 1);
    const next = await index.query(range, Date.now(), undefined, true);
    assert.deepEqual(next.rows, [{ day, agent: "MiniMax Code", model: "example", input: 62, cached: 50,
      cacheWrite: 4, output: 8, requests: 2 }]);
    const wider = await index.query(parseUsageRange({ from: "2026-03-01", to: day, timeZone: "UTC" }));
    assert.deepEqual(wider.rows.map(r => [r.day, r.requests]).sort(), [["2026-03-01", 1], [day, 2]]);
  } finally {
    index.close();
    db.close();
  }
});

test("Gemini, Qwen and OpenClaw use native counters without re-counting replayed messages or parent telemetry", async t => {
  const { home } = await sandbox(t);
  const index = createUsageIndex({ home, env: {
    QWEN_RUNTIME_DIR: "~/custom-qwen", OPENCLAW_STATE_DIR: join(home, "custom-claw"), CODEBUDDY_CONFIG_DIR: join(home, "custom-buddy")
  } });
  t.after(() => index.close());
  const timestamp = new Date().toISOString();
  const day = timestamp.slice(0, 10);
  const range = parseUsageRange({ from: day, to: day, timeZone: "UTC" });
  const line = row => JSON.stringify(row) + "\n";
  const put = async (name, ...records) => {
    const file = join(home, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, records.map(line).join(""));
    return file;
  };
  const response = { id: "answer", timestamp, type: "gemini", model: "g",
    tokens: { input: 60, output: 8, thoughts: 3, tool: 2, cached: 10 } };
  const header = { sessionId: "gemini-session" };
  const gemini = await put(".gemini/tmp/demo/chats/session-1.jsonl", header, response, { $set: { messages: [response] } });
  await put(".gemini/tmp/demo/chats/session-legacy.json", { ...header, messages: [response, { ...response, type: "user", id: "skip" }] });
  await put(".gemini/tmp/demo/unrelated/session.json", { sessionId: "other", messages: [response] });
  const qwen = { type: "assistant", model: "q", timestamp, sessionId: "q1", uuid: "q-response",
    usageMetadata: { promptTokenCount: 72, candidatesTokenCount: 11, cachedContentTokenCount: 16 } };
  await put("custom-qwen/projects/demo/chats/q1.jsonl", qwen);
  await put("custom-qwen/tmp/demo/chats/archive/q1.jsonl", qwen);
  const telemetry = subagent_id => ({ type: "system", subtype: "ui_telemetry", timestamp, sessionId: "q1",
    systemPayload: { uiEvent: { "event.name": "qwen-code.api_response", model: "q", subagent_id, execution_id: "child",
      input_token_count: 72, output_token_count: 11, cached_content_token_count: 16 } } });
  const sidecar = await put("custom-qwen/projects/demo/chats/q1.telemetry.json", telemetry(), telemetry("worker"));
  const message = { role: "assistant", model: "o", usage: { input: 30, cacheRead: 40, cacheWrite: 5, output: 9 } };
  const claw = { type: "message", timestamp, id: "first", message };
  const native = await put("custom-claw/agents/main/sessions/session.jsonl", claw, claw,
    { ...claw, id: "skip", message: { ...message, role: "user" } });
  await put("custom-claw/agents/main/debug/session.jsonl", { ...claw, id: "not-a-session" });
  await put("custom-buddy/projects/demo/b.jsonl", { id: "buddy", timestamp,
    providerData: { model: "b", rawUsage: { prompt_tokens: 10, completion_tokens: 4 } } });
  const first = await index.query(range);
  assert.deepEqual(first.rows.map(({ agent, input, cached, output, cacheWrite, requests }) =>
    [agent, input, cached, output, cacheWrite, requests]).sort(), [
    ["CodeBuddy", 10, 0, 4, 0, 1], ["Gemini CLI", 62, 10, 11, 0, 1],
    ["OpenClaw", 75, 40, 9, 5, 1], ["Qwen Code", 144, 32, 22, 0, 2]
  ]);
  await appendFile(gemini, line({ ...response, id: "another" }));
  await appendFile(sidecar, line(telemetry("worker")));
  await appendFile(native, '{"usage":bad}\n' + line({ ...claw, id: "another" }));
  const next = await index.query(range, Date.now(), undefined, true);
  assert.deepEqual(next.rows.map(row => [row.agent, row.requests]).sort(), [
    ["CodeBuddy", 1], ["Gemini CLI", 2], ["OpenClaw", 2], ["Qwen Code", 2]
  ]);
  assert.equal(next.sources.find(source => source.agent === "OpenClaw").state, "partial");
  assert.equal(next.sources.filter(source => source.agent === "Gemini CLI").length, 1);
});

test("a verified append reads only the suffix, a partial or rewritten boundary restarts safely", async t => {
  const { path } = await sandbox(t);
  const prefix = '{"type":"turn_context","payload":{"model":"测试"}}\r\n' + tokenLine(20);
  const offsets = [];
  const read = async saved => readLogUpdate(path, await stat(path), (file, health) => {
    offsets.push(health.start);
    return readCodex(file, health);
  }, saved);
  await writeFile(path, prefix);
  const first = await read();
  const tail = tokenLine(27);
  await appendFile(path, tokenLine(20) + tail.slice(0, -4));
  const partial = await read(first);
  assert.equal(partial.events.length, 0);
  assert.equal(partial.invalid, 1);
  await appendFile(path, tail.slice(-4));
  const completed = await read(partial);
  assert.equal(completed.invalid, 0);
  assert.equal(completed.events[1].input, 7);
  await writeFile(path, tokenLine(3) + " ".repeat(500) + "\n");
  assert.equal((await read(completed)).events[0].input, 3);
  assert.deepEqual(offsets, [0, Buffer.byteLength(prefix), 0, 0]);
});

test("restart preserves context and day totals, replacement and removal invalidate historical days", async t => {
  const { home, path, filename } = await sandbox(t);
  const range = parseUsageRange({ from: "2026-03-08", to: "2026-03-09", timeZone: "America/New_York" });
  const open = () => createUsageIndex({ home, filename, env: {} });
  let index = open();
  try {
    await writeFile(path, '{"type":"turn_context","payload":{"model":"sample"}}\n' + tokenLine(20));
    await index.query(range);
    index.close();
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT count(*) AS n FROM usage_days").get().n, 2);
      assert.equal(db.prepare("SELECT count(*) AS n FROM usage_cursors").get().n, 1);
    } finally { db.close(); }
    index = open();
    await appendFile(path, tokenLine(20) + tokenLine(27, "2026-03-09T04:00:00Z"));
    const refresh = () => index.query(range, Date.now(), undefined, true);
    assert.deepEqual((await refresh()).rows.map(r => [r.day, r.input, r.model, r.requests]),
      [["2026-03-08", 20, "sample", 1], ["2026-03-09", 7, "sample", 1]]);
    await writeFile(path, tokenLine(9));
    assert.deepEqual((await refresh()).rows.map(r => r.input), [9]);
    await rm(path);
    assert.deepEqual((await refresh()).rows, []);
  } finally { index.close(); }
});

test("Zstd magic inside a raw block is data, and subsequent frames still count", async t => {
  const { path } = await sandbox(t);
  const body = Buffer.concat([Buffer.from("28b52ffd", "hex"), Buffer.from("\n" + tokenLine(12))]);
  const header = Buffer.from("28b52ffd2000000000", "hex");
  header[5] = body.length;
  header.writeUIntLE(body.length * 8 + 1, 6, 3);
  await writeFile(path + ".zst", Buffer.concat([header, body, compression.zstdCompressSync(tokenLine(33))]));
  assert.deepEqual((await readCodex(path + ".zst", { invalid: 0 })).map(r => r.input), [12, 21]);
});

test("Claude and Buddy update a previous request on append without duplicating it", async t => {
  const { home } = await sandbox(t);
  const index = createUsageIndex({ home, env: {} });
  const range = parseUsageRange({ from: "2026-03-08", to: "2026-03-09", timeZone: "UTC" });
  try {
    for (const input of [20, 42]) {
      const timestamp = input === 20 ? "2026-03-08T23:59:59Z" : "2026-03-09T00:00:01Z";
      for (const agent of [".claude", ".workbuddy", ".codebuddy"]) {
        const path = join(home, agent, "projects", "example.jsonl");
        await mkdir(dirname(path), { recursive: true });
        await appendFile(path, JSON.stringify({
          type: "assistant", timestamp, message: { id: "a", usage: { input_tokens: input } },
          providerData: { conversationRequestId: "a", stepSeq: 1, rawUsage: { prompt_tokens: input } }
        }) + "\n");
      }
      const summary = await index.query(range, Date.now(), undefined, true);
      assert.equal(summary.rows.length, 3);
      assert.ok(summary.rows.every(row => row.requests === 1 && row.input === input));
    }
  } finally { index.close(); }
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

test("reuses the historical index after restart and discovers backfill and wider ranges on demand", async t => {
  const parent = await realpath(tmpdir());
  const home = await mkdtemp(join(parent, "rabi-usage-cache-"));
  const filename = join(home, "cache.sqlite");
  const open = () => createUsageIndex({ home, env: {}, filename });
  let index = open();
  t.after(async () => {
    index.close();
    assert.equal(dirname(await realpath(home)), parent);
    await rm(home, { recursive: true, force: true });
  });
  const now = Date.parse("2026-12-10T12:00:00Z");
  const timeZone = "Asia/Hong_Kong";
  const range = parseUsageRange({ from: "2026-12-04", to: "2026-12-04", timeZone });
  async function codexFile(root, name, day, input) {
    await mkdir(root, { recursive: true });
    const events = [
      { type: "session_meta", payload: { id: name } },
      { timestamp: `${day}T06:00:00Z`, type: "event_msg", payload: { type: "token_count",
        info: { last_token_usage: { input_tokens: input, output_tokens: 12 } } } }
    ];
    await writeFile(join(root, `${name}.jsonl`), events.map(event => JSON.stringify(event)).join("\n") + "\n");
  }
  const sessions = join(home, ".codex", "sessions");
  await codexFile(sessions, "first", "2026-12-04", 100);
  const before = await index.query(range, now);
  assert.equal(before.rows[0].input, 100);
  index.close();
  index = open();
  const customRoot = join(home, "extra-codex");
  await codexFile(join(customRoot, "sessions"), "backfill", "2026-12-04", 70);
  const archived = join(home, ".codex", "archived_sessions");
  await codexFile(archived, "first", "2026-12-04", 100);
  await codexFile(archived, "older", "2026-12-02", 20);
  const warm = await index.query(range, now + 1000);
  assert.equal(warm.indexedAt, before.indexedAt);
  assert.deepEqual(warm.rows, before.rows);
  const wider = await index.query(parseUsageRange({ from: "2026-12-02", to: "2026-12-04", timeZone }), now + 2000);
  assert.deepEqual(wider.rows.map(row => [row.day, row.input]).sort(), [["2026-12-02", 20], ["2026-12-04", 100]]);
  index.close();
  index = createUsageIndex({ home, env: { CODEX_HOME: customRoot }, filename });
  const discovered = await index.query(range, now + 3000);
  assert.equal(discovered.rows[0].input, 170);
  assert.equal(discovered.rows[0].requests, 2);
  await codexFile(sessions, "manual", "2026-12-04", 40);
  const forced = await index.query(range, now + 4000, undefined, true);
  assert.equal(forced.rows[0].input, 210);
});
