import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { atomicWriteFileSync, withFileLockSync } from "../shared/filePersistence.js";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";

export const DURABLE_DELIVERY_RECEIPT_STATES = Object.freeze(["reserved", "sending", "completed", "uncertain"] as const);
export type DurableDeliveryReceiptState = (typeof DURABLE_DELIVERY_RECEIPT_STATES)[number];

export type DurableDeliveryReceipt<TResult> = {
  version: 1;
  deliveryId: string;
  requestDigest: string;
  state: DurableDeliveryReceiptState;
  createdAt: string;
  updatedAt: string;
  audit?: unknown;
  result?: TResult;
  error?: string;
  executionId?: string;
  executionScope?: string;
  executionSettled?: string;
  ownerHost?: string;
  ownerPid?: number;
  leaseExpiresAt?: string;
  leaseDurationMs?: number;
  renewal?: "mtime";
};

export type DurableDeliveryOutcome<TResult> =
  | { state: "completed"; deliveryId: string; duplicate: boolean; result: TResult }
  | { state: "in_progress" | "uncertain" | "conflict"; deliveryId: string; duplicate: boolean; reason: string };

/** Internal synchronous maintenance only. No admission, disclosure or delivery work here. */
type CompletionObserver<TResult> = (receipt: Readonly<DurableDeliveryReceipt<TResult>>) => void;

function notifyCompletion<TResult>(observer: CompletionObserver<TResult> | undefined, receipt: DurableDeliveryReceipt<TResult>): void {
  // Publication precedes revocation checks and asynchronous cleanup. Failure of a
  // derived index cannot turn a durable commit into a retryable delivery.
  try { observer?.(receipt); } catch { /* The persisted receipt remains authoritative. */ }
}

export type DurableDeliveryOptions<TResult> = {
  rootDir: string;
  namespace: string;
  deliveryId: unknown;
  payload: unknown;
  audit?: unknown;
  /** Trusted execution owner identity for operations reconciled after the callback exits. */
  executionScope?: string;
  /** Internal original-admission fence; never part of payload, audit or digest. */
  requestAuthority?: () => void;
  onCompletionCommitted?: CompletionObserver<TResult>;
  deliver: () => Promise<TResult>;
  recover?: (error: unknown) => Promise<
    | { state: "completed"; result: TResult }
    | { state: "retry" }
    | { state: "in_progress" | "uncertain"; reason: string }
  >;
  /** Mutation-only escape hatch: an owning replacement may prove an existing
   * uncertain receipt before deciding whether one retry is safe. Ordinary
   * message delivery deliberately leaves this disabled. */
  recoverExistingUncertain?: boolean;
  /** A proven, non-committing rejection (for example an optimistic CAS miss)
   * must not become a terminal idempotency receipt. */
  retryableRejection?: (result: TResult) => boolean;
  waitForCompletionMs?: number;
  executionLeaseMs?: number;
};

export type DurableDeliveryVerification<TResult> =
  | { state: "completed"; result: TResult }
  | { state: "uncertain"; reason: string };

/** Internal trusted-callers only. Verification must prove the original delivery
 * from authoritative evidence; this primitive never sends or authorizes retry. */
export type DurableDeliveryReconcileOptions<TResult> = {
  rootDir: string;
  namespace: string;
  deliveryId: unknown;
  payload: unknown;
  /** Nonserialized admission fence, checked before disclosure and durable commit. */
  requestAuthority?: () => void;
  onCompletionCommitted?: CompletionObserver<TResult>;
  verify: (receipt: Readonly<DurableDeliveryReceipt<TResult>>) => Promise<DurableDeliveryVerification<TResult>>;
};

const RECEIPT_VERSION = 1;
const DEFAULT_WAIT_MS = 5_000;
const DEFAULT_EXECUTION_LEASE_MS = 15 * 60_000;
const RECEIPT_HEARTBEAT_STOP_INDEX = 0;
const RECEIPT_HEARTBEAT_STATUS_INDEX = 1;
const RECEIPT_HEARTBEAT_FAILURE_INDEX = 2;
const RECEIPT_HEARTBEAT_STARTING = 0;
const RECEIPT_HEARTBEAT_ACTIVE = 1;
const RECEIPT_HEARTBEAT_FAILED = 2;
const RECEIPT_HEARTBEAT_STOPPED = 3;
const RECEIPT_HEARTBEAT_CONTROL_WORDS = 4;
const RECEIPT_HEARTBEAT_WAIT_TIMEOUT_MS = 10_000;

const RECEIPT_HEARTBEAT_WORKER_SOURCE = String.raw`
const fs = require("node:fs");
const { workerData, parentPort } = require("node:worker_threads");
const control = new Int32Array(workerData.control);
const STOP_INDEX = 0;
const STATUS_INDEX = 1;
const FAILURE_INDEX = 2;
const COUNT_INDEX = 3;
const STARTING = 0;
const ACTIVE = 1;
const FAILED = 2;
const STOPPED = 3;
const FAILURE_MISSING = 1;
const FAILURE_INVALID = 2;
const FAILURE_OWNER_CHANGED = 3;
const FAILURE_FENCED = 4;
const FAILURE_EXPIRED = 5;
const FAILURE_IO = 6;
const BUSY = "busy";

// Use the same exclusive-file owner record as filePersistence's mutation lock.
// A busy lock postpones a renewal; it does not revoke the execution's identity.
function acquireMutationLock() {
  let descriptor;
  try { descriptor = fs.openSync(workerData.mutationLockPath, "wx"); }
  catch (error) {
    if (error.code === "EEXIST" || (process.platform === "win32" && error.code === "EPERM"
      && error.syscall === "open" && error.path === workerData.mutationLockPath)) return false;
    throw error;
  }
  let created;
  let initializationError;
  try {
    created = fs.fstatSync(descriptor);
    fs.writeFileSync(descriptor, JSON.stringify({ owner: workerData.mutationLockOwner,
      host: workerData.ownerHost, pid: workerData.ownerPid, createdAt: Date.now() }) + "\n", "utf8");
    fs.fsyncSync(descriptor);
  } catch (error) { initializationError = error; }
  try { fs.closeSync(descriptor); } catch (error) { initializationError ||= error; }
  if (initializationError) {
    // The token may be only partly written. The exclusive descriptor's inode
    // proves this failed initialization owns the file; never delete a replacement.
    try {
      if (created && sameIdentity(created, fs.statSync(workerData.mutationLockPath))) fs.unlinkSync(workerData.mutationLockPath);
    } catch (cleanupError) { initializationError.cause ||= cleanupError; }
    throw initializationError;
  }
  return true;
}

function releaseMutationLock() {
  try {
    if (JSON.parse(fs.readFileSync(workerData.mutationLockPath, "utf8")).owner === workerData.mutationLockOwner)
      fs.unlinkSync(workerData.mutationLockPath);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
}

function publishStatus(status) {
  Atomics.store(control, STATUS_INDEX, status);
  Atomics.notify(control, STATUS_INDEX);
  parentPort.postMessage(status);
}

function fail(code) {
  if (Atomics.load(control, STATUS_INDEX) === FAILED) return false;
  Atomics.store(control, FAILURE_INDEX, code);
  publishStatus(FAILED);
  return false;
}

function heartbeatFailure(code) {
  const error = new Error("durable delivery heartbeat failed");
  error.heartbeatFailure = code;
  throw error;
}

function sameStat(left, right) {
  return left.mtimeMs === right.mtimeMs
    && left.size === right.size
    && left.dev === right.dev
    && left.ino === right.ino;
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function parseRecord(raw) {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function ownedRecord(record) {
  return record
    && record.version === workerData.version
    && record.deliveryId === workerData.deliveryId
    && record.requestDigest === workerData.digest
    && record.state === "sending"
    && record.executionId === workerData.executionId
    && typeof record.ownerHost === "string"
    && record.ownerHost.toLowerCase() === workerData.ownerHost.toLowerCase()
    && record.ownerPid === workerData.ownerPid
    && record.renewal === "mtime"
    && record.leaseDurationMs === workerData.leaseMs;
}

let renewedThrough = 0;

function renew() {
  let descriptor;
  let locked = false;
  let failure = 0;
  try {
    // Claim decisions and renewal share one linearization boundary. Never
    // touch mtime while a contender is deciding from an expired receipt.
    if (!acquireMutationLock()) {
      if (renewedThrough && renewedThrough <= Date.now()) heartbeatFailure(FAILURE_EXPIRED);
      return BUSY;
    }
    locked = true;
    descriptor = fs.openSync(workerData.receiptPath, "r+");
    const before = fs.fstatSync(descriptor);
    const raw = fs.readFileSync(descriptor, "utf8");
    const after = fs.fstatSync(descriptor);
    if (!sameStat(before, after)) heartbeatFailure(FAILURE_INVALID);
    const record = parseRecord(raw);
    if (!ownedRecord(record)) heartbeatFailure(FAILURE_FENCED);
    if (!Number.isFinite(record.leaseDurationMs) || record.leaseDurationMs <= 0) {
      heartbeatFailure(FAILURE_INVALID);
    }
    if (after.mtimeMs + record.leaseDurationMs <= Date.now()) {
      heartbeatFailure(FAILURE_EXPIRED);
    }
    const currentBefore = fs.statSync(workerData.receiptPath);
    if (!sameIdentity(after, currentBefore)) heartbeatFailure(FAILURE_OWNER_CHANGED);
    if (!ownedRecord(parseRecord(fs.readFileSync(workerData.receiptPath, "utf8")))) {
      heartbeatFailure(FAILURE_OWNER_CHANGED);
    }
    const renewedAt = new Date(Math.max(Date.now(), Math.ceil(after.mtimeMs) + 1));
    fs.futimesSync(descriptor, renewedAt, renewedAt);
    const renewed = fs.fstatSync(descriptor);
    if (!(renewed.mtimeMs > after.mtimeMs)) heartbeatFailure(FAILURE_INVALID);
    if (renewed.mtimeMs + record.leaseDurationMs <= Date.now()) heartbeatFailure(FAILURE_EXPIRED);
    const currentAfter = fs.statSync(workerData.receiptPath);
    if (!sameIdentity(renewed, currentAfter)) heartbeatFailure(FAILURE_OWNER_CHANGED);
    if (!ownedRecord(parseRecord(fs.readFileSync(workerData.receiptPath, "utf8")))) {
      heartbeatFailure(FAILURE_OWNER_CHANGED);
    }
    renewedThrough = renewed.mtimeMs + record.leaseDurationMs;
    Atomics.add(control, COUNT_INDEX, 1);
  } catch (error) {
    failure = error && Number.isInteger(error.heartbeatFailure)
      ? Number(error.heartbeatFailure)
      : error && error.code === "ENOENT" ? FAILURE_MISSING : FAILURE_IO;
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { failure ||= FAILURE_IO; }
    }
    if (locked) { try { releaseMutationLock(); } catch { failure ||= FAILURE_IO; } }
  }
  return failure ? fail(failure) : true;
}

try {
  // Startup must complete an actual, unexpired ownership proof before ACTIVE.
  let renewal;
  do {
    renewal = renew();
    if (renewal === BUSY) Atomics.wait(control, STOP_INDEX, 0, 10);
  } while (renewal === BUSY && Atomics.load(control, STOP_INDEX) === 0);
  if (renewal === true) {
    publishStatus(ACTIVE);
    while (Atomics.load(control, STOP_INDEX) === 0) {
      Atomics.wait(control, STOP_INDEX, 0, renewal === BUSY ? 10 : workerData.intervalMs);
      if (Atomics.load(control, STOP_INDEX) !== 0) break;
      renewal = renew();
      if (renewal === false) break;
    }
    if (Atomics.load(control, STATUS_INDEX) === ACTIVE) publishStatus(STOPPED);
  } else if (renewal === BUSY) publishStatus(STOPPED);
} catch {
  fail(FAILURE_IO);
}
`;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => stableJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function requestDigest(payload: unknown): string {
  return createHash("sha256").update(stableJson(payload), "utf8").digest("hex");
}

export { requestDigest as durableDeliveryRequestDigest };

export function normalizeDurableDeliveryId(value: unknown): string {
  const deliveryId = String(value || "").trim();
  if (!deliveryId) throw new Error("Missing deliveryId.");
  if (deliveryId.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(deliveryId)) throw new Error("Invalid deliveryId.");
  return deliveryId;
}

function normalizedNamespace(value: string): string {
  const namespace = String(value || "").trim();
  if (!/^[a-z0-9-]+$/.test(namespace)) throw new Error("Invalid durable delivery namespace.");
  return namespace;
}

export function durableDeliveryReceiptPath(rootDir: string, namespace: string, deliveryId: string): string {
  const normalizedId = normalizeDurableDeliveryId(deliveryId);
  const fileName = `${createHash("sha256").update(normalizedId, "utf8").digest("hex")}.json`;
  return path.join(path.resolve(rootDir), "data", normalizedNamespace(namespace), fileName);
}

function parseReceiptRaw<TResult>(raw: string, readMtimeMs: () => number): DurableDeliveryReceipt<TResult> | null {
  try {
    const parsed = JSON.parse(raw) as Partial<DurableDeliveryReceipt<TResult>>;
    if (
      parsed.version !== RECEIPT_VERSION
      || !parsed.deliveryId
      || !parsed.requestDigest
      || !["reserved", "sending", "completed", "uncertain"].includes(String(parsed.state))
    ) return null;
    if (parsed.state === "sending" && parsed.renewal === "mtime"
      && Number.isFinite(parsed.leaseDurationMs) && Number(parsed.leaseDurationMs) > 0) {
      parsed.leaseExpiresAt = new Date(
        readMtimeMs() + Number(parsed.leaseDurationMs)
      ).toISOString();
    }
    return parsed as DurableDeliveryReceipt<TResult>;
  } catch {
    return null;
  }
}

function parseReceipt<TResult>(filePath: string): DurableDeliveryReceipt<TResult> | null {
  try {
    return parseReceiptRaw<TResult>(fs.readFileSync(filePath, "utf8"), () => fs.statSync(filePath).mtimeMs);
  } catch {
    return null;
  }
}

export function readDurableDeliveryReceipt<TResult>(
  rootDir: string,
  namespace: string,
  deliveryId: string
): DurableDeliveryReceipt<TResult> | null {
  const normalizedId = normalizeDurableDeliveryId(deliveryId);
  const receipt = parseReceipt<TResult>(durableDeliveryReceiptPath(rootDir, namespace, normalizedId));
  return receipt?.deliveryId === normalizedId ? receipt : null;
}

function writeReceipt<TResult>(
  rootDir: string,
  namespace: string,
  receipt: DurableDeliveryReceipt<TResult>
): DurableDeliveryReceipt<TResult> {
  try {
    atomicWriteFileSync(
      durableDeliveryReceiptPath(rootDir, namespace, receipt.deliveryId),
      `${JSON.stringify(receipt, null, 2)}\n`
    );
    recordDataMutationAudit({
      group: "delivery",
      event: "durable_delivery_receipt_committed",
      owner: "durable-delivery-idempotency",
      action: "write-receipt",
      target: { type: "delivery", id: receipt.deliveryId },
      dataSource: { kind: "file", id: `delivery-receipts/${namespace}` },
      outcome: "committed",
      result: receipt.state
    });
    return receipt;
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "delivery",
      event: "durable_delivery_receipt_write_failed",
      owner: "durable-delivery-idempotency",
      action: "write-receipt",
      target: { type: "delivery", id: receipt.deliveryId },
      dataSource: { kind: "file", id: `delivery-receipts/${namespace}` },
      outcome: "failed",
      error
    });
    throw error;
  }
}

function reserveReceipt<TResult>(
  rootDir: string,
  namespace: string,
  deliveryId: string,
  digest: string,
  executionId: string,
  leaseMs: number,
  audit?: unknown,
  requestAuthority?: () => void,
  executionScope?: string
): { created: boolean; receipt: DurableDeliveryReceipt<TResult> | null } {
  requestAuthority?.();
  const filePath = durableDeliveryReceiptPath(rootDir, namespace, deliveryId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const now = new Date().toISOString();
  const receipt: DurableDeliveryReceipt<TResult> = {
    version: RECEIPT_VERSION,
    deliveryId,
    requestDigest: digest,
    state: "sending",
    createdAt: now,
    updatedAt: now,
    executionId,
    ...(executionScope === undefined ? {} : { executionScope }),
    ownerHost: os.hostname(),
    ownerPid: process.pid,
    leaseExpiresAt: new Date(Date.now() + leaseMs).toISOString(),
    leaseDurationMs: leaseMs,
    renewal: "mtime",
    ...(audit === undefined ? {} : { audit })
  };
  let descriptor: number | undefined;
  try {
    requestAuthority?.();
    descriptor = fs.openSync(filePath, "wx");
    fs.writeFileSync(descriptor, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
    fs.fsyncSync(descriptor);
    recordDataMutationAudit({
      group: "delivery",
      event: "durable_delivery_reserved",
      owner: "durable-delivery-idempotency",
      action: "reserve-delivery",
      target: { type: "delivery", id: deliveryId },
      dataSource: { kind: "file", id: `delivery-receipts/${namespace}` },
      outcome: "committed",
      after: { digest }
    });
    return { created: true, receipt };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      recordDataMutationAudit({
        level: "error",
        group: "delivery",
        event: "durable_delivery_reserve_failed",
        owner: "durable-delivery-idempotency",
        action: "reserve-delivery",
        target: { type: "delivery", id: deliveryId },
        dataSource: { kind: "file", id: `delivery-receipts/${namespace}` },
        outcome: "failed",
        error
      });
      throw error;
    }
    recordDataMutationAudit({
      group: "delivery",
      event: "durable_delivery_reservation_replayed",
      owner: "durable-delivery-idempotency",
      action: "reserve-delivery",
      target: { type: "delivery", id: deliveryId },
      dataSource: { kind: "file", id: `delivery-receipts/${namespace}` },
      outcome: "replayed",
      after: { digest }
    });
    return { created: false, receipt: readDurableDeliveryReceipt<TResult>(rootDir, namespace, deliveryId) };
  } finally {
    if (descriptor != null) fs.closeSync(descriptor);
  }
}

type DurableDeliveryClaim<TResult> = Readonly<{
  claimed: boolean;
  receipt: DurableDeliveryReceipt<TResult> | null;
}>;

function receiptMutationLockPath(rootDir: string, namespace: string, deliveryId: string): string {
  return `${durableDeliveryReceiptPath(rootDir, namespace, deliveryId)}.mutation.lock`;
}

function withReceiptMutationLock<T>(
  rootDir: string,
  namespace: string,
  deliveryId: string,
  action: () => T
): T {
  return withFileLockSync(
    receiptMutationLockPath(rootDir, namespace, deliveryId),
    action,
    { timeoutMs: getTimeoutMs("backend.manager.durableDeliveryIdempotency.withReceiptMutationLock.withFileLockSync.timeoutMs", 1_000), staleMs: 5_000 }
  );
}

function sameHostOwnerAlive(receipt: DurableDeliveryReceipt<unknown>): boolean {
  if (!receipt.ownerHost || receipt.ownerHost.toLowerCase() !== os.hostname().toLowerCase()
    || !Number.isInteger(receipt.ownerPid) || Number(receipt.ownerPid) <= 0) return false;
  try {
    process.kill(Number(receipt.ownerPid), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A same-host owner pid that no longer exists cannot still be executing the send,
 * even while its recorded lease has not expired. Without this, a Manager generation
 * that dies mid-send leaves its receipt owned by a dead pid and `claimReceipt` refuses
 * to take over until the full lease (default 15 minutes) lapses, so the delivery stays
 * `in_progress` long after the process that owned it is gone.
 */
function sameHostOwnerGone(receipt: DurableDeliveryReceipt<unknown>): boolean {
  const ownerHost = receipt.ownerHost;
  const ownerPid = receipt.ownerPid;
  return Boolean(ownerHost)
    && ownerHost!.toLowerCase() === os.hostname().toLowerCase()
    && Number.isInteger(ownerPid)
    && Number(ownerPid) > 0
    && !sameHostOwnerAlive(receipt);
}

export { sameHostOwnerGone as receiptExecutionOwnerGone };

function executionSettlementDigest(receipt: DurableDeliveryReceipt<unknown>): string {
  return createHash("sha256").update(JSON.stringify([
    receipt.deliveryId, receipt.requestDigest, receipt.executionId,
    receipt.executionScope, receipt.ownerHost, receipt.ownerPid
  ])).digest("hex");
}

export function receiptExecutionSettled(receipt: DurableDeliveryReceipt<unknown>): boolean {
  return receipt.state === "uncertain" && Boolean(receipt.executionId && receipt.executionScope
    && receipt.ownerHost && Number.isInteger(receipt.ownerPid) && Number(receipt.ownerPid) > 0)
    && receipt.executionSettled === executionSettlementDigest(receipt);
}

export function receiptExecutionActive(receipt: DurableDeliveryReceipt<unknown>): boolean {
  if (receipt.state !== "sending" || !receipt.executionId) return false;
  if (sameHostOwnerAlive(receipt)) return true;
  // A dead same-host owner releases the lease immediately.
  if (sameHostOwnerGone(receipt)) return false;
  const leaseExpiresAt = Date.parse(String(receipt.leaseExpiresAt || ""));
  return Number.isFinite(leaseExpiresAt) && leaseExpiresAt > Date.now();
}

export type DurableDeliveryReceiptSnapshot<TResult> = Readonly<{
  receipt: Readonly<DurableDeliveryReceipt<TResult>>;
  revision: string;
}>;

/** Read-only proof input, including active owners. No reservation or mutation. */
export function readDurableDeliveryReceiptSnapshot<TResult>(
  rootDir: string,
  namespace: string,
  deliveryId: string
): DurableDeliveryReceiptSnapshot<TResult> | null {
  const normalizedId = normalizeDurableDeliveryId(deliveryId);
  const filePath = durableDeliveryReceiptPath(rootDir, namespace, normalizedId);
  try {
    const before = fs.statSync(filePath);
    const raw = fs.readFileSync(filePath, "utf8");
    // Parse exactly the bytes whose digest enters the revision. A second
    // receipt read could associate another version's fields with this raw hash.
    const receipt = parseReceiptRaw<TResult>(raw, () => before.mtimeMs);
    const after = fs.statSync(filePath);
    if (!receipt || receipt.deliveryId !== normalizedId || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
      || before.size !== after.size || before.dev !== after.dev || before.ino !== after.ino
      || fs.readFileSync(filePath, "utf8") !== raw) return null;
    const revision = JSON.stringify([
      createHash("sha256").update(raw, "utf8").digest("hex"),
      after.mtimeMs, after.ctimeMs, after.size, after.dev, after.ino
    ]);
    return { receipt, revision };
  } catch {
    return null;
  }
}

export type DurableDeliveryReconcileOutcome<TResult> =
  | { state: "completed"; deliveryId: string; duplicate: boolean; result: TResult;
      settlement: "committed" | "not_attempted" }
  | Exclude<DurableDeliveryOutcome<TResult>, { state: "completed" }>;

/** Reconcile only an existing receipt. Completed receipts are replayed, never
 * overwritten. Any failed proof, CAS, lock, persistence or readback fails closed. */
export async function reconcileDurableDelivery<TResult>(
  options: DurableDeliveryReconcileOptions<TResult>
): Promise<DurableDeliveryReconcileOutcome<TResult>> {
  const deliveryId = normalizeDurableDeliveryId(options.deliveryId);
  const pending = (state: "in_progress" | "uncertain" | "conflict", reason: string) =>
    ({ state, deliveryId, duplicate: true, reason });
  const uncertain = (reason: string) => pending("uncertain", reason);
  try {
    options.requestAuthority?.();
    const digest = requestDigest(options.payload);
    const snapshot = readDurableDeliveryReceiptSnapshot<TResult>(options.rootDir, options.namespace, deliveryId);
    if (!snapshot) return uncertain("The delivery receipt is missing, unreadable or unstable; do not resend.");
    options.requestAuthority?.();
    const current = snapshot.receipt;
    if (current.requestDigest !== digest) {
      return pending("conflict", "The deliveryId belongs to a different payload.");
    }
    if (current.state === "completed") {
      return current.result === undefined ? uncertain("The completed receipt has no result.")
        : { state: "completed", deliveryId, duplicate: true, result: current.result, settlement: "not_attempted" };
    }
    if (receiptExecutionActive(current)) {
      return pending("in_progress", "An active execution owns this delivery; do not resend.");
    }
    // Give the trusted verifier its own copy so it cannot mutate the CAS input.
    const verification = await options.verify(structuredClone(current));
    options.requestAuthority?.();
    if (!verification || verification.state !== "completed" || verification.result === undefined) {
      return uncertain(verification?.state === "uncertain" && typeof verification.reason === "string"
        ? verification.reason : "Verification did not prove a completed delivery.");
    }
    return withReceiptMutationLock(options.rootDir, options.namespace, deliveryId, () => {
      options.requestAuthority?.();
      const latest = readDurableDeliveryReceiptSnapshot<TResult>(options.rootDir, options.namespace, deliveryId);
      options.requestAuthority?.();
      if (!latest) return uncertain("The receipt disappeared or became unreadable during verification.");
      if (latest.receipt.requestDigest !== digest) {
        return pending("conflict", "The receipt payload changed during verification.");
      }
      if (latest.receipt.state === "completed") {
        return latest.receipt.result === undefined ? uncertain("The completed receipt has no result.")
          : { state: "completed" as const, deliveryId, duplicate: true, result: latest.receipt.result, settlement: "not_attempted" as const };
      }
      if (receiptExecutionActive(latest.receipt)) {
        return pending("in_progress", "An active execution acquired this delivery during verification.");
      }
      if (latest.revision !== snapshot.revision) return uncertain("The receipt snapshot changed during verification.");
      options.requestAuthority?.();
      const committed = writeReceipt(options.rootDir, options.namespace, {
        ...latest.receipt,
        state: "completed",
        updatedAt: new Date().toISOString(),
        result: verification.result,
        error: undefined,
        ...(receiptExecutionSettled(latest.receipt) ? {} : {
          executionId: undefined,
          executionScope: undefined,
          executionSettled: undefined,
          ownerHost: undefined,
          ownerPid: undefined
        }),
        leaseExpiresAt: undefined,
        leaseDurationMs: undefined,
        renewal: undefined
      });
      notifyCompletion(options.onCompletionCommitted, committed);
      options.requestAuthority?.();
      const readback = readDurableDeliveryReceiptSnapshot<TResult>(options.rootDir, options.namespace, deliveryId);
      options.requestAuthority?.();
      if (!readback || stableJson(readback.receipt) !== stableJson(JSON.parse(JSON.stringify(committed)))) {
        return uncertain("The reconciled receipt could not be verified after persistence; do not resend.");
      }
      return { state: "completed" as const, deliveryId, duplicate: true, result: readback.receipt.result as TResult,
        settlement: "committed" as const };
    });
  } catch {
    return uncertain("Receipt reconciliation failed; preserve the original deliveryId and do not resend.");
  }
}

function claimReceipt<TResult>(input: Readonly<{
  rootDir: string;
  namespace: string;
  deliveryId: string;
  digest: string;
  executionId: string;
  leaseMs: number;
  allowUncertain: boolean;
  requestAuthority?: () => void;
}>): DurableDeliveryClaim<TResult> {
  input.requestAuthority?.();
  return withReceiptMutationLock(input.rootDir, input.namespace, input.deliveryId, () => {
    const current = readDurableDeliveryReceipt<TResult>(input.rootDir, input.namespace, input.deliveryId);
    input.requestAuthority?.();
    if (!current || current.requestDigest !== input.digest) return { claimed: false, receipt: current };
    if (current.state === "completed" || current.executionScope) return { claimed: false, receipt: current };
    if (current.state === "uncertain" && !input.allowUncertain) return { claimed: false, receipt: current };
    if (receiptExecutionActive(current)) return { claimed: false, receipt: current };
    const now = new Date().toISOString();
    const claimed = writeReceipt(input.rootDir, input.namespace, {
      ...current,
      state: "sending",
      updatedAt: now,
      error: undefined,
      executionId: input.executionId,
      ownerHost: os.hostname(),
      ownerPid: process.pid,
      leaseExpiresAt: new Date(Date.now() + input.leaseMs).toISOString(),
      leaseDurationMs: input.leaseMs,
      renewal: "mtime"
    });
    return { claimed: true, receipt: claimed };
  });
}

function mutateOwnedReceipt<TResult>(input: Readonly<{
  rootDir: string;
  namespace: string;
  deliveryId: string;
  digest: string;
  executionId: string;
  requestAuthority?: () => void;
  mutate: (current: DurableDeliveryReceipt<TResult>) => DurableDeliveryReceipt<TResult> | null;
}>): DurableDeliveryReceipt<TResult> | null {
  input.requestAuthority?.();
  return withReceiptMutationLock(input.rootDir, input.namespace, input.deliveryId, () => {
    const current = readDurableDeliveryReceipt<TResult>(input.rootDir, input.namespace, input.deliveryId);
    input.requestAuthority?.();
    if (!current
      || current.requestDigest !== input.digest
      || current.executionId !== input.executionId
      || current.state !== "sending") return null;
    const next = input.mutate(current);
    input.requestAuthority?.();
    if (!next) {
      try {
        fs.unlinkSync(durableDeliveryReceiptPath(input.rootDir, input.namespace, input.deliveryId));
        recordDataMutationAudit({
          group: "delivery",
          event: "durable_delivery_receipt_removed",
          owner: "durable-delivery-idempotency",
          action: "remove-retryable-receipt",
          target: { type: "delivery", id: input.deliveryId },
          dataSource: { kind: "file", id: `delivery-receipts/${input.namespace}` },
          outcome: "committed",
          before: { digest: input.digest }
        });
      } catch (error) {
        recordDataMutationAudit({
          level: "error",
          group: "delivery",
          event: "durable_delivery_receipt_remove_failed",
          owner: "durable-delivery-idempotency",
          action: "remove-retryable-receipt",
          target: { type: "delivery", id: input.deliveryId },
          dataSource: { kind: "file", id: `delivery-receipts/${input.namespace}` },
          outcome: "failed",
          error
        });
        throw error;
      }
      return current;
    }
    return writeReceipt(input.rootDir, input.namespace, next);
  });
}

function heartbeatFailure(failure: number, phase: string): Error & { code: string } {
  const detail = new Map<number, string>([
    [1, "receipt disappeared"],
    [2, "receipt became invalid or unstable"],
    [3, "receipt inode changed"],
    [4, "receipt ownership or fencing token changed"],
    [5, "receipt lease expired before renewal"],
    [6, "heartbeat I/O failed"]
  ]).get(failure) ?? "heartbeat worker did not confirm receipt ownership";
  return Object.assign(new Error(`Durable delivery lease lost during ${phase}: ${detail}.`), {
    code: "DURABLE_DELIVERY_LEASE_LOST"
  });
}

function waitForReceiptHeartbeatTransition(worker: Worker, control: Int32Array, expected: number): Promise<number> {
  const deadlineAt = Date.now() + getTimeoutMs("backend.manager.durableDeliveryIdempotency.RECEIPT_HEARTBEAT_WAIT_TIMEOUT_MS", RECEIPT_HEARTBEAT_WAIT_TIMEOUT_MS);
  const current = (): number => Atomics.load(control, RECEIPT_HEARTBEAT_STATUS_INDEX);
  if (current() !== expected) return Promise.resolve(current());
  return new Promise(resolve => {
    const finish = (status: number): void => {
      clearTimeout(timer);
      worker.off("message", onStatus);
      worker.off("error", onFailure);
      worker.off("exit", onExit);
      resolve(Date.now() > deadlineAt ? RECEIPT_HEARTBEAT_FAILED : status);
    };
    const onStatus = (): void => {
      if (current() !== expected) finish(current());
    };
    const onFailure = (): void => finish(RECEIPT_HEARTBEAT_FAILED);
    const onExit = (): void => finish(current() === RECEIPT_HEARTBEAT_STOPPED ? RECEIPT_HEARTBEAT_STOPPED : RECEIPT_HEARTBEAT_FAILED);
    const timer = setTimeout(onFailure, Math.max(0, deadlineAt - Date.now()));
    worker.on("message", onStatus);
    worker.once("error", onFailure);
    worker.once("exit", onExit);
    onStatus();
  });
}

async function startReceiptHeartbeat(input: Readonly<{
  rootDir: string;
  namespace: string;
  deliveryId: string;
  digest: string;
  executionId: string;
  ownerHost: string;
  ownerPid: number;
  leaseMs: number;
}>): Promise<() => Promise<void>> {
  const receiptPath = durableDeliveryReceiptPath(input.rootDir, input.namespace, input.deliveryId);
  const mutationLockPath = receiptMutationLockPath(input.rootDir, input.namespace, input.deliveryId);
  const mutationLockOwner = `${input.ownerHost}:${input.ownerPid}:${randomUUID()}`;
  const releaseJoinedWorkerLock = (): void => {
    try {
      if (JSON.parse(fs.readFileSync(mutationLockPath, "utf8")).owner === mutationLockOwner) fs.unlinkSync(mutationLockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      // Termination can leave an incomplete token. Without ownership proof,
      // retain that lock and diagnostic rather than deleting another claimant.
      recordDataMutationAudit({ group: "delivery", event: "durable_delivery_heartbeat_lock_cleanup_unconfirmed",
        owner: "durable-delivery-idempotency", action: "release-heartbeat-lock",
        target: { type: "delivery", id: input.deliveryId },
        dataSource: { kind: "file", id: `delivery-receipts/${input.namespace}` }, outcome: "failed", error });
    }
  };
  const intervalMs = Math.max(50, Math.floor(input.leaseMs / 3));
  const control = new Int32Array(new SharedArrayBuffer(
    Int32Array.BYTES_PER_ELEMENT * RECEIPT_HEARTBEAT_CONTROL_WORDS
  ));
  const worker = new Worker(RECEIPT_HEARTBEAT_WORKER_SOURCE, {
    eval: true,
    execArgv: [],
    workerData: {
      control: control.buffer,
      deliveryId: input.deliveryId,
      digest: input.digest,
      executionId: input.executionId,
      intervalMs,
      leaseMs: input.leaseMs,
      mutationLockPath,
      mutationLockOwner,
      ownerHost: input.ownerHost,
      ownerPid: input.ownerPid,
      receiptPath,
      version: RECEIPT_VERSION
    }
  });
  worker.on("error", () => undefined);

  const startupStatus = await waitForReceiptHeartbeatTransition(worker, control, RECEIPT_HEARTBEAT_STARTING);
  if (startupStatus !== RECEIPT_HEARTBEAT_ACTIVE) {
    Atomics.store(control, RECEIPT_HEARTBEAT_STOP_INDEX, 1);
    Atomics.notify(control, RECEIPT_HEARTBEAT_STOP_INDEX);
    await worker.terminate();
    releaseJoinedWorkerLock();
    throw heartbeatFailure(
      Atomics.load(control, RECEIPT_HEARTBEAT_FAILURE_INDEX),
      startupStatus === RECEIPT_HEARTBEAT_STARTING ? "heartbeat startup" : "initial renewal"
    );
  }

  worker.unref();
  let stopFlight: Promise<void> | undefined;
  return () => {
    return stopFlight ??= (async () => {
      worker.ref();
      Atomics.store(control, RECEIPT_HEARTBEAT_STOP_INDEX, 1);
      Atomics.notify(control, RECEIPT_HEARTBEAT_STOP_INDEX);
      await waitForReceiptHeartbeatTransition(worker, control, RECEIPT_HEARTBEAT_ACTIVE);
      await worker.terminate();
      releaseJoinedWorkerLock();
      worker.unref();
    })();
  };
}

async function waitForTerminal<TResult>(
  rootDir: string,
  namespace: string,
  deliveryId: string,
  timeoutMs: number,
  requestAuthority?: () => void
): Promise<DurableDeliveryReceipt<TResult> | null> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    requestAuthority?.();
    const receipt = readDurableDeliveryReceipt<TResult>(rootDir, namespace, deliveryId);
    requestAuthority?.();
    if (!receipt || receipt.state === "completed" || receipt.state === "uncertain") return receipt;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  requestAuthority?.();
  const receipt = readDurableDeliveryReceipt<TResult>(rootDir, namespace, deliveryId);
  requestAuthority?.();
  return receipt;
}

function pendingOutcome<TResult>(
  deliveryId: string,
  state: "in_progress" | "uncertain" | "conflict",
  reason: string,
  duplicate = true
): DurableDeliveryOutcome<TResult> {
  return { state, deliveryId, duplicate, reason };
}

function settleOwnedResult<TResult>(
  options: DurableDeliveryOptions<TResult>,
  receipt: DurableDeliveryReceipt<TResult>,
  digest: string,
  executionId: string,
  result: TResult,
  duplicate: boolean
): DurableDeliveryOutcome<TResult> {
  const retryable = options.retryableRejection?.(result) === true;
  const settled = mutateOwnedReceipt<TResult>({
    rootDir: options.rootDir,
    namespace: options.namespace,
    deliveryId: receipt.deliveryId,
    digest,
    executionId,
    requestAuthority: options.requestAuthority,
    mutate: current => retryable ? null : ({
      ...current,
      state: "completed",
      updatedAt: new Date().toISOString(),
      result,
      error: undefined,
      executionId: undefined,
      executionScope: undefined,
      executionSettled: undefined,
      ownerHost: undefined,
      ownerPid: undefined,
      leaseExpiresAt: undefined,
      leaseDurationMs: undefined,
      renewal: undefined
    })
  });
  if (!settled) {
    return pendingOutcome(
      receipt.deliveryId,
      "uncertain",
      retryable
        ? "The non-committing rejection receipt could not be released safely."
        : "The delivery execution lost ownership before its completed receipt was committed.",
      duplicate
    );
  }
  if (!retryable) notifyCompletion(options.onCompletionCommitted, settled);
  options.requestAuthority?.();
  return { state: "completed", deliveryId: receipt.deliveryId, duplicate, result };
}

function markOwnedUncertain<TResult>(
  options: DurableDeliveryOptions<TResult>,
  receipt: DurableDeliveryReceipt<TResult>,
  digest: string,
  executionId: string,
  reason: string
): boolean {
  return Boolean(mutateOwnedReceipt<TResult>({
    rootDir: options.rootDir,
    namespace: options.namespace,
    deliveryId: receipt.deliveryId,
    digest,
    executionId,
    requestAuthority: options.requestAuthority,
    mutate: current => ({
      ...current,
      state: "uncertain",
      updatedAt: new Date().toISOString(),
      error: reason,
      // The owning invocation has returned from its awaited domain callbacks.
      // Persist proof with the owner CAS so a replacement cannot record it.
      ...(current.executionScope ? { executionSettled: executionSettlementDigest(current) } : {
        executionId: undefined,
        ownerHost: undefined,
        ownerPid: undefined
      }),
      leaseExpiresAt: undefined,
      leaseDurationMs: undefined,
      renewal: undefined
    })
  }));
}

function releaseOwnedSending<TResult>(
  options: DurableDeliveryOptions<TResult>,
  receipt: DurableDeliveryReceipt<TResult>,
  digest: string,
  executionId: string
): boolean {
  return Boolean(mutateOwnedReceipt<TResult>({
    rootDir: options.rootDir,
    namespace: options.namespace,
    deliveryId: receipt.deliveryId,
    digest,
    executionId,
    requestAuthority: options.requestAuthority,
    mutate: current => ({
      ...current,
      updatedAt: new Date().toISOString(),
      executionId: undefined,
      ownerHost: undefined,
      ownerPid: undefined,
      leaseExpiresAt: undefined,
      leaseDurationMs: undefined,
      renewal: undefined
    })
  }));
}

async function executeClaimedDelivery<TResult>(input: Readonly<{
  options: DurableDeliveryOptions<TResult>;
  receipt: DurableDeliveryReceipt<TResult>;
  digest: string;
  executionId: string;
  leaseMs: number;
  recoverFirst: boolean;
  recoveryError?: unknown;
}>): Promise<DurableDeliveryOutcome<TResult>> {
  const { options, receipt, digest, executionId } = input;
  options.requestAuthority?.();
  let stopHeartbeat: () => Promise<void>;
  try {
    const ownerHost = String(receipt.ownerHost || "");
    const ownerPid = Number(receipt.ownerPid);
    if (!ownerHost || !Number.isInteger(ownerPid) || ownerPid <= 0) {
      throw new Error("Durable delivery receipt has no valid execution owner.");
    }
    stopHeartbeat = await startReceiptHeartbeat({
      rootDir: options.rootDir,
      namespace: options.namespace,
      deliveryId: receipt.deliveryId,
      digest,
      executionId,
      ownerHost,
      ownerPid,
      leaseMs: input.leaseMs
    });
  } catch (error) {
    options.requestAuthority?.();
    const reason = error instanceof Error ? error.message : String(error);
    const retained = markOwnedUncertain(options, receipt, digest, executionId, reason);
    return pendingOutcome(
      receipt.deliveryId,
      "uncertain",
      retained ? reason : "The delivery execution lost ownership before its heartbeat started.",
      input.recoverFirst
    );
  }
  const uncertain = (reason: string, duplicate: boolean): DurableDeliveryOutcome<TResult> => {
    const retained = markOwnedUncertain(options, receipt, digest, executionId, reason);
    return pendingOutcome(
      receipt.deliveryId,
      "uncertain",
      retained ? reason : "The delivery execution lost ownership before its uncertain receipt was committed.",
      duplicate
    );
  };
  const inProgress = (reason: string, duplicate: boolean): DurableDeliveryOutcome<TResult> => {
    releaseOwnedSending(options, receipt, digest, executionId);
    return pendingOutcome(receipt.deliveryId, "in_progress", reason, duplicate);
  };
  const deliverOnce = async (duplicate: boolean): Promise<DurableDeliveryOutcome<TResult>> => {
    try {
      options.requestAuthority?.();
      const result = await options.deliver();
      options.requestAuthority?.();
      return settleOwnedResult(options, receipt, digest, executionId, result, duplicate);
    } catch (error) {
      options.requestAuthority?.();
      const reason = error instanceof Error ? error.message : String(error);
      return uncertain(
        `${reason} The one authorized recovery retry did not produce a terminal receipt; do not resend automatically.`,
        duplicate
      );
    }
  };

  try {
    if (input.recoverFirst) {
      if (!options.recover) {
        return inProgress("The delivery is already reserved or sending; query its receipt before retrying.", true);
      }
      let recovery: Awaited<ReturnType<NonNullable<DurableDeliveryOptions<TResult>["recover"]>>>;
      try {
        options.requestAuthority?.();
        recovery = await options.recover(input.recoveryError);
        options.requestAuthority?.();
      } catch (error) {
        options.requestAuthority?.();
        const reason = error instanceof Error ? error.message : String(error);
        return uncertain(`${reason} Recovery could not determine the earlier delivery result.`, true);
      }
      if (recovery.state === "completed") {
        return settleOwnedResult(options, receipt, digest, executionId, recovery.result, true);
      }
      if (recovery.state === "retry") return deliverOnce(false);
      if (recovery.state === "in_progress") return inProgress(recovery.reason, true);
      return uncertain(recovery.reason, true);
    }

    try {
      options.requestAuthority?.();
      const result = await options.deliver();
      options.requestAuthority?.();
      return settleOwnedResult(options, receipt, digest, executionId, result, false);
    } catch (error) {
      options.requestAuthority?.();
      if (!options.recover) {
        const message = error instanceof Error ? error.message : String(error);
        return uncertain(`${message} The send result is uncertain; do not resend automatically.`, false);
      }
      let recovery: Awaited<ReturnType<NonNullable<DurableDeliveryOptions<TResult>["recover"]>>>;
      try {
        options.requestAuthority?.();
        recovery = await options.recover(error);
        options.requestAuthority?.();
      } catch (recoveryError) {
        options.requestAuthority?.();
        const reason = recoveryError instanceof Error ? recoveryError.message : String(recoveryError);
        return uncertain(`${reason} Recovery could not determine the delivery result.`, false);
      }
      if (recovery.state === "completed") {
        return settleOwnedResult(options, receipt, digest, executionId, recovery.result, false);
      }
      if (recovery.state === "retry") return deliverOnce(false);
      if (recovery.state === "in_progress") return inProgress(recovery.reason, false);
      return uncertain(recovery.reason, false);
    }
  } catch (error) {
    options.requestAuthority?.();
    const reason = error instanceof Error ? error.message : String(error);
    return uncertain(`${reason} The delivery owner failed before committing a terminal receipt.`, input.recoverFirst);
  } finally {
    await stopHeartbeat();
  }
}

export async function executeDurableDelivery<TResult>(
  options: DurableDeliveryOptions<TResult>
): Promise<DurableDeliveryOutcome<TResult>> {
  options.requestAuthority?.();
  const deliveryId = normalizeDurableDeliveryId(options.deliveryId);
  const digest = requestDigest(options.payload);
  const executionId = randomUUID();
  const leaseMs = Math.max(100, Math.floor(options.executionLeaseMs ?? DEFAULT_EXECUTION_LEASE_MS));
  const reservation = reserveReceipt<TResult>(
    options.rootDir,
    options.namespace,
    deliveryId,
    digest,
    executionId,
    leaseMs,
    options.audit,
    options.requestAuthority,
    options.executionScope
  );
  options.requestAuthority?.();
  if (reservation.created) {
    return executeClaimedDelivery({
      options,
      receipt: reservation.receipt as DurableDeliveryReceipt<TResult>,
      digest,
      executionId,
      leaseMs,
      recoverFirst: false
    });
  }

  let existing = reservation.receipt;
  if (!existing) return pendingOutcome(deliveryId, "uncertain", "The delivery receipt is unreadable; do not resend automatically.");
  if (existing.requestDigest !== digest) return pendingOutcome(deliveryId, "conflict", "The deliveryId is already reserved for a different payload.");
  if (existing.state === "completed" && existing.result !== undefined) {
    return { state: "completed", deliveryId, duplicate: true, result: existing.result };
  }
  if (existing.state !== "uncertain") {
    existing = await waitForTerminal<TResult>(
      options.rootDir,
      options.namespace,
      deliveryId,
      options.waitForCompletionMs ?? getTimeoutMs("delivery.receiptWait", DEFAULT_WAIT_MS),
      options.requestAuthority
    ) || existing;
    options.requestAuthority?.();
    if (existing.requestDigest !== digest) {
      return pendingOutcome(deliveryId, "conflict", "The deliveryId is already reserved for a different payload.");
    }
    if (existing.state === "completed" && existing.result !== undefined) {
      return { state: "completed", deliveryId, duplicate: true, result: existing.result };
    }
  }
  if (existing.state === "uncertain" && (!options.recoverExistingUncertain || !options.recover)) {
    return pendingOutcome(deliveryId, "uncertain", existing.error || "The earlier delivery result is uncertain; do not resend automatically.");
  }
  if (existing.state !== "uncertain" && !options.recover) {
    return pendingOutcome(deliveryId, "in_progress", "The delivery is already reserved or sending; query its receipt before retrying.");
  }

  const claim = claimReceipt<TResult>({
    rootDir: options.rootDir,
    namespace: options.namespace,
    deliveryId,
    digest,
    executionId,
    leaseMs,
    allowUncertain: existing.state === "uncertain" && options.recoverExistingUncertain === true,
    requestAuthority: options.requestAuthority
  });
  options.requestAuthority?.();
  if (!claim.claimed || !claim.receipt) {
    const current = claim.receipt;
    if (!current) return pendingOutcome(deliveryId, "uncertain", "The delivery receipt became unreadable while acquiring execution ownership.");
    if (current.requestDigest !== digest) return pendingOutcome(deliveryId, "conflict", "The deliveryId is already reserved for a different payload.");
    if (current.state === "completed" && current.result !== undefined) {
      return { state: "completed", deliveryId, duplicate: true, result: current.result };
    }
    if (current.state === "uncertain") {
      return pendingOutcome(deliveryId, "uncertain", current.error || "The earlier delivery result is uncertain; do not resend automatically.");
    }
    return pendingOutcome(deliveryId, "in_progress", "Another execution still owns this delivery; do not resend automatically.");
  }
  return executeClaimedDelivery({
    options,
    receipt: claim.receipt,
    digest,
    executionId,
    leaseMs,
    recoverFirst: true,
    recoveryError: new Error(existing.error || "The earlier delivery receipt requires authoritative recovery.")
  });
}
