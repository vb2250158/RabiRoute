import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";
import { deferred } from "./deferred";
import { previewAccessDenied } from "../src/readPreviewCache";
import { readRequiredPair, readWithinDeadline } from "../src/readWithinDeadline";
import * as voiceConfirmation from "../../src/plugins/io.rabiroute.manager.persona/web/persona/personaVoiceConfirmation";
import { SpeechControlRequestError } from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechControlClient";

const pageSource = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.speech/web/pages/SpeechServicePage.vue", import.meta.url),
  "utf8"
);

test("speech diagnostics starts local reads immediately and reuses the older full acquisition when installed", () => {
  const mountedBlock = pageSource.match(/onMounted\(async \(\) => \{([\s\S]*?)\n\}\);/)?.[1] || "";
  assert.match(mountedBlock, /speech\.acquireStatus\("diagnostics"\);\s+await refreshHostDiagnostics\(\);/);
  assert.match(mountedBlock, /await speech\.acquire\(unsubscribe => \{ releaseSpeech = unsubscribe; \}\)/);
  assert.match(mountedBlock, /if \(!audioStream\.value\) await refreshHostDiagnostics\(\)/);
  const refresh = pageSource.match(/async function refreshHostDiagnostics[\s\S]*?\n\}/)?.[0] || "";
  assert.match(refresh, /speech\.refreshAudioStreams\(\), speech\.refreshPlayback\(\), speech\.refreshMicrophone\(\)/);
  assert.doesNotMatch(pageSource, /speech\.(startRuntime|stopRuntime|startMicrophone)\(/);
});

test("collapsed device history is not fetched or mounted until the user expands it", () => {
  assert.match(pageSource, /if \(audioLogExpanded\.value\) void loadAudioHistory\(\)/);
  assert.match(pageSource, /v-if="audioLogExpanded"/);
  assert.doesNotMatch(pageSource, /v-show="audioLogExpanded"/);

  assert.match(pageSource, /watch\(audioHistoryScope, scope => \{[\s\S]*?else if \(audioLogExpanded\.value\) void loadAudioHistory\(\);/);
});

test("audio history replaces the selected device, isolates earlier pages, and coalesces record events", async () => {
  const compiled = transformSync(compileScript(parse(pageSource).descriptor, { id: "speech-history" }).content, { loader: "ts", format: "cjs" }).code;
  const output = { exports: {} as any };
  const event = (device: string, sequence: number) => ({ id: `${device}:${sequence}`, sourceDeviceId: device, sequence, time: sequence,
    direction: "inbound", bytes: 1, totalBytes: 1, message: "private-fixture", kind: "pcm" });
  const stream = (scope: string) => ({ selectedClientId: scope, clients: [{ id: scope, sourceDeviceId: scope }], events: [] });
  const speech = { status: vue.ref(), microphone: vue.ref(), playback: vue.ref(), audioStream: vue.ref(stream("alpha")),
    recordsVersion: vue.ref(0), loading: vue.ref(false) };
  const eventReads: Array<{ query: any; resolve(value: { events: unknown[] }): void }> = [];
  const transcriptReads: Array<{ query: any; resolve(value: unknown): void }> = [];
  const retainedReads: unknown[] = [];
  const previews = new Map<string, unknown>();
  const document = { hidden: false };
  const noTranscripts = { records: [], deliveriesByRecordId: {} };
  vm.runInNewContext(compiled, {
    module: output, exports: output.exports, AbortSignal, AbortController, Map, document,
    window: { localStorage: { getItem: () => "true" } },
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted() {}, onBeforeUnmount() {} };
      if (name === "pinia") return { storeToRefs: (store: unknown) => store };
      if (name.endsWith("/stores/speechStore")) return { useSpeechStore: () => speech };
      if (name.endsWith("/stores/gatewayStore")) return { useGatewayStore: () => ({ meta: {}, gateways: [] }) };
      if (name.endsWith("/timeoutSettingsClient")) return { getTimeoutMs: () => 10000 };
      if (name.endsWith("/userFacingError")) return { userFacingError: (error: Error) => error.message };
      if (name.endsWith("/readPreviewCache")) return {
        previewAccessDenied: (status: number) => [401, 403, 404].includes(status),
        readPersistentPreview: (key: string[]) => [event(key[1].split(":")[1], 1)],
        writePersistentPreview: (key: string[], value: unknown) => previews.set(key[1], value)
      };
      if (name.endsWith("/speechControlClient")) return { SpeechControlRequestError, speechControlClient: {
        audioStreamEvents: (query: unknown) => new Promise(resolve => eventReads.push({ query, resolve })),
        speechMessages: (query: unknown) => new Promise(resolve => transcriptReads.push({ query, resolve })),
        records: (query: unknown) => { retainedReads.push(query); return Promise.resolve({ records: [] }); }
      } };
      return {};
    }
  });
  const scope = vue.effectScope();
  const page = scope.run(() => output.exports.default.setup({}, { expose() {} }));
  const settle = async () => { await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
  try {
    assert.equal(page.durableAudioEvents.value[0].sourceDeviceId, "alpha");
    speech.audioStream.value = stream("beta");
    await settle();
    assert.equal(eventReads[0].query.signal.aborted, true);
    assert.equal(page.durableAudioEvents.value[0].sourceDeviceId, "beta");
    eventReads[0].resolve({ events: [event("alpha", 99)] });
    transcriptReads[0].resolve(noTranscripts);
    eventReads[1].resolve({ events: Array.from({ length: 200 }, (_, i) => event("beta", 1000 - i)) });
    transcriptReads[1].resolve(noTranscripts);
    await settle();
    assert.equal(page.durableAudioEvents.value[0].sourceDeviceId, "beta");
    assert.equal((previews.get("device:beta") as unknown[]).length, 50);
    assert.equal(JSON.stringify(previews.get("device:beta")).includes("private-fixture"), false);
    const earlier = page.loadAudioEventPage("earlier");
    assert.equal(eventReads[2].query.beforeSequence, 801);
    eventReads[2].resolve({ events: [event("beta", 800)] });
    await earlier;
    assert.equal(transcriptReads.length, 2);
    assert.equal(retainedReads.length, 2);
    speech.recordsVersion.value++;
    await settle();
    speech.recordsVersion.value++;
    await settle();
    speech.recordsVersion.value++;
    await settle();
    assert.equal(transcriptReads.length, 3);
    transcriptReads[2].resolve(noTranscripts);
    await settle();
    assert.equal(transcriptReads.length, 4);
    transcriptReads[3].resolve(noTranscripts);
    await settle();
    assert.equal(eventReads.length, 3);
    assert.equal(retainedReads.length, 2);
    assert.equal(page.durableAudioEvents.value.at(-1).sequence, 800);
  } finally { page.stopAudioHistoryReads(); scope.stop(); }
});

function loadSpeechComponent(filename: string, overrides: Record<string, unknown>) {
  const source = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager." + filename + ".vue", import.meta.url), "utf8");
  const descriptor = parse(source).descriptor;
  const script = compileScript(descriptor, { id: "local-speech" }).content;
  const code = transformSync(script, { loader: "ts", format: "cjs" }).code;
  const output = { exports: {} as any };
  let mount: () => void = () => {}, close: () => void = () => {};
  vm.runInNewContext(code, {
    module: output, exports: output.exports, AbortController, AbortSignal,
    require(name: string) {
      if (name === "vue") return { ...vue,
        onMounted(fn: () => void) { mount = fn; }, onBeforeUnmount(fn: () => void) { close = fn; } };
      if (name === "pinia") return { storeToRefs: (s: unknown) => s };
      if (name.endsWith("/userFacingError")) return { userFacingError: (error: Error) => error.message };
      if (name.endsWith("/readPreviewCache")) return { previewAccessDenied };
      if (name.endsWith("/timeoutSettingsClient")) return { getTimeoutMs: () => 20 };
      if (name.endsWith("/readWithinDeadline")) return { readRequiredPair, readWithinDeadline };
      if (name.endsWith("/personaVoiceConfirmation")) return voiceConfirmation;
      return overrides[name.split("/").pop()!] ?? {};
    }
  });
  const scope = vue.effectScope();
  const page = scope.run(() => output.exports.default.setup({ roleId: "test" }, { expose() {} }));
  mount();
  return { page, dispose() { close(); scope.stop(); } };
}

test("the host monitor distinguishes pending, no capture, failure, recording and delivery without route configuration", () => {
  const microphone = vue.ref<any>(null);
  const speech = { microphone, playback: vue.ref(), microphoneReadError: "" };
  const { page, dispose } = loadSpeechComponent("speech/web/components/SpeechHostMonitor", {
    speechStore: { useSpeechStore: () => speech }
  });
  const delivery = () => page.pipelineStages.value.find((entry: { key: string }) => entry.key === "route");
  try {
    assert.equal(page.microphoneLabel.value, "检查中");
    microphone.value = { running: false, events: [], stats: { submitted: 1, recorded: 1, delivered: 0 } };
    assert.equal(page.microphoneLabel.value, "未启动");
    microphone.value.running = true;
    assert.equal(page.microphoneLabel.value, "常驻监听中");
    assert.notEqual(delivery().state, "success");
    for (const [kind, state] of [["route_submission_failed", "error"], ["route_recorded_only", "warning"],
      ["route_submission_started", "active"], ["route_delivery_succeeded", "success"]]) {
      const index = microphone.value.events.length;
      microphone.value.events.push({ stage: "route", kind, sequence: index, time: 50, message: kind });
      assert.equal(delivery().state, state);
      assert.equal(delivery().detail, kind);
    }
    microphone.value = { ...microphone.value, state: "error", error: "unavailable" };
    assert.equal(page.microphoneLabel.value, "麦克风异常");
  } finally { dispose(); }
});

for (const deviceId of ["", "peer"]) {
  test("identity tools defer voice reads and isolate a late summary, denied refresh and unmount on " + (deviceId || "host"), async () => {
    const calls: string[] = [];
    let mode = "timeout", released = 0;
    const held = deferred<unknown>();
    let signal!: AbortSignal;
    const current = { summary: { unresolvedVoiceprints: [], recordCount: 4 } };
    const speech = { recordsVersion: 0, acquireStatus(scope: string) {
      calls.push(scope); return () => { released++; };
    } };
    const { page, dispose } = loadSpeechComponent("persona/web/components/RoleIdentityWorkspace", {
      speechStore: { useSpeechStore: () => speech },
      personaServiceClient: { providePersonaService: () => ({ deviceId, events: () => ({ addEventListener() {}, close() {} }) }) },
      personaVoiceIdentityClient: { createPersonaVoiceIdentityClient: () => ({
        summary: async (_r: string, _f: string, _t: string, s: AbortSignal) => {
          calls.push("summary");
          signal = s;
          if (mode === "timeout" || mode === "dispose") return held.promise;
          if (mode === "busy" || mode === "mixed") throw Object.assign(new Error(mode), { status: 503 });
          return current;
        },
        identities: async (_r: string, s: AbortSignal) => {
          assert.equal(s, signal);
          calls.push("identities");
          if (mode === "mixed") {
            await Promise.resolve();
            throw Object.assign(new Error("denied"), { status: 403 });
          }
          return { identities: [{ voiceprintId: "test" }] };
        }
      }) }
    });
    try {
      assert.deepEqual(calls, []);
      await page.openVoiceTools();
      assert.equal(signal.aborted, true);
      assert.equal(page.voiceIdentityLoading.value, false);
      assert.equal(page.canUpdateVoice.value, false);
      assert.equal(page.voiceIdentitySummary.value, null);
      mode = "ok";
      await page.openVoiceTools();
      assert.equal(page.canUpdateVoice.value, true);
      mode = "busy";
      await page.refreshVoiceIdentityReview();
      assert.equal(page.voiceIdentitySummary.value.recordCount, 4);
      assert.equal(page.canUpdateVoice.value, false);
      mode = "mixed";
      await page.refreshVoiceIdentityReview();
      assert.equal(page.voiceIdentitySummary.value, null);
      assert.equal(page.voiceIdentities.value.length, 0);
      assert.equal(calls.filter(x => x === "records").length, deviceId ? 0 : 1);
      mode = "dispose";
      const pending = page.refreshVoiceIdentityReview();
      dispose();
      assert.equal(signal.aborted, true);
      held.resolve({ summary: { recordCount: 99 } });
      await pending;
      assert.equal(page.voiceIdentitySummary.value, null);
      assert.equal(released, deviceId ? 0 : 1);
    } finally { if (mode !== "dispose") dispose(); }
  });
}
