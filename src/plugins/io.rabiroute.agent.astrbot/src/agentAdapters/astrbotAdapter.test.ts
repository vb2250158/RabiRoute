import assert from "node:assert/strict";
import test from "node:test";
import { notifyAstrbot } from "./astrbotAdapter.js";
import { createAstrBotThreads } from "./astrbotThreads.js";

const managedEnvironment = [
  "ASTRBOT_URL",
  "ASTRBOT_USERNAME",
  "ASTRBOT_PASSWORD",
  "ASTRBOT_SESSION_ID",
  "GATEWAY_MANAGER_URL",
  "GATEWAY_ID"
] as const;

test("Agent Sessions keeps AstrBot ChatUI history and sends on the same Dashboard session", async t => {
  const env = { ASTRBOT_URL: "http://fixture.invalid", ASTRBOT_USERNAME: "fixture", ASTRBOT_PASSWORD: "fixture-only" };
  const previous = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of previous) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  Object.assign(process.env, env);
  const send: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const ok = (data: unknown) => Response.json({ status: "ok", data });
    const nativeSession = { session_id: "native-a", display_name: "Original", platform_id: "webchat" };
    assert.equal(url.origin, env.ASTRBOT_URL);
    if (url.pathname === "/api/auth/login") return ok({ token: "fixture-token" });
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-token");
    if (url.pathname === "/api/chatui_project/list") return ok([]);
    if (url.pathname === "/api/chat/sessions") return ok([nativeSession]);
    if (url.pathname === "/api/chat/get_session") return ok({ session: nativeSession, history: [
      { id: 1, content: { type: "user", message: "question" } },
      { id: 2, content: { type: "bot", message: [{ type: "plain", text: "answer" }, { type: "plain", text: "hidden", chain_type: "reasoning" }] } }
    ] });
    if (url.pathname === "/api/chat/send") {
      send.push(JSON.parse(String(init?.body)));
      return new Response('data: {"type":"message_saved"}\n\n');
    }
    throw new Error(`Unexpected fixture route ${url.pathname}`);
  });
  const threads = createAstrBotThreads();
  const [thread] = await threads.list({ query: "original", limit: 5, offset: 0 });
  assert.equal((await threads.read(thread.id)).title, "Original");
  const recent = await threads.history({ sessionId: thread.id, limit: 1 });
  assert.equal(recent.entries[0].record.content, "answer");
  assert.equal((await threads.history({ sessionId: thread.id, cursor: recent.nextCursor })).entries[0].record.content, "question");
  await assert.rejects(threads.send({ threadId: "wrong", prompt: "do not send" }), { code: "DELIVERY_NOT_SENT" });
  assert.equal((await threads.send({ threadId: thread.id, prompt: "continue" })).acceptedBy, "astrbot_dashboard_chatui");
  assert.deepEqual(send, [{ session_id: "native-a", message: "continue", enable_streaming: false }]);
});

test("AstrBot delivery requires a ChatUI session and uses only /api/chat/send", async () => {
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const originalError = console.error;
  const previousEnvironment = new Map(managedEnvironment.map(key => [key, process.env[key]]));
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  let sendResponse = () => new Response('data: {"type":"plain","data":"reply"}\n\n', { status: 200 });

  process.env.ASTRBOT_URL = "http://127.0.0.1:6185/";
  process.env.ASTRBOT_USERNAME = "tester";
  process.env.ASTRBOT_PASSWORD = "password";
  delete process.env.ASTRBOT_SESSION_ID;
  delete process.env.GATEWAY_MANAGER_URL;
  delete process.env.GATEWAY_ID;
  console.log = () => undefined;
  console.error = () => undefined;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push({ url, init });
    if (url === "http://127.0.0.1:6185/api/auth/login") {
      return new Response(JSON.stringify({ status: "ok", data: { token: "token-1" } }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    if (url === "http://127.0.0.1:6185/api/chat/send") {
      return sendResponse();
    }
    throw new Error(`Unexpected AstrBot request: ${url}`);
  }) as typeof fetch;

  try {
    await assert.rejects(
      notifyAstrbot("missing session"),
      /ASTRBOT_SESSION_ID is required/
    );
    assert.equal(requests.length, 0);

    process.env.ASTRBOT_SESSION_ID = "session-123";
    await notifyAstrbot("hello");

    assert.deepEqual(requests.map(item => item.url), [
      "http://127.0.0.1:6185/api/auth/login",
      "http://127.0.0.1:6185/api/chat/send"
    ]);
    assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), {
      username: "tester",
      password: "password"
    });
    assert.deepEqual(JSON.parse(String(requests[1]?.init?.body)), {
      session_id: "session-123",
      message: "hello",
      enable_streaming: false
    });
    assert.ok(requests[0]?.init?.signal instanceof AbortSignal);
    assert.equal(requests[0]?.init?.signal, requests[1]?.init?.signal, "login and send share one deadline");
    assert.equal(requests.some(item => item.url.includes("rabiroute_agent")), false);
    assert.equal(requests.some(item => item.url.includes("/api/plug/")), false);

    sendResponse = () => Response.json({ status: "error", message: "Session is missing" });
    await assert.rejects(notifyAstrbot("known rejection"), /rejected the bound session/);
    sendResponse = () => new Response('data: {"type":"error","data":"failed"}\n\n');
    await assert.rejects(notifyAstrbot("stream error"), /stream reported an error/);
    sendResponse = () => new Response('data: {"type":"plain","chain_type":"tool_call","data":"progress"}\n\n');
    await assert.rejects(notifyAstrbot("progress only"), /is unconfirmed/);
    sendResponse = () => { throw new DOMException("deadline elapsed", "TimeoutError"); };
    await assert.rejects(notifyAstrbot("response lost"), /is unconfirmed/);
    sendResponse = () => new Response('data: {"type":"message_saved","data":{"id":"native-1"}}\n\n');
    await notifyAstrbot("saved reply without text", "original-call-target");
    assert.equal(JSON.parse(String(requests.at(-1)?.init?.body)).session_id, "original-call-target");
    assert.equal(requests.filter(item => item.url.endsWith("/api/chat/send")).length, 6, "each call sends at most once");
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    console.error = originalError;
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
