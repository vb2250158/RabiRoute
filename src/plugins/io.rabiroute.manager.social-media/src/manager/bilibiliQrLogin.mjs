import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";

/**
 * Bilibili's own web sign-in, spoken directly.
 *
 * The CLI path (`sau bilibili login`) shells out to biliup, which wants a local interactive
 * terminal and is not always installed — so the unified login entry could not sign a Bilibili
 * account in at all. This drives Bilibili's own passport QR API instead (the same one the
 * inbox authorization uses) and writes the credential the check/submission paths read.
 *
 * Session shape mirrors the CLI bridge so callers treat every platform the same:
 *   { sessionId, platform, account, state, qrcode, message, accountFile }
 * where state is starting | waiting | ready | failed | cancelled.
 */

const generateUrl = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate";
const pollUrl = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll";
const pollInterval = 2000;
const confirmed = 0;
const expired = 86038;
const scanned = 86090;

function readUid(cookie) {
  const match = /(?:^|[;&?\s])DedeUserID=([1-9][0-9]{0,15})(?:$|[;&?\s])/.exec(cookie);
  return match ? match[1] : "";
}

function readJct(cookie) {
  const match = /(?:^|[;&?\s])bili_jct=([A-Za-z0-9%._~+/=-]{1,4096})(?:$|[;&?\s])/.exec(cookie);
  return match ? match[1] : "";
}

/** Pull the three Bilibili session values out of Set-Cookie headers or the jump URL. */
export function readCredentialFromCookies(raw) {
  const cookies = (Array.isArray(raw) ? raw : [raw]).join("; ");
  const sessdata = (/(?:^|[;&?\s])SESSDATA=([A-Za-z0-9%._~+\/=-]{1,4096})(?:$|[;&?\s])/.exec(cookies) || [])[1] || "";
  const uid = readUid(cookies);
  if (!/^[1-9][0-9]{0,15}$/.test(uid) || !/^[A-Za-z0-9%._~+\/=-]{1,4096}$/.test(sessdata)) return undefined;
  const biliJct = readJct(cookies);
  return biliJct ? { uid, sessdata, biliJct } : { uid, sessdata };
}

/** Where check/submission read the Bilibili credential from. */
export function resolveCredentialPath(dataRoot, env = process.env) {
  const explicit = String(env?.RABIROUTE_BILIBILI_INVENTORY_CREDENTIAL ?? "").trim();
  return explicit || path.join(dataRoot, "bilibili-inventory", "credential.json");
}

/**
 * Save the signed-in session into that credential file. An existing buvid3 for the same
 * account is kept (the submission needs it and the scan response does not return it); another
 * account's leftovers are not carried over.
 */
export function writeCredential(target, credential) {
  let buvid3 = "";
  try {
    const previous = JSON.parse(fs.readFileSync(target, "utf8"));
    if (String(previous.dedeuserid ?? previous.DedeUserID ?? "") === credential.uid) {
      buvid3 = String(previous.buvid3 ?? "");
    }
  } catch { /* no previous file */ }
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const payload = { sessdata: credential.sessdata, bili_jct: credential.biliJct ?? "", buvid3, dedeuserid: credential.uid };
  fs.writeFileSync(target, JSON.stringify(payload) + "\n", { mode: 0o600 });
}

async function verifyAccount(credential, request, signal) {
  const response = await request("https://api.bilibili.com/x/web-interface/nav", {
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    headers: { Cookie: "SESSDATA=" + credential.sessdata }
  });
  const body = response.ok ? await response.json() : null;
  if (body?.code !== 0 || body.data?.isLogin !== true || String(body.data.mid) !== credential.uid) {
    throw new Error("哔哩哔哩账号校验失败。");
  }
  return String(body.data.uname || credential.uid).slice(0, 100);
}

export function createBilibiliQrLogin(options = {}) {
  const request = options.request ?? fetch;
  const dataRoot = options.dataRoot ?? process.cwd();
  const env = options.env ?? process.env;
  const sessionLifetimeMs = options.sessionLifetimeMs ?? 3 * 60_000;
  const lifetime = options.lifetime;
  const sessions = new Map();

  function snapshot(session) {
    return { sessionId: `${session.platform}:${session.account}`, platform: session.platform,
      account: session.account, state: session.state, qrcode: session.qrcode ?? null,
      message: session.message ?? "", accountFile: session.accountFile ?? "" };
  }

  function finish(session, state, message = "") {
    if (session.finished) return;
    session.finished = true;
    session.state = state;
    session.message = message;
    clearTimeout(session.timer);
    try { session.controller.abort(); } catch { /* already aborted */ }
    // Keep the terminal receipt readable briefly, like the CLI bridge does.
    const cleanup = setTimeout(() => sessions.delete(session.key), 2 * 60_000);
    cleanup.unref?.();
  }

  function start(input = {}) {
    const platform = "bilibili";
    const account = String(input.account ?? "").trim() || "main";
    if (!account) return { started: false, error: "缺少账号名（--account）。" };
    const key = `${platform}:${account}`;
    const open = sessions.get(key);
    if (open && !open.finished) return { started: true, ...snapshot(open) };
    const session = { key, platform, account, state: "starting", qrcode: null, message: "",
      accountFile: "", controller: new AbortController(), timer: undefined };
    sessions.set(key, session);
    session.timer = setTimeout(() => finish(session, "failed", "二维码已过期，请重新扫码。"), sessionLifetimeMs);
    session.timer.unref?.();
    void run(session).catch(error => {
      if (!session.finished) finish(session, "failed", error instanceof Error ? error.message : "B 站登录失败。");
    });
    return { started: true, ...snapshot(session) };
  }

  async function run(session) {
    const signal = AbortSignal.any([session.controller.signal, ...(lifetime ? [lifetime] : [])]);
    const generated = await request(generateUrl, { redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), headers: { "User-Agent": "Mozilla/5.0" } });
    const body = generated.ok ? await generated.json() : null;
    const url = String(body?.data?.url || "");
    const key = String(body?.data?.qrcode_key || "");
    if (body?.code !== 0 || !url || !/^[A-Za-z0-9]{1,64}$/.test(key)) {
      finish(session, "failed", "B 站未返回可用的登录二维码，请重试。");
      return;
    }
    const dataUrl = await QRCode.toDataURL(url, { width: 384 });
    if (session.finished) return;
    session.qrcode = { image_data_url: dataUrl, image_path: "" };
    session.state = "waiting";
    while (!session.finished && !signal.aborted) {
      const response = await request(pollUrl + "?qrcode_key=" + encodeURIComponent(key), {
        redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        headers: { "User-Agent": "Mozilla/5.0" }
      });
      const polled = response.ok ? await response.json() : null;
      const code = polled?.data?.code;
      const cookies = response.headers?.getSetCookie?.() ?? [];
      if (code === confirmed) {
        const credential = readCredentialFromCookies(cookies) ?? readCredentialFromCookies([polled?.data?.url ?? ""]);
        if (!credential) { finish(session, "failed", "B 站返回的登录凭据不完整，请重新扫码。"); return; }
        try {
          const name = await verifyAccount(credential, request, signal);
          const target = resolveCredentialPath(dataRoot, env);
          writeCredential(target, credential);
          if (session.finished) return;
          session.accountFile = target;
          finish(session, "ready", `账号 ${name} 已登录。`);
        } catch (error) {
          if (!session.finished) finish(session, "failed", error instanceof Error ? error.message : "B 站账号校验或保存失败。");
        }
        return;
      }
      if (code === expired) { finish(session, "failed", "二维码已过期，请重新扫码。"); return; }
      if (code === scanned && session.qrcode && !session.qrcode.scanned) {
        session.qrcode = { ...session.qrcode, scanned: true };
      }
      if (session.qrcode && session.qrcode.scanned) session.message = "已扫码，请在手机上确认登录。";
      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }
  }

  return {
    start,
    status(sessionId) {
      const session = sessions.get(String(sessionId ?? ""));
      return session ? snapshot(session) : undefined;
    },
    cancel(sessionId) {
      const session = sessions.get(String(sessionId ?? ""));
      if (!session) return false;
      finish(session, "cancelled");
      return true;
    },
    shutdown() { for (const session of sessions.values()) finish(session, "cancelled"); },
  };
}
