import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startPersonalSocialBridge } from "./bridge.mjs";

const runtimeToken = "test-runtime-token-01-xxxxxxxx";
const operatorToken = "test-operator-token-02-xxxxxxxx";
const options = { token: runtimeToken, operatorToken, port: 0, databasePath: ":memory:" };
const originalScope = { platform: "douyin-personal", accountId: "my-account", conversationId: "conversation-a" };
const delivery = { ...originalScope, deliveryId: "receipt-a", text: "请核对原会话。" };

function http(bridge, endpoint, { token = runtimeToken, body, method, headers = {} } = {}) {
  return fetch(bridge.origin + endpoint, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { ...(token ? { authorization: "Bearer " + token } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function replyPath(input) {
  const { platform, accountId, conversationId, deliveryId } = input;
  return "/v1/reply?" + new URLSearchParams({ platform, accountId, conversationId, deliveryId });
}

function accountPath(input, cursor = "0") {
  const { platform, accountId } = input;
  return "/v1/inbox?" + new URLSearchParams({ platform, accountId, cursor });
}

test("operator and runtime authority are separate and requests stay on loopback", async t => {
  await assert.rejects(() => startPersonalSocialBridge({ ...options, operatorToken: runtimeToken }), /distinct/);
  const bridge = await startPersonalSocialBridge(options);
  t.after(() => bridge.close());
  assert.match(bridge.origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
  const page = await http(bridge, "/", { token: null });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /个人号私信桥接/);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal((await http(bridge, accountPath(originalScope), { token: null })).status, 401);
  assert.equal((await http(bridge, accountPath(originalScope), { token: operatorToken })).status, 401);
  assert.equal((await http(bridge, "/operator/inbox", { body: {} })).status, 401);
  assert.equal((await http(bridge, "/operator/reply", { body: { ...delivery, decision: "observed" } })).status, 401);
  assert.equal((await http(bridge, accountPath(originalScope), { headers: { origin: "https://foreign.example" } })).status, 403);
  const deniedHost = await new Promise((resolve, reject) => {
    const call = request(bridge.origin + accountPath(originalScope), {
      headers: { Host: "foreign.example", Authorization: "Bearer " + runtimeToken }
    }, response => { response.resume(); resolve(response.statusCode); });
    call.once("error", reject);
    call.end();
  });
  assert.equal(deniedHost, 403);
});

test("explicitly imported messages preserve identity, time, cursor and account isolation", async t => {
  const bridge = await startPersonalSocialBridge(options);
  t.after(() => bridge.close());
  const operator = input => http(bridge, "/operator/inbox", { token: operatorToken, body: input });
  const input = { ...originalScope, senderId: "sender-a", time: 1760000000123, text: "选中的原私信", isSelf: false,
    importKey: "select-a", nativeId: "platform-message-88" };
  const first = await (await operator(input)).json();
  assert.match(first.id, /^manual:/);
  assert.equal(first.imported, true);
  assert.deepEqual(await (await operator(input)).json(), { id: first.id, imported: false });
  assert.deepEqual(await (await operator({ ...input, time: input.time + 1, importKey: "select-a2" })).json(),
    { id: first.id, imported: false });
  assert.equal((await operator({ ...input, text: "Different text" })).status, 409);
  assert.equal((await operator({ ...input, time: 4.2, importKey: "invalid" })).status, 400);

  const other = { ...input, platform: "xiaohongshu-personal", importKey: "select-b", text: "小红书私信" };
  const second = await (await operator(other)).json();
  assert.equal(second.imported, true);
  const page = await (await http(bridge, accountPath(originalScope))).json();
  assert.deepEqual(page, {
    platform: input.platform, accountId: input.accountId, nextCursor: "1",
    events: [{ ...originalScope, id: first.id, senderId: input.senderId, time: input.time, text: input.text, isSelf: false }]
  });
  const next = await (await http(bridge, accountPath(originalScope, page.nextCursor))).json();
  assert.deepEqual(next.events, []);
  assert.equal(next.nextCursor, "1");
  const otherPage = await (await http(bridge, accountPath(other))).json();
  assert.deepEqual(otherPage.events.map(event => event.text), [other.text]);
  const named = { ...input, accountId: "测试账号_01", importKey: "select-named" };
  assert.equal((await operator(named)).status, 200);
  const initial = await (await http(bridge, accountPath(named, ""))).json();
  assert.deepEqual(initial.events.map(event => event.accountId), ["测试账号_01"]);
  assert.equal((await http(bridge, accountPath(originalScope, "-1"))).status, 400);
});

test("an unconfirmed reply never dispatches, no-native-ID remains unknown, and confirmed native receipts survive restart", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rabi-personal-social-test-"));
  const databasePath = path.join(dir, "bridge.sqlite");
  let bridge = await startPersonalSocialBridge({ ...options, databasePath });
  t.after(async () => { await bridge.close(); await rm(dir, { recursive: true, force: true }); });
  const postReply = body => http(bridge, "/v1/reply", { body });
  const confirm = body => http(bridge, "/operator/reply", { token: operatorToken, body });
  const expected = { ...originalScope, deliveryId: delivery.deliveryId };
  const [one, two] = await Promise.all([postReply(delivery), postReply(delivery)]);
  assert.equal(one.status, 202);
  assert.equal(two.status, 202);
  assert.deepEqual(await one.json(), { ...expected, status: "pending" });
  assert.deepEqual(await two.json(), { ...expected, status: "pending" });
  assert.equal((await postReply({ ...delivery, text: "Thought it was another reply" })).status, 409);
  assert.equal((await http(bridge, replyPath({ ...delivery, accountId: "other" }))).status, 404);
  const unknown = await (await confirm({ ...expected, decision: "observed" })).json();
  assert.deepEqual(unknown, { ...expected, status: "unknown", confirmation: "operator-observed" });

  await bridge.close();
  bridge = await startPersonalSocialBridge({ ...options, databasePath });
  assert.deepEqual(await (await http(bridge, replyPath(delivery))).json(), unknown);
  assert.deepEqual(await (await postReply(delivery)).json(), unknown);
  assert.equal((await confirm({ ...expected, decision: "not_sent" })).status, 409);
  const terminal = await (await confirm({ ...expected, decision: "observed", messageId: "native-msg-88" })).json();
  assert.deepEqual(terminal, { ...expected, status: "sent", messageId: "native-msg-88", confirmation: "operator-observed" });
  assert.deepEqual(await (await http(bridge, replyPath(delivery))).json(), terminal);
  assert.equal((await confirm({ ...expected, decision: "observed", messageId: "different-native-msg" })).status, 409);
  const queue = await (await http(bridge, "/operator/replies?platform=douyin-personal&accountId=my-account", { token: operatorToken })).json();
  assert.deepEqual(queue.replies, []);
});

test("an operator can record a verified no-send with no origin-side retries", async t => {
  const bridge = await startPersonalSocialBridge(options);
  t.after(() => bridge.close());
  const { text, ...expected } = delivery;
  assert.equal((await http(bridge, "/v1/reply", { body: delivery })).status, 202);
  const result = await http(bridge, "/operator/reply", {
    token: operatorToken,
    body: { ...expected, decision: "not_sent" }
  });
  assert.deepEqual(await result.json(), { ...expected, status: "failed", outcome: "not_started" });
  const duplicate = await http(bridge, "/v1/reply", { body: delivery });
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { ...expected, status: "failed", outcome: "not_started" });
});
