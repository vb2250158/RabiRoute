import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  buildCheckArgs, buildLoginArgs, buildPublishArgs, locateSocialMediaCli,
  allowedFields, requiredFields, savedCliAccounts, PUBLISH_KINDS, SOCIAL_PLATFORMS, SOCIAL_PLATFORM_IDS, supportsKind, isBrowserPlatform
} from "./socialPlatforms.mjs";
import {
  COLLECT_PLATFORMS, COLLECT_PLATFORM_IDS, collectPlatformSummary, collectUrlAllowed,
  readCollectTask, resolveCollectBaseUrl, submitCollectTask
} from "./socialCollect.mjs";
import { readYoutubePublicData } from "./youtubeData.mjs";
import { readTiktokDisplayData } from "./tiktokData.mjs";
import { createBilibiliInventory, hasBilibiliCredential, locateInventoryPython, runBilibiliSdk } from "./bilibiliInventory.mjs";
import { createLoginBridge } from "./sauLogin.mjs";
import { createBilibiliQrLogin } from "./bilibiliQrLogin.mjs";
import { createBilibiliSubmission } from "./bilibiliSubmission.mjs";
import { createBilibiliRemoval, createVerifiedDeletion } from "./bilibiliDeletion.mjs";
import { createYoutubeProfiles, savedYoutubeAccounts } from "./youtubeProfiles.mjs";

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
// Merge by platform, never by login identity. A messaging-only entry does not
// acquire a publishing command (and cannot enter SOCIAL_PLATFORM_IDS).
const PLATFORM_CATALOG = new Map(SOCIAL_PLATFORMS.map(({ id, title, kinds }) => [id, { id, title, kinds }]));
for (const { id, title } of COLLECT_PLATFORMS) {
  if (!PLATFORM_CATALOG.has(id)) PLATFORM_CATALOG.set(id, { id, title, kinds: [] });
}
for (const details of [
  { id: "bilibili", aliases: ["B站", "B 站", "哔站"], endpointType: "bilibili" },
  { id: "douyin", endpointType: "douyin", accountType: "enterprise", bridge: "douyin-personal" },
  { id: "xiaohongshu", aliases: ["小红书", "小红薯", "XHS"], endpointType: "xiaohongshu-miniapp", accountType: "miniapp", bridge: "xiaohongshu-personal" },
  { id: "wechat", aliases: ["公众号", "微信公众平台"], endpointType: "wechat-official-account" },
  { id: "tiktok", aliases: ["TikTok Business"], endpointType: "tiktok-business" },
  { id: "facebook-page", title: "Facebook Page", aliases: ["Facebook", "Messenger", "脸书"], endpointType: "facebook-messenger" },
  { id: "youtube", aliases: ["油管", "YouTube", "YouTube Studio", "YT"] },
  { id: "x", aliases: ["推特", "Twitter"] },
  { id: "tencent", aliases: ["视频号", "WeChat Channels"] }
]) {
  PLATFORM_CATALOG.set(details.id, { kinds: [], ...PLATFORM_CATALOG.get(details.id), ...details });
}

function messagingState(routeSnapshots, endpointType) {
  let routes;
  try { routes = endpointType ? routeSnapshots?.(endpointType) ?? [] : []; }
  catch { routes = null; }
  if (!Array.isArray(routes)) {
    return { endpointType, routes: 0, connectedRoutes: 0, authenticatedRoutes: 0, unavailable: true };
  }
  const instances = routes.filter(Boolean);
  const connected = instances.map(route => route.status?.messageAdapters?.[endpointType])
    .filter(runtime => runtime?.connected === true);
  return { endpointType, routes: instances.length, connectedRoutes: connected.length,
    authenticatedRoutes: connected.filter(runtime => runtime.authenticated === true).length };
}

const DATA_OPERATIONS = new Map([
  ["authorized-account", ["manager.bilibili.account.status.read", "manager.bilibili.account.read"]],
  ["authorized-video-metrics", ["manager.douyin.video-metrics.read"]],
  ["authorized-video-comments", ["manager.douyin.video-comments.list"]],
  ["weibo:posts", ["manager.weibo.posts.read"]],
  ["weibo:comments", ["manager.weibo.comments.read"]],
  ["public-link", ["manager.social-media.collect.submit", "manager.social-media.collect.task.read"]],
  ["youtube:video", ["manager.social-media.youtube.video.read"]],
  ["youtube:channel", ["manager.social-media.youtube.channel.read"]],
  ["youtube:comments", ["manager.social-media.youtube.comments.read"]],
  ["tiktok:profile", ["manager.social-media.tiktok.profile.read"]],
  ["tiktok:video", ["manager.social-media.tiktok.video.read"]],
  ["tiktok:videos", ["manager.social-media.tiktok.list.read"]]
]);

/**
 * Publishing is a real external write against the user's own social account.
 * The CLI has no dry-run mode, so a call names the exact platform, command and
 * inputs, and a timeout is reported as unknown rather than as a failure — the
 * post may already be live.
 */
export function createSocialMediaOperations(options = {}) {
  const timeoutMs = options.timeoutMs ?? 180_000;
  // Signing in waits on a human scanning a QR code, so it needs its own budget.
  const loginTimeoutMs = options.loginTimeoutMs ?? 300_000;
  // Browser uploads include verification, transcoding and cover processing. Do not
  // apply the short metadata/check deadline after the platform may already have accepted a post.
  const uploadTimeoutMs = options.uploadTimeoutMs ?? options.timeoutMs ?? 30 * 60_000;
  const run = options.run ?? ((command, args, runOptions = {}) => new Promise(resolve => {
    execFile(command, args, { windowsHide: runOptions.headed !== true, env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      timeout: runOptions.timeoutMs ?? timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, encoding: "utf8" },
      (error, stdout, stderr) => resolve({
        ok: !error,
        killed: error?.killed === true,
        stdout: String(stdout ?? "").slice(-4000),
        stderr: String(stderr ?? "").slice(-4000)
      }));
  }));
  const locate = options.locate ?? locateSocialMediaCli;
  // Collection runs against the user's own service; credentials come from the
  // plugin configuration and never from a request body.
  const collectConfig = () => {
    const config = options.config;
    const record = config && typeof config === "object" ? config : {};
    return { baseUrl: record.collectBaseUrl ?? record.baseUrl ?? "", apiKey: record.collectApiKey ?? record.apiKey ?? "" };
  };
  const fetchImpl = options.fetch ?? globalThis.fetch;
  /**
   * Bilibili inventory runs the SDK's own interpreter with a stdin payload, so it stays read-only
   * and the credential never appears in an argv. The module supplies its own bounded runner; a
   * second copy here would have to keep the same timeout and cleanup rules in step.
   */
  const readBilibiliInventory = options.bilibiliInventory ?? createBilibiliInventory({
    env: options.env, dataRoot: options.dataRoot ?? process.cwd()
  });
  // X has no CLI account file: its session belongs to the login-browser store, reached through
  // the optional service. Absent that plugin, X reports "not configured" instead of failing.
  const browserAccounts = options.browserAccounts;
  const readBrowserAccount = browserAccounts
    ? platform => browserAccounts.summary?.(platform) : undefined;
  // Resolve on demand so installing sau while the Manager runs also enables sign-in.
  const sauRuntime = (located = locate()) => {
    const bin = located.path ? path.dirname(located.path) : "";
    const root = bin ? path.resolve(bin, "..", "..") : "";
    const python = options.loginPython ?? (bin ? path.join(bin, process.platform === "win32" ? "python.exe" : "python") : "");
    const cookies = options.cookiesDir ?? (root ? path.join(root, "src", "cookies") : "");
    const loginAvailable = Boolean(options.loginSessions || options.loginPython ||
      (python && fs.existsSync(python) && fs.existsSync(path.join(root, "src", "conf.py"))));
    return { python, cookies, loginAvailable };
  };
  const youtube = options.youtubeProfiles ?? createYoutubeProfiles({
    env: options.env, dataRoot: options.dataRoot,
    resolvePython: () => {
      const runtime = sauRuntime();
      return runtime.loginAvailable ? runtime.python : "";
    }
  });
  const loginSessions = options.loginSessions ?? createLoginBridge({
    env: options.env,
    resolvePython: () => {
      const runtime = sauRuntime();
      return runtime.loginAvailable ? runtime.python : "";
    },
    resolveCookiesDir: () => sauRuntime().cookies,
    sessionLifetimeMs: loginTimeoutMs,
    startProcess: (file, args, input) => {
      const child = spawn(file, args, { windowsHide: false, stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
      child.stdin?.end(input);
      return child;
    }
  });
  /**
   * Bilibili's `sau login` shells out to biliup's interactive terminal, which is not installed
   * here and is not a QR flow. Its own passport QR API is driven directly so the unified login
   * entry can actually sign a Bilibili account in and save the credential check/submission use.
   */
  const bilibiliQr = options.bilibiliQrLogin ?? createBilibiliQrLogin({
    env: options.env, dataRoot: options.dataRoot ?? process.cwd(), sessionLifetimeMs: loginTimeoutMs,
    request: fetchImpl
  });
  const uploadBilibili = options.bilibiliSubmission ?? createBilibiliSubmission({
    env: options.env, dataRoot: options.dataRoot ?? process.cwd(),
    runScript: (file, args, input) => runBilibiliSdk(file, args, input, 30 * 60_000)
  });
  const deleteBilibili = createVerifiedDeletion({
    inventory: readBilibiliInventory,
    remove: options.bilibiliRemoval ?? createBilibiliRemoval({ env: options.env, dataRoot: options.dataRoot ?? process.cwd() })
  });
  // All three callers share one publisher. Claim the title before checking inventory so two
  // distinct delivery IDs cannot both pass a check while the first upload is in flight.
  const pendingTitles = new Set();
  async function submitBilibili(input, fromEndpoint = false) {
    const title = String(input.title ?? "").trim();
    const key = title.toLowerCase();
    const refuse = error => ({ submitted: false, uncertain: false, error, safeReason: error });
    if (pendingTitles.has(key)) return refuse("同名稿件正在投稿，请先核对原请求。");
    pendingTitles.add(key);
    try {
      if (fromEndpoint) {
        const { expectedUid } = input;
        if (!title || typeof expectedUid !== "string" || !/^[1-9][0-9]{0,15}$/.test(expectedUid)) {
          return refuse("缺少投稿账号 UID 或标题。");
        }
        const inventory = await readBilibiliInventory({ expectedUid, status: "all", page: 1, keyword: title, exhaustive: true });
        if (!inventory?.available || inventory.accountId !== expectedUid || !inventory.exhaustive
          || !Number.isSafeInteger(inventory.total) || inventory.total < 0 || inventory.scanned !== inventory.total) {
          return refuse("无法核实当前投稿账号的完整稿件列表。");
        }
        if (inventory.duplicate !== false || inventory.matches !== 0) return refuse("已有匹配标题的稿件，请先到创作中心核对。");
      }
      return await uploadBilibili(input);
    } finally {
      pendingTitles.delete(key);
    }
  }
  const youtubeKey = () => String((options.env ?? process.env).RABIROUTE_YOUTUBE_DATA_API_KEY ?? "").trim();
  const tiktokAccessToken = () => String((options.env ?? process.env).RABIROUTE_TIKTOK_DISPLAY_ACCESS_TOKEN ?? "").trim();

  const empty = { type: "object", additionalProperties: false };
  const ignored = { type: "object" };
  const string = { type: "string" };
  const bool = { type: "boolean" };
  const object = (properties, required = Object.keys(properties)) =>
    ({ type: "object", properties, required, additionalProperties: true });
  const json = schema => ({ mediaType: "application/json", schema });
  const failure = json(object({ code: { const: -1 }, error: string }));
  const integer = { type: "integer", minimum: 0 };
  const capability = object({
    id: string, title: string, aliases: { type: "array", items: string },
    publishing: object({ kinds: { type: "array", items: string }, toolAvailable: bool, officialKinds: { type: "array", items: string }, operationIds: { type: "array", items: string },
      tool: string, loginAvailable: bool, loginMethod: string,
      accounts: { type: "array", items: string, description: "Saved publishing aliases only. Check the selected account before use." },
      // Per-kind field lists so a caller (the page) can show only the inputs that this
      // platform/kind combination actually accepts, instead of learning from a refusal.
      requiredFields: { type: "object", additionalProperties: { type: "array", items: string } },
      fields: { type: "object", additionalProperties: { type: "array", items: string } } },
        ["kinds", "toolAvailable", "officialKinds", "operationIds", "fields", "requiredFields", "accounts"]),
    publicData: object({ methods: { type: "array", items: string }, configured: bool, configuredMethods: { type: "array", items: string }, operationIds: { type: "array", items: string } }),
    interactionOperationIds: { type: "array", items: string },
    privateMessages: object({ endpointType: { type: ["string", "null"] }, routes: integer, authenticatedRoutes: integer }),
    messageEndpoints: { type: "array", items: object({ endpointType: string, accountType: string, transport: string,
      routes: integer, connectedRoutes: integer, authenticatedRoutes: integer, unavailable: bool },
      ["endpointType", "accountType", "transport", "routes", "connectedRoutes", "authenticatedRoutes"]) }
  });
  const headers = Object.freeze({
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "cache-control": "no-store"
  });

  function definition(id, method, suffix, description, responses, handler, requestOptions = {}) {
    return {
      contract: {
        operationId: `manager.social-media.${id}`,
        aliases: [`social-media:${method}:/api/social-media/${suffix}`],
        contractVersion: "1.0.0",
        method,
        pathTemplate: `/api/social-media/${suffix}`,
        exposure: "public",
        transport: "http",
        description,
        request: {
          path: requestOptions.path ?? empty, query: requestOptions.query ?? ignored, headers: ignored,
          // `kind: "none"` is required by the catalog contract; only JSON bodies
          // may also carry `emptyValue` / `maxBytes`.
          body: requestOptions.body ?? { kind: "none" }
        },
        responses: {
          "400": failure, "401": failure, "403": failure, "404": failure, "409": failure, ...responses
        },
        effects: {
          mode: requestOptions.write ? "write" : "read",
          description: requestOptions.effects ?? "Read the local social-media capability directory; no network request and no browser action."
        },
        recovery: {
          strategy: requestOptions.write ? "inspect-original-state" : "repeatable-read",
          description: requestOptions.recovery ?? "Read the status again for current state."
        },
        validators: [{
          id: "local-cli-owner",
          description: "Only documented platforms and kinds run; the external CLI performs the account action under the user's own saved login. Manager never stores platform credentials."
        }]
      },
      handler: async input => {
        try {
          const payload = await handler(input);
          return { status: payload?.code === 0 ? 200 : 400, body: payload, headers };
        } catch (error) {
          return { status: 500, body: { code: -1, error: error instanceof Error ? error.message : String(error) }, headers };
        }
      }
    };
  }

  const operations = [
    definition("status.read", "GET", "status",
      "Report whether the social-media CLI is installed and which platforms and publication kinds it documents.",
      { "200": json(object({
        code: { const: 0 }, installed: bool, toolPath: string, toolSource: string,
        platforms: { type: "array", items: object({ id: string, title: string, notes: string, risk: string, kinds: { type: "array", items: string } }) },
        installHint: string, warnings: { type: "array", items: string }
      }, ["code", "installed", "platforms"])) },
      () => {
        const located = locate();
        return {
          code: 0,
          installed: Boolean(located.path),
          toolPath: located.path,
          toolSource: located.source,
          platforms: SOCIAL_PLATFORMS.map(item => ({
            id: item.id, title: item.title, notes: item.notes, risk: item.risk, kinds: [...item.kinds]
          })),
          installHint: located.path ? "" : "在 social-auto-upload 仓库根目录执行 uv pip install -e .",
          warnings: [
            "发布通过浏览器自动化和已保存的登录态完成，不是平台官方接口，存在 ToS 与封号风险。",
            "私信由平台消息端接入，查询平台能力以确认该平台对应的消息端。",
            "该 CLI 没有仅预览不发布的模式，调用即真实发布。"
          ]
        };
      }),
    definition("publish", "POST", "publish",
      "Publish one item to one documented platform through the external CLI. This is a real, irreversible account action.",
      { "200": json(object({ code: { const: 0 }, platform: string, command: string, output: string, channelId: string,
        bvid: string, aid: { type: ["integer", "null"] }, title: string },
        ["code", "platform", "command", "output"])) },
      async input => {
        const body = input?.body ?? {};
        const platform = String(body.platform ?? "");
        // The contract's empty-body sentinel must never reach the CLI.
        if (!platform.trim()) return { code: -1, error: "请求未指定平台。" };
        // X is browser-driven: its text/media go to the compose page, never to a CLI that has
        // no X subcommand. This keeps one publish entry for every platform.
        if (isBrowserPlatform(platform)) {
          if (!browserAccounts?.postX) {
            return { code: -1, error: "X 浏览器发布能力尚未加载，请确认浏览器登录插件已启用。" };
          }
          const media = Array.isArray(body.images) && body.images.length ? body.images
            : (body.file ? [body.file] : []);
          const text = String(body.note ?? body.desc ?? body.contentFile ?? body.title ?? "").trim();
          const posted = await browserAccounts.postX({ text, media });
          return posted.posted
            ? { code: 0, platform, command: "x post", output: String(posted.text ?? "").slice(0, 200) }
            : { code: -1, platform, command: "x post", output: "",
                error: String(posted.error ?? "X 发布未完成。") };
        }
        // Bilibili video is not served by `sau`: that path needs the biliup binary and cannot
        // express the fields this project requires (two covers, AI declaration, originality).
        // Route it to the SDK submission so the unified publish entry actually works.
        if (platform === "bilibili" && String(body.kind ?? "video") === "video") {
          const result = await submitBilibili({
            file: body.file, title: body.title, desc: body.desc, tid: body.tid, tags: body.tags,
            cover: body.cover ?? body.thumbnail, cover43: body.cover43, original: body.original,
            source: body.source, noReprint: body.noReprint, neutralMark: body.neutralMark,
            delayTime: body.delayTime
          });
          return result.submitted
            ? { code: 0, platform, command: "bilibili sdk submit", output: `已提交，BV 号：${result.bvid ?? ""}`,
                bvid: result.bvid, aid: result.aid ?? null, title: result.title ?? String(body.title ?? "").trim() }
            : { code: -1, platform, command: "bilibili sdk submit", output: "",
                error: `${String(result.error ?? "B 站投稿未完成。")}${result.uncertain ? "（结果未知，请到创作中心核对）" : ""}` };
        }
        const built = buildPublishArgs(body);
        if (built.error) return { code: -1, error: built.error };
        const located = locate();
        if (!located.path) return { code: -1, error: "未找到 social-auto-upload CLI，请先在仓库根目录安装。" };
        if (platform === "youtube" && youtube.managed(String(body.account ?? "").trim())) {
          if (String(body.schedule ?? "").trim()) return { code: -1, error: "专属 Chrome 频道暂不支持定时发布，请在 YouTube Studio 设置时间。" };
          if (body.tags != null && (!Array.isArray(body.tags) || body.tags.some(tag => typeof tag !== "string"))) {
            return { code: -1, error: "YouTube 标签应为文字列表。" };
          }
          const post = { title: String(body.title).trim(), desc: String(body.desc ?? "").trim(),
            file: String(body.file).trim(), tags: body.tags ?? [], thumbnail: String(body.thumbnail ?? "").trim(),
            playlist: String(body.playlist ?? "").trim(), visibility: String(body.visibility || "public") };
          if (!["public", "private", "unlisted"].includes(post.visibility)) return { code: -1, error: "YouTube 可见性无效。" };
          const uploaded = await youtube.publish(String(body.account).trim(), post);
          const info = { platform, command: "youtube studio publish" };
          return uploaded.ok
            ? { code: 0, ...info, output: "https://youtu.be/" + uploaded.videoId, channelId: uploaded.channelId }
            : { code: -1, ...info, output: "", error: uploaded.message, uncertain: uploaded.reason === "uncertain" };
        }
        const result = await run(located.path, built.args, { timeoutMs: uploadTimeoutMs });
        const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
        if (result.ok) return { code: 0, platform, command: built.command, output };
        return {
          code: -1,
          platform,
          command: built.command,
          output,
          ...(result.killed ? { uncertain: true } : {}),
          error: result.killed
            ? "发布超时，结果未知；请到该平台账号确认是否已经发出，不要直接重试。"
            : "发布失败，见 output。"
        };
      },
      {
        write: true,
        effects: "Run the external publishing CLI for one platform and one item under the user's own saved login session.",
        recovery: "Re-read the platform account before retrying; a timeout may have published already.",
        body: {
          kind: "json",
          schema: object({
            platform: string, kind: string, account: string, title: string,
            file: string, images: { type: "array", items: string }, contentFile: string,
            desc: string, note: string, digest: string, cover: string, source: string, theme: string,
            tid: string, thumbnail: string, bgm: string, headed: bool, headless: bool,
            // Platform-specific fields; each is accepted only where the CLI documents it.
            thumbnailLandscape: string, thumbnailPortrait: string, shortTitle: string, category: string,
            draft: bool, collection: string, videoMark: string, originality: string, playlist: string,
            visibility: string, sourceUrl: string, author: string, noBroadcast: bool,
            declaration: string, coverIndices: { type: "array", items: integer },
            tags: { type: "array", items: string }, schedule: string,
            // Bilibili's SDK path takes these directly; the CLI path has no equivalent.
            cover43: string, original: bool, noReprint: bool, neutralMark: string, delayTime: integer
          }, ["platform", "kind", "account", "title"]),
          // `emptyValue` itself must satisfy the schema, so it carries an explicit
          // refusal sentinel that the handler rejects instead of an empty object.
          emptyValue: { platform: "", kind: "", account: "", title: "" },
          allowAnyContentType: true,
          maxBytes: 64 * 1024
        }
      }),
    definition("login", "POST", "login",
      "Start the platform's browser sign-in as a session. The QR code and result are read back through login/status, so a multi-minute scan never holds an HTTP request open.",
      { "200": json(object({ code: { const: 0 }, platform: string, sessionId: string, state: string,
        qrcode: { type: ["object", "null"] }, message: string, accountFile: string,
        command: string, output: string, error: string, account: string, reusedWindow: bool, verifying: bool, channelId: string },
        ["code", "platform", "sessionId", "state", "qrcode", "message", "accountFile", "command", "output", "error"])) },
      async input => {
        const body = input?.body ?? {};
        const platform = String(body.platform ?? "");
        const account = String(body.account ?? "");
        // X has no CLI and no `sau` login: its sign-in is the browser login host owned by
        // login-browser, so the unified login entry routes there instead of falling back.
        if (isBrowserPlatform(platform)) {
          if (!browserAccounts?.startLogin) {
            return { code: -1, platform, command: "x login", output: "", error: "X 浏览器登录能力尚未加载。" };
          }
          const started = browserAccounts.startLogin(platform, account);
          return { code: 0, platform, sessionId: `${platform}:${account}`, state: started.state?.state ?? "starting",
            qrcode: null, message: started.state?.hint ?? "", accountFile: "", command: "x login",
            output: "", error: "" };
        }
        const built = buildLoginArgs(body);
        if (built.error) return { code: -1, error: built.error };
        // Bilibili has no QR flow in the CLI (it delegates to biliup's interactive terminal).
        // Its own passport QR API runs here instead, so the unified entry really signs in.
        if (platform === "bilibili") {
          const session = bilibiliQr.start({ account });
          if (!session.started) return { code: -1, platform, command: "bilibili qr login", output: "",
            error: session.error ?? "无法开始 B 站扫码登录。" };
          return { code: 0, platform, sessionId: session.sessionId, state: session.state,
            qrcode: session.qrcode, message: session.message, accountFile: session.accountFile,
            command: "bilibili qr login", output: "", error: "" };
        }
        // Long sign-in runs as a session: a synchronous call would hit the 30-second HTTP
        // budget before the user has time to scan the QR.
        if (platform === "youtube") {
          if (body.headless === true) return { code: -1, error: "YouTube 登录需要在系统 Chrome 窗口中手动完成。" };
          if (!youtube.available()) return { code: -1, error: "请检查本机 Google Chrome、社媒组件和数据目录。" };
          const active = youtube.start(account.trim());
          return { code: 0, ...active, command: "youtube studio login", output: "", error: "" };
        }
        const session = loginSessions.start({ platform, account,
          headless: body.headless === true });
        if (session.started) {
          return { code: 0, platform, sessionId: session.sessionId, state: session.state,
            qrcode: session.qrcode, message: session.message, accountFile: session.accountFile,
            command: built.command, output: "", error: "" };
        }
        // Platforms without a bridge (Bilibili's biliup terminal login) keep the CLI path.
        if (session.error && !/biliup|没有可驱动/.test(session.error)) {
          return { code: -1, platform, command: built.command, output: "",
            error: session.error };
        }
        const located = locate();
        if (!located.path) return { code: -1, error: "未找到 social-auto-upload CLI。" };
        const result = await run(located.path, built.args, { headed: body.headless !== true, timeoutMs: loginTimeoutMs });
        const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
        if (result.ok) return { code: 0, platform, command: built.command, output, error: "" };
        return { code: -1, platform, command: built.command, output,
          error: result.killed ? "登录等待超时；登录窗口已关闭，未保存登录态。" : "登录未完成，见 output。" };
      },
      {
        write: true,
        effects: "Start the platform's own browser sign-in so the user can scan or type credentials; Rabi stores no platform password.",
        recovery: "Read the session with login/status; re-run the check operation after it reports ready.",
        body: { kind: "json", schema: object({ platform: string, account: string, headless: bool,
          debug: bool, timeout: integer }, ["platform", "account"]), allowAnyContentType: true, maxBytes: 8 * 1024 }
      }),
    definition("login.status.read", "GET", "login/status",
      "Read one browser sign-in session: its state, QR code and saved account file.",
      { "200": json(object({ code: { const: 0 }, platform: string, account: string, state: string,
        qrcode: { type: ["object", "null"] }, message: string, accountFile: string,
        sessionId: string, reusedWindow: bool, verifying: bool, channelId: string },
        ["code", "platform", "account", "state", "qrcode", "message", "accountFile"])) },
      input => {
        const query = input?.query ?? {};
        const sessionId = String(query.sessionId ?? "");
        // A browser-platform session id is `platform:account`; its state lives in login-browser.
        const [prefix, ...rest] = sessionId.split(":");
        if (isBrowserPlatform(prefix) && browserAccounts?.loginState) {
          const state = browserAccounts.loginState(prefix, rest.join(":"));
          if (!state) return { code: -1, error: "登录会话已结束，请重新开始。" };
          return { code: 0, platform: prefix, account: rest.join(":"), state: state.state ?? "waiting",
            qrcode: null, message: state.message ?? state.hint ?? "", accountFile: "" };
        }
        if (prefix === "youtube") {
          const active = youtube.status(rest.join(":"));
          return active ? { code: 0, ...active } : { code: -1, error: "登录窗口已结束，请检查已保存的频道。" };
        }
        if (prefix === "bilibili") {
          const status = bilibiliQr.status(sessionId);
          if (!status) return { code: -1, error: "登录会话已结束，请重新开始。" };
          return { code: 0, platform: status.platform, account: status.account, state: status.state,
            qrcode: status.qrcode, message: status.message, accountFile: status.accountFile };
        }
        const status = loginSessions.status(sessionId);
        if (!status) return { code: -1, error: "登录会话已结束，请重新开始。" };
        return { code: 0, platform: status.platform, account: status.account, state: status.state,
          qrcode: status.qrcode, message: status.message, accountFile: status.accountFile };
      },
      { query: object({ sessionId: { type: "string", minLength: 1, maxLength: 200 } }, ["sessionId"]) }),
    definition("login.cancel", "DELETE", "login/cancel",
      "Stop a browser sign-in session and release its browser.",
      { "200": json(object({ code: { const: 0 }, cancelled: bool })) },
      async input => {
        const query = input?.query ?? {};
        const sessionId = String(query.sessionId ?? "");
        const [prefix, ...rest] = sessionId.split(":");
        if (isBrowserPlatform(prefix) && browserAccounts?.cancelLogin) {
          return { code: 0, cancelled: await browserAccounts.cancelLogin(prefix, rest.join(":")) };
        }
        if (prefix === "youtube") return { code: 0, cancelled: youtube.cancel(rest.join(":")) };
        if (prefix === "bilibili") return { code: 0, cancelled: bilibiliQr.cancel(sessionId) };
        return { code: 0, cancelled: loginSessions.cancel(sessionId) };
      },
      { query: object({ sessionId: { type: "string", minLength: 1, maxLength: 200 } }, ["sessionId"]) }),
    definition("check", "GET", "check",
      "Report whether the saved login session for one platform and account is still valid.",
      { "200": json(object({ code: { const: 0 }, platform: string, account: string, valid: bool, output: string,
        channelId: string, reason: string }, ["code", "platform", "account", "valid", "output"])) },
      async input => {
        const query = input?.query ?? {};
        const platform = String(query.platform ?? "");
        const account = String(query.account ?? "");
        // Bilibili is the one platform whose submissions do not go through `sau`'s biliup
        // session: they read the SDK credential, so `check` must ask the same place. Otherwise
        // a working account would report `invalid` forever.
        if (platform === "bilibili") {
          const root = options.dataRoot ?? process.cwd();
          if (!hasBilibiliCredential(root, options.env ?? process.env)) {
            return { code: 0, platform, account, valid: false, output: "没有本机 B 站查重/投稿凭据。" };
          }
          const inventory = await readBilibiliInventory({ status: "all", size: 1 });
          if (!inventory.available) {
            return { code: 0, platform, account, valid: false, output: String(inventory.reason ?? "B 站凭据校验失败。") };
          }
          const matches = !account || inventory.account === account || inventory.accountId === account;
          return { code: 0, platform, account, valid: matches,
            output: matches ? `账号 ${inventory.account} 凭据有效。` : `当前凭据属于 ${inventory.account}，与 ${account} 不符。` };
        }
        // X keeps its session in the login-browser store (there is no message endpoint or CLI
        // account file for it), so `check` reports that stored session instead of running sau.
        if (isBrowserPlatform(platform)) {
          const saved = readBrowserAccount ? await readBrowserAccount(platform) : undefined;
          if (!saved) {
            return { code: 0, platform, account, valid: false,
              output: "X 尚未登录，请先在社媒页完成一次浏览器登录。" };
          }
          return { code: 0, platform, account, valid: true,
            output: `X 已保存本机登录态（${saved.savedAt ?? "已保存"}）。` };
        }
        const built = buildCheckArgs(query);
        if (built.error) return { code: -1, error: built.error };
        if (platform === "youtube" && youtube.managed(account.trim())) {
          const state = await youtube.check(account.trim());
          return { code: 0, platform, account, valid: state.ok, output: state.message,
            ...(state.ok ? { channelId: state.channelId } : { reason: state.reason }) };
        }
        const located = locate();
        if (!located.path) return { code: -1, error: "未找到 social-auto-upload CLI。" };
        const result = await run(located.path, built.args);
        const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
        // The CLI signals validity through its exit code and a `valid`/`invalid` word; it does
        // not say whether the account was ever signed in. The session file it would have saved
        // answers that, so the caller learns a missing login instead of a bare `invalid`.
        const valid = result.ok && /\bvalid\b/.test(output) && !/\binvalid\b/.test(output);
        let detail = output;
        if (!valid && account) {
          const cookiesDir = sauRuntime(located).cookies;
          const accountFile = cookiesDir ? path.join(cookiesDir, `${platform}_${account}.json`) : "";
          if (accountFile && !fs.existsSync(accountFile)) {
            detail = `${output || "invalid"}（本机没有该账号的登录态，请先完成一次登录。）`;
          } else if (accountFile) {
            detail = `${output || "invalid"}（登录态已失效，请重新登录。）`;
          }
        }
        return { code: 0, platform: String(query.platform ?? ""), account: String(query.account ?? ""),
          valid, output: detail };
      },
      { query: object({ platform: string, account: string }, ["platform", "account"]) }),
    definition("platforms.read", "GET", "platforms",
      "List the publication kinds documented by the installed integration for each supported platform.",
      { "200": json(object({ code: { const: 0 }, platforms: { type: "array", items: object({ id: string, kinds: { type: "array", items: string } }) } })) },
      () => ({ code: 0, platforms: SOCIAL_PLATFORM_IDS.map(id => ({ id, kinds: PUBLISH_KINDS.filter(kind => supportsKind(id, kind)) })) })),
    definition("capabilities.read", "GET", "capabilities",
      "List platforms, search aliases, messaging, publishing, public data and saved publishing aliases. Saved aliases do not establish authentication.",
      { "200": json(object({ code: { const: 0 }, platforms: { type: "array", items: capability } })) },
      async () => {
        const cli = locate();
        const toolAvailable = Boolean(cli.path);
        const { loginAvailable, cookies } = sauRuntime(cli);
        const [accounts, channels] = await Promise.all([savedCliAccounts(cookies), savedYoutubeAccounts(options.dataRoot)]);
        accounts.set("youtube", [...new Set([...(accounts.get("youtube") ?? []), ...channels])]);
        const collectConfigured = !resolveCollectBaseUrl(collectConfig().baseUrl).error;
        const youtubeConfigured = Boolean(youtubeKey());
        const tiktokConfigured = Boolean(tiktokAccessToken());
        return { code: 0, platforms: [...PLATFORM_CATALOG.values()].map(({
          id, title, kinds, aliases = [], endpointType = null, accountType = "official", bridge
        }) => {
          const official = messagingState(options.routeSnapshots, endpointType);
          const messageEndpoints = endpointType ? [
            { ...official, accountType, transport: "platform" }
          ] : [];
          if (bridge) {
            // A bridge connection proves only local transport readiness. It cannot attest a platform login.
            messageEndpoints.push({ ...messagingState(options.routeSnapshots, bridge),
              accountType: "personal", transport: "bridge", authenticatedRoutes: 0 });
          }
          const methods = [];
          const configuredMethods = [];
          const addMethods = (newMethods, configured) => {
            methods.push(...newMethods);
            if (configured) configuredMethods.push(...newMethods);
          };
          if (COLLECT_PLATFORM_IDS.includes(id)) addMethods(["public-link"], collectConfigured);
          if (id === "douyin") addMethods(["authorized-video-metrics", "authorized-video-comments"], false);
          if (id === "bilibili") addMethods(["authorized-account"], false);
          if (id === "weibo") addMethods(["posts", "comments"], false);
          if (id === "youtube") addMethods(["video", "channel", "comments"], youtubeConfigured);
          if (id === "tiktok") addMethods(["profile", "video", "videos"], tiktokConfigured);
          const officialKinds = id === "bilibili" ? ["article"] : [];
          const publishOperations = [];
          // Bilibili video does not go through the CLI: `sau bilibili` needs the biliup binary,
          // and the full field set (two covers, AI declaration, originality) is only expressible
          // through the SDK submission. The capability catalog must name the operation that
          // actually works, not the CLI one that would fail.
          if (kinds.length && id !== "bilibili") publishOperations.push("manager.social-media.publish");
          if (id === "bilibili") {
            publishOperations.push("manager.social-media.bilibili.video.submit");
            publishOperations.push("manager.bilibili.article.submit");
          }
          let runtime = kinds.length ? { tool: "sau", toolAvailable, loginAvailable: toolAvailable && loginAvailable }
            : { toolAvailable: false, loginAvailable: false };
          if (isBrowserPlatform(id)) {
            runtime = { tool: "browser", toolAvailable: Boolean(browserAccounts?.postX), loginAvailable: Boolean(browserAccounts?.startLogin) };
          } else if (id === "youtube") {
            runtime = { ...runtime, loginAvailable: youtube.available(), loginMethod: "chrome-profile" };
          } else if (id === "bilibili") {
            runtime = { tool: "bilibili-sdk", loginAvailable: true,
              toolAvailable: Boolean(options.bilibiliSubmission || locateInventoryPython({ env: options.env })) };
          }
          const fields = Object.fromEntries(kinds.map(kind => [kind, allowedFields(id, kind) ?? []]));
          const required = Object.fromEntries(kinds.map(kind => [kind, requiredFields(id, kind)]));
          if (id === "bilibili") {
            // The unified form calls the SDK path above (thumbnail is an alias for cover).
            fields.video = ["file", "title", "desc", "tid", "tags", "cover", "thumbnail", "cover43",
              "original", "source", "noReprint", "neutralMark", "delayTime"];
            required.video = ["tid", "tags", "cover"];
          }
          return {
            id, title, aliases, publishing: { kinds: [...new Set([...kinds, ...officialKinds])],
              ...runtime, accounts: (accounts.get(id) ?? []).sort(),
              officialKinds, operationIds: publishOperations, fields, requiredFields: required },
            publicData: { methods, configured: configuredMethods.length > 0, configuredMethods, operationIds: methods.flatMap(method => DATA_OPERATIONS.get(id + ":" + method) ?? DATA_OPERATIONS.get(method) ?? []) },
            interactionOperationIds: id === "douyin" ? ["manager.douyin.video-comments.reply"] : [],
            privateMessages: { endpointType, routes: official.routes, authenticatedRoutes: official.authenticatedRoutes },
            messageEndpoints
          };
        }) };
      }),
    ...["video", "channel"].map(resource => definition(`youtube.${resource}.read`, "GET", `youtube/${resource}/:id`,
      `Read a public YouTube ${resource} and its available statistics by stable platform ID.`,
      { "200": json(object({ code: { const: 0 }, resource: { const: resource }, id: string, item: ignored })) },
      input => readYoutubePublicData({ resource, id: input?.path?.id, apiKey: youtubeKey(), fetch: fetchImpl, signal: input?.signal }),
      { path: object({ id: string }), effects: "Read public metadata from the official YouTube Data API using the locally configured API key." })),
    definition("youtube.comments.read", "GET", "youtube/video/:id/comments",
      "List published public comment threads on one YouTube video, with plain-text comments and pagination.",
      { "200": json(object({ code: { const: 0 }, videoId: string, threads: { type: "array", items: ignored }, nextPageToken: { type: ["string", "null"] } })) },
      input => readYoutubePublicData({ resource: "comments", id: input?.path?.id, pageToken: input?.query?.pageToken, apiKey: youtubeKey(), fetch: fetchImpl, signal: input?.signal }),
      { path: object({ id: string }), query: object({ pageToken: { type: "string", maxLength: 1024 } }, []), effects: "Read published video comments through the official YouTube Data API." }),
    ...[
      { resource: "profile", suffix: "profile", path: empty, query: empty, response: { profile: ignored }, description: "Read the authorized TikTok account's public profile." },
      { resource: "list", suffix: "videos", path: empty, query: object({ cursor: string }, []), response: { videos: { type: "array", items: ignored }, nextCursor: { type: ["string", "null"] } }, description: "List the authorized TikTok account's public videos and engagement statistics." },
      { resource: "video", suffix: "video/:id", path: object({ id: string }), query: empty, response: { video: ignored }, description: "Read one public TikTok video belonging to the authorized account." }
    ].map(({ resource, suffix, path, query, response, description }) => definition(`tiktok.${resource}.read`, "GET", `tiktok/${suffix}`,
      description, { "200": json(object({ code: { const: 0 }, ...response })) },
      input => readTiktokDisplayData({ resource, cursor: input?.query?.cursor, id: input?.path?.id, accessToken: tiktokAccessToken(), fetch: fetchImpl, signal: input?.signal }),
      { path, query, effects: "Read public content from the authorized account through the official TikTok Display API." })),
    definition("collect.status.read", "GET", "collect/status",
      "Report whether a collection service is configured and reachable; performs one read-only status call.",
      { "200": json(object({ code: { const: 0 }, configured: bool, reachable: bool, platforms: { type: "array", items: object({ id: string, title: string, notes: string }) }, detail: string })) },
      async () => {
        const { baseUrl, apiKey } = collectConfig();
        const resolved = resolveCollectBaseUrl(baseUrl);
        const platforms = COLLECT_PLATFORMS.map(item => ({ id: item.id, title: item.title, notes: item.notes }));
        if (resolved.error) return { code: 0, configured: false, reachable: false, platforms, detail: resolved.error };
        try {
          const response = await fetchImpl(`${resolved.url}/api/v1/system/status`, {
            method: "GET", headers: { ...(apiKey ? { "x-api-key": apiKey } : {}) }
          });
          return {
            code: 0, configured: true, reachable: response.ok, platforms,
            detail: response.ok ? "" : `采集服务返回 HTTP ${response.status}。`
          };
        } catch (error) {
          return { code: 0, configured: true, reachable: false, platforms,
            detail: `采集服务不可达：${error instanceof Error ? error.message : String(error)}` };
        }
      }),
    definition("collect.submit", "POST", "collect/parse",
      "Queue one Douyin or TikTok link on the user's collection service and return its task id. Read-only against public content.",
      { "200": json(object({ code: { const: 0 }, taskId: string, state: string })) },
      async input => {
        const body = input?.body ?? {};
        // Validate the caller's input before reporting missing configuration, so
        // an unusable link is named instead of blaming the service address.
        const allowed = collectUrlAllowed(body.url);
        if (!allowed.ok) return { code: -1, error: allowed.error };
        const { baseUrl, apiKey } = collectConfig();
        const resolved = resolveCollectBaseUrl(baseUrl);
        if (resolved.error) return { code: -1, error: resolved.error };
        const submitted = await submitCollectTask(fetchImpl, {
          baseUrl: resolved.url, apiKey, url: allowed.url, signal: input?.signal
        });
        if (!submitted.ok) return { code: -1, error: submitted.error };
        return { code: 0, taskId: submitted.taskId, state: submitted.state };
      },
      {
        write: true,
        effects: "Submit one public link to the user's own collection service; no platform account is used by Manager.",
        recovery: "Re-submitting creates another task; read the original task id first.",
        body: {
          kind: "json",
          schema: object({ url: string }, ["url"]),
          emptyValue: { url: "" },
          allowAnyContentType: true,
          maxBytes: 16 * 1024
        }
      }),
    definition("collect.task.read", "GET", "collect/task/:taskId",
      "Read one collection task. A finished task carries the collected public payload; a queued task must be polled again.",
      { "200": json(object({ code: { const: 0 }, taskId: string, state: string, pending: bool, data: { type: ["object", "null"] } })) },
      async input => {
        const taskId = String(input?.path?.taskId ?? "").trim();
        if (!taskId) return { code: -1, error: "缺少任务 ID。" };
        const { baseUrl, apiKey } = collectConfig();
        const resolved = resolveCollectBaseUrl(baseUrl);
        if (resolved.error) return { code: -1, error: resolved.error };
        const read = await readCollectTask(fetchImpl, { baseUrl: resolved.url, apiKey, taskId, signal: input?.signal });
        if (!read.ok) return { code: -1, error: read.error };
        return { code: 0, taskId: read.taskId, state: read.state, pending: read.pending === true, data: read.data ?? null };
      },
      { path: object({ taskId: string }) }),
    /**
     * Before publishing, the caller must be able to prove an edition is not already submitted.
     * The publishing CLI has no listing command, so this reads the creator centre instead.
     */
    definition("bilibili.inventory.read", "GET", "bilibili/inventory",
      "List this account's own Bilibili archives so a caller can check whether one edition already exists. Read-only.",
      { "200": json(object({ code: { const: 0 }, available: bool, status: string, page: integer, total: integer,
        pages: integer, scanned: integer, exhaustive: bool, matches: integer,
        account: string, accountId: string, drafts: { type: ["integer", "null"] },
        counts: { type: ["object", "null"] },
        duplicate: { type: ["boolean", "null"] },
        archives: { type: "array", items: object({ aid: { type: ["integer", "null"] }, bvid: string, title: string,
          status: string, createdAt: string, publishedAt: string, durationSeconds: integer }) },
        // Only present when the read could not be trusted; a successful read omits them.
        reason: { type: "string" }, hint: { type: "string" } },
        ["code", "available", "status", "page", "total", "pages", "scanned", "exhaustive", "matches",
          "account", "accountId", "drafts", "counts", "archives"])) },
      async input => {
        const query = input?.query ?? {};
        const inventory = await readBilibiliInventory({
          status: query.status, page: Number(query.page) || 1, size: Number(query.size) || 30,
          keyword: query.keyword, exhaustive: query.exhaustive === true || query.exhaustive === "true"
        });
        if (!inventory.available) {
          // Same shape as a successful read so a caller can always destructure it; `available:false`
          // plus `reason` is the only difference, and it must never read as "no duplicates".
          return { code: 0, available: false, status: "", page: 1, total: 0, pages: 0, scanned: 0,
            exhaustive: false, matches: 0, duplicate: null, account: "", accountId: "", drafts: null,
            counts: null, archives: [], reason: String(inventory.reason ?? "查重不可用"),
            hint: String(inventory.hint ?? "") };
        }
        return { code: 0, ...inventory,
          reason: "", hint: "" };
      },
      // Query-string values arrive as text, so these are declared as strings with a numeric
      // pattern rather than `integer`: an `integer` here rejects every real `size=30` call.
      { effects: "Read the signed-in creator's own Bilibili submissions and verify account identity.",
        query: object({ status: string, keyword: string,
        page: { type: "string", pattern: "^[1-9][0-9]{0,5}$" },
        size: { type: "string", pattern: "^[1-9][0-9]{0,2}$" },
        exhaustive: { type: "string", pattern: "^(?:true|false)$" } }, []) }),
    definition("bilibili.video.delete", "POST", "bilibili/videos/delete",
      "删除一条已确认的本人 B 站视频稿件。Delete an owned Bilibili submission after matching the account, both IDs and title.",
      { "200": json(object({ code: { const: 0 }, deleted: { const: true }, bvid: string, aid: integer,
          uncertain: bool, verificationRequired: bool, platformCode: integer })),
        "400": json(object({ code: { const: -1 }, deleted: bool, uncertain: bool, verificationRequired: bool,
          error: string, platformCode: { type: "integer" } }, ["code", "deleted", "uncertain", "verificationRequired", "error"])) },
      input => deleteBilibili(input?.body ?? {}),
      {
        write: true,
        effects: "Permanently delete one confirmed Bilibili video and check the creator inventory again.",
        recovery: "Read bilibili/inventory for the original UID, aid and BV number. Never retry an uncertain deletion automatically.",
        body: { kind: "json", maxBytes: 4096, schema: {
          ...object({ expectedUid: { type: "string", pattern: "^[1-9][0-9]{0,15}$" },
            aid: { type: "integer", minimum: 1 }, bvid: { type: "string", pattern: "^BV[a-zA-Z0-9]{10}$" },
            title: { type: "string", minLength: 1, maxLength: 200 } }),
          additionalProperties: false
        } }
      }),
    /**
     * The publishing CLI cannot express the fields this project requires for Bilibili (two-ratio
     * cover, AI declaration, originality/source, no-reprint), so this submits through the SDK
     * instead. It is a real, irreversible account action; an unknown outcome is reported, never
     * retried here.
     */
    definition("bilibili.video.submit", "POST", "bilibili/videos",
      "Submit one video to Bilibili with the full field set the platform requires. Real, irreversible action.",
      { "200": json(object({ code: { const: 0 }, submitted: bool, uncertain: bool, bvid: string,
        aid: { type: ["integer", "null"] }, title: string, tags: { type: "array", items: string },
        error: string, detail: string, hint: string })) },
      async input => {
        const body = input?.body ?? {};
        const result = await submitBilibili({
          file: body.file, title: body.title, desc: body.desc, tid: body.tid, tags: body.tags,
          cover: body.cover, cover43: body.cover43, original: body.original, source: body.source,
          noReprint: body.noReprint, neutralMark: body.neutralMark, delayTime: body.delayTime,
          expectedUid: body.expectedUid
        }, body.expectedUid !== undefined);
        if (result.submitted) {
          return { code: 0, submitted: true, uncertain: false, bvid: result.bvid, aid: result.aid ?? null,
            title: result.title ?? "", tags: result.tags ?? [], error: "", detail: "", hint: "" };
        }
        return { code: -1, submitted: false, uncertain: result.uncertain === true, bvid: "", aid: null,
          title: "", tags: [], error: String(result.error ?? "投稿未完成。"),
          detail: String(result.detail ?? "").slice(-600), hint: String(result.hint ?? "") };
      },
      {
        write: true,
        effects: "Upload one local video to Bilibili and submit it for review under the saved account.",
        recovery: "A timeout or uncertain result may have created a draft: read bilibili/inventory before retrying.",
        body: {
          kind: "json", maxBytes: 64 * 1024,
          schema: object({
            file: string, title: string, desc: string, tid: integer, cover: string, cover43: string,
            tags: { type: "array", items: string }, original: bool, source: string,
            noReprint: bool, neutralMark: string, delayTime: integer,
            expectedUid: { type: "string", pattern: "^[1-9][0-9]{0,15}$", description: "Pin the posting account and check the full inventory for duplicates." }
          }, ["file", "title", "tid", "cover", "tags"]),
          emptyValue: { file: "", title: "", tid: 0, cover: "", tags: [] },
          allowAnyContentType: true
        }
      })
  ];
  /**
   * A sign-in session owns a child process, so it must not outlive the plugin generation that
   * started it. The manager calls this when the generation is retired.
   */
  operations.shutdown = () => { loginSessions.shutdown(); bilibiliQr.shutdown(); youtube.shutdown(); };
  operations.submitBilibiliVideo = input => submitBilibili(input, true);
  return operations;
}
