import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { ManagerPluginRouteRegistry } from "../../../manager/managerPluginRouteRegistry.ts";
import { createDouyinSocialOperations } from "../socialOperations.mjs";

const videoId = "@video+a/b==";
const commentId = "@comment+c/d==";
const base = "/api/douyin/routes/gateway-a";
const account = { openId: "enterprise-a", accessToken: "fixture-only" };

test("Douyin metrics and comments use the selected OAuth account via registered HTTP operations", async () => {
  const selections = [];
  const calls = [];
  const routes = new ManagerPluginRouteRegistry();
  const definitions = createDouyinSocialOperations({
    readAccount(selection) {
      selections.push(selection);
      return selection.gatewayId === "gateway-a" && ["gateway-a", "role-a"].includes(selection.routeId) ? account : undefined;
    },
    async request(url, init) {
      assert.equal(url.origin, "https://open.douyin.com");
      assert.equal(url.searchParams.get("open_id"), account.openId);
      assert.equal(init.headers["access-token"], account.accessToken);
      assert.equal(init.redirect, "error");
      calls.push({ method: init.method, uri: url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (url.pathname === "/video/data/") {
        return Response.json({ data: { error_code: 0, list: [
          { item_id: videoId, title: "Example", statistics: { play_count: 20 } }, { item_id: "unrequested" }
        ] } });
      }
      if (url.pathname === "/video/comment/list/") {
        return Response.json({ data: { error_code: "0", cursor: "9223372036854775000", has_more: true, list: [
          { comment_id: commentId, content: "Text", comment_user_id: "private-reference", digg_count: 4 }
        ] } });
      }
      return Response.json({ data: { error_code: 0, comment_id: "@new+" } });
    }
  });
  const registration = routes.registerOperations("endpoint:douyin", definitions);
  const server = http.createServer((request, response) => {
    if (!routes.handle(request, new URL(request.url ?? "/", "http://127.0.0.1"), response)) response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  try {
    const requestJson = async (suffix, body) => {
      const response = await fetch(origin + base + suffix, body ? {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
      } : {});
      return { status: response.status, json: await response.json() };
    };
    assert.deepEqual(await requestJson("/video-metrics?routeId=role-a", { itemIds: [videoId] }), {
      status: 200, json: { code: 0, videos: [{ itemId: videoId, title: "Example", counts: { plays: 20 } }] }
    });
    const page = new URLSearchParams({ itemId: videoId, cursor: "3", count: "15" });
    assert.deepEqual(await requestJson("/video-comments?" + page), {
      status: 200, json: { code: 0, itemId: videoId, hasMore: true, nextCursor: "9223372036854775000",
        comments: [{ commentId, content: "Text", likes: 4 }] }
    });
    assert.deepEqual(await requestJson("/video-comments/reply", { itemId: videoId, commentId, text: "Reply" }), {
      status: 200, json: { code: 0, replyCommentId: "@new+" }
    });
    assert.equal((await requestJson("/video-metrics?routeId=wrong", { itemIds: [videoId] })).status, 404);
    assert.equal((await requestJson("/video-comments/reply", { itemId: videoId, text: "Reply" })).status, 400);
    assert.deepEqual(calls.map(call => [call.uri.pathname, call.method]), [
      ["/video/data/", "POST"], ["/video/comment/list/", "GET"], ["/video/comment/reply/", "POST"]
    ]);
    assert.deepEqual(calls[0]?.body, { item_ids: [videoId] });
    assert.equal(calls[1]?.uri.searchParams.get("item_id"), videoId);
    assert.match(calls[1]?.uri.search ?? "", /%2B.*%2F.*%3D/);
    assert.equal(calls[1]?.uri.searchParams.get("cursor"), "3");
    assert.deepEqual(calls[2]?.body, { item_id: videoId, comment_id: commentId, content: "Reply" });
    assert.deepEqual(selections[0], { gatewayId: "gateway-a", routeId: "role-a" });
  } finally {
    server.close();
    await registration.dispose();
  }
});

test("comment reply reports unknown delivery without a retry or a fabricated receipt", async () => {
  let callCount = 0;
  const operations = createDouyinSocialOperations({
    readAccount: () => account,
    async request() {
      callCount += 1;
      if (callCount === 1) throw new Error("connection dropped");
      if (callCount === 2) return Response.json({ data: { error_code: 0 } });
      return Response.json({ data: { error_code: 2100005 } });
    }
  });
  const operation = operations.find(item => item.contract.operationId.endsWith(".reply"));
  assert.ok(operation);
  const input = { path: { gatewayId: "gateway-a" }, query: {}, body: { itemId: videoId, commentId, text: "Reply" } };
  for (const expected of [1, 2]) {
    const outcome = await operation.handler(input);
    assert.equal(outcome.status, 502);
    assert.equal(outcome.body.uncertain, true);
    assert.equal(outcome.mutationOutcome, "unknown");
    assert.equal(callCount, expected);
  }
  const rejected = await operation.handler(input);
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.platformCode, "2100005");
  assert.equal(rejected.mutationOutcome, "not_committed");
  assert.equal(callCount, 3);
});
