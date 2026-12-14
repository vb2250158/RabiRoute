import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync, withFileLockSync } from "@rabiroute/host-api/shared/filePersistence";
import { createAsyncLocalSecretProtector } from "@rabiroute/host-api/shared/localSecretProtection";
const isAccountId = (id: unknown): id is string => typeof id === "string" && /^[1-9][0-9]{0,15}$/.test(id);

export type InboxCredentialInput = Readonly<{ uid: string; sessdata: string }>;
type CredentialSummary = Readonly<{ endpointAccountId: string; uid: string; accountLabel: string; verifiedAt: string }>;
type CredentialFile = CredentialSummary & Readonly<{ protection: string; cipher: string }>;
export type InboxCredential = InboxCredentialInput & CredentialSummary;

const scope = ".bilibili-inbox";
const filename = "credentials.json";

export function credentialInput(value: Readonly<Record<string, unknown>>): InboxCredentialInput {
  const { uid, sessdata } = value;
  if (!isAccountId(uid) || typeof sessdata !== "string" || !/^[A-Za-z0-9%._~+\/=-]{1,4096}$/.test(sessdata)) {
    throw new Error("填写有效的 UID 和单独的 SESSDATA 值。");
  }
  return { uid, sessdata };
}

export async function verifyIdentity(input: InboxCredentialInput, signal: AbortSignal, fetcher = fetch): Promise<string> {
  const response = await fetcher("https://api.bilibili.com/x/web-interface/nav", {
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    headers: { Cookie: "SESSDATA=" + input.sessdata }
  });
  const result = response.ok ? await response.json() : null;
  if (result?.code !== 0 || result.data?.isLogin !== true || String(result.data.mid) !== input.uid) {
    throw new Error("哔哩哔哩账号校验失败，请检查 UID 和登录状态。");
  }
  return String(result.data.uname || input.uid).slice(0, 100);
}

export function createCredentialStore(dataDir: string) {
  const folder = path.join(dataDir, scope);
  const file = path.join(folder, filename);
  const protector = createAsyncLocalSecretProtector(folder);
  let cached: { cipher: string; value: Promise<InboxCredential | undefined> } | undefined;

  function read(): CredentialFile | undefined {
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const parsed = JSON.parse(raw) as CredentialFile;
    if (parsed.protection !== protector.scheme || !parsed.cipher || !isAccountId(parsed.uid)) {
      throw new Error("哔哩哔哩消息 本机凭据存储不可读取。");
    }
    return parsed;
  }

  function publicSummary(saved: CredentialFile): CredentialSummary {
    const { endpointAccountId, uid, accountLabel, verifiedAt } = saved;
    return { endpointAccountId, uid, accountLabel, verifiedAt };
  }

  return {
    summary() {
      const saved = read();
      return saved && publicSummary(saved);
    },
    resolve(): Promise<InboxCredential | undefined> {
      const saved = read();
      if (!saved) { cached = undefined; return Promise.resolve(undefined); }
      if (cached?.cipher === saved.cipher) return cached.value;
      const value = protector.unprotect(saved.cipher).then(plaintext => ({
        ...credentialInput({ ...JSON.parse(plaintext), uid: saved.uid }),
        ...publicSummary(saved)
      }), error => {
        if (cached?.cipher === saved.cipher) cached = undefined;
        throw error;
      });
      cached = { cipher: saved.cipher, value };
      return value;
    },
    async save(input: InboxCredentialInput, accountLabel: string, signal: AbortSignal) {
      const { uid, ...secret } = input;
      const cipher = await protector.protect(JSON.stringify(secret), signal);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      return withFileLockSync(file + ".lock", () => {
        signal.throwIfAborted();
        const existing = read();
        if (existing && (existing.uid !== uid)) {
          throw new Error("此消息端已经绑定另一 B 站 账号。请先解除旧授权再连接。");
        }
        const current = { endpointAccountId: existing?.endpointAccountId ?? randomUUID(), uid, accountLabel,
          verifiedAt: new Date().toISOString(), protection: protector.scheme, cipher };
        atomicWriteFileSync(file, JSON.stringify(current) + "\n", { mode: 0o600 });
        return publicSummary(current);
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
