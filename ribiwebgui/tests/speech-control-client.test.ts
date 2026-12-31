import assert from "node:assert/strict";
import test from "node:test";
import { createSpeechControlClient, SpeechControlRequestError, speechControlClient } from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechControlClient";

test("initial speech reads time out independently and leave caller signals and writes alone", async t => {
  const deadlines: AbortController[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.ok(ms > 0);
    const deadline = new AbortController();
    deadlines.push(deadline);
    return deadline.signal;
  });
  const calls: Array<{ path: string; signal?: AbortSignal | null }> = [];
  const client = createSpeechControlClient(async (path, init) => {
    const signal = init?.signal;
    calls.push({ path: String(path), signal });
    if (calls.length === 1 && signal) {
      return new Promise<Response>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    return Response.json({ code: 0, data: { state: "online" } });
  });
  const stalled = client.status();
  assert.equal(deadlines.length, 1);
  assert.equal(calls[0].signal, deadlines[0].signal);
  deadlines[0].abort(new DOMException("stalled read", "TimeoutError"));
  await assert.rejects(stalled, { name: "TimeoutError" });
  assert.equal((await client.status()).state, "online");
  await Promise.all([client.models(), client.personas(), client.microphoneDevices(),
    client.audioStreams(), client.microphoneStatus(), client.playbackStatus()]);
  assert.equal(deadlines.length, 8);
  calls.forEach((call, i) => assert.equal(call.signal, deadlines[i].signal, call.path));
  assert.ok(deadlines.slice(1).every(controller => !controller.signal.aborted));
  const caller = new AbortController();
  await client.microphoneStatus(caller.signal);
  await client.setPlaybackVolume({ volume: 36 });
  assert.equal(calls.at(-2)?.signal, caller.signal);
  assert.equal(calls.at(-1)?.signal, undefined);
  assert.equal(deadlines.length, 8);
});

test("audio history lanes retain the original cursor, source and cancellation signal", async () => {
  const calls: Array<{ path: string; signal?: AbortSignal | null }> = [];
  const request = new AbortController();
  const client = createSpeechControlClient(async (path, init) => {
    calls.push({ path: String(path), signal: init?.signal });
    return new Response("fixture authorization expired", { status: 403 });
  });
  for (const result of [
    client.audioStreamEvents({ limit: 200, clientId: "stored-device", beforeSequence: 17, signal: request.signal }),
    client.speechMessages({ messageAdapterType: "rabilink", before: 42, signal: request.signal }),
    client.records({ kind: "asr", sourceDeviceId: "stable-id", signal: request.signal })
  ]) await assert.rejects(result, { name: "SpeechControlRequestError", status: 403 });
  assert.deepEqual(calls.map(call => call.path), [
    "/api/speech/audio-streams/events?limit=200&clientId=stored-device&beforeSequence=17",
    "/api/speech/messages?messageAdapterType=rabilink&before=42",
    "/api/speech/records?kind=asr&sourceDeviceId=stable-id"
  ]);
  assert.ok(calls.every(call => call.signal === request.signal));
});

test("candidate model catalogs target the requested machine without writing the speech selection", async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const client = createSpeechControlClient(async (path, init) => {
    calls.push({ path: String(path), init });
    return Response.json({ code: 0, data: { models: [] } });
  });
  const { signal } = new AbortController();
  await client.models({ computeDeviceId: "compute A", signal });
  await client.models({ computeDeviceId: "" });
  await client.models();
  assert.deepEqual(calls.map(call => call.path), [
    "/api/speech/models?computeDeviceId=compute%20A",
    "/api/speech/models?computeDeviceId=",
    "/api/speech/models"
  ]);
  assert.equal(calls[0].init?.signal, signal);
  assert.ok(calls.every(call => !call.init?.method || call.init.method === "GET"));
});

test("manual ASR requests words and returns separate provider observations", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input, init) => {
    const form = init?.body as FormData;
    assert.equal(form.get("response_format"), "verbose_json");
    assert.equal(form.get("timestamp_granularities"), "word");
    return new Response(JSON.stringify({ text: "你好", emotion: "NEUTRAL", emotion_labels: ["NEUTRAL"],
      audio_events: ["Speech"], raw_tags: ["<|zh|>", "<|NEUTRAL|>"], confidence: 0.97,
      segments: [{ id: 0, start: 0.1, end: 0.8, text: "你好", words: [{ text: "你", start: 0.1, end: 0.4 }] }] }),
    { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await speechControlClient.transcribe(new Blob(["fixture"]), "fixture.wav", "fixture/local");
    assert.equal(result.text, "你好");
    assert.deepEqual(result.emotionLabels, ["NEUTRAL"]);
    assert.deepEqual(result.audioEvents, ["Speech"]);
    assert.deepEqual(result.rawTags, ["<|zh|>", "<|NEUTRAL|>"]);
    assert.equal(result.confidence, 0.97);
    assert.equal(result.segments?.[0]?.words?.[0]?.word, "你");
    assert.equal(result.segments?.[0]?.words?.[0]?.probability, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("preserves runtime failure reason and recovery action from Manager", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    code: -1,
    message: "RabiSpeech 启动超时。",
    detail: "健康检查在 5 秒内没有响应。",
    resolution: "关闭语音服务后重新启动；仍失败时查看启动日志。"
  }), {
    status: 502,
    headers: { "content-type": "application/json" }
  })) as typeof fetch;

  try {
    await assert.rejects(
      () => speechControlClient.startRuntime(),
      (error: unknown) => {
        assert.ok(error instanceof SpeechControlRequestError);
        assert.equal(error.message, "RabiSpeech 启动超时。");
        assert.match(error.detail, /5 秒/);
        assert.match(error.resolution, /启动日志/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("maps speaker identity and persistent record commands to Manager endpoints", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    requests.push({ url, init });
    const data = url.startsWith("/api/speech/records")
      ? { records: [] }
      : url === "/api/speech/speakers?sessionId=session-a"
        ? {
            profiles: [],
            bindings: [],
            capability: {
              scope: "loopback-only",
              mode: "manual_session_label_binding",
              manualBinding: true,
              bindingScope: "session_speaker_label",
              aliasesAreMetadataOnly: true,
              diarizationLabelsAreBiometricIdentity: false,
              storesRawEnrollmentAudio: false,
              voiceprint: { supported: false, experimental: false }
            }
          }
        : url === "/api/speech/speakers" && init.method === "POST"
          ? { id: "speaker-00000000000000000000000000000000", displayName: "Alice", aliases: [], createdAt: 1, updatedAt: 1 }
          : url.startsWith("/api/speech/speakers/speaker-") && init.method === "PATCH"
            ? { id: "speaker-00000000000000000000000000000000", displayName: "Alice Renamed", aliases: ["A"], createdAt: 1, updatedAt: 2 }
            : url.startsWith("/api/speech/speakers/speaker-") && init.method === "DELETE"
              ? { deleted: { id: "speaker-00000000000000000000000000000000", displayName: "Alice Renamed", aliases: ["A"], createdAt: 1, updatedAt: 2 }, removedBindings: 1 }
          : url === "/api/speech/speaker-bindings" && init.method === "PUT"
                ? { sessionId: "session-a", recordId: "speech-a", speakerLabel: "Speaker 1", speakerId: "speaker-00000000000000000000000000000000", speakerName: "Alice", decision: "manual_record_binding", createdAt: 1, updatedAt: 1 }
                : { sessionId: "session-a", recordId: "speech-a", speakerLabel: "Speaker 1", speakerId: "speaker-00000000000000000000000000000000", speakerName: "Alice", decision: "manual_record_binding", createdAt: 1, updatedAt: 1 };
    return new Response(JSON.stringify({ code: 0, data }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;

  try {
    await speechControlClient.records({ limit: 100, sessionId: "session-a", routeId: "voice-route" });
    await speechControlClient.speakers("session-a");
    await speechControlClient.createSpeaker({ displayName: "Alice", aliases: ["A"] });
    await speechControlClient.updateSpeaker("speaker-00000000000000000000000000000000", {
      displayName: "Alice Renamed",
      aliases: ["A"]
    });
    await speechControlClient.deleteSpeaker("speaker-00000000000000000000000000000000");
    await speechControlClient.bindSpeaker({
      sessionId: "session-a",
      recordId: "speech-a",
      speakerLabel: "Speaker 1",
      speakerId: "speaker-00000000000000000000000000000000"
    });
    await speechControlClient.unbindSpeaker("session-a", "speech-a", "Speaker 1");
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests[0].url, "/api/speech/records?limit=100&sessionId=session-a&routeId=voice-route");
  assert.equal(requests[1].url, "/api/speech/speakers?sessionId=session-a");
  assert.equal(requests[2].url, "/api/speech/speakers");
  assert.equal(requests[2].init.method, "POST");
  assert.deepEqual(JSON.parse(String(requests[2].init.body)), { displayName: "Alice", aliases: ["A"] });
  assert.equal(requests[3].url, "/api/speech/speakers/speaker-00000000000000000000000000000000");
  assert.equal(requests[3].init.method, "PATCH");
  assert.equal(requests[4].url, "/api/speech/speakers/speaker-00000000000000000000000000000000");
  assert.equal(requests[4].init.method, "DELETE");
  assert.equal(requests[5].url, "/api/speech/speaker-bindings");
  assert.equal(requests[5].init.method, "PUT");
  assert.equal(
    requests[6].url,
    "/api/speech/speaker-bindings?sessionId=session-a&recordId=speech-a&speakerLabel=Speaker+1"
  );
  assert.equal(requests[6].init.method, "DELETE");
});

test("updates the host playback volume through the Manager control plane", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    requests.push({ url: String(input), init });
    return new Response(JSON.stringify({
      code: 0,
      data: { mode: "host_fifo", volume: 36, current: null, queued: 0, jobs: [] }
    }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;

  try {
    const status = await speechControlClient.setPlaybackVolume({ volume: 36 });
    assert.equal(status.volume, 36);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests[0]?.url, "/api/speech/playback/volume");
  assert.equal(requests[0]?.init.method, "PUT");
  assert.deepEqual(JSON.parse(String(requests[0]?.init.body)), { volume: 36 });
});

test("updates and reconciles the host microphone without a Route selector", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    requests.push({ url: String(input), init });
    return new Response(JSON.stringify({
      code: 0,
      data: {
        running: true,
        state: "listening",
        config: {
          enabled: true,
          autoSubmit: true,
          routeId: null,
          sessionId: "rabispeech-microphone"
        },
        stats: {},
        history: [],
        events: []
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  try {
    await speechControlClient.updateMicrophoneSettings({
      device: null,
      sampleRate: 16_000,
      chunkMs: 100,
      preRollMs: 1_500,
      recordThreshold: 0.01,
      transcribeThreshold: 0.015,
      adaptiveThreshold: true,
      adaptiveMultiplier: 2.5,
      adaptiveMargin: 0.004,
      silenceMs: 500,
      minUtteranceMs: 1_000,
      maxUtteranceMs: 60_000,
      inputGain: 1,
      asrModel: "faster-whisper/small",
      language: "zh",
      prompt: null,
      suppressDuringPlayback: true,
      streamingEnabled: false
    });
    await speechControlClient.reconcileMicrophone();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests[0]?.url, "/api/speech/microphone/settings");
  assert.equal(requests[0]?.init.method, "PUT");
  const body = JSON.parse(String(requests[0]?.init.body));
  assert.equal(body.asrModel, "faster-whisper/small");
  assert.equal(body.streamingEnabled, false);
  assert.equal("routeId" in body, false);
  assert.equal("sessionId" in body, false);
  assert.equal(requests[1]?.url, "/api/speech/microphone/reconcile");
  assert.equal(requests[1]?.init.method, "POST");
});
