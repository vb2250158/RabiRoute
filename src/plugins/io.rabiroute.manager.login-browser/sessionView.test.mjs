import assert from "node:assert/strict";
import test from "node:test";
import { ENDPOINT_OWNED_PLATFORMS, publicSessionState } from "./sessionView.mjs";

const ready = { state: "ready", cookies: { web_session: "example-session" }, release: true };

test("an endpoint-owned platform keeps its cookies in the ready state", () => {
  // The Xiaohongshu / Douyin card writes these into that Route's own account store.
  for (const platform of ENDPOINT_OWNED_PLATFORMS) {
    const view = publicSessionState(platform, ready);
    assert.equal(view.state, "ready");
    assert.deepEqual(view.cookies, { web_session: "example-session" });
  }
  assert.ok(ENDPOINT_OWNED_PLATFORMS.includes("xiaohongshu"));
  assert.ok(ENDPOINT_OWNED_PLATFORMS.includes("douyin"));
});

test("X never receives its cookie over a read response", () => {
  // login-browser stored it already and the publisher reads it from the store.
  const view = publicSessionState("x", { state: "ready", cookies: { auth_token: "example-token" } });
  assert.equal(view.cookies, undefined);
  assert.equal("cookies" in view, false);
});

test("an unowned platform gets a stripped state", () => {
  const view = publicSessionState("myspace", ready);
  assert.equal(view.cookies, undefined);
});

test("a waiting state carries no cookie even for an endpoint-owned platform", () => {
  const view = publicSessionState("xiaohongshu", { state: "waiting", cookies: { web_session: "example" } });
  assert.equal(view.cookies, undefined);
  assert.equal(view.state, "waiting");
});
