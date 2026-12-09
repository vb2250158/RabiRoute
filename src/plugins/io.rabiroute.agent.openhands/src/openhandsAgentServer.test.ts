import assert from "node:assert/strict";
import test from "node:test";
import {
  OPENHANDS_SESSION_KEY_HEADER,
  buildOpenHandsMessageBody,
  buildOpenHandsStartBody
} from "./openhandsContract.js";
import {
  OpenHandsAgentServerClient,
  OpenHandsServerError,
  type OpenHandsHttpRequest,
  type OpenHandsHttpResult,
  type OpenHandsTransport
} from "./openhandsAgentServer.js";

type Scripted = { status: number; body?: unknown; text?: string } | Error;

/** A transport that records every request and replays scripted answers. */
function scriptedTransport(answers: Scripted[]): { transport: OpenHandsTransport; requests: OpenHandsHttpRequest[] } {
  const requests: OpenHandsHttpRequest[] = [];
  const transport: OpenHandsTransport = async request => {
    requests.push(request);
    const answer = answers.shift();
    if (answer === undefined) throw new Error("no scripted answer left");
    if (answer instanceof Error) throw answer;
    const text = answer.text ?? (answer.body === undefined ? "" : JSON.stringify(answer.body));
    const result: OpenHandsHttpResult = { status: answer.status, text, body: answer.body };
    return result;
  };
  return { transport, requests };
}

const CONVERSATION_ID = "4f6a9d0e-1111-4222-8333-444455556666";

function client(transport: OpenHandsTransport, overrides: { apiKey?: string; baseUrl?: string } = {}): OpenHandsAgentServerClient {
  return new OpenHandsAgentServerClient({
    baseUrl: overrides.baseUrl ?? "http://127.0.0.1:8000",
    ...(overrides.apiKey === undefined ? {} : { apiKey: overrides.apiKey }),
    timeoutMs: 5_000,
    transport
  });
}

test("the session API key is sent only when configured", async () => {
  const withKey = scriptedTransport([{ status: 200, body: { items: [] } }]);
  await client(withKey.transport, { apiKey: "secret-key" }).searchConversations();
  assert.equal(withKey.requests[0]!.headers[OPENHANDS_SESSION_KEY_HEADER], "secret-key");

  const withoutKey = scriptedTransport([{ status: 200, body: { items: [] } }]);
  await client(withoutKey.transport).searchConversations();
  assert.equal(OPENHANDS_SESSION_KEY_HEADER in withoutKey.requests[0]!.headers, false);
});

test("conversation search uses the /api prefix and the documented page limit", async () => {
  const { transport, requests } = scriptedTransport([{
    status: 200,
    body: {
      items: [{ id: CONVERSATION_ID, title: "已有会话", workspace: { working_dir: "C:\\w" }, updated_at: "2026-12-09T12:00:00Z" }],
      next_page_id: null
    }
  }]);
  const page = await client(transport).searchConversations({ limit: 100 });
  assert.equal(page.conversations.length, 1);
  assert.equal(page.conversations[0]!.id, CONVERSATION_ID);
  assert.equal(page.nextPageId, undefined);
  assert.equal(requests[0]!.url, "http://127.0.0.1:8000/api/conversations/search?limit=100");
  assert.equal(requests[0]!.method, "GET");
});

test("a bound delivery posts to the conversation's own events route", async () => {
  const { transport, requests } = scriptedTransport([{ status: 200, body: { success: true } }]);
  await client(transport).sendMessage(CONVERSATION_ID, buildOpenHandsMessageBody("第一条"));
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.method, "POST");
  assert.equal(requests[0]!.url, `http://127.0.0.1:8000/api/conversations/${CONVERSATION_ID}/events`);
  assert.deepEqual(JSON.parse(requests[0]!.body ?? "{}"), {
    role: "user", content: [{ type: "text", text: "第一条" }], run: true
  });
  assert.equal(requests[0]!.headers["content-type"], "application/json");
});

test("two consecutive deliveries to the same conversation never create a conversation", async () => {
  const { transport, requests } = scriptedTransport([
    { status: 200, body: { success: true } },
    { status: 200, body: { success: true } }
  ]);
  const server = client(transport);
  await server.sendMessage(CONVERSATION_ID, buildOpenHandsMessageBody("第一条"));
  await server.sendMessage(CONVERSATION_ID, buildOpenHandsMessageBody("第二条"));
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests.map(request => request.url),
    [
      `http://127.0.0.1:8000/api/conversations/${CONVERSATION_ID}/events`,
      `http://127.0.0.1:8000/api/conversations/${CONVERSATION_ID}/events`
    ]
  );
  assert.equal(requests.some(request => request.url.endsWith("/api/conversations")), false);
});

test("creating reports 201 as a new conversation and 200 as an idempotent reuse", async () => {
  const created = scriptedTransport([{ status: 201, body: { id: CONVERSATION_ID, title: "T", workspace: { working_dir: "C:\\w" } } }]);
  const first = await client(created.transport).startConversation(buildOpenHandsStartBody({
    conversationId: CONVERSATION_ID, workspace: "C:\\w", message: "首投"
  }));
  assert.equal(first.created, true);
  assert.equal(first.conversation.id, CONVERSATION_ID);
  assert.equal(created.requests[0]!.url, "http://127.0.0.1:8000/api/conversations");

  const reused = scriptedTransport([{ status: 200, body: { id: CONVERSATION_ID } }]);
  const second = await client(reused.transport).startConversation(buildOpenHandsStartBody({
    conversationId: CONVERSATION_ID, workspace: "C:\\w", message: "首投"
  }));
  assert.equal(second.created, false);
  assert.equal(second.status, 200);
});

test("a create response without a conversation id is reported as uncertain", async () => {
  const { transport } = scriptedTransport([{ status: 201, body: { accepted: true } }]);
  await assert.rejects(
    () => client(transport).startConversation({ conversation_id: CONVERSATION_ID, workspace: { working_dir: "C:\\w" } }),
    (error: unknown) => {
      assert.ok(error instanceof OpenHandsServerError);
      assert.equal(error.failure.class, "protocol");
      assert.equal(error.uncertain, true);
      return true;
    }
  );
});

test("missing conversation, live gateway run and saved-but-not-run are distinguished", async () => {
  await assert.rejects(
    () => client(scriptedTransport([{ status: 404, body: { detail: "Conversation not found" } }]).transport)
      .sendMessage(CONVERSATION_ID, buildOpenHandsMessageBody("x")),
    (error: unknown) => {
      assert.ok(error instanceof OpenHandsServerError);
      assert.equal(error.failure.class, "session");
      assert.equal(error.status, 404);
      return true;
    }
  );

  await assert.rejects(
    () => client(scriptedTransport([{ status: 409, body: { detail: "Gateway run in progress" } }]).transport)
      .sendMessage(CONVERSATION_ID, buildOpenHandsMessageBody("x")),
    (error: unknown) => {
      assert.ok(error instanceof OpenHandsServerError);
      assert.equal(error.failure.class, "turn");
      assert.match(error.message, /gateway run/);
      return true;
    }
  );

  await assert.rejects(
    () => client(scriptedTransport([{ status: 429 }]).transport).sendMessage(CONVERSATION_ID, buildOpenHandsMessageBody("x")),
    (error: unknown) => {
      assert.ok(error instanceof OpenHandsServerError);
      assert.match(error.failure.message, /消息已保存/);
      assert.match(error.failure.repair, /不要重发/);
      return true;
    }
  );
});

test("401 is an auth failure and names the header the server expects", async () => {
  await assert.rejects(
    () => client(scriptedTransport([{ status: 401, body: { detail: "Invalid session API key" } }]).transport)
      .searchConversations(),
    (error: unknown) => {
      assert.ok(error instanceof OpenHandsServerError);
      assert.equal(error.failure.class, "auth");
      assert.match(error.message, new RegExp(OPENHANDS_SESSION_KEY_HEADER));
      return true;
    }
  );
});

test("a timeout is uncertain and an unreachable server is a service failure", async () => {
  const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  await assert.rejects(
    () => client(scriptedTransport([timeout]).transport).sendMessage(CONVERSATION_ID, buildOpenHandsMessageBody("x")),
    (error: unknown) => {
      assert.ok(error instanceof OpenHandsServerError);
      assert.equal(error.failure.class, "timeout");
      assert.equal(error.uncertain, true);
      assert.match(error.failure.repair, /不会自动重发/);
      return true;
    }
  );

  const refused = Object.assign(new Error("fetch failed"), { name: "TypeError", code: "ECONNREFUSED" });
  await assert.rejects(
    () => client(scriptedTransport([refused]).transport).sendMessage(CONVERSATION_ID, buildOpenHandsMessageBody("x")),
    (error: unknown) => {
      assert.ok(error instanceof OpenHandsServerError);
      assert.equal(error.failure.class, "service");
      assert.equal(error.uncertain, false);
      return true;
    }
  );
});

test("health probing never throws and reports an unauthenticated server as unhealthy", async () => {
  const ok = await client(scriptedTransport([{ status: 200, body: { status: "ok" } }]).transport).alive();
  assert.equal(ok.healthy, true);
  assert.equal(ok.status, 200);

  const denied = await client(scriptedTransport([{ status: 401 }]).transport).alive();
  assert.equal(denied.healthy, false);
  assert.match(denied.detail, /鉴权/);

  const dead = await client(scriptedTransport([Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })]).transport).alive();
  assert.equal(dead.healthy, false);
  assert.match(dead.detail, /无法连接/);
});

test("reading the final response treats a missing conversation as empty output", async () => {
  const ok = await client(scriptedTransport([{ status: 200, body: { response: "完成" } }]).transport).finalResponse(CONVERSATION_ID);
  assert.equal(ok, "完成");
  const missing = await client(scriptedTransport([{ status: 404 }]).transport).finalResponse(CONVERSATION_ID);
  assert.equal(missing, "");
});

test("an explicit run resumes a conversation whose run was refused", async () => {
  const { transport, requests } = scriptedTransport([{ status: 200, body: { success: true } }]);
  await client(transport).runConversation(CONVERSATION_ID);
  assert.equal(requests[0]!.url, `http://127.0.0.1:8000/api/conversations/${CONVERSATION_ID}/run`);
});
