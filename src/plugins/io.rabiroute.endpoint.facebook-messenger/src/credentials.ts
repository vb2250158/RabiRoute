import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync, withFileLockSync } from "@rabiroute/host-api/shared/filePersistence";
import { createAsyncLocalSecretProtector } from "@rabiroute/host-api/shared/localSecretProtection";
import { isPageId } from "./protocol.js";

export type PageCredentialInput = Readonly<{ pageId: string; accessToken: string; appSecret: string; verifyToken: string }>;
type CredentialSummary = Readonly<{ endpointAccountId: string; pageId: string; accountLabel: string; verifiedAt: string }>;
type CredentialFile = CredentialSummary & Readonly<{ protection: string; cipher: string }>;
export type PageCredential = PageCredentialInput & CredentialSummary;

const scope = ".facebook-messenger";
const filename = "credentials.json";

export function credentialInput(value: Readonly<Record<string, unknown>>): PageCredentialInput {
  const pageId = value.pageId;
  const { accessToken, appSecret, verifyToken } = value;
  const safeSecret = (item: unknown): item is string => typeof item === "string" && /^[\x21-\x7e]{1,4096}$/.test(item);
  if (!isPageId(pageId) || !safeSecret(accessToken) || !safeSecret(appSecret) || !safeSecret(verifyToken)) {
    throw new Error("填写有效的 Page ID、Page Access Token、App Secret 和 Verify Token。");
  }
  return { pageId, accessToken, appSecret, verifyToken };
}

export function createCredentialStore(dataDir: string) {
  const folder = path.join(dataDir, scope);
  const file = path.join(folder, filename);
  const protector = createAsyncLocalSecretProtector(folder);
  let cached: { cipher: string; value: Promise<PageCredential | undefined> } | undefined;

  function read(): CredentialFile | undefined {
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const parsed = JSON.parse(raw) as CredentialFile;
    if (parsed.protection !== protector.scheme || !parsed.cipher || !isPageId(parsed.pageId)) {
      throw new Error("Facebook Messenger 本机凭据存储不可读取。");
    }
    return parsed;
  }

  function publicSummary(saved: CredentialFile): CredentialSummary {
    const { endpointAccountId, pageId, accountLabel, verifiedAt } = saved;
    return { endpointAccountId, pageId, accountLabel, verifiedAt };
  }

  return {
    summary() {
      const saved = read();
      return saved && publicSummary(saved);
    },
    resolve(): Promise<PageCredential | undefined> {
      const saved = read();
      if (!saved) { cached = undefined; return Promise.resolve(undefined); }
      if (cached?.cipher === saved.cipher) return cached.value;
      const value = protector.unprotect(saved.cipher).then(plaintext => ({
        ...credentialInput({ ...JSON.parse(plaintext), pageId: saved.pageId }),
        ...publicSummary(saved)
      }), error => {
        if (cached?.cipher === saved.cipher) cached = undefined;
        throw error;
      });
      cached = { cipher: saved.cipher, value };
      return value;
    },
    async save(input: PageCredentialInput, accountLabel: string, signal: AbortSignal) {
      const { pageId, ...secret } = input;
      const cipher = await protector.protect(JSON.stringify(secret), signal);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      return withFileLockSync(file + ".lock", () => {
        signal.throwIfAborted();
        const existing = read();
        if (existing && existing.pageId !== pageId) {
          throw new Error("此消息端已经绑定另一公共主页。请先解除旧授权再连接。");
        }
        const current = { endpointAccountId: existing?.endpointAccountId ?? randomUUID(), pageId, accountLabel,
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
