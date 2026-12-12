import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeEndpointOnOwner } from "./agentAdapters/dshOwnerExecution.js";
import { createManager } from "./agentAdapters/dshManagerProvider.js";
import { DshOwnerRecovery } from "./dshOwnerRecovery.js";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import {
  createDshSession, DshSessionNotFoundError, listDshSessions, readDshSession, listDshModels, listDshAgentPresets,
  normalizeDshModelCatalogForTest, sendDshSessionMessage, renameDshSession,
  resolveDshSession, type DshModelSelection
} from "./dshSessionBridge.js";

type RpcRequest = { type: string; rpcId: string; method: string; payload: { args: Record<string, any> } };
type SessionRow = {
  sessionId: string; updatedAt: number; running: boolean; cwd?: string; archived?: boolean;
  projections?: { values?: { title?: string; agentPreset?: string; modelSelection?: { next: DshModelSelection | null; lastUsed: DshModelSelection | null } } };
};
const fixtureBaseUrl = "http://127.0.0.1:3080";
const id = (n: number) => `session-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, title = `Agent ${n}`): SessionRow => ({
  sessionId: id(n), updatedAt: 1000 + n, running: false, cwd: "C:\\work\\example", projections: { values: { title } }
});
const selection = { provider: "example-provider", model: "reasoner", reasoningEffort: "high" };
const catalog = { groups: [{ id: "example-provider", name: "Example", models: [{
  id: "reasoner", name: "Reasoner", reasoning: { defaultEffort: "high", efforts: [{ id: "high", name: "High" }] }
}] }], failures: [{ id: "offline", name: "Offline", message: "not connected" }] };

// Wire contract from current session-controller/index.ts, types.ts and workspace-controller.
// An empty list request returns the catalog. A sessionIds request returns only the selected rows.
function installDshRpcStub(rows: SessionRow[], response?: (body: RpcRequest, signal: AbortSignal | null | undefined) => unknown, mode: "queue" | "steer" = "steer") {
  const originalFetch = globalThis.fetch;
  const originalAuthFile = process.env.RABI_DSH_AUTH_FILE;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-bridge-test-"));
  process.env.RABI_DSH_AUTH_FILE = path.join(temp, "auth.json");
  const launchLogPath = path.join(temp, "launch.log");
  fs.writeFileSync(launchLogPath, "dsh web: http://127.0.0.1:3080/?token=fixture-token\n");
  fs.writeFileSync(process.env.RABI_DSH_AUTH_FILE, JSON.stringify({ endpoints: [{ baseUrl: "http://127.0.0.1:3080", launchLogPath }] }));
  const requests: RpcRequest[] = [];
  const workspaces = new Map<string, string>();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === "http://127.0.0.1:3080/?token=fixture-token") {
      return new Response(null, { status: 303, headers: { location: "/", "set-cookie": "dsh-auth-fixture=fixture-cookie; HttpOnly; Path=/" } });
    }
    const body = JSON.parse(String(init?.body)) as RpcRequest;
    assert.equal(String(input), `http://127.0.0.1:3080/api/${body.method}`);
    assert.equal(init?.method, "POST");
    assert.equal(body.type, "client-request");
    assert.match(body.rpcId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(Object.keys(body.payload), ["args"]);
    const args = body.payload.args;
    const key = body.method === "session/list" ? "_request" : "request";
    assert.deepEqual(Object.keys(args), ["session/modelCatalog", "agentPresets/list"].includes(body.method) ? [] : body.method === "agentPresets/select" ? ["agentId", "agentPreset"] : [key]);
    const request = args[key];
    requests.push(body);
    let value: unknown;
    if (body.method === "session/list") {
      if (request.sessionIds === undefined) {
        assert.deepEqual(request, {});
        value = { items: rows };
      } else {
        assert.deepEqual(Object.keys(request), ["sessionIds"]);
        assert.equal(request.sessionIds.length, 1);
        value = { items: rows.filter(item => request.sessionIds.includes(item?.sessionId)) };
      }
    } else if (body.method === "workspace/create") {
      assert.deepEqual(Object.keys(request), ["path"]);
      const workspaceId = `workspace-${workspaces.size + 1}`;
      workspaces.set(workspaceId, request.path);
      value = { workspace: { workspaceId, path: request.path, title: "Example", sessionIds: [], createdAt: "", updatedAt: "" }, created: true };
    } else if (body.method === "session/create") {
      assert.ok(workspaces.has(request.workspaceId));
      assert.equal("cwd" in request, false);
      const item = row(rows.length + 1);
      item.sessionId = request.sessionId || item.sessionId;
      item.cwd = workspaces.get(request.workspaceId);
      rows.push(item);
      value = { sessionId: item.sessionId };
    } else if (body.method === "session/rename") {
      const item = rows.find(item => item.sessionId === request.sessionId);
      assert.ok(item);
      item.projections = { values: { title: request.title } };
      value = { title: request.title, seq: 1 };
    } else if (body.method === "agentPresets/list") {
      value = { presets: [{ id: "rabi-assistant", name: "Rabi助手模式" }] };
    } else if (body.method === "agentPresets/select") {
      const item = rows.find(item => item.sessionId === args.agentId);
      assert.ok(item);
      item.projections = { values: { ...item.projections?.values, agentPreset: args.agentPreset } };
      value = args.agentPreset;
    } else if (body.method === "session/modelCatalog") {
      value = catalog;
    } else if (body.method === "session/selectModel") {
      assert.deepEqual(request, { sessionId: id(1), ...selection });
      value = { selected: selection };
    } else if (body.method === "session/prompt") {
      assert.equal(request.sessionId, id(1));
      assert.match(request.requestId, /^(?:session-)?[0-9a-f-]{36}$/);
      assert.equal(request.mode, mode);
      assert.ok(Array.isArray(request.content));
      value = { accepted: true };
    } else throw new Error(`Unexpected RPC: ${body.method}`);
    const result = (await response?.(body, init?.signal)) ?? { ok: true, value };
    return new Response(JSON.stringify({ rpcId: body.rpcId, result }), { status: 200 });
  }) as typeof fetch;
  return { requests, restore() {
    globalThis.fetch = originalFetch;
    if (originalAuthFile === undefined) delete process.env.RABI_DSH_AUTH_FILE;
    else process.env.RABI_DSH_AUTH_FILE = originalAuthFile;
    fs.rmSync(temp, { recursive: true, force: true });
  } };
}

test("a reserved DSH replacement resumes initialization after an ambiguous native create", async () => {
  const rows = [{ ...row(1), archived: true }, row(2, "Configured name")];
  let lostCreate = false;
  const stub = installDshRpcStub(rows, body => {
    if (body.method === "session/create" && !lostCreate) {
      lostCreate = true;
      // The owner wrote the row before the HTTP caller lost the response.
      throw new Error("create response lost");
    }
  });
  const recovery = new DshOwnerRecovery({
    discover: () => ({ homeDir: "/fixture", discoveredBaseUrls: [] }),
    reachable: async url => url === fixtureBaseUrl,
    authorize: async () => {}, verify: async () => {}, launch: async () => assert.fail("owner is already ready")
  });
  const binding = { baseUrl: fixtureBaseUrl, sessionId: id(1), workspace: "C:/work/example", title: "Configured name", replacementSessionId: id(199) };
  try {
    assert.equal((await recovery.lookup(binding)).status, "archived");
    await assert.rejects(recovery.recoverBinding(binding), /transport failed/);
    const result = await recovery.recoverBinding(binding);
    assert.deepEqual(result, { status: "ready", baseUrl: fixtureBaseUrl, sessionId: id(199), workspace: "C:/work/example" });
    assert.equal(rows.find(row => row.sessionId === id(2))?.projections?.values?.title, "Configured name");
    assert.equal(stub.requests.filter(request => request.method === "session/create").length, 1);
    assert.ok(stub.requests.filter(request => request.method === "session/list").every(request => request.payload.args._request.sessionIds.length === 1));
  } finally { stub.restore(); }
});

test("DSH binding recovery only creates for a confirmed absent or archived original in the same workspace", async () => {
  const rows = [row(1), { ...row(2), cwd: "C:/different", archived: true }];
  const stub = installDshRpcStub(rows);
  const recovery = new DshOwnerRecovery({
    discover: () => ({ homeDir: "/fixture", discoveredBaseUrls: [] }),
    reachable: async () => true,
    authorize: async () => {}, verify: async () => {}, launch: async () => assert.fail("owner is already ready")
  });
  const binding = { baseUrl: fixtureBaseUrl, workspace: "C:/work/example", title: "Recovery", replacementSessionId: id(199) };
  try {
    assert.equal((await recovery.recoverBinding({ ...binding, sessionId: id(1) })).sessionId, id(1));
    assert.equal((await recovery.recoverBinding({ ...binding, sessionId: id(2) })).status, "workspace_mismatch");
    assert.equal(stub.requests.some(request => request.method === "workspace/create"), false);
    const recover = () => recovery.recoverBinding({ ...binding, sessionId: id(3) });
    const replacements = await Promise.all([recover(), recover()]);
    assert.deepEqual(replacements.map(result => result.sessionId), [id(199), id(199)]);
    assert.equal(stub.requests.filter(request => request.method === "session/create").length, 1);
  } finally { stub.restore(); }
});

test("complete owner list: filter and paginate locally beyond 50/100; read exact late ID", async () => {
  const rows = Array.from({ length: 230 }, (_, i) => row(i + 1));
  rows.slice(220).forEach(item => { item.cwd = "C:\\work\\other"; });
  const stub = installDshRpcStub(rows);
  try {
    const result = await listDshSessions({ query: "Agent", offset: 200, limit: 25, allowedWorkspaces: ["c:/work/example/"], baseUrl: fixtureBaseUrl });
    assert.equal(result.length, 20);
    assert.equal(result[0]?.title, "Agent 20");
    assert.equal(stub.requests.length, 1);
    assert.equal((await readDshSession(id(230), fixtureBaseUrl)).id, id(230));
    assert.deepEqual(stub.requests[1]?.payload.args, { _request: { sessionIds: [id(230)] } });
    const resolved = await resolveDshSession({ sessionId: id(220), title: "changed", cwd: "C:\\work\\example", createIfMissing: true, baseUrl: fixtureBaseUrl });
    assert.equal(resolved.kind, "id");
    assert.deepEqual(stub.requests[2]?.payload.args, { _request: { sessionIds: [id(220)] } });
    assert.ok(stub.requests.every(request => request.method === "session/list"));
  } finally { stub.restore(); }
});

test("manager endpoint.execute keeps transport options out of the owner's abort signals", async () => {
  const cwd = process.cwd();
  const stub = installDshRpcStub([{ ...row(1), cwd }]);
  const invocation = new AbortController();
  const manager = createManager({} as AgentManagerImplementationOptions, { type: "dsh", manifest: { capabilities: {} } } as AgentManagerDescriptor, new AbortController().signal);
  const delivery = { target: { sessionId: id(1) }, deliveryId: id(3), executionOptions: { cwd }, prompt: "fixture only" };
  let checked = 0;
  const guard = () => { checked++; };
  const execute = manager.operations["endpoint.execute"]!;
  try {
    await execute({}, { nativeArgs: [delivery, { dshBaseUrl: fixtureBaseUrl }, guard, {}], signal: invocation.signal });
    assert.ok(checked > 0);
    assert.equal(stub.requests.filter(row => row.method === "session/prompt").length, 1);
    invocation.abort(new Error("fixture authority expired"));
    await assert.rejects(async () => execute({}, { nativeArgs: [delivery, { dshBaseUrl: fixtureBaseUrl }, guard, {}], signal: invocation.signal }), EndpointDeliveryNotSentError);
    assert.equal(stub.requests.filter(row => row.method === "session/prompt").length, 1);
  } finally { stub.restore(); }
});

test("cancelled owner metadata read sends no prompt and leaves positive non-dispatch evidence", async () => {
  const cwd = process.cwd();
  const controller = new AbortController();
  const stub = installDshRpcStub([{ ...row(1), cwd }], async (body, signal) => {
    if (body.method !== "session/list") return undefined;
    assert.ok(signal);
    await new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      controller.abort(new Error("request cancelled while checking owner"));
    });
  });
  const delivery = {
    target: { sessionId: id(1) },
    deliveryId: id(3),
    executionOptions: { cwd },
    prompt: "never send this prompt"
  } as NativeOwnerDelivery;
  try {
    await assert.rejects(executeEndpointOnOwner(delivery, { dshBaseUrl: fixtureBaseUrl }, () => {}, controller.signal), EndpointDeliveryNotSentError);
    assert.deepEqual(stub.requests.map(request => request.payload.args), [{ _request: { sessionIds: [id(1)] } }]);
  } finally { stub.restore(); }
});

test("exact reads reject missing IDs without fetching the full catalog", async () => {
  const stub = installDshRpcStub([row(1)]);
  try {
    await assert.rejects(readDshSession(id(2), fixtureBaseUrl), DshSessionNotFoundError);
    assert.equal(stub.requests.length, 1);
    assert.deepEqual(stub.requests[0]?.payload.args, { _request: { sessionIds: [id(2)] } });
  } finally { stub.restore(); }
});

test("exact reads match by ID when an older owner returns unrelated rows", async () => {
  const rows = [row(1), row(2)];
  const stub = installDshRpcStub(rows, () => ({ ok: true, value: { items: rows } }));
  try {
    assert.equal((await readDshSession(id(2), fixtureBaseUrl)).id, id(2));
    await assert.rejects(readDshSession(id(3), fixtureBaseUrl), DshSessionNotFoundError);
    assert.equal(stub.requests.length, 2);
  } finally { stub.restore(); }
});

test("session reads resolve an omitted endpoint through local discovery", async () => {
  const previousUrl = process.env.DSH_WEB_URL;
  process.env.DSH_WEB_URL = fixtureBaseUrl;
  const stub = installDshRpcStub([row(1)]);
  try {
    assert.equal((await readDshSession(id(1))).id, id(1));
    assert.deepEqual(stub.requests.map(request => request.method), ["session/list"]);
  } finally {
    stub.restore();
    if (previousUrl === undefined) delete process.env.DSH_WEB_URL;
    else process.env.DSH_WEB_URL = previousUrl;
  }
});

test("resolver chooses uniquely latest matching title, reports ties and workspace mismatches", async () => {
  const rows = [row(1, "Secretary"), row(2, "Secretary")];
  const stub = installDshRpcStub(rows);
  const params = { title: "Secretary", cwd: "C:\\work\\example", createIfMissing: false, baseUrl: fixtureBaseUrl };
  try {
    const latest = await resolveDshSession(params);
    assert.equal(latest.kind, "name");
    if (latest.kind === "name") assert.equal(latest.thread.id, id(2));
    rows[0]!.updatedAt = rows[1]!.updatedAt;
    assert.equal((await resolveDshSession(params)).kind, "ambiguous");
    assert.equal((await resolveDshSession({ ...params, sessionId: id(1), cwd: "C:\\other" })).kind, "workspace-mismatch");
    await assert.rejects(renameDshSession({ sessionId: id(1), title: "New", cwd: "C:\\other", baseUrl: fixtureBaseUrl }), /workspace different/);
    assert.ok(stub.requests.every(request => request.method === "session/list"));
  } finally { stub.restore(); }
});

test("workspace registration, session creation and rename use named request arguments", async () => {
  const stub = installDshRpcStub([]);
  try {
    const created = await createDshSession({ title: "Secretary", cwd: "C:\\work\\example", agentPreset: "default", sessionId: id(1), baseUrl: fixtureBaseUrl });
    assert.equal(created.title, "Secretary");
    assert.equal(created.cwd, "C:\\work\\example");
    assert.deepEqual(stub.requests.map(r => r.method), ["workspace/create", "session/create", "session/rename", "session/list"]);
    assert.deepEqual(stub.requests[1]?.payload.args.request, { workspaceId: "workspace-1", agentPreset: "default", sessionId: id(1) });
  } finally { stub.restore(); }
});

test("current model catalog is no-argument session/modelCatalog with reasoning and failures", async () => {
  const stub = installDshRpcStub([]);
  try {
    assert.deepEqual(await listDshModels(fixtureBaseUrl), normalizeDshModelCatalogForTest(catalog));
    assert.deepEqual((await listDshModels(fixtureBaseUrl)).models[0], { provider: "example-provider", providerName: "Example", id: "reasoner", name: "Reasoner", defaultReasoningEffort: "high", reasoningEfforts: [{ id: "high" }] });
    assert.deepEqual((await listDshModels(fixtureBaseUrl)).warnings, ["Offline：not connected"]);
  } finally { stub.restore(); }
});

test("an archived or deleted primary binding creates a distinct DSH session with its configured name", async () => {
  const old = { ...row(1, "Old title"), archived: true };
  const stub = installDshRpcStub([old, row(2, "Configured primary")]);
  try {
    const options = { title: "Configured primary", cwd: old.cwd!, createIfMissing: true, replaceMissingBinding: true, baseUrl: fixtureBaseUrl };
    const results = await Promise.all([
      resolveDshSession({ ...options, sessionId: old.sessionId }),
      resolveDshSession({ ...options, sessionId: old.sessionId })
    ]);
    const [archived, concurrent] = results;
    assert.equal(archived.kind, "created");
    assert.deepEqual(concurrent, archived);
    if (archived.kind !== "created") assert.fail("Expected archived-session replacement");
    assert.equal(archived.thread.title, options.title);
    assert.notEqual(archived.thread.id, id(2));
    const deleted = await resolveDshSession({ ...options, sessionId: id(900) });
    assert.equal(deleted.kind, "created");
    if (deleted.kind !== "created") assert.fail("Expected deleted-session replacement");
    assert.equal(deleted.thread.title, options.title);
    assert.notEqual(deleted.thread.id, archived.thread.id);
    assert.equal(stub.requests.filter(request => request.method === "session/create").length, 2);
  } finally { stub.restore(); }
});

test("mode catalog and blank-session selection use the official preset owner and preserve identity", async () => {
  const rows = [row(1)];
  const stub = installDshRpcStub(rows);
  try {
    assert.deepEqual(await listDshAgentPresets(fixtureBaseUrl), [{ id: "rabi-assistant", name: "Rabi助手模式" }]);
    const params = { sessionId: id(1), title: "Agent 1", cwd: "C:\\work\\example", createIfMissing: true, baseUrl: fixtureBaseUrl, agentPreset: "rabi-assistant" };
    const resolved = await resolveDshSession(params);
    assert.equal(resolved.kind, "id");
    if (resolved.kind === "id") assert.equal(resolved.thread.agentPreset, "rabi-assistant");
    await resolveDshSession(params);
    assert.equal(stub.requests.filter(r => r.method === "agentPresets/select").length, 1);
    assert.equal(stub.requests.some(r => r.method === "session/create"), false);
    assert.deepEqual(stub.requests.find(r => r.method === "agentPresets/select")?.payload.args, { agentId: id(1), agentPreset: "rabi-assistant" });
  } finally { stub.restore(); }
});

test("locked session refuses mode changes and never delivers or creates a substitute", async () => {
  const stub = installDshRpcStub([row(1)], body => body.method === "agentPresets/select"
    ? { ok: false, error: { code: "agent-preset/locked", message: "This session has already started" } } : undefined);
  try {
    await assert.rejects(sendDshSessionMessage({ sessionId: id(1), prompt: "must not arrive", cwd: "C:\\work\\example", baseUrl: fixtureBaseUrl, agentPreset: "rabi-assistant" }), /already started/);
    assert.deepEqual(stub.requests.map(r => r.method), ["session/list", "agentPresets/select"]);
  } finally { stub.restore(); }
});

test("explicit model selection uses projected next, avoids redundant default writes, then steers content", async () => {
  const rows = [row(1)];
  const stub = installDshRpcStub(rows);
  const params = { sessionId: id(1), prompt: "Exact source context", cwd: "C:\\work\\example", modelSelection: selection, requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", baseUrl: fixtureBaseUrl };
  try {
    await sendDshSessionMessage(params);
    assert.deepEqual(stub.requests.map(r => r.method), ["session/list", "session/selectModel", "session/prompt"]);
    assert.deepEqual(stub.requests[2]?.payload.args.request, { requestId: params.requestId, sessionId: id(1), mode: "steer", content: [{ type: "text", text: params.prompt }] });
    rows[0]!.projections!.values!.modelSelection = { next: selection, lastUsed: { ...selection, model: "older" } };
    stub.requests.length = 0;
    await sendDshSessionMessage(params);
    assert.deepEqual(stub.requests.map(r => r.method), ["session/list", "session/prompt"]);
  } finally { stub.restore(); }
});

test("revocation after model read prevents model mutation and prompt", async () => {
  let revoked = false;
  const stub = installDshRpcStub([row(1)], body => {
    if (body.method === "session/list") revoked = true;
    return undefined;
  });
  try {
    await assert.rejects(sendDshSessionMessage({ sessionId: id(1), prompt: "test", cwd: "C:\\work\\example",
      modelSelection: selection, baseUrl: fixtureBaseUrl,
      assertAuthorized: () => { if (revoked) throw new Error("authorization revoked"); }
    }), /authorization revoked/);
    assert.deepEqual(stub.requests.map(r => r.method), ["session/list"]);
  } finally { stub.restore(); }
});

test("revocation after model mutation prevents prompt", async () => {
  let revoked = false;
  const stub = installDshRpcStub([row(1)], body => {
    if (body.method === "session/selectModel") revoked = true;
    return undefined;
  });
  try {
    await assert.rejects(sendDshSessionMessage({ sessionId: id(1), prompt: "test", cwd: "C:\\work\\example",
      modelSelection: selection, baseUrl: fixtureBaseUrl,
      assertAuthorized: () => { if (revoked) throw new Error("authorization revoked"); }
    }), /authorization revoked/);
    assert.deepEqual(stub.requests.map(r => r.method), ["session/list", "session/selectModel"]);
  } finally { stub.restore(); }
});

test("missing session model fails closed without selecting or prompting", async () => {
  const stub = installDshRpcStub([]);
  try { await assert.rejects(sendDshSessionMessage({ sessionId: id(1), prompt: "test", cwd: "C:\\work\\example", modelSelection: selection, baseUrl: fixtureBaseUrl }), /not found/); }
  finally { stub.restore(); }
});

test("automatic advancement queues in the original session when another turn starts", async () => {
  const stub = installDshRpcStub([], undefined, "queue");
  try {
    await sendDshSessionMessage({ sessionId: id(1), prompt: "Advance the bound plan", cwd: "C:\\work\\example", mode: "queue", baseUrl: fixtureBaseUrl });
    assert.equal(stub.requests.length, 1);
    assert.equal(stub.requests[0]?.payload.args.request.mode, "queue");
  } finally { stub.restore(); }
});

test("image rejection reuses request identity and current prompt endpoint; no implicit model switch", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-image-test-"));
  const image = path.join(temp, "sample.png");
  fs.writeFileSync(image, Buffer.from("image-fixture"));
  const stub = installDshRpcStub([], body => body.payload.args.request?.content?.some((part: any) => part.type === "image")
    ? { ok: false, error: { code: "session/attachment-invalid", message: "Model does not support image input." } } : undefined);
  try {
    const result = await sendDshSessionMessage({ sessionId: id(1), prompt: "source context", cwd: "C:\\work\\example", imagePaths: [image], baseUrl: fixtureBaseUrl });
    assert.ok(result.warning);
    assert.deepEqual(stub.requests.map(r => r.method), ["session/prompt", "session/prompt"]);
    const first = stub.requests[0]!.payload.args.request;
    const second = stub.requests[1]!.payload.args.request;
    assert.equal(first.requestId, second.requestId);
    assert.notEqual(stub.requests[0]!.rpcId, stub.requests[1]!.rpcId);
    assert.deepEqual(first.content[1], { type: "image", mediaType: "image/png", data: Buffer.from("image-fixture").toString("base64"), name: "sample.png" });
    assert.ok(second.content[0].text.startsWith("source context"));
  } finally { stub.restore(); fs.rmSync(temp, { recursive: true, force: true }); }
});

test("owner rejection and missing acceptance never claim delivery or try old RPC", async () => {
  for (const response of [{ ok: false, error: { code: "session/agent-busy", message: "prompt rejected" } }, { ok: true, value: {} }]) {
    const stub = installDshRpcStub([], () => response);
    try {
      await assert.rejects(sendDshSessionMessage({ sessionId: id(1), prompt: "test", cwd: "C:\\work\\example", baseUrl: fixtureBaseUrl }), /rejected|acceptance/);
      assert.deepEqual(stub.requests.map(r => r.method), ["session/prompt"]);
    } finally { stub.restore(); }
  }
});

test("DSH isolates invalid directory rows and optional timestamps without losing healthy exact IDs or paging", async () => {
  const subagent = { ...row(4), sessionId: id(4).slice("session-".length), origin: "subagent" };
  const legacy = { ...row(5), sessionId: id(5).slice("session-".length) };
  const rows = [row(1), subagent, null, { ...row(2), updatedAt: 1e20 }, legacy, row(3)];
  const original = JSON.stringify(rows);
  const stub = installDshRpcStub(rows as unknown as SessionRow[]);
  try {
    const warnings: string[] = [];
    const pages = [];
    for (let offset = 0; offset < 4; offset++) pages.push(await listDshSessions({ baseUrl: fixtureBaseUrl, offset, limit: 1, onWarning: warning => warnings.push(warning) }));
    assert.deepEqual(pages.map(page => page.map(item => item.id)), [[id(3)], [id(1)], [id(2)], []]);
    assert.deepEqual(warnings, Array(4).fill("DSH 返回了 2 条无法绑定的会话，请在 DSH 中查看这些会话。"));
    assert.ok(pages[2]?.[0]?.warnings?.length, "timestamp diagnostics stay on the affected session");
    assert.equal((await readDshSession(id(3), fixtureBaseUrl)).id, id(3));
    const invalidTime = await readDshSession(id(2), fixtureBaseUrl);
    assert.equal(invalidTime.id, id(2));
    assert.equal(invalidTime.updatedAt, undefined);
    assert.ok(invalidTime.warnings?.length);
    assert.equal(JSON.stringify(rows), original, "reading does not repair or rewrite the owner's raw records");
    assert.deepEqual(stub.requests.slice(0, 4).map(request => request.payload.args), Array.from({ length: 4 }, () => ({ _request: {} })));
    assert.deepEqual(stub.requests.slice(4).map(request => request.payload.args), [
      { _request: { sessionIds: [id(3)] } }, { _request: { sessionIds: [id(2)] } }
    ]);
  } finally { stub.restore(); }
});

test("DSH catalog RPC failure is not converted into a partial successful directory", async () => {
  const stub = installDshRpcStub([row(1)], () => ({ ok: false, error: { code: "AUTH_REQUIRED", message: "Owner denied catalog access" } }));
  try { await assert.rejects(listDshSessions({ baseUrl: fixtureBaseUrl }), /Owner denied catalog access/); }
  finally { stub.restore(); }
});
