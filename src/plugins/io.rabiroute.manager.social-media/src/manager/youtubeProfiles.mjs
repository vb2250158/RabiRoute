import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { findChrome, isYoutubeWindowOpen, openYoutubeWindow, youtubeDirectory, youtubeRoot } from "./youtubeWindow.mjs";
import { runStudio } from "./youtubeStudio.mjs";

const messages = {
  runtime: "未能启动 YouTube Studio 核验，请检查社媒组件的 Python 和浏览器依赖。",
  start: "无法打开频道资料。请关闭此账号的专属 Chrome 窗口后再检查登录态。",
  busy: "该账号正被使用，请关闭专属 Chrome 窗口后再检查登录态。",
  signin: "尚未登录或登录已过期。请在专属 Chrome 中手动登录 YouTube Studio。",
  channel: "没有进入频道后台。请在专属 Chrome 中选择已开通的频道，进入 YouTube Studio 后关闭该窗口。",
  changed: "当前频道与上次确认的频道不同，已停止投稿。请重新登录并选择要使用的频道。",
  network: "YouTube Studio 连接失败，已保留登录资料。请检查网络后重新检查登录态。",
  timeout: "核验 YouTube Studio 超时，请检查网络并关闭专属窗口后重试。",
  uncertain: "未收到 YouTube 视频链接，请先在 Studio 内容列表核对，切勿直接重投。"
};
const complete = channel => "已核验 YouTube 频道 " + channel + "。";
const failed = reason => {
  const key = Object.hasOwn(messages, reason) ? reason : "runtime";
  return { ok: false, reason: key, message: messages[key] };
};
const isChannel = id => typeof id === "string" && /^UC[\w-]{22}$/.test(id);
const record = directory => path.join(directory, "channel.json");
function readChannel(directory) {
  try {
    const channel = JSON.parse(fs.readFileSync(record(directory), "utf8")).channelId;
    return isChannel(channel) ? channel : "";
  } catch { return ""; }
}
function bindChannel(directory, channelId, account) {
  const file = record(directory);
  const temp = file + "." + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify({ channelId, account }), { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

/** Only inspect verified channel bindings, never the browser profiles. Older
 * bindings have no recoverable alias until the next explicit sign-in. */
export async function savedYoutubeAccounts(dataRoot) {
  if (!dataRoot) return [];
  let root, folders;
  try {
    root = youtubeRoot(dataRoot);
    folders = await fs.promises.readdir(root, { withFileTypes: true });
  } catch { return []; }
  const accounts = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !/^[a-f0-9]{64}$/.test(folder.name)) continue;
    const dir = path.join(root, folder.name);
    const file = record(dir);
    try {
      const info = await fs.promises.lstat(file);
      if (!info.isFile() || info.size > 1024) continue;
      const { account, channelId } = JSON.parse(await fs.promises.readFile(file, "utf8"));
      if (account && isChannel(channelId) && youtubeDirectory(dataRoot, account) === dir) accounts.push(account);
    } catch { /* A new, malformed or inaccessible profile cannot identify another account. */ }
  }
  return accounts;
}

/** The sign-in window is owned by the human. The only hand-off is closing the dedicated
 * window. An interrupted sign-in never falls back to another channel or legacy login. */
export function createYoutubeProfiles(options) {
  const sessions = new Map();
  const using = new Set();
  const browser = options.findChrome ?? (() => findChrome(options.env));
  const open = options.openWindow ?? openYoutubeWindow;
  const isOpen = options.isWindowOpen ?? isYoutubeWindowOpen;
  const invoke = options.runStudio ?? runStudio;
  const directory = account => youtubeDirectory(options.dataRoot, account);
  const managed = account => Boolean(sessions.has(account) || (options.dataRoot && fs.existsSync(directory(account))));
  const status = account => {
    const session = sessions.get(account);
    if (!session) return undefined;
    return { platform: "youtube", account, sessionId: "youtube:" + account, state: session.state,
      message: session.message, qrcode: null, accountFile: "",
      ...(session.channelId ? { channelId: session.channelId } : {}),
      ...(session.reusedWindow ? { reusedWindow: true } : {}),
      ...(session.verifying ? { verifying: true } : {}) };
  };
  const completeSession = (s, ok, message) => {
    if (sessions.get(s.account) !== s || s.controller.signal.aborted) return;
    s.state = ok ? "ready" : "failed";
    s.verifying = false;
    s.reusedWindow = false;
    s.message = message;
    s.detach?.();
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (sessions.get(s.account) === s) sessions.delete(s.account);
    }, 120_000);
    s.timer.unref?.();
  };
  const probe = async (account, login, post) => {
    if (using.has(account) || (!login && sessions.get(account)?.state === "waiting")) return failed("busy");
    const dir = directory(account);
    if (!login && isOpen(dir)) return failed("busy");
    const pinned = readChannel(dir);
    if (!login && !pinned) return failed("channel");
    using.add(account);
    try {
      const chrome = browser();
      const python = options.resolvePython();
      if (!chrome || !python) return failed("runtime");
      const result = await invoke(python, { browser: chrome, profile: path.join(dir, "browser"),
        expected: login ? "" : pinned, ...(post ? { post } : {}) }, login?.controller.signal);
      if (login?.controller.signal.aborted) return failed("signin");
      if (result.ok !== true) return failed(result.reason);
      if (!isChannel(result.channelId) || (!login && result.channelId !== pinned)) return failed("changed");
      if (post && (typeof result.videoId !== "string" || !/^[\w-]{11}$/.test(result.videoId))) return failed("uncertain");
      if (login) bindChannel(dir, result.channelId, account);
      return { ok: true, channelId: result.channelId, message: complete(result.channelId),
        ...(post ? { videoId: result.videoId } : {}) };
    } catch {
      return failed(post ? "uncertain" : "runtime");
    } finally { using.delete(account); }
  };
  function start(account) {
    if (sessions.get(account)?.state === "waiting") return status(account);
    if (using.has(account)) throw new Error(messages.busy);
    const dir = directory(account);
    const chrome = browser();
    if (!chrome) throw new Error("未找到系统 Chrome，请先安装 Google Chrome。");
    if (!options.resolvePython()) throw new Error(messages.runtime);
    let child;
    try { if (!isOpen(dir)) child = open(chrome, dir); } catch { throw new Error(messages.start); }
    clearTimeout(sessions.get(account)?.timer);
    const s = { account, state: "waiting", controller: new AbortController(),
      message: "请在新开的专属 Chrome 中登录，确认 YouTube Studio 的目标频道后关闭该窗口。无需在 Rabi 中输入密码。" };
    sessions.set(account, s);
    let releaseTimer;
    const onError = () => completeSession(s, false, messages.start);
    const onClose = async code => {
      if (sessions.get(account) !== s || s.state !== "waiting" || s.verifying) return;
      if (code !== 0) return completeSession(s, false, messages.start);
      if (isOpen(dir)) {
        s.reusedWindow = true;
        s.message = "请在已打开的专属 Chrome 中登录并选好频道，关闭该账号的所有专属窗口后，Rabi 会核对频道。";
        releaseTimer = setTimeout(() => onClose(0), options.releaseIntervalMs ?? 1200);
        releaseTimer.unref?.();
        return;
      }
      s.reusedWindow = false;
      s.verifying = true;
      s.message = "正在核对 YouTube Studio 频道。";
      const result = await probe(account, s);
      if (result.ok) s.channelId = result.channelId;
      if (s.state === "waiting") completeSession(s, result.ok, result.message);
    };
    s.detach = () => {
      clearTimeout(releaseTimer);
      child?.off("close", onClose);
      child?.off("error", onError);
      // A late spawn error on an unowned window must not crash the Manager.
      if (child && !child.listenerCount("error")) child.once("error", () => {});
      s.detach = null;
    };
    if (child) {
      child.once("error", onError);
      child.once("close", onClose);
      child.unref?.();
    } else {
      // A cancelled session or a retired plugin left the user's window intact.
      // Only a new explicit login request is allowed to resume verification.
      void onClose(0);
    }
    return status(account);
  }
  function cancel(account) {
    const s = sessions.get(account);
    if (!s) return false;
    sessions.delete(account);
    s.detach?.();
    clearTimeout(s.timer);
    s.controller.abort();
    // Do not terminate Chrome or close any tab the user may have opened.
    return true;
  }
  return {
    managed, start, status, cancel,
    check: account => probe(account),
    publish: (account, post) => probe(account, undefined, post),
    available: () => Boolean(options.dataRoot && path.isAbsolute(options.dataRoot) && browser() && options.resolvePython()),
    shutdown() { for (const key of sessions.keys()) cancel(key); }
  };
}
