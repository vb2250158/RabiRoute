import assert from "node:assert/strict";
import { createCipheriv, createHash } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createGatewayListenerRuntime } from "@rabiroute/host-api/runtime/gatewayListenerRuntime";
import { createWechatOfficialAccountAdapter } from "./adapter.js";
import { createWechatOfficialAccountEgress } from "./egress.js";
import { endpointType, readFlatXml, readMessage, type Credentials } from "./protocol.js";

const appId = "wx" + "a".repeat(16);
const credentials: Credentials = { appId, token: "fixtureToken", aesKey: Buffer.alloc(32, 17), appSecret: "fixtureSecret" };
const timestamp = "1797228000";
const nonce = "fixture";
const callbackPath = "/fixture/wechat";
const messageXml = "<xml><ToUserName><![CDATA[gh_fixture]]></ToUserName>"
  + "<FromUserName><![CDATA[oUser_A]]></FromUserName><MsgType><![CDATA[text]]></MsgType>"
  + `<Content><![CDATA[你好 Rabi <原文>]]></Content><CreateTime>${timestamp}</CreateTime>`
  + "<MsgId>18446744073709551615</MsgId></xml>";

function sign(...fields: string[]) {
  return createHash("sha1").update([credentials.token, timestamp, nonce, ...fields].sort().join("")).digest("hex");
}

function encrypt(xml: string, account = appId) {
  const content = Buffer.from(xml);
  const head = Buffer.alloc(20);
  head.writeUInt32BE(content.length, 16);
  const unpadded = Buffer.concat([head, content, Buffer.from(account)]);
  const pad = 32 - unpadded.length % 32;
  const cipher = createCipheriv("aes-256-cbc", credentials.aesKey, credentials.aesKey.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(Buffer.concat([unpadded, Buffer.alloc(pad, pad)])), cipher.final()]).toString("base64");
}

test("parses text and media without XML entities, duplicate fields or numeric ID conversion", () => {
  assert.deepEqual(readMessage(messageXml), {
    messageId: "18446744073709551615", senderId: "oUser_A", recipientId: "gh_fixture", type: "text",
    text: "你好 Rabi <原文>", time: Number(timestamp)
  });
  const media = messageXml.replace("[CDATA[text]]", "[CDATA[image]]").replace("</xml>", "<MediaId>m_1</MediaId></xml>");
  assert.equal(readMessage(media)?.mediaId, "m_1");
  assert.equal(readMessage(media)?.text, "[图片]");
  assert.equal(readMessage("<xml><MsgType>event</MsgType></xml>"), undefined);
  assert.throws(() => readFlatXml("<!DOCTYPE xml SYSTEM 'file:///private'><xml><A>&x;</A></xml>"));
  assert.throws(() => readFlatXml("<xml><A>x</A><A>y</A></xml>"));
});

async function fixture(t: TestContext, forward: NonNullable<Parameters<typeof createWechatOfficialAccountAdapter>[0]>["forward"]) {
  const dataDir = await fs.mkdtemp(join(tmpdir(), "rabi-wechat-test-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const runtime = createGatewayListenerRuntime({
    identity: { gatewayId: "fixture-route", gatewayGenerationId: "fixture-generation", pid: process.pid },
    publish() {}
  });
  const adapter = createWechatOfficialAccountAdapter({
    settings: () => ({ credentials, port: 0, pathname: callbackPath }),
    dataDir: () => dataDir, now: () => Number(timestamp) * 1000, forward,
    listenerRuntime: () => runtime
  });
  const dispose = await adapter.start();
  assert.ok(dispose);
  t.after(dispose);
  const state = JSON.parse(await fs.readFile(join(dataDir, "gateway-status.json"), "utf8"));
  const callback = state.messageAdapters[endpointType].callbackUrl as string;
  assert.match(callback, /^http:\/\/127\.0\.0\.1:\d+\/fixture\/wechat$/);
  const query = new URLSearchParams({ timestamp, nonce, signature: sign() });
  return { callback, query, dispose };
}

test("real loopback callback verifies, decrypts, routes once and drains on retirement", async t => {
  let forwarded = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.after(release);
  const { callback, query, dispose } = await fixture(t, async (kind, record) => {
    forwarded += 1;
    assert.equal(kind, "endpoint_message");
    assert.equal(record.messageId, "18446744073709551615");
    assert.equal("senderIdentityTrusted" in record && record.senderIdentityTrusted, true);
    assert.equal("conversationId" in record && record.conversationId, `${appId}:oUser_A`);
    await gate;
  });
  const challenge = await fetch(`${callback}?${query}&echostr=42`);
  assert.equal(await challenge.text(), "42");
  const ciphertext = encrypt(messageXml);
  const post = (cipher: string, signature: string) => fetch(`${callback}?${query}&msg_signature=${signature}`, {
    method: "POST", body: `<xml><Encrypt><![CDATA[${cipher}]]></Encrypt></xml>`
  });
  assert.equal((await post(ciphertext, "0".repeat(40))).status, 401);
  const wrongApp = encrypt(messageXml, "wx" + "b".repeat(16));
  assert.equal((await post(wrongApp, sign(wrongApp))).status, 400);
  assert.equal(await (await post(ciphertext, sign(ciphertext))).text(), "success");
  assert.equal(await (await post(ciphertext, sign(ciphertext))).text(), "success");
  assert.equal(forwarded, 1);
  let closed = false;
  const stopping = Promise.resolve(dispose()).then(() => { closed = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  release();
  await stopping;
  assert.equal(closed, true);
});

test("reply uses the route account, coalesces tokens, acknowledges without inventing ID, and avoids resend", async t => {
  const prefix = `RABI_WECHAT_OA_${appId.toUpperCase()}_`;
  for (const [field, value] of Object.entries({
    TOKEN: credentials.token, AES_KEY: credentials.aesKey.toString("base64").slice(0, -1), APP_SECRET: credentials.appSecret
  })) {
    const key = prefix + field;
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  let tokenRequests = 0;
  let sends = 0;
  let timeout = false;
  const egress = createWechatOfficialAccountEgress(async (url, init) => {
    const target = new URL(String(url));
    assert.equal(target.origin, "https://api.weixin.qq.com");
    if (target.pathname === "/cgi-bin/stable_token") {
      tokenRequests += 1;
      assert.equal(JSON.parse(String(init?.body)).appid, appId);
      return Response.json({ access_token: "fixture_token", expires_in: 7200 });
    }
    sends += 1;
    assert.equal(target.pathname, "/cgi-bin/message/custom/send");
    assert.equal(target.searchParams.get("access_token"), "fixture_token");
    assert.deepEqual(JSON.parse(String(init?.body)), { touser: "oUser_A", msgtype: "text", text: { content: "中文回复" } });
    if (timeout) throw new Error("simulated transport failure");
    return Response.json({ errcode: 0, errmsg: "ok" });
  }, input => input.routeId === "fixture-route" ? appId : "");
  t.after(egress.dispose);
  const input = {
    deliveryId: "delivery", gatewayId: "fixture-gateway", routeId: "fixture-route", sourceDataDirs: [],
    target: { target: "private", conversationId: `${appId}:oUser_A` }, data: { text: "中文回复" }
  };
  const [receipt] = await Promise.all([
    egress.sendWechatOfficialAccountTextVariant(input), egress.sendWechatOfficialAccountTextVariant(input)
  ]);
  assert.deepEqual(receipt, { acknowledged: true, target: { targetType: "private", userId: "oUser_A", instanceId: appId } });
  assert.equal(tokenRequests, 1);
  assert.equal(sends, 2);
  await assert.rejects(egress.sendWechatOfficialAccountTextVariant({ ...input, routeId: "other-route" }), /该 Route/);
  timeout = true;
  await assert.rejects(egress.sendWechatOfficialAccountTextVariant(input), /结果待确认/);
  assert.equal(sends, 3);
});
