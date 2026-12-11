import assert from "node:assert/strict";
import test from "node:test";
import {
  assertMatrixEndpoint,
  createMatrixDeduplicator,
  disposeMatrixClients,
  eventsFromMatrixSync,
  loginMatrixWithPassword,
  matrixSyncUrl,
  matrixTxnId,
  normalizeMatrixError,
  normalizeMatrixHomeserver,
  repliedEventIdFromMatrixEvent,
  requestMatrixSync,
  resetMatrixFetch,
  sendMatrixMessage,
  sessionKeyFromMatrixRoom,
  setMatrixFetch,
  textFromMatrixEvent,
  type MatrixEndpoint,
  type MatrixFetch,
  type MatrixResponse
} from "./matrix.js";

function endpoint(patch: Partial<MatrixEndpoint> = {}): MatrixEndpoint {
  return {
    homeserverUrl: "https://matrix.example.org",
    accessToken: ["test", "access", "token"].join("-"),
    password: "",
    userId: "@rabi:example.org",
    ...patch
  };
}

function okResponse(payload: unknown): MatrixResponse {
  return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
}

function errorResponse(status: number, payload: unknown): MatrixResponse {
  return { ok: false, status, json: async () => payload, text: async () => JSON.stringify(payload) };
}

type RecordedCall = { url: string; init: Readonly<{ method: string; headers: Readonly<Record<string, string>>; body?: string; signal?: AbortSignal }> };

function recordingFetch(calls: RecordedCall[], respond: (call: RecordedCall) => MatrixResponse | Promise<MatrixResponse>): MatrixFetch {
  return async (url, init) => {
    const call = { url, init };
    calls.push(call);
    return respond(call);
  };
}

test("Matrix endpoint validation names every missing field", () => {
  assert.throws(() => assertMatrixEndpoint({}), /matrixHomeserverUrl/);
  assert.throws(() => assertMatrixEndpoint({ homeserverUrl: "https://matrix.example.org" }), /matrixUserId/);
  assert.throws(
    () => assertMatrixEndpoint({ homeserverUrl: "https://matrix.example.org", userId: "@rabi:example.org" }),
    /matrixAccessToken/
  );
  assert.doesNotThrow(() => assertMatrixEndpoint(endpoint()));
  // A password-only configuration still passes: the token is obtained at runtime.
  assert.doesNotThrow(() => assertMatrixEndpoint(endpoint({ accessToken: "", password: "secret" })));
});

test("Matrix homeserver normalization adds a protocol and drops trailing slashes", () => {
  assert.equal(normalizeMatrixHomeserver("matrix.example.org"), "https://matrix.example.org");
  assert.equal(normalizeMatrixHomeserver("  https://matrix.example.org///  "), "https://matrix.example.org");
  assert.equal(normalizeMatrixHomeserver("http://localhost:8008/"), "http://localhost:8008");
  assert.equal(normalizeMatrixHomeserver(""), "");
  assert.equal(normalizeMatrixHomeserver(undefined), "");
});

test("Matrix rooms become conversation keys and transaction ids stay unique", () => {
  assert.equal(sessionKeyFromMatrixRoom("!room:example.org"), "room:!room:example.org");
  assert.equal(sessionKeyFromMatrixRoom("  !dm:example.org "), "room:!dm:example.org");
  assert.equal(sessionKeyFromMatrixRoom(""), "");

  assert.match(matrixTxnId(), /^rabi-\d+-[0-9a-f]{12}$/);
  assert.ok(matrixTxnId(1700000000000).startsWith("rabi-1700000000000-"));
  assert.notEqual(matrixTxnId(), matrixTxnId());
});

test("Matrix text normalization covers text, attachments and emotes", () => {
  const message = (msgtype: string, body?: unknown) => ({ type: "m.room.message", content: { msgtype, ...(body === undefined ? {} : { body }) } });
  assert.equal(textFromMatrixEvent(message("m.text", "hello")), "hello");
  assert.equal(textFromMatrixEvent(message("m.image", "photo.png")), "[image]");
  assert.equal(textFromMatrixEvent(message("m.file", "report.pdf")), "[file]");
  assert.equal(textFromMatrixEvent(message("m.audio", "voice.ogg")), "[voice]");
  assert.equal(textFromMatrixEvent(message("m.video", "clip.mp4")), "[video]");
  assert.equal(textFromMatrixEvent(message("m.emote", "waves")), "* waves");
  assert.equal(textFromMatrixEvent(message("m.text")), "");
  assert.equal(textFromMatrixEvent(message("m.location", "geo:1,2")), "");
  assert.equal(textFromMatrixEvent({ type: "m.room.member", content: { membership: "join" } }), "");
  assert.equal(textFromMatrixEvent({ type: "m.room.message" }), "");
  assert.equal(textFromMatrixEvent(null), "");
  assert.equal(textFromMatrixEvent("m.room.message"), "");
});

test("Matrix reply references read m.relates_to.m.in_reply_to", () => {
  assert.equal(
    repliedEventIdFromMatrixEvent({ content: { "m.relates_to": { "m.in_reply_to": { event_id: "$parent" } } } }),
    "$parent"
  );
  assert.equal(repliedEventIdFromMatrixEvent({ content: { "m.relates_to": { rel_type: "m.thread" } } }), undefined);
  assert.equal(repliedEventIdFromMatrixEvent({ content: {} }), undefined);
  assert.equal(repliedEventIdFromMatrixEvent(undefined), undefined);
});

test("Matrix error normalization keeps platform codes", () => {
  assert.equal(normalizeMatrixError(new Error("boom")), "boom");
  const coded = Object.assign(new Error("socket closed"), { code: "ECONNRESET" });
  assert.equal(normalizeMatrixError(coded), "ECONNRESET: socket closed");
  assert.equal(normalizeMatrixError("plain failure"), "plain failure");
  assert.equal(normalizeMatrixError({ errcode: "M_FORBIDDEN", error: "not allowed" }), "M_FORBIDDEN: not allowed");
  assert.equal(normalizeMatrixError({ code: "HTTP_500", message: "server error" }), "HTTP_500: server error");
  assert.equal(normalizeMatrixError({ error: "only message" }), "only message");
  assert.equal(normalizeMatrixError({ errcode: "M_UNKNOWN" }), "M_UNKNOWN");
});

test("Matrix deduplicator admits each event id once and keeps a bounded map", () => {
  const dedupe = createMatrixDeduplicator(3);
  assert.equal(dedupe.admit("$event-1"), true);
  assert.equal(dedupe.admit("$event-1"), false);
  assert.equal(dedupe.admit(""), false);
  assert.equal(dedupe.admit("$event-2"), true);
  assert.equal(dedupe.admit("$event-3"), true);
  assert.equal(dedupe.size, 3);
  assert.equal(dedupe.admit("$event-4"), true);
  assert.equal(dedupe.size, 3);
  // The oldest key is evicted first, so it becomes admissible again.
  assert.equal(dedupe.has("$event-1"), false);
  assert.equal(dedupe.admit("$event-1"), true);

  const production = createMatrixDeduplicator();
  for (let index = 0; index < 1001; index += 1) produce(production, `$event-${index}`);
  assert.equal(production.size, 1000);

  function produce(deduplicator: ReturnType<typeof createMatrixDeduplicator>, id: string): void {
    deduplicator.admit(id);
  }
});

test("Matrix sync URL carries the cursor, long-poll timeout and one-off filter", () => {
  const first = matrixSyncUrl({ homeserverUrl: "matrix.example.org/" }, { timeoutMs: 30000, timelineLimit: 20 });
  assert.ok(first.startsWith("https://matrix.example.org/_matrix/client/v3/sync?"));
  assert.match(first, /timeout=30000/);
  assert.match(first, /filter=/);
  assert.doesNotMatch(first, /since=/);

  const next = matrixSyncUrl({ homeserverUrl: "https://matrix.example.org" }, { since: "s1" });
  assert.match(next, /since=s1/);
  assert.match(next, /timeout=30000/);
  assert.doesNotMatch(next, /filter=/);
  assert.throws(() => matrixSyncUrl({ homeserverUrl: "" }), /matrixHomeserverUrl/);
});

test("Matrix sync output flattens joined rooms and ignores invitations", () => {
  const payload = {
    next_batch: "s2",
    rooms: {
      join: {
        "!room:example.org": {
          timeline: {
            events: [
              { type: "m.room.message", event_id: "$event-1", sender: "@alice:example.org", content: { msgtype: "m.text", body: "hi" } },
              { type: "m.room.member", event_id: "$event-2", sender: "@alice:example.org", content: { membership: "join" } }
            ]
          }
        }
      },
      invite: { "!invited:example.org": { invite_state: { events: [{ type: "m.room.message", content: { msgtype: "m.text", body: "ignored" } }] } } }
    }
  };
  const { nextBatch, events } = eventsFromMatrixSync(payload);
  assert.equal(nextBatch, "s2");
  assert.equal(events.length, 2);
  assert.equal(events[0]?.roomId, "!room:example.org");
  assert.equal(events[0]?.event.event_id, "$event-1");

  assert.equal(eventsFromMatrixSync(undefined).events.length, 0);
  assert.equal(eventsFromMatrixSync({ rooms: { invite: {} } }).events.length, 0);
});

test("Matrix sync request uses a bearer token and reports HTTP errors", async (t) => {
  const calls: RecordedCall[] = [];
  setMatrixFetch(recordingFetch(calls, () => okResponse({ next_batch: "s3", rooms: { join: {} } })));
  t.after(() => resetMatrixFetch());

  const result = await requestMatrixSync(endpoint(), { since: "s2", timeoutMs: 1000 });
  assert.equal(result.nextBatch, "s3");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.init.method, "GET");
  assert.equal(calls[0]?.init.headers.Authorization, "Bearer test-access-token");
  assert.match(calls[0]!.url, /since=s2/);

  setMatrixFetch(recordingFetch(calls, () => errorResponse(401, { errcode: "M_UNKNOWN_TOKEN", error: "Invalid access token" })));
  await assert.rejects(requestMatrixSync(endpoint(), {}), /Matrix 同步失败：HTTP 401 M_UNKNOWN_TOKEN/);
  await assert.rejects(requestMatrixSync(endpoint({ accessToken: "" }), {}), /matrixAccessToken/);
});

test("Matrix password login exchanges a token without persisting it", async (t) => {
  const calls: RecordedCall[] = [];
  setMatrixFetch(recordingFetch(calls, () => okResponse({ access_token: "fresh-token", user_id: "@rabi:example.org" })));
  t.after(() => resetMatrixFetch());

  const login = await loginMatrixWithPassword(endpoint({ accessToken: "", password: "s3cret" }));
  assert.equal(login.accessToken, "fresh-token");
  assert.equal(login.userId, "@rabi:example.org");
  assert.equal(calls[0]?.url, "https://matrix.example.org/_matrix/client/v3/login");
  assert.equal(calls[0]?.init.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), {
    type: "m.login.password",
    identifier: { type: "m.id.user", user: "@rabi:example.org" },
    password: "s3cret"
  });

  setMatrixFetch(recordingFetch(calls, () => errorResponse(403, { errcode: "M_FORBIDDEN", error: "Invalid password" })));
  await assert.rejects(loginMatrixWithPassword(endpoint({ accessToken: "", password: "wrong" })), /Matrix 登录失败：HTTP 403/);
  await assert.rejects(loginMatrixWithPassword(endpoint({ accessToken: "", password: "" })), /matrixPassword/);
});

test("Matrix send builds an idempotent PUT and reuses the same transaction id", async (t) => {
  const calls: RecordedCall[] = [];
  setMatrixFetch(recordingFetch(calls, () => okResponse({ event_id: "$event-9" })));
  t.after(() => resetMatrixFetch());

  const first = await sendMatrixMessage(endpoint(), { roomId: "!room:example.org", text: "你好", txnId: "rabi-fixed-1" });
  assert.equal(
    calls[0]?.url,
    "https://matrix.example.org/_matrix/client/v3/rooms/!room%3Aexample.org/send/m.room.message/rabi-fixed-1"
  );
  assert.equal(calls[0]?.init.method, "PUT");
  assert.equal(calls[0]?.init.headers.Authorization, "Bearer test-access-token");
  assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { msgtype: "m.text", body: "你好" });
  assert.equal(first.eventId, "$event-9");
  assert.equal(first.txnId, "rabi-fixed-1");

  // The retry must reach the exact same endpoint so the homeserver deduplicates it.
  await sendMatrixMessage(endpoint(), { roomId: "!room:example.org", text: "你好", txnId: "rabi-fixed-1" });
  assert.equal(calls[1]?.url, calls[0]?.url);

  const generated = await sendMatrixMessage(endpoint(), { roomId: "!room:example.org", text: "hi" });
  assert.match(generated.txnId, /^rabi-\d+-[0-9a-f]{12}$/);
  assert.match(String(calls[2]?.url), new RegExp(`/send/m\\.room\\.message/${generated.txnId}$`));
});

test("Matrix send reports transport and platform failures as Chinese errors", async (t) => {
  const calls: RecordedCall[] = [];
  setMatrixFetch(recordingFetch(calls, () => errorResponse(403, { errcode: "M_FORBIDDEN", error: "not allowed" })));
  t.after(() => resetMatrixFetch());

  await assert.rejects(
    sendMatrixMessage(endpoint(), { roomId: "!room:example.org", text: "hi" }),
    /Matrix 发送失败：HTTP 403 M_FORBIDDEN: not allowed/
  );
  await assert.rejects(sendMatrixMessage(endpoint(), { roomId: "", text: "hi" }), /roomId/);
  await assert.rejects(sendMatrixMessage(endpoint(), { roomId: "!room:example.org", text: "   " }), /消息正文/);
  await assert.rejects(sendMatrixMessage(endpoint({ accessToken: "" }), { roomId: "!room:example.org", text: "hi" }), /matrixAccessToken/);
});

test("Matrix disposal aborts in-flight sends", async (t) => {
  setMatrixFetch((_url, init) => new Promise<MatrixResponse>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  t.after(() => {
    resetMatrixFetch();
    disposeMatrixClients();
  });

  const sending = sendMatrixMessage(endpoint(), { roomId: "!room:example.org", text: "hi", txnId: "rabi-abort-1" });
  disposeMatrixClients();
  await assert.rejects(sending, /Matrix 发送已取消/);
  // Releasing twice stays harmless.
  assert.doesNotThrow(() => disposeMatrixClients());
});
