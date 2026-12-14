import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync, withFileLockSync } from "@rabiroute/host-api/shared/filePersistence";
import { createAsyncLocalSecretProtector } from "@rabiroute/host-api/shared/localSecretProtection";

/**
 * Personal-account session cookies captured by the shared browser login.
 *
 * Only the cookies the platform treats as the account session are kept, and they are encrypted
 * with the same host-local secret protection the other message endpoints use. The plaintext never
 * leaves this process.
 */
export type AccountCookies = Readonly<Record<string, string>>;

type StoredAccount = Readonly<{
  protection: string; cipher: string; cookieNames: string[]; capturedAt: string;
}>;

const scope = ".browser-account";
const filename = "session.json";

/** The cookie names each platform treats as the account session. */
/**
 * The cookie names each platform treats as the account session.
 *
 * Verified against the live pages: X stores only `auth_token` (plus its CSRF token) after a
 * password/phone sign-in, while Xiaohongshu and Douyin keep several device and session cookies.
 */
export const sessionCookieNames: Readonly<Record<string, readonly string[]>> = Object.freeze({
  xiaohongshu: Object.freeze(["web_session", "a1", "webId", "gid"]),
  douyin: Object.freeze(["sessionid", "sessionid_ss", "sid_tt", "uid_tt", "passport_csrf_token"]),
  x: Object.freeze(["auth_token", "ct0", "twid"])
});

/** Keep only named, printable, bounded cookie values; everything else is dropped. */
export function sessionCookies(raw: unknown, names: readonly string[]): AccountCookies {
  const kept: Record<string, string> = {};
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  for (const name of names) {
    const value = source[name];
    if (typeof value === "string" && value.length > 0 && value.length <= 4096 && /^[\x20-\x7E]+$/.test(value)) {
      kept[name] = value;
    }
  }
  return kept;
}

export function createAccountCookieStore(dataDir: string) {
  const folder = path.join(dataDir, scope);
  const file = path.join(folder, filename);
  const protector = createAsyncLocalSecretProtector(folder);
  let cached: { cipher: string; value: Promise<AccountCookies | undefined> } | undefined;

  function read(): StoredAccount | undefined {
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const parsed = JSON.parse(raw) as StoredAccount;
    if (parsed.protection !== protector.scheme || !parsed.cipher || !Array.isArray(parsed.cookieNames)) {
      throw new Error("本机账号凭据存储不可读取。");
    }
    return parsed;
  }

  return {
    summary() {
      const saved = read();
      return saved ? { capturedAt: saved.capturedAt, cookieNames: saved.cookieNames } : undefined;
    },
    resolve(): Promise<AccountCookies | undefined> {
      const saved = read();
      if (!saved) { cached = undefined; return Promise.resolve(undefined); }
      if (cached?.cipher === saved.cipher) return cached.value;
      const value = protector.unprotect(saved.cipher).then(
        plaintext => JSON.parse(plaintext) as AccountCookies,
        error => {
          if (cached?.cipher === saved.cipher) cached = undefined;
          throw error;
        });
      cached = { cipher: saved.cipher, value };
      return value;
    },
    async save(cookies: AccountCookies, signal: AbortSignal) {
      const names = Object.keys(cookies);
      if (!names.length) throw new Error("没有可保存的登录凭据。");
      const cipher = await protector.protect(JSON.stringify(cookies), signal);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      return withFileLockSync(file + ".lock", () => {
        signal.throwIfAborted();
        const current: StoredAccount = { protection: protector.scheme, cipher, cookieNames: names,
          capturedAt: new Date().toISOString() };
        atomicWriteFileSync(file, JSON.stringify(current) + "\n", { mode: 0o600 });
        cached = undefined;
        return { capturedAt: current.capturedAt, cookieNames: current.cookieNames };
      });
    },
    clear(signal: AbortSignal) {
      if (!fs.existsSync(folder)) return;
      withFileLockSync(file + ".lock", () => {
        signal.throwIfAborted();
        try { fs.unlinkSync(file); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        cached = undefined;
      });
    }
  };
}

/** Shared operation shape for a Route-bound account credential, used by every endpoint. */
export function createAccountOperations(options: Readonly<{
  endpointType: string;
  platform: "xiaohongshu" | "douyin" | "x";
  manager: Readonly<{
    readOnly: boolean;
    readRoute(routeId: string): Readonly<{ messageAdapters?: string[]; messageAdapterType?: string }> | undefined;
    routeDataDir(routeId: string): string | undefined;
  }>;
}>) {
  const { endpointType, platform, manager } = options;
  const path = `/api/message/${endpointType}/routes/:routeId/account`;
  const envelope = { mediaType: "application/json", schema: { type: "object", additionalProperties: true } };
  const empty = { type: "object", additionalProperties: false } as const;
  const required = sessionCookieNames[platform][0] ?? "";
  const methods = [["PUT", "save"], ["GET", "read"], ["DELETE", "delete"]] as const;
  return methods.map(([method, action]) => ({
    contract: {
      operationId: `${endpointType}.account.${action}`, contractVersion: "1.0.0", method, pathTemplate: path,
      exposure: "public" as const, transport: "http" as const,
      description: action === "save" ? "保存浏览器登录得到的本机账号凭据"
        : action === "read" ? "读取本机账号凭据摘要" : "移除本机账号凭据",
      request: {
        path: { ...empty, properties: { routeId: { type: "string", minLength: 1 } }, required: ["routeId"] },
        query: empty, headers: { type: "object", additionalProperties: true },
        body: action === "save" ? { kind: "json" as const, maxBytes: 32_768, schema: { ...empty,
          properties: { cookies: { type: "object", additionalProperties: { type: "string" } } },
          required: ["cookies"] } } : { kind: "none" as const }
      },
      responses: { "200": envelope, default: envelope },
      effects: { mode: action === "read" ? "read-only" as const : "credential-management" as const,
        description: "浏览器登录捕获的个人账号凭据，由本机加密保存。" },
      recovery: { strategy: "read-current-state", description: "重新读取同一 Route 的账号状态。" },
      validators: [{ id: `${endpointType}-account-route`, description: "核对 Route 与本端绑定。" }]
    },
    async handler(input: { path: Record<string, unknown>; body?: Record<string, unknown>; signal?: AbortSignal }) {
      const fail = (status: number, message: string) => ({ status, body: { code: -1, message } });
      const routeId = String(input.path.routeId ?? "");
      const dataDir = manager.routeDataDir(routeId);
      const route = manager.readRoute(routeId);
      if (!dataDir || !route || !(route.messageAdapters?.includes(endpointType) || route.messageAdapterType === endpointType)) {
        return fail(404, "请先保存这个消息端。");
      }
      const store = createAccountCookieStore(dataDir);
      const signal = input.signal ?? new AbortController().signal;
      try {
        if (action === "save") {
          if (manager.readOnly) return fail(503, "当前服务暂不可更新账号凭据。");
          const kept = sessionCookies(input.body?.cookies, sessionCookieNames[platform]);
          if (!kept[required]) return fail(400, "登录凭据不完整，请重新登录。");
          return { status: 200, body: { code: 0, data: await store.save(kept, signal) } };
        }
        if (action === "delete") {
          if (manager.readOnly) return fail(503, "当前服务暂不可更新账号凭据。");
          store.clear(signal);
          return { status: 200, body: { code: 0, data: null } };
        }
        return { status: 200, body: { code: 0, data: store.summary() ?? null } };
      } catch (error) {
        return fail(400, error instanceof Error ? error.message : "账号凭据操作未完成。");
      }
    }
  }));
}
