import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import WebSocket, { type RawData } from "ws";
import { dshVerifyErrorDetail, prepareDshAuthentication } from "./dshHttpAuth.js";
import { resolveBoundDshAddress } from "./dshSessionBridge.js";

export type DshMobileTurnRecord = {
  type: string;
  seq: number;
  time: number;
  data: unknown;
  surfaceOp?: unknown;
};

export type DshMobileFollowPhase = "snapshot" | "live";
export type DshMobileSnapshot = { cursor: number; hasMore: boolean };
export type DshMobileRecordListener = (record: DshMobileTurnRecord, phase: DshMobileFollowPhase) => void | Promise<void>;
export type DshMobileSnapshotListener = (snapshot: DshMobileSnapshot) => void | Promise<void>;

type FollowOptions = {
  sessionId: string;
  baseUrl: string;
  onRecord: DshMobileRecordListener;
  onSnapshotReady?: DshMobileSnapshotListener;
  signal?: AbortSignal;
  assertAuthorized?: () => void;
};

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function wireRecord(value: unknown): DshMobileTurnRecord {
  const entry = object(value);
  const event = object(entry?.event);
  if (entry?.type !== "event" || !event || typeof event.type !== "string" || !event.type
    || typeof event.seq !== "number" || !Number.isSafeInteger(event.seq) || event.seq < 0
    || typeof event.time !== "number" || !Number.isFinite(event.time) || !Object.hasOwn(event, "data")) {
    throw new Error("DSH session follow returned an invalid durable event.");
  }
  return { type: event.type, seq: event.seq, time: event.time, data: event.data,
    ...(Object.hasOwn(event, "surfaceOp") ? { surfaceOp: event.surfaceOp } : {}) };
}

function wireText(raw: RawData): string {
  return (Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw)).toString("utf8");
}

/** Read the native opening snapshot and subsequent events without loading or activating the session. */
export async function observeDshMobileSession(options: FollowOptions): Promise<void> {
  if (typeof options.sessionId !== "string" || !options.sessionId.trim()) throw new Error("The original DSH session ID is required.");
  if (options.signal?.aborted) return;
  const baseUrl = await resolveBoundDshAddress(options.sessionId, options.baseUrl, undefined, options.assertAuthorized, options.signal);
  const auth = await prepareDshAuthentication(baseUrl, options.assertAuthorized, options.signal);
  options.signal?.throwIfAborted();
  options.assertAuthorized?.();
  const url = new URL("/api/remote.mux", auth.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const streamId = randomUUID();
  const opening = new AbortController();
  const timeoutMs = getTimeoutMs("agent.dsh.follow.open", 30_000);
  const timer = setTimeout(() => opening.abort(new Error("DSH did not open the session follow stream.")), timeoutMs);
  timer.unref();
  const signal = options.signal ? AbortSignal.any([options.signal, opening.signal]) : opening.signal;
  const socket = new WebSocket(url, {
    origin: auth.origin, ...(auth.cookie ? { headers: { cookie: auth.cookie } } : {}),
    handshakeTimeout: timeoutMs, followRedirects: false, maxPayload: 32 * 1024 * 1024
  });
  // Closing a WebSocket during an upgrade can report its error after the awaiting caller has cancelled.
  socket.on("error", () => {});
  const frames = on(socket, "message", { close: ["close"], signal, highWaterMark: 32, lowWaterMark: 8 });
  let lastSeq = -1;
  let snapshotCursor = -1;
  let opened = false;
  const assertCurrent = () => {
    signal.throwIfAborted();
    options.assertAuthorized?.();
  };
  try {
    await once(socket, "open", { signal });
    assertCurrent();
    socket.send(JSON.stringify({ type: "open", streamId, endpoint: "session/follow", payload: { args: { request: {
      address: { kind: "session", sessionId: options.sessionId }, activate: false, maxMessages: 500,
      turnWindow: { minMessages: 128, minTurns: 2 }, compactProjections: true
    } } } }));

    for await (const [raw, binary] of frames) {
      assertCurrent();
      if (binary) throw new Error("DSH session follow returned a binary frame.");
      const frame = object(JSON.parse(wireText(raw)));
      if (frame?.streamId !== streamId) throw new Error("DSH session follow returned an unexpected stream ID.");
      if (frame.type === "end") break;
      if (frame.type === "error") {
        throw new Error(`DSH session follow failed.${dshVerifyErrorDetail(object(frame.error))}`);
      }
      if (frame.type !== "item") throw new Error("DSH session follow returned an unknown stream frame.");
      const value = object(frame.value);
      if (!opened) {
        const cursor = value?.cursor;
        const hasMore = value?.hasMore;
        if (value?.type !== "snapshot" || object(value.header)?.id !== options.sessionId || !Array.isArray(value.records)
          || typeof cursor !== "number" || !Number.isSafeInteger(cursor) || cursor < -1 || typeof hasMore !== "boolean") {
          throw new Error("DSH session follow returned an invalid opening snapshot.");
        }
        clearTimeout(timer);
        const records = value.records.map(wireRecord);
        const firstSeq = cursor - records.length + 1;
        if (firstSeq < 0 || firstSeq !== 0 && !records.length || hasMore !== (firstSeq > 0)
          || records.some((record, index) => record.seq !== firstSeq + index)) {
          throw new Error("DSH session snapshot sequence is invalid.");
        }
        for (const record of records) {
          assertCurrent();
          await options.onRecord(record, "snapshot");
        }
        lastSeq = cursor;
        snapshotCursor = cursor;
        opened = true;
        assertCurrent();
        await options.onSnapshotReady?.({ cursor, hasMore });
      } else {
        const record = wireRecord(value);
        if (record.seq <= snapshotCursor) continue;
        if (record.seq !== lastSeq + 1) throw new Error("DSH session follow skipped a durable event.");
        await options.onRecord(record, "live");
        lastSeq = record.seq;
      }
    }
    if (!opened) throw new Error("DSH session follow ended before its opening snapshot.");
  } catch (error) {
    if (options.signal?.aborted) return;
    options.assertAuthorized?.();
    opening.signal.throwIfAborted();
    if (error instanceof Error && error.message === "Unexpected server response: 401") {
      auth.invalidate();
      throw new Error("DSH session follow authentication expired. Reconnect the original DSH owner.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    await frames.return?.();
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "cancel", streamId }));
    }
    socket.close();
  }
}
