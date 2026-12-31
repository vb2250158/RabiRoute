import type {
  SpeechAudioInputsPayload,
  SpeechAudioStreamSelectionCommand,
  SpeechAudioStreamEventsPayload,
  SpeechAudioStreamsPayload,
  SpeechControlEnvelope,
  SpeechIngressHistoryPayload,
  SpeechMessageCommand,
  SpeechMessageResult,
  SpeechMicrophoneStartCommand,
  SpeechMicrophoneSettingsCommand,
  SpeechMicrophoneStatus,
  SpeechModelsPayload,
  SpeechPersonasPayload,
  SpeechPlaybackStatus,
  SpeechPlaybackVolumeCommand,
  SpeechRecord,
  SpeechRuntimeControlResult,
  SpeechRuntimeStatus,
  SpeechSpeakerBinding,
  SpeechSpeakerBindingCommand,
  SpeechSpeakerProfile,
  SpeechSpeakerProfileCreateCommand,
  SpeechSpeakerProfileDeleteResult,
  SpeechSpeakerProfileUpdateCommand,
  SpeechSpeakerRegistry,
  SpeechSynthesisCommand,
  SpeechTranscriptionResult
} from "@shared/speechControlContract";
import { normalizeSpeechRecognitionMetadata } from "@shared/speechRecognitionMetadata";
import { normalizeSpeechTranscriptSegment } from "@shared/speechTranscript";
import type { SelectionSpeechSettings } from "@shared/selectionSpeechContract";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";

export type SpeechRecordsQuery = {
  signal?: AbortSignal;
  limit?: number;
  kind?: "asr" | "tts";
  sessionId?: string;
  routeId?: string;
  since?: number;
  until?: number;
  sourceDeviceId?: string;
  before?: number;
};

export type SpeechAudioStreamEventsQuery = {
  signal?: AbortSignal;
  limit?: number;
  clientId?: string;
  sourceDeviceId?: string;
  beforeSequence?: number;
};

export type SpeechIngressHistoryQuery = {
  signal?: AbortSignal;
  limit?: number;
  sourceDeviceId?: string;
  messageAdapterType?: "speech" | "rabilink";
  before?: number;
};

export type SpeechRecordsPayload = { records: SpeechRecord[] };

export type { SpeechTranscriptionResult } from "@shared/speechControlContract";

export type SpeechSynthesisResult = {
  audio?: Blob;
  playbackJob?: string;
};

export class SpeechControlRequestError extends Error {
  constructor(
    message: string,
    readonly detail = "",
    readonly resolution = "",
    readonly status?: number
  ) {
    super(message);
    this.name = "SpeechControlRequestError";
  }
}

async function responseError(response: Response): Promise<Error> {
  const text = await response.text();
  if (!text) return new Error(`HTTP ${response.status}`);
  try {
    const value = JSON.parse(text) as { message?: unknown; detail?: unknown };
    return new Error(String(value.message || value.detail || text));
  } catch {
    return new Error(text);
  }
}

async function readManagerData<T>(pathname: string, init: RequestInit, fetchImpl: typeof fetch): Promise<T> {
  const response = await fetchImpl(pathname, {
    ...init,
    headers: {
      accept: "application/json",
      ...(init.headers ?? {})
    }
  });
  const text = await response.text();
  let body: SpeechControlEnvelope<T>;
  try {
    body = JSON.parse(text) as SpeechControlEnvelope<T>;
  } catch {
    throw new SpeechControlRequestError(text || `HTTP ${response.status}`, "", "", response.status);
  }
  if (!response.ok || body.code !== 0) {
    throw body.code === -1
      ? new SpeechControlRequestError(body.message, body.detail || "", body.resolution || "", response.status)
      : new SpeechControlRequestError(`HTTP ${response.status}`, "", "", response.status);
  }
  return body.data;
}

export function createSpeechControlClient(fetchImpl: typeof fetch = (...args) => fetch(...args)) {
  const managerData = <T>(pathname: string, init: RequestInit = {}) => readManagerData<T>(pathname, init, fetchImpl);
  // Initial diagnostics need a deadline even when no page owns the shared store request.
  const diagnosticData = <T>(pathname: string, signal?: AbortSignal) =>
    managerData<T>(pathname, { signal: signal ?? AbortSignal.timeout(getTimeoutMs("webgui.plugins.read", 15000)) });
  return {
  status: (): Promise<SpeechRuntimeStatus> => diagnosticData("/api/speech/status"),
  startRuntime: (): Promise<SpeechRuntimeControlResult> => managerData(
    "/api/speech/runtime/start",
    { method: "POST" }
  ),
  stopRuntime: (): Promise<SpeechRuntimeControlResult> => managerData(
    "/api/speech/runtime/stop",
    { method: "POST" }
  ),
  models: ({ computeDeviceId, signal }: { computeDeviceId?: string; signal?: AbortSignal } = {}): Promise<SpeechModelsPayload> => {
    const query = computeDeviceId === undefined ? "" : `?computeDeviceId=${encodeURIComponent(computeDeviceId)}`;
    return diagnosticData(`/api/speech/models${query}`, signal);
  },
  selectionReaderSettings: (): Promise<SelectionSpeechSettings> => managerData(
    "/api/speech/selection-reader/settings"
  ),
  updateSelectionReaderSettings: (settings: SelectionSpeechSettings): Promise<SelectionSpeechSettings> => managerData(
    "/api/speech/selection-reader/settings",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(settings)
    }
  ),
  personas: (): Promise<SpeechPersonasPayload> => diagnosticData("/api/speech/personas"),
  records: (query: SpeechRecordsQuery = {}): Promise<SpeechRecordsPayload> => {
    const search = new URLSearchParams();
    if (query.limit != null) search.set("limit", String(query.limit));
    if (query.kind) search.set("kind", query.kind);
    if (query.sessionId) search.set("sessionId", query.sessionId);
    if (query.routeId) search.set("routeId", query.routeId);
    if (query.since != null) search.set("since", String(query.since));
    if (query.until != null) search.set("until", String(query.until));
    if (query.sourceDeviceId) search.set("sourceDeviceId", query.sourceDeviceId);
    if (query.before != null) search.set("before", String(query.before));
    const suffix = search.size ? `?${search.toString()}` : "";
    return managerData(`/api/speech/records${suffix}`, query.signal ? { signal: query.signal } : {});
  },
  speakers: (sessionId?: string): Promise<SpeechSpeakerRegistry> => {
    const search = new URLSearchParams();
    if (sessionId) search.set("sessionId", sessionId);
    const suffix = search.size ? `?${search.toString()}` : "";
    return managerData(`/api/speech/speakers${suffix}`);
  },
  createSpeaker: (command: SpeechSpeakerProfileCreateCommand): Promise<SpeechSpeakerProfile> => managerData(
    "/api/speech/speakers",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    }
  ),
  updateSpeaker: (
    speakerId: string,
    command: SpeechSpeakerProfileUpdateCommand
  ): Promise<SpeechSpeakerProfile> => managerData(
    `/api/speech/speakers/${encodeURIComponent(speakerId)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    }
  ),
  deleteSpeaker: (speakerId: string): Promise<SpeechSpeakerProfileDeleteResult> => managerData(
    `/api/speech/speakers/${encodeURIComponent(speakerId)}`,
    { method: "DELETE" }
  ),
  bindSpeaker: (command: SpeechSpeakerBindingCommand): Promise<SpeechSpeakerBinding> => managerData(
    "/api/speech/speaker-bindings",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    }
  ),
  unbindSpeaker: (sessionId: string, recordId: string, speakerLabel: string): Promise<SpeechSpeakerBinding> => {
    const search = new URLSearchParams({ sessionId, recordId, speakerLabel });
    return managerData(`/api/speech/speaker-bindings?${search.toString()}`, { method: "DELETE" });
  },
  playbackStatus: (): Promise<SpeechPlaybackStatus> => diagnosticData("/api/speech/playback/status"),
  setPlaybackVolume: (command: SpeechPlaybackVolumeCommand): Promise<SpeechPlaybackStatus> => managerData(
    "/api/speech/playback/volume",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    }
  ),
  microphoneStatus: (signal?: AbortSignal): Promise<SpeechMicrophoneStatus> => diagnosticData("/api/speech/microphone/status", signal),
  microphoneDevices: (): Promise<SpeechAudioInputsPayload> => diagnosticData("/api/speech/microphone/devices"),
  audioStreams: (): Promise<SpeechAudioStreamsPayload> => diagnosticData("/api/speech/audio-streams"),
  audioStreamEvents: (query: SpeechAudioStreamEventsQuery = {}): Promise<SpeechAudioStreamEventsPayload> => {
    const search = new URLSearchParams();
    if (query.limit != null) search.set("limit", String(query.limit));
    if (query.clientId) search.set("clientId", query.clientId);
    if (query.sourceDeviceId) search.set("sourceDeviceId", query.sourceDeviceId);
    if (query.beforeSequence != null) search.set("beforeSequence", String(query.beforeSequence));
    const suffix = search.size ? `?${search.toString()}` : "";
    return managerData(`/api/speech/audio-streams/events${suffix}`, query.signal ? { signal: query.signal } : {});
  },
  speechMessages: (query: SpeechIngressHistoryQuery = {}): Promise<SpeechIngressHistoryPayload> => {
    const search = new URLSearchParams();
    if (query.limit != null) search.set("limit", String(query.limit));
    if (query.sourceDeviceId) search.set("sourceDeviceId", query.sourceDeviceId);
    if (query.messageAdapterType) search.set("messageAdapterType", query.messageAdapterType);
    if (query.before != null) search.set("before", String(query.before));
    const suffix = search.size ? `?${search.toString()}` : "";
    return managerData(`/api/speech/messages${suffix}`, query.signal ? { signal: query.signal } : {});
  },
  audioStreamToken: (): Promise<{ token: string }> => managerData(
    "/api/speech/audio-streams/token",
    { method: "POST" }
  ),
  selectAudioStream: (command: SpeechAudioStreamSelectionCommand): Promise<SpeechAudioStreamsPayload["audioStream"]> => managerData(
    "/api/speech/audio-streams/selection",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    }
  ),
  startMicrophone: (command: SpeechMicrophoneStartCommand): Promise<SpeechMicrophoneStatus> => managerData(
    "/api/speech/microphone/start",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    }
  ),
  updateMicrophoneSettings: (command: SpeechMicrophoneSettingsCommand): Promise<SpeechMicrophoneStatus> => managerData(
    "/api/speech/microphone/settings",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    }
  ),
  reconcileMicrophone: (): Promise<SpeechMicrophoneStatus> => managerData(
    "/api/speech/microphone/reconcile",
    { method: "POST" }
  ),
  stopMicrophone: (): Promise<SpeechMicrophoneStatus> => managerData("/api/speech/microphone/stop", { method: "POST" }),
  cancelPlaybackSession: (sessionId: string): Promise<SpeechPlaybackStatus> => managerData(
    "/api/speech/playback/cancel-session",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId }) }
  ),
  stopPlayback: (): Promise<SpeechPlaybackStatus> => managerData("/api/speech/playback/stop", { method: "POST" }),
  submitTranscript: (command: SpeechMessageCommand): Promise<SpeechMessageResult> => managerData(
    "/api/speech/messages",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    }
  ),
  async synthesize(command: SpeechSynthesisCommand): Promise<SpeechSynthesisResult> {
    const response = await fetchImpl("/api/speech/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(command)
    });
    if (!response.ok) throw await responseError(response);
    return {
      audio: command.play ? undefined : await response.blob(),
      playbackJob: response.headers.get("x-rabispeech-playback-job") || undefined
    };
  },
  async transcribe(
    blob: Blob,
    name: string,
    model: string,
    language?: string,
    sessionId?: string,
    routeId?: string,
    signal?: AbortSignal
  ): Promise<SpeechTranscriptionResult> {
    const form = new FormData();
    form.append("file", blob, name);
    form.append("model", model);
    if (language) form.append("language", language);
    if (sessionId) form.append("session_id", sessionId);
    if (routeId) form.append("route_id", routeId);
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities", "word");
    const response = await fetchImpl("/api/speech/asr", { method: "POST", body: form, signal });
    if (!response.ok) throw await responseError(response);
    const value = await response.json() as Record<string, unknown>;
    return {
      text: String(value.text || ""),
      language: typeof value.language === "string" ? value.language : undefined,
      duration: typeof value.duration === "number" && Number.isFinite(value.duration) ? value.duration : undefined,
      provider: typeof value.provider === "string" ? value.provider : undefined,
      model: typeof value.model === "string" ? value.model : undefined,
      segments: Array.isArray(value.segments)
        ? value.segments.map((segment, index) => normalizeSpeechTranscriptSegment(segment, index, { includeDiagnosticNames: true }))
          .filter((segment): segment is NonNullable<typeof segment> => segment !== undefined)
        : undefined,
      ...normalizeSpeechRecognitionMetadata(value)
    };
  }
};
}

export const speechControlClient = createSpeechControlClient();
