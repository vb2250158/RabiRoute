import assert from "node:assert/strict";
import test from "node:test";
import type http from "node:http";
import { createApiCatalogSnapshot, type ApiCatalogSnapshot } from "../../../../manager/apiOperationCatalog.js";
import { fixtureApiContract } from "../../../../manager/apiOperationContractFixtures.js";
import { preparedApiJson } from "../../../../manager/apiPreparedJson.js";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import { PluginSynchronousExecutionTimeoutError } from "../../../../plugin-kernel/synchronousExecution.js";
import { createApiDiscoveryOperations, projectApiHelp } from "./apiDiscoveryRoutes.js";

function sample(revision = 1, prefix = "one") {
  const items = Array.from({ length: 12 }, (_, i) => ({
    contract: fixtureApiContract({ operationId: `fixture.${prefix}.${i}`, method: "GET", pathTemplate: `/api/fixture/${prefix}/${i}` }),
    contractDigest: `sha256:${"a".repeat(64)}`, owner: { instanceId: "fixture" }
  }));
  return createApiCatalogSnapshot({ managerInstanceId: "test", applicationGenerationId: "test", pluginGenerationId: "test" }, revision, items, []);
}

function reader(snapshot: () => ApiCatalogSnapshot) {
  const registry = new ManagerPluginRouteRegistry();
  registry.catalogSnapshot = snapshot;
  const help = createApiDiscoveryOperations(registry).find(item => item.contract.operationId === "manager.api.help")!;
  return async (query: Record<string, string> = {}, signal?: AbortSignal, match?: string) => {
    const url = new URL("http://localhost/api/agent/help");
    url.search = new URLSearchParams(query).toString();
    return help.handler({ request: { headers: match ? { "if-none-match": match } : {} } as http.IncomingMessage,
      response: {} as http.ServerResponse, url, path: {}, query, body: undefined, signal });
  };
}

test("full help reuses a prepared body only for the same owned snapshot and preserves request filters", async () => {
  let active = sample();
  const read = reader(() => active);
  const first = await read();
  assert.equal(first.status, 200);
  assert.ok(first.body && Object.isFrozen(first.body));
  assert.equal(preparedApiJson(first.body), JSON.stringify(first.body));
  assert.ok((await read()).body === first.body);
  assert.equal((await read({}, undefined, first.headers!.etag)).status, 304);
  await assert.rejects(read({}, AbortSignal.abort()), { name: "AbortError" });
  const filtered = await read({ operationId: "fixture.one.1" });
  const only = JSON.parse(preparedApiJson(filtered.body)!);
  assert.deepEqual(only.data.operations.map((entry: { id: string }) => entry.id), ["fixture.one.1"]);
  const page = JSON.parse(preparedApiJson((await read({ limit: "2" })).body)!);
  assert.equal(page.data.count, 2);
  assert.equal(page.data.total, 12);
  assert.ok(page.data.nextCursor);
  await assert.rejects(read({ cursor: "invalid" }), { code: "API_CATALOG_CURSOR_INVALID" });
  assert.ok((await read()).body === first.body);
  active = sample(1, "two");
  const next = await read({}, undefined, first.headers!.etag);
  assert.equal(next.status, 200);
  assert.ok(next.body !== first.body);
  assert.deepEqual(JSON.parse(preparedApiJson(next.body)!).data.operations, JSON.parse(JSON.stringify(active.operations.map(projectApiHelp))));
  await assert.rejects(read({ cursor: page.data.nextCursor }), { code: "API_CATALOG_SNAPSHOT_CHANGED" });
  const coverage = { ...active.coverage };
  active = Object.freeze({ ...active, coverage });
  const external = await read();
  assert.equal(Object.isFrozen(coverage), false);
  assert.ok((await read()).body !== external.body);
});

test("interrupted immutable projections retain only complete entries and never resume cancellation or foreign failures", async t => {
  let active = sample();
  const read = reader(() => active);
  const timeout = new PluginSynchronousExecutionTimeoutError("project API operation help batch", 100, new Error("fixture"));
  // Inject the interruption at the entry boundary without stalling the test machine.
  const interrupted = (index: number, error: Error = timeout) => {
    const signal = new AbortController().signal;
    let checks = 0;
    t.mock.method(signal, "throwIfAborted", () => { if (++checks === index) throw error; });
    return signal;
  };
  const recovered = await read({}, interrupted(3));
  assert.deepEqual(JSON.parse(preparedApiJson(recovered.body)!).data.operations, JSON.parse(JSON.stringify(active.operations.map(projectApiHelp))));
  active = sample(2);
  const other = new Error("projection failed");
  await assert.rejects(read({}, interrupted(3, other)), error => error === other);
  await assert.rejects(read({}, interrupted(2)), error => error === timeout);
  const controller = new AbortController();
  let count = 0;
  const cancelled = new Error("cancelled");
  t.mock.method(controller.signal, "throwIfAborted", () => {
    if (++count === 3) { controller.abort(cancelled); throw timeout; }
    if (controller.signal.aborted) throw controller.signal.reason;
  });
  await assert.rejects(read({}, controller.signal), error => error === cancelled);
  active = Object.freeze({ ...active });
  await assert.rejects(read({}, interrupted(3)), error => error === timeout);
});
