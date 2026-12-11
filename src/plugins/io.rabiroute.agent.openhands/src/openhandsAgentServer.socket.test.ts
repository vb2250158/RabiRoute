import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import {
  OPENHANDS_SESSION_KEY_HEADER,
  buildOpenHandsMessageBody,
  buildOpenHandsStartBody
} from "./openhandsContract.js";
import { OpenHandsAgentServerClient } from "./openhandsAgentServer.js";
import { currentOpenHandsState, notifyOpenHands, resetOpenHandsState } from "./openhands.js";
import { createOpenHandsThreads } from "./openhandsThreads.js";

const threadId = "8f14e45f-ceea-467a-9a4d-9d3d4f0c2a11";

/**
 * Socket-level proof of the documented shapes.
 *
 * A real HTTP listener (not a mocked transport) confirms the adapter's URLs, verbs,
 * headers and bodies travel intact, and that two deliveries into a bound
 * conversation never touch the create route.
 */

type Recorded = { method: string; url: string; apiKey?: string; body: string };

async function startAgentServer(): Promise<{ baseUrl: string; requests: Recorded[]; close: () => Promise<void> }> {
  const requests: Recorded[] = [];
  const created = new Set<string>();
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk.toString(); });
    request.on("end", () => {
      const apiKey = request.headers[OPENHANDS_SESSION_KEY_HEADER.toLowerCase()];
      requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        ...(typeof apiKey === "string" ? { apiKey } : {}),
        body
      });
      const send = (status: number, payload: unknown): void => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(payload));
      };
      if (request.method === "GET" && request.url === "/alive") return send(200, { status: "ok" });
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === `/api/conversations/${threadId}/events/search`) {
        const olderPage = url.searchParams.get("page_id") === "old-event";
        return send(200, { items: [{
          kind: "MessageEvent", id: olderPage ? "old-event" : "new-event",
          timestamp: olderPage ? "2026-12-09T12:00:00.000001" : "2026-12-09T12:00:00.000002",
          llm_message: { role: olderPage ? "user" : "assistant", content: [{ type: "text", text: olderPage ? "question" : "answer" }] }
        }], next_page_id: olderPage ? null : "old-event" });
      }
      if (request.method === "GET" && url.pathname === `/api/conversations/${threadId}`) {
        return send(200, { id: threadId, title: "已有会话", workspace: { working_dir: "C:\\work" } });
      }
      if (request.method === "GET" && request.url?.startsWith("/api/conversations/search")) {
        return send(200, {
          items: [{
            id: "8f14e45f-ceea-467a-9a4d-9d3d4f0c2a11",
            title: "已有会话",
            workspace: { working_dir: "C:\\work" },
            updated_at: "2026-12-09T12:00:00Z",
            runtime_info: { available: true }
          }],
          next_page_id: null
        });
      }
      if (request.method === "POST" && request.url === "/api/conversations") {
        const parsed = JSON.parse(body || "{}") as { conversation_id?: string; title?: string };
        if (!parsed.conversation_id) return send(422, { detail: "missing conversation id" });
        const status = created.has(parsed.conversation_id) ? 200 : 201;
        created.add(parsed.conversation_id);
        return send(status, {
          id: parsed.conversation_id,
          title: parsed.title ?? null,
          workspace: { working_dir: "C:\\work" },
          runtime_info: { available: true }
        });
      }
      if (request.method === "POST" && request.url?.endsWith("/events")) return send(200, { success: true });
      return send(404, { detail: "not found" });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    })
  };
}

test("Agent Sessions lists, pages and sends on the same OpenHands conversation", async t => {
  const server = await startAgentServer();
  t.after(server.close);
  const threads = createOpenHandsThreads(() => new OpenHandsAgentServerClient({ baseUrl: server.baseUrl }));
  const [thread] = await threads.list({ query: "已有会话", limit: 10, offset: 0, allowedWorkspaces: [] });
  assert.equal(thread.id, threadId);
  assert.equal((await threads.read(thread.id)).cwd, "C:\\work");
  const recent = await threads.history({ sessionId: thread.id, limit: 1 });
  assert.equal(recent.nextCursor, "old-event");
  assert.equal(recent.entries[0].record.content, "answer");
  const older = await threads.history({ sessionId: thread.id, cursor: recent.nextCursor });
  assert.equal(older.entries[0].record.role, "user");
  assert.ok(older.entries[0].sequence < recent.entries[0].sequence);
  await assert.rejects(threads.send({ threadId: "other", cwd: "", prompt: "do not send" }), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(threads.send({ threadId, cwd: "C:\\wrong", prompt: "do not send" }), { code: "DELIVERY_NOT_SENT" });
  assert.equal((await threads.send({ threadId, cwd: "C:\\work", prompt: "continue" })).acceptedBy, "openhands_agent_server");
  assert.deepEqual(server.requests.filter(item => item.method === "POST").map(item => [item.url, JSON.parse(item.body)]), [
    [`/api/conversations/${threadId}/events`, buildOpenHandsMessageBody("continue")]
  ]);
});

test("two deliveries into a bound conversation stay on the events route over a real socket", async t => {
  const server = await startAgentServer();
  t.after(async () => { await server.close(); });
  const conversationId = "8f14e45f-ceea-467a-9a4d-9d3d4f0c2a11";
  const client = new OpenHandsAgentServerClient({ baseUrl: server.baseUrl, apiKey: "k-1", timeoutMs: 5_000 });

  const alive = await client.alive();
  assert.equal(alive.healthy, true);

  await client.sendMessage(conversationId, buildOpenHandsMessageBody("第一条"));
  await client.sendMessage(conversationId, buildOpenHandsMessageBody("第二条"));

  const posts = server.requests.filter(request => request.method === "POST");
  assert.deepEqual(posts.map(request => request.url), [
    `/api/conversations/${conversationId}/events`,
    `/api/conversations/${conversationId}/events`
  ]);
  assert.equal(posts.some(request => request.url === "/api/conversations"), false);
  assert.deepEqual(JSON.parse(posts[0]!.body), { role: "user", content: [{ type: "text", text: "第一条" }], run: true });
  assert.deepEqual(JSON.parse(posts[1]!.body), { role: "user", content: [{ type: "text", text: "第二条" }], run: true });
  assert.equal(posts[0]!.apiKey, "k-1");
  assert.ok(server.requests.some(request => request.url === "/alive"));
});

test("distinct unbound deliveries each send their first message and same-ID replay never claims success", async t => {
  const server = await startAgentServer();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-openhands-delivery-"));
  const originalDataDir = config.dataDir;
  config.dataDir = temp;
  const originalEnv = { ...process.env };
  for (const key of ["OPENHANDS_CONVERSATION_ID", "OPENHANDS_SESSION_API_KEY"] as const) delete process.env[key];
  process.env.OPENHANDS_BASE_URL = server.baseUrl;
  t.after(async () => {
    for (const key of ["OPENHANDS_BASE_URL", "OPENHANDS_CONVERSATION_ID", "OPENHANDS_SESSION_API_KEY"] as const) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    config.dataDir = originalDataDir;
    resetOpenHandsState();
    await server.close();
    await fs.rm(temp, { recursive: true, force: true });
  });
  resetOpenHandsState();
  await notifyOpenHands("第一条", { deliveryId: "first-send", workspace: temp });
  const firstId = currentOpenHandsState().monitorSessionId;
  await notifyOpenHands("第二条", { deliveryId: "second-send", workspace: temp });
  const secondId = currentOpenHandsState().monitorSessionId;
  assert.notEqual(firstId, secondId);
  assert.equal(currentOpenHandsState().notificationCount, 2);

  resetOpenHandsState();
  await assert.rejects(notifyOpenHands("第一条", { deliveryId: "first-send", workspace: temp }), {
    code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: firstId
  });
  assert.equal(currentOpenHandsState().notificationCount, undefined);
  assert.equal(currentOpenHandsState().lastDeliveryUncertain, true);
  const ledger = path.join(temp, "openhands-output.jsonl");
  await fs.rename(ledger, `${ledger}.before`);
  await fs.mkdir(ledger);
  await notifyOpenHands("续投", { deliveryId: "bound-send", threadId: secondId });
  assert.equal(currentOpenHandsState().notificationCount, 1);
  assert.equal(currentOpenHandsState().lastDeliveryUncertain, undefined);
  assert.deepEqual(server.requests.map(request => request.url), [
    "/api/conversations", "/api/conversations", "/api/conversations", `/api/conversations/${secondId}/events`
  ]);
  assert.equal(JSON.parse(server.requests[2]!.body).conversation_id, firstId);
});

test("scan and create reach the documented routes over a real socket", async t => {
  const server = await startAgentServer();
  t.after(async () => { await server.close(); });
  const client = new OpenHandsAgentServerClient({ baseUrl: server.baseUrl, timeoutMs: 5_000 });

  const page = await client.searchConversations({ limit: 100 });
  assert.equal(page.conversations.length, 1);
  assert.equal(page.conversations[0]!.workspacePath, "C:\\work");
  assert.match(server.requests[0]!.url, /^\/api\/conversations\/search\?limit=100$/);

  const placeholder= "4f6a9d0e-1111-4222-8333-444455556666";
  const started = await client.startConversation(buildOpenHandsStartBody({
    conversationId: placeholder,
    workspace: "C:\\work",
    message: "首投",
    title: "OpenHands"
  }));
  assert.equal(started.created, true);
  assert.equal(started.conversation.id, placeholder);

  const create = server.requests.find(request => request.method === "POST" && request.url === "/api/conversations");
  assert.ok(create);
  const body = JSON.parse(create.body) as Record<string, unknown>;
  assert.equal(body.conversation_id, placeholder);
  assert.deepEqual(body.workspace, { working_dir: "C:\\work" });
  assert.deepEqual(body.initial_message, { role: "user", content: [{ type: "text", text: "首投" }], run: true });
});

test("an unreachable port classifies as a service failure, not a session failure", async t => {
  const server = await startAgentServer();
  const { baseUrl } = server;
  await server.close();
  const client = new OpenHandsAgentServerClient({ baseUrl, timeoutMs: 2_000 });
  const alive = await client.alive();
  assert.equal(alive.healthy, false);
  await assert.rejects(
    () => client.searchConversations(),
    (error: unknown) => {
      assert.equal((error as { failure?: { class?: string } }).failure?.class, "service");
      return true;
    }
  );
});
