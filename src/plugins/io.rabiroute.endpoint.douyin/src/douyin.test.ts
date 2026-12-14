import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDouyinAdapter } from "./douyinAdapter.js";
import { parseDouyinCallback, readDouyinSettings, sendDouyinDm } from "./douyin.js";
import { createDouyinTextSender, douyinTextVariant } from "./douyinVariant.js";

const settings = readDouyinSettings({ douyinClientKey: "fixture-app", douyinOpenId: "enterprise-a",
  douyinCredentialRef: "FIXTURE", douyinWebhookPort: 0 }, {
  RABIROUTE_DOUYIN_FIXTURE_CLIENT_SECRET: "fixture-signing-secret", RABIROUTE_DOUYIN_FIXTURE_ACCESS_TOKEN: "fixture-token"
});
const inbound = {
  event: "receive_msg", client_key: settings.clientKey, from_user_id: "sender-b", to_user_id: settings.openId,
  content: { message_type: "text", text: "Test 企业私信" }
};
const sign = (body: Buffer | string) => createHash("sha1").update(settings.clientSecret).update(body).digest("hex");

function parse(payload: object) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return parseDouyinCallback(bytes, sign(bytes), "msg-fixture-1", settings);
}

test("validates the exact callback bytes and binds the enterprise and app", () => {
  const bytes = Buffer.from(JSON.stringify(inbound));
  assert.deepEqual(parse(inbound), { kind: "text", id: "msg-fixture-1", sender: "sender-b", text: "Test 企业私信" });
  assert.deepEqual(parse({ ...inbound, client_key: "other-app" }), { kind: "reject", status: 403 });
  assert.deepEqual(parse({ ...inbound, to_user_id: "other-account" }), { kind: "reject", status: 403 });
  assert.deepEqual(parse({ ...inbound, from_user_id: settings.openId }), { kind: "ignore" });
  assert.deepEqual(parse({ ...inbound, content: { message_type: "video" } }), { kind: "ignore" });
  assert.deepEqual(parseDouyinCallback(Buffer.concat([bytes, Buffer.from("\n")]), sign(bytes), "msg-fixture-1", settings), {
    kind: "reject", status: 403
  });
  assert.deepEqual(parseDouyinCallback(bytes, sign(bytes), "", settings), { kind: "reject", status: 400 });
  const challenge = Buffer.from(JSON.stringify({ event: "verify_webhook", client_key: settings.clientKey, content: { challenge: 42 } }));
  assert.deepEqual(parseDouyinCallback(challenge, "", "", settings), { kind: "challenge", value: 42 });
  assert.deepEqual(parseDouyinCallback(challenge, "bad-signature", "", settings), { kind: "reject", status: 403 });
});

test("sends the official nested text body with fixed origin and original account", async () => {
  const seen: { method?: string; url?: URL; body?: RequestInit["body"] } = {};
  const sender: typeof fetch = async (url, init) => {
    seen.url = new URL(String(url));
    seen.method = init?.method;
    seen.body = init?.body;
    assert.equal((init?.headers as Record<string, string>)["access-token"], settings.accessToken);
    assert.equal(init?.redirect, "error");
    return Response.json({ data: { error_code: "0", server_msg_id: "server-message-15" } });
  };
  assert.deepEqual(await sendDouyinDm(settings, "douyin:enterprise-a:sender-b", "Reply", sender), {
    platformMessageId: "server-message-15"
  });
  assert.equal(seen.method, "POST");
  assert.equal(seen.url?.origin, "https://open.douyin.com");
  assert.equal(seen.url?.pathname, "/enterprise/im/message/send/");
  assert.equal(seen.url?.searchParams.get("open_id"), "enterprise-a");
  assert.deepEqual(JSON.parse(String(seen.body)), {
    to_user_id: "sender-b", message_type: "text", content: JSON.stringify({ text: "Reply" })
  });
  const neverSend: typeof fetch = async () => { assert.fail("must reject before calling the platform"); };
  await assert.rejects(sendDouyinDm(settings, "douyin:other-account:sender-b", "Reply", neverSend), /not owned/);
  await assert.rejects(sendDouyinDm(settings, "douyin:enterprise-a:enterprise-a", "Reply", neverSend), /not owned/);
});

test("keeps platform failures, confirmed no-ID replies, and uncertain replies distinct", async () => {
  const conversation = "douyin:enterprise-a:sender-b";
  assert.deepEqual(await sendDouyinDm(settings, conversation, "Reply",
    async () => Response.json({ data: { error_code: "0", server_msg_id: "<nil>" } })), {});
  await assert.rejects(sendDouyinDm(settings, conversation, "Reply",
    async () => Response.json({ data: { error_code: 2100005 } })), /Douyin rejected/);
  const uncertain = (error: unknown) => (error as { uncertain?: boolean }).uncertain === true;
  await assert.rejects(sendDouyinDm(settings, conversation, "Reply", async () => { throw new Error("Timeout"); }), uncertain);
  await assert.rejects(sendDouyinDm(settings, conversation, "Reply", async () => Response.json({})), uncertain);
  await assert.rejects(sendDouyinDm(settings, conversation, "Reply",
    async () => Response.json({ data: { error_code: 2100005 } }, { status: 502 })), uncertain);
});

test("reply variant reads the selected route and projects provider acknowledgment", async () => {
  const request = {
    deliveryId: "delivery-1", gatewayId: "gateway-1", routeId: "route-1", sourceDataDirs: [],
    target: { target: "private", conversationId: "douyin:enterprise-a:sender-b" }, data: { text: "Reply" }
  };
  let calls = 0;
  const sender = createDouyinTextSender(
    value => value.routeId === request.routeId ? { douyinOpenId: settings.openId } : undefined,
    async (account, conversation, text) => {
      calls += 1;
      assert.equal(account.openId, settings.openId);
      assert.equal(conversation, request.target.conversationId);
      assert.equal(text, request.data.text);
      return {};
    }
  );
  assert.equal(douyinTextVariant.receiptMode, "ack-only");
  assert.deepEqual(await sender(request), { acknowledged: true, target: {
    targetType: "private", userId: "sender-b", instanceId: settings.openId
  } });
  await assert.rejects(sender({ ...request, routeId: "other" }), /unavailable/);
  assert.equal(calls, 1);
});

test("the real loopback callback validates, deduplicates, forwards, and drains its owner", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rabi-douyin-"));
  const deliveries: Array<{ kind: string; record: object }> = [];
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const adapter = createDouyinAdapter({ dataDir, settings: () => settings, listenerRuntime: () => undefined,
    forward: async (kind, record) => { deliveries.push({ kind, record }); await gate; } });
  const dispose = await adapter.start();
  if (!dispose) throw new Error("Douyin did not return a callback owner.");
  try {
    const readStatus = async () => JSON.parse(await readFile(path.join(dataDir, "gateway-status.json"), "utf8"));
    const url = (await readStatus()).httpCallbacks.douyin.url as string;
    const body = JSON.stringify(inbound);
    const post = async (signature: string) => fetch(url, { method: "POST", body,
      headers: { "x-douyin-signature": signature, "msg-id": "retry-same-id" } });
    assert.equal((await post("invalid")).status, 403);
    assert.equal((await readStatus()).douyin.authenticated, false);
    await Promise.all([post(sign(body)), post(sign(body))]).then(responses =>
      assert.deepEqual(responses.map(response => response.status), [200, 200]));
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0]?.kind, "endpoint_message");
    assert.equal((deliveries[0]?.record as { conversationId: string }).conversationId, "douyin:enterprise-a:sender-b");
    const status = (await readStatus()).douyin;
    assert.equal(status.authenticated, true);
    assert.equal(status.messageCount, 1);
    const retired = Promise.resolve(dispose());
    const drainObserved = await Promise.race([retired.then(() => false), new Promise<boolean>(resolve => setTimeout(() => resolve(true), 15))]);
    assert.equal(drainObserved, true);
    release();
    await retired;
    assert.equal((await readStatus()).douyin.status, "disabled");
  } finally {
    release();
    await dispose();
    await rm(dataDir, { recursive: true, force: true });
  }
});
