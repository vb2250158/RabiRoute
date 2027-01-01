import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { Script } from "node:vm";
import { PluginSynchronousExecutionTimeoutError } from "../plugin-kernel/synchronousExecution.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import test from "node:test";
import { runPluginActivation } from "../plugin-kernel/pluginActivationContext.js";
import { LAN_AGENT_DESKTOP_VIDEO_OPERATION } from "../shared/peerTunnelContract.js";
import type { PluginIdentity } from "../plugin-kernel/types.js";
import { fixtureApiContract } from "./apiOperationContractFixtures.js";
import { markAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import type { ApiOperationDefinition, ApiOperationResult } from "./apiOperationContract.js";
import {
  ManagerPluginRouteRegistry,
  createManagerApiOperationsService,
  type ManagerPluginRouteDeclaration,
  type ManagerPluginRouteHandler
} from "./managerPluginRouteRegistry.js";

const request = { method: "GET" } as IncomingMessage;
const response = {} as ServerResponse;
const url = new URL("http://127.0.0.1/api/test");

test("nested and direct computer requests select the active API and retain the original request during replacement", async t => {
  const published = new Set(["old"]);
  const registry = new ManagerPluginRouteRegistry(() => published);
  const id = "manager.lan-agent.computer.execute";
  const contract = fixtureApiContract({ operationId: id });
  const definition = { ...contract, request: { ...contract.request, body: { kind: "json" as const, maxBytes: 1024,
    schema: { type: "object", required: ["value", "intent"], properties: { value: { type: "integer" }, intent: { type: "string" } }, additionalProperties: false }
  } } };
  const identity: PluginIdentity = { applicationGenerationId: "app", managerInstanceId: "manager", activationId: "old",
    instanceId: "manager:core", pluginId: "io.rabiroute.manager.core", version: "1.0.0", revision: "old", host: "manager" };
  const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as IncomingMessage;
  const input = { request: req, response, url: new URL("http://127.0.0.1/api/example/records/record"), path: {}, query: {}, body: { value: 1, intent: "Read fixture state" } };
  let complete!: () => void;
  let signalEntered!: () => void;
  const done = new Promise<void>(resolve => { complete = resolve; });
  const entered = new Promise<void>(resolve => { signalEntered = resolve; });
  let originalSignal!: AbortSignal;
  const old = runPluginActivation(identity, () => registry.registerOperations(identity.instanceId, [{ contract: definition, async handler(request) {
    assert.ok(request.signal);
    originalSignal = request.signal;
    assert.equal(request.request, req);
    signalEntered();
    await done;
    return { status: 200, body: { ok: true, value: 1 } };
  } }]));
  await assert.rejects(registry.invokeLanComputerOperation(id, input)!, { status: 403, code: "API_REQUEST_AUTHORITY_REVOKED" });
  markAuthenticatedConnectionRequest(req);
  const original = registry.invokeLanComputerOperation(id, input)!;
  await entered;
  const next = runPluginActivation({ ...identity, activationId: "new" }, () => registry.registerOperations(identity.instanceId, [
    { contract: definition, handler: () => ({ status: 200, body: { ok: true, value: 2 } }) }
  ]));
  published.delete("old");
  published.add("new");
  const retired = old.dispose();
  t.after(() => { complete(); return retired; });
  assert.equal(originalSignal.aborted, false, "an accepted computer operation keeps its lifetime");
  assert.equal(old.activeOperationCount(), 1);
  assert.deepEqual((await registry.invokeLanComputerOperation(id, input)!)?.body, { ok: true, value: 2 });
  const server = http.createServer((request, response) => registry.handle(request, new URL(request.url!, "http://localhost"), response));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const direct = await fetch(`http://127.0.0.1:${address.port}/api/example/records/record`, {
    method: "POST", headers: { "content-type": "application/json", "x-rabiroute-agent-type": "codex", "x-rabiroute-session-id": "fixture-session" }, body: JSON.stringify(input.body)
  });
  assert.equal(direct.status, 200);
  assert.deepEqual(await direct.json(), { ok: true, value: 2 });
  complete();
  assert.deepEqual((await original).body, { ok: true, value: 1 });
  await retired;
  assert.equal(old.activeOperationCount(), 0);
  await next.dispose();
  assert.equal(registry.invokeLanComputerOperation(id, input), undefined);
});

test("retiring an internal desktop stream joins its original producer cleanup", async () => {
  const registry = new ManagerPluginRouteRegistry();
  const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as IncomingMessage;
  markAuthenticatedConnectionRequest(req);
  const contract = fixtureApiContract({ operationId: LAN_AGENT_DESKTOP_VIDEO_OPERATION,
    responses: { "200": { mediaType: "video/mp4", stream: { framing: "bytes", maxFrameBytes: 16, completion: "EOF", cancellation: "Stop the original stream" } } } });
  let cancelStarted!: () => void;
  let closeProducer!: () => void;
  const cancelling = new Promise<void>(resolve => { cancelStarted = resolve; });
  const closed = new Promise<void>(resolve => { closeProducer = resolve; });
  const registration = registry.registerOperations("manager:core", [{ contract, handler: () => ({ status: 200, stream: {
    frames: (async function* () { yield Buffer.from([7]); await closed; })(),
    cancel: () => { cancelStarted(); return closed; }
  } }) }]);
  const result = await registry.invokeLanComputerOperation(LAN_AGENT_DESKTOP_VIDEO_OPERATION, { request: req, response,
    url: new URL("http://127.0.0.1/api/example/records/record"), path: {}, query: {}, body: { value: 1 } })!;
  assert.deepEqual(await result.stream!.frames[Symbol.asyncIterator]().next(), { done: false, value: Buffer.from([7]) });
  const retiring = registration.dispose();
  await cancelling;
  assert.equal(registration.activeOperationCount(), 1);
  assert.equal(result.stream!.signal?.aborted, true);
  closeProducer();
  await retiring;
  assert.equal(registration.activeOperationCount(), 0);
});

test("retirement cancels nested video startup before the stream is returned and joins late cleanup", async () => {
  const registry = new ManagerPluginRouteRegistry();
  const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as IncomingMessage;
  markAuthenticatedConnectionRequest(req);
  const contract = fixtureApiContract({ operationId: LAN_AGENT_DESKTOP_VIDEO_OPERATION,
    responses: { "200": { mediaType: "video/mp4", stream: { framing: "bytes", maxFrameBytes: 16, completion: "EOF", cancellation: "Stop the original stream" } } } });
  let started!: (value: AbortSignal) => void;
  let finish!: () => void;
  const entering = new Promise<AbortSignal>(resolve => { started = resolve; });
  const closed = new Promise<void>(resolve => { finish = resolve; });
  const registration = registry.registerOperations("manager:core", [{ contract, async handler(input) {
    assert.ok(input.signal);
    started(input.signal);
    await closed;
    input.signal.throwIfAborted();
    throw new Error("video startup did not receive cancellation");
  } }]);
  const current = registry.invokeLanComputerOperation(LAN_AGENT_DESKTOP_VIDEO_OPERATION, { request: req, response,
    url: new URL("http://127.0.0.1/api/example/records/record"), path: {}, query: {}, body: { value: 1 } })!;
  const outcome = current.then(() => undefined, (error: unknown) => error);
  const signal = await entering;
  assert.equal(signal.aborted, false);
  const retiring = registration.dispose();
  try {
    assert.equal(signal.aborted, true);
    assert.equal(registration.activeOperationCount(), 1);
  } finally {
    finish();
    await retiring;
  }
  assert.equal(await outcome, signal.reason);
  assert.equal(registration.activeOperationCount(), 0);
});

for (const reason of ["retirement", "revocation", "handler error"] as const) {
  test(`late nested video cleanup retains its owner after ${reason}`, async () => {
    const registry = new ManagerPluginRouteRegistry();
    const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as IncomingMessage;
    let valid = true;
    markAuthenticatedConnectionRequest(req, () => { if (!valid) throw new Error("revoked"); });
    const contract = fixtureApiContract({ operationId: LAN_AGENT_DESKTOP_VIDEO_OPERATION,
      responses: { "200": { mediaType: "video/mp4", stream: { framing: "bytes", maxFrameBytes: 16, completion: "EOF", cancellation: "Stop the original stream" } } } });
    let resolveResult!: (result: ApiOperationResult) => void;
    const pending = new Promise<ApiOperationResult>(resolve => { resolveResult = resolve; });
    let release!: () => void;
    const closed = new Promise<void>(resolve => { release = resolve; });
    let cancels = 0;
    let inspected = 0;
    let handlerCalls = 0;
    const failing = reason === "handler error";
    const registration = registry.registerOperations("manager:core", [{
      contract, prepare: failing ? undefined : () => pending,
      handler() { handlerCalls++; return pending; }
    }]);
    const result = registry.invokeLanComputerOperation(LAN_AGENT_DESKTOP_VIDEO_OPERATION, { request: req, response,
      url: new URL("http://127.0.0.1/api/example/records/record"), path: {}, query: {}, body: { value: 1 } })!;
    if (reason === "revocation") valid = false;
    let retiring = reason === "retirement" ? registration.dispose() : undefined;
    try {
      resolveResult({
        get status(): number {
          inspected++;
          throw new Error("unexpected result metadata");
        },
        stream: { frames: (async function* () { await closed; })(), cancel() { cancels++; return closed; } }
      });
      if (reason === "revocation") await assert.rejects(result, { status: 403, code: "API_REQUEST_AUTHORITY_REVOKED" });
      else await assert.rejects(result, failing ? /unexpected result metadata/ : /registration retired/);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(inspected, failing ? 1 : 0);
      assert.equal(handlerCalls, failing ? 1 : 0);
      assert.equal(cancels, 1);
      retiring ??= registration.dispose();
      assert.equal(registration.activeOperationCount(), 1);
      assert.equal(registry.streamRetirementDiagnostics().length, 1);
    } finally {
      release();
      await (retiring ?? registration.dispose());
    }
    assert.equal(cancels, 1);
    assert.equal(registration.activeOperationCount(), 0);
    assert.deepEqual(registry.streamRetirementDiagnostics(), []);
  });
}

test("a handler returned from preparation cannot start after video registration retirement", async () => {
  const registry = new ManagerPluginRouteRegistry();
  const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as IncomingMessage;
  markAuthenticatedConnectionRequest(req);
  const contract = fixtureApiContract({ operationId: LAN_AGENT_DESKTOP_VIDEO_OPERATION,
    responses: { "200": { mediaType: "video/mp4", stream: { framing: "bytes", maxFrameBytes: 16, completion: "EOF", cancellation: "Stop the original stream" } } } });
  let calls = 0;
  const handler = () => { calls++; return { status: 200 }; };
  const registration = registry.registerOperations("manager:core", [{ contract, prepare: async () => handler, handler }]);
  const result = registry.invokeLanComputerOperation(LAN_AGENT_DESKTOP_VIDEO_OPERATION, { request: req, response,
    url: new URL("http://127.0.0.1/api/example/records/record"), path: {}, query: {}, body: { value: 1 } })!;
  const retired = registration.dispose();
  await assert.rejects(result, /registration retired/);
  await retired;
  assert.equal(calls, 0);
  assert.equal(registration.activeOperationCount(), 0);
});

function asynchronousOperation(index: number): ApiOperationDefinition {
  const base = fixtureApiContract();
  return { contract: { ...base, operationId: `fixture.async.${index}`, pathTemplate: `/api/async/${index}` },
    handler: () => ({ status: 200, body: { ok: true, value: index } }) };
}

test("a VM timeout before API compilation starts resumes the pending slice once", async t => {
  const registry = new ManagerPluginRouteRegistry();
  const controller = new AbortController();
  t.mock.method(performance, "now", () => 0);
  const original = Script.prototype.runInContext;
  let attempts = 0;
  const batch = Array.from({ length: 9 }, (_, index) => asynchronousOperation(index));
  Script.prototype.runInContext = function (this: Script, ...args: Parameters<Script["runInContext"]>) {
    if (++attempts === 2) {
      assert.equal(registry.catalogSnapshot().operations.length, 0);
      throw Object.assign(new Error("VM was not scheduled"), { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" });
    }
    return Reflect.apply(original, this, args);
  };
  try {
    const registration = await registry.registerOperationsAsync("owner", batch, controller.signal);
    try {
      assert.equal(attempts, 3);
      assert.equal(registry.catalogSnapshot().operations.length, batch.length);
    } finally { await registration.dispose(); }
  } finally { Script.prototype.runInContext = original; }
});

test("distinct compilation slices can each recover one timeout before their callback starts", async t => {
  const registry = new ManagerPluginRouteRegistry();
  const controller = new AbortController();
  t.mock.method(performance, "now", () => 0);
  const original = Script.prototype.runInContext;
  const batch = Array.from({ length: 17 }, (_, index) => asynchronousOperation(index));
  let attempts = 0;
  Script.prototype.runInContext = function (this: Script, ...args: Parameters<Script["runInContext"]>) {
    if ([1, 3, 5].includes(++attempts)) {
      assert.equal(registry.catalogSnapshot().operations.length, 0);
      throw Object.assign(new Error("VM did not start this slice"), { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" });
    }
    return Reflect.apply(original, this, args);
  };
  try {
    const registration = await registry.registerOperationsAsync("owner", batch, controller.signal);
    try {
      assert.equal(attempts, 6);
      const published = registry.catalogSnapshot().operations.map(entry => entry.contract.operationId).sort();
      assert.deepEqual(published, batch.map(item => item.contract.operationId).sort());
    } finally { await registration.dispose(); }
    assert.equal(registry.catalogSnapshot().operations.length, 0);
  } finally { Script.prototype.runInContext = original; }
});

test("a repeated startup timeout or cancellation leaves API registration unpublished", async () => {
  const original = Script.prototype.runInContext;
  try {
    for (const cancel of [false, true]) {
      const registry = new ManagerPluginRouteRegistry();
      const controller = new AbortController();
      let attempts = 0;
      Script.prototype.runInContext = () => {
        attempts++;
        if (cancel) controller.abort();
        throw Object.assign(new Error("VM was not scheduled"), { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" });
      };
      const registration = registry.registerOperationsAsync("owner", [asynchronousOperation(0)], controller.signal);
      if (cancel) await assert.rejects(registration, { name: "AbortError" });
      else await assert.rejects(registration, { code: "PLUGIN_SYNCHRONOUS_EXECUTION_TIMEOUT" });
      assert.equal(attempts, cancel ? 1 : 2);
      assert.equal(registry.catalogSnapshot().operations.length, 0);
    }
  } finally { Script.prototype.runInContext = original; }
});

test("a timeout after API compilation starts never runs that work twice", async t => {
  const registry = new ManagerPluginRouteRegistry();
  const controller = new AbortController();
  const error = new PluginSynchronousExecutionTimeoutError("API operation contract compilation", 1000, undefined);
  let attempts = 0;
  t.mock.method(performance, "now", () => { attempts++; throw error; });
  await assert.rejects(registry.registerOperationsAsync("owner", [asynchronousOperation(0)], controller.signal), e => e === error);
  assert.equal(attempts, 1);
  assert.equal(registry.catalogSnapshot().operations.length, 0);
});

test("async API preparation yields between bounded VM slices and publishes one complete batch", async t => {
  const registry = new ManagerPluginRouteRegistry(), controller = new AbortController();
  // Keep the native watchdog, freeze only the slice clock so each slice can fill.
  t.mock.method(performance, "now", () => 0);
  const definitions = Array.from({ length: 17 }, (_, index) => asynchronousOperation(index));
  let turns = 0, finished = false;
  const heartbeat = () => {
    if (finished) return;
    turns++;
    assert.equal(registry.catalogSnapshot().operations.length, 0, "Preparation must not publish a partial batch.");
    setImmediate(heartbeat);
  };
  setImmediate(heartbeat);
  try {
    const registration = await registry.registerOperationsAsync("async", definitions, controller.signal);
    finished = true;
    assert.equal(turns, Math.ceil(definitions.length / 8) + 1, "One turn per slice, plus a final publication fence.");
    assert.equal(registry.catalogSnapshot().operations.length, definitions.length);
    await registration.dispose();
    assert.equal(registry.catalogSnapshot().operations.length, 0);
  } finally { finished = true; }
});

test("async API registration cancels after preparation has started without mounting routes", async () => {
  const registry = new ManagerPluginRouteRegistry(), controller = new AbortController();
  let turns = 0, finished = false;
  const heartbeat = () => {
    if (finished) return;
    if (++turns === 2) controller.abort(new Error("fixture cancellation"));
    else setImmediate(heartbeat);
  };
  setImmediate(heartbeat);
  try {
    await assert.rejects(registry.registerOperationsAsync("async", Array.from({ length: 8 }, (_, index) => asynchronousOperation(index)), controller.signal), { name: "AbortError" });
    assert.equal(turns, 2);
    assert.equal(registry.catalogSnapshot().operations.length, 0);
  } finally { finished = true; }
});

test("cheap async contracts share a bounded number of timed VM calls", async t => {
  const registry = new ManagerPluginRouteRegistry(), controller = new AbortController();
  const list = Array.from({ length: 24 }, (_, index) => asynchronousOperation(index));
  // Freeze only the read-ahead clock. The native VM timeout is still real.
  t.mock.method(performance, "now", () => 0);
  const watchdog = t.mock.method(Script.prototype, "runInContext");
  const registration = await registry.registerOperationsAsync("owner", list, controller.signal);
  try {
    const calls = watchdog.mock.calls.filter(call => typeof call.arguments[1]?.timeout === "number");
    assert.ok(calls.length >= Math.ceil(list.length / 8) && calls.length < list.length);
    assert.equal(registry.catalogSnapshot().operations.length, list.length);
  } finally { await registration.dispose(); }
});

test("cancelling an async batch leaves later schema IDs available to the next owner", async t => {
  const registry = new ManagerPluginRouteRegistry(), controller = new AbortController();
  t.mock.method(performance, "now", () => 0);
  const first = asynchronousOperation(0), second = asynchronousOperation(1);
  const identified = { ...second, contract: { ...second.contract, request: { ...second.contract.request,
    query: { $id: "urn:rabi:fixture:cancelled-schema", type: "object" } } } };
  // Give the first, already compiled operation a chance to read ahead.
  const warm = registry.registerOperations("warm", [first]);
  await warm.dispose();
  setImmediate(() => setImmediate(() => controller.abort()));
  await assert.rejects(registry.registerOperationsAsync("cancelled", [first, identified], controller.signal), { name: "AbortError" });
  assert.equal(registry.catalogSnapshot().operations.length, 0);
  const retry = registry.registerOperations("next", [identified]);
  await retry.dispose();
});

test("cancellation takes precedence over a later invalid schema awaiting its admission turn", async t => {
  const registry = new ManagerPluginRouteRegistry(), controller = new AbortController();
  t.mock.method(performance, "now", () => 0);
  const first = asynchronousOperation(0), second = asynchronousOperation(1);
  const invalid = { ...second, contract: { ...second.contract, request: { ...second.contract.request, query: { type: "invalid" } } } };
  const warm = registry.registerOperations("warm", [first]);
  await warm.dispose();
  setImmediate(() => setImmediate(() => controller.abort()));
  await assert.rejects(registry.registerOperationsAsync("cancelled", [first, invalid], controller.signal), { name: "AbortError" });
  assert.equal(registry.catalogSnapshot().operations.length, 0);
});

test("async registration keeps contract digests and inherited response alternatives identical across batches", async () => {
  const registry = new ManagerPluginRouteRegistry(), controller = new AbortController();
  const list = Array.from({ length: 24 }, (_, index) => {
    const { contract, handler } = asynchronousOperation(index);
    const schema = { type: "object", required: ["kind"], properties: { kind: { const: index % 3 } } };
    return { handler, contract: { ...contract, responses: { ...contract.responses,
      default: { mediaType: "application/json", schema, alternatives: [{ mediaType: "text/plain", schema: { type: "string" } }] } } } };
  });
  const sync = registry.registerOperations("owner", list);
  const baseline = registry.catalogSnapshot().operations.map(row => row.contractDigest);
  await sync.dispose();
  const pending = registry.registerOperationsAsync("owner", list, controller.signal);
  list[12]!.contract.responses.default.schema.properties.kind.const = 999;
  const ready = await pending;
  assert.deepEqual(registry.catalogSnapshot().operations.map(row => row.contractDigest), baseline);
  await ready.dispose();
});

test("async API registration rejects a later invalid schema atomically and captures inputs before yielding", async () => {
  const registry = new ManagerPluginRouteRegistry(), controller = new AbortController();
  const valid = asynchronousOperation(0), invalid = asynchronousOperation(1);
  const base = invalid.contract;
  const before = registry.catalogSnapshot();
  await assert.rejects(registry.registerOperationsAsync("async", [valid, { ...invalid, contract: { ...base,
    request: { ...base.request, query: { type: "invalid" } } } }], controller.signal));
  assert.equal(registry.catalogSnapshot(), before);
  const original = JSON.parse(JSON.stringify(valid.contract));
  const mutable = { contract: original, handler: valid.handler };
  const definitions = [mutable];
  const pending = registry.registerOperationsAsync("async", definitions, controller.signal);
  original.operationId = "fixture.changed";
  original.pathTemplate = "/api/changed";
  definitions.length = 0;
  const registration = await pending;
  const operation = registry.catalogSnapshot().operations[0]!;
  assert.equal(operation.contract.operationId, valid.contract.operationId);
  assert.equal(operation.contract.pathTemplate, valid.contract.pathTemplate);
  await registration.dispose();
});

test("concurrent API batches validate aliases against routes published during preparation", async () => {
  const registry = new ManagerPluginRouteRegistry();
  const signal = new AbortController().signal;
  const first = asynchronousOperation(0);
  const second = asynchronousOperation(1);
  const pending = registry.registerOperationsAsync("first", [{
    ...first, contract: { ...first.contract, aliases: [second.contract.operationId] }
  }], signal);
  const conflicting = registry.registerOperationsAsync("second", [second, asynchronousOperation(2)], signal);

  await assert.rejects(conflicting, /API operationId already registered/);
  const registration = await pending;
  try {
    assert.deepEqual(registry.catalogSnapshot().operations.map(operation => operation.contract.operationId), [first.contract.operationId]);
  } finally {
    await registration.dispose();
  }
  const retried = await registry.registerOperationsAsync("second", [second], signal);
  await retried.dispose();
});

test("async host facade retains the captured Manager activation across yields", async () => {
  const published = new Set(["live"]), registry = new ManagerPluginRouteRegistry(() => published);
  const service = createManagerApiOperationsService(registry), controller = new AbortController();
  assert.throws(() => service.registerOperationsAsync([asynchronousOperation(0)], controller.signal), /active Manager plugin context/);
  const identity: PluginIdentity = { applicationGenerationId: "generation", managerInstanceId: "manager", activationId: "live",
    instanceId: "manager:async", pluginId: "io.rabiroute.fixture", version: "1.0.0", revision: "fixture", host: "manager" };
  const registration = await runPluginActivation(identity, () => service.registerOperationsAsync([asynchronousOperation(0)], controller.signal));
  assert.equal(registry.snapshot()[0]!.instanceId, identity.instanceId);
  assert.equal(registry.catalogSnapshot().operations.length, 1);
  published.clear();
  assert.equal(registry.catalogSnapshot().operations.length, 0);
  await registration.dispose();
});

function exact(
  routeId: string,
  path: string,
  handler: ManagerPluginRouteHandler,
  methods: readonly string[] = ["GET"]
): ManagerPluginRouteDeclaration {
  return { routeId, match: { kind: "exact", path, methods }, handler };
}

test("Manager plugin route registry dispatches matching declarations in registration order", () => {
  const registry = new ManagerPluginRouteRegistry();
  const calls: string[] = [];
  const handler = (name: string, handled: boolean): ManagerPluginRouteHandler =>
    (actualRequest, actualUrl, actualResponse) => {
      assert.equal(actualRequest, request);
      assert.equal(actualUrl, url);
      assert.equal(actualResponse, response);
      calls.push(name);
      return handled;
    };

  registry.register("manager:first", [
    exact("first.miss", "/api/miss", handler("miss", true)),
    exact("first.test", "/api/test", handler("first", false))
  ]);
  registry.register("manager:second", [
    exact("second.test", "/api/test", handler("second", true), ["POST"]),
    {
      routeId: "second.dynamic",
      match: {
        kind: "dynamic",
        methods: ["GET"],
        description: "test query routes",
        test: (_request, actualUrl) => actualUrl.pathname === "/api/test"
      },
      handler: handler("dynamic", true)
    }
  ]);

  assert.equal(registry.handle(request, url, response), true);
  assert.deepEqual(calls, ["first", "dynamic"]);
});

test("Manager plugin route registry disposer removes only its registration batch", () => {
  const registry = new ManagerPluginRouteRegistry();
  const calls: string[] = [];
  const disposeFirst = registry.register("manager:shared", [
    exact("shared.first", "/api/first", () => {
      calls.push("first");
      return false;
    })
  ]);
  registry.register("manager:shared", [
    exact("shared.second", "/api/test", () => {
      calls.push("second");
      return true;
    })
  ]);

  disposeFirst();
  disposeFirst();

  assert.equal(registry.handle(request, url, response), true);
  assert.deepEqual(calls, ["second"]);
});

test("Manager plugin route registry preserves owner, video and peer batches from one activation", () => {
  const published = new Set(["live"]);
  const registry = new ManagerPluginRouteRegistry(() => published);
  const identity: PluginIdentity = {
    applicationGenerationId: "generation", managerInstanceId: "manager", activationId: "live",
    instanceId: "manager:rabilink-relay", pluginId: "io.rabiroute.manager.rabilink-relay",
    version: "1.0.0", revision: "fixture", host: "manager"
  };
  const calls: string[] = [];
  const registrations = ["owners", "video", "peer"].map(name => runPluginActivation(identity, () =>
    registry.register(identity.instanceId, [exact(name, "/api/" + name, () => { calls.push(name); return true; })])
  ));
  for (const name of ["owners", "video", "peer"]) {
    assert.equal(registry.handle(request, new URL("http://127.0.0.1/api/" + name), response), true);
  }
  assert.deepEqual(calls, ["owners", "video", "peer"]);
  assert.equal(registry.snapshot()[0]?.routeCount, 3);
  registrations[1]!();
  assert.equal(registry.handle(request, new URL("http://127.0.0.1/api/video"), response), false);
  assert.equal(registry.handle(request, new URL("http://127.0.0.1/api/owners"), response), true);
  assert.equal(registry.handle(request, new URL("http://127.0.0.1/api/peer"), response), true);
  assert.equal(registry.snapshot()[0]?.routeCount, 2);
});

test("Manager plugin route registry publishes complete new activation and isolates old or unpublished batches", () => {
  const published = new Set(["old"]);
  const registry = new ManagerPluginRouteRegistry(() => published);
  const base: PluginIdentity = {
    applicationGenerationId: "generation", managerInstanceId: "manager", activationId: "old",
    instanceId: "manager:test", pluginId: "io.rabiroute.test", version: "1.0.0",
    revision: "fixture", host: "manager"
  };
  const calls: string[] = [];
  const add = (activationId: string, route: string) => runPluginActivation({ ...base, activationId }, () =>
    registry.register(base.instanceId, [exact(route, "/api/" + route, () => { calls.push(activationId); return true; })])
  );
  const disposeOld = add("old", "shared");
  add("old", "old-only");
  add("new", "shared");
  add("new", "new-only");
  const invoke = (route: string) => registry.handle(request, new URL("http://127.0.0.1/api/" + route), response);
  assert.equal(invoke("shared"), true);
  assert.equal(invoke("new-only"), false);
  assert.deepEqual(calls, ["old"]);
  published.add("new");
  assert.equal(invoke("shared"), true);
  assert.equal(invoke("new-only"), true);
  assert.equal(invoke("old-only"), false);
  assert.deepEqual(calls, ["old", "new", "new"]);
  disposeOld();
  assert.equal(registry.snapshot()[0]?.routeCount, 2);
  published.delete("old");
  published.delete("new");
  assert.equal(invoke("shared"), false);
  assert.deepEqual(registry.snapshot(), []);
});

test("Manager plugin route registry rejects empty owners and route ids", () => {
  const registry = new ManagerPluginRouteRegistry();
  const handler: ManagerPluginRouteHandler = () => false;

  assert.throws(() => registry.register("", [exact("route", "/api/test", handler)]), /instanceId is required/);
  assert.throws(() => registry.register("manager:test", [exact("", "/api/test", handler)]), /routeId is required/);
});

test("Manager plugin route registry rejects duplicate route ids and overlapping exact method paths", () => {
  const registry = new ManagerPluginRouteRegistry();
  const handler: ManagerPluginRouteHandler = () => false;
  registry.register("manager:first", [exact("shared.route", "/api/first", handler)]);

  assert.throws(
    () => registry.register("manager:second", [exact("shared.route", "/api/second", handler)]),
    /routeId already registered/
  );
  assert.throws(
    () => registry.register("manager:second", [exact("second.route", "/api/first", handler)]),
    /routes overlap/
  );
  assert.doesNotThrow(() => registry.register(
    "manager:second",
    [exact("second.post", "/api/first", handler, ["POST"])]
  ));
});

test("Manager plugin route registry propagates handler errors and stops dispatch", () => {
  const registry = new ManagerPluginRouteRegistry();
  let laterCalled = false;
  const failure = new Error("route failed");
  registry.register("manager:failing", [
    exact("failing.api", "/api/test", () => {
      throw failure;
    })
  ]);
  registry.register("manager:later", [{
    routeId: "later.api",
    match: {
      kind: "dynamic",
      description: "later test route",
      methods: ["GET"],
      test: (_request, actualUrl) => actualUrl.pathname === "/api/test"
    },
    handler: () => {
      laterCalled = true;
      return true;
    }
  }]);

  assert.throws(() => registry.handle(request, url, response), error => error === failure);
  assert.equal(laterCalled, false);
});

test("Manager plugin route registry snapshot exposes sanitized route declarations", () => {
  const registry = new ManagerPluginRouteRegistry();
  registry.register(" manager:first ", [
    exact("first.status", "/api/status", () => false),
    {
      routeId: "first.dynamic",
      match: {
        kind: "dynamic",
        description: "persona document routes",
        methods: ["GET", "POST"],
        test: () => false
      },
      handler: () => false
    }
  ]);

  assert.deepEqual(registry.snapshot(), [{
    instanceId: "manager:first",
    routeCount: 2,
    routes: [
      {
        routeId: "first.status",
        match: { kind: "exact", methods: ["GET"], path: "/api/status" }
      },
      {
        routeId: "first.dynamic",
        match: {
          kind: "dynamic",
          methods: ["GET", "POST"],
          description: "persona document routes"
        }
      }
    ]
  }]);
  assert.equal(JSON.stringify(registry.snapshot()).includes("test"), false);
});


for (const invalidResult of [undefined, null, 23]) {
  test("invalid primitive API result " + String(invalidResult) + " releases its endpoint admission", { timeout: 5_000 }, async t => {
    const registry = new ManagerPluginRouteRegistry(undefined, undefined, { maximumActiveOperationsPerOperation: 1 });
    let invalid = true;
    const registration = registry.registerOperations("primitive-result", [{ contract: fixtureApiContract(),
      handler: () => invalid ? invalidResult as unknown as ApiOperationResult : { status: 200, body: { ok: true, value: 1 } } }]);
    const server = http.createServer((request, response) => registry.handle(request, new URL(request.url!, "http://localhost"), response));
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
      if (registration.activeOperationCount() === 0) await registration.dispose(); });
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const send = () => fetch("http://127.0.0.1:" + address.port + "/api/example/records/one", { method: "POST",
      headers: { "content-type": "application/json" }, body: '{"value":1}' });
    const rejected = await send(); assert.equal(rejected.status, 500); await rejected.arrayBuffer();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(registration.activeOperationCount(), 0, "A primitive cannot leave an unknown stream owner.");
    assert.deepEqual(registry.streamRetirementDiagnostics(), []);
    invalid = false; const healthy = await send(); assert.equal(healthy.status, 200);
    assert.deepEqual(await healthy.json(), { ok: true, value: 1 });
    await registration.dispose();
  });
}

test("default API admission does not reject a 65th valid concurrent request", {timeout:8000}, async t => {
 const registry=new ManagerPluginRouteRegistry(); let arrivals=0,release!:()=>void; const gate=new Promise<void>(resolve=>{release=resolve;});
 const registration=registry.registerOperations("concurrency",[{contract:fixtureApiContract(),handler:async()=>{arrivals++;await gate;return{status:200,body:{ok:true,value:1}};}}]);
 const server=http.createServer((request,response)=>registry.handle(request,new URL(request.url!,"http://localhost"),response));server.listen(0,"127.0.0.1");await once(server,"listening");
 const address=server.address();assert(address&&typeof address!=="string");const pending=Array.from({length:65},()=>fetch("http://127.0.0.1:"+address.port+"/api/example/records/one",{method:"POST",headers:{"content-type":"application/json"},body:'{"value":1}'}).then(async response=>({status:response.status,body:await response.json()})));
 try{const until=Date.now()+3500;while(arrivals<65&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(arrivals,65,"Every valid request reaches the existing owner before its result is released.");release();const results=await Promise.all(pending);assert(results.every(row=>row.status===200));}
 finally{release();await Promise.allSettled(pending);server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));if(registration.activeOperationCount()===0)await registration.dispose();}
});
