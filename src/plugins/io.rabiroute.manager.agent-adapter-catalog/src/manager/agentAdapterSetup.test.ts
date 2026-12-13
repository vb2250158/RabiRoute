import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import type { AgentManagerProvider } from "../../../../manager/agentManagerProviders.js";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import { markAuthenticatedConnectionRequest } from "../../../../manager/connectionRequestAccess.js";
import { mountAgentAdapterCatalogPlugin, AgentAdapterCatalogService } from "./agentAdapterCatalog.js";

function fixtureProvider(type: string, inspect: AgentManagerProvider["invoke"], version?: number): AgentManagerProvider {
  return {
    type,
    manifest: {
      type, label: type, maturity: "experimental", transport: { protocol: "fixture", mode: "request" },
      capabilities: version === undefined ? {} : { setupInspection: version }
    },
    invoke: inspect
  } as AgentManagerProvider;
}

const row = (state: string) => ({ hooks: { state }, mcp: { state }, quota: { state } });
const unexpectedProviderCall = async () => assert.fail("Undeclared setup, scans and writes must not call the provider");

test("published setup GET uses declared owner metadata only and isolates failed items", async t => {
  const invoked: string[] = [];
  const declared = (type: string, read: () => unknown) => fixtureProvider(type, async <T>(operation: string, payload: unknown, invocation?: Parameters<AgentManagerProvider["invoke"]>[2]): Promise<T> => {
    invoked.push(type);
    assert.equal(operation, "setup.inspect");
    assert.deepEqual(payload, {});
    assert.ok(invocation?.signal instanceof AbortSignal);
    return read() as T;
  }, 1);
  let providers = [
    fixtureProvider("unverified", unexpectedProviderCall),
    declared("failedOwner", () => { throw new Error("fixture private detail"); }),
    declared("workbuddy", () => ({ installed: true, hooks: { state: "ready", canInstall: true, path: "fixture private detail" },
      mcp: { state: "invalid" }, extra: { credential: "fixture private detail" } })),
    fixtureProvider("futureOwner", unexpectedProviderCall, 2),
    declared("diagnostic", () => ({ hooks: { state: "failed", reason: "not_loaded", detail: "private" },
      mcp: { state: "failed", reason: "unsafe private message" }, quota: { state: "ready", reason: "not_loaded" } })),
    declared("partial", () => ({ hooks: { state: "missing", canInstall: true }, mcp: { state: "approval_required" }, quota: { state: "restart_required" } }))
  ];
  const registry = new ManagerPluginRouteRegistry();
  const mount = await mountAgentAdapterCatalogPlugin({
    rootDir: "unused-fixture-root", getRuntimes: () => assert.fail("Setup must not use route runtime snapshots"),
    listManifests: () => assert.fail("Setup must use the published provider graph, not a manifest scan"),
    getProviders: () => providers, adopt: () => {},
    registerOperations: async definitions => registry.registerOperations("fixture-catalog", definitions)
  });
  const server = http.createServer((request, response) => {
    if (!registry.handle(request, new URL(request.url!, "http://fixture.invalid"), response)) response.writeHead(404).end();
  });
  t.after(async () => {
    server.closeAllConnections();
    await mount.stop();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/agent-adapters/setup`;
  const operations = registry.catalogSnapshot().operations.filter(({ contract }) => contract.pathTemplate === "/api/agent-adapters/setup");
  assert.deepEqual(operations.map(({ contract, owner }) => [contract.method, contract.operationId, owner.instanceId]),
    [["GET", "agent.adapters.setup.get", "fixture-catalog"]]);
  assert.equal(operations[0]!.contract.effects.mode, "owner-read");
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { code: 0, data: { presenceVersion: 1, agents: {
    unverified: row("unsupported"), failedOwner: row("failed"), futureOwner: row("unsupported"),
    workbuddy: { installed: true, hooks: { state: "ready" }, mcp: { state: "failed" }, quota: { state: "unsupported" } },
    diagnostic: { hooks: { state: "failed", reason: "not_loaded" }, mcp: { state: "failed" }, quota: { state: "ready" } },
    partial: { hooks: { state: "missing" }, mcp: { state: "approval_required" }, quota: { state: "restart_required" } }
  } } });
  assert.deepEqual(invoked, ["failedOwner", "workbuddy", "diagnostic", "partial"]);
  assert.equal((await fetch(`${url}?adapter=workbuddy`)).status, 400);
  assert.equal((await fetch(`${url}/workbuddy`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"kinds":["hooks"]}' })).status, 403);
  assert.equal(invoked.length, 4);
  providers = [];
  assert.deepEqual(await (await fetch(url)).json(), { code: 0, data: { presenceVersion: 1, agents: {} } });
});

test('explicit setup binds the admitted local owner, rejects extra inputs, and requires readback', async t => {
  const registry = new ManagerPluginRouteRegistry();
  const calls: string[] = [];
  let installed = true, state = 'missing', update = false;
  const make = () => {
    const provider = fixtureProvider('fixture', async <T>(op: string, body: unknown, invocation?: Parameters<AgentManagerProvider['invoke']>[2]) => {
      calls.push(op);
      if (op === 'setup.inspect') return { installed, mcp: { state, canInstall: true } } as T;
      assert.deepEqual(body, { kinds: ['mcp'] });
      invocation!.assertCurrent!();
      if (update) {
        state = 'ready';
        throw new Error('delivery acknowledgement lost');
      }
      return { changed: true } as T;
    }, 1);
    Object.assign(provider.manifest.capabilities, { setupInstallation: 1 });
    return provider;
  };
  let owner = make();
  const mount = await mountAgentAdapterCatalogPlugin({ rootDir: 'fixture', getRuntimes: () => [], getProviders: () => [owner],
    adopt() {}, registerOperations: async definitions => registry.registerOperations('fixture-catalog', definitions) });
  const server = http.createServer((request, response) => {
    if (!request.headers['x-test-unadmitted']) markAuthenticatedConnectionRequest(request);
    if (!registry.handle(request, new URL(request.url!, 'http://fixture.invalid'), response)) response.writeHead(404).end();
  });
  t.after(async () => { server.closeAllConnections(); await mount.stop(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const url = origin + '/api/agent-adapters/setup';
  const headers = { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
  const post = (body: unknown, extra = {}) => fetch(url + '/fixture', { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  const valid = { kinds: ['mcp'] };
  assert.equal((await (await fetch(url, { headers })).json()).data.agents.fixture.mcp.canInstall, true);
  assert.equal((await (await fetch(url)).json()).data.agents.fixture.mcp.canInstall, undefined);
  for (const extra of [{ origin: 'http://example.invalid' }, { 'sec-fetch-site': 'cross-site' }, { 'x-test-unadmitted': '1' }, { 'x-rabilink-internal-hop': '1' }, { 'x-forwarded-for': '127.0.0.1' }]) {
    assert.equal((await post(valid, extra)).status, 403);
  }
  for (const body of [{ kinds: [] }, { kinds: ['mcp', 'hooks'] }, { ...valid, path: 'x' }]) assert.equal((await post(body)).status, 400);
  const stale = mount.service.captureSetupOwner('fixture')!;
  owner = make();
  await assert.rejects(stale(() => {}), /owner changed/);
  installed = false;
  assert.equal((await post(valid)).status, 409);
  installed = true;
  assert.ok(!calls.includes('setup.install'));
  assert.equal((await post(valid)).status, 409, 'a write claim is not a verified registration');
  update = true;
  const accepted = await post(valid);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { code: 0 });
  assert.deepEqual(calls.slice(-3), ['setup.inspect', 'setup.install', 'setup.inspect']);
  assert.equal((await post(valid)).status, 409);
  assert.equal(calls.filter(op => op === 'setup.install').length, 2);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}

test("setup cancellation retains the aggregate lease until all started reads settle", async () => {
  const started = deferred();
  const ownerAborted = deferred();
  const finishOwner = deferred();
  const fast = fixtureProvider("fast", async <T>(_operation: string, _payload: unknown, invocation?: Parameters<AgentManagerProvider["invoke"]>[2]) => {
    await once(invocation!.signal!, "abort");
    throw invocation!.signal!.reason;
  }, 1);
  const slow = fixtureProvider("slow", async <T>(_operation: string, _payload: unknown, invocation?: Parameters<AgentManagerProvider["invoke"]>[2]) => {
    invocation!.signal!.addEventListener("abort", () => ownerAborted.resolve(), { once: true });
    started.resolve();
    await finishOwner.promise;
    return {} as T;
  }, 1);
  const service = new AgentAdapterCatalogService({ rootDir: "unused-fixture-root", getRuntimes: () => [], getProviders: () => [fast, slow] });
  const controller = new AbortController();
  const result = service.inspectSetup(controller.signal);
  const rejects = assert.rejects(result, /fixture cancel/);
  await started.promise;
  controller.abort(new Error("fixture cancel"));
  await ownerAborted.promise;
  try { assert.equal(service.activeCount(), 1); }
  finally { finishOwner.resolve(); }
  await rejects;
  assert.equal(service.activeCount(), 0);
});
