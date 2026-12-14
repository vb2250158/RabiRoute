import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { parsePageMessages, sendPageText, verifyPageIdentity, verifySignature } from "./protocol.js";

test("Meta signatures cover the exact request bytes and require an app secret", () => {
  const body = Buffer.from('{"text":"星海"}');
  const signature = "sha256=" + createHmac("sha256", "secret").update(body).digest("hex");
  assert.equal(verifySignature(body, signature, "secret"), true);
  assert.equal(verifySignature(Buffer.concat([body, Buffer.from(" ")]), signature, "secret"), false);
  assert.equal(verifySignature(body, signature, ""), false);
  assert.equal(verifySignature(body, undefined, "secret"), false);
});

test("a mixed Page callback yields only scoped incoming messages and retains native identifiers", () => {
  const event = { sender: { id: "11" }, recipient: { id: "22" }, timestamp: 1770000000123 };
  const payload = { object: "page", entry: [
    { id: "33", messaging: [{ ...event, message: { mid: "foreign-entry", text: "wrong" } }] },
    { id: "22", messaging: [
      { ...event, message: { mid: "echo", is_echo: true, text: "echo" } },
      { ...event, sender: { id: "22" }, message: { mid: "self", text: "self" } },
      { ...event, recipient: { id: "33" }, message: { mid: "wrong-recipient", text: "wrong recipient" } },
      { ...event, read: { watermark: 1770000000123 } },
      { ...event, message: { mid: "mid.1", text: "你好", reply_to: { mid: "parent" } } },
      { ...event, message: { mid: "mid.2", attachments: [{ type: "image" }] } }
    ] }
  ] };
  assert.deepEqual(parsePageMessages(payload, "22"), [
    { id: "mid.1", senderId: "11", text: "你好", time: 1770000000, kind: "text", replyTo: "parent" },
    { id: "mid.2", senderId: "11", text: "[附件]", time: 1770000000, kind: "attachment" }
  ]);
  assert.deepEqual(parsePageMessages({ ...payload, object: "instagram" }, "22"), []);
});

test("Page identity mismatches prevent credential adoption", async () => {
  const fetch = async () => Response.json({ id: "33", name: "Another Page" });
  await assert.rejects(verifyPageIdentity("fake-token", "22", { fetch }), /不一致/);
  assert.equal(await verifyPageIdentity("fake-token", "33", { fetch }), "Another Page");
});

test("reply uses the exact Page and PSID, requires an original receipt and does not retry", async () => {
  const credential = { pageId: "22", accessToken: "fake-token" };
  let calls = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls++;
    assert.equal(String(input), "https://graph.facebook.com/v27.0/22/messages");
    assert.equal(init?.redirect, "error");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      recipient: { id: "11" }, messaging_type: "RESPONSE", message: { text: "你好" }
    });
    return Response.json({ recipient_id: "11", message_id: "mid.out" });
  };
  assert.equal(await sendPageText(credential, "11", "你好", { fetch }), "mid.out");
  await assert.rejects(sendPageText(credential, "22", "你好", { fetch }), /接收人无效/);
  assert.equal(calls, 1);
  await assert.rejects(sendPageText(credential, "11", "你好", {
    fetch: async () => { calls++; throw new Error("network aborted"); }
  }), /结果待确认/);
  assert.equal(calls, 2);
  await assert.rejects(sendPageText(credential, "11", "你好", {
    fetch: async () => Response.json({ recipient_id: "33", message_id: "mid.wrong" })
  }), /结果待确认/);
});
