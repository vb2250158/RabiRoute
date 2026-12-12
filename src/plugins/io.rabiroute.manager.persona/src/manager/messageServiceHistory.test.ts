import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import type { MessageHistorySearchResult } from "../../../../messageHistorySearchIndex.js";
import { createMessageServiceOperations, messageServiceHistorySources } from "./messageServiceHistory.js";

const inScope = { gatewayId: "fixture-route", adapter: "napcat", instanceId: "account-a",
  name: "Fixture account", acceptsLegacyInstance: true };

function row(id: string, gatewayId?: string, instanceId?: string) {
  return { id, time: 1, gatewayId, instanceId, adapter: "napcat", conversationKey: "group-a", text: "fixture" };
}

async function fixture(t: TestContext) {
  const registry = new ManagerPluginRouteRegistry();
  let instance = { ...inScope };
  let removed = false;
  let otherRouteDirectories: string[] = [];
  let nextRead: Promise<void> | undefined;
  let entered: (() => void) | undefined;
  const handle = registry.registerOperations("persona-message-service-fixture", createMessageServiceOperations({
    instances: () => removed ? [] : [{ ...instance }],
    sources: () => messageServiceHistorySources("fixture-directory", otherRouteDirectories, []),
    identity: () => ({ applicationGenerationId: "fixture-generation", managerInstanceId: "fixture-manager" }),
    queryHistory: async (_dir, query) => {
      entered?.();
      await nextRead;
      if (query.page?.conversations) {
        return { page: { conversations: [row("legacy", undefined, undefined)], nextConversationCursor: "source-page-2" } } as unknown as MessageHistorySearchResult;
      }
      return { entries: [row("right", inScope.gatewayId, inScope.instanceId), row("legacy"), row("other", "another-route", inScope.instanceId),
        row("other-account", inScope.gatewayId, "account-b")], page: { nextCursor: "source-page-2" } } as unknown as MessageHistorySearchResult;
    },
  }));
  const server = http.createServer((request, response) => {
    if (!registry.handle(request, new URL(request.url!, "http://fixture"), response)) response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await handle.dispose();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const host = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
  return {
    fetch(view = "messages", cursor?: string) {
      const query = new URLSearchParams({ gatewayId: inScope.gatewayId, adapter: inScope.adapter, instanceId: inScope.instanceId });
      if (view === "messages") query.set("conversationKey", "group-a");
      if (cursor) query.set("cursor", cursor);
      return fetch(host + "/api/message-services/" + view + "?" + query);
    },
    hold() {
      let release!: () => void;
      nextRead = new Promise<void>(resolve => { release = resolve; });
      const enteredRead = new Promise<void>(resolve => { entered = resolve; });
      return { entered: enteredRead, release };
    },
    remove() { removed = true; },
    shareDirectory() { otherRouteDirectories = ["fixture-directory"]; },
    disableLegacyInference() { instance = { ...instance, acceptsLegacyInstance: false }; },
  };
}

test("a path also assigned to a role or another route is never a legacy route owner", () => {
  const routeDir = path.resolve("fixture-directory");
  const roleAlias = path.join("fixture-directory", "..", "fixture-directory");
  assert.deepEqual(messageServiceHistorySources(routeDir, [], [roleAlias]), [{ directory: routeDir, ownsRoute: false }]);
  assert.deepEqual(messageServiceHistorySources(routeDir, [roleAlias], []), [{ directory: routeDir, ownsRoute: false }]);
  assert.deepEqual(messageServiceHistorySources(routeDir, [], ["another-role"]), [
    { directory: routeDir, ownsRoute: true }, { directory: "another-role", ownsRoute: false },
  ]);
});

test("history scopes old rows only to the single owning instance and rejects a cursor after ownership changes", async t => {
  const f = await fixture(t);
  const initial = await f.fetch();
  assert.equal(initial.status, 200, await initial.clone().text());
  const body = (await initial.json()).data;
  assert.deepEqual(body.entries.map((item: { id: string }) => item.id), ["right", "legacy"]);
  const cursor = body.nextCursor;
  assert.ok(cursor);
  f.shareDirectory();
  const crossed = await f.fetch("messages", cursor);
  assert.equal(crossed.status, 409);
  const shared = await f.fetch();
  assert.deepEqual((await shared.json()).data.entries.map((item: { id: string }) => item.id), ["right"]);
});

test("an in-flight read cannot return records after an endpoint is removed or its ownership changes", async t => {
  for (const change of ["remove", "shareDirectory", "disableLegacyInference"] as const) {
    const f = await fixture(t);
    const wait = f.hold();
    const response = f.fetch();
    await wait.entered;
    f[change]();
    wait.release();
    const after = await response;
    assert.equal(after.status, 409, change);
    assert.equal((await after.json()).data, undefined, change);
  }
});
