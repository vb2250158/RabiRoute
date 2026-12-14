import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync, withFileLockSync } from "@rabiroute/host-api/shared/filePersistence";
import { createAsyncLocalSecretProtector } from "@rabiroute/host-api/shared/localSecretProtection";
import { isAccountId } from "./protocol.js";

export type BusinessCredentialInput = Readonly<{ businessId: string; appId: string; accessToken: string; appSecret: string }>;
type CredentialSummary = Readonly<{ endpointAccountId: string; businessId: string; appId: string; accountLabel: string; verifiedAt: string }>;
type CredentialFile = CredentialSummary & Readonly<{ protection: string; cipher: string }>;
export type BusinessCredential = BusinessCredentialInput & CredentialSummary;

const scope = ".tiktok-business";
const filename = "credentials.json";

export function credentialInput(value: Readonly<Record<string, unknown>>): BusinessCredentialInput {
  const businessId = value.businessId;
  const { accessToken, appSecret, appId } = value;
  const safeSecret = (item: unknown): item is string => typeof item === "string" && /^[\x21-\x7e]{1,4096}$/.test(item);
  if (!isAccountId(businessId) || !safeSecret(accessToken) || !safeSecret(appSecret) || !isAccountId(appId)) {
    throw new Error("填写有效的 Business ID、App ID、Access Token 和 App Secret。");
  }
  return { businessId, accessToken, appSecret, appId };
}

export function createCredentialStore(dataDir: string) {
  const folder = path.join(dataDir, scope);
  const file = path.join(folder, filename);
  const protector = createAsyncLocalSecretProtector(folder);
  let cached: { cipher: string; value: Promise<BusinessCredential | undefined> } | undefined;

  function read(): CredentialFile | undefined {
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const parsed = JSON.parse(raw) as CredentialFile;
    if (parsed.protection !== protector.scheme || !parsed.cipher || !isAccountId(parsed.businessId)) {
      throw new Error("TikTok Business 本机凭据存储不可读取。");
    }
    return parsed;
  }

  function publicSummary(saved: CredentialFile): CredentialSummary {
    const { endpointAccountId, businessId, appId, accountLabel, verifiedAt } = saved;
    return { endpointAccountId, businessId, appId, accountLabel, verifiedAt };
  }

  return {
    summary() {
      const saved = read();
      return saved && publicSummary(saved);
    },
    resolve(): Promise<BusinessCredential | undefined> {
      const saved = read();
      if (!saved) { cached = undefined; return Promise.resolve(undefined); }
      if (cached?.cipher === saved.cipher) return cached.value;
      const value = protector.unprotect(saved.cipher).then(plaintext => ({
        ...credentialInput({ ...JSON.parse(plaintext), businessId: saved.businessId, appId: saved.appId }),
        ...publicSummary(saved)
      }), error => {
        if (cached?.cipher === saved.cipher) cached = undefined;
        throw error;
      });
      cached = { cipher: saved.cipher, value };
      return value;
    },
    async save(input: BusinessCredentialInput, accountLabel: string, signal: AbortSignal) {
      const { businessId, appId, ...secret } = input;
      const cipher = await protector.protect(JSON.stringify(secret), signal);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      return withFileLockSync(file + ".lock", () => {
        signal.throwIfAborted();
        const existing = read();
        if (existing && (existing.businessId !== businessId || existing.appId !== appId)) {
          throw new Error("此消息端已经绑定另一 TikTok 账号或应用。请先解除旧授权再连接。");
        }
        const current = { endpointAccountId: existing?.endpointAccountId ?? randomUUID(), businessId, appId, accountLabel,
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
