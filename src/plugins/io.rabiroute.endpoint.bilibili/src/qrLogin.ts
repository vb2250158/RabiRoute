import QRCode from "qrcode";
import { EventEmitter, once } from "node:events";
import { createCredentialStore, type InboxCredentialInput } from "./credentials.js";
import { writeInventoryCredential } from "./inventoryMirror.js";

const generateUrl = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate";
const pollUrl = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll";
const sessionLifetime = 3 * 60_000;
const pollInterval = 2_000;

/** Bilibili terminal codes: 0 confirmed, 86038 expired, 86090 scanned, 86101 waiting. */
const confirmed = 0;
const expired = 86038;
const scanned = 86090;

export type QrLoginState =
  | { state: "waiting"; qrCodeDataUrl?: string; scanned?: boolean }
  | { state: "ready"; uid: string; accountLabel: string }
  | { state: "failed"; message: string }
  | { state: "cancelled" };

type Session = {
  result: QrLoginState;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  updates: EventEmitter;
};

// `bili_jct` is the CSRF token the submission path needs. It is optional at sign-in (the inbox
// never uses it), so a response without one still counts as a complete login.
type QrCredentials = Readonly<{ uid: string; sessdata: string; biliJct?: string }>;

function readUidFromCookie(cookie: string): string {
  const match = /(?:^|[;&?\s])DedeUserID=([1-9][0-9]{0,15})(?:$|[;&?\s])/.exec(cookie);
  return match ? match[1] : "";
}

function readJctFromCookie(cookie: string): string {
  const match = /(?:^|[;&?\s])bili_jct=([A-Za-z0-9%._~+/=-]{1,4096})(?:$|[;&?\s])/.exec(cookie);
  return match ? match[1] : "";
}

export function readCredentialFromCookies(raw: readonly string[]): QrCredentials | undefined {
  const cookies = raw.join("; ");
  // Confirmed logins arrive either as Set-Cookie headers or as the jump URL's query string.
  const sessdata = (/(?:^|[;&?\s])SESSDATA=([A-Za-z0-9%._~+\/=-]{1,4096})(?:$|[;&?\s])/.exec(cookies) || [])[1] || "";
  const uid = readUidFromCookie(cookies);
  if (!/^[1-9][0-9]{0,15}$/.test(uid) || !/^[A-Za-z0-9%._~+\/=-]{1,4096}$/.test(sessdata)) return undefined;
  const biliJct = readJctFromCookie(cookies);
  return biliJct ? { uid, sessdata, biliJct } : { uid, sessdata };
}

export function createBilibiliQrLogin(options: Readonly<{
  routeDataDir: (routeId: string) => string | undefined;
  lifetime: AbortSignal;
  request?: typeof fetch;
  now?: () => number;
}>) {
  const sessions = new Map<string, Session>();
  const request = options.request ?? fetch;
  options.lifetime.addEventListener("abort", () => {
    for (const session of sessions.values()) {
      clearTimeout(session.timer);
      session.controller.abort();
    }
    sessions.clear();
  }, { once: true });

  function finish(id: string, session: Session, result: QrLoginState): void {
    clearTimeout(session.timer);
    session.result = result;
    session.controller.abort();
    session.timer = setTimeout(() => sessions.delete(id), sessionLifetime).unref();
    session.updates.emit("changed");
  }

  function fail(id: string, session: Session, message: string): void {
    if (!session.controller.signal.aborted) finish(id, session, { state: "failed", message });
  }

  async function publishQr(id: string, session: Session, url: string): Promise<boolean> {
    try {
      const qrCodeDataUrl = await QRCode.toDataURL(url, { width: 384 });
      if (session.controller.signal.aborted) return false;
      session.result = { state: "waiting", qrCodeDataUrl, scanned: false };
      session.updates.emit("changed");
      return true;
    } catch {
      fail(id, session, "无法生成 B 站登录二维码，请重试。");
      return false;
    }
  }

  async function persist(id: string, session: Session, routeId: string, credential: QrCredentials): Promise<void> {
    const dataDir = options.routeDataDir(routeId);
    if (!dataDir) { fail(id, session, "消息端已不存在，请重新打开设置。"); return; }
    try {
      const name = await verifyAccount(credential, AbortSignal.any([options.lifetime, session.controller.signal]));
      if (session.controller.signal.aborted || options.lifetime.aborted) return;
      const store = createCredentialStore(dataDir);
      await store.save(credential, name, AbortSignal.any([options.lifetime, session.controller.signal]));
      // One sign-in feeds the inbox, the duplicate check and submission: mirror the same session
      // into the credential file those read, so a scan does not leave two halves out of step.
      writeInventoryCredential({ uid: credential.uid, sessdata: credential.sessdata, biliJct: credential.biliJct });
      finish(id, session, { state: "ready", uid: credential.uid, accountLabel: name });
    } catch {
      fail(id, session, "B 站扫码已确认，但账号校验或保存失败，请重试。");
    }
  }

  async function verifyAccount(credential: QrCredentials, signal: AbortSignal): Promise<string> {
    const response = await request("https://api.bilibili.com/x/web-interface/nav", {
      redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      headers: { Cookie: "SESSDATA=" + credential.sessdata }
    });
    const result = response.ok ? await response.json() as { code?: number; data?: { isLogin?: boolean; mid?: number; uname?: string } } : null;
    if (result?.code !== 0 || result.data?.isLogin !== true || String(result.data.mid) !== credential.uid) {
      throw new Error("哔哩哔哩账号校验失败。");
    }
    return String(result.data.uname || credential.uid).slice(0, 100);
  }

  async function poll(id: string, session: Session, routeId: string, key: string): Promise<void> {
    const signal = session.controller.signal;
    const deadline = (options.now?.() ?? Date.now()) + sessionLifetime;
    while (!signal.aborted && !options.lifetime.aborted) {
      if ((options.now?.() ?? Date.now()) > deadline) { fail(id, session, "二维码已过期，请重新扫码。"); return; }
      try {
        const response = await request(pollUrl + "?qrcode_key=" + encodeURIComponent(key), {
          redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          headers: { "User-Agent": "Mozilla/5.0" }
        });
        const body = response.ok ? await response.json() as {
          code?: number;
          data?: { code?: number; url?: string; message?: string };
        } : null;
        const code = body?.data?.code;
        const cookie = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
        if (code === confirmed) {
          const credential = readCredentialFromCookies(cookie) ?? readCredentialFromCookies([body?.data?.url ?? ""]);
          if (!credential) { fail(id, session, "B 站返回的登录凭据不完整，请重新扫码。"); return; }
          await persist(id, session, routeId, credential);
          return;
        }
        if (code === expired) { fail(id, session, "二维码已过期，请重新扫码。"); return; }
        if (code === scanned && session.result.state === "waiting" && !session.result.scanned) {
          session.result = { ...session.result, scanned: true };
          session.updates.emit("changed");
        }
        await sleep(pollInterval, signal);
      } catch (error) {
        if (signal.aborted || options.lifetime.aborted) return;
        if (error instanceof Error && error.name === "AbortError") { await sleep(pollInterval, session.controller.signal).catch(() => undefined); continue; }
        fail(id, session, "B 站扫码状态查询中断，请重新扫码。");
        return;
      }
    }
  }

  function start(id: string, routeId: string): Session {
    const session: Session = { result: { state: "waiting" }, controller: new AbortController(),
      updates: new EventEmitter().setMaxListeners(0) };
    sessions.set(id, session);
    session.timer = setTimeout(() => fail(id, session, "二维码已过期，请重新扫码。"), sessionLifetime).unref();
    void (async () => {
      try {
        const response = await request(generateUrl, {
          redirect: "error", signal: AbortSignal.any([session.controller.signal, AbortSignal.timeout(10000)]),
          headers: { "User-Agent": "Mozilla/5.0" }
        });
        const body = response.ok ? await response.json() as { code?: number; data?: { url?: string; qrcode_key?: string } } : null;
        const url = String(body?.data?.url || "");
        const key = String(body?.data?.qrcode_key || "");
        if (body?.code !== 0 || !url || !/^[A-Za-z0-9]{1,64}$/.test(key)) {
          fail(id, session, "B 站未返回可用的登录二维码，请重试。"); return;
        }
        if (!await publishQr(id, session, url)) return;
        await poll(id, session, routeId, key);
      } catch {
        if (!session.controller.signal.aborted) fail(id, session, "无法连接 B 站登录服务，请重试。");
      }
    })();
    return session;
  }

  return {
    start,
    session(id: string) { return sessions.get(id); },
    cancel(id: string) {
      const session = sessions.get(id);
      if (session && session.result.state === "waiting") finish(id, session, { state: "cancelled" });
      return session?.result;
    },
    /** Keep the saved credential usable for the manual path too. */
    saveManual(routeId: string, input: InboxCredentialInput, name: string, signal: AbortSignal) {
      const dataDir = options.routeDataDir(routeId);
      if (!dataDir) throw new Error("请先保存 B 站消息端。");
      const saved = createCredentialStore(dataDir).save(input, name, signal);
      // The manual UID+SESSDATA path must leave the check/submission credential in step too.
      void saved.then(() => writeInventoryCredential({ uid: input.uid, sessdata: input.sessdata }));
      return saved;
    },
    verifyAccount
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(Object.assign(new Error("aborted"), { name: "AbortError" })); return; }
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    function abort() { clearTimeout(timer); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }
    signal.addEventListener("abort", abort, { once: true });
  });
}
