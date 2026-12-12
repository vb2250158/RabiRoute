import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";
import { SpeechControlRequestError } from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechControlClient";

const pageSource = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.speech/web/pages/SpeechServicePage.vue", import.meta.url),
  "utf8"
);

test("speech diagnostics reuses initial hydration, checking local audio only when absent", () => {
  const mountedBlock = pageSource.match(/onMounted\(async \(\) => \{([\s\S]*?)\n\}\);/)?.[1] || "";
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
