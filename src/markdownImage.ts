import { ReadSettingsError } from "./shared/readSettingsError.js";
import { getTimeoutMs } from "./shared/timeoutSettings.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { json as readJson } from "node:stream/consumers";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "./vendor/marked.esm.js";
import WebSocket from "ws";

const IMAGE_WIDTH = 1000;
const HTML_THUMBNAIL = { width: 640, height: 360 };
/** Public quotas: zero means no application limit; browser/runtime failures remain visible. */
function createMarkdownImageSettings(env: NodeJS.ProcessEnv = process.env) {
  const integer = (name: string, fallback = 0, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) => {
    const raw = env[name]?.trim();
    const value = raw ? Number(raw) : fallback;
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new ReadSettingsError(name, `must be an integer from ${minimum} to ${maximum}.`);
    return value;
  };
  return Object.freeze({
    get sourceBytes() { return integer("RABIROUTE_MARKDOWN_MAX_SOURCE_BYTES"); },
    get height() { return integer("RABIROUTE_MARKDOWN_MAX_HEIGHT"); },
    get pngBytes() { return integer("RABIROUTE_MARKDOWN_MAX_PNG_BYTES"); },
    get messagePngBytes() { return integer("RABIROUTE_MARKDOWN_MAX_MESSAGE_PNG_BYTES"); },
    get timeoutMs() { return getTimeoutMs("markdown.browser", integer("RABIROUTE_MARKDOWN_TIMEOUT_MS", 15000, 1, 2_147_483_647)); }
  });
}
export function readMarkdownImageSettings(env: NodeJS.ProcessEnv = process.env) {
  const settings = createMarkdownImageSettings(env); Object.values(settings); return settings;
}
export const markdownImageSettings = createMarkdownImageSettings();
export function checkMarkdownQuota(name: string, maximum: number, actual: number): void {
  if (maximum && actual > maximum) throw new Error(`${name}=${maximum} exceeded (actual ${actual}). Increase this Manager environment setting or set 0 to remove the application quota.`);
}
function validateMarkdownSource(markdown: string, settings = markdownImageSettings): void {
  if (!markdown.trim()) throw new Error("Markdown source must contain text.");
  checkMarkdownQuota("RABIROUTE_MARKDOWN_MAX_SOURCE_BYTES", settings.sourceBytes, Buffer.byteLength(markdown, "utf8"));
}


function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character] || character);
}

function createMarkdownRenderer(images?: ReadonlyMap<string, string>, diagrams?: Array<{ id: string; source: string }>) { return new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    link({ tokens }) {
      return `<span class="link">${this.parser.parseInline(tokens)}</span>`;
    },
    image({ text, href }) {
      const source = images?.get(href);
      if (source) return `<img src="${escapeHtml(source)}" alt="${escapeHtml(text || "")}" style="max-width:100%;height:auto">`;
      return `<span class="image-placeholder">图片：${escapeHtml(String(text || "未提供说明"))}</span>`;
    },
    code(token) {
      if (diagrams && token.lang?.trim().toLowerCase() === "mermaid") {
        const id = `attachment-diagram-${diagrams.length}`; diagrams.push({ id, source: token.text });
        return `<div class="attachment-diagram" id="${id}"></div>`;
      }
      return false;
    }
  }
}); }
const markdownRenderer = createMarkdownRenderer();

export function markdownImageHtml(markdown: string, document?: { images: ReadonlyMap<string, string>; diagrams: Array<{ id: string; source: string }> }): string {
  const content = (document ? createMarkdownRenderer(document.images, document.diagrams) : markdownRenderer).parse(markdown, { async: false });
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src ${document ? "data:" : "'none'"}; font-src 'none'; script-src 'none'; connect-src 'none'">
<style>
*{box-sizing:border-box}html,body{margin:0;width:${IMAGE_WIDTH}px;background:#f4f7fb;color:#172333}
body{padding:28px;font-family:"Microsoft YaHei","Noto Sans CJK SC","PingFang SC",sans-serif}
article{background:#fff;border:1px solid #dbe4ee;border-radius:18px;padding:40px 46px;overflow-wrap:anywhere;font-size:22px;line-height:1.55}
article>:first-child{margin-top:0}article>:last-child{margin-bottom:0}
h1,h2,h3,h4,h5,h6{color:#10243d;line-height:1.3;margin:1.1em 0 .45em}h1{font-size:37px}h2{font-size:31px}h3{font-size:27px}h4,h5,h6{font-size:23px}
p,ul,ol,blockquote,pre,table{margin:.65em 0 1em}ul,ol{padding-left:1.6em}li{margin:.25em 0}
blockquote{border-left:5px solid #4b91c8;background:#f0f7fc;padding:12px 20px;color:#36536d}
code,pre{font-family:Consolas,"Noto Sans Mono CJK SC",monospace;font-size:18px}code{background:#eef3f8;border-radius:5px;padding:2px 5px}
pre{background:#172333;color:#f0f5fc;border-radius:10px;padding:18px 20px;white-space:pre-wrap;overflow-wrap:anywhere}pre code{background:none;padding:0;color:inherit}
table{border-collapse:collapse;width:100%;font-size:19px}th,td{border:1px solid #d6e0ea;padding:9px 12px;text-align:left;vertical-align:top}th{background:#edf4fa}
hr{border:0;border-top:1px solid #d9e4ed;margin:1.3em 0}.link{color:#196ca7;text-decoration:underline}.image-placeholder{display:inline-block;background:#f0f4f8;border:1px dashed #a7b9c8;border-radius:7px;padding:3px 8px;color:#526779}
</style></head><body><article>${content}</article></body></html>`;
}

function resolveExecutable(command: string): string | undefined {
  if (path.isAbsolute(command)) return fs.existsSync(command) ? command : undefined;
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* ignore transient path races */
    }
  }
  return undefined;
}

function browserCandidates(): string[] {
  const configured = process.env.RABIROUTE_MARKDOWN_BROWSER_PATH?.trim();
  if (configured) {
    if (!path.isAbsolute(configured) || !fs.existsSync(configured)) {
      throw new Error("RABIROUTE_MARKDOWN_BROWSER_PATH must name an existing absolute browser executable.");
    }
    return [configured];
  }
  if (process.platform === "win32") {
    const roots = [process.env["PROGRAMFILES(X86)"], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter((value): value is string => Boolean(value));
    return roots.flatMap(root => [
      path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(root, "Google", "Chrome", "Application", "chrome.exe")
    ]).filter(candidate => fs.existsSync(candidate));
  }
  if (process.platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    ].filter(candidate => fs.existsSync(candidate));
  }
  // Linux and other Unix hosts: prefer absolute paths that actually exist so spawn
  // does not rely on PATH lookup after filtering, and include common distro names.
  const names = [
    "chromium",
    "chromium-browser",
    "google-chrome-stable",
    "google-chrome",
    "microsoft-edge-stable",
    "microsoft-edge"
  ];
  const absoluteHints = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/microsoft-edge-stable",
    "/usr/bin/microsoft-edge",
    "/snap/bin/chromium"
  ];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const candidate of [...absoluteHints, ...names]) {
    const resolved = resolveExecutable(candidate);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    result.push(resolved);
  }
  return result;
}

async function launchBrowser(profileDir: string, diagrams = false): Promise<{ process: ChildProcessWithoutNullStreams; port: number }> {
  const timeoutMs = markdownImageSettings.timeoutMs;
  const candidates = browserCandidates();
  if (candidates.length === 0) throw new Error("Markdown image rendering requires an installed Chromium, Chrome, or Edge browser.");
  let lastError: Error | undefined;
  for (const browser of candidates) {
    const child = spawn(browser, [
      "--headless=new", "--disable-gpu", "--disable-extensions", "--disable-background-networking",
      ...(diagrams ? [] : ["--disable-javascript"]), "--no-first-run", "--no-default-browser-check", "--disable-sync",
      "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "about:blank"
    ], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stdin.end();
    try {
      const port = await new Promise<number>((resolve, reject) => {
        let stderr = "";
        const timeout = setTimeout(() => reject(new Error("Markdown browser startup timed out; adjust RABIROUTE_MARKDOWN_TIMEOUT_MS.")), timeoutMs);
        const finish = (error?: Error, value?: number) => {
          clearTimeout(timeout);
          child.stderr.off("data", onData);
          child.off("error", onError);
          child.off("exit", onExit);
          if (error) reject(error); else resolve(value!);
        };
        const onData = (chunk: Buffer) => {
          stderr = (stderr + chunk.toString("utf8")).slice(-8192);
          const match = stderr.match(/DevTools listening on ws:\/\/(?:127\.0\.0\.1|localhost):(\d+)\//);
          if (match) finish(undefined, Number(match[1]));
        };
        const onError = (error: Error) => finish(error);
        const onExit = () => finish(new Error("Markdown browser exited before opening DevTools."));
        child.stderr.on("data", onData);
        child.once("error", onError);
        child.once("exit", onExit);
      });
      return { process: child, port };
    } catch (error) {
      await stopMarkdownBrowser(child);
      lastError = error instanceof Error ? error : new Error(String(error));
      if (process.env.RABIROUTE_MARKDOWN_BROWSER_PATH) break;
    }
  }
  throw new Error(`Markdown browser could not start: ${lastError?.message || "unknown error"}`);
}

async function pageWebSocketUrl(port: number): Promise<string> {
  const deadline = performance.now() + markdownImageSettings.timeoutMs;
  let lastError: unknown;
  while (performance.now() < deadline) {
    try {
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      const timeout = Math.min(remaining, getTimeoutMs("backend.markdownImage.pageWebSocketUrl.AbortSignal.timeout.request", 1000));
      // The port comes directly from our spawned browser. DevTools can bind an
      // OS-assigned port that a browser-style Fetch client would reject.
      const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
        http.get({ hostname: "127.0.0.1", port, path: "/json/list", signal: AbortSignal.timeout(timeout) }, resolve)
          .once("error", reject);
      });
      const targets = await readJson(response) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
      const page = targets.find(target => target.type === "page" && target.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch (error) { lastError = error; }
    const remaining = deadline - performance.now();
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
  }
  throw new Error("Markdown browser did not expose a page target.", { cause: lastError });
}

type DiagramLabelBounds = { top: number; bottom: number };

/** Split only between labels/nodes; a large indivisible node remains on one page. */
function diagramPageCuts(width: number, height: number, labels: DiagramLabelBounds[]): number[] {
  if (height <= width * 1.3) return [0, height];
  const ranges: DiagramLabelBounds[] = [];
  for (const label of [...labels].sort((a, b) => a.top - b.top)) {
    const previous = ranges.at(-1);
    if (previous && label.top <= previous.bottom + 16) previous.bottom = Math.max(previous.bottom, label.bottom);
    else ranges.push({ ...label });
  }
  const cuts = [0];
  const targetHeight = width * 1.15;
  while (height - cuts.at(-1)! > width * 1.3) {
    const start = cuts.at(-1)!;
    let cut = start + targetHeight;
    const occupied = ranges.find(range => range.top < cut && range.bottom > cut);
    if (occupied) cut = occupied.top > start + targetHeight * 0.4 ? occupied.top - 4 : occupied.bottom + 4;
    cut = Math.min(height, Math.ceil(cut));
    if (height - cut < width * 0.25) break;
    cuts.push(cut);
  }
  cuts.push(height);
  return cuts;
}

async function captureHtml(port: number, html: string, prepareScript?: string, paginate = false, thumbnail = false): Promise<Buffer[]> {
  const socket = new WebSocket(await pageWebSocketUrl(port), { handshakeTimeout: markdownImageSettings.timeoutMs });
  return captureHtmlPagesOnSocket(socket, html, markdownImageSettings.timeoutMs, markdownImageSettings, { prepareScript, paginate, thumbnail, ownsBrowser: true });
}

async function captureHtmlOnSocket(socket: WebSocket, html: string, timeoutMs = markdownImageSettings.timeoutMs, settings = markdownImageSettings, prepareScript?: string): Promise<Buffer> {
  return (await captureHtmlPagesOnSocket(socket, html, timeoutMs, settings, { prepareScript }))[0];
}

async function captureHtmlPagesOnSocket(socket: WebSocket, html: string, timeoutMs: number, settings: typeof markdownImageSettings,
  { prepareScript, paginate = false, thumbnail, ownsBrowser }: { prepareScript?: string; paginate?: boolean; thumbnail?: boolean; ownsBrowser?: boolean }): Promise<Buffer[]> {
  type Waiter = { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void };
  let sequence = 0;
  let connectionError: Error | undefined;
  const pending = new Map<number, Waiter>();
  const events = new Map<string, Waiter>();
  const waiting = new Set<Waiter>();
  const createWaiter = (method: string, remove: () => void) => {
    let waiter!: Waiter;
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => waiter.reject(new Error(`Markdown browser ${method} timed out (RABIROUTE_MARKDOWN_TIMEOUT_MS=${timeoutMs}).`)), timeoutMs);
      const finish = (error?: Error, value: Record<string, unknown> = {}) => {
        if (!waiting.delete(waiter)) return;
        clearTimeout(timer);
        remove();
        if (error) reject(error); else resolve(value);
      };
      waiter = { resolve: value => finish(undefined, value), reject: error => finish(error) };
      waiting.add(waiter);
    });
    // Registration may precede the await (notably Page.navigate); observe immediately.
    // Keep the original promise rejecting so the operation still fails closed.
    void promise.catch(() => {});
    return { waiter, promise };
  };
  const failAll = (error: Error) => {
    connectionError ??= error;
    for (const waiter of waiting) waiter.reject(connectionError);
  };
  const onError = (error: Error) => failAll(error);
  const onClose = () => failAll(new Error("Markdown browser connection closed."));
  const onMessage = (raw: WebSocket.RawData) => {
    let message: Record<string, unknown>;
    try { message = JSON.parse(String(raw)) as Record<string, unknown>; } catch { return; }
    if (!message || typeof message !== "object") return;
    if (typeof message.id === "number") {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      if (message.error) waiter.reject(new Error(`Markdown browser command failed: ${String((message.error as Record<string, unknown>).message || "unknown")}`));
      else waiter.resolve((message.result || {}) as Record<string, unknown>);
    } else if (typeof message.method === "string") {
      events.get(message.method)?.resolve({});
    }
  };
  const send = (method: string, params: Record<string, unknown> = {}) => {
    const id = ++sequence;
    const { waiter, promise } = createWaiter(method, () => pending.delete(id));
    pending.set(id, waiter);
    if (connectionError) waiter.reject(connectionError);
    else {
      try {
        socket.send(JSON.stringify({ id, method, params }), error => { if (error) failAll(error); });
      } catch (error) {
        failAll(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return promise;
  };
  const waitFor = (method: string) => {
    const { waiter, promise } = createWaiter(method, () => events.delete(method));
    events.set(method, waiter);
    if (connectionError) waiter.reject(connectionError);
    return promise;
  };
  socket.on("error", onError);
  socket.on("close", onClose);
  socket.on("message", onMessage);
  let onOpen: (() => void) | undefined;
  try {
    const opened = createWaiter("connection", () => { if (onOpen) socket.off("open", onOpen); });
    onOpen = () => opened.waiter.resolve({});
    socket.once("open", onOpen);
    if (socket.readyState === WebSocket.OPEN) onOpen();
    else if (socket.readyState !== WebSocket.CONNECTING) onClose();
    await opened.promise;
    await send("Page.enable");
    let width = thumbnail ? HTML_THUMBNAIL.width : IMAGE_WIDTH;
    await send("Emulation.setDeviceMetricsOverride", { width, height: thumbnail ? HTML_THUMBNAIL.height : 100, deviceScaleFactor: 1, mobile: false });
    if (thumbnail) {
      await send("Emulation.setScriptExecutionDisabled", { value: true });
      await send("Network.enable");
      await send("Network.setBlockedURLs", { urls: ["http://*", "https://*", "file://*", "ftp://*", "ws://*", "wss://*"] });
      const { frameTree } = await send("Page.getFrameTree") as { frameTree: { frame: { id: string } } };
      await Promise.all([
        waitFor("Page.loadEventFired"),
        send("Page.setDocumentContent", { frameId: frameTree.frame.id, html })
      ]);
    } else {
      await Promise.all([
        waitFor("Page.loadEventFired"),
        send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(html).toString("base64")}` })
      ]);
    }
    let labelBounds: DiagramLabelBounds[] = [];
    let paginateFlowchart = false;
    if (prepareScript) {
      const rendered = await send("Runtime.evaluate", { expression: prepareScript, awaitPromise: true, returnByValue: true });
      if (rendered.exceptionDetails) throw new Error("Mermaid diagram could not be rendered.");
      const layout = (rendered.result as { value?: { width?: number; labels?: DiagramLabelBounds[]; flowchart?: boolean; document?: boolean } } | undefined)?.value;
      const diagramWidth = layout?.width;
      if (typeof diagramWidth === "number") {
        width = Math.ceil(diagramWidth);
        if (!Number.isSafeInteger(width) || width < 1 || width > IMAGE_WIDTH) throw new Error("Invalid diagram viewport width.");
        await send("Emulation.setDeviceMetricsOverride", { width, height: 100, deviceScaleFactor: 1, mobile: false });
        labelBounds = layout?.labels ?? [];
        paginateFlowchart = paginate && (layout?.flowchart === true || layout?.document === true);
      }
    }
    const metrics = thumbnail ? { cssContentSize: HTML_THUMBNAIL } : await send("Page.getLayoutMetrics");
    const size = (metrics.cssContentSize || metrics.contentSize || {}) as Record<string, unknown>;
    const height = Math.ceil(Number(size.height));
    if (!Number.isSafeInteger(height) || height < 1 || height > 2_147_483_647) {
      throw new Error("Markdown image height exceeds the Chromium integer viewport capacity.");
    }
    checkMarkdownQuota("RABIROUTE_MARKDOWN_MAX_HEIGHT", settings.height, height);
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const cuts = paginateFlowchart ? diagramPageCuts(width, height, labelBounds) : [0, height];
    const pages: Buffer[] = [];
    for (let page = 1; page < cuts.length; page++) {
      const screenshot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: !thumbnail, fromSurface: true,
        ...(paginateFlowchart ? { clip: { x: 0, y: cuts[page - 1], width, height: cuts[page] - cuts[page - 1], scale: 1 } } : {}) });
      const png = Buffer.from(String(screenshot.data || ""), "base64");
      if (png.length < 8 || !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        throw new Error("Markdown renderer returned an invalid PNG.");
      }
      checkMarkdownQuota("RABIROUTE_MARKDOWN_MAX_PNG_BYTES", settings.pngBytes, png.length);
      pages.push(png);
    }
    return pages;
  } finally {
    if (ownsBrowser && socket.readyState === WebSocket.OPEN) {
      // Ask Chromium to close its renderer processes before joining the browser on Windows.
      await send("Browser.close").catch(() => {});
    }
    failAll(new Error("Markdown browser connection closed."));
    socket.off("message", onMessage);
    // Keep error handling until close, including errors caused by aborting a handshake.
    const detach = () => { socket.off("error", onError); socket.off("close", onClose); };
    if (socket.readyState === WebSocket.CLOSED) detach();
    else {
      socket.once("close", detach);
      socket.terminate();
    }
  }
}

/** @internal Socket-level seam for deterministic CDP lifecycle tests. */
export const markdownImageInternals = { captureHtmlOnSocket, browserCandidates, validateMarkdownSource, diagramPageCuts, removeBrowserProfile, stopMarkdownBrowser, pageWebSocketUrl };

/** Capture the first viewport from an already self-contained HTML share snapshot. */
export async function renderHtmlShareThumbnail(snapshot: string): Promise<Buffer> {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'">`;
  const html = "<!doctype html>" + policy + snapshot.replace(/^\s*<!doctype html\s*>/i, "");
  return withRenderingBrowser(false, async port => (await captureHtml(port, html, undefined, false, true))[0]);
}

async function removeBrowserProfile(profileDir: string, tempRoot: string, remove = fs.promises.rm): Promise<void> {
  if (path.dirname(path.resolve(profileDir)) === tempRoot && path.basename(profileDir).startsWith("rabiroute-markdown-browser-")) {
    // Node retries every child and ancestor of a locked Chromium profile. Nested
    // retries multiply filesystem work and starve unrelated Manager requests.
    await remove(profileDir, { recursive: true, force: true, maxRetries: 0 });
  }
}

/** Only fenced Mermaid diagrams are executed by the trusted local renderer. */
export function mermaidDiagramSource(markdown: string): string | undefined {
  const tokens = new Marked().lexer(markdown).filter(token => token.type !== "space");
  if (tokens.length !== 1 || tokens[0].type !== "code") return;
  const token = tokens[0];
  if (token.lang?.trim().toLowerCase() === "mermaid"
    || (!token.lang && /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|architecture-beta)\b/.test(token.text.trim()))) return token.text;
}

export async function renderMarkdownToPng(markdown: string): Promise<Buffer> {
  return (await renderMarkdownImages(markdown, false))[0];
}

/** QQ previews stay readable by sending tall diagrams as consecutive node-safe images. */
export function renderMarkdownToPngPages(markdown: string): Promise<Buffer[]> {
  return renderMarkdownImages(markdown, true);
}

/** File attachments resolve images relative to their own directory, without granting browser network access. */
export async function renderMarkdownFileToPngPages(file: string): Promise<Buffer[]> {
  const markdown = await fs.promises.readFile(file, "utf8");
  validateMarkdownSource(markdown);
  const images = new Map<string, string>();
  const references = new Set<string>();
  const parser = new Marked(); parser.walkTokens(parser.lexer(markdown), token => { if (token.type === "image") references.add(token.href); });
  await Promise.all([...references].map(async reference => {
    if (/^data:image\//i.test(reference)) { images.set(reference, reference); return; }
    let bytes: Buffer, mime: string;
    if (/^https?:\/\//i.test(reference)) {
      const response = await fetch(reference, { signal: AbortSignal.timeout(markdownImageSettings.timeoutMs) });
      if (!response.ok) throw new Error(`Markdown 图片加载失败 (${response.status})`);
      bytes = Buffer.from(await response.arrayBuffer()); mime = response.headers.get("content-type") || "image/png";
    } else {
      const resolved = /^file:/i.test(reference) ? fileURLToPath(reference) : path.resolve(path.dirname(file), decodeURIComponent(reference).replace(/^\/([a-z]:[\\/])/i, "$1"));
      bytes = await fs.promises.readFile(resolved);
      mime = ({ ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp" } as Record<string, string>)[path.extname(resolved).toLowerCase()] || "image/png";
    }
    images.set(reference, `data:${mime};base64,${bytes.toString("base64")}`);
  }));
  return renderMarkdownImages(markdown, true, { images, diagrams: [] });
}

async function stopMarkdownBrowser(browser: ChildProcessWithoutNullStreams, graceful = false): Promise<void> {
  if (browser.pid === undefined || browser.exitCode !== null || browser.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const terminate = () => browser.kill();
    const grace = graceful ? setTimeout(terminate, 1500) : undefined;
    const timeout = setTimeout(() => {
      clearTimeout(grace);
      browser.off("close", onClose);
      reject(new Error("Markdown browser did not exit before cleanup."));
    }, markdownImageSettings.timeoutMs + (graceful ? 1500 : 0));
    const onClose = () => { clearTimeout(grace); clearTimeout(timeout); resolve(); };
    browser.once("close", onClose);
    if (!graceful) terminate();
  });
}

async function renderMarkdownImages(markdown: string, paginate: boolean, document?: { images: ReadonlyMap<string, string>; diagrams: Array<{ id: string; source: string }> }): Promise<Buffer[]> {
  // File documents already validate before reading their image resources.
  if (!document) validateMarkdownSource(markdown);
  const diagram = mermaidDiagramSource(markdown);
  return withRenderingBrowser(diagram !== undefined || document !== undefined, async port => {
    if (diagram !== undefined) {
      const bundlePath = path.join(path.dirname(createRequire(import.meta.url).resolve("mermaid")), "mermaid.min.js");
      const bundle = await fs.promises.readFile(bundlePath, "utf8");
      const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'"><style>html,body{margin:0;background:white;width:1000px}body{padding:16px;box-sizing:border-box;font-family:'Microsoft YaHei',sans-serif}svg{display:block;height:auto}</style><main id="diagram"></main>`;
      const script = bundle + `; (async () => {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "default", deterministicIds: true,
          fontFamily: "Microsoft YaHei, sans-serif", fontSize: 20,
          flowchart: { htmlLabels: false, wrappingWidth: 360, nodeSpacing: 28, rankSpacing: 28, padding: 12, diagramPadding: 8, useMaxWidth: false },
          secure: ["securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "secure"], suppressErrorRendering: true });
        const result = await mermaid.render("completion-diagram", ${JSON.stringify(diagram)});
        document.getElementById("diagram").innerHTML = result.svg;
        await document.fonts.ready;
        const svg = document.querySelector("#diagram svg");
        const contentWidth = Math.min(${IMAGE_WIDTH} - 32, Math.ceil(svg.viewBox.baseVal.width));
        svg.style.width = contentWidth + "px";
        svg.style.maxWidth = "none";
        document.documentElement.style.width = document.body.style.width = (contentWidth + 32) + "px";
        const labels = [...svg.querySelectorAll(".node, .edgeLabel, .cluster-label, .diagramTitleText")].map(element => {
          const rect = element.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom };
        });
        return { width: contentWidth + 32, labels, flowchart: svg.getAttribute("aria-roledescription")?.startsWith("flowchart") === true };
      })()`;
      return captureHtml(port, html, script, paginate);
    }
    if (document) {
      const html = markdownImageHtml(markdown, document);
      const bundle = document.diagrams.length ? await fs.promises.readFile(path.join(path.dirname(createRequire(import.meta.url).resolve("mermaid")), "mermaid.min.js"), "utf8") : "";
      const script = bundle + `; (async () => {
        const diagrams = ${JSON.stringify(document.diagrams)};
        if (diagrams.length) mermaid.initialize({startOnLoad:false,securityLevel:"strict",theme:"default",fontFamily:"Microsoft YaHei, sans-serif",flowchart:{htmlLabels:false,wrappingWidth:360,useMaxWidth:false}});
        for (const item of diagrams) { const result = await mermaid.render(item.id + '-svg', item.source); document.getElementById(item.id).innerHTML = result.svg; }
        await document.fonts.ready;
        await Promise.all([...document.images].map(image => image.decode()));
        return {width:${IMAGE_WIDTH},document:true,labels:[...document.querySelectorAll('article > :not(.attachment-diagram), .node, .edgeLabel')].map(element=>{const rect=element.getBoundingClientRect();return {top:rect.top,bottom:rect.bottom};})};
      })()`;
      return captureHtml(port, html, script, paginate);
    }
    return captureHtml(port, markdownImageHtml(markdown));
  });
}

async function withRenderingBrowser<T>(scripts: boolean, render: (port: number) => Promise<T>): Promise<T> {
  const tempRoot = path.resolve(os.tmpdir());
  const profileDir = fs.mkdtempSync(path.join(tempRoot, "rabiroute-markdown-browser-"));
  let browser: ChildProcessWithoutNullStreams | undefined;
  try {
    const launched = await launchBrowser(profileDir, scripts);
    browser = launched.process;
    return await render(launched.port);
  } finally {
    if (browser) await stopMarkdownBrowser(browser, true);
    await removeBrowserProfile(profileDir, tempRoot);
  }
}
