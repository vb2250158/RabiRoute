import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ManagerPluginRouteRegistry } from "../manager/managerPluginRouteRegistry.js";
import type { MessageAccountState } from "../shared/messageAccountState.js";
import type { MessageHistorySearchResult } from "../messageHistorySearchIndex.js";
import { createMessageServiceOperations, messageServiceHistorySources } from "./messageServiceHistory.js";

const inScope = { gatewayId: "fixture-route", adapter: "napcat", instanceId: "account-a",
  name: "Fixture account", acceptsLegacyInstance: true };

function row(id: string, gatewayId?: string, instanceId?: string) {
  return { id, time: 1, gatewayId, instanceId, adapter: "napcat", conversationKey: "group-a", text: "fixture" };
}

async function fixture(t: TestContext, namespace: "message-accounts" | "message-services" = "message-services",
  accountStates?: () => MessageAccountState[]) {
  const registry = new ManagerPluginRouteRegistry();
  let instance = { ...inScope };
  let removed = false;
  let denied = false;
  let conflict = false;
  let otherRouteDirectories: string[] = [];
  let nextRead: Promise<void> | undefined;
  let entered: (() => void) | undefined;
  const handle = registry.registerOperations("persona-message-service-fixture", createMessageServiceOperations({
    accountStates,
    instances: () => removed ? [] : conflict ? [{ ...instance }, { ...instance }] : [{ ...instance }],
    sources: () => messageServiceHistorySources("fixture-directory", otherRouteDirectories, []),
    identity: () => ({ applicationGenerationId: "fixture-generation", managerInstanceId: "fixture-manager" }),
    queryHistory: async (_dir, query) => {
      entered?.();
      await nextRead;
      if (denied) throw Object.assign(new Error('fixture'), { statusCode: 403 });
      if (query.page?.conversations) {
        return { page: { conversations: [row("legacy", undefined, undefined)], nextConversationCursor: "source-page-2" } } as unknown as MessageHistorySearchResult;
      }
      return { entries: [row("right", inScope.gatewayId, inScope.instanceId), row("legacy"), row("other", "another-route", inScope.instanceId),
        row("other-account", inScope.gatewayId, "account-b")], page: { nextCursor: "source-page-2" } } as unknown as MessageHistorySearchResult;
    },
  }, namespace));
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
    host,
    fetch(view = "messages", cursor?: string) {
      const query = new URLSearchParams({ gatewayId: inScope.gatewayId, adapter: inScope.adapter, instanceId: inScope.instanceId });
      if (view === "messages") query.set("conversationKey", "group-a");
      if (cursor) query.set("cursor", cursor);
      return fetch(host + "/api/" + namespace + "/" + view + "?" + query);
    },
    hold() {
      let release!: () => void;
      nextRead = new Promise<void>(resolve => { release = resolve; });
      const enteredRead = new Promise<void>(resolve => { entered = resolve; });
      return { entered: enteredRead, release };
    },
    remove() { removed = true; },
    deny() { denied = true; },
    duplicate() { conflict = true; },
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

test("the account endpoint works without a role owner and retires only its own contract", async t => {
  const registry = new ManagerPluginRouteRegistry();
  const source = {
    instances: () => [{ ...inScope }], sources: () => [],
    identity: () => ({ applicationGenerationId: "app", managerInstanceId: "manager" }),
    queryHistory: async () => []
  };
  const old = registry.registerOperations("role-owner", createMessageServiceOperations(source));
  const control = registry.registerOperations("message-owner", createMessageServiceOperations(source, "message-accounts"));
  t.after(async () => { await control.dispose(); await old.dispose(); });
  const names = () => registry.catalogSnapshot().operations.map(row => row.contract.operationId).sort();
  const accountNames = ["conversations", "instances", "messages"].map(name => "manager.message-accounts." + name + ".read");
  assert.equal(names().length, 6);
  await old.dispose();
  assert.deepEqual(names(), accountNames);
  const again = registry.registerOperations("role-owner", createMessageServiceOperations(source));
  try {
    await control.dispose();
    assert.deepEqual(names(), accountNames.map(name => name.replace("message-accounts", "message-services")));
  } finally { await again.dispose(); }
});

test("standalone accounts read only one exact instance and cannot substitute the legacy API", async t => {
  const f = await fixture(t, "message-accounts");
  const instances = await fetch(f.host + "/api/message-accounts/instances");
  assert.equal(instances.status, 200);
  assert.deepEqual((await instances.json()).data, { instances: [inScope] });
  const legacy = await fetch(f.host + "/api/message-services/instances");
  assert.equal(legacy.status, 404);
  const response = await f.fetch();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.data.entries.map((row: { id: string }) => row.id).sort(), ["legacy", "right"]);
  const multiple = await fetch(f.host + "/api/message-accounts/messages?gatewayId=fixture-route&adapter=napcat&instanceId=account-a&instanceId=account-b&conversationKey=group-a");
  assert.equal(multiple.status, 400);
  const read = f.hold();
  const request = f.fetch();
  await read.entered;
  f.remove();
  read.release();
  const withdrawn = await request;
  assert.equal(withdrawn.status, 409);
  assert.equal((await withdrawn.json()).data, undefined);
});

test("the current account cannot be selected by a duplicate identity or a rejected history source", async t => {
  const f = await fixture(t, "message-accounts");
  f.deny();
  const revoked = await f.fetch();
  assert.equal(revoked.status, 403);
  assert.equal((await revoked.json()).data, undefined);
  f.duplicate();
  const ambiguous = await f.fetch();
  assert.equal(ambiguous.status, 404);
  assert.equal((await ambiguous.json()).data, undefined);
});

test("both directory owners publish optional account states without changing the conversation identity", async t => {
  for (const owner of ["message-services", "message-accounts"] as const) {
    let loggedIn = false;
    let observations = 0;
    const f = await fixture(t, owner, () => {
      observations++;
      return [{ gatewayId: inScope.gatewayId, adapter: inScope.adapter,
        instanceId: inScope.instanceId, enabled: true, loggedIn }];
    });
    const read = f.hold();
    const request = f.fetch();
    await read.entered;
    try {
      for (const state of [false, true]) {
        loggedIn = state;
        const page = await fetch(f.host + "/api/" + owner + "/instances");
        assert.equal(page.status, 200);
        assert.match(page.headers.get("cache-control") || "", /no-store/);
        const body = await page.json();
        assert.deepEqual(body.data.instances, [inScope]);
        assert.equal(body.data.accountStates[0].loggedIn, state);
      }
    } finally { read.release(); }
    const response = await request;
    assert.equal(response.status, 200);
    assert.equal(observations, 2);
  }
});
