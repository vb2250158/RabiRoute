import fs from "node:fs";
import path from "node:path";
import type { ForwardDeliveryResult } from "./forwarding.js";
import type { ForwardRecord, ForwardRouteKind, ForwardTemplateValues } from "./routing/types.js";
import type { RabiMessageSource, RabiDeliveryEnvelope } from "./shared/rabiMessage.js";
import type { NotificationRule } from "./config.js";
import type { AgentRecipientDefinition } from "./shared/agentDeliveryTarget.js";
import type { CodexReasoningEffort } from "./shared/gatewayConfigModel.js";
import { recordDataMutationAudit } from "./observability/dataMutationAudit.js";

export const deliveryReplayLedgerFileName = "delivery-replay-ledger.jsonl";

export type DeliveryReplayAttempt = {
  attemptId: string;
  time: number;
  routeKind: ForwardRouteKind;
  messageId: string;
  record: ForwardRecord;
  extraValues: ForwardTemplateValues;
  packets: DeliveryReplayPacket[];
  result: ForwardDeliveryResult;
  replayOfAttemptId?: string;
};

export type DeliveryReplayPacket = {
  routeId: string;
  ruleId: string;
  message: string;
  messageSource?: RabiMessageSource;
  content?: string;
  rule?: NotificationRule;
  recipients?: AgentRecipientDefinition[];
  ownerFingerprint?: string;
  delivery?: RabiDeliveryEnvelope;
  usesPrimaryBot?: true;
  scheduledAt?: string;
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
};

export type DeliveryReplayListOptions = {
  status?: ForwardDeliveryResult["status"];
  limit?: number;
};

export type DeliveryReplayLedgerDiagnostic = Readonly<{
  lineNumber: number;
  attemptId?: string;
  code: "invalid_json" | "invalid_attempt";
  message: string;
}>;

export type DeliveryReplayLedgerSnapshot = Readonly<{
  attempts: DeliveryReplayAttempt[];
  diagnostics: readonly DeliveryReplayLedgerDiagnostic[];
  partial: boolean;
}>;

export class DeliveryReplayLedgerIncompleteError extends Error {
  readonly code = "delivery_replay_ledger_incomplete";
  constructor(readonly diagnostics: readonly DeliveryReplayLedgerDiagnostic[]) {
    super(`Delivery replay ledger is incomplete at lines ${diagnostics.map(row => row.lineNumber).join(", ")}. Read the ledger snapshot diagnostics before replaying a batch.`);
  }
}

export function deliveryReplayLedgerPath(dataDir: string): string {
  return path.join(dataDir, deliveryReplayLedgerFileName);
}

export function createDeliveryReplayAttemptId(routeKind: ForwardRouteKind, messageId: string): string {
  const safeMessageId = messageId.replace(/[^a-zA-Z0-9_.-]+/g, "-").slice(0, 80) || "unknown";
  return `${routeKind}-${safeMessageId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function appendDeliveryReplayAttempt(dataDir: string, attempt: DeliveryReplayAttempt): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(deliveryReplayLedgerPath(dataDir), `${JSON.stringify(attempt)}\n`, "utf8");
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "delivery",
      event: "delivery_replay_attempt_append_failed",
      owner: "delivery-replay-ledger",
      action: "append-attempt",
      target: { type: "delivery-attempt", id: attempt.attemptId },
      dataSource: { kind: "ledger", id: deliveryReplayLedgerFileName },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "delivery",
    event: "delivery_replay_attempt_appended",
    owner: "delivery-replay-ledger",
    action: "append-attempt",
    target: { type: "delivery-attempt", id: attempt.attemptId },
    dataSource: { kind: "ledger", id: deliveryReplayLedgerFileName },
    outcome: "committed",
    after: { revision: attempt.attemptId },
    result: attempt.result.status
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isDeliveryReplayAttempt(value: unknown): value is DeliveryReplayAttempt {
  if (!isRecord(value) || typeof value.attemptId !== "string" || !value.attemptId.trim()
    || !Number.isFinite(value.time) || typeof value.routeKind !== "string" || !value.routeKind
    || typeof value.messageId !== "string" || !isRecord(value.record) || !isRecord(value.extraValues)
    || !Array.isArray(value.packets) || !isRecord(value.result)) return false;
  const result = value.result;
  return typeof result.status === "string" && Number.isFinite(result.matchedRuleCount) && Number.isFinite(result.sentPacketCount)
    && Array.isArray(result.adapterOutcomes) && result.adapterOutcomes.every(outcome => isRecord(outcome) && typeof outcome.status === "string")
    && value.packets.every(packet => isRecord(packet) && typeof packet.routeId === "string"
      && typeof packet.ruleId === "string" && typeof packet.message === "string");
}

type DeliveryReplayLedgerRow = { attempt: DeliveryReplayAttempt } | { diagnostic: DeliveryReplayLedgerDiagnostic };

async function* readDeliveryReplayRows(dataDir: string, signal?: AbortSignal): AsyncGenerator<DeliveryReplayLedgerRow> {
  signal?.throwIfAborted();
  let file: Awaited<ReturnType<typeof fs.promises.open>>;
  try { file = await fs.promises.open(deliveryReplayLedgerPath(dataDir), "r"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const { size } = await file.stat();
    if (!size) return;
    const lines = file.readLines({ end: size - 1, autoClose: false, signal });
    try {
      let lineNumber = 0;
      for await (const line of lines) {
        signal?.throwIfAborted();
        lineNumber++;
        if (!line.trim()) continue;
        let value: unknown;
        try { value = JSON.parse(line); }
        catch {
          yield { diagnostic: { lineNumber, code: "invalid_json", message: "Delivery replay ledger row is invalid JSON." } };
          continue;
        }
        if (!isDeliveryReplayAttempt(value)) {
          yield { diagnostic: { lineNumber, code: "invalid_attempt", message: "Delivery replay ledger row has an invalid attempt structure.",
            ...(isRecord(value) && typeof value.attemptId === "string" && value.attemptId ? { attemptId: value.attemptId } : {}) } };
          continue;
        }
        yield { attempt: value };
      }
    } finally {
      lines.close();
    }
  } finally {
    await file.close();
  }
}

export async function readDeliveryReplayLedger(dataDir: string): Promise<DeliveryReplayLedgerSnapshot> {
  const attempts: DeliveryReplayAttempt[] = [], diagnostics: DeliveryReplayLedgerDiagnostic[] = [];
  for await (const row of readDeliveryReplayRows(dataDir)) {
    if ("attempt" in row) attempts.push(row.attempt);
    else diagnostics.push(row.diagnostic);
  }
  return { attempts, diagnostics, partial: diagnostics.length > 0 };
}

/** Whole-ledger consumers must not mistake a partial read for complete evidence. */
export async function readDeliveryReplayAttempts(dataDir: string): Promise<DeliveryReplayAttempt[]> {
  const snapshot = await readDeliveryReplayLedger(dataDir);
  if (snapshot.partial) throw new DeliveryReplayLedgerIncompleteError(snapshot.diagnostics);
  return snapshot.attempts;
}

export async function listDeliveryReplayAttemptSnapshot(
  dataDir: string, options: DeliveryReplayListOptions = {}, signal?: AbortSignal
): Promise<DeliveryReplayLedgerSnapshot> {
  const limit = Math.trunc(Math.max(1, Math.min(options.limit ?? 50, 500))) || 50;
  const recent: DeliveryReplayAttempt[] = [], diagnostics: DeliveryReplayLedgerDiagnostic[] = [];
  let matchingCount = 0;
  for await (const row of readDeliveryReplayRows(dataDir, signal)) {
    if ("diagnostic" in row) diagnostics.push(row.diagnostic);
    else if (!options.status || row.attempt.result.status === options.status) recent[matchingCount++ % limit] = row.attempt;
  }
  const next = matchingCount % limit;
  const attempts = matchingCount > limit ? [...recent.slice(next), ...recent.slice(0, next)] : recent;
  return { attempts: attempts.reverse(), diagnostics, partial: diagnostics.length > 0 };
}

export async function listDeliveryReplayAttempts(dataDir: string, options: DeliveryReplayListOptions = {}): Promise<DeliveryReplayAttempt[]> {
  const snapshot = await listDeliveryReplayAttemptSnapshot(dataDir, options);
  if (snapshot.partial) throw new DeliveryReplayLedgerIncompleteError(snapshot.diagnostics);
  return snapshot.attempts;
}

export async function findDeliveryReplayAttempts(dataDir: string, attemptIds: readonly string[]): Promise<(DeliveryReplayAttempt | null)[]> {
  return (await lookupDeliveryReplayAttempts(dataDir, attemptIds)).map(row => {
    if (row.diagnostics.length) throw new DeliveryReplayLedgerIncompleteError(row.diagnostics);
    return row.attempt;
  });
}

export type DeliveryReplayLookup = {
  attemptId: string;
  attempt: DeliveryReplayAttempt | null;
  diagnostics: DeliveryReplayLedgerDiagnostic[];
  recoveredOutcomes: ForwardDeliveryResult["adapterOutcomes"];
};

/** One read for a recovery batch. Damage is attributed to each original ID separately. */
export async function lookupDeliveryReplayAttempts(dataDir: string, attemptIds: readonly string[]): Promise<DeliveryReplayLookup[]> {
  const requested = new Set(attemptIds.filter(Boolean));
  const found = new Map<string, DeliveryReplayAttempt>();
  const targetedErrors = new Map<string, DeliveryReplayLedgerDiagnostic[]>();
  const unknownErrors: DeliveryReplayLedgerDiagnostic[] = [];
  const recoveredOutcomes = new Map<string, ForwardDeliveryResult["adapterOutcomes"]>();
  if (requested.size) {
    for await (const row of readDeliveryReplayRows(dataDir)) {
      if ("attempt" in row) {
        const attempt = row.attempt;
        if (requested.has(attempt.attemptId)) found.set(attempt.attemptId, attempt);
        if (attempt.replayOfAttemptId && requested.has(attempt.replayOfAttemptId)) {
          const previous = recoveredOutcomes.get(attempt.replayOfAttemptId) ?? [];
          const accepted = attempt.result.adapterOutcomes.filter(outcome => outcome.status === "delivered"
            && !attempt.result.adapterOutcomes.some(other => other.routeId === outcome.routeId
              && other.ruleId === outcome.ruleId && other.status === "failed"));
          for (const outcome of accepted) {
            if (!previous.some(other => other.routeId === outcome.routeId && other.ruleId === outcome.ruleId)) previous.push(outcome);
          }
          if (previous.length) recoveredOutcomes.set(attempt.replayOfAttemptId, previous);
        }
      } else if (!row.diagnostic.attemptId) {
        unknownErrors.push(row.diagnostic);
      } else if (requested.has(row.diagnostic.attemptId)) {
        const errors = targetedErrors.get(row.diagnostic.attemptId) ?? [];
        errors.push(row.diagnostic);
        targetedErrors.set(row.diagnostic.attemptId, errors);
      }
    }
  }
  return attemptIds.map(attemptId => {
    const attempt = found.get(attemptId) ?? null;
    return { attemptId, attempt, diagnostics: targetedErrors.get(attemptId) ?? (attemptId && !attempt ? unknownErrors : []),
      recoveredOutcomes: recoveredOutcomes.get(attemptId) ?? [] };
  });
}

export async function findDeliveryReplayAttempt(dataDir: string, attemptId: string): Promise<DeliveryReplayAttempt | null> {
  const [attempt] = await findDeliveryReplayAttempts(dataDir, [attemptId.trim()]);
  return attempt;
}
