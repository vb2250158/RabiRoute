import assert from "node:assert/strict";
import test from "node:test";
import {
  assertMattermostEndpoint,
  buildMattermostPostBody,
  createMattermostDedupe,
  fetchMattermostBotIdentity,
  isSelfMattermostSender,
  mattermostAuthFrame,
  mattermostConversationId,
  mattermostIdentityNamespace,
  mattermostWsUrl,
  normalizeMattermostBaseUrl,
  normalizeMattermostError,
  parseMattermostEvent,
  sendMattermostMessage,
  setMattermostFetch,
  textFromMattermostEvent,
  textFromMattermostPost
} from "./mattermost.js";

function post(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "post-1",
    create_at: 1_700_000_000_000,
    user_id: "user-1",
    channel_id: "channel-1",
    root_id: "",
    message: "你好",
    type: "",
    metadata: { files: [] },
    ...patch
  };
}

function postedEvent(patch: Record<string, unknown> = {}, eventPatch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event: "posted",
    data: {
      channel_display_name: "小镇广场",
      channel_name: "town-square",
      channel_type: "O",
      post: JSON.stringify(post(patch)),
      sender_name: "alice",
      team_id: "team-1"
    },
    broadcast: { channel_id: "channel-1", team_id: "team-1" },
    seq: 7,
    ...eventPatch
  };
}

test("assertMattermostEndpoint names the missing configuration field", () => {
  assert.throws(() => assertMattermostEndpoint({}), /mattermostBaseUrl/);
  assert.throws(() => assertMattermostEndpoint({ baseUrl: "http://localhost:8065" }), /mattermostBotToken/);
  assert.throws(() => assertMattermostEndpoint({ baseUrl: "http://localhost:8065", token: "   " }), /mattermostBotToken/);
  assert.doesNotThrow(() => assertMattermostEndpoint({ baseUrl: "http://localhost:8065", token: "token" }));
});

test("normalizeMattermostBaseUrl accepts pasted variants and strips a repeated API prefix", () => {
  assert.equal(normalizeMattermostBaseUrl(""), "http://localhost:8065");
  assert.equal(normalizeMattermostBaseUrl(undefined), "http://localhost:8065");
  assert.equal(normalizeMattermostBaseUrl("https://mm.example.com/"), "https://mm.example.com");
  assert.equal(normalizeMattermostBaseUrl("mm.example.com:8065/"), "http://mm.example.com:8065");
  assert.equal(normalizeMattermostBaseUrl("https://mm.example.com/api/v4"), "https://mm.example.com");
  assert.equal(normalizeMattermostBaseUrl("wss://mm.example.com/api/v4/"), "https://mm.example.com");
  assert.equal(normalizeMattermostBaseUrl("https://mm.example.com/mattermost/"), "https://mm.example.com/mattermost");
  assert.equal(normalizeMattermostBaseUrl("http://127.0.0.1:8065"), "http://127.0.0.1:8065");
});

test("mattermostWsUrl maps the HTTP scheme to the websocket endpoint", () => {
  assert.equal(mattermostWsUrl("http://localhost:8065"), "ws://localhost:8065/api/v4/websocket");
  assert.equal(mattermostWsUrl("https://mm.example.com/"), "wss://mm.example.com/api/v4/websocket");
  assert.equal(
    mattermostWsUrl("https://mm.example.com/mattermost/api/v4"),
    "wss://mm.example.com/mattermost/api/v4/websocket"
  );
});

test("mattermostAuthFrame carries the token in the first frame", () => {
  assert.deepEqual(mattermostAuthFrame("token-1", 1), {
    seq: 1,
    action: "authentication_challenge",
    data: { token: "token-1" }
  });
  assert.equal(mattermostAuthFrame("token-1", 4).seq, 4);
  assert.throws(() => mattermostAuthFrame("  "), /mattermostBotToken/);
});

test("textFromMattermostPost keeps Markdown, appends the file placeholder and drops system posts", () => {
  assert.equal(textFromMattermostPost(post({ message: "**加粗** 你好" })), "**加粗** 你好");
  assert.equal(textFromMattermostPost(post({ message: "" })), "");
  assert.equal(textFromMattermostPost(post({ message: "看看这个", metadata: { files: [{ id: "file-1" }] } })), "看看这个 [file]");
  assert.equal(textFromMattermostPost(post({ message: "", metadata: { files: [{ id: "file-1" }] } })), "[file]");
  assert.equal(textFromMattermostPost(post({ message: "", file_ids: ["file-2"] })), "[file]");
  assert.equal(textFromMattermostPost(post({ message: "加入了频道", type: "system_join_channel" })), "");
  assert.equal(textFromMattermostPost(undefined), "");
});

test("textFromMattermostEvent accepts a raw frame, an event object or a post body", () => {
  const frame = JSON.stringify(postedEvent());
  assert.equal(textFromMattermostEvent(frame), "你好");
  assert.equal(textFromMattermostEvent(postedEvent()), "你好");
  assert.equal(textFromMattermostEvent(post({ message: "直接给 post" })), "直接给 post");
  // 不可路由的事件不应泄漏成正文。
  assert.equal(textFromMattermostEvent(JSON.stringify({ event: "typing" })), "");
  assert.equal(textFromMattermostEvent("{not-json"), "");
});

test("parseMattermostEvent reads the JSON string body and normalizes a channel message", () => {
  const parsed = parseMattermostEvent(JSON.stringify(postedEvent()));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.message.postId, "post-1");
  assert.equal(parsed.message.channelId, "channel-1");
  assert.equal(parsed.message.teamId, "team-1");
  assert.equal(parsed.message.userId, "user-1");
  assert.equal(parsed.message.senderName, "alice");
  assert.equal(parsed.message.text, "你好");
  assert.equal(parsed.message.messageType, "text");
  assert.equal(parsed.message.createAt, 1_700_000_000);
  assert.equal(parsed.message.conversationId, "channel:channel-1");
  assert.equal(parsed.message.rootId, undefined);
});

test("parseMattermostEvent switches the conversation key to the thread root", () => {
  const parsed = parseMattermostEvent(postedEvent({ root_id: "root-9", message: "线程回复" }));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.message.rootId, "root-9");
  assert.equal(parsed.message.conversationId, "channel:channel-1#root-9");
  assert.equal(mattermostConversationId("channel-1", "root-9"), "channel:channel-1#root-9");
  assert.throws(() => mattermostConversationId("  "), /channel id/);
});

test("parseMattermostEvent reports why an event is not routable", () => {
  const unsupported = parseMattermostEvent({ event: "typing", data: {}, broadcast: {} });
  assert.deepEqual(unsupported, { ok: false, reason: "unsupported_event" });
  const invalidJson = parseMattermostEvent("{not-json");
  assert.deepEqual(invalidJson, { ok: false, reason: "invalid_json" });
  const system = parseMattermostEvent(postedEvent({ type: "system_add_to_channel" }));
  assert.deepEqual(system, { ok: false, reason: "system_post" });
  const missingId = parseMattermostEvent(postedEvent({ id: "" }));
  assert.deepEqual(missingId, { ok: false, reason: "missing_id" });
  const invalidPost = parseMattermostEvent({
    event: "posted",
    data: { post: "not-json" },
    broadcast: { channel_id: "channel-1" }
  });
  assert.deepEqual(invalidPost, { ok: false, reason: "invalid_post" });
});

test("parseMattermostEvent falls back to the post channel and keeps a file body usable", () => {
  const parsed = parseMattermostEvent({
    event: "posted",
    data: { post: JSON.stringify(post({ message: "", metadata: { files: [{ id: "file-1" }] } })) },
    broadcast: {}
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.message.channelId, "channel-1");
  assert.equal(parsed.message.messageType, "file");
  assert.equal(parsed.message.text, "[file]");
});

test("mattermostIdentityNamespace prefers the configured team and falls back to the host", () => {
  assert.equal(mattermostIdentityNamespace("https://mm.example.com", "team-1"), "team:team-1");
  assert.equal(mattermostIdentityNamespace("https://mm.example.com:8443/sub", ""), "team:mm.example.com:8443");
});

test("isSelfMattermostSender matches by bot user id and by username", () => {
  assert.equal(isSelfMattermostSender({ userId: "bot-1" }, { id: "bot-1", username: "rabi" }), true);
  assert.equal(isSelfMattermostSender({ userId: "user-1", senderName: "Rabi" }, { id: "bot-1", username: "rabi" }), true);
  assert.equal(isSelfMattermostSender({ userId: "user-1", senderName: "alice" }, { id: "bot-1", username: "rabi" }), false);
  assert.equal(isSelfMattermostSender({ userId: "user-1" }, {}), false);
  assert.equal(isSelfMattermostSender({ userId: "" }, { id: "" }), false);
});

test("createMattermostDedupe admits a post once and evicts the oldest beyond capacity", () => {
  const dedupe = createMattermostDedupe(2);
  assert.equal(dedupe.admit("post-a"), true);
  assert.equal(dedupe.admit("post-a"), false);
  assert.equal(dedupe.admit(""), false);
  assert.equal(dedupe.admit("post-b"), true);
  assert.equal(dedupe.admit("post-c"), true);
  assert.equal(dedupe.size(), 2);
  // post-a 已被挤出窗口，重新入站按新消息处理。
  assert.equal(dedupe.admit("post-a"), true);
  dedupe.clear();
  assert.equal(dedupe.size(), 0);
});

test("a repeated posted event is dropped before it reaches the Agent", () => {
  const dedupe = createMattermostDedupe();
  const frame = JSON.stringify(postedEvent());
  const first = parseMattermostEvent(frame);
  const second = parseMattermostEvent(frame);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.equal(dedupe.admit(first.message.postId), true);
  assert.equal(dedupe.admit(second.message.postId), false);
  assert.equal(dedupe.size(), 1);
});

test("normalizeMattermostError keeps Error, string and Mattermost API diagnostics", () => {
  assert.equal(normalizeMattermostError(new Error("boom")), "boom");
  assert.equal(normalizeMattermostError(Object.assign(new Error("socket closed"), { code: "ECONNRESET" })), "ECONNRESET: socket closed");
  assert.equal(normalizeMattermostError("plain failure"), "plain failure");
  assert.equal(
    normalizeMattermostError({ status_code: 401, id: "api.context.session_expired.app_error", message: "Invalid or expired session" }),
    "401: Invalid or expired session"
  );
  assert.equal(normalizeMattermostError({ error: { code: 403, message: "Forbidden" } }), "403: Forbidden");
  assert.equal(normalizeMattermostError(42), "42");
});

test("buildMattermostPostBody keeps the documented payload and only adds root_id on demand", () => {
  assert.deepEqual(buildMattermostPostBody({ channelId: "channel-1", text: "hello" }), {
    channel_id: "channel-1",
    message: "hello"
  });
  assert.deepEqual(buildMattermostPostBody({ channelId: " channel-1 ", text: "hello", rootId: "root-9" }), {
    channel_id: "channel-1",
    message: "hello",
    root_id: "root-9"
  });
  assert.throws(() => buildMattermostPostBody({ text: "hello" }), /channel id/);
  assert.throws(() => buildMattermostPostBody({ channelId: "channel-1", text: "   " }), /message text/);
});

test("sendMattermostMessage posts channel_id and message with a bearer token", async (t) => {
  const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
  setMattermostFetch((async (url: unknown, init?: unknown) => {
    calls.push({ url: String(url), init: init as Record<string, unknown> });
    return new Response(JSON.stringify({ id: "post-9" }), {
      status: 201,
      headers: { "content-type": "application/json" }
    });
  }) as typeof globalThis.fetch);
  t.after(() => setMattermostFetch(undefined));

  const result = await sendMattermostMessage(
    { baseUrl: "http://localhost:8065/", token: " token-1 " },
    { channelId: "channel-1", text: "hello" }
  );

  assert.equal(result.postId, "post-9");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://localhost:8065/api/v4/posts");
  assert.equal(calls[0].init.method, "POST");
  assert.equal((calls[0].init.headers as Record<string, string>).authorization, "Bearer token-1");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { channel_id: "channel-1", message: "hello" });
});

test("sendMattermostMessage reports HTTP rejection and transport failure", async (t) => {
  setMattermostFetch((async () => new Response(
    JSON.stringify({ id: "api.context.permissions.app_error", message: "Insufficient permissions", status_code: 403 }),
    { status: 403, headers: { "content-type": "application/json" } }
  )) as typeof globalThis.fetch);
  await assert.rejects(
    () => sendMattermostMessage({ baseUrl: "http://localhost:8065", token: "token-1" }, { channelId: "channel-1", text: "hi" }),
    /Mattermost send rejected: HTTP 403 api\.context\.permissions\.app_error: Insufficient permissions/
  );

  setMattermostFetch((async () => {
    throw new Error("connect ECONNREFUSED");
  }) as typeof globalThis.fetch);
  await assert.rejects(
    () => sendMattermostMessage({ baseUrl: "http://localhost:8065", token: "token-1" }, { channelId: "channel-1", text: "hi" }),
    /Mattermost send request failed: connect ECONNREFUSED/
  );
  t.after(() => setMattermostFetch(undefined));
});

test("fetchMattermostBotIdentity reads id and username from users/me", async (t) => {
  const urls: string[] = [];
  setMattermostFetch((async (url: unknown) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ id: "bot-1", username: "rabi" }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof globalThis.fetch);
  t.after(() => setMattermostFetch(undefined));

  const identity = await fetchMattermostBotIdentity({ baseUrl: "http://localhost:8065", token: "token-1" });
  assert.deepEqual(identity, { id: "bot-1", username: "rabi" });
  assert.equal(urls[0], "http://localhost:8065/api/v4/users/me");

  setMattermostFetch((async () => new Response(JSON.stringify({ message: "Invalid or expired session" }), {
    status: 401,
    headers: { "content-type": "application/json" }
  })) as typeof globalThis.fetch);
  await assert.rejects(
    () => fetchMattermostBotIdentity({ baseUrl: "http://localhost:8065", token: "token-1" }),
    /Mattermost identity lookup rejected: HTTP 401/
  );
});
