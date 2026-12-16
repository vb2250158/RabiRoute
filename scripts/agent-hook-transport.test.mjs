import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import http from "node:http";
import test from "node:test";
import { createHookClient } from "./lib/agent-hook-runtime.mjs";
import { createAgentHook } from "./lib/agent-hook-bridge.mjs";
import { discoverWindowsHostIdentity } from "../src/plugins/rabi-codex-context/scripts/lib/windows-host-discovery.mjs";

async function manager(t, onMeta) {
  const state = { reads: 0, posts: [], generation: "one" };
  const server = http.createServer(async (request, response) => {
    if (request.url === "/meta") {
      state.reads++;
      await onMeta?.();
      return response.end(JSON.stringify({
        applicationGenerationId: state.generation, managerInstanceId: "test",
        health: { live: true, state: "healthy" }
      }));
    }
    assert.equal(request.url, "/api/codex-hook/context");
    assert.equal(request.headers["x-rabiroute-expected-application-generation-id"], state.generation);
    assert.equal(request.headers["x-rabiroute-expected-manager-instance-id"], "test");
    let body = "";
    for await (const part of request) body += part;
    const event = JSON.parse(body);
    state.posts.push(event);
    if (event.prompt === "disconnect") return response.destroy();
    response.end(JSON.stringify({ code: 0, data: { additionalContext: event.session_id } }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  state.env = { RABIROUTE_MANAGER_URL: "http://127.0.0.1:" + server.address().port };
  return state;
}

test("parallel sessions share only an in-flight identity read, with independent cancellation and generation checks", async t => {
  const started = Promise.withResolvers();
  const released = Promise.withResolvers();
  const state = await manager(t, () => { started.resolve(); return released.promise; });
  const client = createHookClient("fixture", discoverWindowsHostIdentity);
  const abort = new AbortController();
  const submit = (id, signal) => client.submitHook({ session_id: id, hook_event_name: "SessionStart" }, { env: state.env, signal });
  const cancelled = assert.rejects(submit("cancelled", abort.signal), { name: "AbortError" });
  await started.promise;
  const batch = Array.from({ length: 16 }, (_, i) => submit("s" + i));
  abort.abort();
  released.resolve();
  await cancelled;
  assert.deepEqual((await Promise.all(batch)).map(x => x.additionalContext), batch.map((_, i) => "s" + i));
  assert.equal(state.reads, 1);
  assert.equal(state.posts.length, 16);
  state.generation = "two";
  await submit("after-switch");
  assert.equal(state.reads, 2);
});

test("a lost response never causes a second Stop or a cross-endpoint replay", async t => {
  const a = await manager(t), b = await manager(t);
  const client = createHookClient("fixture", discoverWindowsHostIdentity);
  const event = { session_id: "shared", hook_event_name: "Stop" };
  await Promise.all([
    assert.rejects(client.submitHook({ ...event, prompt: "disconnect" }, { env: a.env }), { uncertain: true }),
    client.submitHook(event, { env: b.env })
  ]);
  assert.deepEqual([a.reads, b.reads, a.posts.length, b.posts.length], [1, 1, 1, 1]);
});

test("every declared Agent type keeps its own identity across the shared transport", async t => {
  const state = await manager(t);
  const plugins = new URL("../src/plugins/", import.meta.url);
  const types = new Set();
  for (const dir of await readdir(plugins)) {
    if (!dir.startsWith("io.rabiroute.agent.")) continue;
    const { type } = JSON.parse(await readFile(new URL(dir + "/agent-adapter.json", plugins), "utf8"));
    assert.ok(type && !types.has(type), dir);
    types.add(type);
    const submit = createAgentHook(type);
    for (const eventName of ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]) {
      const event = { sessionId: "shared", turnId: "turn", eventName, agentType: "stale" };
      await submit(event, { env: state.env });
      assert.deepEqual(state.posts.at(-1), { ...event, agentType: type });
    }
  }
  assert.ok(types.has("codex") && types.has("dsh"));
  assert.equal(state.posts.length, types.size * 5);
  t.diagnostic(types.size + " providers, " + state.posts.length + " normalized events");
});

test("no missing or conflicting provider/session can fall through to another session", async () => {
  assert.throws(() => createAgentHook(" "), /type/);
  const submit = createAgentHook("fixture");
  await assert.rejects(submit({ session_id: "s", sessionId: "other", eventName: "Stop" }), /Conflicting/);
  await assert.rejects(submit({ sessionId: "s", eventName: "Stop", hook_event_name: "SessionStart" }), /Conflicting/);
  await assert.rejects(submit({ eventName: "Stop" }), /Missing/);
});
