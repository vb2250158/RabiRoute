import { stickySpeechAuthority, awaitSpeechAuthority, type SpeechAuthorityGuard } from "@rabiroute/host-api/shared/speechRequestAuthority";
import { SpeechControlError } from "@rabiroute/host-api/shared/speechErrors";
export { SpeechControlError } from "@rabiroute/host-api/shared/speechErrors";

import { randomUUID } from "node:crypto";
import {
  DEFAULT_SPEECH_ROUTE_PROFILE,
  type SpeechAudioStreamEvent,
  type SpeechAudioStreamSelectionCommand,
  type SpeechAudioStreamStatus,
  type SpeechAudioInput,
  type SpeechHistoryItem,
  type SpeechIngressRecord,
  type SpeechMessageCommand,
  type SpeechMessageResult,
  type SpeechMicrophoneConfig,
  type SpeechMicrophoneStartCommand,
  type SpeechMicrophoneSettingsCommand,
  type SpeechMicrophoneStats,
  type SpeechMicrophoneStatus,
  type SpeechModel,
  type SpeechPersona,
  type SpeechPlaybackJob,
  type SpeechPlaybackStatus,
  type SpeechPlaybackVolumeCommand,
  type SpeechRecord,
  type SpeechRuntimeStatus,
  type SpeechSpeakerBinding,
  type SpeechSpeakerBindingCommand,
  type SpeechSpeakerIdentityCapability,
  type SpeechSpeakerIdentityCommand,
  type SpeechSpeakerIdentityResult,
  type SpeechSpeakerProfile,
  type SpeechSpeakerProfileCreateCommand,
  type SpeechSpeakerProfileDeleteResult,
  type SpeechSpeakerProfileUpdateCommand,
  type SpeechSpeakerRegistry,
  type SpeechSynthesisCommand,
  type SpeechRouteDeliveryResult,
  type SpeechTranscriptSegment
} from "@rabiroute/host-api/shared/speechControlContract";
import { normalizeSpeechTranscriptSegment } from "@rabiroute/host-api/shared/speechTranscript";
import { normalizeSpeechRecognitionMetadata } from "@rabiroute/host-api/shared/speechRecognitionMetadata";
import { sanitizeRoleId } from "@rabiroute/host-api/shared/routeIdentity";
import {
  normalizeSpeechIngressRecord,
  type SpeechIngressAppendResult,
  type SpeechRouteDeliveryReceipt
} from "@rabiroute/host-api/speechIngressStore";
import type { RouteCatalogPersonaPresentation } from "@rabiroute/host-api/manager/routeCatalogTransaction";
import {
  localSpeechEndpoint,
  requestLocalSpeech,
  requestLocalSpeechJson,
  type LocalSpeechResponse
} from "@rabiroute/host-api/speech/localSpeechClient";
import { inspectLocalSpeechService } from "./speechServiceStatus.js";
import { recordPerformanceOperation } from "@rabiroute/host-api/performance/performanceInstrumentation";
import { PERFORMANCE_OPERATIONS } from "@rabiroute/host-api/shared/performanceOperations";

/** Only local parameter producers supply repair data; upstream failures keep their native status. */
function speechParameterError(message: string, field: string, discovery: string): SpeechControlError {
  return new SpeechControlError(message, 400, { field,
    repair: `${message} ${discovery} Keep the original session, record, Route and selected compute target; discovery does not authorize replaying speech or changing frozen attribution. A failed lookup is not proof of absence; resolve 401/403 as connection access failures.` });
}

type JsonRequestResult = { status: number; data: Record<string, unknown> };

export type ManagerSpeechLocalAdapter = {
  inspect(serviceUrl: string): Promise<SpeechRuntimeStatus>;
  requestJson(
    serviceUrl: string,
    pathname: string,
    init?: RequestInit,
    timeoutMs?: number,
    guard?: SpeechAuthorityGuard
  ): Promise<JsonRequestResult>;
  requestBinary(
    serviceUrl: string,
    pathname: string,
    init?: RequestInit,
    timeoutMs?: number,
    guard?: SpeechAuthorityGuard
  ): Promise<LocalSpeechResponse>;
};

export type ManagerSpeechRoute = {
  id: string;
  speechEnabled: boolean;
  rabiLinkEnabled?: boolean;
  routeProfileIds?: string[];
};

export type ManagerSpeechDeliveryOutcome = Pick<SpeechMessageResult, "status" | "reason" | "detail">;

export type ManagerSpeechDeliveryCommand = {
  routeId: string;
  record: SpeechIngressRecord;
};

export type ManagerSpeechIngressStore = {
  append(command: SpeechMessageCommand, fallbackId?: string): SpeechIngressAppendResult;
  readDeliveryReceipt?(recordId: string, routeId: string): SpeechRouteDeliveryReceipt | undefined;
  appendDeliveryReceipt?(receipt: SpeechRouteDeliveryReceipt): SpeechRouteDeliveryReceipt;
};

export type ManagerSpeechControlDependencies = {
  serviceUrl(): string;
  /** Local device I/O requires the current owned endpoint even when compute uses a peer. */
  localServiceUrl?(): string;
  contextKey?(): string;
  personas(): readonly RouteCatalogPersonaPresentation[];
  route(routeId: string): ManagerSpeechRoute | undefined;
  routes(): ManagerSpeechRoute[];
  deliverTranscript(command: ManagerSpeechDeliveryCommand): Promise<ManagerSpeechDeliveryOutcome>;
  appendRouteLog(routeId: string, message: string): void;
  speechIngressStore?: ManagerSpeechIngressStore;
  localSpeech?: ManagerSpeechLocalAdapter;
  createMessageId?: () => string;
  statusCacheTtlMs?: number;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : value == null ? fallback : String(value);
}

function optionalString(value: unknown): string | undefined {
  const normalized = stringValue(value).trim();
  return normalized || undefined;
}

function safeRelativeAudioFile(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (!normalized || normalized.length > 1_024) return undefined;
  if (normalized.includes("\\") || normalized.includes("%") || normalized.includes(":") || /[\u0000-\u001f\u007f]/.test(normalized)) {
    return undefined;
  }
  if (normalized.startsWith("/") || /^[a-z]:/i.test(normalized)) return undefined;
  const segments = normalized.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) return undefined;
  return normalized;
}

function optionalPositiveNumber(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function numberValue(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function booleanValue(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : value == null ? fallback : String(value).toLowerCase() === "true";
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(item => stringValue(item).trim()).filter(Boolean) : [];
}

function numberArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.map(item => Number(item)).filter(item => Number.isFinite(item))
    : [];
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function upstreamErrorMessage(data: Record<string, unknown>, status: number): string {
  const detail = asRecord(data.detail);
  return optionalString(data.message)
    || optionalString(data.detail)
    || optionalString(detail.message)
    || `RabiSpeech request failed (HTTP ${status}).`;
}

function assertSuccess(result: JsonRequestResult): Record<string, unknown> {
  if (result.status < 200 || result.status >= 300) {
    throw new SpeechControlError(upstreamErrorMessage(result.data, result.status), result.status);
  }
  return result.data;
}

const defaultLocalSpeechAdapter: ManagerSpeechLocalAdapter = {
  inspect: inspectLocalSpeechService,
  requestJson: (serviceUrl, pathname, init = {}, timeoutMs) => requestLocalSpeechJson<Record<string, unknown>>(
    serviceUrl,
    pathname,
    init,
    timeoutMs == null ? {} : { timeoutMs }
  ),
  requestBinary: (serviceUrl, pathname, init = {}, timeoutMs) => requestLocalSpeech(
    serviceUrl,
    pathname,
    init,
    timeoutMs == null ? {} : { timeoutMs }
  )
};

function normalizeModel(value: Record<string, unknown>): SpeechModel {
  const capability = value.capability === "asr" ? "asr" : "tts";
  return {
    id: stringValue(value.id),
    capability,
    provider: stringValue(value.provider),
    model: stringValue(value.model),
    name: stringValue(value.name || value.model || value.id),
    family: stringValue(value.family || value.provider),
    installed: booleanValue(value.installed, true),
    enabled: booleanValue(value.enabled, true),
    loaded: booleanValue(value.loaded),
    available: booleanValue(value.available, true),
    isDefault: booleanValue(value.default),
    languages: stringArray(value.languages),
    features: stringArray(value.features),
    status: optionalString(value.status),
    note: optionalString(value.note),
    request: Object.keys(asRecord(value.request)).length > 0 ? asRecord(value.request) : undefined
  };
}

function normalizeAudioInput(value: Record<string, unknown>): SpeechAudioInput {
  return {
    index: numberValue(value.index),
    name: stringValue(value.name || `Input ${numberValue(value.index)}`),
    channels: numberValue(value.channels),
    defaultSampleRate: numberValue(value.default_sample_rate ?? value.defaultSampleRate),
    isDefault: booleanValue(value.default ?? value.isDefault)
  };
}

function normalizeMicrophoneConfig(value: unknown): SpeechMicrophoneConfig {
  const config = asRecord(value);
  const recordThreshold = numberValue(
    config.record_threshold ?? config.recordThreshold,
    DEFAULT_SPEECH_ROUTE_PROFILE.recordThreshold
  );
  return {
    enabled: booleanValue(config.enabled),
    streamingEnabled: booleanValue(
      config.streaming_enabled ?? config.streamingEnabled,
      booleanValue(config.enabled)
    ),
    device: typeof config.device === "number" || typeof config.device === "string" ? config.device : null,
    sampleRate: numberValue(config.sample_rate ?? config.sampleRate, 16_000),
    chunkMs: numberValue(config.chunk_ms ?? config.chunkMs, 100),
    preRollMs: numberValue(config.pre_roll_ms ?? config.preRollMs, DEFAULT_SPEECH_ROUTE_PROFILE.preRollMs),
    recordThreshold,
    transcribeThreshold: Math.max(
      recordThreshold,
      numberValue(config.transcribe_threshold ?? config.transcribeThreshold, DEFAULT_SPEECH_ROUTE_PROFILE.transcribeThreshold)
    ),
    adaptiveThreshold: booleanValue(config.adaptive_threshold ?? config.adaptiveThreshold, DEFAULT_SPEECH_ROUTE_PROFILE.adaptiveThreshold),
    adaptiveMultiplier: numberValue(config.adaptive_multiplier ?? config.adaptiveMultiplier, 2.5),
    adaptiveMargin: numberValue(config.adaptive_margin ?? config.adaptiveMargin, 0.004),
    silenceMs: numberValue(config.silence_ms ?? config.silenceMs, DEFAULT_SPEECH_ROUTE_PROFILE.silenceMs),
    minUtteranceMs: numberValue(config.min_utterance_ms ?? config.minUtteranceMs, DEFAULT_SPEECH_ROUTE_PROFILE.minUtteranceMs),
    maxUtteranceMs: numberValue(config.max_utterance_ms ?? config.maxUtteranceMs, DEFAULT_SPEECH_ROUTE_PROFILE.maxUtteranceMs),
    inputGain: numberValue(config.input_gain ?? config.inputGain, DEFAULT_SPEECH_ROUTE_PROFILE.inputGain),
    asrModel: stringValue(config.asr_model ?? config.asrModel, DEFAULT_SPEECH_ROUTE_PROFILE.asrModel),
    language: config.language == null ? null : stringValue(config.language),
    prompt: config.prompt == null ? null : stringValue(config.prompt),
    autoSubmit: booleanValue(config.auto_submit ?? config.autoSubmit),
    routeId: config.route_id == null && config.routeId == null ? null : stringValue(config.route_id ?? config.routeId),
    sessionId: stringValue(config.session_id ?? config.sessionId, "rabispeech-microphone"),
    suppressDuringPlayback: booleanValue(config.suppress_during_playback ?? config.suppressDuringPlayback, true),
    bargeInMode: config.barge_in_mode === "echo_protected" || config.bargeInMode === "echo_protected"
      ? "echo_protected"
      : "off",
    bargeInConfirmMs: numberValue(config.barge_in_confirm_ms ?? config.bargeInConfirmMs, 200)
  };
}

function normalizeStats(value: unknown): SpeechMicrophoneStats {
  const stats = asRecord(value);
  const delivered = numberValue(stats.delivered);
  const recorded = numberValue(stats.recorded);
  const deliveryFailed = numberValue(stats.delivery_failed ?? stats.deliveryFailed ?? stats.submit_failed ?? stats.submitFailed);
  return {
    captured: numberValue(stats.captured),
    recognized: numberValue(stats.recognized),
    empty: numberValue(stats.empty),
    delivered,
    recorded,
    deliveryFailed,
    submitted: numberValue(stats.submitted, delivered + recorded),
    submitFailed: numberValue(stats.submit_failed ?? stats.submitFailed, deliveryFailed),
    dropped: numberValue(stats.dropped)
  };
}

function normalizeAudioStreamStatus(value: Record<string, unknown>): SpeechAudioStreamStatus {
  const recovery = value.selection_recovery && typeof value.selection_recovery === "object"
    ? value.selection_recovery as Record<string, unknown> : undefined;
  return {
    enabled: booleanValue(value.enabled),
    listening: booleanValue(value.listening),
    port: numberValue(value.port),
    source: value.source === "unavailable" ? "unavailable" : value.source === "remote" ? "remote" : "local",
    selectedClientId: value.selected_client_id == null ? null : stringValue(value.selected_client_id),
    selectionStorageError: optionalString(value.selection_storage_error) ?? null,
    selectionRecovery: recovery && typeof recovery.id === "string" && typeof recovery.sha256 === "string"
      ? { id: recovery.id, sha256: recovery.sha256 } : null,
    selectedOnline: booleanValue(value.selected_online, true),
    captureEnabled: booleanValue(value.capture_enabled),
    checkedAt: numberValue(value.checked_at),
    clients: rows(value.clients).map(client => {
      const messageAdapterType: "speech" | "rabilink" = client.message_adapter_type === "rabilink" || client.messageAdapterType === "rabilink"
        ? "rabilink"
        : "speech";
      return {
        id: stringValue(client.id),
        name: stringValue(client.name || client.id),
        kind: optionalString(client.kind),
        deviceModel: optionalString(client.device_model ?? client.deviceModel),
        sourceDeviceId: optionalString(client.source_device_id ?? client.sourceDeviceId),
        messageAdapterType,
        sampleRate: numberValue(client.sample_rate ?? client.sampleRate, 16_000),
        chunkMs: numberValue(client.chunk_ms ?? client.chunkMs, 100),
        connectedAt: numberValue(client.connected_at ?? client.connectedAt),
        lastAudioAt: client.last_audio_at == null && client.lastAudioAt == null
          ? null
          : numberValue(client.last_audio_at ?? client.lastAudioAt),
        lastSequence: optionalFiniteNumber(client.last_sequence ?? client.lastSequence),
        receivedBytes: numberValue(client.received_bytes ?? client.receivedBytes),
        acceptedChunks: numberValue(client.accepted_chunks ?? client.acceptedChunks),
        selected: booleanValue(client.selected),
        online: booleanValue(client.online, true)
      };
    }).filter(client => Boolean(client.id)),
    events: rows(value.events).map(event => ({
      id: optionalString(event.id),
      sequence: numberValue(event.sequence),
      time: numberValue(event.time),
      direction: (event.direction === "inbound"
        ? "inbound"
        : event.direction === "outbound"
          ? "outbound"
          : event.direction === "receipt"
            ? "receipt"
            : event.direction === "pipeline"
              ? "pipeline"
            : "system") as SpeechAudioStreamEvent["direction"],
      stage: optionalString(event.stage),
      kind: stringValue(event.kind, "unknown"),
      level: optionalString(event.level),
      message: stringValue(event.message),
      clientId: optionalString(event.client_id ?? event.clientId),
      sourceDeviceId: optionalString(event.source_device_id ?? event.sourceDeviceId),
      deviceModel: optionalString(event.device_model ?? event.deviceModel),
      bytes: numberValue(event.bytes),
      totalBytes: numberValue(event.total_bytes ?? event.totalBytes),
      streamSequence: optionalFiniteNumber(event.stream_sequence ?? event.streamSequence),
      recordId: optionalString(event.record_id ?? event.recordId),
      routeId: optionalString(event.route_id ?? event.routeId),
      details: normalizeEventDetails(event.details)
    })).filter(event => event.sequence > 0)
  };
}

function normalizeHistoryItem(value: Record<string, unknown>): SpeechHistoryItem {
  return {
    ...normalizeSpeechRecognitionMetadata(value),
    time: numberValue(value.time),
    text: stringValue(value.text),
    provider: stringValue(value.provider),
    model: stringValue(value.model),
    duration: numberValue(value.duration),
    submitted: booleanValue(value.submitted),
    messageId: optionalString(value.message_id ?? value.messageId),
    deliveryStatus: value.delivery_status === "delivered" || value.deliveryStatus === "delivered"
      ? "delivered"
      : value.delivery_status === "recorded" || value.deliveryStatus === "recorded"
        ? "recorded"
        : value.delivery_status === "failed" || value.deliveryStatus === "failed"
          ? "failed"
          : undefined,
    deliveryReason: optionalString(value.delivery_reason ?? value.deliveryReason),
    submitError: optionalString(value.submit_error ?? value.submitError),
    segments: rows(value.segments).map(normalizeTranscriptSegment),
    source: optionalString(value.source),
    ...(value.source === "pc_microphone" && value.processing_policy === "record_only"
      ? { assistantBackground: true } : {}),
    transport: optionalString(value.transport),
    channelType: optionalString(value.channel_type ?? value.channelType),
    messageAdapterType: value.message_adapter_type === "rabilink" || value.messageAdapterType === "rabilink"
      ? "rabilink"
      : value.message_adapter_type === "speech" || value.messageAdapterType === "speech"
        ? "speech"
        : undefined,
    sourceDeviceId: optionalString(value.source_device_id ?? value.sourceDeviceId),
    sourceDeviceName: optionalString(value.source_device_name ?? value.sourceDeviceName),
    sourceDeviceKind: optionalString(value.source_device_kind ?? value.sourceDeviceKind),
    sampleRate: optionalFiniteNumber(value.sample_rate ?? value.sampleRate)
  };
}

function normalizeTranscriptSegment(value: Record<string, unknown>, index: number): SpeechTranscriptSegment {
  return normalizeSpeechTranscriptSegment(value, index, { includeDiagnosticNames: true }) ?? {
    id: numberValue(value.id ?? index),
    start: numberValue(value.start),
    end: numberValue(value.end),
    text: stringValue(value.text)
  };
}

function normalizeSpeakerIdentityCapability(value: unknown): SpeechSpeakerIdentityCapability {
  const detail = asRecord(value);
  const voiceprint = asRecord(detail.voiceprint);
  return {
    scope: stringValue(detail.scope, "loopback-only"),
    mode: stringValue(detail.mode, "manual_record_label_binding"),
    manualBinding: booleanValue(detail.manual_binding ?? detail.manualBinding),
    bindingScope: stringValue(detail.binding_scope ?? detail.bindingScope, "record_speaker_label"),
    aliasesAreMetadataOnly: booleanValue(detail.aliases_are_metadata_only ?? detail.aliasesAreMetadataOnly, true),
    diarizationLabelsAreBiometricIdentity: false,
    storesRawEnrollmentAudio: false,
    storesVoiceEmbeddings: booleanValue(detail.stores_voice_embeddings ?? detail.storesVoiceEmbeddings),
    voiceprint: {
      supported: booleanValue(voiceprint.supported),
      available: booleanValue(voiceprint.available),
      experimental: booleanValue(voiceprint.experimental),
      reason: optionalString(voiceprint.reason),
      model: optionalString(voiceprint.model),
      provider: optionalString(voiceprint.provider),
      validated: booleanValue(voiceprint.validated),
      validationRequested: booleanValue(voiceprint.validation_requested ?? voiceprint.validationRequested),
      validationReport: optionalString(voiceprint.validation_report ?? voiceprint.validationReport),
      autoAssign: booleanValue(voiceprint.auto_assign ?? voiceprint.autoAssign)
    },
    storageError: optionalString(detail.storage_error ?? detail.storageError)
  };
}

function normalizeSpeakerProfile(value: Record<string, unknown>): SpeechSpeakerProfile {
  return {
    id: stringValue(value.id),
    displayName: stringValue(value.display_name ?? value.displayName),
    aliases: stringArray(value.aliases),
    createdAt: numberValue(value.created_at ?? value.createdAt),
    updatedAt: numberValue(value.updated_at ?? value.updatedAt)
  };
}

function normalizeSpeakerBinding(value: Record<string, unknown>): SpeechSpeakerBinding {
  return {
    sessionId: stringValue(value.session_id ?? value.sessionId),
    recordId: stringValue(value.record_id ?? value.recordId),
    speakerLabel: stringValue(value.speaker_label ?? value.speakerLabel),
    speakerId: stringValue(value.speaker_id ?? value.speakerId),
    speakerName: optionalString(value.speaker_name ?? value.speakerName),
    decision: stringValue(value.decision, "manual_session_binding"),
    createdAt: numberValue(value.created_at ?? value.createdAt),
    updatedAt: numberValue(value.updated_at ?? value.updatedAt)
  };
}

function normalizeSpeakerRegistry(value: Record<string, unknown>): SpeechSpeakerRegistry {
  return {
    profiles: rows(value.profiles).map(normalizeSpeakerProfile).filter(profile => Boolean(profile.id)),
    bindings: rows(value.bindings).map(normalizeSpeakerBinding).filter(binding => Boolean(binding.sessionId && binding.speakerLabel)),
    capability: normalizeSpeakerIdentityCapability(value.capability),
    clusters: rows(value.clusters).map(cluster => ({
      id: stringValue(cluster.id),
      sampleCount: numberValue(cluster.sample_count ?? cluster.sampleCount),
      totalDuration: numberValue(cluster.total_duration ?? cluster.totalDuration),
      lastSeenAt: numberValue(cluster.last_seen_at ?? cluster.lastSeenAt)
    })).filter(cluster => Boolean(cluster.id))
  };
}

function normalizeSpeakerIdentityResult(value: Record<string, unknown>): SpeechSpeakerIdentityResult {
  return {
    created: booleanValue(value.created),
    reused: booleanValue(value.reused),
    profileUpdated: booleanValue(value.profile_updated ?? value.profileUpdated),
    bindingChanged: booleanValue(value.binding_changed ?? value.bindingChanged),
    matchedBy: stringValue(value.matched_by ?? value.matchedBy),
    profile: normalizeSpeakerProfile(asRecord(value.profile)),
    binding: normalizeSpeakerBinding(asRecord(value.binding))
  };
}

function normalizeSpeechRecord(value: Record<string, unknown>): SpeechRecord {
  return {
    ...normalizeSpeechRecognitionMetadata(value),
    processingPolicy: value.processing_policy === "transcribe" ? "transcribe" : "agent",
    routeProfileId: optionalString(value.route_profile_id),
    id: stringValue(value.id),
    kind: stringValue(value.kind) === "tts" ? "tts" : "asr",
    source: stringValue(value.source),
    time: numberValue(value.time),
    sessionId: value.session_id == null && value.sessionId == null ? null : stringValue(value.session_id ?? value.sessionId),
    routeId: value.route_id == null && value.routeId == null ? null : stringValue(value.route_id ?? value.routeId),
    provider: stringValue(value.provider),
    model: stringValue(value.model),
    voice: optionalString(value.voice),
    text: stringValue(value.text),
    language: optionalString(value.language),
    duration: value.duration == null ? undefined : numberValue(value.duration),
    sourceDeviceId: optionalString(value.source_device_id ?? value.sourceDeviceId),
    sourceDeviceName: optionalString(value.source_device_name ?? value.sourceDeviceName),
    sourceDeviceKind: optionalString(value.source_device_kind ?? value.sourceDeviceKind),
    sourceStreamId: optionalString(value.source_stream_id ?? value.sourceStreamId),
    messageAdapterType: value.message_adapter_type === "rabilink" || value.messageAdapterType === "rabilink"
      ? "rabilink"
      : value.message_adapter_type === "speech" || value.messageAdapterType === "speech"
        ? "speech"
        : undefined,
    segments: rows(value.segments).map(normalizeTranscriptSegment),
    playbackJobId: optionalString(value.playback_job_id ?? value.playbackJobId),
    playbackStatus: optionalString(value.playback_status ?? value.playbackStatus),
    audioFile: safeRelativeAudioFile(value.audio_file ?? value.audioFile),
    audioExpiresAt: optionalPositiveNumber(value.audio_expires_at ?? value.audioExpiresAt)
  };
}

function normalizeEventDetails(value: unknown): Record<string, unknown> {
  const details = { ...asRecord(value) };
  if ("route_id" in details) {
    details.routeId = details.route_id;
    delete details.route_id;
  }
  if ("session_id" in details) {
    details.sessionId = details.session_id;
    delete details.session_id;
  }
  return details;
}

function normalizeMicrophoneStatus(value: Record<string, unknown>): SpeechMicrophoneStatus {
  const stats = normalizeStats(value.stats);
  return {
    running: booleanValue(value.running),
    ...(typeof value.stream_active === "boolean" ? { streamActive: value.stream_active } : {}),
    state: stringValue(value.state, "unknown"),
    error: optionalString(value.error),
    lastSubmitError: optionalString(value.last_submit_error ?? value.lastSubmitError),
    level: numberValue(value.level),
    levelHistory: numberArray(value.level_history ?? value.levelHistory),
    noiseFloor: numberValue(value.noise_floor ?? value.noiseFloor),
    dynamicThreshold: numberValue(value.dynamic_threshold ?? value.dynamicThreshold),
    utteranceActive: booleanValue(value.utterance_active ?? value.utteranceActive),
    pending: numberValue(value.pending),
    dropped: numberValue(value.dropped, stats.dropped),
    stats,
    config: normalizeMicrophoneConfig(value.config),
    history: rows(value.history).map(normalizeHistoryItem),
    events: rows(value.events).map(event => ({
      sequence: numberValue(event.sequence),
      time: numberValue(event.time),
      stage: stringValue(event.stage),
      kind: stringValue(event.kind),
      level: stringValue(event.level, "info"),
      message: stringValue(event.message),
      details: normalizeEventDetails(event.details)
    }))
  };
}

function normalizePlaybackJob(value: Record<string, unknown>): SpeechPlaybackJob {
  return {
    id: stringValue(value.id),
    status: stringValue(value.status),
    provider: optionalString(value.provider),
    model: optionalString(value.model),
    voice: optionalString(value.voice),
    text: optionalString(value.text),
    sessionId: value.session_id == null && value.sessionId == null ? null : stringValue(value.session_id ?? value.sessionId),
    routeId: value.route_id == null && value.routeId == null ? null : stringValue(value.route_id ?? value.routeId),
    createdAt: value.created_at == null && value.createdAt == null ? undefined : numberValue(value.created_at ?? value.createdAt),
    updatedAt: value.updated_at == null && value.updatedAt == null ? undefined : numberValue(value.updated_at ?? value.updatedAt),
    startedAt: value.started_at == null && value.startedAt == null ? undefined : numberValue(value.started_at ?? value.startedAt),
    completedAt: value.completed_at == null && value.completedAt == null ? undefined : numberValue(value.completed_at ?? value.completedAt),
    error: optionalString(value.error)
  };
}

function normalizePlaybackStatus(value: Record<string, unknown>): SpeechPlaybackStatus {
  return {
    mode: stringValue(value.mode, "host_fifo"),
    volume: Math.min(100, Math.max(0, numberValue(value.volume, 100))),
    current: value.current == null ? null : stringValue(value.current),
    queued: numberValue(value.queued),
    jobs: rows(value.jobs).map(normalizePlaybackJob)
  };
}

function microphonePayload(
  command: SpeechMicrophoneStartCommand,
  defaultStreamingEnabled?: boolean
): Record<string, unknown> {
  const streamingEnabled = command.streamingEnabled ?? defaultStreamingEnabled;
  return {
    ...(streamingEnabled == null ? {} : { streaming_enabled: streamingEnabled }),
    device: command.device,
    sample_rate: command.sampleRate,
    chunk_ms: command.chunkMs,
    pre_roll_ms: command.preRollMs,
    record_threshold: command.recordThreshold,
    transcribe_threshold: Math.max(command.recordThreshold, command.transcribeThreshold),
    adaptive_threshold: command.adaptiveThreshold,
    adaptive_multiplier: command.adaptiveMultiplier,
    adaptive_margin: command.adaptiveMargin,
    silence_ms: command.silenceMs,
    min_utterance_ms: command.minUtteranceMs,
    max_utterance_ms: command.maxUtteranceMs,
    input_gain: command.inputGain,
    asr_model: command.asrModel,
    language: command.language,
    prompt: command.prompt,
    auto_submit: true,
    route_id: null,
    suppress_during_playback: command.suppressDuringPlayback,
    barge_in_mode: command.bargeInMode === "echo_protected" ? "echo_protected" : "off",
    barge_in_confirm_ms: command.bargeInConfirmMs ?? 200
  };
}

function microphoneSettingsFromConfig(config: SpeechMicrophoneConfig): SpeechMicrophoneSettingsCommand {
  return {
    streamingEnabled: config.streamingEnabled,
    device: config.device,
    sampleRate: config.sampleRate,
    chunkMs: config.chunkMs,
    preRollMs: config.preRollMs,
    recordThreshold: config.recordThreshold,
    transcribeThreshold: config.transcribeThreshold,
    adaptiveThreshold: config.adaptiveThreshold,
    adaptiveMultiplier: config.adaptiveMultiplier,
    adaptiveMargin: config.adaptiveMargin,
    silenceMs: config.silenceMs,
    minUtteranceMs: config.minUtteranceMs,
    maxUtteranceMs: config.maxUtteranceMs,
    inputGain: config.inputGain,
    asrModel: config.asrModel,
    language: config.language,
    prompt: config.prompt,
    suppressDuringPlayback: config.suppressDuringPlayback,
    bargeInMode: config.bargeInMode,
    bargeInConfirmMs: config.bargeInConfirmMs
  };
}

function synthesisPayload(command: SpeechSynthesisCommand): Record<string, unknown> {
  return {
    model: command.model,
    input: command.input,
    voice: command.voice,
    response_format: command.responseFormat,
    speed: command.speed,
    language: command.language,
    instructions: command.instructions,
    sample_rate: command.sampleRate ?? null,
    play: command.play,
    session_id: command.sessionId,
    route_id: command.routeId
  };
}

export class ManagerSpeechControl {
  private readonly localSpeech: ManagerSpeechLocalAdapter;
  private readonly createMessageId: () => string;
  private readonly statusCacheTtlMs: number;
  private readonly deliveryFlights = new Map<string, Promise<SpeechRouteDeliveryResult>>();
  private statusFlight: { serviceUrl: string; promise: Promise<SpeechRuntimeStatus> } | null = null;
  private statusCache: { serviceUrl: string; status: SpeechRuntimeStatus; expiresAt: number } | null = null;

  constructor(private readonly dependencies: ManagerSpeechControlDependencies) {
    this.localSpeech = dependencies.localSpeech ?? defaultLocalSpeechAdapter;
    this.createMessageId = dependencies.createMessageId ?? (() => `speech-user-${randomUUID()}`);
    this.statusCacheTtlMs = Math.min(5_000, Math.max(0, Math.floor(dependencies.statusCacheTtlMs ?? 500)));
  }

  status(guard?: SpeechAuthorityGuard): Promise<SpeechRuntimeStatus> {
    const authority = stickySpeechAuthority(guard);
    return awaitSpeechAuthority(authority, () => this.statusOwned());
  }

  // A shared read flight belongs to the Manager; each caller fences its own result.
  private statusOwned(): Promise<SpeechRuntimeStatus> {
    const endpoint = this.dependencies.serviceUrl();
    const serviceUrl = endpoint + "#" + (this.dependencies.contextKey?.() || "");
    if (this.statusCache?.serviceUrl === serviceUrl && this.statusCache.expiresAt > Date.now()) {
      recordPerformanceOperation(PERFORMANCE_OPERATIONS.managerSpeechStatusCacheHit, 0);
      return Promise.resolve(this.statusCache.status);
    }
    if (this.statusFlight?.serviceUrl === serviceUrl) {
      recordPerformanceOperation(PERFORMANCE_OPERATIONS.managerSpeechStatusSharedFlight, 0);
      return this.statusFlight.promise;
    }
    const promise = this.localSpeech.inspect(endpoint)
      .then(status => {
        this.statusCache = {
          serviceUrl,
          status,
          expiresAt: Date.now() + this.statusCacheTtlMs
        };
        return status;
      })
      .finally(() => {
        if (this.statusFlight?.promise === promise) this.statusFlight = null;
      });
    this.statusFlight = { serviceUrl, promise };
    return promise;
  }

  eventStream(signal: AbortSignal, guard?: SpeechAuthorityGuard): Promise<Response> {
    guard = stickySpeechAuthority(guard);
    guard();
    return awaitSpeechAuthority(guard, () => fetch(localSpeechEndpoint(this.dependencies.localServiceUrl?.() ?? this.dependencies.serviceUrl(), "/v1/events"), {
      method: "GET",
      headers: { accept: "text/event-stream" },
      signal
    }));
  }

  async models(guard?: SpeechAuthorityGuard, headers?: Record<string, string>): Promise<SpeechModel[]> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(this.dependencies.serviceUrl(), "/v1/models", { headers }, 10_000, guard)));
    return rows(raw.data).map(normalizeModel).filter(model => Boolean(model.id));
  }

  personas(guard?: SpeechAuthorityGuard): SpeechPersona[] {
    guard = stickySpeechAuthority(guard);
    guard();
    return this.dependencies.personas()
      .filter(persona => persona.isPersona)
      .map(persona => ({
        id: persona.roleId,
        voiceReady: persona.speech.voiceReady,
        avatarUrl: persona.avatarVersion
          ? `/api/roles/${encodeURIComponent(persona.roleId)}/avatar?v=${encodeURIComponent(persona.avatarVersion)}`
          : undefined,
        defaultModel: persona.speech.defaultModel,
        language: persona.speech.language,
        instructions: persona.speech.instructions,
        speed: persona.speech.speed,
        voiceStyleSummary: persona.speech.voiceStyleSummary
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  async playbackStatus(guard?: SpeechAuthorityGuard): Promise<SpeechPlaybackStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(this.dependencies.serviceUrl(), "/v1/playback/status", {}, 10_000)));
    return normalizePlaybackStatus(raw);
  }

  async audioStreams(guard?: SpeechAuthorityGuard): Promise<SpeechAudioStreamStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(this.dependencies.serviceUrl(), "/v1/audio-streams", {}, 10_000)));
    return normalizeAudioStreamStatus(raw);
  }

  private async recordBoundMobileEvidence(command: SpeechMessageCommand, guard?: SpeechAuthorityGuard): Promise<SpeechRecord | undefined> {
    guard = stickySpeechAuthority(guard);
    guard();
    const recordId = stringValue(command.recordId).trim();
    const text = stringValue(command.text).trim();
    const sourceDeviceId = stringValue(command.sourceDeviceId).trim();
    const sourceDeviceKind = stringValue(command.sourceDeviceKind).trim().toLowerCase();
    const sourceStreamId = stringValue(command.sourceStreamId).trim();
    if (command.messageAdapterType !== "rabilink"
      || !["mobile", "phone", "glasses"].includes(sourceDeviceKind)
      || !recordId
      || !text
      || !sourceDeviceId
      || !sourceStreamId) {
      return undefined;
    }
    try {
      let records: SpeechRecord[];
      if (command.processingPolicy != null) {
        const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(this.dependencies.serviceUrl(),
          `/v1/records/${encodeURIComponent(recordId)}`, {}, 10_000)));
        records = [normalizeSpeechRecord(raw)];
      } else {
        records = await awaitSpeechAuthority(guard, () => this.records({ sourceDeviceId, limit: 50 }, guard));
      }
      return records.find(record => (
        record.kind === "asr"
        && record.id === recordId
        && record.text.trim() === text
        && record.messageAdapterType === "rabilink"
        && record.sourceDeviceId === sourceDeviceId
        && record.sourceStreamId === sourceStreamId
        && record.sourceDeviceKind === sourceDeviceKind
      ));
    } catch {
      guard();
      return undefined;
    }
  }

  async audioStreamEvents(query: {
    limit?: number;
    clientId?: string;
    sourceDeviceId?: string;
    beforeSequence?: number;
  } = {}, guard?: SpeechAuthorityGuard): Promise<SpeechAudioStreamEvent[]> {
    guard = stickySpeechAuthority(guard);
    guard();
    const search = new URLSearchParams();
    search.set("limit", String(Math.min(1_000, Math.max(1, query.limit ?? 200))));
    if (query.clientId) search.set("client_id", query.clientId);
    if (query.sourceDeviceId) search.set("source_device_id", query.sourceDeviceId);
    if (query.beforeSequence != null) search.set("before_sequence", String(query.beforeSequence));
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      `/v1/audio-streams/events?${search.toString()}`,
      {},
      10_000
    )));
    return normalizeAudioStreamStatus({ events: raw.events }).events;
  }

  async audioStreamToken(guard?: SpeechAuthorityGuard): Promise<string> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/audio-streams/token",
      { method: "POST" },
      10_000
    )));
    const token = stringValue(raw.token).trim();
    if (!token) throw new SpeechControlError("RabiSpeech returned no audio stream token.", 502);
    return token;
  }

  async selectAudioStream(command: SpeechAudioStreamSelectionCommand, guard?: SpeechAuthorityGuard): Promise<SpeechAudioStreamStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const source = command?.source === "remote" ? "remote" : "local";
    const clientId = source === "remote" ? stringValue(command?.clientId).trim() : "";
    if (source === "remote" && !clientId) {
      throw speechParameterError("A remote audio client id is required.", "clientId", "Read GET /api/speech/audio-streams for the current remote audio client IDs.");
    }
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/audio-streams/selection",
      {
        method: "PUT",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ source, client_id: clientId || null })
      },
      30_000
    )));
    return normalizeAudioStreamStatus(raw);
  }

  async setPlaybackVolume(command: SpeechPlaybackVolumeCommand, guard?: SpeechAuthorityGuard): Promise<SpeechPlaybackStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const volume = command?.volume;
    if (typeof volume !== "number" || !Number.isInteger(volume) || volume < 0 || volume > 100) {
      throw speechParameterError("Playback volume must be an integer between 0 and 100.", "volume", "Read GET /api/agent/help?operationId=manager.speech.playback.volume for the volume request and GET /api/speech/playback/status for current settings.");
    }
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/playback/settings",
      {
        method: "PUT",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ volume })
      },
      10_000
    )));
    return normalizePlaybackStatus(raw);
  }

  async records(query: {
    limit?: number;
    kind?: string;
    sessionId?: string;
    routeId?: string;
    since?: number;
    until?: number;
    sourceDeviceId?: string;
    before?: number;
  } = {}, guard?: SpeechAuthorityGuard): Promise<SpeechRecord[]> {
    guard = stickySpeechAuthority(guard);
    guard();
    const search = new URLSearchParams();
    search.set("limit", String(Math.min(1000, Math.max(1, query.limit ?? 200))));
    if (query.kind) search.set("kind", query.kind);
    if (query.sessionId) search.set("session_id", query.sessionId);
    if (query.routeId) search.set("route_id", query.routeId);
    if (query.since != null) search.set("since", String(query.since));
    if (query.until != null) search.set("until", String(query.until));
    if (query.sourceDeviceId) search.set("source_device_id", query.sourceDeviceId);
    if (query.before != null) search.set("before", String(query.before));
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      `/v1/records?${search.toString()}`,
      {},
      10_000
    )));
    return rows(raw.data).map(normalizeSpeechRecord).filter(item => Boolean(item.id));
  }

  recordAudio(recordId: string, guard?: SpeechAuthorityGuard): Promise<LocalSpeechResponse> {
    guard = stickySpeechAuthority(guard);
    guard();
    const normalized = stringValue(recordId).trim();
    if (!normalized || normalized.length > 200) {
      throw speechParameterError("A valid speech record id is required.", "recordId", "Read GET /api/speech/records with the original sessionId to obtain record IDs.");
    }
    return awaitSpeechAuthority(guard, () => this.localSpeech.requestBinary(
      this.dependencies.serviceUrl(),
      `/v1/records/${encodeURIComponent(normalized)}/audio`,
      {},
      30_000
    ));
  }

  async speakerRegistry(sessionId?: string, guard?: SpeechAuthorityGuard): Promise<SpeechSpeakerRegistry> {
    guard = stickySpeechAuthority(guard);
    guard();
    const search = new URLSearchParams();
    const normalizedSessionId = stringValue(sessionId).trim().slice(0, 200);
    if (normalizedSessionId) search.set("session_id", normalizedSessionId);
    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      `/v1/speaker-profiles${suffix}`,
      {},
      10_000
    )));
    return normalizeSpeakerRegistry(raw);
  }

  async createSpeakerProfile(command: SpeechSpeakerProfileCreateCommand, guard?: SpeechAuthorityGuard): Promise<SpeechSpeakerProfile> {
    guard = stickySpeechAuthority(guard);
    guard();
    const displayName = stringValue(command?.displayName).trim();
    if (!displayName) throw speechParameterError("Missing speaker display name.", "displayName", "Supply a nonempty displayName; read GET /api/agent/help?operationId=manager.speech.speakers.create and GET /api/speech/speakers for existing profiles.");
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/speaker-profiles",
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ display_name: displayName, aliases: stringArray(command?.aliases) })
      },
      10_000
    )));
    return normalizeSpeakerProfile(raw);
  }

  async updateSpeakerProfile(
    speakerId: string,
    command: SpeechSpeakerProfileUpdateCommand, guard?: SpeechAuthorityGuard
  ): Promise<SpeechSpeakerProfile> {
    guard = stickySpeechAuthority(guard);
    guard();
    const normalizedId = this.speakerProfileId(speakerId);
    const payload: Record<string, unknown> = {};
    if (command?.displayName != null) payload.display_name = stringValue(command.displayName).trim();
    if (command?.aliases != null) payload.aliases = stringArray(command.aliases);
    if (Object.keys(payload).length === 0) throw speechParameterError("No speaker profile changes were provided.", "body", "Read GET /api/agent/help?operationId=manager.speech.speakers.update for supported changes and GET /api/speech/speakers for the original profile.");
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      `/v1/speaker-profiles/${encodeURIComponent(normalizedId)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload)
      },
      10_000
    )));
    return normalizeSpeakerProfile(raw);
  }

  async deleteSpeakerProfile(speakerId: string, guard?: SpeechAuthorityGuard): Promise<SpeechSpeakerProfileDeleteResult> {
    guard = stickySpeechAuthority(guard);
    guard();
    const normalizedId = this.speakerProfileId(speakerId);
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      `/v1/speaker-profiles/${encodeURIComponent(normalizedId)}`,
      { method: "DELETE" },
      10_000
    )));
    return {
      deleted: normalizeSpeakerProfile(asRecord(raw.deleted)),
      removedBindings: numberValue(raw.removed_bindings ?? raw.removedBindings)
    };
  }

  async bindSpeaker(command: SpeechSpeakerBindingCommand, guard?: SpeechAuthorityGuard): Promise<SpeechSpeakerBinding> {
    guard = stickySpeechAuthority(guard);
    guard();
    const sessionId = stringValue(command?.sessionId).trim();
    const recordId = stringValue(command?.recordId).trim();
    const speakerLabel = stringValue(command?.speakerLabel).trim();
    const speakerId = this.speakerProfileId(command?.speakerId);
    if (!sessionId) throw speechParameterError("Missing speaker session id.", "sessionId", "Read GET /api/speech/records for original session and record IDs; preserve the original session.");
    if (!recordId) throw speechParameterError("Missing speech record id.", "recordId", "Read GET /api/speech/records?sessionId=<URL-encoded-original-sessionId> and select the original record.");
    if (!speakerLabel) throw speechParameterError("Missing diarization speaker label.", "speakerLabel", "Read GET /api/speech/records?sessionId=<URL-encoded-original-sessionId> for the original record and its diarization labels.");
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/speaker-bindings",
      {
        method: "PUT",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          session_id: sessionId,
          record_id: recordId,
          speaker_label: speakerLabel,
          speaker_id: speakerId
        })
      },
      10_000
    )));
    return normalizeSpeakerBinding(raw);
  }

  async identifySpeaker(command: SpeechSpeakerIdentityCommand, guard?: SpeechAuthorityGuard): Promise<SpeechSpeakerIdentityResult> {
    guard = stickySpeechAuthority(guard);
    guard();
    const sessionId = stringValue(command?.sessionId).trim();
    const recordId = stringValue(command?.recordId).trim();
    const speakerLabel = stringValue(command?.speakerLabel).trim();
    const displayName = optionalString(command?.displayName)?.trim() || null;
    const speakerId = command?.speakerId == null ? null : this.speakerProfileId(command.speakerId);
    if (!sessionId) throw speechParameterError("Missing speaker session id.", "sessionId", "Read GET /api/speech/records for original session and record IDs; preserve the original session.");
    if (!recordId) throw speechParameterError("Missing speech record id.", "recordId", "Read GET /api/speech/records?sessionId=<URL-encoded-original-sessionId> and select the original record.");
    if (!speakerLabel) throw speechParameterError("Missing diarization speaker label.", "speakerLabel", "Read GET /api/speech/records?sessionId=<URL-encoded-original-sessionId> for the original record and its diarization labels.");
    if (!speakerId && !displayName) {
      throw speechParameterError("A display name is required when no speaker profile id is provided.", "displayName", "Read GET /api/speech/speakers?sessionId=<URL-encoded-original-sessionId> to select an existing speakerId, or supply a nonempty displayName for the intended new profile.");
    }
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/speaker-identities",
      {
        method: "PUT",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          session_id: sessionId,
          record_id: recordId,
          speaker_label: speakerLabel,
          speaker_id: speakerId,
          display_name: displayName,
          aliases: stringArray(command?.aliases)
        })
      },
      10_000
    )));
    return normalizeSpeakerIdentityResult(raw);
  }

  async unbindSpeaker(sessionId: string, recordId: string, speakerLabel: string, guard?: SpeechAuthorityGuard): Promise<SpeechSpeakerBinding> {
    guard = stickySpeechAuthority(guard);
    guard();
    const normalizedSessionId = stringValue(sessionId).trim();
    const normalizedRecordId = stringValue(recordId).trim();
    const normalizedLabel = stringValue(speakerLabel).trim();
    if (!normalizedSessionId || !normalizedRecordId || !normalizedLabel) {
      throw speechParameterError("Speaker session id, speech record id, and diarization label are required.", "sessionId/recordId/speakerLabel", "Read GET /api/speech/records?sessionId=<URL-encoded-original-sessionId> and GET /api/speech/speakers?sessionId=<URL-encoded-original-sessionId>.");
    }
    const search = new URLSearchParams({
      session_id: normalizedSessionId,
      record_id: normalizedRecordId,
      speaker_label: normalizedLabel
    });
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      `/v1/speaker-bindings?${search.toString()}`,
      { method: "DELETE" },
      10_000
    )));
    return normalizeSpeakerBinding(raw);
  }

  /** Cancel one immutable output scope, including late synthesis. Never use global stop for barge-in. */
  async cancelPlaybackSession(command: { sessionId: string }, guard?: SpeechAuthorityGuard): Promise<SpeechPlaybackStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const sessionId = command?.sessionId;
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 200
        || sessionId !== sessionId.trim() || /[\u0000-\u001f\u007f]/.test(sessionId)) {
      throw new SpeechControlError("A non-empty playback session id of at most 200 characters is required.", 400);
    }
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/playback/cancel-session",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId }) },
      10_000
    )));
    return normalizePlaybackStatus(raw);
  }

  async stopPlayback(guard?: SpeechAuthorityGuard): Promise<SpeechPlaybackStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/playback/stop",
      { method: "POST" },
      10_000
    )));
    return normalizePlaybackStatus(raw);
  }

  async microphoneStatus(guard?: SpeechAuthorityGuard): Promise<SpeechMicrophoneStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(this.dependencies.serviceUrl(), "/v1/microphone/status", {}, 10_000)));
    return normalizeMicrophoneStatus(raw);
  }

  async microphoneDevices(guard?: SpeechAuthorityGuard): Promise<SpeechAudioInput[]> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(this.dependencies.serviceUrl(), "/v1/microphone/devices", {}, 15_000)));
    return rows(raw.data).map(normalizeAudioInput);
  }

  async startMicrophone(command: SpeechMicrophoneStartCommand, guard?: SpeechAuthorityGuard): Promise<SpeechMicrophoneStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/microphone/start",
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify(microphonePayload(command, true))
      },
      30_000
    )));
    return normalizeMicrophoneStatus(raw);
  }

  async updateMicrophoneSettings(command: SpeechMicrophoneSettingsCommand, guard?: SpeechAuthorityGuard): Promise<SpeechMicrophoneStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/microphone/settings",
      {
        method: "PUT",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify(microphonePayload(command))
      },
      30_000
    )));
    const updated = normalizeMicrophoneStatus(raw);
    if (updated.config.streamingEnabled && !updated.running) {
      return this.startMicrophone(microphoneSettingsFromConfig(updated.config), guard);
    }
    return updated;
  }

  async reconcileMicrophone(guard?: SpeechAuthorityGuard): Promise<SpeechMicrophoneStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const current = await awaitSpeechAuthority(guard, () => this.microphoneStatus(guard));
    if (!current.config.streamingEnabled) {
      return current.running ? this.stopMicrophone(guard) : current;
    }
    const settings = microphoneSettingsFromConfig(current.config);
    if (!current.running) return this.startMicrophone(settings, guard);
    if (current.config.autoSubmit !== true || current.config.routeId) {
      return this.updateMicrophoneSettings(settings, guard);
    }
    return current;
  }

  async stopMicrophone(guard?: SpeechAuthorityGuard): Promise<SpeechMicrophoneStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(
      this.dependencies.serviceUrl(),
      "/v1/microphone/stop",
      { method: "POST" },
      15_000
    )));
    return normalizeMicrophoneStatus(raw);
  }

  synthesize(command: SpeechSynthesisCommand, guard?: SpeechAuthorityGuard, signal?: AbortSignal, sharingHeaders?: Record<string, string>): Promise<LocalSpeechResponse> {
    guard = stickySpeechAuthority(guard);
    guard();
    const input = stringValue(command?.input).trim();
    if (!input) throw speechParameterError("Missing TTS input.", "input", "Supply nonempty input; read GET /api/agent/help?operationId=manager.speech.tts for the current request and GET /api/speech/models for model IDs. Preserve the original ?computeDeviceId=<URL-encoded-original-value> query when present; if originally omitted, keep it omitted. Do not switch to the default or local compute target.");
    if (input.length > 10_000) throw speechParameterError("TTS input exceeds 10000 characters.", "input", "Supply input of at most 10000 characters; read GET /api/agent/help?operationId=manager.speech.tts. Do not automatically split or replay speech.");
    return awaitSpeechAuthority(guard, () => this.localSpeech.requestBinary(
      this.dependencies.serviceUrl(),
      "/v1/audio/speech",
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8", ...sharingHeaders },
        signal,
        body: JSON.stringify(synthesisPayload({
          ...command,
          input,
          instructions: command.instructions?.slice(0, 2_000) ?? null,
          sessionId: command.sessionId?.slice(0, 200) ?? null,
          routeId: command.routeId?.slice(0, 200) ?? null
        }))
      },
      undefined,
      guard
    ));
  }

  transcribe(contentType: string, body: Buffer, guard?: SpeechAuthorityGuard, signal?: AbortSignal, sharingHeaders?: Record<string, string>): Promise<LocalSpeechResponse> {
    guard = stickySpeechAuthority(guard);
    guard();
    if (!contentType.toLowerCase().startsWith("multipart/form-data;")) {
      throw new SpeechControlError("ASR requires multipart/form-data.", 415);
    }
    return awaitSpeechAuthority(guard, () => this.localSpeech.requestBinary(this.dependencies.serviceUrl(), "/v1/audio/transcriptions", {
      method: "POST",
      headers: { "content-type": contentType, ...sharingHeaders },
      signal,
      body: new Uint8Array(body)
    }, undefined, guard));
  }

  async acceptMessage(command: SpeechMessageCommand, guard?: SpeechAuthorityGuard): Promise<SpeechMessageResult> {
    guard = stickySpeechAuthority(guard);
    guard();
    const text = stringValue(command?.text).trim();
    if (!text) throw speechParameterError("Missing speech transcript text.", "text", "Supply nonempty text; read GET /api/agent/help?operationId=manager.speech.messages.accept for the current ingress contract.");
    const sessionId = (stringValue(command?.sessionId) || `speech-${Date.now()}`).trim().slice(0, 200);
    const mobileEvidence = await awaitSpeechAuthority(guard, () => this.recordBoundMobileEvidence(command, guard));
    if (command.processingPolicy != null && !["agent", "transcribe"].includes(command.processingPolicy)) {
      throw speechParameterError("Unsupported processing policy.", "processingPolicy", "Use agent or transcribe only when supported by the original frozen speech-runtime evidence; read GET /api/agent/help?operationId=manager.speech.messages.accept.");
    }
    if (command.processingPolicy != null && (!mobileEvidence
      || (command.processingPolicy === "transcribe" && mobileEvidence.processingPolicy !== "transcribe"))) {
      throw new SpeechControlError("Explicit processing policy requires a matching frozen speech-runtime record.", 403);
    }
    let transcribeOnly = mobileEvidence?.processingPolicy === "transcribe";
    if (command.recordId && !mobileEvidence) {
      const recordId = command.recordId;
      try {
        const raw = assertSuccess(await awaitSpeechAuthority(guard, () => this.localSpeech.requestJson(this.dependencies.serviceUrl(),
          `/v1/records/${encodeURIComponent(recordId)}`, {}, 10_000)));
        if (raw.processing_policy === "transcribe") {
          if (raw.text !== text || raw.source_device_id !== command.sourceDeviceId
            || raw.source_stream_id !== command.sourceStreamId || raw.source_device_kind !== command.sourceDeviceKind
            || command.messageAdapterType !== "rabilink") {
            throw new SpeechControlError("Frozen transcribe record source attribution mismatch.", 403);
          }
          transcribeOnly = true;
        }
      } catch (error) {
        guard();
        if (error instanceof SpeechControlError && error.message.includes("attribution mismatch")) throw error;
        if (command.processingPolicy === "transcribe" && !mobileEvidence) throw error;
      }
    }
    const trustedCommand: SpeechMessageCommand = mobileEvidence
      ? {
          ...command,
          source: mobileEvidence.source,
          processingPolicy: mobileEvidence.processingPolicy,
          routeProfileId: mobileEvidence.routeProfileId ?? command.routeProfileId,
          channelType: "rabilink.mobile_audio",
          messageAdapterType: "rabilink",
          sourceDeviceId: mobileEvidence.sourceDeviceId,
          sourceDeviceName: mobileEvidence.sourceDeviceName,
          sourceDeviceKind: mobileEvidence.sourceDeviceKind,
          sourceStreamId: mobileEvidence.sourceStreamId,
          provider: mobileEvidence.provider,
          model: mobileEvidence.model,
          language: mobileEvidence.language,
          duration: mobileEvidence.duration,
          segments: mobileEvidence.segments,
          sourceDeviceTrust: "speech_runtime_record_binding"
        }
      : { ...command, sourceDeviceTrust: undefined };
    const fallbackId = this.createMessageId();
    guard();
    const ingress = this.dependencies.speechIngressStore
      ? this.dependencies.speechIngressStore.append({ ...trustedCommand, processingPolicy: transcribeOnly ? "transcribe" : trustedCommand.processingPolicy, text, sessionId }, fallbackId)
      : {
          record: normalizeSpeechIngressRecord({ ...trustedCommand, text, sessionId }, fallbackId),
          appended: true
        };
    const record = ingress.record;
    if (transcribeOnly || record.processingPolicy === "transcribe") {
      return { routeId: null, messageId: record.id, sessionId: record.sessionId,
        status: "recorded", reason: "transcribe_only", deliveries: [] };
    }
    const requestedRouteId = command?.routeId == null ? "" : sanitizeRoleId(command.routeId);
    if (command?.routeId != null && !requestedRouteId) {
      throw new SpeechControlError("Invalid speech Route id.", 400);
    }
    if (requestedRouteId) {
      const route = this.dependencies.route(requestedRouteId);
      if (!route) throw new SpeechControlError("The selected speech Route does not exist.", 400);
      if (!this.routeAcceptsRecord(route, record)) {
        throw new SpeechControlError(`The selected Route has no enabled ${record.messageAdapterType} message endpoint.`, 400);
      }
      const delivery = await awaitSpeechAuthority(guard, () => this.deliverToRoute(route.id, record, guard));
      return { ...delivery, sessionId: record.sessionId, deliveries: [delivery] };
    }

    const routes = this.enabledRoutesForRecord(record);
    if (routes.length === 0) {
      return {
        routeId: null,
        messageId: record.id,
        sessionId: record.sessionId,
        status: "recorded",
        reason: record.messageAdapterType === "rabilink" ? "no_enabled_rabilink_routes" : "no_enabled_speech_routes",
        detail: `The host speech ingress record was stored; no ${record.messageAdapterType} message endpoint is currently subscribed.`,
        deliveries: []
      };
    }

    const deliveries = await awaitSpeechAuthority(guard, () => Promise.all(routes.map(async route => {
      try {
        return await awaitSpeechAuthority(guard, () => this.deliverToRoute(route.id, record, guard));
      } catch (error) {
        guard();
        return {
          routeId: route.id,
          messageId: "",
          status: "failed" as const,
          detail: error instanceof Error ? error.message : String(error)
        };
      }
    })));
    const delivered = deliveries.filter(item => item.status === "delivered").length;
    const recorded = deliveries.filter(item => item.status === "recorded").length;
    const failed = deliveries.length - delivered - recorded;
    if (delivered === 0 && recorded === 0) {
      throw new SpeechControlError(`Speech broadcast failed for all ${failed} subscribed Routes.`, 502);
    }
    return {
      routeId: null,
      messageId: record.id,
      sessionId: record.sessionId,
      status: delivered > 0 ? "delivered" : "recorded",
      reason: failed > 0 ? "broadcast_partial_failure" : "broadcast_complete",
      detail: `Broadcast result: ${delivered} delivered, ${recorded} recorded, ${failed} failed.`,
      deliveries
    };
  }

  private routeAcceptsRecord(route: ManagerSpeechRoute, record: SpeechIngressRecord): boolean {
    if (record.processingPolicy === "transcribe") return false;
    const endpointEnabled = record.messageAdapterType === "rabilink" ? route.rabiLinkEnabled === true : route.speechEnabled;
    if (!endpointEnabled) return false;
    return !record.routeProfileId || route.routeProfileIds?.includes(record.routeProfileId) === true;
  }

  private enabledRoutesForRecord(record: SpeechIngressRecord): ManagerSpeechRoute[] {
    const unique = new Map<string, ManagerSpeechRoute>();
    for (const route of this.dependencies.routes()) {
      if (route.id && this.routeAcceptsRecord(route, record)) unique.set(route.id, route);
    }
    return [...unique.values()];
  }

  private async deliverToRoute(routeId: string, record: SpeechIngressRecord, guard?: SpeechAuthorityGuard): Promise<SpeechRouteDeliveryResult> {
    guard = stickySpeechAuthority(guard);
    guard();
    const receipt = this.dependencies.speechIngressStore?.readDeliveryReceipt?.(record.id, routeId);
    if (receipt) return {
      routeId,
      messageId: record.id,
      status: receipt.status,
      reason: receipt.reason,
      detail: receipt.detail
    };
    const flightKey = `${record.messageAdapterType}:${record.id}:${routeId}`;
    const existingFlight = this.deliveryFlights.get(flightKey);
    if (existingFlight) return awaitSpeechAuthority(guard, () => existingFlight);
    const flight = this.deliverToRouteOnce(routeId, record, guard).finally(() => {
      if (this.deliveryFlights.get(flightKey) === flight) this.deliveryFlights.delete(flightKey);
    });
    this.deliveryFlights.set(flightKey, flight);
    return flight;
  }

  private async deliverToRouteOnce(routeId: string, record: SpeechIngressRecord, guard?: SpeechAuthorityGuard): Promise<SpeechRouteDeliveryResult> {
    guard = stickySpeechAuthority(guard);
    guard();
    const messageId = record.id;
    try {
      const outcome = await awaitSpeechAuthority(guard, () => this.dependencies.deliverTranscript({ routeId, record }));
      if (outcome.status === "failed") {
        throw new SpeechControlError(outcome.detail || outcome.reason || "Speech delivery failed.", 502);
      }
      const endpointLabel = record.messageAdapterType === "rabilink" ? "rabilink ASR message" : "speech message";
      guard();
      this.dependencies.appendRouteLog(routeId, `${endpointLabel} ${outcome.status}: ${messageId}${outcome.reason ? `; ${outcome.reason}` : ""}`);
      const result = { routeId, messageId, ...outcome };
      if (outcome.status === "delivered" || outcome.status === "recorded") {
        guard();
        this.dependencies.speechIngressStore?.appendDeliveryReceipt?.({
          schemaVersion: 1,
          recordId: record.id,
          routeId,
          messageAdapterType: record.messageAdapterType,
          status: outcome.status,
          reason: outcome.reason,
          detail: outcome.detail,
          completedAt: new Date().toISOString()
        });
      }
      return result;
    } catch (error) {
      guard();
      const message = error instanceof Error ? error.message : String(error);
      this.dependencies.appendRouteLog(routeId, `speech message failed: ${messageId}; ${message}`);
      throw error;
    }
  }

  private speakerProfileId(value: unknown): string {
    const normalized = stringValue(value).trim();
    if (!/^speaker-[a-f0-9]{32}$/i.test(normalized)) {
      throw speechParameterError("Invalid speaker profile id.", "speakerId", "Read GET /api/speech/speakers?sessionId=<URL-encoded-original-sessionId> and use a returned complete speaker profile ID.");
    }
    return normalized;
  }
}

export function speechControlErrorStatus(error: unknown, fallback = 502): number {
  return error instanceof SpeechControlError ? error.status : fallback;
}

export function speechControlErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
