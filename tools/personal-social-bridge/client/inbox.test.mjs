import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createInboxBridge } from "./inbox.mjs";

const scope = { platform: "douyin-personal", accountId: "fixture-account" };
const tokenEnv = "RABIROUTE_PERSONAL_SOCIAL_FIXTURE_TOKEN";
const secret = "fixture-env-credential";
const event = { id: "native-101", conversationId: "private-900", senderId: "another-user",
  text: "测试私信", time: 1_790_000_000_001, isSelf: false };

function respond(response, status, data) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(data));
}

async function fixture(t, handler) {
  const root = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(root, "rabi-personal-inbox-test-"));
  const errors = [];
  const server = http.createServer((request, response) => {
    Promise.resolve().then(() => {
      assert.equal(request.headers.authorization, `Bearer ${secret}`);
      return handler(request, response, new URL(request.url, "http://127.0.0.1"));
    }).catch(error => {
      errors.push(error);
      respond(response, 500, {});
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const config = { ...scope, baseUrl, tokenEnv, env: { [tokenEnv]: secret }, stateFile: path.join(directory, "state.json") };
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    if (path.dirname(directory) === root && path.basename(directory).startsWith("rabi-personal-inbox-test-")) {
      await fs.rm(directory, { recursive: true, force: true });
    }
    assert.deepEqual(errors, []);
  });
  return config;
}

test("native loopback transport persists cursor, skips own messages and deduplicates across instances", async t => {
  const cursors = [];
  const config = await fixture(t, (request, response, url) => {
    assert.equal(request.method, "GET");
    assert.equal(url.pathname, "/v1/inbox");
    assert.equal(url.searchParams.get("platform"), scope.platform);
    assert.equal(url.searchParams.get("accountId"), scope.accountId);
    const cursor = url.searchParams.get("cursor");
    cursors.push(cursor);
    if (cursor === "") return respond(response, 200, { ...scope, nextCursor: "1", events: [event,
      { ...event, id: "own-ack", senderId: scope.accountId, text: "own message" },
      { ...event, id: "own-flag", isSelf: true, text: "outgoing echo" }] });
    return respond(response, 200, { ...scope, nextCursor: "2", events: [event, { ...event, id: "native-102", text: "第二条" }] });
  });
  const routed = [];
  const onEvent = async item => { routed.push(item); };
  assert.deepEqual(await createInboxBridge(config).poll({ onEvent }), { received: 1, cursor: "1" });
  assert.deepEqual(await createInboxBridge(config).poll({ onEvent }), { received: 1, cursor: "2" });
  assert.deepEqual(cursors, ["", "1"]);
  assert.deepEqual(routed.map(item => [item.id, item.platform, item.accountId]), [
    ["native-101", scope.platform, scope.accountId], ["native-102", scope.platform, scope.accountId]
  ]);
  const raw = await fs.readFile(config.stateFile, "utf8");
  assert.equal(JSON.parse(raw).cursor, "2");
  assert.equal(raw.includes(secret), false);
  assert.equal(raw.includes(event.text), false);
});

test("unknown inbound attempt is not redelivered across restart without original settlement", async t => {
  const config = await fixture(t, (_request, response) => respond(response, 200, { ...scope, nextCursor: "1", events: [event] }));
  const first = createInboxBridge(config);
  await assert.rejects(first.poll({ onEvent: async () => { throw new Error("callback disconnected"); } }), /could not confirm/);
  const second = createInboxBridge(config);
  let retries = 0;
  const onEvent = async () => { retries++; };
  await assert.rejects(second.poll({ onEvent }), /original settlement evidence/);
  assert.equal(retries, 0);
  assert.equal((JSON.parse(await fs.readFile(config.stateFile, "utf8"))).cursor, "");
  assert.equal(await second.settleEvent({ eventId: event.id, outcome: "accepted" }), true);
  assert.deepEqual(await second.poll({ onEvent }), { received: 0, cursor: "1" });
  assert.equal(retries, 0);
});

test("an explicitly unstarted inbound event may be retried on the same cursor", async t => {
  const config = await fixture(t, (_request, response) => respond(response, 200, { ...scope, nextCursor: "1", events: [event] }));
  const bridge = createInboxBridge(config);
  await assert.rejects(bridge.poll({ onEvent: async () => ({ outcome: "not_started" }) }), /could not confirm/);
  assert.deepEqual(await bridge.poll({ onEvent: async () => {} }), { received: 1, cursor: "1" });
});

test("pending reply is persisted before write and read-only settlement supplies its native message ID", async t => {
  let posted = 0;
  let queried = 0;
  let receivePost;
  let releasePost;
  const postReceived = new Promise(resolve => { receivePost = resolve; });
  const postReady = new Promise(resolve => { releasePost = resolve; });
  const delivery = { conversationId: event.conversationId, deliveryId: "fixed-delivery", text: "授权回复" };
  const config = await fixture(t, async (request, response, url) => {
    if (url.pathname === "/v1/inbox") return respond(response, 200, { ...scope, nextCursor: "1", events: [event] });
    assert.equal(url.pathname, "/v1/reply");
    const identity = { ...scope, conversationId: event.conversationId, deliveryId: delivery.deliveryId };
    if (request.method === "POST") {
      posted++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString("utf8")), { ...scope, ...delivery });
      receivePost();
      await postReady;
      return respond(response, 202, { ...identity, status: "pending" });
    }
    queried++;
    for (const [key, value] of Object.entries(identity)) assert.equal(url.searchParams.get(key), value);
    return respond(response, 200, { ...identity, status: "sent", messageId: "native-reply-1" });
  });
  const bridge = createInboxBridge(config);
  assert.equal((await bridge.reply(delivery)).status, "failed");
  await bridge.poll({ onEvent: async () => {} });
  const inFlight = bridge.reply(delivery);
  await postReceived;
  const restarted = createInboxBridge(config);
  try {
    assert.equal((await restarted.reply(delivery)).status, "unknown");
    assert.equal((await restarted.reply({ ...delivery, text: "changed payload" })).status, "failed");
    assert.equal(posted, 1);
  } finally { releasePost(); }
  assert.equal((await inFlight).status, "unknown");
  assert.equal((await restarted.reply(delivery)).status, "unknown");
  assert.deepEqual(await restarted.readReply({ deliveryId: delivery.deliveryId }), { status: "sent", messageId: "native-reply-1" });
  assert.deepEqual(await bridge.reply(delivery), { status: "sent", messageId: "native-reply-1" });
  assert.equal(posted, 1);
  assert.equal(queried, 1);
  assert.equal((await fs.readFile(config.stateFile, "utf8")).includes(delivery.text), false);
});

test("rejects foreign endpoints, config credential names, redirects, and mismatched account pages", async t => {
  let wouldFollow = 0;
  const config = await fixture(t, (_request, response, url) => {
    if (url.pathname === "/untrusted") { wouldFollow++; respond(response, 200, {}); return; }
    response.writeHead(302, { location: "/untrusted" });
    response.end();
  });
  for (const baseUrl of ["http://localhost:2345", "http://127.0.0.1.evil.example", "https://127.0.0.1:2000", "http://127.0.0.1:2000/leak"]) {
    assert.throws(() => createInboxBridge({ ...config, baseUrl }), /literal loopback/);
  }
  assert.throws(() => createInboxBridge({ ...config, tokenEnv: "PATH" }), /configuration is invalid/);
  await assert.rejects(createInboxBridge(config).poll({ onEvent: async () => {} }), /redirected/);
  assert.equal(wouldFollow, 0);
  const fetcher = async () => Response.json({ ...scope, accountId: "foreign", nextCursor: "1", events: [event] });
  await assert.rejects(createInboxBridge({ ...config, fetcher }).poll({ onEvent: async () => assert.fail() }), /invalid inbox page/);
});

test("a native-ID-free operator confirmation stays unknown and a valid receipt cannot cross conversations", async t => {
  const delivery = { conversationId: event.conversationId, deliveryId: "human-confirmed", text: "回复" };
  let requests = 0;
  const config = await fixture(t, (request, response, url) => {
    if (url.pathname === "/v1/inbox") return respond(response, 200, { ...scope, nextCursor: "1", events: [event] });
    if (request.method === "POST") {
      requests++;
      return respond(response, 200, { ...scope, conversationId: delivery.conversationId,
        deliveryId: delivery.deliveryId, status: "sent", confirmation: "operator-observed" });
    }
    return respond(response, 200, { ...scope, conversationId: "wrong-conversation", deliveryId: delivery.deliveryId,
      status: "sent", messageId: "not-ours" });
  });
  const bridge = createInboxBridge(config);
  await bridge.poll({ onEvent: async () => {} });
  const pending = await bridge.reply(delivery);
  assert.equal(pending.status, "unknown");
  assert.equal(pending.confirmation, "operator-observed");
  assert.equal((await bridge.readReply({ deliveryId: delivery.deliveryId })).status, "unknown");
  assert.equal((await bridge.reply(delivery)).status, "unknown");
  assert.equal(requests, 1);
});
