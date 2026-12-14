import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { EndpointMessageRecord } from "@rabiroute/host-api/history";
import { createTikTokBusinessAdapter } from "./adapter.js";
import { conversationKey } from "./protocol.js";

test("TikTok loopback rejects unsigned messages and routes only one signed, account-bound callback", async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-tiktok-business-fixture-"));
  const credential = { appId: "fixture_app", businessId: "business_22", accessToken: "test-access-token",
    appSecret: "test-app-secret", endpointAccountId: "test-account", accountLabel: "Test Business", verifiedAt: new Date().toISOString() };
  const statuses: Record<string, unknown>[] = [], routed: EndpointMessageRecord[] = [];
  const adapter = createTikTokBusinessAdapter({
    dataDir, listeners: null, port: 0, writeStatus: update => statuses.push(update),
    credentials: { resolve: async () => credential },
    forward: async (kind, record) => {
      assert.equal(kind, "endpoint_message");
      routed.push(record as EndpointMessageRecord);
    }
  });
  const stop = await adapter.start();
  t.after(async () => {
    if (typeof stop === "function") await stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const now = Date.now();
  const content = JSON.stringify({ from_user: { id: "visitor", role: "personal_account" },
    to_user: { id: credential.businessId, role: "business_account" }, type: "text", text: { body: "TikTok 私信" },
    conversation_id: "conversation-1", message_id: "message-1", timestamp: now });
  const base = `http://127.0.0.1:${statuses[0]?.callbackPort}/tiktok-business`;
  const deliver = (event: string, app: string, signed = true) => {
    const seconds = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({ event, content, client_key: app, user_openid: credential.businessId });
    const s = createHmac("sha256", credential.appSecret).update(seconds + ".").update(body).digest("hex");
    return fetch(base, { method: "POST", body, headers: signed ? { "tiktok-signature": `t=${seconds},s=${s}` } : {} });
  };
  assert.equal((await deliver("im_receive_msg", credential.appId, false)).status, 401);
  assert.equal((await deliver("im_receive_msg", "foreign_app")).status, 200);
  assert.equal((await deliver("im_receive_msg_eu", credential.appId)).status, 200);
  assert.equal(routed.length, 0);
  assert.equal((await deliver("im_receive_msg", credential.appId)).status, 200);
  assert.equal((await deliver("im_receive_msg", credential.appId)).status, 200);
  assert.equal(routed.length, 1);
  assert.equal(routed[0]?.conversationId, conversationKey(credential.businessId, "conversation-1"));
  assert.equal(routed[0]?.senderIdentityTrusted, true);
});
