import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Chromium-family binaries in the usual Windows install locations, most specific first. */
export function browserCandidates(env = process.env, platform = process.platform) {
  if (platform === "win32") {
    return [
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
      env.ProgramFiles && path.join(env.ProgramFiles, "Google", "Chrome", "Application", "chrome.exe"),
      env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "Google", "Chrome", "Application", "chrome.exe"),
      env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
      env.ProgramFiles && path.join(env.ProgramFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Microsoft", "Edge", "Application", "msedge.exe")
    ].filter(Boolean);
  }
  if (platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    ];
  }
  return ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
}

export function findBrowser(env = process.env, platform = process.platform, exists = fs.existsSync) {
  return browserCandidates(env, platform).find(candidate => exists(candidate));
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Minimal CDP client over the built-in WebSocket; no Playwright or Puppeteer dependency. */
export class CdpConnection {
  #socket;
  #next = 1;
  #pending = new Map();
  #listeners = new Set();

  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener("message", event => {
      let message;
      try { message = JSON.parse(typeof event.data === "string" ? event.data : ""); }
      catch { return; }
      if (message.id && this.#pending.has(message.id)) {
        const { resolve, reject } = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error) reject(new Error(String(message.error.message || "CDP command failed.")));
        else resolve(message.result);
        return;
      }
      for (const listener of this.#listeners) listener(message);
    });
    socket.addEventListener("close", () => {
      for (const { reject } of this.#pending.values()) reject(new Error("浏览器连接已关闭。"));
      this.#pending.clear();
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("浏览器调试连接超时。")), 10_000);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("无法连接浏览器调试端口。")); }, { once: true });
    });
    return new CdpConnection(socket);
  }

  send(method, params = {}, sessionId) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  listen(listener) { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }
  close() { try { this.#socket.close(); } catch { /* already closed */ } }
}

/**
 * Owns one browsing context per login attempt. The Manager decides when a context is created and
 * released; nothing here survives a finished attempt.
 */
export function createBrowserLoginHost(options = {}) {
  const env = options.env ?? process.env;
  const browser = options.browser ?? findBrowser(env, options.platform ?? process.platform);
  const contexts = new Map();
  let shuttingDown = false;

  function contextRoot() {
    const root = options.profileRoot ?? path.join(os.tmpdir(), "rabi-login-browser");
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    return root;
  }

  async function launch(profileDir, headless) {
    const child = spawn(browser, [
      headless ? "--headless=new" : "--window-size=1120,900",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run", "--no-default-browser-check", "--disable-features=Translate",
      "about:blank"
    ], { stdio: "ignore", windowsHide: true, detached: false });
    const portFile = path.join(profileDir, "DevToolsActivePort");
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) throw new Error("浏览器启动后立即退出。");
      if (fs.existsSync(portFile)) {
        const [port, browserPath] = (await fsp.readFile(portFile, "utf8")).split("\n");
        if (/^\d{2,5}$/.test(port?.trim() ?? "") && browserPath?.startsWith("/devtools/browser/")) {
          return { child, port: Number(port.trim()), browserPath: browserPath.trim() };
        }
      }
      await wait(100);
    }
    child.kill();
    throw new Error("浏览器未在 10 秒内提供调试端口。");
  }

  function kill(child) {
    if (!child || child.exitCode !== null) return;
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
  }

  /**
   * Start one login attempt. The returned session exposes a single page and releases the whole
   * browser when it finishes, fails or is cancelled.
   */
  async function start(sessionId, spec) {
    if (shuttingDown) throw new Error("浏览器登录服务正在关闭。");
    if (!browser) throw new Error("本机没有找到 Chrome 或 Edge，无法打开登录页面。");
    if (contexts.has(sessionId)) throw new Error("该登录会话已存在。");
    const profileDir = await fsp.mkdtemp(path.join(contextRoot(), "session-"));
    let child;
    let connection;
    const session = { id: sessionId, state: "starting", profileDir, finished: false,
      updates: new (await import("node:events")).EventEmitter().setMaxListeners(0) };
    contexts.set(sessionId, session);
    try {
      const launched = await launch(profileDir, Boolean(spec?.headless));
      child = launched.child;
      session.child = child;
      connection = await CdpConnection.connect(`ws://127.0.0.1:${launched.port}${launched.browserPath}`);
      session.connection = connection;
      const target = await connection.send("Target.createTarget", { url: spec?.url ?? "about:blank" });
      const attached = await connection.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
      session.targetId = target.targetId;
      session.cdp = { send: (method, params) => connection.send(method, params, attached.sessionId) };
      await session.cdp.send("Page.enable");
      await session.cdp.send("Runtime.enable");
      session.state = "ready";
      return session;
    } catch (error) {
      await release(sessionId).catch(() => undefined);
      throw error;
    }
  }

  async function cleanup(session) {
    session.state = "released";
    try { session.connection?.close(); } catch { /* ignore */ }
    kill(session.child);
    for (let attempt = 0; attempt < 20; attempt++) {
      await fsp.rm(session.profileDir, { recursive: true, force: true }).catch(() => undefined);
      if (!fs.existsSync(session.profileDir)) return;
      await wait(150);
    }
  }

  async function release(sessionId) {
    const session = contexts.get(sessionId);
    if (!session) return false;
    contexts.delete(sessionId);
    session.finished = true;
    session.updates.emit("changed");
    await cleanup(session);
    return true;
  }

  async function shutdown() {
    shuttingDown = true;
    await Promise.allSettled([...contexts.keys()].map(id => release(id)));
  }

  return {
    start, release, shutdown,
    get(sessionId) { return contexts.get(sessionId); },
    size() { return contexts.size; },
    browser
  };
}

/** Read the cookies a page currently holds for one origin, via CDP. */
export async function readCookies(session, domainPattern) {
  // `Network.*` belongs to the target session; the browser connection has no such command.
  const result = await session.cdp.send("Network.getAllCookies");
  const cookies = Array.isArray(result?.cookies) ? result.cookies : [];
  return cookies.filter(cookie => cookie.domain.includes(domainPattern));
}
