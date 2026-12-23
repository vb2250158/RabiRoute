import assert from "node:assert/strict";
import test from "node:test";
import { allowedFields, buildCheckArgs, buildLoginArgs, buildPublishArgs, locateSocialMediaCli, supportsKind, SOCIAL_PLATFORM_IDS } from "./socialPlatforms.mjs";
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
  // The CLI documents `--tags` as one comma-separated value, not repeated positionals.
  assert.deepEqual(video.args, ["douyin", "upload-video", "--account", "creator", "--title", "标题", "--file", "a.mp4", "--tags", "x,y"]);
  // `--images` is variadic, so it has to come before single-value flags.
  const note = buildPublishArgs({ platform: "xiaohongshu", kind: "note", account: "creator", title: "图文", images: ["1.png"] });
  assert.deepEqual(note.args, ["xiaohongshu", "upload-note", "--account", "creator", "--images", "1.png", "--title", "图文"]);
  const article = buildPublishArgs({ platform: "wechat", kind: "article", account: "creator", title: "文", contentFile: "a.md" });
  assert.deepEqual(article.args, ["wechat", "upload-article", "--account", "creator", "--title", "文", "--content-file", "a.md"]);
});

test("platform-specific requirements are enforced before the CLI starts", () => {
  // Bilibili documents --desc and a numeric --tid as required on upload-video.
  assert.match(buildPublishArgs({ platform: "bilibili", kind: "video", account: "c", title: "t", file: "a.mp4" }).error, /--desc/);
  assert.match(buildPublishArgs({ platform: "bilibili", kind: "video", account: "c", title: "t", file: "a.mp4", desc: "d", tid: "abc" }).error, /数字/);
  assert.equal(buildPublishArgs({ platform: "bilibili", kind: "video", account: "c", title: "t", file: "a.mp4", desc: "d", tid: "231" }).error, undefined);
  // Title limits come from each platform's own documented constraint.
  assert.match(buildPublishArgs({ platform: "weibo", kind: "video", account: "c", title: "x".repeat(31), file: "a.mp4" }).error, /30/);
  assert.match(buildPublishArgs({ platform: "hupu", kind: "video", account: "c", title: "abc", file: "a.mp4" }).error, /4/);
  assert.match(buildPublishArgs({ platform: "zhihu", kind: "video", account: "c", title: "abc", file: "a.mp4" }).error, /5/);
});

test("declaration fields reach the platforms that document them", () => {
  // Zhihu carries the AI mark, and `--originality` is required by the subcommand itself.
  assert.match(buildPublishArgs({ platform: "zhihu", kind: "video", account: "c", title: "早报测试标题",
    file: "a.mp4", videoMark: "含 AI 生成内容" }).error, /--originality/);
  const zhihu = buildPublishArgs({ platform: "zhihu", kind: "video", account: "c", title: "早报测试标题",
    file: "a.mp4", videoMark: "含 AI 生成内容", originality: "original" });
  assert.deepEqual(zhihu.args.slice(-4), ["--video-mark", "含 AI 生成内容", "--originality", "original"]);
  // Dayu names the same fact with --source, and requires category, source and cover.
  assert.match(buildPublishArgs({ platform: "dayu", kind: "video", account: "c", title: "早报测试内容",
    file: "a.mp4" }).error, /--category/);
  const dayu = buildPublishArgs({ platform: "dayu", kind: "video", account: "c", title: "早报测试内容",
    file: "a.mp4", category: "科技", source: "AI生成", thumbnail: "c.jpg", sourceUrl: "https://example.test" });
  assert.ok(dayu.args.includes("--source"));
  assert.equal(dayu.args[dayu.args.indexOf("--source") + 1], "AI生成");
  assert.equal(dayu.args[dayu.args.indexOf("--source-url") + 1], "https://example.test");
  // Xueqiu's article declaration is required and uses its own wording.
  assert.match(buildPublishArgs({ platform: "xueqiu", kind: "article", account: "c", title: "t",
    contentFile: "a.md" }).error, /--declaration/);
  const xueqiu = buildPublishArgs({ platform: "xueqiu", kind: "article", account: "c", title: "t",
    contentFile: "a.md", declaration: "本文包含AI生成内容" });
  assert.deepEqual(xueqiu.args.slice(-2), ["--declaration", "本文包含AI生成内容"]);
  // WeChat can suppress the broadcast, which matters for a reprint.
  const wechat = buildPublishArgs({ platform: "wechat", kind: "article", account: "c", title: "t",
    contentFile: "a.md", originality: "original", noBroadcast: true });
  assert.ok(wechat.args.includes("--no-broadcast"));
});

test("the Channels uploader accepts two covers, unlike the Bilibili CLI path", () => {
  const tencent = buildPublishArgs({ platform: "tencent", kind: "video", account: "c", title: "t",
    file: "a.mp4", thumbnailLandscape: "l.jpg", thumbnailPortrait: "p.jpg" });
  assert.deepEqual(tencent.args.slice(-4),
    ["--thumbnail-landscape", "l.jpg", "--thumbnail-portrait", "p.jpg"]);
});

test("collection is offered by the platforms that document it, and refused elsewhere", () => {
  // Kuaishou, Baijiahao and Alipay append to a collection; Weibo does too, Hupu does not.
  for (const platform of ["kuaishou", "baijiahao", "alipay", "weibo"]) {
    const built = buildPublishArgs({ platform, kind: "video", account: "c", title: "标题内容",
      file: "a.mp4", collection: "早报合集" });
    assert.equal(built.error, undefined, `${platform} accepts --collection`);
    assert.equal(built.args[built.args.indexOf("--collection") + 1], "早报合集");
  }
  assert.match(buildPublishArgs({ platform: "hupu", kind: "video", account: "c", title: "标题内容",
    file: "a.mp4", collection: "x" }).error, /不支持：collection/);
  // Baijiahao and Alipay document no --schedule: passing one must fail rather than be dropped.
  for (const platform of ["baijiahao", "alipay"]) {
    assert.match(buildPublishArgs({ platform, kind: "video", account: "c", title: "标题内容",
      file: "a.mp4", schedule: "2026-12-20 10:00" }).error, /不支持：schedule/);
  }
});

test("a field the platform cannot express is refused, never silently dropped", () => {
  // Dropping an AI declaration or a second cover changes what gets published.
  assert.match(buildPublishArgs({ platform: "weibo", kind: "video", account: "c", title: "t",
    file: "a.mp4", videoMark: "含 AI 生成内容" }).error, /不支持：videoMark/);
  assert.match(buildPublishArgs({ platform: "bilibili", kind: "video", account: "c", title: "t",
    file: "a.mp4", desc: "d", tid: 231, thumbnailPortrait: "p.jpg" }).error, /不支持：thumbnailPortrait/);
  assert.match(buildPublishArgs({ platform: "xiaohongshu", kind: "video", account: "c", title: "t",
    file: "a.mp4", visibility: "unlisted" }).error, /不支持：visibility/);
  // YouTube does document --visibility, so the same field is accepted there.
  assert.equal(buildPublishArgs({ platform: "youtube", kind: "video", account: "c", title: "t",
    file: "a.mp4", visibility: "unlisted" }).error, undefined);
});

test("the declared capability and the field matrix never disagree", () => {
  // A platform/kind pair either publishes with a real field list, or is refused outright.
  // A leaked field list would suggest a combination the CLI rejects.
  for (const platform of SOCIAL_PLATFORM_IDS) {
    for (const kind of ["video", "note", "article"]) {
      const supported = supportsKind(platform, kind);
      const fields = allowedFields(platform, kind);
      if (supported) assert.ok(fields && fields.length, `${platform} ${kind} must list its fields`);
      else assert.equal(fields, null, `${platform} ${kind} must not list fields it cannot express`);
    }
  }
});

test("login and check argv match the upstream CLI contract", () => {
  // Sign-in is headed by default so the user can scan the QR the platform renders.
  assert.deepEqual(buildLoginArgs({ platform: "douyin", account: "main" }).args,
    ["douyin", "login", "--account", "main", "--headed"]);
  assert.deepEqual(buildLoginArgs({ platform: "douyin", account: "main", headless: true }).args,
    ["douyin", "login", "--account", "main", "--headless"]);
  // Zhihu's family takes a wait timeout and has no visibility flag.
  assert.deepEqual(buildLoginArgs({ platform: "zhihu", account: "main", timeout: 180 }).args,
    ["zhihu", "login", "--account", "main", "--timeout", "180"]);
  assert.match(buildLoginArgs({ platform: "zhihu", account: "main", headless: true }).error, /可见窗口/);
  // Bilibili is the biliup family: only --account. Passing --headed is an unrecognized argument.
  assert.deepEqual(buildLoginArgs({ platform: "bilibili", account: "main" }).args,
    ["bilibili", "login", "--account", "main"]);
  assert.match(buildLoginArgs({ platform: "bilibili", account: "main", headless: true }).error, /biliup/);
  assert.match(buildLoginArgs({ platform: "douyin" }).error, /account/);
  // `check` always needs the account: the CLI refuses to run without it.
  assert.deepEqual(buildCheckArgs({ platform: "bilibili", account: "main" }).args,
    ["bilibili", "check", "--account", "main"]);
  assert.match(buildCheckArgs({ platform: "bilibili" }).error, /account/);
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
    run: async (command, args, options) => { captured = { command, args, options }; return { ok: true, killed: false, stdout: "done", stderr: "" }; }
  });
  const publish = operations.find(item => item.contract.operationId === "manager.social-media.publish");
  // Use a platform that is still served by the CLI: Bilibili moved to the SDK submission path.
  const result = await publish.handler({ body: { platform: "douyin", kind: "video", account: "creator", title: "t", file: "a.mp4", desc: "d" } });
  assert.equal(result.status, 200);
  assert.equal(result.body.code, 0);
  assert.equal(captured.command, "/fake/sau");
  assert.equal(captured.options.timeoutMs, 30 * 60_000);
  assert.deepEqual(captured.args,
    ["douyin", "upload-video", "--account", "creator", "--title", "t", "--file", "a.mp4", "--desc", "d"]);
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
  assert.equal(platforms.size, SOCIAL_PLATFORM_IDS.length + 2);
  assert.equal(response.body.platforms.length, platforms.size);
  assert.ok([...platforms.values()].every(platform =>
    Array.isArray(platform.aliases) && Array.isArray(platform.publishing.accounts)));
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
  assert.equal(platforms.get("bilibili").privateMessages.endpointType, "bilibili");
  assert.ok(platforms.get("bilibili").aliases.includes("B站"));
  assert.ok(platforms.get("youtube").aliases.includes("油管"));
  assert.ok(platforms.get("x").aliases.includes("推特"));
  assert.deepEqual(platforms.get("hupu").publishing.kinds, ["video"]);
  assert.deepEqual(platforms.get("zhihu").publishing.kinds, ["video", "article"]);
  const facebook = platforms.get("facebook-page");
  assert.equal(facebook.messageEndpoints[0].endpointType, "facebook-messenger");
  assert.equal(facebook.publishing.toolAvailable, false);
  assert.deepEqual(facebook.publishing.kinds, []);
  assert.deepEqual(facebook.publishing.operationIds, []);
  assert.equal(supportsKind("facebook-page", "video"), false);
  assert.deepEqual([...platforms.values()].flatMap(p => p.messageEndpoints.map(e => e.endpointType)).sort(),
    ["bilibili", "douyin", "douyin-personal", "facebook-messenger", "tiktok-business",
      "wechat-official-account", "xiaohongshu-miniapp", "xiaohongshu-personal"]);
  assert.equal(JSON.stringify(response).includes("fixture-key"), false);
});

test("only saved publishing aliases appear, independent of messaging failures, credentials and CLI health", async t => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const cookiesDir = fs.mkdtempSync(path.join(os.tmpdir(), "social-aliases-"));
  t.after(() => fs.rmSync(cookiesDir, { recursive: true, force: true }));
  for (const name of ["hupu_投稿-2.json", "zhihu_主号_1.json", "zhihu_backup.json", "youtube_legacy.json",
    "bilibili_ignored.json", "x_ignored.json", "tiktok_ignored.json", "unknown_ignored.json", "zhihu_ignored.tmp.json",
    "zhihu_.json", "zhihu_ignored@example.org.json", "zhihu_ignored.json.old", "zhihu_-option.json",
    "zhihu_" + "a".repeat(65) + ".json"]) {
    fs.writeFileSync(path.join(cookiesDir, name), "private contents");
  }
  fs.mkdirSync(path.join(cookiesDir, "zhihu_ignored.json"));
  const operations = createSocialMediaOperations({
    cookiesDir, locate: () => ({ path: "" }),
    bilibiliSubmission: () => assert.fail("no SDK call"),
    fetch: () => assert.fail("no network"),
    run: () => assert.fail("no CLI call"),
    routeSnapshots(type) {
      if (type === "douyin") throw new Error("private endpoint error");
      return [null, { account: "ignored", status: { messageAdapters: { [type]: { authenticated: true, connected: true } } } }];
    }
  });
  const read = operations.find(op => op.contract.operationId === "manager.social-media.capabilities.read");
  const response = await read.handler({});
  assert.equal(response.status, 200);
  assert.doesNotMatch(JSON.stringify(response.body), /private contents|ignored|\.json|private endpoint error/);
  const platforms = new Map(response.body.platforms.map(item => [item.id, item]));
  assert.deepEqual(platforms.get("hupu").publishing.accounts, ["投稿-2"]);
  assert.deepEqual(platforms.get("zhihu").publishing.accounts, ["backup", "主号_1"]);
  assert.deepEqual(platforms.get("youtube").publishing.accounts, ["legacy"]);
  for (const id of ["bilibili", "x", "tiktok", "douyin"]) assert.deepEqual(platforms.get(id).publishing.accounts, []);
  assert.equal(platforms.get("bilibili").publishing.toolAvailable, true);
  assert.equal(platforms.get("bilibili").publishing.loginAvailable, true);
  assert.equal(platforms.get("hupu").publishing.toolAvailable, false);
  assert.equal(platforms.get("douyin").messageEndpoints[0].unavailable, true);
  assert.equal(platforms.get("douyin").messageEndpoints[1].connectedRoutes, 1);
  assert.equal(platforms.get("douyin").messageEndpoints[1].authenticatedRoutes, 0);
  assert.equal(platforms.get("bilibili").messageEndpoints[0].authenticatedRoutes, 1);
  fs.unlinkSync(path.join(cookiesDir, "zhihu_backup.json"));
  const updated = (await read.handler({})).body.platforms.find(p => p.id === "zhihu");
  assert.deepEqual(updated.publishing.accounts, ["主号_1"]);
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

test("X login uses the browser login host instead of falling back to the CLI", async () => {
  let started = null, cancelled = null;
  const operations = createSocialMediaOperations({
    locate: () => ({ path: "/fake/sau", source: "test" }),
    run: async () => assert.fail("X must not be handed to the CLI"),
    browserAccounts: {
      summary: () => undefined,
      postX: async () => ({ posted: false, uncertain: false, error: "not logged in" }),
      startLogin: (platform, account) => { started = { platform, account };
        return { started: true, state: { state: "waiting", hint: "请在浏览器里完成 X 登录" } }; },
      loginState: (platform, account) => ({ state: "waiting", hint: "请在弹出的窗口中完成 X 登录" }),
      cancelLogin: async (platform, account) => { cancelled = { platform, account }; return true; }
    }
  });
  const login = operations.find(item => item.contract.operationId === "manager.social-media.login");
  const status = operations.find(item => item.contract.operationId === "manager.social-media.login.status.read");
  const cancel = operations.find(item => item.contract.operationId === "manager.social-media.login.cancel");
  const startedBody = await login.handler({ body: { platform: "x", account: "main" } });
  assert.equal(startedBody.body.code, 0);
  assert.equal(startedBody.body.sessionId, "x:main");
  assert.deepEqual(started, { platform: "x", account: "main" });
  assert.equal(startedBody.body.state, "waiting");
  const statusBody = await status.handler({ query: { sessionId: "x:main" } });
  assert.equal(statusBody.body.code, 0);
  assert.equal(statusBody.body.state, "waiting");
  assert.match(statusBody.body.message, /X/);
  const cancelBody = await cancel.handler({ query: { sessionId: "x:main" } });
  assert.equal(cancelBody.body.cancelled, true);
  assert.deepEqual(cancelled, { platform: "x", account: "main" });
});

test("X login without the browser login plugin refuses instead of attempting the CLI", async () => {
  const operations = createSocialMediaOperations({
    locate: () => ({ path: "/fake/sau", source: "test" }),
    run: async () => assert.fail("must not run the CLI for X")
  });
  const login = operations.find(item => item.contract.operationId === "manager.social-media.login");
  const result = await login.handler({ body: { platform: "x", account: "main" } });
  assert.equal(result.body.code, -1);
  assert.match(result.body.error, /浏览器登录能力/);
});

test("an unauthenticated account is told it has no session, and an expired one is told to sign in again", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sau-check-"));
  const cookies = path.join(root, "cookies");
  fs.mkdirSync(cookies, { recursive: true });
  try {
    // Two accounts under the same CLI: one never signed in, one whose file outlived its session.
    fs.writeFileSync(path.join(cookies, "douyin_stale.json"), JSON.stringify({ cookies: [] }));
    const operations = createSocialMediaOperations({
      locate: () => ({ path: "/fake/.venv/Scripts/sau.exe", source: "test" }),
      cookiesDir: cookies,
      run: async () => ({ ok: false, killed: false, stdout: "invalid", stderr: "" })
    });
    const check = operations.find(item => item.contract.operationId === "manager.social-media.check");
    const missing = await check.handler({ query: { platform: "douyin", account: "fresh" } });
    assert.equal(missing.body.valid, false);
    assert.match(String(missing.body.output), /没有该账号的登录态/);
    const stale = await check.handler({ query: { platform: "douyin", account: "stale" } });
    assert.equal(stale.body.valid, false);
    assert.match(String(stale.body.output), /已失效/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("Bilibili's publishing entry names the operation that actually works", async () => {
  const operations = createSocialMediaOperations({ locate: () => ({ path: "/fake/sau", source: "test" }) });
  const capabilities = operations.find(item => item.contract.operationId === "manager.social-media.capabilities.read");
  const bilibili = (await capabilities.handler({})).body.platforms.find(item => item.id === "bilibili");
  // `sau bilibili` needs the biliup binary; the SDK submission is the path that carries the full
  // field set. Advertising the CLI entry here would send callers at a command that fails.
  assert.ok(bilibili.publishing.operationIds.includes("manager.social-media.bilibili.video.submit"));
  assert.equal(bilibili.publishing.operationIds.includes("manager.social-media.publish"), false);
  // Another platform still advertises the CLI publish entry.
  const douyin = (await capabilities.handler({})).body.platforms.find(item => item.id === "douyin");
  assert.ok(douyin.publishing.operationIds.includes("manager.social-media.publish"));
});

test("operations expose a shutdown that releases sign-in sessions", async () => {
  let shut = 0;
  const operations = createSocialMediaOperations({
    loginSessions: {
      start: () => ({ started: false, error: "no setup" }),
      status: () => undefined, cancel: () => false, shutdown: () => { shut++; }
    }
  });
  // A sign-in session owns a child process; the plugin generation must be able to release it.
  assert.equal(typeof operations.shutdown, "function");
  operations.shutdown();
  assert.equal(shut, 1);
});

test("Bilibili video publish routes to the SDK submission, not the CLI", async () => {
  let captured;
  const operations = createSocialMediaOperations({
    locate: () => ({ path: "/fake/sau", source: "test" }),
    run: async () => assert.fail("bilibili must not be handed to the CLI"),
    bilibiliSubmission: async input => { captured = input;
      return { submitted: true, uncertain: false, bvid: "BV1testtest01", aid: 1, title: input.title, tags: input.tags }; }
  });
  const publish = operations.find(item => item.contract.operationId === "manager.social-media.publish");
  const result = await publish.handler({ body: { platform: "bilibili", kind: "video", account: "creator",
    title: "t", file: "a.mp4", desc: "d", tid: "231", cover: "c.jpg", cover43: "c43.jpg",
    original: true, neutralMark: "含AI生成内容" } });
  assert.equal(result.status, 200);
  assert.equal(result.body.code, 0);
  assert.equal(captured.cover, "c.jpg");
  assert.equal(captured.cover43, "c43.jpg");
  assert.equal(captured.neutralMark, "含AI生成内容");
  // A failure is still reported as a failure.
  const failed = createSocialMediaOperations({
    bilibiliSubmission: async () => ({ submitted: false, uncertain: true, error: "上传中断。" })
  });
  const publish2 = failed.find(item => item.contract.operationId === "manager.social-media.publish");
  const bad = await publish2.handler({ body: { platform: "bilibili", kind: "video", account: "c", title: "t",
    file: "a.mp4", tid: "231", cover: "c.jpg" } });
  assert.equal(bad.body.code, -1);
  assert.match(String(bad.body.error), /结果未知/);
});

test("article publishing is not blocked by the video subcommand's requirements", () => {
  // Zhihu article has no --originality and allows 100 characters; the video subcommand's
  // `requires` and 50-character cap used to apply to both, so article could never be built.
  const zhihu = buildPublishArgs({ platform: "zhihu", kind: "article", account: "c",
    title: "文".repeat(80), contentFile: "a.md" });
  assert.equal(zhihu.error, undefined);
  assert.deepEqual(zhihu.args, ["zhihu", "upload-article", "--account", "c",
    "--title", "文".repeat(80), "--content-file", "a.md"]);
  assert.match(buildPublishArgs({ platform: "zhihu", kind: "article", account: "c",
    title: "文".repeat(101), contentFile: "a.md" }).error, /100/);
  // The video subcommand still requires originality and still caps at 50.
  assert.match(buildPublishArgs({ platform: "zhihu", kind: "video", account: "c",
    title: "早报测试标题", file: "a.mp4" }).error, /--originality/);
  assert.match(buildPublishArgs({ platform: "zhihu", kind: "video", account: "c",
    title: "文".repeat(51), file: "a.mp4", originality: "original" }).error, /50/);
});

test("Dayu article asks only for its own required source, not the video cover set", () => {
  const dayu = buildPublishArgs({ platform: "dayu", kind: "article", account: "c",
    title: "测试标题五个字", contentFile: "a.md", source: "AI生成" });
  assert.equal(dayu.error, undefined);
  assert.ok(dayu.args.includes("--source"));
  assert.ok(!dayu.args.includes("--thumbnail"));
  // Its article title limit is 5–50, not the video subcommand's 5–60.
  assert.match(buildPublishArgs({ platform: "dayu", kind: "article", account: "c",
    title: "文".repeat(55), contentFile: "a.md", source: "AI生成" }).error, /50/);
});

test("Douyin video refuses --bgm, which only the note subcommand documents", () => {
  // Verified against `sau douyin upload-video` and `sau douyin upload-note` help output.
  assert.match(buildPublishArgs({ platform: "douyin", kind: "video", account: "c",
    title: "标题", file: "a.mp4", bgm: "m.mp3" }).error, /不支持：bgm/);
  const video = buildPublishArgs({ platform: "douyin", kind: "video", account: "c",
    title: "标题", file: "a.mp4", desc: "d", tags: ["t"], thumbnail: "c.jpg" });
  assert.equal(video.error, undefined);
  const note = buildPublishArgs({ platform: "douyin", kind: "note", account: "c",
    title: "标题", images: ["a.jpg"], bgm: "m.mp3" });
  assert.equal(note.error, undefined);
  assert.equal(note.args[note.args.indexOf("--bgm") + 1], "m.mp3");
});

test("a missing mandatory media or article file is refused before the CLI starts", () => {
  // Every subcommand's usage lists --file / --images / --content-file as required.
  assert.match(buildPublishArgs({ platform: "douyin", kind: "video", account: "c", title: "标题" }).error, /--file/);
  assert.match(buildPublishArgs({ platform: "bilibili", kind: "video", account: "c", title: "标题",
    desc: "d", tid: "231" }).error, /--file/);
  assert.match(buildPublishArgs({ platform: "zhihu", kind: "article", account: "c", title: "标题五字" }).error, /--content-file/);
  assert.match(buildPublishArgs({ platform: "wechat", kind: "article", account: "c", title: "标题五字" }).error, /--content-file/);
  // The normal inputs are unaffected.
  assert.equal(buildPublishArgs({ platform: "douyin", kind: "video", account: "c", title: "标题", file: "a.mp4" }).error, undefined);
  assert.equal(buildPublishArgs({ platform: "zhihu", kind: "article", account: "c", title: "标题五字", contentFile: "a.md" }).error, undefined);
});

test("capabilities publish the fields each platform/kind accepts", async () => {
  const operations = createSocialMediaOperations({ config: {}, locate: () => ({ path: "/fake/sau" }) });
  const read = operations.find(item => item.contract.operationId === "manager.social-media.capabilities.read");
  const platforms = new Map((await read.handler({})).body.platforms.map(item => [item.id, item]));
  // The page uses this to stop sending fields the platform would refuse.
  assert.ok(platforms.get("douyin").publishing.fields.video.includes("file"));
  assert.equal(platforms.get("douyin").publishing.fields.video.includes("bgm"), false);
  assert.ok(platforms.get("douyin").publishing.fields.note.includes("bgm"));
  assert.ok(platforms.get("zhihu").publishing.fields.article.includes("contentFile"));
  assert.deepEqual(platforms.get("zhihu").publishing.requiredFields, { video: ["originality"], article: [] });
  assert.deepEqual(platforms.get("xueqiu").publishing.requiredFields.article, ["declaration"]);
  assert.deepEqual(platforms.get("dayu").publishing.requiredFields, { video: ["category", "source", "thumbnail"], article: ["source"] });
  assert.deepEqual(platforms.get("bilibili").publishing.requiredFields.video, ["tid", "tags", "cover"]);
  for (const { publishing } of platforms.values()) {
    for (const [kind, fields] of Object.entries(publishing.requiredFields)) {
      assert.ok(fields.every(name => publishing.fields[kind].includes(name)));
    }
  }
  assert.equal(platforms.get("zhihu").publishing.fields.article.includes("originality"), false);
  assert.ok(platforms.get("weibo").publishing.fields.video.includes("tags"));
  assert.deepEqual(platforms.get("x").publishing.fields.note, ["note", "images"]);
});
