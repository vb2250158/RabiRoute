import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import test from "node:test";
import { DesktopPetOwner, listDesktopPetPacks, type DesktopPetOwnerContext } from "./desktopPetRoutes.js";
import { createDesktopPetOperations } from "./desktopPetOperations.js";
import { parseDesktopPetPrimaryDisplay } from "./desktopPetDisplay.js";
import { DesktopSettingsStore } from "../../../../manager/desktopSettings.js";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import { LanAgentAuthority } from "../../../../manager/lanAgentAuthority.js";
import { evaluateLanAgentRequest, assertTrustedLanAgentPrincipal } from "../../../../manager/lanAgentRequestAccess.js";
import { markAuthenticatedConnectionRequest } from "../../../../manager/connectionRequestAccess.js";
import { registerLanAgentBodyGuard } from "../../../../manager/lanAgentBodyAuthority.js";

async function fixture(t: test.TestContext, options: Partial<DesktopPetOwnerContext> = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pet-operation-fixture-")), roleDir = path.join(root, "roles", "sample"), cacheRoot = path.join(root, "cache");
  await fs.mkdir(roleDir, { recursive: true });
  const settings = new DesktopSettingsStore(path.join(root, "settings.json"));
  const events: Array<{ event: string; data: unknown }> = [];
  const owner = new DesktopPetOwner({ resolveRoleDir: () => roleDir, settings, cacheRoot, publishEvent: (event, data) => { events.push({ event, data }); }, ...options });
  const registry = new ManagerPluginRouteRegistry(), definitions = createDesktopPetOperations(owner), registration = registry.registerOperations("pet-fixture", definitions);
  const authority = new LanAgentAuthority({ statePath: path.join(root, "authority.json") });
  const credential = authority.enroll(authority.issueBootstrapTicket().ticket, "pet-node");
  const server = http.createServer((request, response) => {
    if (evaluateLanAgentRequest(request, authority, true).kind !== "agent") { response.writeHead(401).end(); return; }
    markAuthenticatedConnectionRequest(request, () => { assertTrustedLanAgentPrincipal(request); });
    registerLanAgentBodyGuard(request, () => {});
    if (!registry.handle(request, new URL(request.url!, "http://fixture"), response)) response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { const retired = registration.dispose(); await Promise.all([retired, owner.stop()]); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); await fs.rm(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const send = (tail: string, method = "GET", body?: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; bytes: Buffer; json(): any }>((resolve, reject) => {
    const request = http.request(base + "/api/desktop-pet/roles/sample" + tail, { method, signal, headers: { authorization: "Bearer " + credential.token, "content-type": "text/plain", ...headers } }, response => {
      const chunks: Buffer[] = []; response.on("data", chunk => chunks.push(Buffer.from(chunk))); response.on("error", reject);
      response.on("end", () => { const bytes = Buffer.concat(chunks); resolve({ status: response.statusCode!, headers: response.headers, bytes, json: () => JSON.parse(bytes.toString()) }); });
    }); request.on("error", reject); request.setTimeout(10000, () => request.destroy(new Error("Controlled pet fixture request timed out."))); request.end(body === undefined ? undefined : Buffer.isBuffer(body) ? body : typeof body === "string" ? body : JSON.stringify(body));
  });
  return { root, roleDir, cacheRoot, settings, owner, registry, registration, definitions, authority, credential, send, events };
}

test("an enrolled empty node imports native bytes, reads binary assets and updates the original binding", async t => {
  const f = await fixture(t); assert.equal(f.definitions.length, 16); assert.equal(f.definitions.every(definition => definition.contract.exposure === "public"), true);
  const bytes = Buffer.from("GIF89a");
  const imported = await f.send("/packs/import?fileName=fixture.gif&packId=sample-pack&name=Fixture", "POST", bytes, { "content-type": "image/gif" });
  assert.equal(imported.status, 201); assert.equal(imported.json().data.pack.id, "sample-pack");
  const catalog = (await f.send("/packs?scope=runtime")).json(); assert.equal(catalog.data.packs[0].id, "sample-pack");
  const asset = await f.send("/packs/sample-pack/assets/idle.gif"); assert.equal(asset.status, 200); assert.equal(asset.headers["content-type"], "image/gif"); assert.deepEqual(asset.bytes, bytes); assert.equal(asset.headers["cache-control"], "private, max-age=3600");
  const binding = await f.send("", "PATCH", { personaId: "sample", enabled: true, packId: "sample-pack", scale: 0.75 }); assert.equal(binding.status, 200); assert.equal(binding.json().data.binding.scale, .75);
  const put = await f.send("", "PUT", { opacity: .6 }); assert.equal(put.status, 200); assert.equal(put.json().data.binding.scale, .75); assert.equal((await f.send("")).json().data.binding.opacity, .6);
  assert.equal(new DesktopSettingsStore(path.join(f.root, "settings.json")).read().pets.sample!.packId, "sample-pack");
  assert.equal((await f.send("/packs/import?fileName=fixture.gif&packId=sample-pack", "POST", bytes, { "content-type": "image/gif" })).status, 400);
  assert.ok(f.events.some(value => value.event === "desktop_pet_catalog_changed"));
});

test("the shared desktop pet display operation stays on its own session and active pet binding", async t => {
  const display = parseDesktopPetPrimaryDisplay([[0, 0, 1920, 1080], [0, 0, 1920, 1032]]);
  let reads = 0;
  const f = await fixture(t, { readPrimaryDisplay: async () => { reads++; return display; } });
  const route = "/display/primary";
  assert.equal((await f.send(route)).status, 409);
  f.settings.write({ pets: { sample: { enabled: true, packId: "fixture" } } });
  assert.equal((await f.send(route + "?sessionId=another-desktop")).status, 400);
  assert.equal((await f.send(route, "GET", undefined, { authorization: "Bearer foreign" })).status, 401);
  assert.equal((await f.owner.primaryDisplay("different-persona")).status, 409);
  assert.equal(reads, 0);
  const reply = await f.send(route);
  assert.equal(reply.status, 200);
  assert.equal(reply.headers["cache-control"], "no-store");
  assert.deepEqual(reply.json().data, { personaId: "sample", ...display });
  assert.equal(reads, 1);
});

test("say publishes local text once or queues persona speech, depending on the call", async t => {
  const played: Array<{ role: string; text: string; sessionId: string }> = [];
  const events: Array<{ personaId: string; id: string; text: string }> = [];
  const f = await fixture(t, {
    publishUtterance: utterance => { events.push(utterance); },
    playPersonaSpeech: async (role, text, sessionId) => {
      played.push({ role, text, sessionId });
      return "local-playback-job";
    }
  });
  const headers = { "content-type": "application/json" };
  assert.equal((await f.send("/say", "POST", { text: "Hello", tts: false }, headers)).status, 409);
  f.settings.write({ pets: { sample: { enabled: true, packId: "fixture" } } });
  assert.equal((await f.send("/speech-settings")).json().data.tts, false);
  assert.equal((await f.send("/say", "POST", { text: "Hello", tts: null }, headers)).status, 400);
  const silent = await f.send("/say", "POST", { text: " On the call. " }, headers);
  assert.equal(silent.status, 202);
  assert.equal(silent.json().data.status, "published");
  assert.deepEqual(played, []);
  assert.deepEqual(events, [{ personaId: "sample", id: silent.json().data.id, text: "On the call." }]);
  const setting = await f.send("/speech-settings", "PATCH", { tts: true }, headers);
  assert.equal(setting.status, 200, JSON.stringify(setting.json()));
  assert.equal((await f.send("/speech-settings")).json().data.tts, true);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.roleDir, "desktop-pet", "speech-settings.json"), "utf8")), { tts: true });
  const spoken = await f.send("/say", "POST", { text: "Read this." }, headers);
  assert.equal(spoken.status, 202);
  assert.equal(spoken.json().data.status, "queued");
  assert.equal(spoken.json().data.playbackJobId, "local-playback-job");
  assert.deepEqual(played, [{ role: "sample", text: "Read this.", sessionId: spoken.json().data.id }]);
  assert.equal(events.length, 1);
  assert.equal((await f.send("/say", "POST", { text: "Voice assistant already played it.", tts: false }, headers)).json().data.status, "published");
  assert.equal(played.length, 1);
  assert.equal((await f.send("/speech-settings")).json().data.tts, true);
});

test("dialogue and TTS transcript operations retain persona ownership and durable identity", async t => {
  const f = await fixture(t); await fs.mkdir(path.join(f.roleDir, "desktop-pet"), { recursive: true });
  await fs.writeFile(path.join(f.roleDir, "desktop-pet", "dialogue.json"), JSON.stringify({ schemaVersion: 1, personaId: "sample", openers: { hello: " Hello " }, fallbacks: {} }));
  assert.deepEqual((await f.send("/dialogue")).json().data.dialogue, { openers: { hello: "Hello" }, fallbacks: {} });
  const body = { personaId: "sample", voice: "sample", kind: "tts", id: "controlled-transcript", text: "Controlled fixture.", time: 12345 };
  assert.equal((await f.send("/transcripts", "POST", { ...body, voice: "other" })).status, 400);
  const created = await f.send("/transcripts", "POST", body); assert.equal(created.status, 200); assert.equal(created.json().data.appended, true);
  assert.equal((await f.send("/transcripts", "POST", body)).json().data.appended, false);
  assert.equal((await f.send("/transcripts", "POST", { ...body, text: "different" })).status, 400);
});

test("ASR uses the same persona transcript writer and original source/id without weakening TTS voice ownership", async t => {
  const f = await fixture(t);
  const body = { personaId: "sample", kind: "asr", source: "rabilink", id: "original-asr-id", text: "Original source transcript.", time: 12345 };
  assert.equal((await f.send("/transcripts", "POST", { ...body, personaId: "other" })).status, 400);
  assert.equal((await f.send("/transcripts", "POST", { ...body, source: "" })).status, 400);
  assert.equal((await f.send("/transcripts", "POST", body)).json().data.appended, true);
  assert.equal((await f.send("/transcripts", "POST", body)).json().data.appended, false);
  assert.equal((await f.send("/transcripts", "POST", { ...body, text: "conflicting replay" })).status, 400);
  const root = path.join(f.roleDir, "desktop-pet/transcripts/asr");
  const files = (await fs.readdir(root, { recursive: true })).filter(name => name.endsWith(".json"));
  assert.equal(files.length, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, files[0]!), "utf8")), { schemaVersion: 1, ...body });
  assert.equal((await f.send("/transcripts", "POST", { ...body, kind: "tts", voice: "other" })).status, 400);
});

test("motion runtime keeps the original claim token and generation-scoped receipt for an authenticated remote node", async t => {
  const f = await fixture(t); f.settings.write({ pets: { sample: { enabled: true, packId: "fixture" } } });
  const requestId = "fixture-motion-1", body = { requestId, target: { kind: "position", x: 10, y: 20 } }, headers = { "idempotency-key": requestId };
  assert.equal((await f.send("/motion", "POST", body, headers)).status, 202);
  const claimed = (await f.send("/motion/runtime", "POST", {})).json().data; assert.equal(claimed.status, "running"); assert.equal(typeof claimed.token, "string");
  assert.equal((await f.send("/motion/" + requestId)).json().data.token, undefined);
  const completed = { requestId, token: claimed.token, status: "succeeded", position: { x: 10, y: 20 }, destination: { x: 10, y: 20 } };
  assert.equal((await f.send("/motion/runtime", "POST", { ...completed, token: "wrong" })).status, 409);
  assert.equal((await f.send("/motion/runtime", "POST", completed)).status, 200);
  assert.equal((await f.send("/motion/" + requestId)).json().data.status, "succeeded");
  assert.equal((await f.send("/motion", "POST", body, headers)).status, 200);
});

test("catalog response timeout does not release the original worker lease during retirement", async t => {
  let release: (() => void) | undefined;
  t.after(() => release?.());
  const f = await fixture(t, { catalogQuery: async (_role, _dir, _cache, _options, _timeout, onReleased) => { release = onReleased; throw new Error("Controlled worker timeout."); } });
  const reply = await f.send("/packs"); assert.equal(reply.status, 503); assert.equal(f.owner.activeWorkerCount(), 1);
  let stopped = false; const stopping = f.owner.stop().then(() => { stopped = true; }); await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(stopped, false);
  assert.ok(release); release(); await stopping; assert.equal(f.owner.activeWorkerCount(), 0);
});

test("HTTP disconnect and registry retirement join the original catalog query through actual release", async t => {
  let release!: () => void, entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<ReturnType<typeof listDesktopPetPacks>>(resolve => { release = () => resolve({ personaId: "sample", packs: [], diagnostics: [] }); });
  t.after(() => release());
  const f = await fixture(t, { catalogQuery: async (_role, _dir, _cache, _options, _timeout, onReleased) => { entered(); try { return await gate; } finally { onReleased(); } } });
  const abort = new AbortController(), pending = f.send("/packs", "GET", undefined, {}, abort.signal).catch(() => null); await Promise.race([started, pending.then(() => { throw new Error("Pet fixture ended before owner entry."); })]); abort.abort(); await pending;
  let retired = false; const retiring = Promise.all([f.registration.dispose(), f.owner.stop()]).then(() => { retired = true; }); await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(retired, false);
  release(); await retiring; assert.equal(f.owner.activeWorkerCount(), 0);
});


test("plugin drains accepted parsing/operations before joining worker leases created during retirement", async () => {
  const { canonicalManagerPluginFixture } = await import("../../../../manager/canonicalManagerPlugin.fixture.js");
  const { createPluginTestHarness } = await import("@rabiroute/plugin-sdk");
  let owner!: DesktopPetOwner, finishOperation!: () => void, releaseWorker!: () => void;
  const operationGate = new Promise<void>(resolve => { finishOperation = resolve; });
  class ControlledOwner extends DesktopPetOwner {
    constructor(context: DesktopPetOwnerContext) {
      super({ ...context, catalogQuery: async (_r, _d, _c, _o, _t, onReleased) => { releaseWorker = onReleased; throw new Error("Controlled timeout."); } }); owner = this;
    }
  }
  const runtime = { DesktopPetOwner: ControlledOwner, createDesktopPetOperations, resolveRoleDir: () => "", managerPluginRoutes: { registerOperationsAsync: async () => ({ dispose: () => operationGate }) } };
  const { module, ports } = await canonicalManagerPluginFixture("desktop-pet", runtime);
  const harness = createPluginTestHarness({ services: [["host.manager.desktop-pet@2", ports]] });
  await harness.activate(module);
  let retired = false; const retirement = harness.dispose().then(() => { retired = true; });
  await assert.rejects(owner.queryCatalog("sample", "", "", {}, 1), /Controlled timeout/); assert.equal(owner.activeWorkerCount(), 1);
  finishOperation(); await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(retired, false);
  releaseWorker(); await retirement; assert.equal(retired, true); assert.equal(owner.activeWorkerCount(), 0);
});

test("missing native settings rejects binding and renderer writes before malformed JSON consumption", async t => {
  const f = await fixture(t, { settings: undefined });
  const binding = await f.send("", "PATCH", "not-json"); assert.equal(binding.status, 503);
  const motion = await f.send("/motion/runtime", "POST", "not-json"); assert.equal(motion.status, 503); assert.equal(motion.headers["cache-control"], "no-store");
});
