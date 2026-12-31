import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { appendAdapterLogToDir } from "./history.js";
import {
  forwardMessageAndWait,
  type ForwardAdapterOutcome,
  type ForwardDeliveryResult
} from "./forwarding.js";
import {
  DeliveryReplayLedgerIncompleteError,
  findDeliveryReplayAttempts,
  listDeliveryReplayAttempts,
  lookupDeliveryReplayAttempts,
  type DeliveryReplayAttempt,
  type DeliveryReplayLookup,
  type DeliveryReplayPacket
} from "./deliveryReplayLedger.js";
import type { ForwardRecord, ForwardRouteKind } from "./routing/types.js";

export type DeliveryReplayMode = "single" | "merge";

export type DeliveryReplayRequest = {
  attemptId?: string;
  attemptIds?: string[];
  routeKind?: ForwardRouteKind;
  messageId?: string;
  mode?: DeliveryReplayMode;
};

export type DeliveryReplayResult = {
  ok: boolean;
  mode: DeliveryReplayMode;
  replayedAttemptIds: string[];
  result?: ForwardDeliveryResult;
  adapterOutcomes?: ForwardAdapterOutcome[];
  items?: DeliveryReplayItem[];
  error?: string;
};

type DeliveryReplayItem = {
  attemptId: string;
  status: "delivered" | "already_delivered" | "failed" | "pending_confirmation" | "not_found" | "ledger_incomplete";
  deliveryStatus?: ForwardDeliveryResult["status"];
  error?: string;
};

export function listFailedDeliveryReplayAttempts(dataDir: string, limit = 50): Promise<DeliveryReplayAttempt[]> {
  return listDeliveryReplayAttempts(dataDir, { status: "failed", limit });
}

export async function replayDeliveryAttempts(dataDir: string, request: DeliveryReplayRequest): Promise<DeliveryReplayResult> {
  const attemptIds = normalizeAttemptIds(request);
  if (attemptIds.length === 0 && request.routeKind && request.messageId) {
    return replayStoredDeliveryRecord(dataDir, request.routeKind, request.messageId);
  }
  if (attemptIds.length === 0) {
    return { ok: false, mode: request.mode ?? "single", replayedAttemptIds: [], error: "No delivery replay attempt id was provided." };
  }

  const mode = request.mode ?? (attemptIds.length > 1 ? "merge" : "single");
  if (mode === "merge") return replayMergedDeliveryAttempts(dataDir, await lookupDeliveryReplayAttempts(dataDir, attemptIds));

  if (attemptIds.length !== 1) {
    return { ok: false, mode, replayedAttemptIds: [], error: "Single replay requires exactly one attempt ID." };
  }
  const [attempt] = await findDeliveryReplayAttempts(dataDir, attemptIds);
  if (!attempt) throw new Error(`Delivery replay attempt not found: ${attemptIds[0]}`);
  return replaySingleDeliveryAttempt(dataDir, attempt);
}

async function replayStoredDeliveryRecord(dataDir: string, routeKind: ForwardRouteKind, messageId: string): Promise<DeliveryReplayResult> {
  const record = findStoredRecord(routeKind, messageId);
  if (!record) {
    return {
      ok: false,
      mode: "single",
      replayedAttemptIds: [],
      error: `Stored ${routeKind} record not found: ${messageId}`
    };
  }

  const result = await forwardMessageAndWait(routeKind, record, {}, {
    appendRoleRecord: false,
    replayOfAttemptId: `stored:${routeKind}:${messageId}`
  });
  appendAdapterLogToDir("router", {
    event: "delivery_replay",
    level: result.status === "failed" ? "error" : "info",
    message: `Delivery replay ${result.status} mode=stored routeKind=${routeKind} messageId=${messageId}`,
    data: { mode: "stored", routeKind, messageId, result }
  }, dataDir);

  return {
    ok: result.status !== "failed",
    mode: "single",
    replayedAttemptIds: [`stored:${routeKind}:${messageId}`],
    result
  };
}

function findStoredRecord(routeKind: ForwardRouteKind, messageId: string): ForwardRecord | null {
  const fileName = recordFileNameForRouteKind(routeKind);
  if (!fileName) {
    return null;
  }

  const filePath = path.join(config.memoryDataDir, fileName);
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const records = fs.readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ForwardRecord);
  for (let index = records.length - 1; index >= 0; index -= 1) {
    if (String(records[index].messageId ?? "") === messageId) {
      return records[index];
    }
  }
  return null;
}

function recordFileNameForRouteKind(routeKind: ForwardRouteKind): string | null {
  if (routeKind === "private") return "private-messages.jsonl";
  if (routeKind === "group_message" || routeKind === "direct_at" || routeKind === "direct_reply" || routeKind === "indirect_reply") return "group-messages.jsonl";
  if (routeKind === "heartbeat") return "heartbeat-events.jsonl";
  if (routeKind === "manual_trigger") return "manual-trigger-events.jsonl";
  if (routeKind === "voice_transcript") return "voice-transcripts.jsonl";
  if (routeKind === "rabilink") return "rabilink-voice-transcripts.jsonl";
  return null;
}

function normalizeAttemptIds(request: DeliveryReplayRequest): string[] {
  const raw = request.attemptIds?.length ? request.attemptIds : request.attemptId ? [request.attemptId] : [];
  return [...new Set(raw.map((item) => String(item).trim()).filter(Boolean))];
}

async function replaySingleDeliveryAttempt(dataDir: string, attempt: DeliveryReplayAttempt, requireStoredReplayState = false): Promise<DeliveryReplayResult> {
  if (!attempt.packets.length || attempt.packets.some(packet => !packet.rule?.agentTarget || !packet.recipients || !packet.ownerFingerprint)) {
    return { ok: false, mode: "single", replayedAttemptIds: [], error: "The historical delivery has no recorded target. Select a destination explicitly instead of replaying to the current primary Agent." };
  }
  const activeRoutes = new Set(config.routeProfiles.map(route => route.id));
  if (attempt.packets.some(packet => !activeRoutes.has(packet.routeId))) {
    return { ok: false, mode: "single", replayedAttemptIds: [], error: "The original route is unavailable; replay cannot substitute another route." };
  }
  // Older wearable receipts stored the owning role in the route selector. Only migrate those archived events.
  let record = attempt.record;
  if (attempt.routeKind === "wearable_health_alert" && "source" in record && record.source === "wearable-health"
    && record.adapterType === "wearable" && !record.targetRoleId && record.routeProfileId) {
    const { routeProfileId, ...alert } = record;
    record = { ...alert, targetRoleId: routeProfileId };
  }
  const result = await forwardMessageAndWait(attempt.routeKind, record, attempt.extraValues, {
    appendRoleRecord: false, recordInbound: false, replayOfAttemptId: attempt.attemptId, replayPackets: attempt.packets,
    requireStoredReplayState
  });
  appendAdapterLogToDir("router", { event: "delivery_replay", level: result.status === "failed" ? "error" : "info",
    message: "Delivery replay kept the original targets", data: { replayOfAttemptId: attempt.attemptId, result } }, dataDir);
  return { ok: result.status === "delivered", mode: "single", replayedAttemptIds: [attempt.attemptId], result };
}

function successfulRule(packet: DeliveryReplayPacket, outcomes: readonly ForwardAdapterOutcome[]): boolean {
  const matching = outcomes.filter(outcome => outcome.routeId === packet.routeId && outcome.ruleId === packet.ruleId);
  return matching.length > 0 && matching.every(outcome => outcome.status === "delivered");
}

function canRecoverPacket(packet: DeliveryReplayPacket, outcomes: readonly ForwardAdapterOutcome[]): boolean {
  const matching = outcomes.filter(outcome => outcome.routeId === packet.routeId && outcome.ruleId === packet.ruleId);
  if (matching.some(outcome => outcome.status === "delivered")) return false;
  const targetKind = packet.rule?.agentTarget?.kind;
  return Boolean(packet.delivery?.deliveryId && (targetKind === "session" || targetKind === "ds_bot"));
}

async function replayMergedDeliveryAttempts(dataDir: string, lookups: DeliveryReplayLookup[]): Promise<DeliveryReplayResult> {
  const items: DeliveryReplayItem[] = [];
  const replayedAttemptIds: string[] = [];
  const results: ForwardDeliveryResult[] = [];
  const ordered = [...lookups].sort((a, b) => (a.attempt?.time ?? Infinity) - (b.attempt?.time ?? Infinity));
  for (const { attemptId, attempt, diagnostics, recoveredOutcomes } of ordered) {
    if (diagnostics.length) {
      items.push({ attemptId, status: "ledger_incomplete", error: new DeliveryReplayLedgerIncompleteError(diagnostics).message });
      continue;
    }
    if (!attempt) {
      items.push({ attemptId, status: "not_found", error: `Delivery replay attempt not found: ${attemptId}` });
      continue;
    }
    if (attempt.result.status === "delivered") {
      items.push({ attemptId, status: "already_delivered" });
      continue;
    }
    if (!attempt.packets.length || attempt.packets.some(packet => !packet.rule?.agentTarget || !packet.recipients || !packet.ownerFingerprint)) {
      items.push({ attemptId, status: "failed", error: "The historical delivery has no recorded target." });
      continue;
    }
    const remaining = attempt.packets.filter(packet => !successfulRule(packet, attempt.result.adapterOutcomes)
      && !successfulRule(packet, recoveredOutcomes));
    if (!remaining.length) {
      items.push({ attemptId, status: "already_delivered" });
      continue;
    }
    const activeRoutes = new Set(config.routeProfiles.map(route => route.id));
    const available = remaining.filter(packet => activeRoutes.has(packet.routeId));
    const eligible = available.filter(packet => canRecoverPacket(packet, attempt.result.adapterOutcomes));
    const pending = eligible.length < available.length;
    const unavailable = available.length < remaining.length;
    if (!eligible.length) {
      items.push({ attemptId, status: pending ? "pending_confirmation" : "failed",
        error: pending ? "The original delivery still needs a receipt or proof that transmission never started." : "The original route is unavailable." });
      continue;
    }
    try {
      const reply = await replaySingleDeliveryAttempt(dataDir, { ...attempt, packets: eligible }, true);
      replayedAttemptIds.push(...reply.replayedAttemptIds);
      if (reply.result) results.push(reply.result);
      const unresolved = pending || reply.result?.adapterOutcomes.some(outcome =>
        outcome.deliveryNeedsConfirmation || Boolean(outcome.pendingReceiptId) && !outcome.deliveryWasNotStarted);
      items.push({ attemptId, status: unresolved ? "pending_confirmation" : reply.ok && !unavailable ? "delivered" : "failed",
        deliveryStatus: reply.result?.status,
        ...(reply.error ? { error: reply.error } : unavailable ? { error: "Part of the original route is unavailable." } : {}) });
    } catch (error) {
      items.push({ attemptId, status: "pending_confirmation", error: error instanceof Error ? error.message : String(error) });
    }
  }
  const outcomes = results.flatMap(result => result.adapterOutcomes);
  const ok = items.every(item => item.status === "delivered" || item.status === "already_delivered");
  const result: ForwardDeliveryResult | undefined = results.length ? {
    routeKind: results[0].routeKind, messageId: results.map(item => item.messageId).join(","),
    status: ok ? "delivered" : "failed", routes: results.flatMap(result => result.routes),
    matchedRuleIds: results.flatMap(result => result.matchedRuleIds),
    matchedRuleCount: results.reduce((sum, result) => sum + result.matchedRuleCount, 0),
    sentPacketCount: results.reduce((sum, result) => sum + result.sentPacketCount, 0), adapterOutcomes: outcomes
  } : undefined;
  return { ok, mode: "merge", replayedAttemptIds, result, adapterOutcomes: outcomes, items,
    error: items.find(item => item.error)?.error };
}
