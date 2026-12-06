import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createDshNativeOperations } from "./providerNativeOperations.js";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import { markAuthenticatedConnectionRequest } from "../../../../manager/connectionRequestAccess.js";
import { nativeHttpTestFetch as requestHttp } from "../../../../manager/nativeHttpTestClient.js";
import { createUnifiedSearchOperation } from "../../../../manager/unifiedSearchOperations.js";
import type { ApiOperationDefinition, ApiOperationInput } from "../../../../manager/apiOperationContract.js";
import type { DshSessionSummary } from "../dshSessionBridge.js";

function input(pathname: string, values: Record<string, string> = {}, body?: unknown, signal?: AbortSignal): ApiOperationInput {
  return {
    url: new URL(pathname, "http://fixture"),
    path: values,
    query: {},
    body,
    signal,
    request: { headers: {} },
    response: {}
  } as ApiOperationInput;
}
function operation(operations: ApiOperationDefinition[], suffix: string) { return operations.find(value => value.contract.operationId === "agent.providers.dsh." + suffix)!; }

test("DSH native history keeps original event IDs and exact backwards cursor/address", async () => {
  const calls: unknown[] = [], original = {
    records: [{
      type: "event",
      seq: 54,
      time: 100,
      event: { type: "tool/result", callId: "native-call", id: "native-event" }
    }],
    hasMore: true,
    cursor: 60
  };
  const operations = createDshNativeOperations({ rpc: async (method, args, signal) => { calls.push({ method, args, signal }); return original; } });
  const signal = new AbortController().signal;
  const result = await operation(operations, "sessions.history.read").handler(input("/?beforeSeq=55&throughSeq=60&maxMessages=10", { sessionId: "session-original" }, undefined, signal));
  assert.equal(result.status, 200);
  const data = (result.body as any).data;
  assert.deepEqual(data.records, original.records);
  assert.equal(data.cursor, 60);
  assert.equal(data.hasMore, true);
  assert.deepEqual(calls, [{
    method: "session/events",
    args: {
      request: {
        address: { kind: "session", sessionId: "session-original" },
        beforeSeq: 55,
        throughSeq: 60,
        maxMessages: 10
      }
    },
    signal
  }]);
  await operation(operations, "sessions.history.read").handler(input("/?parentSessionId=parent&mode=continuable", { sessionId: "child" }));
  assert.deepEqual((calls[1] as any).args.request.address, { kind: "subagent", parentSessionId: "parent", childSessionId: "child", mode: "continuable" });
});

test("DSH plugin operations preserve native arguments/results and route every action to its original owner", async () => {
  const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  const operations = createDshNativeOperations({
    rpc: async (method, args) => { calls.push({ method, args }); return { nativeReceipt: "original-owner", step: "committed" }; }
  });
  const cases = [
    ["plugins.list", {}, undefined, "pluginManager/listPlugins", {}],
    ["bundles.list", {}, undefined, "pluginManager/listBundles", {}],
    ["market.indexes.list", {}, undefined, "pluginMarket/listIndexes", {}],
    ["market.search", {}, { url: "https://market.example/index.json", query: { text: "feature", offset: 20 } }, "pluginMarket/search", { url: "https://market.example/index.json", query: { text: "feature", offset: 20 } }],
    ["plugins.install", {}, { spec: "@example/feature@1.2.3", options: { requestId: "original-native-request", activate: true } }, "pluginManager/installBundle", { spec: "@example/feature@1.2.3", options: { requestId: "original-native-request", activate: true } }],
    ["plugins.update", { name: "@example/feature" }, { version: "1.2.4", options: { requestId: "original-update" } }, "pluginManager/updateBundle", { name: "@example/feature", version: "1.2.4", options: { requestId: "original-update" } }],
    ["plugins.remove", { name: "@example/feature" }, undefined, "pluginManager/removeBundle", { name: "@example/feature" }]
  ] as const;
  for (const [id, params, body, method, args] of cases) {
    const result = await operation(operations, id).handler(input("/", params, body));
    assert.equal(result.status, 200);
    assert.deepEqual((result.body as any).data, { nativeReceipt: "original-owner", step: "committed" });
    assert.deepEqual(calls.at(-1), { method, args });
  }
});

test("DSH actual loopback native RPC retains cookie, rpcId, method, result and cancellation", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dsh-native-api-"));
  const previous = process.env.RABI_DSH_AUTH_FILE, previousState = process.env.RABIROUTE_STATE_ROOT;
  process.env.RABIROUTE_STATE_ROOT = root;
  const calls: Array<{ method: string; args: unknown }> = [];
  const existingSessionId = "session-00000000-0000-0000-0000-000000000001";
  const missingSessionId = "session-00000000-0000-0000-0000-000000000002";
  let rpcMismatch = false, failWrite = false, holdRead = false;
  let began!: () => void, cancelled!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; }), closed = new Promise<void>(resolve => { cancelled = resolve; });
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") {
      res.writeHead(303, { location: "/", "set-cookie": "dsh-auth-fixture=native-cookie; HttpOnly; Path=/" }).end();
      return;
    }
    assert.equal(req.headers.cookie, "dsh-auth-fixture=native-cookie");
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(Buffer.from(part));
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ method: body.method, args: body.payload.args });
    if (failWrite) { res.destroy(); return; }
    if (holdRead) { res.once("close", cancelled); began(); return; }
    let value: unknown = { nativeOperation: body.method, saved: true };
    if (body.method === "session/events") {
      value = { records: [{ type: "event", seq: 11, event: { id: "kept-native" } }], hasMore: false, cursor: 11 };
    }
    if (body.method === "session/list") {
      value = { items: [{ sessionId: existingSessionId, running: false }] };
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "server-response", rpcId: rpcMismatch ? "wrong-reply" : body.rpcId, result: { ok: true, value } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const log = path.join(root, "launch.log");
  process.env.RABI_DSH_AUTH_FILE = path.join(root, "auth.json");
  await fs.writeFile(log, "dsh web: " + origin + "/?token=fixture-login\n");
  await fs.writeFile(process.env.RABI_DSH_AUTH_FILE, JSON.stringify({ endpoints: [{ baseUrl: origin, launchLogPath: log }] }));
  t.after(async () => {
    if (previousState === undefined) delete process.env.RABIROUTE_STATE_ROOT; else process.env.RABIROUTE_STATE_ROOT = previousState;
    if (previous === undefined) delete process.env.RABI_DSH_AUTH_FILE; else process.env.RABI_DSH_AUTH_FILE = previous;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });
  const operations = createDshNativeOperations({ baseUrl: origin });
  const history = await operation(operations, "sessions.history.read").handler(input("/?maxMessages=5", { sessionId: "native-exact" }));
  assert.equal(history.status, 200);
  assert.equal((history.body as any).data.records[0].event.id, "kept-native");
  const registry = new ManagerPluginRouteRegistry(), registration = registry.registerOperations("fixture.dsh", operations);
  const manager = http.createServer((req, res) => {
    markAuthenticatedConnectionRequest(req);
    if (!registry.handle(req, new URL(req.url!, "http://localhost"), res)) res.writeHead(404).end();
  });
  await new Promise<void>(resolve => manager.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    manager.closeAllConnections();
    await registration.dispose();
    await new Promise<void>(resolve => manager.close(() => resolve()));
  });
  const publicRoot = `http://127.0.0.1:${(manager.address() as { port: number }).port}/api/agent/providers/dsh`;
  const existing = await requestHttp(publicRoot + "/sessions/" + existingSessionId);
  assert.equal(existing.status, 200);
  assert.equal((await existing.json()).data.id, existingSessionId);
  const missing = await requestHttp(publicRoot + "/sessions/" + missingSessionId);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).errorCode, "DSH_SESSION_NOT_FOUND");
  await verifySessionTitleSearch(t, origin, existingSessionId, missingSessionId);
  const install = await requestHttp(publicRoot + "/plugins/install", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ spec: "@fixture/example", options: { requestId: "one-install" } })
  });
  assert.equal(install.status, 200);
  assert.equal((await install.json()).data.nativeOperation, "pluginManager/installBundle");
  const update = await requestHttp(publicRoot + "/plugins/%40fixture%2Fexample/update", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ version: "1.2.4" })
  });
  assert.equal(update.status, 200);
  assert.deepEqual(calls.at(-1), { method: "pluginManager/updateBundle", args: { name: "@fixture/example", version: "1.2.4" } });
  rpcMismatch = true;
  const mismatch = await operation(operations, "plugins.list").handler(input("/"));
  assert.equal(mismatch.status, 503);
  const unavailable = await requestHttp(publicRoot + "/sessions/" + missingSessionId);
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).errorCode, "DSH_NATIVE_UNAVAILABLE");
  rpcMismatch = false;
  failWrite = true;
  const failed = await operation(operations, "plugins.install").handler(input("/", {}, { spec: "@fixture/example", options: { requestId: "keep-original" } }));
  assert.equal(failed.status, 503);
  assert.equal((failed.body as any).uncertain, true);
  assert.equal(calls.filter(call => call.method === "pluginManager/installBundle").length, 2);
  await assert.rejects(async () => operation(operations, "plugins.list").handler(input("/", {}, undefined, AbortSignal.abort())), /abort/i);
  failWrite = false;
  holdRead = true;
  const controller = new AbortController();
  const pending = operation(operations, "plugins.list").handler(input("/", {}, undefined, controller.signal));
  await started;
  controller.abort();
  await assert.rejects(async () => pending);
  await closed;
});

test("DSH malformed history pages fail locally without executing plugin mutations", async () => {
  const calls: string[] = [];
  const operations = createDshNativeOperations({ rpc: async method => { calls.push(method); return { records: [], hasMore: true }; } });
  const result = await operation(operations, "sessions.history.read").handler(input("/", { sessionId: "original" }));
  assert.equal(result.status, 503);
  assert.equal((result.body as any).errorCode, "DSH_HISTORY_RESPONSE_INVALID");
  assert.deepEqual(calls, ["session/events"]);
});

test("native DSBot catalog is independently discoverable without primary session fields", async () => {
  const calls: unknown[] = [], catalog = { schemaVersion: 1 as const, botScopeId: "scope", runtimeId: "runtime", bots: [{ botId: "bot", botName: "Bot" }] };
  const operations = createDshNativeOperations({ baseUrl: "http://127.0.0.1:1234", botRequest: async (endpoint, payload, options) => { calls.push({ endpoint, payload, baseUrl: options?.baseUrl }); return catalog; } });
  const selected = operation(operations, "ds-bots.list");
  assert.equal(selected.contract.pathTemplate, "/api/agent/providers/dsh/ds-bots");
  const result = await selected.handler(input("/"));
  assert.equal(result.status, 200); assert.deepEqual((result.body as { data: unknown }).data, catalog);
  assert.deepEqual(calls, [{ endpoint: "rabi-automation-catalog", payload: { schemaVersion: 1 }, baseUrl: "http://127.0.0.1:1234" }]);
});

test("self destination resolves exact local scope, Bot and live runtime without persisting runtime", async () => {
  const catalog = { schemaVersion: 1 as const, botScopeId: "scope", runtimeId: "runtime", bots: [{ botId: "bot", botName: "Bot", roleId: "unrelated-persona" }] };
  const operations = createDshNativeOperations({ baseUrl: "http://127.0.0.1:1234", botRequest: async () => catalog });
  const selected = operation(operations, "ds-bot-destination.read");
  const result = await selected.handler(input("/?botScopeId=scope&botId=bot&runtimeId=runtime"));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { code: 0, data: { target: { kind: "ds_bot", agentAdapter: "dsh", agentTargetId: "local:dsh", dshBaseUrl: "http://127.0.0.1:1234", botScopeId: "scope", botId: "bot", botName: "Bot" } } });
  for (const query of ["botScopeId=other&botId=bot&runtimeId=runtime", "botScopeId=scope&botId=bot&runtimeId=copied-runtime", "botScopeId=scope&botId=missing&runtimeId=runtime"]) assert.equal((await selected.handler(input("/?" + query))).status, 404);
});

test("self destination refuses incomplete remote discovery or ambiguous local configuration", async t => {
  const cleanHome = await fs.mkdtemp(path.join(os.tmpdir(), "dsh-no-local-owner-"));
  const previousHome = process.env.DSH_HOME, previousUrl = process.env.DSH_WEB_URL;
  process.env.DSH_HOME = cleanHome;
  delete process.env.DSH_WEB_URL;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    if (previousUrl === undefined) delete process.env.DSH_WEB_URL;
    else process.env.DSH_WEB_URL = previousUrl;
    await fs.rm(cleanHome, { recursive: true, force: true });
  });
  const calls: Array<string | undefined> = [];
  const origin = "http://127.0.0.1:1234";
  const catalog = { schemaVersion: 1 as const, botScopeId: "scope", runtimeId: "runtime", bots: [{ botId: "bot", botName: "Bot" }] };
  const query = "/?botScopeId=scope&botId=bot&runtimeId=runtime";
  const operations = createDshNativeOperations({
    configuredTargets: () => ({ localBaseUrls: [origin], remoteTargetIds: ["remote:configured:dsh"] }),
    botRequest: async (_endpoint, _payload, options) => { calls.push(options?.baseUrl); return catalog; }
  });
  const selected = operation(operations, "ds-bot-destination.read");
  const exact = await selected.handler(input(query));
  assert.equal(exact.status, 200);
  assert.deepEqual(exact.body, { code: 0, data: { target: { kind: "ds_bot", agentAdapter: "dsh", agentTargetId: "local:dsh", dshBaseUrl: origin, botScopeId: "scope", botId: "bot", botName: "Bot" } } });
  assert.equal((await selected.handler(input(query.replace("runtimeId=runtime", "runtimeId=another-runtime")))).status, 503);
  assert.equal((await selected.handler(input(query + "&agentTargetId=remote:unknown:dsh"))).status, 404);
  assert.equal((await selected.handler(input(query + "&agentTargetId=remote:configured:dsh"))).status, 503);
  assert.equal((await selected.handler(input(query + "&dshBaseUrl=http://unknown.invalid"))).status, 404);
  assert.deepEqual(calls, [origin, origin]);
  assert.equal((await selected.handler(input(query + "&agentTargetId=local:dsh"))).status, 200);
  assert.deepEqual(calls, [origin, origin, origin]);
  const ambiguous = createDshNativeOperations({ configuredTargets: () => ({ localBaseUrls: ["http://one.invalid", "http://two.invalid"], remoteTargetIds: [] }), botRequest: async () => catalog });
  assert.equal((await operation(ambiguous, "ds-bot-destination.read").handler(input(query))).status, 409);
  let unconfiguredRequests = 0;
  const unconfigured = createDshNativeOperations({ botRequest: async () => { unconfiguredRequests++; return catalog; } });
  const unavailable = await operation(unconfigured, "ds-bot-destination.read").handler(input(query));
  assert.equal(unavailable.status, 503);
  assert.equal((unavailable.body as { errorCode: string }).errorCode, "DSH_NATIVE_UNAVAILABLE");
  assert.equal(unconfiguredRequests, 0);
});

test("self discovery checks formal origins with bounded parallelism and isolates failed profiles", async () => {
  const origins = ["http://127.0.0.1:1234", "http://127.0.0.1:1235", "http://127.0.0.1:1236", "http://127.0.0.1:1237", "http://127.0.0.1:1238"];
  let running = 0, peak = 0;
  const operations = createDshNativeOperations({ baseUrl: origins[0], configuredTargets: () => ({ localBaseUrls: origins, remoteTargetIds: [] }), botRequest: async (_endpoint, _payload, options) => {
    running++; peak = Math.max(peak, running); await Promise.resolve(); running--;
    if (options?.baseUrl !== origins[3]) throw new Error("other profile unavailable");
    return { schemaVersion: 1, botScopeId: "scope", runtimeId: "runtime", bots: [{ botId: "bot", botName: "Bot" }] };
  } });
  const result = await operation(operations, "ds-bot-destination.read").handler(input("/?botScopeId=scope&botId=bot&runtimeId=runtime"));
  assert.equal(result.status, 200); assert.equal((result.body as any).data.target.dshBaseUrl, origins[3]); assert.ok(peak <= 4);
});

function sessionRow(id: string, title: string, updatedAt: string, extra: Partial<DshSessionSummary> = {}): DshSessionSummary {
  return { id, title, updatedAt, archived: false, active: false, status: { type: "idle" }, source: "DSH session (apiproxy)", ...extra };
}
/** A gallery of Agent sessions whose titles are exactly what a person remembers. */
const sessionRows = [
  sessionRow("session-00000000-0000-0000-0000-000000000001", "新闻池每小时增量采集 · 2026-11-28 21:05", "2026-11-28T13:05:00.000Z", { cwd: "E:\\zbroot" }),
  sessionRow("session-00000000-0000-0000-0000-000000000002", "新闻池每小时增量采集 · 2026-11-28 20:05", "2026-11-28T12:05:00.000Z", { cwd: "E:\\zbroot" }),
  sessionRow("session-00000000-0000-0000-0000-000000000003", "早报交付复盘 · 2026-11-28 21:30", "2026-11-28T13:30:00.000Z", { cwd: "E:\\zbroot", active: true, status: { type: "active" } }),
  sessionRow("session-00000000-0000-0000-0000-000000000004", "画布浮层架构重做", "2026-11-28T10:00:00.000Z", { cwd: "G:\\DigitalLife\\RabiRoute" })
];
async function searchFixture(t: test.TestContext, options: { ttlMs?: number; readDelayMs?: number; baseUrl?: string } = {}) {
  let reads = 0, failNext = false;
  const readAllSessions = async ({ baseUrl }: { baseUrl: string }) => {
    reads++;
    if (options.readDelayMs) await new Promise<void>(resolve => setTimeout(resolve, options.readDelayMs));
    if (failNext) { failNext = false; throw new Error("DSH session list failed: owner offline"); }
    return sessionRows.map(row => ({ ...row }));
  };
  const operations = createDshNativeOperations({ baseUrl: options.baseUrl ?? "http://127.0.0.1:3810", catalogTtlMs: options.ttlMs ?? 10_000, readAllSessions });
  // A healthy peer source proves session failures degrade only their own lane.
  const peer: ApiOperationDefinition = {
    contract: {
      operationId: "fixture.notes.list", contractVersion: "1.0.0", method: "GET", pathTemplate: "/fixture/notes",
      description: "Fixture notes.", exposure: "public", transport: "http",
      searchable: { scope: "notes", legend: "Fixture notes", kinds: ["note"] },
      request: { path: { type: "object" }, query: { type: "object" }, headers: { type: "object" }, body: { kind: "none" } },
      responses: { "200": { mediaType: "application/json", schema: { type: "object" } } },
      effects: { mode: "read", description: "Reads fixture notes." },
      recovery: { strategy: "repeat-readable", description: "Repeat the read." }, validators: []
    },
    handler: () => ({ status: 200, body: { code: 0, data: { items: [] } } }),
    searchLanes: () => [{
      key: "notes", source: "notes", agent: null,
      read: async () => ({ items: [{
        source: "notes", kind: "note", agent: null, label: "新闻池采集说明", excerpt: "新闻池每小时增量采集的说明。",
        origin: { noteId: "note-1" }, detailUrl: "/fixture/notes/note-1", handle: { detailUrl: "/fixture/notes/note-1" },
        searchText: "新闻池 每小时增量采集 说明", evidence: { state: "unknown" as const }
      }], version: "one", complete: true })
    }]
  };
  const registry = new ManagerPluginRouteRegistry();
  const registrations = [
    registry.registerOperations("dsh-native", operations),
    registry.registerOperations("peer", [peer]),
    registry.registerOperations("unified", [createUnifiedSearchOperation(registry, {
      roles: () => [], roleDirectory: () => "", queryHistory: async () => { throw new Error("No role history in this fixture."); },
      entities: async () => ({ schemaVersion: 1 as const, observedAt: new Date().toISOString(), devices: [], unassignedResources: [] })
    })])
  ];
  const server = http.createServer((request, response) => {
    if (request.url === "/meta") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ applicationGenerationId: "fixture", managerInstanceId: "fixture", managerBaseUrl: "http://127.0.0.1", health: { live: true, state: "healthy" } }));
      return;
    }
    markAuthenticatedConnectionRequest(request);
    if (!registry.handle(request, new URL(request.url!, "http://fixture"), response)) response.writeHead(404).end("{}");
  });
  server.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const registration of registrations) await registration.dispose();
  });
  return {
    operations, registry, base, reads: () => reads, setFailNext: () => { failNext = true; },
    search: async (query: string) => { const response = await requestHttp(`${base}/api/search?${query}`); return { status: response.status, ...await response.json() }; }
  };
}

async function verifySessionTitleSearch(t: test.TestContext, baseUrl: string, existingId: string, missingId: string) {
  const f = await searchFixture(t, { baseUrl });
  const response = await f.search("q=" + encodeURIComponent("新闻池") + "&budgetMs=10000");
  assert.equal(response.status, 200);
  const sessions = response.data.items.filter((item: any) => item.source === "sessions");
  assert.equal(sessions.length, 2, "both matching session titles must return");
  for (const item of sessions) {
    assert.match(item.label, /新闻池每小时增量采集/);
    assert.equal(item.kind, "session");
    assert.equal(item.handle.operationId, "agent.providers.dsh.sessions.read");
    const detail = await requestHttp(f.base + item.detailUrl);
    if (item.detailUrl.endsWith(existingId)) {
      assert.equal(detail.status, 200);
      assert.equal((await detail.json()).data.id, existingId);
    } else {
      assert.ok(item.detailUrl.endsWith(missingId));
      assert.equal(detail.status, 404);
      assert.equal((await detail.json()).errorCode, "DSH_SESSION_NOT_FOUND");
    }
  }
  assert.ok(response.data.coverage.sources.some((source: any) => source.source === "sessions" && source.status === "ok"));
  assert.ok(response.data.capabilities.scopes.includes("sessions"));
}

test("session catalog is read once per TTL and the shared read is not poisoned by a cancelled caller", async t => {
  const f = await searchFixture(t, { ttlMs: 60_000, readDelayMs: 40 });
  assert.equal(f.reads(), 0);
  // A caller that aborts mid-read must not fail the read other searches are awaiting.
  const controller = new AbortController();
  const laneRead = operation(f.operations, "sessions.list").searchLanes!({ request: new http.IncomingMessage({} as any), roles: [] })[0]!;
  const cancelled = laneRead.read({ signal: controller.signal, deadlineAt: Date.now() + 10_000, query: {} as any, position: 0 });
  controller.abort(new Error("caller gave up"));
  await assert.rejects(async () => cancelled);
  const first = await f.search("q=" + encodeURIComponent("新闻池") + "&budgetMs=10000");
  assert.ok(first.data.items.some((item: any) => item.source === "sessions"));
  const second = await f.search("q=" + encodeURIComponent("早报") + "&budgetMs=10000");
  assert.ok(second.data.items.some((item: any) => item.source === "sessions"));
  assert.equal(f.reads(), 1, "paging and repeated searches must reuse the bounded catalog read");
});

test("an expired but recent session catalog answers immediately and refreshes in the background", async t => {
  const f = await searchFixture(t, { ttlMs: 0, readDelayMs: 60 });
  // First read populates the snapshot.
  assert.ok((await f.search("q=" + encodeURIComponent("新闻池") + "&budgetMs=10000")).data.items.some((item: any) => item.source === "sessions"));
  assert.equal(f.reads(), 1);
  // TTL 0 means every read is stale; a stale-but-recent snapshot must still answer without
  // waiting for the owner round trip that the search budget may not cover.
  const started = Date.now();
  const second = await f.search("q=" + encodeURIComponent("新闻池") + "&budgetMs=10000");
  const elapsed = Date.now() - started;
  assert.ok(second.data.items.some((item: any) => item.source === "sessions"));
  assert.ok(elapsed < 45, "a stale snapshot answers from cache instead of blocking on the owner, saw " + elapsed + "ms");
  // The background refresh still reconciles the owner.
  await new Promise<void>(resolve => setTimeout(resolve, 150));
  assert.ok(f.reads() >= 2, "the stale snapshot triggers a background refresh");
});

test("a failed session catalog read is reported as a degraded source, never as an empty cache", async t => {
  const f = await searchFixture(t, { ttlMs: 0 });
  f.setFailNext();
  const failed = await f.search("q=" + encodeURIComponent("新闻池") + "&budgetMs=10000");
  assert.equal(failed.status, 200, "a healthy peer source keeps the search usable");
  assert.equal(failed.data.items.filter((item: any) => item.source === "sessions").length, 0);
  assert.ok(failed.data.items.some((item: any) => item.source === "notes"), "the peer source still returns its hit");
  assert.equal(failed.data.degraded.find((item: any) => item.source === "sessions")?.errorCode, "DSH_SESSION_CATALOG_UNAVAILABLE");
  assert.equal(failed.data.coverage.sources.find((item: any) => item.source === "sessions")?.status, "unavailable");
  // The failure is not cached: the next search reads the owner again and recovers.
  const recovered = await f.search("q=" + encodeURIComponent("新闻池") + "&budgetMs=10000");
  assert.ok(recovered.data.items.some((item: any) => item.source === "sessions"));
  assert.equal(recovered.data.degraded.some((item: any) => item.source === "sessions"), false);
  assert.equal(f.reads(), 2);
});

test("session search keeps native identity, recency ordering and scope filtering", async t => {
  const f = await searchFixture(t);
  const recent = await f.search("scope=sessions&sort=recent&budgetMs=10000");
  assert.equal(recent.data.items.length, 4);
  assert.deepEqual(recent.data.items.map((item: any) => item.origin.sessionId), sessionRows
    .slice().sort((left, right) => Date.parse(right.updatedAt!) - Date.parse(left.updatedAt!)).map(row => row.id));
  for (const item of recent.data.items) {
    assert.equal(item.origin.owner, "dsh");
    assert.equal(item.handle.sessionId, item.origin.sessionId);
  }
  const narrowed = await f.search("scope=sessions&q=" + encodeURIComponent("画布") + "&budgetMs=10000");
  assert.equal(narrowed.data.items.length, 1);
  assert.equal(narrowed.data.items[0].origin.sessionId, "session-00000000-0000-0000-0000-000000000004");
  // The behaviour already recorded by the manager: an unknown role never leaks session rows.
  const unknownRole = await f.search("q=" + encodeURIComponent("画布") + "&agent=absent-role&budgetMs=10000");
  assert.equal(unknownRole.status, 404);
  assert.equal(unknownRole.errorCode, "AGENT_NOT_FOUND");
});
