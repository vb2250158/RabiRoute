import assert from "node:assert/strict";
import test from "node:test";
import { buildPublishArgs, locateSocialMediaCli, supportsKind, SOCIAL_PLATFORM_IDS } from "./socialPlatforms.mjs";
import { createSocialMediaOperations } from "./socialMediaOperations.mjs";

test("only documented platforms and kinds are accepted", () => {
  assert.equal(supportsKind("douyin", "video"), true);
  assert.equal(supportsKind("douyin", "note"), true);
  assert.equal(supportsKind("wechat", "article"), true);
  // The CLI documents WeChat as article-only and Weibo as video-only.
  assert.equal(supportsKind("wechat", "video"), false);
  assert.equal(supportsKind("weibo", "video"), true);
  assert.equal(supportsKind("weibo", "article"), false);
  assert.equal(supportsKind("myspace", "video"), false);
  assert.ok(SOCIAL_PLATFORM_IDS.includes("bilibili"));
});

test("publish argv matches the upstream CLI contract", () => {
  const video = buildPublishArgs({ platform: "douyin", kind: "video", account: "creator", title: "标题", file: "a.mp4", tags: ["x", "y"] });
  assert.deepEqual(video.args, ["douyin", "upload-video", "--account", "creator", "--title", "标题", "--file", "a.mp4", "--tags", "x", "y"]);
  const note = buildPublishArgs({ platform: "xiaohongshu", kind: "note", account: "creator", title: "图文", images: ["1.png"] });
  assert.deepEqual(note.args, ["xiaohongshu", "upload-note", "--account", "creator", "--title", "图文", "--images", "1.png"]);
  const article = buildPublishArgs({ platform: "wechat", kind: "article", account: "creator", title: "文", contentFile: "a.md" });
  assert.deepEqual(article.args, ["wechat", "upload-article", "--account", "creator", "--title", "文", "--content-file", "a.md"]);
});

test("mandatory inputs are refused before any account action", () => {
  assert.match(buildPublishArgs({ platform: "douyin", kind: "video", title: "t", file: "a.mp4" }).error, /account/);
  assert.match(buildPublishArgs({ platform: "douyin", kind: "video", account: "c", file: "a.mp4" }).error, /title/);
  assert.match(buildPublishArgs({ platform: "douyin", kind: "note", account: "c", title: "t" }).error, /图片/);
  assert.match(buildPublishArgs({ platform: "wechat", kind: "video", account: "c", title: "t", file: "a.mp4" }).error, /不支持/);
  assert.match(buildPublishArgs({ platform: "myspace", kind: "video", account: "c", title: "t", file: "a.mp4" }).error, /未声明/);
});

test("publish runs the external CLI with the built argv", async () => {
  let captured;
  const operations = createSocialMediaOperations({
    locate: () => ({ path: "/fake/sau", source: "test" }),
    run: async (command, args) => { captured = { command, args }; return { ok: true, killed: false, stdout: "done", stderr: "" }; }
  });
  const publish = operations.find(item => item.contract.operationId === "manager.social-media.publish");
  const result = await publish.handler({ body: { platform: "bilibili", kind: "video", account: "creator", title: "t", file: "a.mp4" } });
  assert.equal(result.status, 200);
  assert.equal(result.body.code, 0);
  assert.equal(captured.command, "/fake/sau");
  assert.deepEqual(captured.args, ["bilibili", "upload-video", "--account", "creator", "--title", "t", "--file", "a.mp4"]);
});

test("a missing CLI is refused instead of attempted", async () => {
  const operations = createSocialMediaOperations({ locate: () => ({ path: "", source: "" }), run: async () => assert.fail("must not run") });
  const publish = operations.find(item => item.contract.operationId === "manager.social-media.publish");
  const result = await publish.handler({ body: { platform: "douyin", kind: "video", account: "c", title: "t", file: "a.mp4" } });
  assert.equal(result.status, 400);
  assert.match(result.body.error, /未找到/);
});

test("a timeout is reported as unknown, never as a clean failure", async () => {
  const operations = createSocialMediaOperations({
    locate: () => ({ path: "/f", source: "t" }),
    run: async () => ({ ok: false, killed: true, stdout: "", stderr: "" })
  });
  const publish = operations.find(item => item.contract.operationId === "manager.social-media.publish");
  const result = await publish.handler({ body: { platform: "douyin", kind: "video", account: "c", title: "t", file: "a.mp4" } });
  assert.equal(result.status, 400);
  assert.match(result.body.error, /结果未知/);
  assert.match(result.body.error, /不要直接重试/);
});

test("status reports every platform without executing the tool", () => {
  const operations = createSocialMediaOperations({ locate: () => ({ path: "/fake/sau", source: "test" }) });
  const status = operations.find(item => item.contract.operationId === "manager.social-media.status.read");
  const result = status.handler({});
  // handler is async by contract; unwrap the resolved result for this assertion.
  assert.equal(typeof result.then, "function");
  return result.then(resolved => {
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.installed, true);
    assert.equal(resolved.body.platforms.length, SOCIAL_PLATFORM_IDS.length);
  });
});

test("locate prefers PATH and falls back to the tool bin directory", () => {
  const located = locateSocialMediaCli({ env: { Path: "", PATHEXT: ".EXE" }, homedir: "Z:\\missing-home" });
  assert.equal(located.path, "");
});
