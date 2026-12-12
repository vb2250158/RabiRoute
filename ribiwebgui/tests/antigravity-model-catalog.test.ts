import assert from "node:assert/strict";
import test from "node:test";
import { cachedAntigravityCliProvider, readAntigravityCliProvider } from "../src/antigravityCliModelService";
import { readPersistentPreview, writePersistentPreview } from "../src/readPreviewCache";

test("reads stale models immediately, joins the refresh once, and retains legacy refresh support", async t => {
  const provider = { id: "antigravityCli", label: "Antigravity CLI", installUrl: "", installed: true, ready: true,
    models: [{ id: "one", label: "One" }] };
  const updated = { ...provider, models: [{ id: "two", label: "Two" }] };
  const browser = Object.getOwnPropertyDescriptor(globalThis, "window");
  const storage = () => {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    };
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage(), sessionStorage: storage() } });
  t.after(() => {
    if (browser) Object.defineProperty(globalThis, "window", browser);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const key = ["antigravity-cli-models"];
  writePersistentPreview(key, provider);
  const requests: string[] = [];
  const pending = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    switch (requests.length) {
      case 1: return Response.json({ ...provider, catalogState: "refreshing" });
      case 2: return pending.promise;
      case 3: return Response.json({ field: "query", operationId: "agent.adapters.antigravityCli.models.list" }, { status: 400 });
      case 5: return Response.json({ ...provider, catalogState: "refreshing", models: [] });
      case 6: return new Response(null, { status: 503 });
      case 7: return new Response(null, { status: 403 });
      case 8: return Response.json({ ...provider, models: [] });
      default: return Response.json(provider);
    }
  });
  assert.deepEqual(cachedAntigravityCliProvider(), provider);
  assert.equal((await readAntigravityCliProvider("latest"))?.catalogState, "refreshing");
  const first = readAntigravityCliProvider("wait");
  assert.equal(readAntigravityCliProvider("wait"), first);
  pending.resolve(Response.json(updated));
  assert.deepEqual(await first, updated);
  Object.assign(window, { sessionStorage: storage() });
  assert.deepEqual(readPersistentPreview(key), updated);
  assert.deepEqual(await readAntigravityCliProvider("refresh"), provider);
  const refreshing = await readAntigravityCliProvider("latest");
  assert.equal(refreshing?.catalogState, "refreshing");
  assert.deepEqual(refreshing?.models, provider.models);
  await assert.rejects(readAntigravityCliProvider("wait"), /HTTP 503/);
  assert.deepEqual(cachedAntigravityCliProvider(), provider);
  assert.deepEqual(readPersistentPreview(key), provider);
  writePersistentPreview(["another-catalog"], updated);
  assert.equal(await readAntigravityCliProvider("latest"), undefined);
  assert.equal(cachedAntigravityCliProvider(), undefined);
  assert.equal(readPersistentPreview(key), undefined);
  assert.deepEqual(readPersistentPreview(["another-catalog"]), updated);
  const empty = { ...provider, models: [] };
  assert.deepEqual(await readAntigravityCliProvider("latest"), empty);
  assert.deepEqual(readPersistentPreview(key), empty);
  const path = "/api/agent-adapters/antigravityCli/models";
  assert.deepEqual(requests, [path, `${path}?refresh=pending`, `${path}?refresh=1`, path, path, `${path}?refresh=pending`, path, path]);
});
