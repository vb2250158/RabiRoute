import assert from "node:assert/strict";
import test from "node:test";
import { createLoginBroker } from "./loginBroker.mjs";

/** A fake browser host whose page immediately reports a signed-in X session. */
function signedInHost(cookies) {
  const cdp = {
    async send(method, params) {
      if (method === "Page.navigate") return {};
      // `Network.getAllCookies` is a page command, so it arrives on the session, not the connection.
      if (method === "Network.getAllCookies") return { cookies };
      if (method === "Runtime.evaluate") {
        const expression = String(params?.expression ?? "");
        // `goto` waits for a non-empty body text; the login probe asks for the session cookie.
        if (expression.includes("innerText")) return { result: { value: "X home" } };
        if (expression.includes("auth_token")) return { result: { value: true } };
        return { result: { value: "" } };
      }
      return {};
    }
  };
  const connection = {
    async send() { return {}; }
  };
  return {
    start: async (id) => ({ id, connection, cdp }),
    release: async () => true,
    shutdown: async () => true
  };
}

test("a successful sign-in reaches onReady even when nobody reads the session", async () => {
  const ready = [];
  const cookies = [{ name: "auth_token", value: "example-token", domain: ".x.com" }];
  const broker = createLoginBroker({
    host: signedInHost(cookies),
    onReady: (session, state) => { ready.push({ platform: session.platform, state }); }
  });
  try {
    await broker.start("x", "x-probe-1");
    for (let i = 0; i < 120 && ready.length === 0; i++) await new Promise(r => setTimeout(r, 60));
    assert.ok(ready.length >= 1, "onReady must fire on success without any poll");
    assert.equal(ready[0].state.state, "ready");
    assert.equal(ready[0].state.cookies.auth_token, "example-token");
  } finally { await broker.shutdown(); }
});

test("a sink that throws does not lose a login, and onReady is optional", async () => {
  const cookies = [{ name: "auth_token", value: "example-token", domain: ".x.com" }];
  const broker = createLoginBroker({
    host: signedInHost(cookies),
    onReady: () => { throw new Error("disk full"); }
  });
  try {
    const session = await broker.start("x", "x-probe-2");
    for (let i = 0; i < 120 && session.state.state !== "ready"; i++) await new Promise(r => setTimeout(r, 60));
    assert.equal(session.state.state, "ready", "a failing sink must not turn the login into a failure");
  } finally { await broker.shutdown(); }
});

test("without an onReady the broker still reports success", async () => {
  const cookies = [{ name: "auth_token", value: "example-token", domain: ".x.com" }];
  const broker = createLoginBroker({ host: signedInHost(cookies) });
  try {
    const session = await broker.start("x", "x-probe-3");
    for (let i = 0; i < 120 && session.state.state !== "ready"; i++) await new Promise(r => setTimeout(r, 60));
    assert.equal(session.state.state, "ready");
  } finally { await broker.shutdown(); }
});
