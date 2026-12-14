import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { ManagerPluginRouteRegistry } from "../../../manager/managerPluginRouteRegistry.ts";
import { createBilibiliOperations, signBilibiliV2 } from "./platform.mjs";

const accountRef = "ACCOUNT_A";
const credential = { clientId: "fixture-id", appSecret: "fixture-secret", accessToken: "fixture-access" };
const env = {
  RABIROUTE_BILIBILI_ACCOUNT_A_CLIENT_ID: credential.clientId,
  RABIROUTE_BILIBILI_ACCOUNT_A_APP_SECRET: credential.appSecret,
  RABIROUTE_BILIBILI_ACCOUNT_A_ACCESS_TOKEN: credential.accessToken
};
const body = {
  category: 8,
  title: "Fixture title",
  summary: "简".repeat(200),
  content: "<script>".padEnd(225, "正"),
  original: true
};

test("Bilibili v2 signs the documented headers and empty GET body in lexical order", () => {
  const headers = signBilibiliV2(credential, { now: 1700000000000, nonce: "fixture-nonce" });
  const signature = createHmac("sha256", credential.appSecret).update([
    "x-bili-accesskeyid:fixture-id", "x-bili-content-md5:d41d8cd98f00b204e9800998ecf8427e",
    "x-bili-signature-method:HMAC-SHA256", "x-bili-signature-nonce:fixture-nonce",
    "x-bili-signature-version:2.0", "x-bili-timestamp:1700000000"
  ].join("\n")).digest("hex");
  assert.equal(headers.authorization, signature);
  assert.equal(headers["access-token"], credential.accessToken);
});

test("the registered HTTP operations read account identity and submit a safe text article", async () => {
  const calls = [];
  const registry = new ManagerPluginRouteRegistry();
  const operations = createBilibiliOperations({ env, async request(url, init) {
    calls.push(url.pathname);
    assert.equal(url.origin, "https://member.bilibili.com");
    assert.equal(init.headers["access-token"], credential.accessToken);
    assert.equal(init.redirect, "error");
    if (url.pathname === "/arcopen/fn/user/account/info") {
      assert.equal(init.method, "GET");
      assert.equal(init.body, undefined);
      return Response.json({ code: 0, request_id: "profile-call", data: {
        openid: "app-openid", name: "Bili account", face: "https://unused.invalid/private"
      } });
    }
    assert.equal(url.pathname, "/arcopen/fn/article/add");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["content-type"], undefined);
    assert.equal(init.headers["x-bili-content-md5"], "d41d8cd98f00b204e9800998ecf8427e");
    assert.equal(init.body.get("title"), body.title);
    assert.equal(init.body.get("category"), "8");
    assert.equal(init.body.get("template_id"), "5");
    assert.equal(init.body.get("original"), "1");
    assert.match(init.body.get("content"), /^<p>&lt;script&gt;/);
    return Response.json({ code: 0, request_id: "submission-fixture", data: { id: 39633826 } });
  } });
  const resource = registry.registerOperations("manager:bilibili", operations);
  const server = http.createServer((request, response) => {
    if (!registry.handle(request, new URL(request.url, "http://127.0.0.1"), response)) response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    const root = "http://127.0.0.1:" + address.port + "/api/bilibili/accounts/" + accountRef;
    const profile = await fetch(root + "/profile");
    assert.deepEqual(await profile.json(), { code: 0, openId: "app-openid", name: "Bili account", requestId: "profile-call" });
    const article = await fetch(root + "/articles", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    assert.equal(article.status, 200);
    assert.deepEqual(await article.json(), { code: 0, articleId: "39633826", requestId: "submission-fixture" });
    const wrong = await fetch(root.replace(accountRef, "OTHER_ACCOUNT") + "/profile");
    assert.equal(wrong.status, 409);
    assert.equal(calls.length, 2);
  } finally {
    server.close();
    await resource.dispose();
  }
});

test("an uncertain article result never retries or fabricates an article ID", async () => {
  let attempts = 0;
  const operations = createBilibiliOperations({ env, async request() {
    attempts += 1;
    if (attempts === 1) throw new Error("connection interrupted");
    if (attempts === 2) return Response.json({ code: 0, request_id: "accepted-without-id", data: {} });
    return Response.json({ code: 129004, request_id: "rejected" });
  } });
  const submit = operations.find(entry => entry.contract.operationId === "manager.bilibili.article.submit").handler;
  const input = { path: { accountRef }, query: {}, body };
  for (let expected = 1; expected <= 2; expected += 1) {
    const response = await submit(input);
    assert.equal(attempts, expected);
    assert.equal(response.status, 502);
    assert.equal(response.mutationOutcome, "unknown");
    assert.equal(response.body.uncertain, true);
    assert.equal(response.body.articleId, undefined);
  }
  const rejected = await submit(input);
  assert.equal(rejected.status, 422);
  assert.equal(rejected.mutationOutcome, "not_committed");
  assert.equal(rejected.body.platformCode, "129004");
  assert.equal(attempts, 3);
});
