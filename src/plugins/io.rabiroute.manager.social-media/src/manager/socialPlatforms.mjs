import fs from "node:fs";
import path from "node:path";

/**
 * Platforms the external `sau` CLI actually exposes, taken from its own CLI
 * documentation rather than guessed. Every entry publishes through browser
 * automation and a saved login session, never through an official write API.
 *
 * `kinds` and `login` below were verified against `sau <platform> --help`.
 * A platform that exposes no upload subcommand is NOT listed as publishable:
 * declaring `facebook`/`facebook-page` as video+note previously produced calls
 * the CLI cannot serve.
 *
 * This list describes the publishing tool only. Each message endpoint owns its
 * platform's inbound events and authentication independently.
 */
/**
 * X is published through a browser compose page, not the `sau` CLI, so it has no `sau`
 * subcommand and no `--account` flag. It is still a first-class social-media platform: login,
 * session storage and posting all belong to the same Manager. `browser` marks that split so no
 * code path accidentally hands X to the CLI.
 */
export const BROWSER_PLATFORM_IDS = Object.freeze(["x"]);

export function isBrowserPlatform(platform) {
  return BROWSER_PLATFORM_IDS.includes(platform);
}

export const SOCIAL_PLATFORMS = Object.freeze([
  { id: "bilibili", title: "哔哩哔哩", kinds: ["video"], accountFlag: "--account", notes: "视频发布；运行时自动准备 biliup", risk: "medium" },
  { id: "douyin", title: "抖音", kinds: ["video", "note"], accountFlag: "--account", notes: "视频与图文", risk: "high" },
  { id: "xiaohongshu", title: "小红书", kinds: ["video", "note"], accountFlag: "--account", notes: "视频与图文", risk: "high" },
  { id: "kuaishou", title: "快手", kinds: ["video", "note"], accountFlag: "--account", notes: "视频与图文", risk: "high" },
  { id: "tencent", title: "微信视频号", kinds: ["video"], accountFlag: "--account", notes: "仅视频；末步需手机确认", risk: "high" },
  { id: "wechat", title: "微信公众号", kinds: ["article"], accountFlag: "--account", notes: "图文；末步需管理员扫码", risk: "high" },
  { id: "weibo", title: "微博", kinds: ["video"], accountFlag: "--account", notes: "仅视频，标题最多 30 字", risk: "medium" },
  { id: "zhihu", title: "知乎", kinds: ["video", "article"], accountFlag: "--account", notes: "文章与视频", risk: "medium" },
  { id: "baijiahao", title: "百家号", kinds: ["video"], accountFlag: "--account", notes: "仅视频", risk: "high" },
  { id: "dayu", title: "大鱼号", kinds: ["video", "article"], accountFlag: "--account", notes: "视频与文章", risk: "high" },
  { id: "alipay", title: "支付宝生活号", kinds: ["video"], accountFlag: "--account", notes: "仅视频", risk: "high" },
  { id: "hupu", title: "虎扑", kinds: ["video"], accountFlag: "--account", notes: "仅视频，标题 4–40 字", risk: "high" },
  { id: "xueqiu", title: "雪球", kinds: ["article"], accountFlag: "--account", notes: "长文与配图", risk: "medium" },
  { id: "youtube", title: "YouTube", kinds: ["video"], accountFlag: "--account", notes: "视频", risk: "high" },
  // X has no `sau` subcommand or `--account`; login, saved session and posting are all browser-driven.
  { id: "x", title: "X", kinds: ["note"], accountFlag: "", notes: "文字与媒体；浏览器投稿页驱动，无 CLI", risk: "high" }
]);

export const SOCIAL_PLATFORM_IDS = Object.freeze(SOCIAL_PLATFORMS.map(item => item.id));

/** Publication kinds this CLI names in its subcommands. */
export const PUBLISH_KINDS = Object.freeze(["video", "note", "article"]);

export function platformSummary(platform) {
  return SOCIAL_PLATFORMS.find(item => item.id === platform);
}

/** A platform supports a kind only when the CLI documents that subcommand. */
export function supportsKind(platform, kind) {
  const summary = platformSummary(platform);
  return Boolean(summary && PUBLISH_KINDS.includes(kind) && summary.kinds.includes(kind));
}

function isTruthyFile(candidate) {
  try { return fs.statSync(candidate).isFile(); } catch { return false; }
}

/**
 * Scans PATH without spawning anything: discovery must never execute the tool
 * and must stay cheap enough to run from a status read.
 */
export function findExecutableOnPath(names, options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const configuredPath = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const separator = platform === "win32" ? ";" : ":";
  const extensions = platform === "win32"
    ? (env.PATHEXT?.split(";").filter(Boolean) ?? [".EXE", ".CMD", ".BAT", ".COM"])
      .map(item => item.startsWith(".") ? item.toLowerCase() : `.${item.toLowerCase()}`)
    : [""];
  for (const entry of configuredPath.split(separator)) {
    const directory = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!directory) continue;
    for (const name of names) {
      for (const extension of extensions) {
        const candidate = path.join(directory, `${name}${extension}`);
        if (isTruthyFile(candidate)) return candidate;
      }
    }
  }
  return "";
}

export function toolBinCandidates(options = {}) {
  const env = options.env ?? process.env;
  const homedir = options.homedir ?? process.env.USERPROFILE ?? process.env.HOME ?? "";
  const binDir = env.UV_TOOL_BIN_DIR?.trim() || path.join(homedir, ".local", "bin");
  const names = process.platform === "win32" ? ["sau.exe", "sau.cmd", "sau"] : ["sau"];
  return names.map(name => path.join(binDir, name));
}

/**
 * The component-managed install Rabi provisions itself.
 *
 * `sau` needs its own Python 3.10–3.12 interpreter, so Rabi keeps it in a private virtual
 * environment instead of touching whatever Python the host happens to expose. This location is
 * checked before PATH so a stale global install cannot silently win.
 */
export function componentCandidates(options = {}) {
  const env = options.env ?? process.env;
  const root = env.RABIROUTE_COMPONENT_ROOT?.trim()
    || path.join(env.LOCALAPPDATA ?? env.USERPROFILE ?? "", "RabiRoute", "components");
  const venv = path.join(root, "sau", ".venv");
  const names = process.platform === "win32" ? ["sau.exe", "sau.cmd"] : ["sau"];
  return names.map(name => path.join(venv, process.platform === "win32" ? "Scripts" : "bin", name));
}

export function locateSocialMediaCli(options = {}) {
  for (const candidate of componentCandidates(options)) {
    if (isTruthyFile(candidate)) return { path: candidate, source: "component" };
  }
  const onPath = findExecutableOnPath(["sau"], options);
  if (onPath) return { path: onPath, source: "path" };
  for (const candidate of toolBinCandidates(options)) {
    if (isTruthyFile(candidate)) return { path: candidate, source: "tool-bin" };
  }
  return { path: "", source: "" };
}

// User-facing suggestions must be single aliases, never paths or raw file names.
export function isAccountAlias(account) {
  return typeof account === "string" && /^[a-zA-Z0-9\p{Script=Han}][a-zA-Z0-9\p{Script=Han}_-]{0,63}$/u.test(account);
}

function invalidPersonalAlias(platform, account) {
  return (platform === "douyin" || platform === "xiaohongshu" || platform === "youtube") && !isAccountAlias(account);
}

/** List names only. A saved file is never proof of authentication. */
export async function savedCliAccounts(cookiesDir) {
  const accounts = new Map();
  if (!cookiesDir) return accounts;
  let files;
  try { files = await fs.promises.readdir(cookiesDir, { withFileTypes: true }); }
  catch { return accounts; } // First sign-in or an unavailable component.
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith(".json")) continue;
    const split = file.name.indexOf("_");
    if (split < 1) continue;
    const platform = file.name.slice(0, split);
    // Bilibili uses a single SDK credential. X uses the browser login service.
    if (!platformSummary(platform)?.accountFlag || platform === "bilibili") continue;
    const alias = file.name.slice(split + 1, -5);
    if (!isAccountAlias(alias)) continue;
    if (!accounts.has(platform)) accounts.set(platform, []);
    accounts.get(platform).push(alias);
  }
  return accounts;
}

function pushText(args, flag, value) {
  const text = String(value ?? "").trim();
  if (text) args.push(flag, text);
}

function pushList(args, flag, values) {
  const items = (Array.isArray(values) ? values : []).map(item => String(item ?? "").trim()).filter(Boolean);
  if (items.length) args.push(flag, ...items);
}

/**
 * Per-platform argument rules the CLI itself enforces.
 *
 * Every entry here was read from `sau <platform> upload-<kind> --help`, not assumed. Checking
 * locally means a bad request fails before a browser session, an upload and a real post.
 *
 * `flags` is the exact set that platform's subcommand accepts; a field outside it is refused
 * rather than silently dropped, because a silently dropped AI declaration or cover is a
 * compliance problem, not a cosmetic one.
 */
export const PUBLISH_RULES = Object.freeze({
  bilibili: Object.freeze({
    titleMax: 80, requires: ["desc", "tid"], numeric: ["tid"],
    flags: ["file", "title", "desc", "tid", "tags", "thumbnail", "schedule"]
  }),
  // `--bgm` belongs to `douyin upload-note` only (verified against the CLI help); the video
  // subcommand rejects it as an unrecognized argument, so it must not be offered here.
  douyin: Object.freeze({ titleMax: 80, flags: ["file", "title", "desc", "tags", "thumbnail", "schedule"] }),
  xiaohongshu: Object.freeze({ titleMax: 20, flags: ["file", "title", "desc", "tags", "thumbnail", "schedule"] }),
  kuaishou: Object.freeze({ titleMax: 80, flags: ["file", "title", "desc", "tags", "thumbnail", "collection", "schedule"] }),
  tencent: Object.freeze({
    titleMax: 80,
    // The Channels uploader takes two covers and an explicit original-content category.
    flags: ["file", "title", "desc", "tags", "thumbnailLandscape", "thumbnailPortrait",
      "shortTitle", "category", "draft", "collection", "schedule"]
  }),
  weibo: Object.freeze({ titleMax: 30, flags: ["file", "title", "desc", "tags", "thumbnail", "collection"] }),
  zhihu: Object.freeze({
    titleMin: 5, titleMax: 50,
    // `--originality` is required, not optional: the subcommand refuses to run without it.
    requires: ["originality"],
    flags: ["file", "title", "desc", "category", "videoMark", "originality", "schedule"]
  }),
  youtube: Object.freeze({
    titleMax: 100, flags: ["file", "title", "desc", "tags", "thumbnail", "playlist", "visibility", "schedule"]
  }),
  baijiahao: Object.freeze({ titleMax: 80, flags: ["file", "title", "desc", "tags", "thumbnail", "collection"] }),
  dayu: Object.freeze({
    titleMin: 5, titleMax: 60,
    // Dayu requires the category, the declaration and a cover for video.
    requires: ["category", "source", "thumbnail"],
    flags: ["file", "title", "desc", "tags", "category", "source", "sourceUrl", "thumbnail", "schedule"]
  }),
  alipay: Object.freeze({ titleMax: 80, flags: ["file", "title", "desc", "tags", "thumbnail", "collection"] }),
  hupu: Object.freeze({ titleMin: 4, titleMax: 40, flags: ["file", "title", "desc", "tags", "thumbnail", "schedule"] }),
  xueqiu: Object.freeze({ titleMax: 100, flags: ["contentFile", "title", "cover", "visibility", "declaration"] })
});

/** Article-only subcommand flags. */
const ARTICLE_FLAGS = Object.freeze({
  zhihu: Object.freeze(["contentFile", "title", "schedule"]),
  wechat: Object.freeze(["contentFile", "title", "digest", "author", "cover", "originality", "noBroadcast"]),
  xueqiu: Object.freeze(["contentFile", "title", "cover", "visibility", "declaration"]),
  dayu: Object.freeze(["contentFile", "title", "theme", "source", "sourceUrl", "author", "coverIndices", "schedule"])
});

/** Article subcommands whose declaration flags are mandatory. */
const ARTICLE_REQUIRES = Object.freeze({
  xueqiu: Object.freeze(["declaration"]),
  dayu: Object.freeze(["source"])
});

/**
 * Article titles follow the article subcommand's own limits, which differ from the video
 * subcommand's (Zhihu article allows 100 characters, video only 50; Dayu article is 5–50).
 */
const ARTICLE_TITLE = Object.freeze({
  zhihu: Object.freeze({ titleMin: 1, titleMax: 100 }),
  wechat: Object.freeze({ titleMax: 64 }),
  xueqiu: Object.freeze({ titleMax: 100 }),
  dayu: Object.freeze({ titleMin: 5, titleMax: 50 })
});

/** Note (image post) subcommand flags. */
const NOTE_FLAGS = Object.freeze({
  douyin: Object.freeze(["images", "title", "note", "notef", "tags", "bgm", "schedule"]),
  xiaohongshu: Object.freeze(["images", "title", "note", "tags", "schedule"]),
  kuaishou: Object.freeze(["images", "title", "note", "tags", "schedule"]),
  // X posts text plus up to four media items through its compose page; there is no CLI account
  // or title field, so only the fields the browser publisher actually reads are listed.
  x: Object.freeze(["note", "images"])
});

const FLAG_NAMES = Object.freeze({
  file: "--file", images: "--images", title: "--title", desc: "--desc", tid: "--tid",
  tags: "--tags", thumbnail: "--thumbnail", thumbnailLandscape: "--thumbnail-landscape",
  thumbnailPortrait: "--thumbnail-portrait", shortTitle: "--short-title", category: "--category",
  draft: "--draft", collection: "--collection", schedule: "--schedule", note: "--note",
  notef: "--notef", bgm: "--bgm", videoMark: "--video-mark", originality: "--originality",
  playlist: "--playlist", visibility: "--visibility", source: "--source", sourceUrl: "--source-url",
  contentFile: "--content-file", digest: "--digest", author: "--author", cover: "--cover",
  noBroadcast: "--no-broadcast", theme: "--theme", coverIndices: "--cover-indices",
  declaration: "--declaration", headed: "--headed", headless: "--headless"
});

/** Flags that take no value. */
const SWITCHES = Object.freeze(new Set(["draft", "noBroadcast", "headed", "headless", "showOptions", "prepareOnly"]));

/**
 * Fields a caller may pass per publication kind.
 *
 * Returns null when the platform does not publish that kind at all, so a caller cannot read a
 * plausible field list for a combination the CLI would refuse.
 */
export function allowedFields(platform, kind) {
  if (!supportsKind(platform, kind)) return null;
  if (kind === "note") return NOTE_FLAGS[platform] ?? null;
  if (kind === "article") return ARTICLE_FLAGS[platform] ?? null;
  return PUBLISH_RULES[platform]?.flags ?? null;
}

// Additional mandatory flags depend on the CLI subcommand. Article and video
// requirements differ even for the same platform (for example, Zhihu).
export function requiredFields(platform, kind) {
  if (kind === "article") return ARTICLE_REQUIRES[platform] ?? [];
  return PUBLISH_RULES[platform]?.requires ?? [];
}

/**
 * Build the real argv the CLI expects. Account and title are mandatory in the
 * upstream interface, so a missing one is refused here instead of failing after
 * a browser session has already started.
 */
export function buildPublishArgs(input) {
  const platform = String(input?.platform ?? "");
  const kind = String(input?.kind ?? "video");
  const summary = platformSummary(platform);
  if (!summary) return { error: "未声明该平台。" };
  if (isBrowserPlatform(platform)) {
    // X has no `sau` subcommand to build argv for; the publish operation routes it to the
    // browser publisher instead of reaching this CLI builder.
    return { error: `${summary.title} 由浏览器投稿页发布，不经过命令行；请使用 publish 操作。` };
  }
  if (!supportsKind(platform, kind)) return { error: `${summary.title} 不支持 ${kind} 发布。` };
  const account = String(input?.account ?? "").trim();
  if (!account) return { error: "缺少账号名（--account），该 CLI 每次发布都需要明确账号。" };
  if (invalidPersonalAlias(platform, input.account)) return { error: "账号别名（--account）格式无效。" };
  const title = String(input?.title ?? "").trim();
  if (!title) return { error: "缺少标题（--title）。" };

  const rules = PUBLISH_RULES[platform] ?? {};
  const titleRules = kind === "article" ? { ...rules, ...(ARTICLE_TITLE[platform] ?? {}) } : rules;
  const titleLength = [...title].length;
  if (titleRules.titleMin && titleLength < titleRules.titleMin) return { error: `${summary.title} 标题至少 ${titleRules.titleMin} 个字。` };
  if (titleRules.titleMax && titleLength > titleRules.titleMax) return { error: `${summary.title} 标题最多 ${titleRules.titleMax} 个字。` };
  for (const name of requiredFields(platform, kind)) {
    if (!String(input?.[name] ?? "").trim()) return { error: `${summary.title} 发布需要 ${FLAG_NAMES[name]}。` };
  }

  // Every subcommand's usage lists one mandatory media/text argument: `--file` for
  // video, `--images` for a note, `--content-file` for an article. Catch the missing one here
  // so the caller never starts a browser session only for argparse to refuse later.
  if (kind === "video" && !String(input?.file ?? "").trim()) {
    return { error: `${summary.title} 视频发布需要 --file。` };
  }
  if (kind === "article" && !String(input?.contentFile ?? "").trim()) {
    return { error: `${summary.title} 文章发布需要 --content-file。` };
  }

  const allowed = allowedFields(platform, kind);
  if (!allowed) return { error: `${summary.title} 不支持 ${kind} 发布的命令形态。` };
  // A field this subcommand cannot express must fail loudly: dropping an AI declaration or a
  // second cover would change what gets published without the caller noticing.
  const unsupported = Object.keys(input).filter(key => {
    if (["platform", "kind", "account", "title"].includes(key)) return false;
    if (input[key] === undefined || input[key] === null || input[key] === "") return false;
    if (Array.isArray(input[key]) && input[key].length === 0) return false;
    return !allowed.includes(key) && FLAG_NAMES[key] !== undefined;
  });
  if (unsupported.length) {
    return { error: `${summary.title} 的 ${kind} 发布不支持：${unsupported.join("、")}。` };
  }

  const args = [platform, `upload-${kind}`, "--account", account];
  // `--images` is variadic, so it has to precede single-value flags.
  if (kind === "note") {
    const images = (Array.isArray(input?.images) ? input.images : []).map(item => String(item ?? "").trim()).filter(Boolean);
    if (!images.length) return { error: "图文发布需要至少一张图片。" };
    args.push("--images", ...images);
  }
  args.push("--title", title);
  for (const name of allowed) {
    if (name === "title" || name === "images") continue;
    const flag = FLAG_NAMES[name];
    if (!flag) continue;
    if (SWITCHES.has(name)) {
      if (input?.[name] === true) args.push(flag);
      continue;
    }
    if (name === "tags") {
      const tags = (Array.isArray(input?.tags) ? input.tags : String(input?.tags ?? "").split(","))
        .map(item => String(item ?? "").trim()).filter(Boolean);
      if (tags.length) args.push("--tags", tags.join(","));
      continue;
    }
    if (name === "coverIndices") {
      const indices = (Array.isArray(input?.coverIndices) ? input.coverIndices : [])
        .map(item => String(item ?? "").trim()).filter(item => /^[0-9]+$/.test(item));
      if (indices.length) args.push(flag, ...indices);
      continue;
    }
    const value = String(input?.[name] ?? "").trim();
    if (!value) continue;
    if (rules.numeric?.includes(name) && !/^[0-9]+$/.test(value)) {
      return { error: `${summary.title} 的 ${flag} 必须是数字。` };
    }
    args.push(flag, value);
  }
  return { args, command: `${platform} upload-${kind}` };
}

/**
 * Login signatures differ by platform family. Read from `sau <platform> login --help`:
 *
 * - `headed`: accepts `--headed`/`--headless`; the platform rejects headless sign-in, so headed
 *   is the default and the user sees the QR code.
 * - `timeout`: no visibility switch; it opens a window and waits `--timeout` seconds.
 * - `biliup`: delegates to the `biliup` binary, which needs a local interactive terminal, so it
 *   only accepts `--account`. Passing `--headed` here is an `unrecognized arguments` error.
 */
const LOGIN_FAMILY = Object.freeze({
  bilibili: "biliup",
  zhihu: "timeout", wechat: "timeout", xueqiu: "timeout", dayu: "timeout",
  douyin: "headed", xiaohongshu: "headed", kuaishou: "headed", tencent: "headed",
  weibo: "headed", youtube: "headed", baijiahao: "headed", alipay: "headed", hupu: "headed"
});

/**
 * `sau <platform> login` opens its own browser and saves the session locally.
 * Rabi starts it, waits for the real result and never parses the QR itself, so
 * a platform changing its login page cannot break Rabi's credentials.
 */
export function buildLoginArgs(input) {
  const platform = String(input?.platform ?? "");
  const summary = platformSummary(platform);
  if (!summary) return { error: "未声明该平台。" };
  const account = String(input?.account ?? "").trim();
  if (!account) return { error: "缺少账号名（--account）。" };
  if (invalidPersonalAlias(platform, input.account)) return { error: "账号别名（--account）格式无效。" };
  const args = [platform, "login", "--account", account];
  const family = LOGIN_FAMILY[platform] ?? "headed";
  if (family === "biliup") {
    // biliup owns its terminal and has no visibility or timeout flags.
    if (input?.headless === true) return { error: `${summary.title} 登录由 biliup 接管，不接受 --headless。` };
    return { args, command: `${platform} login` };
  }
  if (family === "timeout") {
    const timeout = Number(input?.timeout);
    if (Number.isInteger(timeout) && timeout > 0) args.push("--timeout", String(timeout));
    if (input?.headless === true) return { error: `${summary.title} 登录需要可见窗口，不接受 --headless。` };
    return { args, command: `${platform} login` };
  }
  // Headed is the default on purpose: these platforms reject headless sign-in.
  args.push(input?.headless === true ? "--headless" : "--headed");
  if (input?.debug === true) args.push("--debug");
  return { args, command: `${platform} login` };
}

/**
 * `sau <platform> check --account X` prints `valid` or `invalid` and exits 0/1.
 * Every platform requires the account, so a missing one is refused here rather
 * than surfacing as a CLI usage error.
 */
export function buildCheckArgs(input) {
  const platform = String(input?.platform ?? "");
  if (!platformSummary(platform)) return { error: "未声明该平台。" };
  const account = String(input?.account ?? "").trim();
  if (!account) return { error: "缺少账号名（--account）。" };
  if (invalidPersonalAlias(platform, input.account)) return { error: "账号别名（--account）格式无效。" };
  return { args: [platform, "check", "--account", account], command: `${platform} check` };
}
