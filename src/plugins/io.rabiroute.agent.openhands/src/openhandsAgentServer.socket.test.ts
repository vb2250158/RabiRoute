import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { once } from "node:events";
import {
  OPENHANDS_SESSION_KEY_HEADER,
  buildOpenHandsMessageBody,
  buildOpenHandsStartBody
} from "./openhandsContract.js";
import { OpenHandsAgentServerClient } from "./openhandsAgentServer.js";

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
        return send(201, {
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
