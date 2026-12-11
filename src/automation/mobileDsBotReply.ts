import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { normalizeAgentDeliveryTarget, type AgentDsBotDestination } from "../shared/agentDeliveryTarget.js";
import { isDshSessionId } from "../shared/dshSessionIdentity.js";
import { normalizeRabiMessageSource, type RabiMessageAdapterSource } from "../shared/rabiMessage.js";
import { acceptedDsBotSession } from "./sessionDelivery.js";

export type MobileDsBotReply = {
  deliveryId: string;
  replyDeliveryId: string;
  source: RabiMessageAdapterSource;
  target: AgentDsBotDestination;
  lastReadMessageIndex?: string;
};

export type MobileDsBotAdmission = { reply: MobileDsBotReply; sessionId: string };
export type CompletedMobileDsBotReply = MobileDsBotAdmission & { text: string };

function recordPath(root: string, folder: string, deliveryId: string): string {
  const key = createHash("sha256").update(deliveryId).digest("hex");
  return path.join(root, "mobile-dsbot", folder, key + ".json");
}

function read<T>(file: string): T | undefined {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

/** Publish complete records while preserving the first reservation during concurrent delivery. */
function writeOnce<T>(file: string, entry: T): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(entry), { flag: "wx" });
  try {
    fs.linkSync(temporary, file);
    return entry;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return read<T>(file)!;
  } finally {
    fs.unlinkSync(temporary);
  }
}

function validDeliveryId(id: string): boolean {
  return /^automation-[a-f0-9]{64}$/.test(id);
}

export function prepareMobileDsBotReply(root: string, input: MobileDsBotReply, existingOnly: boolean): void {
  const file = recordPath(root, "prepared", input.deliveryId);
  const existing = read<MobileDsBotReply>(file);
  if (existingOnly && !existing) return;
  const source = normalizeRabiMessageSource(input.source);
  const target = normalizeAgentDeliveryTarget(input.target);
  if (!validDeliveryId(input.deliveryId) || !/^reply-automation-[a-f0-9]{64}$/.test(input.replyDeliveryId)
    || source.type !== "message_adapter" || source.messageAdapter !== "rabilink" || !source.routeId
    || !/^rabilink-relay-chat-[a-f0-9]{64}$/.test(source.messageId)
    || !/^rabi-phone-[a-z0-9._-]{1,89}$/.test(source.senderId ?? "")
    || target.kind !== "ds_bot" || target.agentTargetId !== "local:dsh") {
    throw new Error("Mobile DSBot reply requires the original phone message and local DSBot destination.");
  }
  const readIndex = existing ? existing.lastReadMessageIndex : input.lastReadMessageIndex;
  const reply = { deliveryId: input.deliveryId, replyDeliveryId: input.replyDeliveryId, source, target,
    ...(readIndex ? { lastReadMessageIndex: readIndex } : {}) };
  const saved = existing ?? writeOnce(file, reply);
  if (JSON.stringify(saved) !== JSON.stringify(reply)) throw new Error("Original mobile DSBot reply changed.");
}

/** Native admission supplies the actual Session, which can differ from the configured Bot ID. */
export function recordMobileDsBotAdmission(root: string, deliveryId: string, baseUrl: string | undefined,
  data: Record<string, unknown>): MobileDsBotAdmission | undefined {
  if (!validDeliveryId(deliveryId)) return;
  const reply = read<MobileDsBotReply>(recordPath(root, "prepared", deliveryId));
  if (!reply || reply.target.dshBaseUrl !== baseUrl) return;
  const sessionId = acceptedDsBotSession(data, reply.target, deliveryId);
  if (!sessionId || !isDshSessionId(sessionId)) return;
  const entry = writeOnce(recordPath(root, "accepted", deliveryId), { reply, sessionId });
  if (entry.sessionId !== sessionId) throw new Error("Original mobile DSBot session changed.");
  return entry;
}

export function findMobileDsBotAdmission(root: string, deliveryId: string, sessionId: string): MobileDsBotAdmission | undefined {
  if (!validDeliveryId(deliveryId)) return;
  const entry = read<MobileDsBotAdmission>(recordPath(root, "accepted", deliveryId));
  if (entry?.sessionId === sessionId) return entry;
}

export function readMobileDsBotAdmissions(root: string): MobileDsBotAdmission[] {
  const directory = path.join(root, "mobile-dsbot", "accepted");
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name))
    .map(entry => path.join(directory, entry.name))
    .map(filename => ({ admission: read<MobileDsBotAdmission>(filename), savedAt: fs.statSync(filename).mtimeMs }))
    .sort((first, second) => second.savedAt - first.savedAt)
    .flatMap(({ admission }) => admission && isDshSessionId(admission.sessionId) && admission.reply ? [admission] : []);
}

function completionPath(root: string, deliveryId: string, sessionId: string): string {
  return recordPath(root, "completed", JSON.stringify([deliveryId, sessionId]));
}

export function readMobileDsBotReplyCompletion(root: string, admission: MobileDsBotAdmission): CompletedMobileDsBotReply | undefined {
  const completion = read<{ text: string }>(completionPath(root, admission.reply.deliveryId, admission.sessionId));
  if (completion) return { ...admission, text: completion.text };
}

/** Native end can arrive ahead of the admission response on an existing Session stream. */
export function recordMobileDsBotCompletion(root: string, deliveryId: string, sessionId: string, text: string,
  authorizeRoute: (reply: MobileDsBotReply) => boolean): CompletedMobileDsBotReply | undefined {
  if (!validDeliveryId(deliveryId) || !isDshSessionId(sessionId) || !text) return;
  const reply = read<MobileDsBotReply>(recordPath(root, "prepared", deliveryId));
  if (!reply || !authorizeRoute(reply)) return;
  writeOnce(completionPath(root, deliveryId, sessionId), { text });
  const admitted = findMobileDsBotAdmission(root, deliveryId, sessionId);
  return admitted && readMobileDsBotReplyCompletion(root, admitted);
}

export type DshMobileTurnRecord = {
  type: string;
  seq: number;
  data: unknown;
  surfaceOp?: unknown;
};

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function assistantText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.map(part => {
    const block = fields(part);
    return block.type === "text" && typeof block.text === "string" ? block.text : "";
  }).filter(Boolean).join("\n").trim();
}

/** Follow the native Session log. Only a completed turn with one attributable input can return text. */
export class MobileDsBotTurns {
  private open?: { turnId: number; inputId?: string; mixed: boolean; text: string };

  constructor(private readonly events: {
    started(turnId: string): void;
    stopped(turnId: string, deliveryId?: string, text?: string): void;
  }) {}

  observe(record: DshMobileTurnRecord): void {
    const data = fields(record.data);
    if (record.type === "turn/start" && typeof data.turn === "number") {
      this.open = { turnId: data.turn, mixed: false, text: "" };
      this.events.started(String(data.turn));
      return;
    }
    const turn = this.open;
    if (!turn) return;
    if (record.type === "user/message" && record.surfaceOp === "append") {
      const source = fields(data.source);
      if (source.kind === "user" || source.kind === "retry") {
        const id = source.rpcId;
        if (typeof id !== "string" || !validDeliveryId(id) || (turn.inputId && turn.inputId !== id)) {
          turn.mixed = true;
        } else {
          turn.inputId = id;
        }
      }
    } else if (record.type === "assistant/message" && record.surfaceOp === "append" && data.turn === turn.turnId
      && data.interrupted !== true) {
      const text = assistantText(fields(data.message).content);
      if (text) turn.text = text;
    } else if (record.type === "turn/end" && data.turn === turn.turnId) {
      this.open = undefined;
      const completed = fields(data.reason).kind === "completed" && !turn.mixed;
      this.events.stopped(String(turn.turnId), completed ? turn.inputId : undefined, completed ? turn.text || undefined : undefined);
    }
  }
}
