import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBrowserAccountStore, pickSessionCookies, resolveDataRoot, sessionCookieNames } from "./accountStore.mjs";

test("only the named session cookies are kept", () => {
  const kept = pickSessionCookies(
    { auth_token: "tok", ct0: "csrf", other: "drop", trick: 42 },
    sessionCookieNames.x);
  assert.deepEqual(kept, { auth_token: "tok", ct0: "csrf" });
  // A value with a newline is not a cookie and must not be stored.
  assert.equal(pickSessionCookies({ auth_token: "bad\nvalue" }, sessionCookieNames.x).auth_token, undefined);
});

test("a saved session round-trips, and another platform's is isolated", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-acc-"));
  try {
    const store = createBrowserAccountStore(root);
    assert.equal(store.load("x"), undefined);
    const saved = store.save("x", { auth_token: "tok-1", ct0: "csrf-1", ignored: "no" });
    assert.deepEqual(saved.cookieNames, ["auth_token", "ct0"]);
    // The summary never carries a cookie value.
    assert.equal(JSON.stringify(store.summary("x")).includes("tok-1"), false);
    assert.deepEqual(store.load("x"), { auth_token: "tok-1", ct0: "csrf-1" });
    // Another platform does not see X's session.
    assert.equal(store.load("xiaohongshu"), undefined);
    assert.equal(store.clear("x"), true);
    assert.equal(store.load("x"), undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the stored file is encrypted, not plaintext cookies", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-acc2-"));
  try {
    const store = createBrowserAccountStore(root);
    store.save("x", { auth_token: "super-secret-token", ct0: "csrf" });
    const file = path.join(root, ".login-browser-account", "sessions.json");
    // The cookie value must not be readable on disk.
    assert.equal(fs.readFileSync(file, "utf8").includes("super-secret-token"), false);
    assert.deepEqual(store.load("x"), { auth_token: "super-secret-token", ct0: "csrf" });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("an incomplete credential is refused rather than saved", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-acc3-"));
  try {
    const store = createBrowserAccountStore(root);
    assert.throws(() => store.save("x", { ct0: "only-csrf" }), /不完整/);
    assert.throws(() => store.save("myspace", { a: "b" }), /不接受/);
    assert.equal(store.load("x"), undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the data root never falls back to the working directory", () => {
  const fromConfig = resolveDataRoot({ dataRoot: "C:/custom/data" }, {});
  assert.equal(fromConfig, "C:/custom/data");
  const fromEnv = resolveDataRoot({}, { RABIROUTE_DATA_ROOT: "D:/env/data" });
  assert.equal(fromEnv, "D:/env/data");
  const fromLocal = resolveDataRoot({}, { LOCALAPPDATA: "C:/Users/x/AppData/Local" });
  assert.match(fromLocal, /RabiRoute[\\/]data$/);
});
