import type { ApiOperationContract, ApiOperationDefinition, ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import { COMPUTER_LIMITS } from "@rabiroute/host-api/shared/agentInteractiveProtocol";
import { COMPUTER_CAPTURE_TRANSPORT_HEADER, LAN_AGENT_DESKTOP_VIDEO_OPERATION } from "@rabiroute/host-api/shared/peerTunnelContract";

export const desktopVideoPath = "/api/lan-agent/instances/:instanceId/desktop-video";

const uuid = { type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$" };
const text = { type: "string", minLength: 1, maxLength: 256 };
const mimeType = "video/mp4";
export const desktopVideoRequest = {
  type: "object", additionalProperties: false,
  required: ["controlSessionId", "streamId", "fps"],
  anyOf: [{ properties: { webSessionToken: uuid }, required: ["webSessionToken"] }, { properties: { intent: text }, required: ["intent"] }],
  properties: { intent: { ...text, maxLength: 240 }, agentType: text, id: text, webSessionToken: uuid, controlSessionId: text, streamId: uuid, displayId: text,
    fps: { type: "integer", minimum: 1, maximum: 60 }, maxWidth: { type: "integer", minimum: 1, maximum: 3840 } }
};

type DesktopVideoRequest = { webSessionToken?: string; intent?: string; agentType?: string; id?: string; controlSessionId: string; streamId: string;
  displayId?: string; fps: number; maxWidth?: number };

const unavailable = { status: 503, headers: { "cache-control": "no-store" }, body: {
  code: -1, errorCode: "COMPUTER_DESKTOP_STREAM_UNAVAILABLE", message: "The target could not start live desktop video."
} };

export function createLanAgentDesktopVideoOperation(computer: ApiOperationDefinition): ApiOperationDefinition {
  return {
    contract: createLanAgentDesktopVideoContract(computer.contract),
    handler: input => openDesktopVideo(input, computer.handler)
  };
}

export function createLanAgentDesktopVideoContract(computer: ApiOperationContract): ApiOperationContract {
  return {
      ...computer, operationId: LAN_AGENT_DESKTOP_VIDEO_OPERATION, pathTemplate: desktopVideoPath,
      description: "Stream fragmented H.264 MP4 from the active Agent or WebGUI desktop control session.",
      request: { ...computer.request, body: { kind: "json", maxBytes: 2048, schema: desktopVideoRequest } },
      responses: { ...computer.responses, "200": { mediaType: mimeType, stream: {
        framing: "bytes", maxFrameBytes: COMPUTER_LIMITS.chunkBytes,
        completion: "EOF when the original video producer ends.",
        cancellation: "Cancel pending reads and close the encoder for the original stream ID."
      } } },
      effects: { mode: "bounded-subscription", description: "Opens one encoder under an existing desktop control session." },
      recovery: { strategy: "open-new-stream", description: "Reopen the video under the current control lease with a fresh stream ID." },
      validators: computer.validators.slice(0, 2)
  };
}

async function openDesktopVideo(input: ApiOperationInput, invokeComputer: ApiOperationDefinition["handler"]) {
  const { streamId, displayId, fps, ...control } = input.body as DesktopVideoRequest;
  const stop = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, stop.signal]) : stop.signal;
  const capture = (desktopStream: object, signal: AbortSignal) => invokeComputer({ ...input, signal, body: {
    ...control, action: "screen.capture", scope: displayId ? "display" : "virtual", displayId, desktopStream: { streamId, ...desktopStream }
  } });
  let closing: Promise<void> | undefined;
  const close = () => closing ??= Promise.resolve().then(async () => {
    await capture({ action: "close" }, AbortSignal.timeout(2000));
  }).catch(() => {});
  const cancel = (reason: unknown) => { stop.abort(reason); return close(); };

  const opened = await capture({ action: "open", fps }, signal);
  if (signal.aborted) {
    await cancel(signal.reason);
    signal.throwIfAborted();
  }
  if (opened.status !== 200) return opened;
  const state = (opened.body as { data?: Record<string, unknown> } | undefined)?.data;
  if (state?.state !== "streaming" || state.streamId !== streamId) return unavailable;
  const transport = opened.headers?.[COMPUTER_CAPTURE_TRANSPORT_HEADER];
  if (state.mimeType !== mimeType || (transport !== "local" && transport !== "lan")) { await close(); return unavailable; }

  async function* frames() {
    try {
      for (let sequence = 0; ; sequence++) {
        signal.throwIfAborted();
        const read = await capture({ action: "read", sequence }, signal);
        signal.throwIfAborted();
        const chunk = (read.body as { data?: Record<string, unknown> } | undefined)?.data;
        if (read.status !== 200 || chunk?.state !== "chunk" || chunk.streamId !== streamId || chunk.sequence !== sequence ||
          typeof chunk.data !== "string" || chunk.data.length > COMPUTER_LIMITS.chunkBase64CodeUnits || typeof chunk.eof !== "boolean") {
          throw new Error("The target desktop stream ended before returning the requested chunk.");
        }
        const bytes = Buffer.from(chunk.data, "base64");
        if (bytes.length > COMPUTER_LIMITS.chunkBytes || bytes.toString("base64") !== chunk.data || (!bytes.length && !chunk.eof)) {
          throw new Error("Invalid target desktop video chunk.");
        }
        if (bytes.length) yield bytes;
        if (chunk.eof) return;
      }
    } finally {
      await close();
    }
  }

  return { status: 200, headers: { "cache-control": "no-store", [COMPUTER_CAPTURE_TRANSPORT_HEADER]: transport }, stream: { frames: frames(), cancel } };
}
