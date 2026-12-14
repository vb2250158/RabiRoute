import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Local account sessions captured by browser sign-in, owned by the login-browser subsystem.
 *
 * This is the one place Rabi keeps a platform session for platforms that have no message
 * endpoint (X today). Cookies are AES-256-GCM encrypted with a per-install key file created
 * mode 0600 inside the same directory; the plaintext never leaves this process.
 *
 * The data root mirrors the rest of Rabi: an explicit override, then `RABIROUTE_DATA_ROOT`,
 * then `%LOCALAPPDATA%/RabiRoute/data`. It never falls back to `process.cwd()`.
 */
export function resolveDataRoot(config, env = process.env) {
  const configured = config && typeof config === "object" ? String(config.dataRoot ?? "").trim() : "";
  if (configured) return configured;
  const fromEnv = String(env.RABIROUTE_DATA_ROOT ?? "").trim();
  if (fromEnv) return fromEnv;
  const base = env.LOCALAPPDATA || env.USERPROFILE || env.HOME || "";
  return path.join(base, "RabiRoute", "data");
}

const scope = ".login-browser-account";
const filename = "sessions.json";
const keyFilename = ".local-secrets.key";

/** The cookie names each browser-login platform treats as the account session. */
export const sessionCookieNames = Object.freeze({
  xiaohongshu: Object.freeze(["web_session", "a1", "webId", "gid"]),
  douyin: Object.freeze(["sessionid", "sessionid_ss", "sid_tt", "uid_tt", "passport_csrf_token"]),
  x: Object.freeze(["auth_token", "ct0", "twid"])
});

/** Keep only named, printable, bounded cookie values; everything else is dropped. */
export function pickSessionCookies(raw, names) {
  const kept = {};
  const source = raw && typeof raw === "object" ? raw : {};
  for (const name of names) {
    const value = source[name];
    if (typeof value === "string" && value.length > 0 && value.length <= 4096 && /^[\x20-\x7E]+$/.test(value)) {
      kept[name] = value;
    }
  }
  return kept;
}

function readOrCreateKey(folder) {
  const keyPath = path.join(folder, keyFilename);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(keyPath)) {
    try { fs.writeFileSync(keyPath, randomBytes(32), { flag: "wx", mode: 0o600 }); }
    catch (error) { if (error?.code !== "EEXIST") throw error; }
  }
  const key = fs.readFileSync(keyPath);
  if (key.length !== 32) throw new Error("本机密钥文件无效。");
  return key;
}

function encrypt(plaintext, folder) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", readOrCreateKey(folder), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { scheme: "local-aes-256-gcm-v1", payload: [iv, cipher.getAuthTag(), encrypted].map(v => v.toString("base64")).join(".") };
}

function decrypt(entry, folder) {
  const [ivText, tagText, encryptedText] = String(entry?.payload ?? "").split(".");
  if (!ivText || !tagText || !encryptedText) throw new Error("本机会话记录损坏。");
  const decipher = createDecipheriv("aes-256-gcm", readOrCreateKey(folder), Buffer.from(ivText, "base64"));
  decipher.setAuthTag(Buffer.from(tagText, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedText, "base64")), decipher.final()]).toString("utf8");
}

export function createBrowserAccountStore(dataRoot) {
  const folder = path.join(dataRoot, scope);
  const file = path.join(folder, filename);

  function readAll() {
    let raw;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (error) { if (error?.code === "ENOENT") return {}; throw error; }
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  }

  function writeAll(map) {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* best effort on Windows */ }
  }

  return {
    summary(platform) {
      const entry = readAll()[platform];
      return entry ? { platform, savedAt: entry.savedAt, cookieNames: entry.cookieNames } : undefined;
    },
    load(platform) {
      const entry = readAll()[platform];
      if (!entry) return undefined;
      try {
        const cookies = JSON.parse(decrypt(entry, folder));
        const names = sessionCookieNames[platform] ?? [];
        const picked = pickSessionCookies(cookies, names);
        return Object.keys(picked).length ? picked : undefined;
      } catch { return undefined; }
    },
    save(platform, rawCookies) {
      const names = sessionCookieNames[platform];
      if (!names) throw new Error("该平台不接受浏览器会话凭据。");
      const kept = pickSessionCookies(rawCookies, names);
      if (!names.length || !kept[names[0]]) throw new Error("登录凭据不完整，请重新登录。");
      const map = readAll();
      map[platform] = { ...encrypt(JSON.stringify(kept), folder), savedAt: new Date().toISOString(), cookieNames: Object.keys(kept) };
      writeAll(map);
      return { platform, savedAt: map[platform].savedAt, cookieNames: map[platform].cookieNames };
    },
    clear(platform) {
      const map = readAll();
      if (!map[platform]) return false;
      delete map[platform];
      writeAll(map);
      return true;
    }
  };
}
