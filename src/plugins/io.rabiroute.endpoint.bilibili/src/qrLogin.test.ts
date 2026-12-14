import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readCredentialFromCookies } from "./qrLogin.js";

test("reads the confirmed Bilibili login cookies from the QR poll response", () => {
  const credential = readCredentialFromCookies([
    "SESSDATA=example-sessdata; Path=/; Domain=.bilibili.com",
    "DedeUserID=2557971; Path=/; Domain=.bilibili.com",
    "bili_jct=example-bili-jct; Path=/"
  ]);
  // bili_jct is the CSRF token the submission path needs; it is carried when present.
  assert.deepEqual(credential, { uid: "2557971", sessdata: "example-sessdata", biliJct: "example-bili-jct" });
});

test("falls back to the confirmed jump URL when cookies are split across headers", () => {
  const credential = readCredentialFromCookies([
    "https://www.bilibili.com/?SESSDATA=xyz789&DedeUserID=42&bili_jct=example-jct"
  ]);
  assert.deepEqual(credential, { uid: "42", sessdata: "xyz789", biliJct: "example-jct" });
});

test("a login without bili_jct is still complete for the inbox", () => {
  const credential = readCredentialFromCookies(["SESSDATA=xyz789; DedeUserID=42"]);
  assert.deepEqual(credential, { uid: "42", sessdata: "xyz789" });
});

test("rejects an incomplete login response instead of saving a partial credential", () => {
  assert.equal(readCredentialFromCookies(["DedeUserID=42"]), undefined);
  assert.equal(readCredentialFromCookies(["SESSDATA=only-token"]), undefined);
  assert.equal(readCredentialFromCookies(["SESSDATA= // &DedeUserID=abc"]), undefined);
  assert.equal(readCredentialFromCookies([]), undefined);
});

test("never accepts a non-numeric account id", () => {
  assert.equal(readCredentialFromCookies(["SESSDATA=ok; DedeUserID=../etc"]), undefined);
  assert.equal(readCredentialFromCookies(["SESSDATA=ok; DedeUserID=0"]), undefined);
});

test("a QR session publishes a waiting state before any confirmation", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "bili-qr-"));
  const lifetime = new AbortController();
  try {
    const calls: string[] = [];
    const request = (async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/qrcode/generate")) {
        return new Response(JSON.stringify({ code: 0, data: {
          url: "https://account.bilibili.com/h5/account-h5/auth/scan-web?nav=1&key=fixture",
          qrcode_key: "fixturekey"
        } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      // Keep the login pending so the test observes the initial display state.
      return new Response(JSON.stringify({ code: 0, data: { code: 86101, message: "未扫码" } }),
        { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const { createBilibiliQrLogin } = await import("./qrLogin.js");
    const qr = createBilibiliQrLogin({
      lifetime: lifetime.signal, request,
      routeDataDir: () => dataRoot
    });
    const session = qr.start("sessionfix001", "route-fixture");
    for (let attempt = 0; attempt < 40 && !("qrCodeDataUrl" in session.result); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(session.result.state, "waiting");
    assert.ok("qrCodeDataUrl" in session.result && session.result.qrCodeDataUrl?.startsWith("data:image/png;base64,"));
    assert.ok(calls.some(url => url.includes("/qrcode/generate")));
    assert.equal(qr.cancel("sessionfix001")?.state, "cancelled");
    assert.equal(qr.session("sessionfix001")?.result.state, "cancelled",
      "a cancelled session stays readable until its expiry timer discards it");
  } finally {
    lifetime.abort();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
