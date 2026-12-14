import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import type { EndpointMessageRecord } from "@rabiroute/host-api/history";
import { createFacebookMessengerAdapter } from "./adapter.js";

const page = { pageId: "22", accessToken: "test-access-token", appSecret: "test-app-secret", verifyToken: "test-verify-token",
  endpointAccountId: "test-account", accountLabel: "Test Page", verifiedAt: "2026-12-14T00:00:00.000Z" };
const payload = JSON.stringify({ object: "page", entry: [{ id: "22", messaging: [
  { sender: { id: "11" }, recipient: { id: "22" }, message: { mid: "message-id", text: "测试消息" }, timestamp: 1797193530000 }
] }] });
const signature = "sha256=" + createHmac("sha256", page.appSecret).update(payload).digest("hex");

test("loopback callback verifies Meta challenge, rejects forged posts, routes once and drains accepted work", async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-facebook-messenger-fixture-"));
  const statuses: Array<Record<string, unknown>> = [];
  const forwarded: EndpointMessageRecord[] = [];
  let release!: () => void;
  const accepted = new Promise<void>(resolve => { release = resolve; });
  let pageActive = true;
  const adapter = createFacebookMessengerAdapter({
    dataDir, listeners: null, port: 0, writeStatus: status => statuses.push(status),
    credentials: { resolve: async () => pageActive ? page : undefined },
    forward: async (kind, record) => {
      assert.equal(kind, "endpoint_message");
      forwarded.push(record as EndpointMessageRecord);
      await accepted;
    }
  });
  const stop = await adapter.start();
  assert.equal(typeof stop, "function");
  t.after(async () => {
    release();
    if (typeof stop === "function") await stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${statuses[0]?.callbackPort}/facebook-messenger`;
  const challenge = await fetch(base + "?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=123");
  assert.equal(challenge.status, 200);
  assert.equal(await challenge.text(), "123");
  assert.equal((await fetch(base, { method: "POST", body: payload })).status, 401);
  const deliver = () => fetch(base, { method: "POST", body: payload, headers: { "x-hub-signature-256": signature } });
  assert.equal((await deliver()).status, 200);
  assert.equal((await deliver()).status, 200);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0]?.conversationId, "fbm:22:11");
  assert.equal(forwarded[0]?.identityNamespace, "page:22");
  assert.equal(forwarded[0]?.senderIdentityTrusted, true);
  pageActive = false;
  assert.equal((await deliver()).status, 503);
  let stopped = false;
  assert.equal(typeof stop, "function");
  if (typeof stop !== "function") return;
  const stopping = Promise.resolve(stop()).then(() => { stopped = true; });
  await setTimeout(25);
  assert.equal(stopped, false);
  release();
  await stopping;
  assert.equal(statuses.at(-1)?.status, "disabled");
});
