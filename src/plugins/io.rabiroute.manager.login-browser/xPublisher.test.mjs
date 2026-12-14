import assert from "node:assert/strict";
import test from "node:test";
import { createXPublisher, validatePost, weightedLength } from "./xPublisher.mjs";

test("X's weighted length counts CJK as two and Latin as one", () => {
  assert.equal(weightedLength("hello"), 5);
  assert.equal(weightedLength("早报"), 4);
  assert.equal(weightedLength("早报 AI"), 4 + 2 + 1);
  assert.equal(weightedLength(""), 0);
});

test("an empty post is refused, and a post over the weighted limit is refused", () => {
  assert.match(validatePost({}).error, /文字或至少一个媒体/);
  assert.match(validatePost({ text: "   " }).error, /文字或至少一个媒体/);
  assert.match(validatePost({ text: "早".repeat(141) }).error, /280/);
  assert.equal(validatePost({ text: "早".repeat(140) }).error, undefined);
  // Media-only posts are valid on X.
  assert.equal(validatePost({ media: ["clip.mp4"] }).error, undefined);
  assert.match(validatePost({ media: ["a", "b", "c", "d", "e"] }).error, /4 个媒体/);
});

test("without a saved X session the publisher stops before opening a browser", async () => {
  let started = 0;
  const publish = createXPublisher({ host: { start: async () => { started++; throw new Error("must not start"); },
    release: async () => undefined } });
  const result = await publish({ text: "hello" }, undefined);
  assert.equal(result.posted, false);
  assert.equal(result.uncertain, false);
  assert.match(result.error, /尚未登录/);
  assert.equal(started, 0, "must not spend a browser session without a credential");
});

test("a rejected session never reports posted: true", async () => {
  const publish = createXPublisher({
    host: { start: async () => ({ id: "s", cdp: { send: async () => ({ result: { value: false } }) },
      connection: { send: async () => undefined } }), release: async () => undefined }
  });
  const result = await publish({ text: "hello" }, { auth_token: "abc" });
  assert.equal(result.posted, false);
  // The page never rendered the composer, so the outcome is unknown rather than "not sent".
  assert.match(result.error, /未打开|登录/);
});

test("a post that reaches the release path is never reported as a clean failure", async () => {
  let released = 0;
  const publish = createXPublisher({
    host: {
      start: async () => ({ id: "s", cdp: { send: async () => { throw new Error("page crashed"); } },
        connection: { send: async () => undefined } }),
      release: async () => { released++; }
    }
  });
  const result = await publish({ text: "hello" }, { auth_token: "abc" });
  assert.equal(result.posted, false);
  assert.equal(result.uncertain, true, "an exception mid-flow leaves the outcome unknown");
  assert.equal(released, 1, "the browser must be released even on failure");
});

test("the saved cookie is injected on the page session, not the browser connection", async () => {
  const calls = [];
  const publish = createXPublisher({
    host: {
      start: async () => ({
        id: "s",
        cdp: { send: async (method, params) => { calls.push({ where: "session", method, params }); return { result: { value: false } }; } },
        connection: { send: async (method) => { calls.push({ where: "browser", method }); throw new Error("browser-level Network command"); } }
      }),
      release: async () => undefined
    }
  });
  await publish({ text: "hello" }, { auth_token: "example-auth-token", ct0: "example-csrf" });
  const setCookie = calls.filter(c => c.method === "Network.setCookie");
  assert.equal(setCookie.length, 2, "both the auth token and its CSRF token are set");
  assert.deepEqual(setCookie.map(c => c.where), ["session", "session"]);
  assert.equal(calls.some(c => c.where === "browser" && c.method === "Network.setCookie"), false);
});
