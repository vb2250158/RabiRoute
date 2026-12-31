import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import { modelLibraryCategories } from "../src/components/modelLibraryCategories";
import * as readPreviewCache from "../src/readPreviewCache";
import * as timeoutSettingsClient from "../src/timeoutSettingsClient";
import * as webRelease from "../src/webRelease";
import * as speechContract from "../../src/shared/speechControlContract";
import { ManagerSpeechControl } from "../../src/plugins/io.rabiroute.manager.speech/src/manager/speechControl";
import * as playbackPresentation from "../../src/plugins/io.rabiroute.manager.speech/web/speech/playbackPresentation";
import { createSpeechControlClient } from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechControlClient";
import {
  DEFAULT_RECENT_MESSAGE_LIMIT,
  MAX_RECENT_MESSAGE_LIMIT,
  RECENT_MESSAGE_ENDPOINTS
} from "../../src/shared/gatewayConfigModel";
import {
  isSpeechRouteVariableKey,
  SPEECH_ROUTE_VARIABLE_KEYS
} from "../../src/shared/speechControlContract";
import {
  hotDeliveryEnabled,
  SPEECH_ROUTE_AUTO_SUBMIT,
  speechPushModeForHotDelivery
} from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechDeliveryMode";
import {
  transcriptSpeakerPresentation,
  unknownVoiceprintGroupLabel,
  voiceprintPresentation
} from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechSpeakerPresentation";
import {
  speechHistoryDeliveryPresentation,
  speechMessageResultText
} from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechDeliveryPresentation";
import {
  formatSpeechEpochSeconds,
  speechAudioCacheReferenceKind
} from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechRecordPresentation";

test("maps the speech hot-delivery switch to the route push mode", () => {
  assert.equal(speechPushModeForHotDelivery(true), "hot");
  assert.equal(speechPushModeForHotDelivery(false), "keyword");
  assert.equal(hotDeliveryEnabled(undefined), true);
  assert.equal(hotDeliveryEnabled("keyword"), false);
});

test("exposes one recent-context limit for every message endpoint", () => {
  assert.equal(DEFAULT_RECENT_MESSAGE_LIMIT, 12);
  assert.equal(MAX_RECENT_MESSAGE_LIMIT, 200);
  assert.deepEqual(RECENT_MESSAGE_ENDPOINTS, [
    "napcat",
    "qqbot",
    "remoteAgent",
    "heartbeat",
    "rolePanel",
    "speech",
    "fennenote",
    "xiaoai",
    "rabilink",
    "wearable",
    "webhook",
    "wecom",
    "weixin",
    "feishu",
    "xiaomiHome"
  ]);
});

test("keeps the legacy Route auto-submit field enabled so keyword mode can record before deciding delivery", () => {
  assert.equal(SPEECH_ROUTE_AUTO_SUBMIT, true);
});

test("speech diagnostics retains one host playback control and leaves capture to the assistant", () => {
  const source = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/pages/SpeechServicePage.vue", import.meta.url), "utf8");
  const controlPlane = fs.readFileSync(new URL("../../src/manager/controlPlaneRoutes.ts", import.meta.url), "utf8");
  const speechPlugin = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/lifecycle.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /投递 Route|会话 ID|送入所选 Route|selectedGatewayId|v-model="autoSubmit"/);
  assert.equal(source.match(/<SpeechParameterSlider\b/g)?.length, 1);
  assert.equal(source.match(/label="主机播放音量"/g)?.length, 1);
  assert.match(source, /:min="0"[\s\S]*:max="100"[\s\S]*@update:model-value="schedulePlaybackVolume"/);
  assert.match(source, /speech\.setPlaybackVolume\(nextVolume\)/);
  assert.match(source, /具体原因：/);
  assert.match(source, /处理方法：/);
  assert.doesNotMatch(source, /开启 ASR 串流|changeAsrStreamingEnabled|updateMicrophoneSettings|启停 RabiSpeech/);
  assert.match(source, /<SpeechHostMonitor\b/);
  assert.doesNotMatch(source, /subscriber-count|speechSubscriberRoutes|gatewayAdapterTypes|store\.gateways/);
  assert.match(controlPlane, /resolvePublishedPluginService\("manager\.speech@1"\)/);
  assert.match(controlPlane, /createPluginServicePort\(\(\) => currentSpeechService\(\)\.speechRuntimeControl\)/);
  assert.doesNotMatch(controlPlane, /host\.manager\.speech@1|let reconcileActiveSpeech/);
  assert.match(speechPlugin, /await previousRetirement[\s\S]*runtime\.markReady\(\)[\s\S]*runtime\.reconcile\("speech plugin activation"\)/);
  assert.match(speechPlugin, /runtime\.stopResources\(\)/);
  assert.doesNotMatch(controlPlane, /reconcileSpeechMicrophone\("gateway save"\)/);
  assert.doesNotMatch(controlPlane, /reconcileSpeechMicrophone\("manual reload"\)/);
  const monitorSource = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/components/SpeechHostMonitor.vue", import.meta.url), "utf8");
  assert.match(monitorSource, /主机语音链路/);
  assert.match(monitorSource, /运行日志与转写预览/);
  assert.match(monitorSource, /广播投递/);
  assert.doesNotMatch(monitorSource, /subscriberCount|没有 Route 订阅|stats.value.submitted/);
});

test("speech plugin retirement joins accepted work before releasing its original owned runtime", () => {
  const source = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/src/manager/speechPluginRuntime.ts", import.meta.url), "utf8");
  const acceptedStart = source.indexOf("    runAcceptedWork<T>(");
  const acceptedEnd = source.indexOf("    reconcileConfiguration()", acceptedStart);
  assert.ok(acceptedStart >= 0 && acceptedEnd > acceptedStart);
  const acceptedWork = source.slice(acceptedStart, acceptedEnd);
  assert.match(acceptedWork, /service\.assertCurrent\(\);[\s\S]*const configuration = resources\.reconfiguration;/);
  assert.match(acceptedWork, /Promise\.resolve\(configuration\)\.then\(\(\) => \{ service\.assertCurrent\(\); return operation\(\); \}\)/);
  assert.match(acceptedWork, /resources\.operations\.add\(pending\);[\s\S]*pending\.then\(\(\) => resources\.operations\.delete\(pending\), \(\) => resources\.operations\.delete\(pending\)\)/);
  const start = source.indexOf("    stopResources() {");
  assert.ok(start >= 0);
  const retirement = source.slice(start);
  assert.match(retirement, /^\s*stopResources\(\) \{\s*ready = false;\s*return resources\.shutdown \?\?= \(async \(\) => \{/);
  const drains = retirement.indexOf("await Promise.allSettled([...resources.drains])");
  const accepted = retirement.indexOf("await Promise.allSettled([...resources.operations])");
  const release = retirement.indexOf("resources.speechRuntimeControl.releaseOwnedRuntime()");
  assert.ok(drains >= 0 && accepted > drains && release > accepted, "Join both original drain groups before releasing the native owner.");
  assert.match(retirement, /results\.push\(\.\.\.await Promise\.allSettled\(\[\s*Promise\.resolve\(\)\.then\(\(\) => resources\.speechRuntimeControl\.releaseOwnedRuntime\(\)\),\s*Promise\.resolve\(\)\.then\(\(\) => resources\.speechModelManager\.stop\(\)\)\s*\]\)\);/);
  assert.match(retirement, /const failure = results\.find\(result => result\.status === "rejected"\);\s*if \(failure\?\.status === "rejected"\) throw failure\.reason;/);
  assert.doesNotMatch(retirement, /resources\.speechRuntimeControl\.stop\(/);
});

test("speech workbench renders one mode switch and keeps device logs collapsed by default", () => {
  const source = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/pages/SpeechServicePage.vue", import.meta.url), "utf8");
  assert.equal(source.match(/aria-label="切换 TTS 与 ASR"/g)?.length, 1);
  assert.ok(source.indexOf("speech-audio-stream-card") < source.indexOf('aria-label="切换 TTS 与 ASR"'));
  assert.match(source, /const audioLogExpanded = ref\(loadAudioLogExpanded\(\)\)/);
  assert.match(source, /localStorage\.getItem\(AUDIO_LOG_EXPANDED_STORAGE_KEY\) === "true"/);
  assert.match(source, /:aria-expanded="audioLogExpanded"/);
  assert.match(source, /aria-controls="speech-device-log-panel"/);
  assert.match(source, /v-if="audioLogExpanded"[\s\S]*id="speech-device-log-panel"[\s\S]*role="region"/);
});

test("Model Services owns the unified model library and legacy address", () => {
  const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/pages/SpeechServicePage.vue", import.meta.url), "utf8");
  const models = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/pages/ModelServicesPage.vue", import.meta.url), "utf8");
  const library = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");
  const router = fs.readFileSync(new URL("../src/router.ts", import.meta.url), "utf8");
  const speechNavigation = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/contributions.ts", import.meta.url), "utf8");
  const legacy = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/pages/LegacySpeechPage.vue", import.meta.url), "utf8");

  assert.doesNotMatch(page, /modelManagementDialog|ModelManagementPage/);
  assert.match(models, /<ModelManagementPage\s*\/>/);
  assert.doesNotMatch(models, /<v-tab/);
  assert.deepEqual(modelLibraryCategories.filter(({ value }) => value === "image" || value === "video").map(({ value }) => value), ["image", "video"]);
  assert.match(library, /capabilityItems = computed\(\(\) => modelLibraryTabs\.map\(/);
  assert.match(library, /v-for="item in capabilityItems"[\s\S]*?@click="selectCapability\(item\.value\)"/);
  assert.match(library, /<v-tab value="settings" aria-controls="model-settings-panel"/);
  assert.match(library, /<section v-if="settings" id="model-settings-panel"[^>]*>\s*<section class="environment-bar"/);
  assert.match(library, /<template v-if="!servicesOpen" #navigation>[\s\S]*?class="capability-filter"[\s\S]*?<template #toolbar=/);
  const toolbar = library.slice(library.indexOf("<template #toolbar="), library.indexOf("<template #default="));
  const actions = toolbar.match(/<div v-if="servicesOpen && !deviceId" class="service-actions">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(actions, "the local services toolbar owns the service actions");
  assert.match(actions, /@click="importApi\(\)"/);
  assert.match(actions, /@click="openAccounts\(\)"/);
  assert.match(actions, /添加服务/);
  assert.match(actions, /@click="addApi\(\)"/);
  assert.match(library, /:kind="servicesOpen \? 'all' : capability"/);
  assert.doesNotMatch(library, /<v-btn[^>]*@click="openCodexAccounts/);
  assert.match(library, /<SpeechDiagnostics v-if="speechDiagnosticsOpen"/);
  assert.match(speechNavigation, /import\("\.\/pages\/LegacySpeechPage\.vue"\)/);
  assert.doesNotMatch(speechNavigation, /navigation:/);
  assert.match(legacy, /path: "\/model-services", query: \{ \.\.\.route.query, settings: "1", section: "speech-diagnostics" \}/);
  assert.match(router, /path: "\/models", redirect: \{ path: "\/model-services", query: \{ tab: "speech" \}/);
  assert.doesNotMatch(router, /const ModelManagementPage/);
});

test("persona route variables hide speech settings owned by dedicated controls", () => {
  assert.ok(SPEECH_ROUTE_VARIABLE_KEYS.includes("speechAutoSubmit"));
  assert.ok(SPEECH_ROUTE_VARIABLE_KEYS.includes("speechAutoPlay"));
  assert.equal(isSpeechRouteVariableKey("speechThreshold"), true);
  assert.equal(isSpeechRouteVariableKey("projectAlias"), false);
  const source = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaTemplatePage.vue", import.meta.url), "utf8");
  assert.doesNotMatch(source, /v-model="gateway\.variables\.(?:speechAutoSubmit|speechAutoPlay|speechThreshold)"/);
  const routeSource = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.endpoint.speech/web/messageEndpoints/SpeechEndpointCard.vue", import.meta.url), "utf8");
  assert.doesNotMatch(routeSource, /<SpeechParameterSlider/);
  assert.doesNotMatch(routeSource, /SpeechHostMonitor|运行日志与转写预览|实时电平/);
  assert.match(routeSource, /角色语音设置/);
  assert.match(routeSource, /:to="personaConfigRoute"/);
  const settings = fs.readFileSync(new URL("../src/automation/AutomationEndpointSettings.vue", import.meta.url), "utf8");
  assert.match(settings, /v-if="endpoint === 'speech'"/);
  assert.match(settings, /label="热投递"/);
  assert.match(settings, /label="自动播放回复"/);
});

test("never presents an unsupported voiceprint capability as available or experimental", () => {
  const presentation = voiceprintPresentation({
    scope: "loopback-only",
    mode: "manual_session_label_binding",
    manualBinding: true,
    bindingScope: "session_speaker_label",
    aliasesAreMetadataOnly: true,
    diarizationLabelsAreBiometricIdentity: false,
    storesRawEnrollmentAudio: false,
    voiceprint: {
      supported: false,
      experimental: true,
      reason: "No validated matcher is installed."
    }
  });

  assert.deepEqual(presentation, { label: "自动声纹识别不可用", color: "grey" });
  assert.doesNotMatch(presentation.label, /实验/);
});

test("presents unknown and tentative voiceprints as unverified instead of a definite identity", () => {
  assert.equal(unknownVoiceprintGroupLabel("opaque-B843"), "未知声纹（未验证） B843");
  for (const speakerDecision of ["voiceprint_unknown_cluster", "voiceprint_tentative_known", "voiceprint_overlapping_speech"]) {
    assert.equal(transcriptSpeakerPresentation([{
      id: 0,
      start: 0,
      end: 1,
      text: "测试",
      speakerName: "可能的姓名",
      voiceprintId: "opaque-cluster",
      speakerDecision
    }]), "未知声纹（未验证）");
  }
  assert.equal(transcriptSpeakerPresentation([{
    id: 0,
    start: 0,
    end: 1,
    text: "测试",
    speakerName: "已确认姓名",
    speakerDecision: "voiceprint_auto_match"
  }]), "已确认姓名");
});

test("distinguishes clustering from explicitly enabled experimental auto assignment", () => {
  const base = {
    scope: "loopback-only",
    mode: "record_embedding_matching",
    manualBinding: true,
    bindingScope: "record_speaker_label",
    aliasesAreMetadataOnly: true,
    diarizationLabelsAreBiometricIdentity: false as const,
    storesRawEnrollmentAudio: false as const
  };
  assert.deepEqual(voiceprintPresentation({
    ...base,
    voiceprint: { supported: false, available: true, experimental: true, autoAssign: false }
  }), { label: "声纹聚类可用，自动认人待校准", color: "warning" });
  assert.deepEqual(voiceprintPresentation({
    ...base,
    voiceprint: { supported: false, available: true, experimental: true, autoAssign: true }
  }), { label: "自动声纹识别（实验性）", color: "warning" });
});

test("ASR page keeps human speaker settings with unknown and known latest-ten previews", () => {
  const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/pages/SpeechServicePage.vue", import.meta.url), "utf8");
  const panel = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/components/SpeechRecordsAndSpeakers.vue", import.meta.url), "utf8");
  assert.match(page, /<SpeechRecordsAndSpeakers/);
  assert.match(panel, /说话人 \/ 声纹设置/);
  assert.match(panel, /未知说话人/);
  assert.match(panel, /已知说话人/);
  assert.match(panel, /lines\.slice\(0, 10\)/);
  assert.match(panel, /这个分段说话人的最近/);
  assert.match(panel, /sessionId.*speakerLabel/s);
});

test("presents speech delivery receipts without treating Route acceptance as Desktop delivery", () => {
  assert.deepEqual(speechHistoryDeliveryPresentation({
    time: 1,
    text: "继续讨论",
    provider: "fake",
    model: "fake",
    duration: 1,
    submitted: true,
    deliveryStatus: "recorded",
    segments: []
  }), { label: "仅记录，未唤醒", color: "warning" });
  assert.match(speechMessageResultText({
    routeId: "voice-route",
    messageId: "speech-one",
    sessionId: "meeting-one",
    status: "delivered"
  }), /Desktop 目标任务已接收/);
  assert.doesNotMatch(speechMessageResultText({
    routeId: "voice-route",
    messageId: "speech-two",
    sessionId: "meeting-one",
    status: "recorded",
    reason: "keyword_not_matched"
  }), /已送入 Route|Route 已受理/);
});

test("presents persona cache references without depending on host absolute paths", () => {
  assert.equal(
    speechAudioCacheReferenceKind("XinghaiBuilder/voice/cache/tts-audio/speech.wav"),
    "relative-cache-path"
  );
  assert.equal(speechAudioCacheReferenceKind("legacy.wav"), "legacy-filename");
  assert.equal(speechAudioCacheReferenceKind(""), null);
  assert.notEqual(formatSpeechEpochSeconds(1_700_000_000, "zh-CN"), "-");
  assert.notEqual(formatSpeechEpochSeconds(1_700_000_000, "en"), "-");
  assert.equal(formatSpeechEpochSeconds(0, "en"), "-");

  const source = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/components/SpeechRecordsAndSpeakers.vue", import.meta.url), "utf8");
  assert.match(source, /相对缓存路径/);
  assert.match(source, /缓存文件（旧记录）/);
  assert.match(source, /预计过期时间/);
  assert.doesNotMatch(source, /file:\/\/|audioFile\}\}"\s+href/);
});

function selectionRecoveryWorkbench(t: import("node:test").TestContext, failFirst = false) {
  const component = new URL("../../src/plugins/io.rabiroute.manager.speech/web/pages/SpeechServicePage.vue", import.meta.url);
  const require = createRequire(component), vue = require("vue");
  const raw = { enabled: true, source: "unavailable", selected_client_id: null, selected_online: false,
    selection_storage_error: "音频设备选择存档损坏或版本不受支持。重新选择设备会保留原始恢复副本，并使用本版本的设备选择格式。",
    selection_recovery: null, clients: [], events: [] };
  const backup = { id: `${"f".repeat(32)}-${"a".repeat(64)}.raw`, sha256: "a".repeat(64) };
  const writes: unknown[] = [];
  const online: speechContract.SpeechRuntimeStatus = { state: "online", checkedAt: "", configuredUrl: "http://127.0.0.1:1", defaults: { tts: "", asr: "" }, providers: { tts: [], asr: [] } };
  const control = new ManagerSpeechControl({ serviceUrl: () => "http://127.0.0.1:1", personas: () => [], route: () => undefined, routes: () => [],
    deliverTranscript: async () => ({ status: "delivered" }), appendRouteLog: () => {}, localSpeech: {
      inspect: async () => online,
      requestBinary: async () => { throw new Error("No binary request in selection fixture"); },
      requestJson: async (_url, pathname, init) => {
        assert.ok(pathname === "/v1/audio-streams" || pathname === "/v1/audio-streams/selection");
        if (init?.method === "PUT") {
          writes.push(JSON.parse(String(init.body)));
          if (failFirst && writes.length === 1) return { status: 500, data: { detail: "fixture could not save selection" } };
          return { status: 200, data: { ...raw, source: "local", selected_online: true, selection_storage_error: null, selection_recovery: backup } };
        }
        return { status: 200, data: raw };
      }
    } });
  const speech = { status: vue.ref(online), models: vue.ref([{ id: "fixture-tts", capability: "tts", available: true }]),
    microphone: vue.ref(null), playback: vue.ref({ jobs: [], queued: 0, volume: 100 }), audioStream: vue.ref(null), recordsVersion: vue.ref(0), loading: vue.ref(false),
    async refreshAudioStreams() { speech.audioStream.value = await control.audioStreams(); },
    async selectAudioStream(command: speechContract.SpeechAudioStreamSelectionCommand) { speech.audioStream.value = await control.selectAudioStream(command); }
  };
  const source = fs.readFileSync(component, "utf8");
  const code = transformSync(compileScript(parse(source).descriptor, { id: "speech-selection-recovery" }).content, { loader: "ts", format: "cjs" }).code;
  const module = { exports: {} as any }, unmount: Array<() => void> = [];
  class RequestError extends Error { detail = ""; resolution = ""; }
  vm.runInNewContext(code, { module, exports: module.exports, Blob, Buffer, Date, console, setTimeout, clearTimeout,
    URL: { createObjectURL: () => "blob:fixture", revokeObjectURL() {} },
    Audio: class { addEventListener() {} async play() {} },
    document: Object.assign(new EventTarget(), { hidden: false }),
    window: { localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout },
    require: (name: string) => {
      if (name === "vue") return { ...vue, onMounted() {}, onBeforeUnmount: (fn: () => void) => unmount.push(fn) };
      if (name === "pinia") return { storeToRefs: (value: unknown) => value };
      if (name === "@shared/speechControlContract") return speechContract;
      if (name.endsWith("/i18n/index")) return { translateText: (value: string) => value };
      if (name.endsWith("/userFacingError")) return { userFacingError: (error: Error) => error.message };
      if (name.endsWith("/playbackPresentation")) return playbackPresentation;
      if (name.endsWith("/webRelease")) return webRelease;
      if (name.endsWith("/stores/gatewayStore")) return { useGatewayStore: () => ({ meta: { rabiName: "Fixture" }, gateways: [] }) };
      if (name.endsWith("/stores/speechStore")) return { useSpeechStore: () => speech };
      if (name.endsWith("/ttsParameters")) return { normalizeTtsParameters: () => ({}), ttsCommandSettings: () => ({}) };
      if (name.endsWith("/gatewayHelpers")) return { gatewayAdapterTypes: () => [] };
      if (name.endsWith("/clipboard")) return { copyTextToClipboard: async () => true };
      if (name.endsWith("/speechSpeakerPresentation")) return { transcriptSpeakerPresentation };
      if (name.endsWith("/speechControlClient")) return { SpeechControlRequestError: RequestError, speechControlClient: {} };
      if (name.endsWith("/pluginCatalogStore")) return { pluginCatalogStore: { statusRenderers: vue.ref([]) } };
      if (name.endsWith("/pluginRenderers")) return { webRenderersAt: () => [] };
      if (name.endsWith("/readPreviewCache")) return readPreviewCache;
      if (name.endsWith("/timeoutSettingsClient")) return timeoutSettingsClient;
      if (name.endsWith(".vue")) return {};
      throw new Error(`Unexpected workbench dependency: ${name}`);
    }
  });
  const scope = vue.effectScope();
  const model = scope.run(() => module.exports.default.setup({}, { expose() {} }));
  t.after(() => { for (const fn of unmount) fn(); scope.stop(); });
  return { model, speech, writes, backup };
}

test("actual Manager DTO reaches the compiled speech chooser and local recovery sends the existing PUT", async t => {
  const f = selectionRecoveryWorkbench(t);
  await f.speech.refreshAudioStreams();
  assert.equal(f.speech.audioStream.value.source, "unavailable");
  assert.equal(f.model.selectedAudioStream.value, null, "a damaged selection must not appear as local");
  assert.equal(f.model.selectedAudioStreamLabel.value, "请重新选择音频设备");
  assert.ok(f.speech.audioStream.value.selectionStorageError);
  await f.model.chooseAudioStream("local");
  assert.deepEqual(f.writes, [{ source: "local", client_id: null }]);
  assert.equal(f.speech.audioStream.value.source, "local");
  assert.equal(f.speech.audioStream.value.selectionStorageError, null);
  assert.deepEqual(f.speech.audioStream.value.selectionRecovery, f.backup);
  assert.equal(f.speech.audioStream.value.selectionRecovery.id.length, 101);
  assert.match(f.model.actionMessage.value, /原设置已保留备份/);
  await f.model.chooseAudioStream("local");
  assert.equal(f.writes.length, 1, "an intact unchanged choice keeps its original no-op behavior");
});

test("a failed local selection keeps the compiled chooser unselected and the same action can retry", async t => {
  const f = selectionRecoveryWorkbench(t, true);
  await f.speech.refreshAudioStreams();
  await f.model.chooseAudioStream("local");
  assert.equal(f.model.selectedAudioStream.value, null);
  assert.ok(f.speech.audioStream.value.selectionStorageError);
  assert.match(f.model.requestError.value, /could not save selection/);
  await f.model.chooseAudioStream("local");
  assert.deepEqual(f.writes, [{ source: "local", client_id: null }, { source: "local", client_id: null }]);
  assert.equal(f.model.selectedAudioStream.value, "local");
});

test("the speech page distinguishes an unread status from a stopped service", t => {
  const { model, speech } = selectionRecoveryWorkbench(t);
  const online = speech.status.value;
  speech.status.value = null;
  assert.equal(model.runtimeStatusLabel.value, "检查中");
  assert.equal(model.serviceEnabled.value, false);

  model.requestError.value = "status request failed";
  assert.equal(model.runtimeStatusLabel.value, "状态未知");

  speech.status.value = online;
  speech.loading.value = true;
  assert.equal(model.runtimeStatusLabel.value, "在线");
  assert.equal(model.serviceEnabled.value, true);

  speech.status.value = { ...online, state: "offline", configuredUrl: "" };
  assert.equal(model.runtimeStatusLabel.value, "待启动");
  speech.status.value = { ...online, state: "offline", error: "probe timed out" };
  assert.equal(model.runtimeStatusLabel.value, "未连接");
});

test("voice assistant submits uploaded audio to the chosen machine, retaining explicit local selection", async t => {
  const component = new URL("../../src/plugins/io.rabiroute.manager.voice-assistant/web/VoiceAssistantPage.vue", import.meta.url);
  const require = createRequire(component), vue = require("vue");
  const code = transformSync(compileScript(parse(fs.readFileSync(component, "utf8")).descriptor, { id: "assistant-upload" }).content,
    { loader: "ts", format: "cjs" }).code;
  const module = { exports: {} as any };
  const uploaded: Array<{ path: string; model: FormDataEntryValue | null }> = [];
  vm.runInNewContext(code, {
    module, exports: module.exports, URLSearchParams, AbortController,
    fetch: async (path: string, init: RequestInit) => {
      assert.ok(init.body instanceof FormData);
      uploaded.push({ path, model: init.body.get("model") });
      return new Response(JSON.stringify({ text: "fixture transcription" }));
    },
    require: (name: string) => {
      if (name === "vue") return { ...vue, onMounted() {}, onBeforeUnmount() {} };
      if (name.endsWith("/speechControlClient")) return { createSpeechControlClient, speechControlClient: {} };
      if (name.endsWith("/userFacingError")) return { userFacingError: (cause: Error) => cause.message };
      return {};
    }
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const form = scope.run(() => module.exports.default.setup({}, { expose() {} }));
  form.selectAudioFile({ target: { files: [new File(["wav"], "voice.wav", { type: "audio/wav" })] } });
  form.selectRecognitionModel("peer A&1", "remote-asr");
  await form.transcribeAudio();
  assert.equal(form.result.value.text, "fixture transcription");
  form.selectRecognitionModel("", "local-asr");
  await form.transcribeAudio();
  assert.deepEqual(uploaded, [
    { path: "/api/speech/asr?computeDeviceId=peer+A%261", model: "remote-asr" },
    { path: "/api/speech/asr?computeDeviceId=", model: "local-asr" }
  ]);
});
