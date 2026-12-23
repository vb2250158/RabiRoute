import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isAccountAlias } from "./socialPlatforms.mjs";

export const studioHome = "https://studio.youtube.com/";

// A browser owns this data. No passwords, cookie export, or access to the user's everyday profile.
export function youtubeRoot(dataRoot) {
  if (!dataRoot || !path.isAbsolute(dataRoot)) throw new Error("未配置本机社媒数据目录。");
  return path.join(dataRoot, "social-media", "youtube");
}

export function youtubeDirectory(dataRoot, account) {
  if (!isAccountAlias(account)) {
    throw new Error("YouTube 账号别名请用 1–64 个汉字、字母或数字，第二位起可用下划线和连字符。");
  }
  const id = createHash("sha256").update(account).digest("hex");
  return path.join(youtubeRoot(dataRoot), id);
}

export function findChrome(env = process.env, platform = process.platform, exists = fs.existsSync) {
  const candidates = platform === "win32"
    ? [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean)
      .map(root => path.join(root, "Google", "Chrome", "Application", "chrome.exe"))
    : platform === "darwin" ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];
  return candidates.find(file => path.isAbsolute(file) && exists(file));
}

// On Windows, a second launch can hand off to the original Chrome process and
// exit immediately. Chrome keeps its profile lock open without sharing writes.
// Check only the lock in this alias directory, never read or change its data.
export function isYoutubeWindowOpen(directory, platform = process.platform) {
  if (platform !== "win32") return false;
  const lock = path.join(directory, "browser", "lockfile");
  try {
    if (!fs.lstatSync(lock, { throwIfNoEntry: false })?.isFile()) return false;
    // Neither create nor truncate the file. An unlocked remnant is not a live window.
    fs.closeSync(fs.openSync(lock, fs.constants.O_RDWR));
    return false;
  } catch (error) {
    return error?.code === "EBUSY";
  }
}

export function openYoutubeWindow(browser, directory, run = spawn) {
  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  // Google sign-in is human-only. There is no automation connection during sign-in.
  return run(browser, [
    "--user-data-dir=" + path.join(directory, "browser"),
    "--no-first-run", "--no-default-browser-check", "--disable-background-mode",
    "--new-window", studioHome
  ], { windowsHide: false, shell: false, stdio: "ignore" });
}
