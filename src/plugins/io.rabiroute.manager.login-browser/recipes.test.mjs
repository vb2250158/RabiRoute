import assert from "node:assert/strict";
import test from "node:test";
import { loginRecipes, loggedIn, recipeFor } from "./recipes.mjs";

/**
 * These assert the platform facts the broker depends on. A recipe that claims a QR code the
 * platform does not render makes every caller wait on a spinner that never resolves.
 */
test("every recipe declares the cookies its platform actually stores", () => {
  for (const [platform, recipe] of Object.entries(loginRecipes)) {
    assert.ok(recipe.requires.length > 0, `${platform} must name at least one session cookie`);
    assert.ok(recipe.cookieDomain && !recipe.cookieDomain.startsWith("."), `${platform} domain is a bare suffix`);
    assert.ok(recipe.methods.length > 0, `${platform} must offer at least one sign-in method`);
    for (const name of recipe.requires) {
      assert.match(name, /^[A-Za-z0-9_]{1,64}$/, `${platform} cookie name is safe`);
    }
  }
});

test("X has no QR sign-in, so it must never advertise one", () => {
  const x = recipeFor("x");
  // Verified against the live page: x.com/i/flow/login offers phone, Google, Apple or
  // email/username + password. There is no QR surface to read.
  assert.equal(x.qrSupported, false);
  assert.deepEqual([...x.methods], ["sms", "password"]);
  assert.ok(!x.methods.includes("qr"));
  assert.deepEqual([...x.requires], ["auth_token"]);
});

test("X reports waiting instead of starting when no QR image is present", async () => {
  const x = recipeFor("x");
  // A page with no QR image still has to look ready to the caller.
  const cdp = { send: async (method) => {
    assert.equal(method, "Runtime.evaluate");
    return { result: { value: "" } };
  } };
  const view = await x.read(cdp);
  assert.equal(view.state, "waiting");
  assert.equal(view.qrCodeDataUrl, undefined);
  assert.match(view.hint, /没有二维码/);
});

test("QR platforms keep the QR method and expose their own hint", () => {
  for (const platform of ["xiaohongshu", "douyin"]) {
    const recipe = recipeFor(platform);
    assert.ok(recipe.methods.includes("qr"), `${platform} renders its own QR`);
    assert.notEqual(recipe.qrSupported, false);
  }
});

test("an undeclared platform is refused instead of silently opened", () => {
  assert.throws(() => recipeFor("myspace"), /还没有配置/);
});

test("an httpOnly session cookie is detected through CDP, not document.cookie", async () => {
  // The platform session cookies are httpOnly, so document.cookie cannot see them.
  const cookies = [{ name: "auth_token", value: "example-token", domain: ".x.com", httpOnly: true, expires: 0 }];
  const cdp = { send: async (method) => {
    assert.equal(method, "Network.getAllCookies", "detection must ask the cookie jar");
    return { cookies };
  } };
  assert.equal(await loggedIn(cdp, recipeFor("x")), true);
});

test("a missing or expired session cookie does not count as signed in", async () => {
  const cdp = { send: async () => ({ cookies: [
    { name: "auth_token", value: "example-token", domain: ".x.com", expires: Math.floor(Date.now() / 1000) - 60 }
  ] }) };
  assert.equal(await loggedIn(cdp, recipeFor("x")), false);
  const empty = { send: async () => ({ cookies: [] }) };
  assert.equal(await loggedIn(empty, recipeFor("x")), false);
});

test("cookies from another domain do not satisfy a platform's requirement", async () => {
  const cdp = { send: async () => ({ cookies: [
    { name: "auth_token", value: "example-token", domain: ".evil.example", expires: 0 }
  ] }) };
  assert.equal(await loggedIn(cdp, recipeFor("x")), false);
});
