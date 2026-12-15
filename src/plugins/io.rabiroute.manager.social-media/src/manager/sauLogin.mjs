/**
 * API-driven platform sign-in for the browser-bound platforms.
 *
 * `sau <platform> login` already exposes a `qrcode_callback`; this drives that same setup
 * function directly so Rabi can show the QR in its own card instead of relying on a visible
 * window, while the CLI still owns the browser, the wait and the saved session file.
 *
 * Bilibili is not in this table: its login delegates to the `biliup` binary, which needs a
 * local interactive terminal and has no callback.
 */

/** setup() entry points with a `qrcode_callback`, keyed by the platform id used in the API. */
export const LOGIN_SETUPS = Object.freeze({
  douyin: Object.freeze({ module: "uploader.douyin_uploader.main", fn: "douyin_setup" }),
  xiaohongshu: Object.freeze({ module: "uploader.xiaohongshu_uploader.main", fn: "xiaohongshu_setup" }),
  kuaishou: Object.freeze({ module: "uploader.ks_uploader.main", fn: "ks_setup" }),
  tencent: Object.freeze({ module: "uploader.tencent_uploader.main", fn: "tencent_setup" }),
  weibo: Object.freeze({ module: "uploader.weibo_uploader.main", fn: "weibo_setup" }),
  baijiahao: Object.freeze({ module: "uploader.baijiahao_uploader.main", fn: "baijiahao_setup" }),
  alipay: Object.freeze({ module: "uploader.alipay_uploader.main", fn: "alipay_setup" }),
  hupu: Object.freeze({ module: "uploader.hupu_uploader.main", fn: "hupu_setup" })
});

/**
 * Platforms whose login function takes no QR callback: it opens a visible browser and returns
 * only when the user finishes or the timeout expires. They still run as a session (the HTTP
 * request must not wait minutes for a sign-in), they just have no QR to show.
 *
 * `login` signatures differ per platform: Zhihu/WeChat/Xueqiu take `(account_file, timeout)`,
 * Dayu adds `expected_name`, and YouTube uses `youtube_setup(account_file, handle, return_detail,
 * headless)`. The bridge below calls each shape explicitly instead of guessing keyword names.
 */
export const WINDOW_LOGINS = Object.freeze({
  zhihu: Object.freeze({ module: "uploader.zhihu_uploader.session", fn: "login_zhihu_account" }),
  wechat: Object.freeze({ module: "uploader.wechat_uploader.session", fn: "login_wechat_account" }),
  dayu: Object.freeze({ module: "uploader.dayu_uploader.session", fn: "login_dayu_account" }),
  xueqiu: Object.freeze({ module: "uploader.xueqiu_uploader.session", fn: "login_xueqiu_account" }),
  youtube: Object.freeze({ module: "uploader.youtube_uploader.main", fn: "youtube_setup" })
});

/**
 * The Python bridge. Reads one JSON job on stdin, invokes that platform's sign-in, prints every
 * QR payload as an NDJSON line, and finally prints the result.
 *
 * Two shapes exist upstream: a `setup(account_file, handle, return_detail, qrcode_callback,
 * headless)` that can hand back its QR, and a `login(account_file, timeout)` that only opens a
 * visible window and returns when the user finishes. Both are driven here; a platform with no
 * callback simply emits no qrcode event.
 */
export const loginBridgeScript = [
  "import asyncio, importlib, inspect, json, sys",
  "job = json.loads(sys.stdin.read())",
  "spec = job['setup']",
  "kind = job.get('kind', 'qr')",
  "def emit(event):",
  "    print(json.dumps(event, ensure_ascii=False), flush=True)",
  "def on_qrcode(payload):",
  "    emit({'event': 'qrcode', 'payload': payload})",
  "async def main():",
  "    module = importlib.import_module(spec['module'])",
  "    fn = getattr(module, spec['fn'])",
  "    timeout = int(job.get('timeoutSec') or 600)",
  "    if kind == 'window':",
  "        params = inspect.signature(fn).parameters",
  "        kwargs = {}",
  "        if 'expected_name' in params: kwargs['expected_name'] = None",
  "        if 'timeout' in params: kwargs['timeout'] = timeout",
  "        if 'handle' in params: kwargs['handle'] = True",
  "        if 'return_detail' in params: kwargs['return_detail'] = True",
  "        if 'headless' in params: kwargs['headless'] = bool(job.get('headless'))",
  "        result = await fn(job['accountFile'], **kwargs)",
  "    else:",
  "        kwargs = {'handle': True, 'return_detail': True, 'qrcode_callback': on_qrcode,",
  "                  'headless': bool(job.get('headless'))}",
  "        result = await fn(job['accountFile'], **kwargs)",
  "    emit({'event': 'result', 'result': result if isinstance(result, dict) else {'raw': str(result)}})",
  "try:",
  "    asyncio.run(main())",
  "except Exception as exc:",
  "    emit({'event': 'failed', 'error': type(exc).__name__ + ': ' + str(exc)[:400]})",
  "    sys.exit(1)"
].join("\n");

/**
 * Parse the bridge's NDJSON stream into the last QR payload and the final result.
 * A line that is not JSON is ignored rather than treated as failure: loguru writes to stderr,
 * but an upstream print can reach stdout too.
 */
export function parseBridgeOutput(stdout) {
  const events = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const text = line.trim();
    if (!text.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && typeof parsed.event === "string") events.push(parsed);
    } catch { /* a partial or prefixed log line is not an event */ }
  }
  const qrcode = events.filter(item => item.event === "qrcode").at(-1)?.payload;
  const result = events.find(item => item.event === "result")?.result;
  const failed = events.find(item => item.event === "failed");
  return { qrcode, result, failed: failed?.error, events: events.length };
}

/**
 * A login attempt is a long, user-driven process, so it runs in a detached session and the
 * caller polls for the QR code and the result. A synchronous call would hit the Manager's
 * 30-second HTTP budget before the user ever scans, which is why the session exists.
 *
 * Sessions are keyed by `platform:account`; a second start for the same pair joins the first.
 */
export function createLoginBridge(options = {}) {
  const env = options.env ?? process.env;
  const startProcess = options.startProcess;
  const sessions = new Map();
  const sessionLifetimeMs = options.sessionLifetimeMs ?? 10 * 60_000;

  function snapshot(session) {
    return { sessionId: session.id, platform: session.platform, account: session.account,
      state: session.state, qrcode: session.qrcode ?? null, message: session.message ?? "",
      accountFile: session.accountFile ?? "" };
  }

  function close(session) {
    session.closed = true;
    clearTimeout(session.expiry);
    try { session.child?.kill?.("SIGKILL"); } catch { /* gone */ }
    sessions.delete(session.key);
  }

  function handleLine(session, line) {
    const text = String(line ?? "").trim();
    if (!text.startsWith("{")) return;
    let event;
    try { event = JSON.parse(text); } catch { return; }
    if (!event || typeof event !== "object") return;
    if (event.event === "qrcode") {
      session.qrcode = event.payload ?? null;
      // A rendered QR means the page is ready for the user; `starting` would read as a spinner.
      if (session.state === "starting") session.state = "waiting";
      return;
    }
    if (event.event === "failed") {
      session.state = "failed";
      session.message = String(event.error ?? "登录失败。");
      return;
    }
    if (event.event === "result") {
      const result = event.result && typeof event.result === "object" ? event.result : {};
      session.qrcode = result.qrcode ?? session.qrcode;
      session.accountFile = String(result.account_file ?? "");
      if (result.success === true) {
        session.state = "ready";
        session.message = String(result.message ?? "登录成功。");
      } else {
        session.state = "failed";
        session.message = String(result.message ?? "登录未完成。");
      }
    }
  }

  return {
    start(input = {}) {
      const platform = String(input.platform ?? "");
      const account = String(input.account ?? "").trim();
      // A QR-callback platform returns its code; a window-login platform only opens a visible
      // browser. Both are long sign-ins and must run as a session, never inside one HTTP call.
      const qr = LOGIN_SETUPS[platform];
      const window = WINDOW_LOGINS[platform];
      const setup = qr ?? window;
      const kind = qr ? "qr" : window ? "window" : "";
      if (!setup) return { started: false, error: "该平台没有可驱动的登录，或使用 biliup 交互终端。" };
      if (!account) return { started: false, error: "缺少账号名（--account）。" };
      const key = `${platform}:${account}`;
      const existing = sessions.get(key);
      if (existing && !existing.closed) return { started: true, ...snapshot(existing) };
      const python = options.resolvePython?.() ?? options.python ?? "";
      if (!python) return { started: false, error: "未找到 sau 的 Python 解释器。" };
      if (!startProcess) return { started: false, error: "登录执行器不可用。" };
      const job = JSON.stringify({ setup, kind,
        accountFile: `${options.resolveCookiesDir?.() ?? options.cookiesDir}/${platform}_${account}.json`,
        headless: input.headless === true,
        timeoutSec: Number(input.timeoutSec) > 0 ? Number(input.timeoutSec) : undefined });
      let child;
      try {
        child = startProcess(python, ["-c", loginBridgeScript], job);
      } catch (error) {
        return { started: false, error: error instanceof Error ? error.message : String(error) };
      }
      // A window-login platform never emits a QR event; without a state change it would read as
      // "starting" for the whole wait. Report that the browser window is open instead.
      const session = { id: key, key, platform, account,
        state: kind === "window" ? "waiting" : "starting", qrcode: null,
        message: kind === "window" ? "请在打开的浏览器窗口中完成登录。" : "",
        accountFile: "", child, closed: false, kind };
      sessions.set(key, session);
      session.expiry = setTimeout(() => close(session), sessionLifetimeMs);
      session.expiry.unref?.();
      let buffered = "";
      child.stdout?.setEncoding?.("utf8");
      child.stderr?.setEncoding?.("utf8");
      child.stdout?.on?.("data", chunk => {
        buffered += chunk;
        const lines = buffered.split(/\r?\n/);
        buffered = lines.pop() ?? "";
        for (const line of lines) handleLine(session, line);
      });
      child.stderr?.on?.("data", chunk => {
        // The setup logs progress and errors to stderr; keep the tail for diagnosis.
        session.stderr = ((session.stderr ?? "") + chunk).slice(-2000);
      });
      child.on?.("error", error => {
        if (session.state === "starting") {
          session.state = "failed";
          session.message = String(error?.message ?? error);
        }
      });
      child.on?.("close", code => {
        if (session.state === "starting" || session.state === "waiting") {
          // The process ended without a terminal event: report what it actually printed.
          session.state = "failed";
          session.message = session.stderr?.trim() || `登录进程退出（${code}）。`;
        }
      });
      return { started: true, ...snapshot(session) };
    },

    status(sessionId) {
      const [platform, ...rest] = String(sessionId ?? "").split(":");
      const session = sessions.get(`${platform}:${rest.join(":")}`) ?? sessions.get(sessionId);
      return session ? snapshot(session) : undefined;
    },

    cancel(sessionId) {
      const [platform, ...rest] = String(sessionId ?? "").split(":");
      const session = sessions.get(`${platform}:${rest.join(":")}`) ?? sessions.get(sessionId);
      if (!session) return false;
      close(session);
      return true;
    },

    list() { return [...sessions.values()].map(snapshot); },
    shutdown() { for (const session of [...sessions.values()]) close(session); }
  };
}

/**
 * The same callback payload shape is used by every setup, but the image field differs:
 * Xiaohongshu names it `image_data_url`, others return `qrcode`/`qr_code`. Normalise so a
 * caller can always render one field.
 */
export function qrcodeImage(payload) {
  if (!payload || typeof payload !== "object") return { dataUrl: "", imagePath: "" };
  const dataUrl = String(payload.image_data_url ?? payload.qrcode_data_url ?? payload.qr_code ?? payload.image_url ?? "");
  const imagePath = String(payload.image_path ?? payload.qrcode_path ?? "");
  return { dataUrl: dataUrl.startsWith("data:image/") ? dataUrl : "", imagePath };
}
