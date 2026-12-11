import { agentSessionSendTiming, validateAgentDeliveryTarget, type AgentSessionDestination, type AgentDsBotDestination } from "../shared/agentDeliveryTarget.js";
import type { RabiDeliveryEnvelope } from "../shared/rabiMessage.js";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";
import type { CodexReasoningEffort } from "../shared/gatewayConfigModel.js";

const inFlight = new Map<string, { target: string; promise: Promise<void> }>();

export type SessionDeliveryTurnOptions = { model?: string; reasoningEffort?: CodexReasoningEffort };
export class SessionDeliveryStateUnavailableError extends Error {
  constructor() { super("Original delivery state is unavailable; no message was sent."); }
}

type SessionDeliveryOptions = SessionDeliveryTurnOptions & {
  remote?: boolean; imagePaths?: string[]; scheduledAt?: string;
  requireStoredState?: boolean;
  recoverySignal?: AbortSignal;
  recoverLocalDesktop?: (signal: AbortSignal) => Promise<void>;
};

export function sessionDeliveryWasNotStarted(error: unknown): boolean {
  const response = (error as { response?: Record<string, any> } | undefined)?.response;
  return response?.error?.commitState === "not_started" ||
    (response?.delivery?.status === "prepared" && response?.delivery?.retryable === true);
}

export function pendingSessionReceiptId(error: unknown): string | undefined {
  const response = (error as { response?: Record<string, any> } | undefined)?.response;
  const delivery = response?.delivery;
  if (delivery?.status !== "unconfirmed" && !(delivery?.status === "prepared" && delivery.retryable === true)) return;
  if (delivery.targetThreadId !== response?.threadId ||
      response?.communication?.deliveryId !== delivery.deliveryId ||
      !/^agent-[a-f0-9]{64}$/.test(delivery.deliveryId)) return;
  return delivery.deliveryId;
}

/** Freeze the first resolved primary session before any native delivery. */
export async function resolvePrimarySessionOnce(
  statePath: string,
  resolve: () => Promise<AgentSessionDestination | undefined>
): Promise<AgentSessionDestination | undefined> {
  const read = (): AgentSessionDestination | undefined => {
    if (!fs.existsSync(statePath)) return;
    const target: AgentSessionDestination = JSON.parse(fs.readFileSync(statePath, "utf8"));
    validateAgentDeliveryTarget(target);
    if (target.kind !== "session") throw new Error("Original primary delivery has an invalid session binding.");
    return target;
  };
  const original = read();
  if (original) return original;
  const target = await resolve();
  if (!target) return read();
  validateAgentDeliveryTarget(target);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const prepared = `${statePath}.${randomUUID()}.tmp`;
  fs.writeFileSync(prepared, JSON.stringify(target), { flag: "wx" });
  try {
    // A concurrent process may publish the original destination first.
    fs.linkSync(prepared, statePath);
    return target;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return read();
  } finally {
    fs.unlinkSync(prepared);
  }
}

export function deliverSessionOnce(
  statePath: string, target: AgentSessionDestination | AgentDsBotDestination, envelope: RabiDeliveryEnvelope, deliveryId: string,
  request: (payload: Record<string, unknown>) => Promise<Record<string, any>>,
  options: SessionDeliveryOptions = {}
): Promise<void> {
  const running = inFlight.get(statePath);
  const messageHash = target.kind === "ds_bot" ? createHash("sha256")
    .update(options.scheduledAt ? JSON.stringify([options.scheduledAt, envelope.messageContent]) : envelope.messageContent).digest("hex") : undefined;
  const targetKey = JSON.stringify([deliveryId, target, ...(messageHash ? [messageHash] : [])]);
  if (running) return running.target === targetKey ? running.promise : Promise.reject(new Error("Concurrent delivery target mismatch."));
  const run = async () => {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const existing = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : undefined;
    if (existing && (existing.deliveryId !== deliveryId || JSON.stringify(existing.target) !== JSON.stringify(target) || messageHash !== undefined && existing.messageHash !== messageHash)) {
      throw new Error("Original delivery target does not match; refusing to redirect the message.");
    }
    if (existing?.status === "delivered") return;
    const save = (status: string, receiptId?: string) => {
      const id = createHash("sha256").update(path.resolve(statePath)).digest("hex");
      const audit = (outcome: "started" | "committed" | "failed") => recordDataMutationAudit({
        group: "agent-delivery", event: "session_delivery_state", owner: "session-delivery", action: "save", outcome,
        target: { type: "delivery", id }, dataSource: { kind: "file", id }, result: status
      });
      audit("started");
      const temporary = `${statePath}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify({ deliveryId, target, status, ...(receiptId ? { receiptId } : {}), ...(messageHash ? { messageHash } : {}) }), { flag: "wx" });
        fs.renameSync(temporary, statePath);
        audit("committed");
      } catch (error) {
        audit("failed");
        throw error;
      }
    };
    if (existing?.status === "pending") {
      if (target.kind === "ds_bot") {
        const readback = await request(dsBotRequest(target, envelope, deliveryId, "ds_bot_reconcile", options));
        if (acceptedDsBotSession(readback, target, deliveryId)) { save("delivered"); return; }
        throw new Error("Original DSBot delivery remains unconfirmed; no duplicate message was sent.");
      }
      const receiptId = typeof existing.receiptId === "string" ? existing.receiptId : deliveryId;
      try {
        const readback = await request({ action: target.deliveryType || existing.receiptId ? "reconcile_delivery" : "read", agentAdapter: target.agentAdapter, threadId: target.sessionId,
          ...(target.deliveryType ? { grokBotDelivery: { deliveryType: target.deliveryType, sendMode: target.sendMode,
            ...(target.sendMode === "identity" ? { senderAgentId: target.senderAgentId } : {}) } } : {}),
          ...(options.remote ? {} : { agentTargetId: target.agentTargetId }), deliveryId: receiptId });
        if (acceptedSession(readback, target, receiptId)) {
          save("delivered", existing.receiptId); return;
        }
      } catch (error) {
        if (!existing.receiptId) throw error;
      }
      throw Object.assign(new Error("Original delivery remains unconfirmed; no duplicate message was sent."), {
        response: existing.receiptId ? {
          threadId: target.sessionId, communication: { deliveryId: receiptId },
          delivery: { status: "unconfirmed", targetThreadId: target.sessionId, deliveryId: receiptId }
        } : undefined
      });
    }
    if (options.requireStoredState && existing?.status !== "retryable") {
      throw new SessionDeliveryStateUnavailableError();
    }
    const lockPath = `${statePath}.lock`;
    let lock: number;
    try { lock = fs.openSync(lockPath, "wx"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Another delivery owner holds this identity; reconcile the original receipt before retrying.");
      throw error;
    }
    try {
      // Another process could have completed while this process acquired the claim.
      const latest = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : undefined;
      if (latest?.status === "delivered") return;
      if (latest?.status === "pending") throw new Error("Original delivery remains unconfirmed; no duplicate message was sent.");
      if (options.requireStoredState && latest?.status !== "retryable") {
        throw new SessionDeliveryStateUnavailableError();
      }
      save("pending");
      let receiptId: string | undefined;
      await sendAutomationSession(target, envelope, deliveryId, request, { ...options, rememberReceipt: id => { receiptId = id; save("pending", id); } });
      save("delivered", receiptId);
    } catch (error) {
      const receiptId = pendingSessionReceiptId(error);
      if (sessionDeliveryWasNotStarted(error)) save("retryable", receiptId);
      else if (receiptId) save("pending", receiptId);
      throw error;
    } finally {
      fs.closeSync(lock);
      fs.unlinkSync(lockPath);
    }
  };
  const promise = run().finally(() => inFlight.delete(statePath));
  inFlight.set(statePath, { target: targetKey, promise });
  return promise;
}

/** Both transports return the public Agent thread receipt, never mere HTTP acceptance. */
export async function sendAutomationSession(
  target: AgentSessionDestination | AgentDsBotDestination,
  envelope: RabiDeliveryEnvelope,
  deliveryId: string,
  request: (payload: Record<string, unknown>) => Promise<Record<string, any>>,
  options: SessionDeliveryOptions & { rememberReceipt?: (id: string) => void } = {}
): Promise<void> {
  if (target.kind === "ds_bot") {
    validateAgentDeliveryTarget(target);
    if (options.imagePaths?.length || options.model) throw new Error("DSBot automation cannot apply ordinary Session attachment paths or model options.");
    try {
      const result = await request(dsBotRequest(target, envelope, deliveryId, "ds_bot_deliver", options));
      if (!acceptedDsBotSession(result, target, deliveryId)) throw new Error("DSBot delivery has no confirmed native admission receipt.");
    } catch (error) {
      try {
        const readback = await request(dsBotRequest(target, envelope, deliveryId, "ds_bot_reconcile", options));
        if (acceptedDsBotSession(readback, target, deliveryId)) return;
      } catch { /* Preserve the original unknown result; no send replay occurs. */ }
      throw error;
    }
    return;
  }
  const identity = { agentAdapter: target.agentAdapter, threadId: target.sessionId,
    ...(options.remote ? {} : { agentTargetId: target.agentTargetId }), deliveryId,
    ...(target.agentAdapter === "grokBot" && target.deliveryType ? { grokBotDelivery: {
      deliveryType: target.deliveryType, sendMode: target.sendMode,
      ...(target.sendMode === "identity" ? { senderAgentId: target.senderAgentId } : {})
    } } : {}) };
  let receiptId = deliveryId;
  try {
    const input = { ...identity, action: "send", ...(target.agentAdapter === "grokBot" ? {} : { cwd: target.workspace }), createIfMissing: false,
      ...(target.agentAdapter === "dsh" && target.sendTiming
        ? { dshDeliveryMode: agentSessionSendTiming(target) === "queue" ? "queue" : "steer" }
        : target.dshDeliveryMode ? { dshDeliveryMode: target.dshDeliveryMode } : {}),
      ...(target.agentAdapter === "codex" && agentSessionSendTiming(target) === "queue" ? { codexDeliveryMode: "queue" } : {}),
      ...(target.agentAdapter === "workbuddy" && agentSessionSendTiming(target) === "direct" ? { workbuddyDeliveryMode: "direct" } : {}),
      prompt: envelope.messageContent, messageSource: envelope.messageSource,
      contextBlocks: envelope.contextBlocks, controlBlocks: envelope.controlBlocks,
      ...(target.agentAdapter === "codex" && options.model && options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      imagePaths: options.imagePaths ?? [], ...(target.agentAdapter === "grokBot" ? {} : { model: options.model }), responsePolicy: "none" };
    let result: Record<string, any>;
    for (let attempt = 0; ; attempt++) {
      try {
        result = await request(input);
        break;
      } catch (error) {
        const response = (error as { response?: Record<string, any> } | undefined)?.response;
        if (!options.recoverySignal || attempt === 1 || !sessionDeliveryWasNotStarted(error) ||
            response?.delivery?.retryable !== true || response.threadId !== target.sessionId) throw error;
        if (target.agentAdapter === "codex" && !options.remote && target.agentTargetId === "local:codex" &&
            pendingSessionReceiptId(error) && options.recoverLocalDesktop) {
          await options.recoverLocalDesktop(options.recoverySignal);
        }
        // The Manager retains the prepared receipt while its verified owner recovers.
        await delay(1_500, undefined, { signal: options.recoverySignal });
      }
    }
    // The unified Manager scopes the caller key and returns its actual receipt on the original response.
    if (result.threadId === target.sessionId && result.delivery?.targetThreadId === target.sessionId
      && result.communication?.deliveryId === result.delivery.deliveryId && /^agent-[a-f0-9]{64}$/.test(result.delivery.deliveryId)) {
      receiptId = result.delivery.deliveryId;
      options.rememberReceipt?.(receiptId);
    }
    if (!acceptedSession(result, target, receiptId)) {
      throw Object.assign(new Error("Agent delivery has no confirmed receipt for the selected session."), {
        response: result.threadId === target.sessionId ? result : undefined
      });
    }
  } catch (error) {
    // A timeout may follow successful acceptance. Reconcile the same identity; never resend here.
    try {
      receiptId = pendingSessionReceiptId(error) ?? receiptId;
      const result = await request({ ...identity, action: "reconcile_delivery", deliveryId: receiptId });
      if (acceptedSession(result, target, receiptId) || (result.threadId === target.sessionId && result.ok === true
        && ["receipt_recovered", "already_recorded"].includes(result.status)
        && result.communication?.deliveryId === deliveryId)) return;
    } catch { /* Preserve the original error, including owner/transport failures. */ }
    throw error;
  }
}

function acceptedSession(result: Record<string, any>, target: AgentSessionDestination, deliveryId: string): boolean {
  const delivery = result.delivery;
  return delivery?.deliveryId === deliveryId && (delivery.targetThreadId ?? result.threadId) === target.sessionId
    && (delivery.status === "accepted" || delivery.status === "delivered" || delivery.state === "accepted");
}

function dsBotRequest(target: AgentDsBotDestination, envelope: RabiDeliveryEnvelope, deliveryId: string,
  action: "ds_bot_deliver" | "ds_bot_reconcile", { remote, scheduledAt }: SessionDeliveryOptions): Record<string, unknown> {
  return { action, agentAdapter: "dsh", ...(remote ? {} : { agentTargetId: target.agentTargetId }),
    dsBot: { botScopeId: target.botScopeId, botId: target.botId, ...(scheduledAt ? { scheduledAt } : {}) },
    ...(remote ? {} : { dshBaseUrl: target.dshBaseUrl }), deliveryId, prompt: envelope.messageContent };
}
export function acceptedDsBotSession(result: Record<string, any>, target: Pick<AgentDsBotDestination, "botScopeId" | "botId">, deliveryId: string): string | undefined {
  const receipt = result.dsBot;
  if (receipt?.schemaVersion === 1 && receipt.state === "accepted" && receipt.botScopeId === target.botScopeId
    && receipt.botId === target.botId && receipt.deliveryId === deliveryId && receipt.requestId === deliveryId
    && typeof receipt.sessionId === "string" && receipt.sessionId.trim()) return receipt.sessionId;
}
