import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { AgentCallHistory, type CallObservation } from "./agentCallHistory.js";
import { ManagerPluginRouteRegistry, operationForObservedRequest } from "./managerPluginRouteRegistry.js";
import { markAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import { createDiagnosticsRoutes } from "../plugins/io.rabiroute.manager.diagnostics/operations.mjs";
import { createApiDiscoveryOperations } from "../plugins/io.rabiroute.manager.agent-communication/src/manager/apiDiscoveryRoutes.js";
import { createManagerMetadataOperation } from "./corePublicOperations.js";
import { fixtureApiContract } from "./apiOperationContractFixtures.js";
// @ts-expect-error The CLI executable exposes its runtime integration entry without TypeScript declarations.
import { runManagerCommand } from "../../apps/rabi-agent/lib/manager-cli.mjs";
import { observeDeviceControlInput } from "./deviceControlCall.js";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
// @ts-expect-error The MCP executable exposes its runtime integration entry without TypeScript declarations.
import { createKnowledgeMcpServer } from "../../apps/rabi-mcp/lib/knowledge-mcp-server.mjs";
import { createManagerClient } from "../../apps/rabi-agent/lib/manager-client.mjs";

async function fixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-call-history-"));
  const history = new AgentCallHistory(root);
  t.after(async () => { await history.close(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, history };
}
const observation = (id: string, extra: Partial<CallObservation> = {}): CallObservation => ({
  callId: id, spanId: id, boundary: "server", source: "http", startedAt: "2026-11-16T00:00:00.000Z",
  status: "succeeded", method: "GET", pathname: "/api/search", ...extra
});

test("grouped history filters by a member and preserves the full ordered mixed batch", async t => {
  const { history } = await fixture(t);
  const operationId = "manager.device-control.execute", executionKey = `execution:${"a".repeat(64)}`;
  const common = { operationId, pathname: "/api/device-control/execute", method: "POST", targetKey: "computer:target" };
  const append = (id: string, action: string, at: number, grouped = true) => history.record(observation(id, {
    ...common, startedAt: `2026-11-16T00:00:0${at}.000Z`, controlAction: action,
    ...(grouped && { executionKey, executionIntent: "Open inspector" }), request: { body: { action } }
  }));
  append("first", "screen.capture", 1);
  append("second", "input.background", 2);
  append("legacy", "input.background", 3, false);
  append("third", "input.background", 4);
  append("fourth", "input.perform", 5);
  const filter = { deviceControl: "1", grouped: "1", action: "input.background", limit: 1 } as const;
  const page = await history.list(filter);
  const first = page.items[0];
  assert.equal(first.callId, "first");
  assert.equal(first.intent, "Open inspector");
  assert.equal("stepCount" in first && first.stepCount, 4);
  assert.deepEqual("actionTypes" in first && first.actionTypes, ["screen.capture", "input.background", "input.perform"]);
  append("later", "input.background", 6);
  assert.equal((await history.list({ ...filter, cursor: page.nextCursor! })).items[0].callId, "legacy");
  assert.equal((await history.list({ deviceControl: "1", groupKey: executionKey })).items.length, 5);
});

test("device filter options rebuild from legacy rows and track changes to their last occurrence", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-call-history-migration-"));
  let history = new AgentCallHistory(root);
  t.after(async () => { await history.close(); await fs.rm(root, { recursive: true, force: true }); });
  const filter = { deviceControl: "1", grouped: "1", limit: 1 } as const;
  const device = { operationId: "manager.device-control.execute", agentType: "codex", sessionId: "qa" };
  history.record(observation("first", { ...device, agentName: "Beta", controlAction: "screen.wait" }));
  history.record(observation("second", { ...device, agentName: "Alpha", controlAction: "screen.wait" }));
  const original = await history.list(filter);
  assert.deepEqual(original.actions, ["screen.wait"]);
  assert.equal(original.controllers?.[0]?.agentName, "Alpha");
  await history.close();

  // Reopen the original observations with the index and derived state absent.
  const db = new DatabaseSync(path.join(history.directory, "calls.sqlite"));
  const triggers = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'calls'").all();
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${name}"`);
  db.exec("DROP TABLE device_call_facets; DROP INDEX calls_device_sequence;");
  db.close();
  history = new AgentCallHistory(root);
  const restored = await history.list(filter);
  assert.deepEqual(restored.items, original.items);
  assert.deepEqual(restored.actions, original.actions);
  assert.deepEqual(restored.controllers, original.controllers);
  history.record(observation("second", { ...device, agentName: "Gamma", controlAction: "screen.capture" }));
  const updated = await history.list(filter);
  assert.deepEqual(updated.actions, ["screen.capture", "screen.wait"]);
  assert.equal(updated.controllers?.[0]?.agentName, "Beta");
  history.record(observation("first", { ...device, agentName: "Delta", controlAction: "screen.capture" }));
  const finalPage = await history.list(filter);
  assert.deepEqual(finalPage.actions, ["screen.capture"]);
  assert.equal(finalPage.controllers?.[0]?.agentName, "Delta");
});

test("consecutive control calls group by Agent and control session across interleaved receipts", async t => {
  const { history } = await fixture(t);
  const operation = "manager.lan-agent.computer.execute";
  const sessions = ["alpha", "beta", "alpha", "alpha"];
  let step = 0;
  const server = http.createServer((request, response) => {
    const index = step++;
    history.observeHttp(request, response, "batch-" + index, () => operation);
    observeDeviceControlInput(operation, request, "/api/lan-agent/instances/local/computer", {
      action: "input.perform", intent: "Check the result", agentType: "codex", id: sessions[index]
    });
    response.setHeader("x-rabiroute-control-session", index === 3
      ? "d7462d08-52af-449b-b6c5-b7bf16fb3740" : "b33a55df-5445-45c9-a08c-9ec06fc5a315");
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  for (const _session of sessions) {
    await fetch("http://127.0.0.1:" + port + "/api/lan-agent/instances/local/computer", { method: "POST" });
  }
  const page = await history.list({ deviceControl: "1", grouped: "1" });
  assert.equal(page.items.length, 3);
  const group = page.items.find(item => "stepCount" in item && item.stepCount === 2);
  assert.equal(group?.sessionId, "alpha");
});

test("control history attaches the resolved session title to its original call after completion", async t => {
  const { history } = await fixture(t);
  const operation = "manager.lan-agent.computer.execute";
  let resolveTitle!: (name: string) => void;
  const title = new Promise<string>(resolve => { resolveTitle = resolve; });
  const server = http.createServer((request, response) => {
    history.observeHttp(request, response, "title-call", () => operation, () => ({ title }));
    observeDeviceControlInput(operation, request, "/api/lan-agent/instances/local/computer", {
      action: "recording.status", intent: "Check the recording", agentType: "codex", id: "test-session"
    });
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  await fetch(`http://127.0.0.1:${port}/api/lan-agent/instances/local/computer`, { method: "POST" });
  assert.equal((await history.list()).items[0].sessionId, "test-session");
  resolveTitle("Session display name");
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal((await history.list()).items[0].agentName, "Session display name");
});

test("durable call details preserve returned values and isolate credential fields before storage", async t => {
  const { history } = await fixture(t);
  history.record(observation("one", { request: { query: { q: "邮件 JSON 规范", token: "private-query" } },
    response: { body: { code: 0, data: { items: [{ label: "邮件格式", excerpt: "原始内容", adminToken: "private-response" }], coverage: { state: "partial" } } } } }));
  const page = await history.list();
  assert.equal(page.items.length, 1);
  assert.match(page.items[0].summary, /邮件 JSON 规范.*1 items.*partial/);
  const detail = await history.detail("one");
  assert.equal(detail?.stages[0].response.body.data.items[0].excerpt, "原始内容");
  assert.ok(!JSON.stringify(detail).includes("private-"));
});

test("client receipt ingestion is durable, idempotent and correlated with server spans", async t => {
  const { history, root } = await fixture(t);
  history.record(observation("same", { requestId: "server-request", spanId: "server" }));
  const client = observation("same", { boundary: "tool", source: "mcp", spanId: "client", toolName: "rabi_call", status: "uncertain", response: { isError: true, content: [{ text: '{"adminToken":"secret-a","token":"secret-b","ok":false}' }] } });
  await history.ingest(client); await history.ingest(client);
  const page = await history.list();
  assert.equal(page.items.length, 1); assert.equal(page.items[0].source, "mcp"); assert.equal(page.items[0].status, "uncertain");
  const detail = await history.detail("same"); assert.equal(detail?.stages.length, 2);
  assert.ok(!JSON.stringify(detail).includes("secret-"));
  const reopened = new AgentCallHistory(root);
  try { assert.equal((await reopened.list()).items[0].callId, "same"); }
  finally { await reopened.close(); }
});

test("capture gaps and conflicting client spans remain visible without replacing server evidence", async t => {
  const { history, root } = await fixture(t);
  history.record(observation("collision", { response: { body: { code: 1, value: "original" } } }));
  assert.equal((await history.list()).items[0].businessCode, "1");
  const client = observation("collision", { boundary: "client", response: { body: { value: "client" } } });
  await history.ingest(client);
  const duplicate = await history.ingest({ ...client, response: { body: { value: "changed" } } });
  assert.equal("conflict" in duplicate && duplicate.conflict, true);
  const detail = await history.detail("collision");
  assert.equal(detail?.stages.length, 2);
  assert.equal(detail?.stages.find(stage => stage.boundary === "server")?.response.body.value, "original");
  assert.equal(detail?.stages.find(stage => stage.boundary === "client")?.response.body.value, "client");
  history.record(observation("malformed", { response: { body: '{"password":"unfinished' } }));
  const page = await history.list();
  assert.equal(page.items.find(item => item.callId === "malformed")?.captureState, "partial");
  const reopened = new AgentCallHistory(root);
  try { assert.equal((await reopened.list()).recording.conflicts, 1); }
  finally { await reopened.close(); }
});

test("keyset paging freezes new-call membership and rejects changed filters", async t => {
  const { history } = await fixture(t);
  for (const id of ["a", "b", "c"]) history.record(observation(id));
  const first = await history.list({ limit: 1 }); assert.equal(first.items[0].callId, "c");
  history.record(observation("new"));
  const second = await history.list({ limit: 1, cursor: first.nextCursor! }); assert.equal(second.items[0].callId, "b");
  const third = await history.list({ limit: 1, cursor: second.nextCursor! }); assert.equal(third.items[0].callId, "a"); assert.equal(third.nextCursor, null);
  await assert.rejects(history.list({ cursor: first.nextCursor!, source: "mcp" }), /cursor/);
});

test("device history search projects a replay reference without returning typed operation values", async t => {
  const { history } = await fixture(t);
  history.record(observation("search-other"));
  history.record(observation("replay-call", { operationId: "manager.device-control.execute", pathname: "/api/device-control/execute",
    request: { body: { action: "input.perform", target: { kind: "computer", instanceId: "device-a" },
      requestId: "original-input", actions: [{ type: "text", text: "private operation text" }] } },
    response: { body: { code: 0, data: { recording: { recordingId: "original-recording" } } } } }));
  const [call] = (await history.list({ deviceControl: "1", query: "device-a original-recording", match: "all" })).items;
  assert.equal(call?.callId, "replay-call");
  assert.match(call.summary, /input\.perform.*original-input.*original-recording/);
  const ops = createDiagnosticsRoutes({ gatewayDiagnosticsPayload: () => [], callHistory: history }).operations;
  const list = ops.find((item: any) => item.contract.operationId === "manager.calls.list");
  const [lane] = list.searchLanes();
  const found = await lane.read({ signal: new AbortController().signal, query: { q: "设备操控 original-input", match: "all" } });
  assert.equal(found.items[0]?.handle.detailUrl, "/api/diagnostics/calls/replay-call");
  assert.ok(!JSON.stringify(found).includes("private operation text"));
});

test("device history combines controller and target filters with redacted intent even without recorded bodies", async t => {
  const { history } = await fixture(t);
  await history.configure({ enabled: true, captureBodies: false, maxBodyBytes: 1024 });
  const operationId = "manager.device-control.execute";
  for (const [callId, controllerDeviceId, agentType, targetKey] of [
    ["match", "controller-a", "codex", "computer:target-a"],
    ["other-agent", "controller-a", "dsh", "computer:target-a"],
    ["other-target", "controller-a", "codex", "computer:target-b"],
  ]) history.record(observation(callId, { operationId, controllerDeviceId, agentType, targetKey, controlAction: "screen.wait",
    intent: "[QA] 确认画面变化，Bearer fixture-private-token", request: { body: { debug: "body omitted" } } }));
  history.record(observation("similar-action", { operationId, controllerDeviceId: "controller-a", agentType: "codex",
    targetKey: "computer:target-a", controlAction: "screen.wait.other" }));
  const filtered = await history.list({ deviceControl: "1", action: "screen.wait", controller: "device:controller-a/agent:codex", targetKey: "computer:target-a" });
  assert.deepEqual(filtered.items.map(call => call.callId), ["match"]);
  assert.equal(filtered.items[0]!.intent, "[QA] 确认画面变化，Bearer [redacted]");
  assert.equal(filtered.items[0]!.summary, "screen.wait");
  assert.equal(filtered.items[0]!.captureState, "disabled");
  assert.equal(filtered.controllers?.length, 2);
  assert.deepEqual(filtered.actions, ["screen.wait", "screen.wait.other"]);
  const first = await history.list({ deviceControl: "1", action: "screen.wait", limit: 1 });
  const cursor = first.nextCursor!;
  assert.equal((await history.list({ deviceControl: "1", action: "screen.wait", cursor })).items.length, 2);
  await assert.rejects(history.list({ deviceControl: "1", action: "screen.wait.other", cursor }), /cursor/);
  assert.equal((await history.list({ deviceControl: "1", query: "画面变化" })).items.length, 3);
});

test("HTTP capture preserves delayed body readers, successful searches and exact response bytes", async t => {
  const { history } = await fixture(t);
  const server = http.createServer((request, response) => {
    history.observeHttp(request, response, "request-http", () => "fixture.search");
    setImmediate(() => {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ code: 0, data: { echo: body, items: [{ excerpt: "找到原文" }] } }));
      });
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address() as { port: number };
  const response = await fetch(`http://127.0.0.1:${address.port}/api/search?q=邮件&tag=a&tag=b`, { method: "POST", headers: { "content-type": "application/json", "x-rabiroute-call-id": "outer-call", "x-rabiroute-call-source": "cli" }, body: JSON.stringify({ value: "原始请求", password: "private" }) });
  const returned = await response.text(); assert.equal(JSON.parse(returned).data.echo.password, "private");
  const page = await history.list(); assert.equal(page.items[0].source, "cli"); assert.equal(page.items[0].responseBytes, Buffer.byteLength(returned));
  const detail = await history.detail("outer-call");
  assert.equal(detail?.stages[0].request.body.value, "原始请求");
  assert.deepEqual(detail?.stages[0].request.queryValues.tag, ["a", "b"]);
  assert.equal(detail?.stages[0].response.body.data.items[0].excerpt, "找到原文");
  assert.ok(!JSON.stringify(detail).includes('"private"'));
});

test("missing one stored payload preserves other correlated stages", async t => {
  const { history } = await fixture(t);
  await history.ingest(observation("partial", { boundary: "client", source: "cli", spanId: "first" }));
  await history.ingest(observation("partial", { boundary: "tool", source: "cli", spanId: "second" }));
  const directory = path.join(history.directory, "payloads", "2026-11-16");
  const files = await fs.readdir(directory); await fs.unlink(path.join(directory, files[0]));
  const detail = await history.detail("partial");
  assert.equal(detail?.stages.length, 2); assert.equal(detail?.stages.filter(stage => stage.status === "unavailable").length, 1);
});

test("real HTTP streams, binary, business codes, oversized bodies and cancellation report capture coverage", async t => {
  const { history } = await fixture(t);
  await history.configure({ enabled: true, captureBodies: true, maxBodyBytes: 1024 });
  let cancelled!: () => void;
  const cancellation = new Promise<void>(resolve => { cancelled = resolve; });
  const server = http.createServer((request, response) => {
    history.observeHttp(request, response, randomUUID(), () => "fixture.responses");
    if (request.url === "/api/cancel") {
      response.setHeader("content-type", "text/plain");
      response.write("partial"); response.once("close", cancelled); return;
    }
    if (request.url === "/api/binary") {
      response.setHeader("content-type", "application/octet-stream"); response.end(Buffer.from([0, 1, 2])); return;
    }
    if (request.url === "/api/stream") {
      response.setHeader("content-type", "text/event-stream"); response.write('data: {"value":1}\n\n');
      setImmediate(() => response.end('data: {"value":2}\n\n')); return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ code: 1, value: request.url === "/api/large" ? "x".repeat(2000) : "ok" }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  for (const name of ["stream", "binary", "business", "large"]) {
    const response = await fetch(base + "/api/" + name, { headers: { "x-rabiroute-call-id": name } });
    await response.arrayBuffer();
  }
  const interrupted = await fetch(base + "/api/cancel", { headers: { "x-rabiroute-call-id": "cancel" } });
  await interrupted.body?.cancel(); await cancellation;
  const calls = (await history.list()).items;
  assert.equal(calls.find(call => call.callId === "cancel")?.status, "cancelled");
  assert.equal(calls.find(call => call.callId === "binary")?.captureState, "metadata");
  assert.equal(calls.find(call => call.callId === "large")?.captureState, "partial");
  assert.equal(calls.find(call => call.callId === "business")?.status, "succeeded");
  assert.equal(calls.find(call => call.callId === "business")?.businessCode, "1");
  assert.match((await history.detail("stream"))?.stages[0].response.body, /value.*1[\s\S]*value.*2/);
  await history.configure({ enabled: true, captureBodies: false, maxBodyBytes: 1024 });
  await (await fetch(base + "/api/business", { headers: { "x-rabiroute-call-id": "disabled-body" } })).text();
  assert.equal((await history.list()).items.find(call => call.callId === "disabled-body")?.captureState, "disabled");
});

test("owner disposal and explicit cancellation release event subscriptions", async t => {
  const { history } = await fixture(t);
  const stream = history.events(); const iterator = stream.frames[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).done, false);
  const waiting = iterator.next(); stream.cancel(); assert.equal((await waiting).done, true);
  const another = history.events(); const reader = another.frames[Symbol.asyncIterator](); await reader.next();
  const pending = reader.next(); await history.close(); assert.equal((await pending).done, true);
});

test("capture configuration is durable and disabled ingestion acknowledges without saving", async t => {
  const { history } = await fixture(t);
  await history.configure({ enabled: false, captureBodies: false, maxBodyBytes: 1024 });
  assert.deepEqual(await history.ingest(observation("disabled", { boundary: "client" })), { stored: true, captured: false, reason: "disabled" });
  assert.equal((await history.list()).items.length, 0);
  await assert.rejects(history.configure({ enabled: true, captureBodies: true, maxBodyBytes: 0 }), /configuration/);
});

test("client observations obey the configured per-side capture budget", async t => {
  const { history } = await fixture(t);
  await history.configure({ enabled: true, captureBodies: true, maxBodyBytes: 1024 });
  await history.ingest(observation("oversized", { boundary: "tool", response: { body: "x".repeat(1800) } }));
  const saved = await history.detail("oversized");
  assert.equal(saved?.stages[0].response.reason, "size-limit");
  assert.equal((await history.list()).items[0].captureState, "partial");
});

test("native diagnostic contracts expose real CLI requests, responses, details and stable ingestion", async t => {
  const { root, history } = await fixture(t);
  const identity = { applicationGenerationId: "calls-fixture", managerInstanceId: "calls-manager", pluginGenerationId: "calls-plugins" };
  const registry = new ManagerPluginRouteRegistry(undefined, { identity: () => identity });
  let base = "";
  const registrations = [registry.registerOperations("discovery", createApiDiscoveryOperations(registry)),
    registry.registerOperations("metadata", [createManagerMetadataOperation(() => ({ ...identity, managerBaseUrl: base, health: { live: true, requiredReady: true, state: "healthy" } }))]),
    registry.registerOperations("diagnostics", createDiagnosticsRoutes({ gatewayDiagnosticsPayload: () => [], callHistory: history }).operations),
    registry.registerOperations("search", [{ contract: fixtureApiContract({ operationId: "fixture.search", method: "GET", pathTemplate: "/api/search",
      request: { path: { type: "object" }, query: { type: "object", properties: { q: { type: "string" } } }, headers: { type: "object" }, body: { kind: "none" } },
      responses: { "200": { mediaType: "application/json", schema: { type: "object" } } }, effects: { mode: "read", description: "Read fixture data." } }),
      handler: () => ({ status: 200, body: { code: 0, data: { items: [{ label: "搜索结果", excerpt: "真实返回正文", handle: { detailUrl: "/fixture" } }] } } }) }])];
  const server = http.createServer((request, response) => {
    markAuthenticatedConnectionRequest(request);
    const requestId = randomUUID(); response.setHeader("x-rabiroute-request-id", requestId);
    history.observeHttp(request, response, requestId, () => operationForObservedRequest(request));
    if (!registry.handle(request, new URL(request.url!, "http://fixture"), response)) response.writeHead(404).end("{}");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); for (const value of registrations) await value.dispose(); });
  const configPath = path.join(root, "client.json");
  await fs.writeFile(configPath, JSON.stringify({ managerUrl: base, nodeCredential: "fixture-private-credential" }));
  const receipt = await runManagerCommand(["--api", "GET", "/api/search?q=fixture", "--agent-type", "codex", "--id", "fixture-task"], configPath);
  assert.equal(receipt.ok, true, JSON.stringify(receipt));
  const response = await fetch(base + "/api/diagnostics/calls?source=cli&limit=50"); assert.equal(response.status, 200);
  const page = await response.json(); assert.equal(page.data.items.length, 1);
  const call = page.data.items[0]; assert.equal(call.sessionId, "fixture-task"); assert.equal(call.operationId, "fixture.search");
  const directory = await (await fetch(base + "/api/diagnostics/calls/" + call.callId)).json();
  assert.ok(directory.data.stages.every((stage: any) => stage.response === undefined));
  const serverStage = directory.data.stages.find((stage: any) => stage.boundary === "server");
  const detail = await (await fetch(base + "/api/diagnostics/calls/" + call.callId + "?" + new URLSearchParams({ spanId: serverStage.spanId, boundary: serverStage.boundary }))).json();
  assert.equal(detail.data.stages[0].response.body.data.items[0].excerpt, "真实返回正文");
  assert.ok(directory.data.stages.some((stage: any) => stage.boundary === "tool"));
  assert.ok(!JSON.stringify(detail).includes("fixture-private-credential"));
  const manager = createManagerClient({ managerUrl: base, configPath, agentType: "codex", sessionId: "mcp-session",
    callHistory: { source: "mcp", directory: path.join(root, "mcp-outbox") } });
  const mcp = createKnowledgeMcpServer({ tools: {
    list: () => [{ name: "rabi_call", inputSchema: { type: "object" }, readOnly: true }],
    call: () => manager.request("GET", "/api/search?q=mcp"),
    observeCall: (name: string, args: unknown, action: () => Promise<unknown>) => manager.observeCall(name, args, action)
  } });
  const agent = new Client({ name: "call-history-fixture", version: "1.0.0" });
  const [agentTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await agent.close(); await mcp.close(); await manager.close(); });
  await mcp.connect(serverTransport); await agent.connect(agentTransport);
  const returned = await agent.callTool({ name: "rabi_call", arguments: {} });
  await manager.close();
  const recordedMcp = (await history.list({ source: "mcp" })).items[0];
  assert.equal(recordedMcp.sessionId, "mcp-session");
  const mcpDetail = await history.detail(recordedMcp.callId);
  const toolResult = mcpDetail?.stages.find(stage => stage.boundary === "tool")?.response;
  assert.deepEqual(toolResult, JSON.parse(JSON.stringify(returned)));
  assert.deepEqual(mcpDetail?.stages.map(stage => stage.boundary).sort(), ["client", "server", "tool"]);
});

test("device history search never runs page scans on the writer and preserves its cursor", async t => {
  const { history } = await fixture(t);
  const device = { operationId: "manager.device-control.execute", intent: "open QA", targetKey: "computer:test" };
  history.record(observation("old", device));
  history.record(observation("unrelated"));
  history.record(observation("new", device));
  const original = DatabaseSync.prototype.prepare;
  const inline: string[] = [];
  t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    if (/SELECT (?:calls\.)?\* FROM (?:calls|device_call_search)|FROM device_call_facets WHERE kind/i.test(sql)) inline.push(sql);
    return original.call(this, sql);
  });
  const query = { deviceControl: "1", query: "new old", match: "any", limit: 1 } as const;
  const first = await history.list(query);
  assert.equal(first.items[0]?.callId, "new");
  assert.ok(first.nextCursor);
  history.record(observation("newer", device));
  const next = await history.list({ ...query, cursor: first.nextCursor });
  assert.deepEqual(next.items.map(row => row.callId), ["old"]);
  assert.equal(next.nextCursor, null);
  assert.equal((await history.list({ ...query, match: "all" })).items.length, 0);
  assert.equal(inline.length, 0);
});

test("call-history reads honor cancellation without losing writes or accepting an old cursor", async t => {
  const { history } = await fixture(t);
  const controller = new AbortController();
  history.record(observation("saved"));
  const pending = history.list({ query: "saved" }, controller.signal);
  controller.abort(new Error("aborted by caller"));
  await assert.rejects(pending, /abort/i);
  await assert.rejects(history.list({ cursor: "invalid" }), { statusCode: 400 });
  assert.equal((await history.list()).items[0]?.callId, "saved");
});

test("device searches filter compact text before reading the source row on a read-only connection", async t => {
  const { root, history } = await fixture(t);
  const { prepareCallHistoryQuery, readCallHistoryPage } = await import("./agentCallHistoryQuery.js");
  const query = prepareCallHistoryQuery({ deviceControl: "1", query: "keyword", limit: 2 }, 500);
  const missing = path.join(root, "missing.sqlite");
  assert.throws(() => readCallHistoryPage(missing, query));
  await assert.rejects(fs.stat(missing), { code: "ENOENT" });
  history.record(observation("record-keyword", { operationId: "manager.device-control.execute" }));
  await history.list();
  const original = DatabaseSync.prototype.prepare;
  const plans: string[] = [];
  t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    if (sql.startsWith("SELECT calls.* FROM")) {
      const rows = original.call(this, "EXPLAIN QUERY PLAN " + sql).all(500, 500, "keyword", 3);
      plans.push(...rows.map(row => String(row.detail)));
    }
    return original.call(this, sql);
  });
  const page = readCallHistoryPage(path.join(history.directory, "calls.sqlite"), query);
  assert.equal(page.items[0]?.callId, "record-keyword");
  assert.match(plans.join(" "), /SEARCH hits USING INTEGER PRIMARY KEY.*SEARCH calls USING INTEGER PRIMARY KEY/);
  assert.doesNotMatch(plans.join(" "), /TEMP B-TREE/);
});
