import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Readable } from "node:stream";
import { AGENT_SEND_CHANNEL_HELP, AGENT_SEND_REQUEST_CONTRACT } from "../../../../agentSendContracts.js";
import { prepareAgentSendRequest } from "../../../../agentSend.js";
import { agentSendOperationContract, createAgentSendOperations, agentSendError } from "./agentSendOperations.js";
import { ManagerReadWorkerError } from "../../../../manager/managerReadWorkerPool.js";
import { agentSendReceiptResponse, executeIdempotentAgentSend } from "../../../../manager/agentSendIdempotency.js";
import { apiDigest, compileApiOperation, readApiOperationInput, validateApiOperationResult } from "../../../../manager/apiOperationContract.js";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import { registerLanAgentBodyGuard, setTrustedLanAgentSource } from "../../../../manager/lanAgentBodyAuthority.js";
import { markAuthenticatedConnectionRequest } from "../../../../manager/connectionRequestAccess.js";
import { createAgentReceiptMaintenanceOperations } from "./agentSendReceiptOperations.js";
import { verifyAgentSendDelivery, settleAgentSendDelivery } from "../../../../manager/agentSendReconciliation.js";
import type { AgentCommunicationRoutesContext } from "./agentCommunicationRoutes.js";

const base = { deliveryId: "same-delivery", sender: { agentType: "dsh", sessionId: "example-session" }, routeId: "example-route" };

test("Manager read failures are service failures, not invalid send requests", () => {
  const result = agentSendError(new ManagerReadWorkerError("Manager read conversation_window exceeded 30000 ms.", "timeout"));
  const body = result.body as Record<string, unknown>;
  assert.equal(result.status, 503);
  assert.equal(body.errorCode, "MANAGER_READ_TIMEOUT");
  assert.equal(body.status, "failed");
  assert.match(String(body.message), /conversation_window/);
  assert.equal(agentSendError(new Error("Missing deliveryId")).status, 400);
});

test("HTTP send schema migrates retired voice aliases without advertising or mutating them", async () => {
  const operation = compileApiOperation({ contract: agentSendOperationContract, handler: () => ({ status: 200 }) });
  const read = async (body: unknown) => {
    const request = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage;
    request.headers = { "content-type": "application/json" };
    return readApiOperationInput(operation, request, new URL("http://localhost/api/agent/send"), {} as http.ServerResponse);
  };
  assert.equal(AGENT_SEND_CHANNEL_HELP.some(item => String(item.channel) === "fennenote"), false);
  for (const params of [{ sessionId: "voice-session", mode: "message" }, { sessionId: "voice-session", mode: "playback" }]) {
    const body = { ...base, channel: "fennenote", params, payload: { type: "text", text: "hello" } };
    const before = structuredClone(body);
    assert.deepEqual((await read(body)).body, before);
    const prepared = prepareAgentSendRequest(body);
    assert.equal(prepared.channel, "speech");
    assert.deepEqual(body, before);
  }
  await read({ ...base, channel: "speech", params: {}, payload: { type: "text", text: "hello" } });
  for (const params of [{ sessionId: "voice-session", mode: "invalid" }, { sessionId: "voice-session" }, { mode: "message" }]) {
    await assert.rejects(read({ ...base, channel: "fennenote", params, payload: { type: "text", text: "hello" } }));
  }
});

test("send executable schema accepts established channel examples and normalization without a second channel map", async () => {
  const operation = compileApiOperation({ contract: agentSendOperationContract, handler: () => ({ status: 200 }) });
  for (const example of [...AGENT_SEND_CHANNEL_HELP.map(value => value.example),
    { channel: ["speech"], params: {}, payload: { type: ["text"], text: 456 } },
    { channel: "napcat", params: { target: "private", userId: 123 }, payload: { type: "image", segments: [{ type: "text", text: "caption" }, { type: "image", url: "https://example.invalid/image.png" }] } },
    { channel: "napcat", params: { target: "group", groupId: "example", replyToMessageId: "" }, payload: {
      type: "file", fileId: "12345678-1234-4234-8234-123456789012", fileSha256: "a".repeat(64), planAttachment: null
    } }]) {
    const body = { ...base, ...example };
    assert.doesNotThrow(() => prepareAgentSendRequest(body));
    const request = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage;
    request.headers = { "content-type": "application/json" };
    const input = await readApiOperationInput(operation, request, new URL("http://localhost/api/agent/send"), {} as http.ServerResponse);
    assert.deepEqual(input.body, body);
  }
});

test("real send routes publish the executed schema, preserve admitted connection attribution and retain durable duplicate receipts", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "api-send-contract-"));
  let deliveries = 0;
  let ownerCalls = 0;
  let receiptReads = 0;
  let revokeOnRead = false;
  let revoked = false;
  const context: Pick<AgentCommunicationRoutesContext, "send" | "receiptResponse" | "maintenance"> = {
    send: async (request, options) => {
      ownerCalls++;
      assert.equal(options?.remoteSource?.sessionId, "example-session");
      return executeIdempotentAgentSend(request, { rootDir: root, requestAuthority: options?.requestAuthority,
        deliver: async () => { deliveries++; return { ok: true, status: "sent" }; } });
    }, receiptResponse: id => {
      receiptReads++;
      if (revokeOnRead) revoked = true;
      if (id === "unavailable") throw new Error("private storage details");
      return agentSendReceiptResponse(root, id);
    }, maintenance: {
      verify: (id, originalRequest, options) => verifyAgentSendDelivery(id, originalRequest, { rootDir: root,
        requestAuthority: options.requestAuthority, verify: async () => ({ platformVerification: "unknown", evidence: { fixture: true } }) }),
      settle: (id, originalRequest, options) => settleAgentSendDelivery(id, originalRequest, { rootDir: root,
        requestAuthority: options.requestAuthority, verify: async () => ({ platformVerification: "unknown", evidence: { fixture: true } }) })
    }
  };
  const operations = [...createAgentSendOperations(context), ...createAgentReceiptMaintenanceOperations(context)];
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerOperations("communication", operations);
  const source = { nodeId: "fixture-node", agentId: "fixture-agent", provider: "dsh" as const, sessionId: "example-session", sessionName: "Example" };
  const server = http.createServer((request, response) => {
    setTrustedLanAgentSource(request, source);
    registerLanAgentBodyGuard(request, () => {});
    markAuthenticatedConnectionRequest(request, () => { if (revoked) throw new Error("fixture revoked"); });
    if (!registry.handle(request, new URL(request.url!, "http://localhost"), response)) { response.statusCode = 404; response.end(); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  t.after(async () => { await registration.dispose(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith("api-send-contract-"));
    await rm(root, { recursive: true, force: true }); });
  const capabilities = await fetch(url + "/api/agent/send/capabilities");
  assert.equal(capabilities.status, 200);
  const discovered = (await capabilities.json()).data;
  assert.deepEqual(discovered.requestContract, AGENT_SEND_REQUEST_CONTRACT);
  assert.equal(discovered.requestContractDigest, apiDigest(AGENT_SEND_REQUEST_CONTRACT));
  const snapshot = registry.catalogSnapshot();
  const published = snapshot.operations.find(value => value.contract.operationId === "agent.send")!;
  assert.deepEqual(published.contract.request.body, agentSendOperationContract.request.body);
  assert.match(discovered.contract.qq, /private managed-file upload is not implemented/);
  assert.equal(deliveries, 0);
  const body = { ...base, channel: "speech", params: {}, payload: { type: "text", text: "hello" } };
  const post = (value: unknown) => fetch(url + "/api/agent/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
  for (const duplicate of [false, true]) {
    const response = await post(body); const sent = await response.json(); assert.equal(response.status, 202, JSON.stringify(sent));
    assert.equal(response.headers.get("x-rabiroute-api-contract"), published.contractDigest);
    assert.equal(sent.idempotency.duplicate, duplicate);
    assert.equal(sent.idempotency.deliveryId, body.deliveryId);
  }
  assert.equal(deliveries, 1);
  const receipt = await fetch(url + "/api/agent/send/receipts/" + body.deliveryId);
  assert.equal(receipt.status, 202); assert.equal((await receipt.json()).idempotency.state, "completed");
  for (const [action, status, state] of [["verify", 200, "verified"], ["settle", 409, "conflict"]] as const) {
    const response = await fetch(url + `/api/agent/send/receipts/${body.deliveryId}/${action}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ originalRequest: body })
    });
    assert.equal(response.status, status); const evidence = await response.json(); assert.equal(evidence.state, state);
    assert.equal(evidence.deliveredNow, false); assert.equal(evidence.retryAllowed, false);
  }
  assert.equal(deliveries, 1);
  const before = ownerCalls;
  for (const sessionId of [" whitespace-session ", "other-session"]) {
    const conflict = await post({ ...body, sender: { agentType: "dsh", sessionId } });
    assert.equal(conflict.status, 409);
    const evidence = await conflict.json();
    assert.equal(evidence.idempotency.state, "conflict"); assert.equal(evidence.idempotency.deliveryId, body.deliveryId);
    assert.equal(evidence.idempotency.duplicate, true);
  }
  assert.equal(ownerCalls, before + 2); assert.equal(deliveries, 1);
  const original = await fetch(url + "/api/agent/send/receipts/" + body.deliveryId);
  assert.equal(original.status, 202); const originalReceipt = await original.json();
  assert.equal(originalReceipt.idempotency.state, "completed"); assert.equal(originalReceipt.sender.sessionId, base.sender.sessionId);
  const listReceipts = (ids: string[]) => fetch(url + "/api/agent/send/receipts?" + ids.map(id => `deliveryId=${encodeURIComponent(id)}`).join("&"));
  const beforeBatch = receiptReads;
  const batch = await listReceipts(["unknown", body.deliveryId, "unavailable", body.deliveryId]);
  assert.equal(batch.status, 200);
  assert.equal(batch.headers.get("cache-control"), "no-store");
  const batchText = await batch.text();
  assert.equal(batchText.includes("private storage details"), false);
  const items = JSON.parse(batchText).data.items;
  assert.deepEqual(items.map((item: { deliveryId: string; statusCode: number }) => [item.deliveryId, item.statusCode]),
    [["unknown", 404], [body.deliveryId, 202], ["unavailable", 503]]);
  assert.equal(items[0].receipt.idempotency.state, "missing");
  assert.deepEqual(items[1].receipt, originalReceipt);
  assert.equal(receiptReads, beforeBatch + 3);
  const oneItem = await listReceipts([body.deliveryId]);
  assert.equal(oneItem.status, 200);
  assert.deepEqual((await oneItem.json()).data.items, [items[1]]);
  for (const invalid of [[], ["bad/id"], Array.from({ length: 33 }, (_, index) => `example-${index}`)]) {
    const rejected = await listReceipts(invalid);
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).errorCode, "API_REQUEST_SCHEMA_INVALID");
  }
  assert.equal(receiptReads, beforeBatch + 4);
  assert.equal(deliveries, 1);
  for (const [deliveryId, sessionId] of [["new-whitespace-attribution", " whitespace-session "], ["new-other-attribution", "other-session"]]) {
    const fresh = { ...body, deliveryId, sender: { agentType: "dsh", sessionId } };
    for (const duplicate of [false, true]) {
      const response = await post(fresh), sent = await response.json();
      assert.equal(response.status, 202, JSON.stringify(sent));
      assert.equal(sent.idempotency.deliveryId, deliveryId); assert.equal(sent.idempotency.duplicate, duplicate);
      assert.equal(sent.sender.sessionId, sessionId.trim());
    }
  }
  assert.equal(ownerCalls, before + 6); assert.equal(deliveries, 3);
  const beforeSchema = ownerCalls;
  const privateFile = await post({ ...base, channel: "napcat", params: { target: "private", userId: "example" }, payload: {
    type: "file", fileId: "12345678-1234-4234-8234-123456789012", fileSha256: "a".repeat(64)
  } });
  assert.equal(privateFile.status, 400); assert.equal((await privateFile.json()).errorCode, "API_REQUEST_SCHEMA_INVALID");
  assert.equal(ownerCalls, beforeSchema); assert.equal(deliveries, 3);
  for (const operation of operations) compileApiOperation(operation);
  revokeOnRead = true;
  const revokedBatch = await listReceipts([body.deliveryId]);
  assert.equal(revokedBatch.status, 403);
  const rejectedBatch = await revokedBatch.text();
  assert.match(rejectedBatch, /API_REQUEST_AUTHORITY_REVOKED/);
  assert.equal(rejectedBatch.includes("example-session"), false);
  assert.equal(deliveries, 3);
});

test("executable response boundary suppresses results after an admitted connection is revoked while awaiting", async t => {
  let revoked = false;
  let started!: () => void;
  let finish!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerOperations("fixture", [{ contract: { ...agentSendOperationContract,
    operationId: "example.revocation", pathTemplate: "/api/example/revocation", request: { ...agentSendOperationContract.request, body: { kind: "none" } },
    responses: { "200": { mediaType: "application/json", schema: { type: "object", properties: { secret: { type: "string" } } } } }
  }, handler: async () => { started(); await pending; return { status: 200, body: { secret: "fixture-sensitive-result" } }; } }]);
  const server = http.createServer((request, response) => {
    markAuthenticatedConnectionRequest(request, () => { if (revoked) throw new Error("fixture revoked"); });
    registry.handle(request, new URL(request.url!, "http://localhost"), response);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  t.after(async () => { finish(); await registration.dispose(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const result = fetch(`http://127.0.0.1:${address.port}/api/example/revocation`, { method: "POST" });
  await entered; revoked = true; finish();
  const response = await result; assert.equal(response.status, 403);
  const wire = await response.text(); assert.equal(wire.includes("fixture-sensitive-result"), false);
  const error = JSON.parse(wire); assert.equal(error.errorCode, "API_REQUEST_AUTHORITY_REVOKED");
  assert.equal(error.uncertain, true); assert.equal(error.retryable, false);
  validateApiOperationResult(compileApiOperation({ contract: agentSendOperationContract, handler: () => ({ status: 200 }) }), {
    status: 403, body: { ...error, operationId: "agent.send" }
  });
});
