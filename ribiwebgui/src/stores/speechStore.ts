import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { managerEventSource } from "../managerApi";
import { previewAccessDenied } from "../readPreviewCache";
import type {
  SpeechAudioInput,
  SpeechAudioStreamSelectionCommand,
  SpeechAudioStreamStatus,
  SpeechMessageCommand,
  SpeechMessageResult,
  SpeechMicrophoneStartCommand,
  SpeechMicrophoneSettingsCommand,
  SpeechMicrophoneStatus,
  SpeechModel,
  SpeechPersona,
  SpeechPlaybackStatus,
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
  SpeechSynthesisCommand
} from "@shared/speechControlContract";
import {
  speechControlClient,
  type SpeechRecordsQuery,
  type SpeechSynthesisResult,
  type SpeechTranscriptionResult
} from "../../../src/plugins/io.rabiroute.manager.speech/web/speech/speechControlClient";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useSpeechStore = defineStore("speech-control", () => {
  const status = ref<SpeechRuntimeStatus | null>(null);
  const models = ref<SpeechModel[]>([]);
  const personas = ref<SpeechPersona[]>([]);
  const records = ref<SpeechRecord[]>([]);
  const speakerRegistry = ref<SpeechSpeakerRegistry | null>(null);
  const playback = ref<SpeechPlaybackStatus | null>(null);
  const microphone = ref<SpeechMicrophoneStatus | null>(null);
  const audioInputs = ref<SpeechAudioInput[]>([]);
  const audioStream = ref<SpeechAudioStreamStatus | null>(null);
  const recordsVersion = ref(0);
  const loading = ref(false);
  const recordsLoading = ref(false);
  const speakersLoading = ref(false);
  const error = ref("");
  const listening = computed(() => microphone.value?.running === true);
  const playbackBusy = computed(() => Boolean(playback.value?.current));

  let serverEpoch = 0;
  let statusRequest = 0;
  let foregroundStatusRequest = 0;
  let subscribers = 0;
  let eventSource: EventSource | null = null;
  let audioObservers = 0;
  let fullObservers = 0;

  function rememberError(cause: unknown): void {
    error.value = messageOf(cause);
  }

  async function refreshStatus(silent = false): Promise<boolean> {
    const request = ++statusRequest;
    if (!silent) {
      foregroundStatusRequest = request;
      loading.value = true;
    }
    const epoch = serverEpoch;
    try {
      const value = await speechControlClient.status();
      if (epoch !== serverEpoch || request !== statusRequest) return false;
      status.value = value;
      error.value = "";
      if (status.value.state === "online" && subscribers > 0) startEvents();
      if (status.value.state !== "online") stopEvents();
      return true;
    } catch (cause) {
      if (epoch !== serverEpoch || request !== statusRequest) return false;
      if (previewAccessDenied((cause as { status?: number } | null)?.status)) {
        serverEpoch++;
        recordsLoading.value = speakersLoading.value = false;
        personas.value = [];
        stopEvents();
        status.value = null;
        clearRuntimeDetails();
      }
      throw cause;
    } finally {
      if (!silent && request === foregroundStatusRequest) loading.value = false;
    }
  }

  async function changeServer(): Promise<void> {
    serverEpoch++; recordsLoading.value = false; speakersLoading.value = false; stopEvents(); status.value = null; models.value = []; records.value = []; speakerRegistry.value = null;
    await Promise.all([refreshStatus(), refreshModels()]);
  }
  async function refreshModels(): Promise<void> {
    const epoch = serverEpoch;
    const value = (await speechControlClient.models()).models;
    if (epoch === serverEpoch) models.value = value;
  }

  async function refreshPersonas(): Promise<void> {
    const epoch = serverEpoch;
    const value = (await speechControlClient.personas()).personas;
    if (epoch === serverEpoch) personas.value = value;
  }

  async function refreshRecords(query: SpeechRecordsQuery = {}): Promise<void> {
    recordsLoading.value = true;
    const epoch = serverEpoch;
    try {
      const value = (await speechControlClient.records(query)).records;
      if (epoch === serverEpoch) records.value = value;
    } finally {
      if (epoch === serverEpoch) recordsLoading.value = false;
    }
  }

  async function refreshSpeakers(sessionId?: string): Promise<void> {
    speakersLoading.value = true;
    const epoch = serverEpoch;
    try {
      const value = await speechControlClient.speakers(sessionId);
      if (epoch === serverEpoch) speakerRegistry.value = value;
    } finally {
      if (epoch === serverEpoch) speakersLoading.value = false;
    }
  }

  async function createSpeaker(command: SpeechSpeakerProfileCreateCommand): Promise<SpeechSpeakerProfile> {
    const created = await speechControlClient.createSpeaker(command);
    await refreshSpeakers();
    return created;
  }

  async function updateSpeaker(
    speakerId: string,
    command: SpeechSpeakerProfileUpdateCommand
  ): Promise<SpeechSpeakerProfile> {
    const updated = await speechControlClient.updateSpeaker(speakerId, command);
    await refreshSpeakers();
    return updated;
  }

  async function deleteSpeaker(speakerId: string): Promise<SpeechSpeakerProfileDeleteResult> {
    const deleted = await speechControlClient.deleteSpeaker(speakerId);
    await refreshSpeakers();
    return deleted;
  }

  async function bindSpeaker(command: SpeechSpeakerBindingCommand): Promise<SpeechSpeakerBinding> {
    const binding = await speechControlClient.bindSpeaker(command);
    await refreshSpeakers();
    return binding;
  }

  async function unbindSpeaker(sessionId: string, recordId: string, speakerLabel: string): Promise<SpeechSpeakerBinding> {
    const binding = await speechControlClient.unbindSpeaker(sessionId, recordId, speakerLabel);
    await refreshSpeakers();
    return binding;
  }

  async function refreshAudioInputs(): Promise<void> {
    const epoch = serverEpoch;
    const value = (await speechControlClient.microphoneDevices()).devices;
    if (epoch === serverEpoch) audioInputs.value = value;
  }

  // Host I/O remains local when a different recognition server is selected.
  // Coalesce only live reads. A confirmed control response supersedes an older read.
  function hostSnapshot<T>(target: { value: T | null }, read: () => Promise<T>) {
    const failure = ref("");
    let flight: Promise<void> | undefined;
    let revision = 0;
    function replace(value: T | null) {
      flight = undefined;
      failure.value = "";
      target.value = value;
    }
    function clear() {
      revision++;
      replace(null);
    }
    async function update(action: () => Promise<T>, confirmed?: () => Promise<void>) {
      const current = ++revision;
      let result: T;
      try { result = await action(); }
      catch (cause) {
        if (current === revision && previewAccessDenied((cause as { status?: number } | null)?.status)) clear();
        throw cause;
      }
      // Keep the caller's receipt even if access changed while the host was writing.
      if (current === revision) {
        replace(result);
        await confirmed?.();
      }
      return result;
    }
    function refresh(): Promise<void> {
      if (flight) return flight;
      const current = read().then(value => {
        if (flight === current) replace(value);
      }, cause => {
        if (flight !== current) return;
        flight = undefined;
        if (previewAccessDenied(cause?.status)) clear();
        failure.value = messageOf(cause);
        throw cause;
      });
      flight = current;
      return current;
    }
    return { failure, clear, refresh, update };
  }

  const capture = hostSnapshot(microphone, () => speechControlClient.microphoneStatus());
  const output = hostSnapshot(playback, () => speechControlClient.playbackStatus());
  const stream = hostSnapshot(audioStream, async () => (await speechControlClient.audioStreams()).audioStream);
  const refreshMicrophone = capture.refresh;
  const refreshPlayback = output.refresh;
  const refreshAudioStreams = stream.refresh;
  const microphoneReadError = capture.failure;
  const audioReadError = computed(() => stream.failure.value || output.failure.value);

  async function selectAudioStream(command: SpeechAudioStreamSelectionCommand): Promise<SpeechAudioStreamStatus> {
    return stream.update(() => speechControlClient.selectAudioStream(command), refreshMicrophone);
  }

  async function audioStreamToken(): Promise<string> {
    return (await speechControlClient.audioStreamToken()).token;
  }

  async function updateMicrophoneSettings(command: SpeechMicrophoneSettingsCommand): Promise<SpeechMicrophoneStatus> {
    return capture.update(() => speechControlClient.updateMicrophoneSettings(command));
  }

  async function reconcileMicrophone(): Promise<SpeechMicrophoneStatus> {
    return capture.update(() => speechControlClient.reconcileMicrophone());
  }

  async function refreshAll(): Promise<void> {
    if (!await refreshStatus()) return;
    if (status.value?.state !== "online") {
      clearRuntimeDetails();
      return;
    }
    await Promise.all([
      refreshModels(),
      refreshPersonas(),
      refreshAudioInputs(),
      refreshAudioStreams(),
      refreshMicrophone(),
      refreshPlayback()
    ]);
  }

  function clearRuntimeDetails(): void {
    models.value = [];
    records.value = [];
    speakerRegistry.value = null;
    output.clear();
    capture.clear();
    audioInputs.value = [];
    stream.clear();
  }

  async function startRuntime(): Promise<SpeechRuntimeControlResult> {
    const epoch = serverEpoch;
    const result = await speechControlClient.startRuntime();
    if (epoch !== serverEpoch) return result;
    statusRequest++;
    status.value = result.status;
    error.value = "";
    await refreshAll();
    return result;
  }

  async function stopRuntime(): Promise<SpeechRuntimeControlResult> {
    const epoch = serverEpoch;
    stopEvents();
    error.value = "";
    try {
      const result = await speechControlClient.stopRuntime();
      if (epoch !== serverEpoch) return result;
      statusRequest++;
      status.value = result.status;
      stopEvents();
      clearRuntimeDetails();
      return result;
    } catch (cause) {
      if (status.value?.state === "online" && subscribers > 0) startEvents();
      throw cause;
    }
  }

  function startEvents(): void {
    if (eventSource) return;
    const source = managerEventSource("/api/speech/events");
    eventSource = source;
    let readyReceived = false;
    const listen = (type: string, receive: (event: Event) => void) => {
      source.addEventListener(type, event => {
        if (source === eventSource) receive(event);
      });
    };
    listen("ready", () => {
      error.value = "";
      if (!readyReceived) {
        readyReceived = true;
        return;
      }
      recordsVersion.value += 1;
      void refreshStatus(true).catch(rememberError);
      if (audioObservers) void Promise.allSettled([refreshAudioStreams(), refreshMicrophone(), refreshPlayback()]);
    });
    listen("microphone_level", (raw) => {
      if (!audioObservers || !microphone.value) return;
      try {
        const data = JSON.parse((raw as MessageEvent).data || "{}");
        microphone.value = {
          ...microphone.value,
          level: Number(data.level) || 0,
          noiseFloor: Number(data.noise_floor) || 0,
          dynamicThreshold: Number(data.dynamic_threshold) || 0,
          state: String(data.state || microphone.value.state),
          utteranceActive: data.utterance_active === true,
          levelHistory: [...microphone.value.levelHistory.slice(-119), Number(data.level) || 0]
        };
      } catch {
        // A malformed telemetry event is ignored; the next state event refreshes the snapshot.
      }
    });
    listen("microphone_event", () => {
      if (!audioObservers) return;
      void refreshStatus(true).catch(rememberError);
      void Promise.allSettled([refreshMicrophone()]);
    });
    listen("playback_changed", () => {
      if (audioObservers) void Promise.allSettled([refreshPlayback()]);
    });
    listen("audio_stream_changed", () => {
      if (audioObservers) void Promise.allSettled([refreshAudioStreams(), refreshMicrophone()]);
    });
    listen("records_changed", () => {
      recordsVersion.value += 1;
    });
    // EventSource reconnects on the same object. Its next ready follows a gap.
    listen("error", () => { readyReceived = true; });
  }

  function stopEvents(): void {
    const previous = eventSource;
    eventSource = null;
    previous?.close();
  }

  function subscribe(scope: "records" | "diagnostics" | "all"): () => void {
    subscribers++;
    if (scope !== "records") audioObservers++;
    if (scope === "all") fullObservers++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (scope !== "records") audioObservers--;
      if (scope === "all") fullObservers--;
      if (--subscribers === 0) stopEvents();
    };
  }

  function acquireStatus(scope: "records" | "diagnostics"): () => void {
    const first = !subscribers || (!eventSource && !loading.value);
    const release = subscribe(scope);
    if (first) void refreshStatus().catch(rememberError);
    return release;
  }

  // Older independently installed pages still use the full initial snapshot.
  async function acquire(onSubscribed?: (release: () => void) => void): Promise<() => void> {
    const firstFull = !fullObservers;
    const release = subscribe("all");
    onSubscribed?.(release);
    if (firstFull) await refreshAll().catch(rememberError);
    return release;
  }

  async function startMicrophone(command: SpeechMicrophoneStartCommand): Promise<SpeechMicrophoneStatus> {
    return capture.update(() => speechControlClient.startMicrophone(command));
  }

  async function stopMicrophone(): Promise<SpeechMicrophoneStatus> {
    return capture.update(() => speechControlClient.stopMicrophone());
  }

  async function stopPlayback(): Promise<SpeechPlaybackStatus> {
    return output.update(() => speechControlClient.stopPlayback());
  }

  async function setPlaybackVolume(volume: number): Promise<SpeechPlaybackStatus> {
    return output.update(() => speechControlClient.setPlaybackVolume({ volume }));
  }

  function submitTranscript(command: SpeechMessageCommand): Promise<SpeechMessageResult> {
    return speechControlClient.submitTranscript(command);
  }

  async function synthesize(command: SpeechSynthesisCommand): Promise<SpeechSynthesisResult> {
    const result = await speechControlClient.synthesize(command);
    if (command.play) await refreshPlayback();
    return result;
  }

  async function transcribe(
    blob: Blob,
    name: string,
    model: string,
    language?: string,
    sessionId?: string,
    routeId?: string
  ): Promise<SpeechTranscriptionResult> {
    const result = await speechControlClient.transcribe(blob, name, model, language, sessionId, routeId);
    return result;
  }

  return {
    status,
    models,
    personas,
    records,
    speakerRegistry,
    playback,
    microphone,
    audioInputs,
    audioStream,
    recordsVersion,
    loading,
    recordsLoading,
    speakersLoading,
    error,
    listening,
    playbackBusy,
    acquire,
    acquireStatus,
    audioReadError,
    microphoneReadError,
    refreshStatus,
    changeServer,
    startRuntime,
    stopRuntime,
    refreshModels,
    refreshPersonas,
    refreshRecords,
    refreshSpeakers,
    refreshAudioInputs,
    refreshAudioStreams,
    selectAudioStream,
    audioStreamToken,
    updateMicrophoneSettings,
    reconcileMicrophone,
    refreshMicrophone,
    refreshPlayback,
    startMicrophone,
    stopMicrophone,
    stopPlayback,
    setPlaybackVolume,
    submitTranscript,
    createSpeaker,
    updateSpeaker,
    deleteSpeaker,
    bindSpeaker,
    unbindSpeaker,
    synthesize,
    transcribe
  };
});
