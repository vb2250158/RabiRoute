import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createSocialMediaOperations } from "./socialMediaOperations.mjs";
import { hasBilibiliCredential } from "./bilibiliInventory.mjs";

function jsonResponse(body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status: 200, headers: { "content-type": "application/json", ...headers }
  });
}

/** A fake Bilibili passport: generate returns a key; poll returns a scripted sequence. */
function fakePassport(polls) {
  let index = 0;
  const calls = [];
  const request = async (url, init) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("qrcode/generate")) {
      return jsonResponse({ code: 0, data: { url: "https://example.test/scan?key=fixture",
        qrcode_key: "fixturekey0001" } });
    }
    if (href.includes("qrcode/poll")) {
      const next = polls[Math.min(index++, polls.length - 1)];
      return jsonResponse({ code: 0, data: next.data }, next.headers ?? {});
    }
    if (href.includes("web-interface/nav")) {
      return jsonResponse({ code: 0, data: { isLogin: true, mid: 2557971, uname: "fixture-name" } });
    }
    return jsonResponse({ code: -1 });
  };
  return { request, calls };
}

const confirmedPoll = {
  data: { code: 0, url: "https://www.bilibili.com/?SESSDATA=example-sessdata&DedeUserID=2557971&bili_jct=example-jct" }
};

test("bilibili login starts a real QR session through the unified entry", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bili-qr-login-"));
  const passport = fakePassport([{ data: { code: 86101, message: "未扫码" } }]);
  const operations = createSocialMediaOperations({
    env: {}, dataRoot, fetch: passport.request, locate: () => ({ path: "" })
  });
  try {
    const login = operations.find(item => item.contract.operationId === "manager.social-media.login");
    const started = await login.handler({ body: { platform: "bilibili", account: "main" } });
    assert.equal(started.body.code, 0);
    assert.equal(started.body.sessionId, "bilibili:main");
    assert.equal(started.body.state, "starting");
    // The QR is produced shortly after start; poll until it is there.
    const status = operations.find(item => item.contract.operationId === "manager.social-media.login.status.read");
    let view;
    for (let attempt = 0; attempt < 60; attempt++) {
      const read = (await status.handler({ query: { sessionId: "bilibili:main" } })).body;
      view = read;
      if (read.state === "waiting" && read.qrcode?.image_data_url) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(view.state, "waiting");
    assert.ok(view.qrcode.image_data_url.startsWith("data:image/png;base64,"));
    assert.ok(passport.calls.some(url => url.includes("qrcode/generate")));
    // A waiting session must be cancellable and stop without writing a credential.
    const cancel = operations.find(item => item.contract.operationId === "manager.social-media.login.cancel");
    assert.equal((await cancel.handler({ query: { sessionId: "bilibili:main" } })).body.cancelled, true);
  } finally {
    operations.shutdown();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("a confirmed bilibili scan saves the credential the check and submission read", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bili-qr-login2-"));
  const passport = fakePassport([{ data: { code: 86101 } }, confirmedPoll, confirmedPoll]);
  const operations = createSocialMediaOperations({
    env: {}, dataRoot, fetch: passport.request, locate: () => ({ path: "" })
  });
  try {
    const login = operations.find(item => item.contract.operationId === "manager.social-media.login");
    await login.handler({ body: { platform: "bilibili", account: "main" } });
    const status = operations.find(item => item.contract.operationId === "manager.social-media.login.status.read");
    let view;
    for (let attempt = 0; attempt < 80; attempt++) {
      view = (await status.handler({ query: { sessionId: "bilibili:main" } })).body;
      if (view.state === "ready") break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(view.state, "ready", `login should become ready, got ${view.state}: ${view.message}`);
    const saved = path.join(dataRoot, "bilibili-inventory", "credential.json");
    const credential = JSON.parse(fs.readFileSync(saved, "utf8"));
    assert.equal(credential.sessdata, "example-sessdata");
    assert.equal(credential.bili_jct, "example-jct");
    assert.equal(credential.dedeuserid, "2557971");
    // The same file is what the check path looks for, so the account is no longer "missing".
    assert.equal(hasBilibiliCredential(dataRoot, {}), true);
  } finally {
    operations.shutdown();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
