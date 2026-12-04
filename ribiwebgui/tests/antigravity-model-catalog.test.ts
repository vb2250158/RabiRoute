import assert from "node:assert/strict";
import test from "node:test";
import { readAntigravityCliProvider } from "../src/antigravityCliModelService";

test("reads stale models immediately, joins the refresh once, and retains legacy refresh support", async t => {
  const provider = { id: "antigravityCli", label: "Antigravity CLI", installUrl: "", installed: true, ready: true,
    models: [{ id: "one", label: "One" }] };
  const updated = { ...provider, models: [{ id: "two", label: "Two" }] };
  const requests: string[] = [];
  const pending = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    switch (requests.length) {
      case 1: return Response.json({ ...provider, catalogState: "refreshing" });
      case 2: return pending.promise;
      case 3: return Response.json({ field: "query", operationId: "agent.adapters.antigravityCli.models.list" }, { status: 400 });
      default: return Response.json(provider);
    }
  });
  assert.equal((await readAntigravityCliProvider())?.catalogState, "refreshing");
  const first = readAntigravityCliProvider("wait");
  assert.equal(readAntigravityCliProvider("wait"), first);
  pending.resolve(Response.json(updated));
  assert.deepEqual(await first, updated);
  assert.deepEqual(await readAntigravityCliProvider("refresh"), provider);
  const path = "/api/agent-adapters/antigravityCli/models";
  assert.deepEqual(requests, [path, `${path}?refresh=pending`, `${path}?refresh=1`, path]);
});
