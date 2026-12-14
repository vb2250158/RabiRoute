import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync, withFileLockSync } from "@rabiroute/host-api/shared/filePersistence";
import { createLocalSecretProtector, type LocalSecretProtector } from "@rabiroute/host-api/shared/localSecretProtection";
import { pluginStorageRoot } from "@rabiroute/host-api/shared/pluginStorage";
import { applicationRuntimeLayout } from "@rabiroute/host-api/shared/runtimeLayout";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";

export type DshSessionCredential = { cookie: string; expiresAt: number };
type ConnectionRecord = {
  origin: string;
  state: "connected" | "disconnected";
  updatedAt: string;
  expiresAt?: number;
  protection?: string;
  protectedCredential?: string;
};
type ConnectionDocument = { schemaVersion: 1; revision: number; connections: unknown[] };
export type DshConnectionDiagnostic = { rowIndex: number; baseUrl?: string; code: "invalid_connection"; message: string };
export type DshConnectionResolution =
  | (DshSessionCredential & { state: "connected" })
  | { state: "expired" | "disconnected"; cookie?: undefined };

export class DshConnectionError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function dshConnectionFile(): string {
  return path.join(pluginStorageRoot("io.rabiroute.agent.dsh", undefined, applicationRuntimeLayout(process.env)), "credentials", "connections.json");
}

export function dshLocalOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new DshConnectionError("DSH connection address is invalid."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash
    || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new DshConnectionError("DSH connection requires a clean local HTTP(S) origin.");
  }
  return url.origin;
}

function connectionOrigin(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || typeof (value as ConnectionRecord).origin !== "string") return undefined;
  try { return dshLocalOrigin((value as ConnectionRecord).origin); }
  catch { return undefined; }
}

/** Machine-private authentication only; no session, Route, or business state. */
export class DshConnectionStore {
  private readonly credentialCache = new Map<string, { protectedValue: string; credential: DshSessionCredential; until: number }>();
  constructor(
    readonly filePath = dshConnectionFile(),
    private readonly protector: LocalSecretProtector = createLocalSecretProtector(path.dirname(filePath))
  ) {}

  private readDocument(): ConnectionDocument {
    try {
      const stat = fs.lstatSync(this.filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw new Error("invalid");
      const value = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as ConnectionDocument;
      if (value?.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0
        || !Array.isArray(value.connections) || value.connections.length > 100) throw new Error("invalid");
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, revision: 0, connections: [] };
      throw new DshConnectionError("DSH saved connections are unreadable; restore the local connection settings.", 500);
    }
  }

  private readSnapshot() {
    const document = this.readDocument();
    const origins = document.connections.map(connectionOrigin), counts = new Map<string, number>();
    for (const origin of origins) if (origin) counts.set(origin, (counts.get(origin) ?? 0) + 1);
    const connections: ConnectionRecord[] = [], diagnostics: DshConnectionDiagnostic[] = [];
    document.connections.forEach((value, rowIndex) => {
      const baseUrl = origins[rowIndex], row = value as ConnectionRecord | null;
      if (!row || !baseUrl || row.origin !== baseUrl || counts.get(baseUrl)! > 1
        || !["connected", "disconnected"].includes(row.state) || typeof row.updatedAt !== "string"
        || row.state === "connected" && (!Number.isSafeInteger(row.expiresAt) || !row.protection
          || typeof row.protectedCredential !== "string" || !row.protectedCredential)) {
        diagnostics.push({ rowIndex, ...(baseUrl ? { baseUrl } : {}), code: "invalid_connection",
          message: "This saved DSH connection is unreadable; reconnect this address in connection settings. Duplicate addresses require repairing the saved connection file." });
      } else connections.push(row);
    });
    return { document, connections, diagnostics };
  }

  readMetadata(now = Date.now()) {
    const { document, connections, diagnostics } = this.readSnapshot();
    return {
      revision: document.revision,
      partial: diagnostics.length > 0,
      diagnostics,
      connections: connections.map(row => ({
        baseUrl: row.origin,
        state: row.state === "disconnected" ? "disconnected" : Number(row.expiresAt) <= now ? "expired" : "saved",
        updatedAt: row.updatedAt,
        ...(row.expiresAt !== undefined && row.expiresAt > 0 ? { expiresAt: row.expiresAt } : {})
      }))
    };
  }

  resolve(origin: string, now = Date.now(), assertAuthorized?: () => void): DshConnectionResolution | undefined {
    assertAuthorized?.();
    const { connections, diagnostics } = this.readSnapshot();
    const row = connections.find(item => item.origin === origin);
    assertAuthorized?.();
    if (diagnostics.some(item => item.baseUrl === origin) || !row && diagnostics.some(item => !item.baseUrl)) {
      throw new DshConnectionError("This DSH saved connection is unreadable; restore or reconnect its entry in connection settings.", 500);
    }
    if (!row) return undefined;
    if (row.state === "disconnected") return { state: "disconnected" };
    if (Number(row.expiresAt) <= now) return { state: "expired" };
    try {
      if (row.protection !== this.protector.scheme) throw new Error("protection mismatch");
      const cached = this.credentialCache.get(origin);
      if (cached && cached.protectedValue === row.protectedCredential && cached.credential.expiresAt === row.expiresAt && cached.until > now) {
        assertAuthorized?.();
        // Recheck the persisted ciphertext and expiry on every use. Keep the
        // decrypted value warm across active scans without extending the login.
        cached.until = Math.min(cached.credential.expiresAt, now + 60_000);
        return { state: "connected", ...cached.credential };
      }
      const value = JSON.parse(this.protector.unprotect(row.protectedCredential!)) as DshSessionCredential & { origin: string };
      if (value.origin !== origin || value.expiresAt !== row.expiresAt || !/^dsh-auth-[A-Za-z0-9_-]+=[A-Za-z0-9_.-]+$/.test(value.cookie)) throw new Error("invalid");
      const credential = { cookie: value.cookie, expiresAt: value.expiresAt };
      assertAuthorized?.();
      this.credentialCache.set(origin, { protectedValue: row.protectedCredential!, credential, until: Math.min(value.expiresAt, now + 60_000) });
      return { state: "connected", ...credential };
    } catch {
      // Preserve request-authority denial instead of disguising it as a login failure.
      assertAuthorized?.();
      throw new DshConnectionError("DSH saved authentication is unavailable to this system account; reconnect in WebGUI.", 401);
    }
  }

  connect(origin: string, credential: DshSessionCredential, expectedRevision: number, assertAuthorized?: () => void): void {
    assertAuthorized?.();
    origin = dshLocalOrigin(origin);
    if (!/^dsh-auth-[A-Za-z0-9_-]+=[A-Za-z0-9_.-]+$/.test(credential.cookie)
      || !Number.isSafeInteger(credential.expiresAt) || credential.expiresAt <= Date.now()) {
      throw new DshConnectionError("DSH session credential is invalid or expired.");
    }
    const protectedCredential = this.protector.protect(JSON.stringify({ ...credential, origin }));
    this.replace({ origin, state: "connected", updatedAt: new Date().toISOString(), expiresAt: credential.expiresAt,
      protection: this.protector.scheme, protectedCredential }, expectedRevision, assertAuthorized);
  }

  invalidate(origin: string, rejectedCookie: string, assertAuthorized?: () => void): void {
    assertAuthorized?.();
    withFileLockSync(`${this.filePath}.lock`, () => {
      assertAuthorized?.();
      const current = this.resolve(origin, Date.now(), assertAuthorized);
      if (current?.state !== "connected" || current.cookie !== rejectedCookie) return;
      const { document, connections } = this.readSnapshot();
      const row = connections.find(item => item.origin === origin)!;
      row.expiresAt = 0;
      row.updatedAt = new Date().toISOString();
      document.revision++;
      assertAuthorized?.();
      atomicWriteFileSync(this.filePath, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
      this.credentialCache.delete(origin);
      recordDataMutationAudit({ group: "security", event: "dsh_connection_rejected", owner: "DshConnectionStore", action: "invalidate",
        target: { type: "dsh_connection", id: origin }, dataSource: { kind: "file", id: "dsh-connections/connections.json" }, outcome: "committed" });
    });
  }

  disconnect(origin: string, expectedRevision: number, assertAuthorized?: () => void): void {
    assertAuthorized?.();
    this.replace({ origin: dshLocalOrigin(origin), state: "disconnected", updatedAt: new Date().toISOString() }, expectedRevision, assertAuthorized);
  }

  private replace(row: ConnectionRecord, expectedRevision: number, assertAuthorized?: () => void): void {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new DshConnectionError("DSH connection revision is required.");
    withFileLockSync(`${this.filePath}.lock`, () => {
      assertAuthorized?.();
      const document = this.readDocument();
      if (row.state === "connected" && Number(row.expiresAt) <= Date.now()) throw new DshConnectionError("DSH session credential expired before saving.", 401);
      if (document.revision !== expectedRevision) throw new DshConnectionError("DSH connections changed; refresh before retrying.", 409);
      const matches = document.connections.flatMap((item, index) => connectionOrigin(item) === row.origin ? [index] : []);
      if (matches.length > 1) throw new DshConnectionError("This DSH address has duplicate saved entries; repair its entries in the saved connection file before reconnecting.", 409);
      const index = matches[0] ?? -1;
      if (index < 0) {
        if (document.connections.length >= 100) throw new DshConnectionError("DSH connection limit reached.");
        document.connections.push(row);
      } else document.connections[index] = row;
      document.revision++;
      assertAuthorized?.();
      atomicWriteFileSync(this.filePath, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
      this.credentialCache.delete(row.origin);
      recordDataMutationAudit({ group: "security", event: "dsh_connection_updated", owner: "DshConnectionStore", action: row.state,
        target: { type: "dsh_connection", id: row.origin }, dataSource: { kind: "file", id: "dsh-connections/connections.json" },
        outcome: "committed", changes: [{ field: "authentication" }] });
    });
  }
}
