import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { listSessions, runTurn, withAcp } from "./acp.js";
import { applyWindowsProxy } from "./windowsProxy.js";
import { parseAntigravityModels } from "./models.js";
import { createAntigravityCliSessionOperations } from "./sessions.js";

async function fixture(t: TestContext, behavior = "normal") {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "rabi-acp-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const log = path.join(cwd, "calls.jsonl");
  await writeFile(path.join(cwd, "acp"), `
const fs = require('node:fs');
const readline = require('node:readline');
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
const behavior = process.env.ACP_FIXTURE_BEHAVIOR;
const configOptions = [
  { id: 'model', category: 'model', currentValue: 'gemini-4-carbon', options: [{ value: 'gemini-4-carbon' }, { value: 'gemini-4-neon' }] },
  { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] }
];
readline.createInterface({ input: process.stdin }).on('line', line => {
  const call = JSON.parse(line);
  const { id, method, params } = call;
  fs.appendFileSync('calls.jsonl', line + '\\n');
  switch (method) {
    case 'initialize': return send({ id, result: { protocolVersion: 1, authMethods: [{ id: 'gemini-api-key' }],
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } } } });
    case 'authenticate': return send({ id, result: params.methodId === 'gemini-api-key' ? {} : null });
    case 'session/list': return send({ id, result: params.cursor
      ? { sessions: [{ sessionId: 'two', cwd: process.cwd() }] }
      : { nextCursor: 'next', sessions: [{ sessionId: 'one', cwd: process.cwd() }] } });
    case 'session/new': return send({ id, result: { sessionId: 'new-session', configOptions } });
    case 'session/set_config_option':
      configOptions.find(option => option.id === params.configId).currentValue = params.value;
      return send({ id, result: { configOptions } });
    case 'session/resume': return params.sessionId === 'missing'
      ? send({ id, error: { code: -32002 } }) : send({ id, result: {} });
    case 'session/load':
      for (const [sessionId, sessionUpdate, text] of [
        ['unrelated', 'user_message_chunk', 'ignore'],
        [params.sessionId, 'user_message_chunk', 'original question'],
        [params.sessionId, 'agent_message_chunk', 'original '],
        [params.sessionId, 'agent_message_chunk', 'reply']
      ]) send({ method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } } });
      return send({ id, result: {} });
    case 'session/prompt':
      if (behavior === 'disconnect') return process.exit();
      if (behavior !== 'no-permission') send({ id: 'approve', method: 'session/request_permission', params: { sessionId: params.sessionId } });
      send({ method: 'session/update', params: { sessionId: 'unrelated', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'wrong' } } } });
      send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply' } } } });
      if (behavior === 'no-permission') return send({ id, result: { stopReason: 'end_turn' } });
      global.turnId = id;
      return;
    default:
      if (id === 'approve' && call.result?.outcome?.outcome === 'cancelled') send({ id: global.turnId, result: { stopReason: 'end_turn' } });
  }
});
`);
  const options = { cwd, executable: process.execPath, env: { ...process.env, ACP_FIXTURE_BEHAVIOR: behavior, GEMINI_API_KEY: "" } };
  const calls = async () => (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  return { options, calls };
}

test("ACP discovery follows opaque cursors without creating or prompting a session", async t => {
  const { options, calls } = await fixture(t);
  assert.deepEqual((await withAcp(options, listSessions)).map(session => session.sessionId), ["one", "two"]);
  assert.deepEqual((await calls()).map(call => call.method), ["initialize", "session/list", "session/list"]);
});

test("Agent Services load only the selected history and resume the same ACP session through the owner", async t => {
  const { options, calls } = await fixture(t, "no-permission");
  const operations = createAntigravityCliSessionOperations(new AbortController().signal, () => false, options);
  const list = await operations["threads.list"]({ query: "two", limit: 10, offset: 0, allowedWorkspaces: [options.cwd] });
  assert.deepEqual((list as { id: string }[]).map(row => row.id), ["two"]);
  const history = await operations["threads.history"]({ sessionId: "two", limit: 1 }) as { entries: { record: { content: string } }[]; nextCursor: string };
  assert.equal(history.entries[0].record.content, "original reply");
  const older = await operations["threads.history"]({ sessionId: "two", limit: 1, cursor: history.nextCursor }) as typeof history;
  assert.equal(older.entries[0].record.content, "original question");
  await assert.rejects(async () => operations["threads.history"]({ sessionId: "one", cursor: history.nextCursor }), /cursor/);
  assert.ok(!(await calls()).some(call => ["session/new", "session/prompt"].includes(call.method)));
  const payload = { target: { sessionId: "two" }, prompt: "follow-up", executionOptions: { cwd: options.cwd } };
  let checks = 0;
  const sent = await operations["endpoint.execute"]({}, { nativeArgs: [payload, {}, () => { checks++; }] });
  assert.equal((sent as { threadId: string }).threadId, "two");
  assert.equal(checks, 2);
  const requests = await calls();
  assert.equal(requests.find(call => call.method === "session/resume").params.sessionId, "two");
  assert.equal(requests.find(call => call.method === "session/prompt").params.sessionId, "two");
  assert.ok(!requests.some(call => call.method === "session/new"));
});

test("Agent Services report when the native turn requested an unavailable approval", async t => {
  const { options } = await fixture(t);
  const operations = createAntigravityCliSessionOperations(new AbortController().signal, () => false, options);
  await assert.rejects(async () => operations["threads.send"]({ threadId: "one", prompt: "follow-up" }),
    { code: "AGENT_PERMISSION_REQUIRED", sessionId: "one" });
});

test("interactive turns retain the exact session ID and cancel client permission requests", async t => {
  const { options, calls } = await fixture(t);
  const first = await runTurn({ ...options, prompt: "first" });
  assert.deepEqual(first, { sessionId: "new-session", text: "reply", stopReason: "end_turn" });
  assert.deepEqual(await runTurn({ ...options, sessionId: first.sessionId, prompt: "second" }), first);
  const requests = await calls();
  assert.equal(requests.filter(call => call.method === "session/new").length, 1);
  assert.equal(requests.find(call => call.method === "session/resume").params.sessionId, first.sessionId);
  assert.equal(requests.filter(call => call.result?.outcome?.outcome === "cancelled").length, 2);
});

test("automatic turns select API-key authentication and missing sessions never open replacements", async t => {
  const { options, calls } = await fixture(t);
  await assert.rejects(runTurn({ ...options, useApiKey: true, sessionId: "one", prompt: "automatic" }), /GEMINI_API_KEY/);
  await assert.rejects(runTurn({ ...options, env: { ...options.env, GEMINI_API_KEY: "fixture" }, useApiKey: true, sessionId: "missing", prompt: "automatic" }), /session\/resume/);
  const requests = await calls();
  assert.deepEqual(requests.map(call => call.method), ["initialize", "authenticate", "session/resume"]);
  assert.deepEqual(requests[1].params, { methodId: "gemini-api-key" });
});

test("disconnect after prompt submission retains the original ID without replaying", async t => {
  const { options, calls } = await fixture(t, "disconnect");
  await assert.rejects(runTurn({ ...options, sessionId: "one", prompt: "check" }), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: "one" });
  assert.equal((await calls()).filter(call => call.method === "session/prompt").length, 1);
});

test("the Windows proxy applies only to the child and retains explicit proxy and bypass settings", () => {
  const source = { HTTP_PROXY: "http://custom.invalid:1234", NO_PROXY: "localhost" };
  const settings = { ProxyEnable: 1, ProxyServer: "http=127.0.0.1:1235;https=127.0.0.1:1236", ProxyOverride: "*.example.org;<local>" };
  assert.deepEqual(applyWindowsProxy(source, settings), {
    HTTP_PROXY: "http://custom.invalid:1234", HTTPS_PROXY: "http://127.0.0.1:1236/", NO_PROXY: "localhost,.example.org"
  });
  assert.deepEqual(source, { HTTP_PROXY: "http://custom.invalid:1234", NO_PROXY: "localhost" });
  assert.equal(applyWindowsProxy(source, { ...settings, ProxyEnable: 0 }), source);
});

test("model list uses native ids and pins the model and reasoning setting before a test turn", async t => {
  assert.deepEqual(parseAntigravityModels("Fetching available models...\r\ngemini-4-neon-high\tGemini 4 Neon (High)\r\ngemini-4-neon-high\tduplicate"),
    [{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }]);
  const { options, calls } = await fixture(t);
  const result = await runTurn({ ...options, modelId: "gemini-4-neon-high", prompt: "check" });
  assert.equal(result.modelId, "gemini-4-neon-high");
  const requests = (await calls()).filter(call => call.method);
  assert.deepEqual(requests.slice(2, 5).map(call => [call.method, call.params.configId, call.params.value]), [
    ["session/set_config_option", "model", "gemini-4-neon"],
    ["session/set_config_option", "thought_level", "high"],
    ["session/prompt", undefined, undefined]
  ]);
});
