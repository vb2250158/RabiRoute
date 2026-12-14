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

test("capabilities distinguish publishing, data, and authenticated messaging routes", async () => {
  const operations = createSocialMediaOperations({
    env: { RABIROUTE_YOUTUBE_DATA_API_KEY: "fixture-key" },
    locate: () => ({ path: "/fake/sau" }),
    config: { collectBaseUrl: "http://127.0.0.1:9000" },
    routeSnapshots: type => type === "douyin" ? [
      { status: { messageAdapters: { douyin: { connected: true, authenticated: true } } } },
      { status: { messageAdapters: { douyin: { connected: true } } } }
    ] : [],
    fetch: () => assert.fail("the capability directory must not contact any platform")
  });
  const read = operations.find(item => item.contract.operationId === "manager.social-media.capabilities.read");
  const response = await read.handler({});
  assert.equal(response.status, 200);
  const platforms = new Map(response.body.platforms.map(item => [item.id, item]));
  assert.equal(platforms.size, SOCIAL_PLATFORM_IDS.length + 1);
  assert.deepEqual(platforms.get("douyin").privateMessages, { endpointType: "douyin", routes: 2, authenticatedRoutes: 1 });
  assert.deepEqual(platforms.get("wechat").publishing.kinds, ["article"]);
  assert.equal(platforms.get("wechat").publishing.toolAvailable, true);
  assert.equal(platforms.get("tiktok").publishing.toolAvailable, false);
  assert.deepEqual(platforms.get("bilibili").publishing.kinds, ["video", "article"]);
  assert.deepEqual(platforms.get("bilibili").publishing.officialKinds, ["article"]);
  assert.ok(platforms.get("bilibili").publishing.operationIds.includes("manager.bilibili.article.submit"));
  assert.deepEqual(platforms.get("tiktok").publicData.methods, ["public-link", "profile", "video", "videos"]);
  assert.deepEqual(platforms.get("tiktok").publicData.configuredMethods, ["public-link"]);
  assert.deepEqual(platforms.get("youtube").publicData.configuredMethods, ["video", "channel", "comments"]);
  assert.ok(platforms.get("youtube").publicData.operationIds.includes("manager.social-media.youtube.comments.read"));
  assert.equal(platforms.get("bilibili").privateMessages.endpointType, null);
  assert.equal(JSON.stringify(response).includes("fixture-key"), false);
});

test("YouTube public reads use fixed HTTPS APIs and keep the configured key out of URLs and results", async () => {
  const videoId = "dQw4w9WgXcQ";
  const channelId = "UC_x5XG1OV2P6uZZ5FSM9Ttw";
  const calls = [];
  const operations = createSocialMediaOperations({
    env: { RABIROUTE_YOUTUBE_DATA_API_KEY: "fixture-key" },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return Response.json({ items: [{ id: url.searchParams.get("id"), statistics: { viewCount: "9007199254740993" } }] });
    }
  });
  for (const [resource, id, collection] of [["video", videoId, "videos"], ["channel", channelId, "channels"]]) {
    const read = operations.find(item => item.contract.operationId === `manager.social-media.youtube.${resource}.read`);
    const response = await read.handler({ path: { id } });
    assert.equal(response.status, 200);
    assert.equal(response.body.item.statistics.viewCount, "9007199254740993");
    const { url, options } = calls.at(-1);
    assert.equal(url.origin, "https://youtube.googleapis.com");
    assert.equal(url.pathname, `/youtube/v3/${collection}`);
    assert.equal(url.searchParams.get("id"), id);
    assert.equal(url.searchParams.has("key"), false);
    assert.deepEqual(options.headers, { "x-goog-api-key": "fixture-key" });
    assert.equal(options.redirect, "error");
    assert.equal((await read.handler({ path: { id: "https://example.invalid/" } })).status, 400);
  }
  assert.equal(calls.length, 2);
});

test("YouTube public reads distinguish missing credentials, upstream failures, and unavailable resources", async () => {
  const path = { id: "dQw4w9WgXcQ" };
  const createRead = options => createSocialMediaOperations(options)
    .find(item => item.contract.operationId === "manager.social-media.youtube.video.read").handler;
  const env = { RABIROUTE_YOUTUBE_DATA_API_KEY: "fixture-key" };
  const missing = createRead({ env: {}, fetch: () => assert.fail("must not call upstream") });
  assert.match((await missing({ path })).body.error, /尚未配置/);
  const quota = createRead({ env, fetch: async () => new Response("fixture-key", { status: 403 }) });
  assert.equal((await quota({ path })).body.error, "YouTube Data API 返回 HTTP 403。");
  const unavailable = createRead({ env, fetch: async () => Response.json({ items: [] }) });
  assert.match((await unavailable({ path })).body.error, /不可公开读取/);
});

test("YouTube comment reads use the original video, plain text and the supplied page token", async () => {
  const id = "dQw4w9WgXcQ";
  const operations = createSocialMediaOperations({
    env: { RABIROUTE_YOUTUBE_DATA_API_KEY: "fixture-key" },
    fetch: async url => {
      assert.equal(url.pathname, "/youtube/v3/commentThreads");
      assert.equal(url.searchParams.get("videoId"), id);
      assert.equal(url.searchParams.get("pageToken"), "abc+/=");
      assert.equal(url.searchParams.get("textFormat"), "plainText");
      assert.equal(url.searchParams.get("moderationStatus"), "published");
      return Response.json({ nextPageToken: "next", items: [{ id: "thread-one" }] });
    }
  });
  const read = operations.find(item => item.contract.operationId === "manager.social-media.youtube.comments.read");
  assert.deepEqual((await read.handler({ path: { id }, query: { pageToken: "abc+/=" } })).body,
    { code: 0, videoId: id, threads: [{ id: "thread-one" }], nextPageToken: "next" });
});

test("TikTok display lookup keeps the authorized account, string video IDs, and pagination", async () => {
  const id = "7077642457847991554";
  const cursor = "1643332803000";
  const requests = [];
  const operations = createSocialMediaOperations({
    env: { RABIROUTE_TIKTOK_DISPLAY_ACCESS_TOKEN: "fixture-access-token" },
    fetch: async (url, request) => {
      requests.push({ url, request });
      const data = url.pathname.endsWith("/info/")
        ? { user: { open_id: "authorized-account" } }
        : { videos: [{ id }], has_more: true, cursor: Number(cursor) - 1 };
      return Response.json({ error: { code: "ok" }, data });
    }
  });
  const read = (resource, input = {}) => operations.find(item => item.contract.operationId === `manager.social-media.tiktok.${resource}.read`).handler(input);
  assert.deepEqual((await read("profile")).body, { code: 0, profile: { open_id: "authorized-account" } });
  assert.deepEqual((await read("list", { query: { cursor } })).body, { code: 0, videos: [{ id }], nextCursor: "1643332802999" });
  assert.deepEqual((await read("video", { path: { id } })).body, { code: 0, video: { id } });
  assert.deepEqual(requests.map(({ url }) => url.pathname), ["/v2/user/info/", "/v2/video/list/", "/v2/video/query/"]);
  assert.deepEqual(JSON.parse(requests[1].request.body), { max_count: 20, cursor: 1643332803000 });
  assert.deepEqual(JSON.parse(requests[2].request.body), { filters: { video_ids: [id] } });
  for (const { url, request } of requests) {
    assert.equal(url.origin, "https://open.tiktokapis.com");
    assert.equal(url.href.includes("fixture-access-token"), false);
    assert.equal(request.headers.authorization, "Bearer fixture-access-token");
    assert.equal(request.redirect, "error");
  }
  assert.match((await read("video", { path: { id: "1234" } })).body.error, /不在已授权账号/);
  assert.match((await read("list", { query: { cursor: "-1" } })).body.error, /游标无效/);
  assert.equal(requests.length, 4);
});
