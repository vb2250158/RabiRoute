import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RabiGlobalConfigStore } from "./globalConfig.js";
import { DeviceIdentityOwner, deviceIdentityConfigField } from "./deviceIdentity.js";
import { createRabiApiOwner, publicRabiLinkRelayConfig, type RabiApiContext } from "../plugins/io.rabiroute.manager.route-control/src/manager/rabiApi.js";
import { allowsRabiLinkSpeechModelRequest, isNewRabiLinkWorkbenchModelRequest, providesRabiLinkModel, rabiLinkCategoryModelSharingEnabled, rabiLinkModelCategories, rabiLinkModelSharingEnabled, rabiLinkSpeechCatalogScope } from "../shared/rabiLinkModelServices.js";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-global-config-"));
}

test("Agent upload limit persists, migrates and rejects invalid writes", () => {
  const root = tempRoot();
  try {
    const store = new RabiGlobalConfigStore(root);
    assert.equal(store.read().agentUploads.maxFileMiB, 2048);
    store.patch({ agentUploads: { maxFileMiB: 1024 } });
    assert.equal(new RabiGlobalConfigStore(root).read().agentUploads.maxFileMiB, 1024);
    const snapshot = store.read(); snapshot.agentUploads.maxFileMiB = 1;
    assert.equal(store.read().agentUploads.maxFileMiB, 1024);
    for (const maxFileMiB of [0, -1, Math.floor(Number.MAX_SAFE_INTEGER / 1024 ** 2) + 1, 1.5, NaN, Infinity]) {
      assert.throws(() => store.patch({ agentUploads: { maxFileMiB } }), /integer/);
    }
    store.patch({ agentUploads: { maxFileMiB: 32768 } });
    assert.equal(new RabiGlobalConfigStore(root).read().agentUploads.maxFileMiB, 32768);
    const raw = JSON.parse(fs.readFileSync(store.configPath, "utf8"));
    delete raw.agentUploads;
    fs.writeFileSync(store.configPath, JSON.stringify(raw));
    assert.equal(new RabiGlobalConfigStore(root).read().agentUploads.maxFileMiB, 2048);
    assert.equal(JSON.parse(fs.readFileSync(store.configPath, "utf8")).agentUploads.maxFileMiB, 2048);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("LAN request admission fences global disable-enable and unavailable reloads, not unrelated writes", t => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  store.patch({ webguiLan: { enabled: true } });
  const initial = store.getLanAgentAdmissionPolicy();
  assert.equal(initial.enabled, true);
  store.patch({ rabiName: "Renamed PC" });
  store.patch({ webguiLan: { enabled: true } });
  store.reload();
  assert.deepEqual(store.getLanAgentAdmissionPolicy(), initial);
  store.patch({ webguiLan: { enabled: false } });
  assert.equal(store.getLanAgentAdmissionPolicy().enabled, false);
  store.patch({ webguiLan: { enabled: true } });
  const replacement = store.getLanAgentAdmissionPolicy();
  assert.notEqual(replacement.incarnation, initial.incarnation);
  const saved = fs.readFileSync(store.configPath, "utf8");
  fs.writeFileSync(store.configPath, "{");
  store.reload();
  assert.equal(store.getLanAgentAdmissionPolicy().enabled, false);
  fs.writeFileSync(store.configPath, saved);
  store.reload();
  assert.equal(store.getLanAgentAdmissionPolicy().enabled, true);
  assert.notEqual(store.getLanAgentAdmissionPolicy().incarnation, replacement.incarnation);
});

test("RabiLink Relay uses an explicit global enabled switch", () => {
  const store = new RabiGlobalConfigStore(tempRoot());
  assert.equal(store.read().rabiLinkRelay.enabled, false);
  assert.deepEqual(store.read().performance, {
    enabled: false,
    sampleIntervalMs: 5000,
    retentionHours: 48,
    maxDiskMb: 256,
    slowOperationMs: 2000
  });
  assert.equal("speechProxyEnabled" in store.read().rabiLinkRelay, false);
  assert.equal("knowledgeBridge" in store.read().rabiLinkRelay, false);
  assert.equal(store.read().rabiLinkRelay.speechServiceUrl, "");
  assert.equal(store.read().rabiLinkRelay.speechServiceMode, "managed");

  const configuredButOff = store.patch({
    rabiLinkRelay: {
      enabled: false,
      url: "https://relay.example.test",
      token: "test-token",
      deviceId: "pc-a"
    }
  });
  assert.equal(configuredButOff.rabiLinkRelay.enabled, false);

  const enabled = store.patch({ rabiLinkRelay: { enabled: true } });
  assert.equal(enabled.rabiLinkRelay.enabled, true);
});

test("LAN access starts enabled with a persistent per-installation token", t => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  const initial = store.read().webguiLan;
  assert.equal(initial.enabled, true);
  assert.equal(Buffer.from(initial.accessToken, "base64url").length, 32);
  assert.deepEqual(new RabiGlobalConfigStore(root).read().webguiLan, initial);

  store.patch({ webguiLan: { enabled: false } });
  assert.deepEqual(new RabiGlobalConfigStore(root).read().webguiLan, { ...initial, enabled: false });

  const legacy = JSON.parse(fs.readFileSync(store.configPath, "utf8"));
  delete legacy.webguiLan;
  fs.writeFileSync(store.configPath, JSON.stringify(legacy));
  const migrated = new RabiGlobalConfigStore(root).read().webguiLan;
  assert.equal(migrated.enabled, true);
  assert.equal(Buffer.from(migrated.accessToken, "base64url").length, 32);
  assert.notEqual(migrated.accessToken, initial.accessToken);
  assert.deepEqual(new RabiGlobalConfigStore(root).read().webguiLan, migrated);
});

test("model services default on and persist independent scope updates", t => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  const defaults = { tts: true, asr: true, workbench: true };
  assert.deepEqual(store.read().rabiLinkRelay.modelScope, defaults);
  assert.equal(store.read().rabiLinkRelay.provideModelServices, true);
  const raw = JSON.parse(fs.readFileSync(store.configPath, "utf8"));
  delete raw.rabiLinkRelay.modelScope;
  delete raw.rabiLinkRelay.provideModelServices;
  fs.writeFileSync(store.configPath, JSON.stringify(raw));
  assert.deepEqual(new RabiGlobalConfigStore(root).read().rabiLinkRelay.modelScope, defaults);

  store.patch({ rabiLinkRelay: { modelScope: { asr: false } } });
  store.patch({ rabiLinkRelay: { provideModelServices: false, modelScope: { workbench: false } } });
  const settings = new RabiGlobalConfigStore(root).read().rabiLinkRelay;
  assert.deepEqual(settings.modelScope, { tts: true, asr: false, workbench: false });
  assert.equal(publicRabiLinkRelayConfig(settings).provideModelServices, false);
  assert.equal(allowsRabiLinkSpeechModelRequest(settings, "/v1/audio/speech"), false);

  const enabled = store.patch({ rabiLinkRelay: { provideModelServices: true } }).rabiLinkRelay;
  assert.equal(allowsRabiLinkSpeechModelRequest(enabled, "/v1/audio/speech"), true);
  assert.equal(allowsRabiLinkSpeechModelRequest(enabled, "/v1/audio/transcriptions?language=zh"), false);
  assert.equal(allowsRabiLinkSpeechModelRequest(enabled, "/api/speech/messages"), true);
  assert.equal(providesRabiLinkModel(enabled, "workbench"), false);
  assert.equal(isNewRabiLinkWorkbenchModelRequest("/api/video/compute/jobs", "POST"), true);
  assert.equal(isNewRabiLinkWorkbenchModelRequest("/api/video/compute/jobs/", "POST"), true);
  assert.equal(isNewRabiLinkWorkbenchModelRequest("/api/video/compute/jobs/original/video", "GET"), false);
  assert.throws(() => store.patch({ rabiLinkRelay: { modelScope: { tts: "false" as any } } }), /Invalid modelScope/);
  store.patch({ rabiLinkRelay: { modelOverrides: { "asr:asr-whisper-tiny": true, "tts:tts-qwen3-0.6b": false } } });
  store.patch({ rabiLinkRelay: { modelOverrides: { "asr:asr-whisper-small": false } } });
  const savedModels = new RabiGlobalConfigStore(root).read().rabiLinkRelay;
  assert.deepEqual(publicRabiLinkRelayConfig(savedModels).modelOverrides, {
    "asr:asr-whisper-tiny": true, "tts:tts-qwen3-0.6b": false, "asr:asr-whisper-small": false
  });
  assert.equal(savedModels.modelScope?.asr, false);
  assert.equal(allowsRabiLinkSpeechModelRequest(savedModels, "/v1/audio/transcriptions"), true);
  store.patch({ rabiLinkRelay: { modelCategoryScope: { asr: false, image: false }, modelOverrides: { "image:z-image-turbo": true, "video:fixture": true } } });
  const paused = new RabiGlobalConfigStore(root).read().rabiLinkRelay;
  assert.deepEqual(publicRabiLinkRelayConfig(paused).modelCategoryScope, { asr: false, image: false });
  assert.equal(allowsRabiLinkSpeechModelRequest(paused, "/v1/audio/transcriptions"), false);
  assert.equal(rabiLinkModelSharingEnabled(paused, "workbench", "image:z-image-turbo"), false);
  assert.equal(rabiLinkModelSharingEnabled(paused, "workbench", "video:fixture"), true);
  const resumed = store.patch({ rabiLinkRelay: { modelCategoryScope: { asr: true } } }).rabiLinkRelay;
  assert.equal(rabiLinkModelSharingEnabled(resumed, "asr", "asr:asr-whisper-tiny"), true);
  assert.equal(rabiLinkModelSharingEnabled(resumed, "asr", "asr:asr-whisper-small"), false);
  assert.equal(resumed.modelCategoryScope?.image, false);
});

test("all model categories default to shared and saved overrides preserve their independent scope", t => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  const defaults = store.read().rabiLinkRelay;
  for (const category of rabiLinkModelCategories) {
    assert.equal(rabiLinkCategoryModelSharingEnabled(defaults, category, "api:fixture"), true);
  }
  assert.deepEqual(rabiLinkSpeechCatalogScope(defaults), ["tts", "asr", "speaker"]);
  store.patch({ rabiLinkRelay: {
    modelScope: { asr: false },
    modelCategoryScope: { search: false },
    modelOverrides: { "llm:cli:codex:fixture": false, "search:api:fixture": true, "speaker:fixture": true }
  } });
  const saved = new RabiGlobalConfigStore(root).read().rabiLinkRelay;
  assert.equal(rabiLinkCategoryModelSharingEnabled(saved, "llm", "cli:codex:fixture"), false);
  assert.equal(rabiLinkCategoryModelSharingEnabled(saved, "llm", "api:fixture"), true);
  assert.equal(rabiLinkCategoryModelSharingEnabled(saved, "search", "api:fixture"), false);
  assert.deepEqual(rabiLinkSpeechCatalogScope(saved), ["tts", "speaker"]);
  assert.equal(rabiLinkCategoryModelSharingEnabled({ ...saved, provideModelServices: false }, "speaker", "fixture"), false);
});

test("identity API applies model settings without restarting Routes or disclosing credentials", async t => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const globalConfig = new RabiGlobalConfigStore(root);
  globalConfig.patch({ rabiLinkRelay: { enabled: true, url: "https://relay.example.test", token: "private-fixture-token" } });
  let syncs = 0;
  const owner = createRabiApiOwner({
    globalConfig,
    syncRabiLinkRelay: async () => { syncs++; },
    runtimes: () => { assert.fail("Model policy changes should not mark Routes for restart."); }
  } as Partial<RabiApiContext> as RabiApiContext);
  const response = await owner.updateIdentity({ rabiLinkRelay: { provideModelServices: false, modelScope: { tts: false } } }, () => {});
  assert.equal(response.status, 200);
  assert.equal(syncs, 1);
  assert.doesNotMatch(JSON.stringify(response.body), /private-fixture-token/);
  const saved = new RabiGlobalConfigStore(root).read().rabiLinkRelay;
  assert.equal(saved.enabled, true);
  assert.equal(saved.token, "private-fixture-token");
  assert.equal(saved.provideModelServices, false);
  assert.deepEqual(saved.modelScope, { tts: false, asr: true, workbench: true });
});

test("retired service permissions are removed without changing identity, credentials or local data", t => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  store.patch({
    rabiName: "Saved PC",
    rabiLinkRelay: { enabled: true, url: "https://relay.example.test", token: "fixture-app-secret", deviceId: "saved-pc", claimWaitMs: 321, replyIdleTimeoutMs: 4321, speechServiceUrl: "http://127.0.0.1:54321" },
    webguiLan: { enabled: true, accessToken: randomUUID() },
    agentUploads: { maxFileMiB: 123 },
    performance: { enabled: true, retentionHours: 72 }
  });
  const owner = new DeviceIdentityOwner(root, { machineIdentity: () => "fixture-os-owner" });
  owner.ensureBound();
  const saved = JSON.parse(fs.readFileSync(store.configPath, "utf8"));
  const personaFile = path.join(root, "data", "roles", "fixture", "persona.md");
  const historyFile = path.join(root, "data", "history", "events.jsonl");
  for (const file of [personaFile, historyFile]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "fixture data\n");
  }
  const legacy = {
    ...saved,
    rabiLinkRelay: {
      ...saved.rabiLinkRelay,
      speechProxyEnabled: false,
      knowledgeBridge: { enabled: false, url: "invalid-retired-url", token: "fixture-retired-knowledge-secret", allowedRoles: ["fixture"], allowedTools: ["plan_list"], allowWrites: false, grants: "invalid-retired-grants" }
    }
  };
  fs.writeFileSync(store.configPath, JSON.stringify(legacy));
  const migrated = new RabiGlobalConfigStore(root);
  const persisted = JSON.parse(fs.readFileSync(store.configPath, "utf8"));
  assert.deepEqual(persisted, saved);
  assert.deepEqual(persisted[deviceIdentityConfigField], saved[deviceIdentityConfigField]);
  assert.deepEqual(new RabiGlobalConfigStore(root).read(), migrated.read());
  owner.assertStartup();
  assert.equal(fs.readFileSync(personaFile, "utf8"), "fixture data\n");
  assert.equal(fs.readFileSync(historyFile, "utf8"), "fixture data\n");
  const stalePatch = { deviceId: "renamed-pc", speechProxyEnabled: false, knowledgeBridge: legacy.rabiLinkRelay.knowledgeBridge };
  migrated.patch({ rabiLinkRelay: stalePatch });
  const updated = JSON.parse(fs.readFileSync(store.configPath, "utf8"));
  assert.equal("speechProxyEnabled" in updated.rabiLinkRelay, false);
  assert.equal("knowledgeBridge" in updated.rabiLinkRelay, false);
  assert.equal(updated.rabiLinkRelay.deviceId, "renamed-pc");
  assert.equal(updated.rabiLinkRelay.token, saved.rabiLinkRelay.token);
  assert.equal(updated.rabiGuid, saved.rabiGuid);
  assert.deepEqual(updated[deviceIdentityConfigField], saved[deviceIdentityConfigField]);
  const exposed = JSON.stringify(publicRabiLinkRelayConfig(legacy.rabiLinkRelay));
  assert.doesNotMatch(exposed, /fixture-app-secret|fixture-retired-knowledge-secret|knowledgeBridge|speechProxyEnabled|machineOwner/);
  assert.equal(JSON.parse(exposed).tokenConfigured, true);
});

test("LAN WebGUI access is persisted in the Rabi PC global config", () => {
  const store = new RabiGlobalConfigStore(tempRoot());
  const configured = store.patch({ webguiLan: { enabled: true, accessToken: "lan-secret" } });
  assert.deepEqual(configured.webguiLan, { enabled: true, accessToken: "lan-secret" });
  assert.deepEqual(new RabiGlobalConfigStore(store.rootDir).read().webguiLan, configured.webguiLan);
});

test("performance monitoring settings are normalized and persisted", () => {
  const store = new RabiGlobalConfigStore(tempRoot());
  const configured = store.patch({
    performance: {
      enabled: true,
      sampleIntervalMs: 100,
      retentionHours: 9999,
      maxDiskMb: 1,
      slowOperationMs: 20
    }
  });
  assert.deepEqual(configured.performance, {
    enabled: true,
    sampleIntervalMs: 1000,
    retentionHours: 720,
    maxDiskMb: 16,
    slowOperationMs: 100
  });
  assert.deepEqual(new RabiGlobalConfigStore(store.rootDir).read().performance, configured.performance);
});

test("legacy Relay config without enabled keeps its previous automatic behavior", () => {
  const rootDir = tempRoot();
  const configPath = path.join(rootDir, "data", "Config.json");
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({
    rabiGuid: "legacy-guid",
    rabiName: "Legacy PC",
    rabiLinkRelay: {
      url: "https://relay.example.test",
      token: "legacy-token",
      deviceId: "legacy-pc",
      claimWaitMs: 60000,
      replyIdleTimeoutMs: 60000
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  }, null, 2), "utf8");

  const config = new RabiGlobalConfigStore(rootDir).read();
  assert.equal(config.rabiLinkRelay.enabled, true);
});

test("request-time reads use the published memory snapshot until an explicit reload", () => {
  const rootDir = tempRoot();
  const store = new RabiGlobalConfigStore(rootDir);
  const published = store.patch({ rabiName: "Published PC" });
  const external = {
    ...published,
    rabiName: "External PC",
    updatedAt: "2026-09-01T00:00:00.000Z"
  };
  fs.writeFileSync(store.configPath, `${JSON.stringify(external, null, 2)}\n`, "utf8");

  assert.equal(store.read().rabiName, "Published PC");
  assert.equal(store.reload().rabiName, "External PC");

  fs.rmSync(store.configPath);
  assert.equal(store.read().rabiName, "External PC");
  assert.equal(fs.existsSync(store.configPath), false);
});

test("unrelated configuration persistence failure preserves current LAN admission and delivery", t => {
  const root = tempRoot(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  store.patch({ webguiLan: { enabled: true } });
  const before = store.read(), admission = store.getLanAgentAdmissionPolicy(), delivery = store.getLanAgentDeliveryPolicy();
  const raw = fs.readFileSync(store.configPath, "utf8");
  Object.defineProperty(store, "persist", { value() { throw new Error("fixture persist failure"); } });
  assert.throws(() => store.patch({ rabiName: "Rejected rename" }), /fixture persist failure/);
  assert.deepEqual(store.read(), before);
  assert.equal(fs.readFileSync(store.configPath, "utf8"), raw);
  assert.deepEqual(store.getLanAgentAdmissionPolicy(), admission);
  assert.deepEqual(store.getLanAgentDeliveryPolicy(), delivery);
});
test("unrelated writes do not use a connection publication marker", t => {
  const root = tempRoot(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  store.patch({ webguiLan: { enabled: true } });
  const admission = store.getLanAgentAdmissionPolicy();
  let calls = 0;
  Object.defineProperty(store, "markDeliveryPublicationPending", { value() { calls++; throw new Error("fixture intent failure"); } });
  assert.equal(store.patch({ rabiName: "Renamed without connection change" }).rabiName, "Renamed without connection change");
  assert.equal(calls, 0);
  assert.deepEqual(store.getLanAgentAdmissionPolicy(), admission);
});
test("a failed explicit connection disable still publishes its revocation fence", t => {
  const root = tempRoot(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  store.patch({ webguiLan: { enabled: true } });
  const before = store.read(), admission = store.getLanAgentAdmissionPolicy();
  Object.defineProperty(store, "persist", { value() { throw new Error("fixture security persist failure"); } });
  assert.throws(() => store.patch({ webguiLan: { enabled: false } }), /fixture security persist failure/);
  assert.deepEqual(store.read(), before);
  assert.equal(store.getLanAgentAdmissionPolicy().enabled, false);
  assert.notEqual(store.getLanAgentAdmissionPolicy().incarnation, admission.incarnation);
  const fence = JSON.parse(fs.readFileSync(path.join(root, "data", ".runtime", "lan-agent-delivery-policy.json"), "utf8"));
  assert.equal(fence.enabled, false);
});

test("a browser-token save failure does not revoke independent LAN Agent credentials", t => {
 const root=tempRoot();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new RabiGlobalConfigStore(root);
 store.patch({webguiLan:{enabled:true,accessToken:randomUUID()}});
 const before=store.read(),admission=store.getLanAgentAdmissionPolicy(),delivery=store.getLanAgentDeliveryPolicy();
 Object.defineProperty(store,"persist",{value(){throw Error("fixture token save failure");}});
 assert.throws(()=>store.patch({webguiLan:{accessToken:randomUUID()}}),/fixture token save failure/);
 assert.deepEqual(store.read(),before);assert.deepEqual(store.getLanAgentAdmissionPolicy(),admission);assert.deepEqual(store.getLanAgentDeliveryPolicy(),delivery);
});
test("a later unrelated patch preserves a disable that committed before publication failed", t => {
 const root=tempRoot();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new RabiGlobalConfigStore(root);store.patch({webguiLan:{enabled:true}});
 const admission=store.getLanAgentAdmissionPolicy(),persist=Reflect.get(store,"persist");let failOnce=true;
 Object.defineProperty(store,"persist",{value(...args:unknown[]){Reflect.apply(persist,store,args);if(failOnce){failOnce=false;throw Error("fixture after atomic write");}}});
 assert.throws(()=>store.patch({webguiLan:{enabled:false}}),/fixture after atomic write/);
 assert.equal(store.read().webguiLan.enabled,true);
 assert.equal(JSON.parse(fs.readFileSync(store.configPath,"utf8")).webguiLan.enabled,false);
 assert.equal(store.getLanAgentAdmissionPolicy().enabled,false);
 const updated=store.patch({rabiName:"Fixture rename after committed disable"});
 assert.equal(updated.webguiLan.enabled,false);
 assert.equal(JSON.parse(fs.readFileSync(store.configPath,"utf8")).webguiLan.enabled,false);
 assert.equal(store.getLanAgentAdmissionPolicy().enabled,false);
 assert.notEqual(store.getLanAgentAdmissionPolicy().incarnation,admission.incarnation);
});


test("Agent delivery mode defaults to steering and persists only valid choices", t => {
  const root = tempRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new RabiGlobalConfigStore(root);
  assert.equal(store.getAgentDeliveryMode(), "steer");
  const policy = store.getLanAgentDeliveryPolicy();
  assert.equal(store.patch({ agentDeliveryMode: "queue" }).agentDeliveryMode, "queue");
  assert.equal(new RabiGlobalConfigStore(root).getAgentDeliveryMode(), "queue");
  assert.deepEqual(store.getLanAgentDeliveryPolicy(), policy);
  assert.throws(() => store.patch({ agentDeliveryMode: "invalid" as "queue" }), /Use steer or queue/);
  const legacy = JSON.parse(fs.readFileSync(store.configPath, "utf8"));
  delete legacy.agentDeliveryMode;
  fs.writeFileSync(store.configPath, JSON.stringify(legacy));
  assert.equal(store.reload().agentDeliveryMode, "steer");
});
