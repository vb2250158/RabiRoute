import fs from "node:fs";
import path from "node:path";

/**
 * Platforms the external `sau` CLI actually exposes, taken from its own CLI
 * documentation rather than guessed. Every entry publishes through browser
 * automation and a saved login session, never through an official write API.
 *
 * No platform here receives inbound events. Private messages and comment
 * ingestion have no lawful route on these platforms; the evidence is recorded in
 * docs/social-media-integration-assessment.md.
 */
export const SOCIAL_PLATFORMS = Object.freeze([
  { id: "bilibili", title: "哔哩哔哩", kinds: ["video"], accountFlag: "--account", notes: "视频发布；运行时自动准备 biliup", risk: "medium" },
  { id: "douyin", title: "抖音", kinds: ["video", "note"], accountFlag: "--account", notes: "视频与图文", risk: "high" },
  { id: "xiaohongshu", title: "小红书", kinds: ["video", "note"], accountFlag: "--account", notes: "视频与图文", risk: "high" },
  { id: "kuaishou", title: "快手", kinds: ["video", "note"], accountFlag: "--account", notes: "视频与图文", risk: "high" },
  { id: "tencent", title: "微信视频号", kinds: ["video"], accountFlag: "--account", notes: "仅视频", risk: "high" },
  { id: "wechat", title: "微信公众号", kinds: ["article"], accountFlag: "--account", notes: "图文；末步需管理员扫码", risk: "high" },
  { id: "weibo", title: "微博", kinds: ["video"], accountFlag: "--account", notes: "仅视频，标题最多 30 字", risk: "medium" },
  { id: "zhihu", title: "知乎", kinds: ["video", "article"], accountFlag: "--account", notes: "文章与视频", risk: "medium" },
  { id: "baijiahao", title: "百家号", kinds: ["video"], accountFlag: "--account", notes: "仅视频", risk: "high" },
  { id: "dayu", title: "大鱼号", kinds: ["video", "article"], accountFlag: "--account", notes: "视频与文章", risk: "high" },
  { id: "alipay", title: "支付宝生活号", kinds: ["video"], accountFlag: "--account", notes: "仅视频", risk: "high" },
  { id: "hupu", title: "虎扑", kinds: ["video"], accountFlag: "--account", notes: "仅视频，标题 4–40 字", risk: "high" },
  { id: "xueqiu", title: "雪球", kinds: ["article"], accountFlag: "--account", notes: "长文与配图", risk: "medium" },
  { id: "youtube", title: "YouTube", kinds: ["video"], accountFlag: "--account", notes: "视频；定时发布开发中", risk: "high" },
  { id: "facebook", title: "Facebook", kinds: ["video", "note"], accountFlag: "--account", notes: "个人主页视频与图文", risk: "high" },
  { id: "facebook-page", title: "Facebook Page", kinds: ["video", "note"], accountFlag: "--account", notes: "Meta Business Suite", risk: "high" }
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

export function locateSocialMediaCli(options = {}) {
  const onPath = findExecutableOnPath(["sau"], options);
  if (onPath) return { path: onPath, source: "path" };
  for (const candidate of toolBinCandidates(options)) {
    if (isTruthyFile(candidate)) return { path: candidate, source: "tool-bin" };
  }
  return { path: "", source: "" };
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
 * Build the real argv the CLI expects. Account and title are mandatory in the
 * upstream interface, so a missing one is refused here instead of failing after
 * a browser session has already started.
 */
export function buildPublishArgs(input) {
  const platform = String(input?.platform ?? "");
  const kind = String(input?.kind ?? "video");
  const summary = platformSummary(platform);
  if (!summary) return { error: "未声明该平台。" };
  if (!supportsKind(platform, kind)) return { error: `${summary.title} 不支持 ${kind} 发布。` };
  const account = String(input?.account ?? "").trim();
  if (!account) return { error: "缺少账号名（--account），该 CLI 每次发布都需要明确账号。" };
  const title = String(input?.title ?? "").trim();
  if (!title) return { error: "缺少标题（--title）。" };

  const args = [platform, `upload-${kind}`, "--account", account, "--title", title];
  if (kind === "note") {
    const images = (Array.isArray(input?.images) ? input.images : []).map(item => String(item ?? "").trim()).filter(Boolean);
    if (!images.length) return { error: "图文发布需要至少一张图片。" };
    args.push("--images", ...images);
    pushText(args, "--note", input?.note);
    pushText(args, "--desc", input?.desc);
  } else if (kind === "article") {
    const contentFile = String(input?.contentFile ?? "").trim();
    if (!contentFile) return { error: "文章发布需要内容文件（--content-file）。" };
    args.push("--content-file", contentFile);
    pushText(args, "--digest", input?.digest);
    pushText(args, "--cover", input?.cover);
    pushText(args, "--source", input?.source);
    pushText(args, "--theme", input?.theme);
  } else {
    const file = String(input?.file ?? "").trim();
    if (!file) return { error: "视频发布需要文件路径（--file）。" };
    args.push("--file", file);
    pushText(args, "--desc", input?.desc);
    pushText(args, "--video-mark", input?.videoMark);
  }
  pushList(args, "--tags", input?.tags);
  pushText(args, "--schedule", input?.schedule);
  return { args, command: `${platform} upload-${kind}` };
}
