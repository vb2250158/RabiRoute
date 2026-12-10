import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { apiCatalogOpenApi } from "../../../../manager/apiOperationCatalog.js";
import { apiOperationPage } from "../../../io.rabiroute.manager.agent-communication/src/manager/apiDiscoveryIndex.js";
import { compileApiContract, validateApiOperationResult } from "../../../../manager/apiOperationContract.js";
import { createVideoOperations } from "./videoOperations.js";
import { createVideoRequestAccess } from "./videoRuntime.js";
import { ManagerEventHub } from "../../../../manager/managerEvents.js";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import { LanAgentAuthority } from "../../../../manager/lanAgentAuthority.js";
import { evaluateLanAgentRequest, assertTrustedLanAgentPrincipal } from "../../../../manager/lanAgentRequestAccess.js";
import { markAuthenticatedConnectionRequest } from "../../../../manager/connectionRequestAccess.js";
import { registerLanAgentBodyGuard } from "../../../../manager/lanAgentBodyAuthority.js";
import { localModelSettingsRequestAllowed } from "../../../../manager/speechModelSettingsAccess.js";
import { createExternalModelKeys } from "../../../../manager/externalModelKeys.js";
import { externalModelPrefix } from "../../../../../packages/rabi-api-contract/request.mjs";
const imageFixture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWP8DwQMQMDEAAUAPfgEADYYS7QAAAAASUVORK5CYII=", "base64");
// @ts-ignore Native plugin routes are packaged as ESM.
import { createExternalModelOperations } from "../../externalModelOperations.mjs";
// @ts-ignore Native plugin owners, exercised with controlled runtime drivers only.
import { VideoService } from "../../service.mjs";
// @ts-ignore Native plugin owner.
import { VideoModels } from "../../models.mjs";
// @ts-ignore Native plugin owner.
import { VideoAssets } from "../../assets.mjs";
// @ts-ignore Native plugin owner.
import { VideoProjects } from "../../projects.mjs";
// @ts-ignore Native plugin owner.
import { RemoteVideoCompute } from "../../remoteCompute.mjs";
// @ts-ignore Native plugin event source, with no state polling.
import { createVideoApiEvents, createVideoOperationsOwner } from "../../apiOwner.mjs";

// @ts-ignore Native field definitions are supplied by the current plugin activation.
import { createVideoContracts } from "../../contracts.mjs";
// @ts-ignore Native Workbench owner, with no external execution in this fixture.
import { WorkbenchRuns } from "../../workbenchRuns.mjs";

const bind = (server: http.Server) => new Promise<string>(resolve => server.listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port)));
const close = async (server: http.Server) => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); };
const connectionChanges = [
  { name: "work-disabled", denied: false, apply: (authority: LanAgentAuthority, credential: { nodeId: string; token: string }) => authority.setNodeEnabled(credential.nodeId, false, true) },
  { name: "work-toggle", denied: false, apply: (authority: LanAgentAuthority, credential: { nodeId: string; token: string }) => { authority.setNodeEnabled(credential.nodeId, false, true); authority.setNodeEnabled(credential.nodeId, true, false); } },
  { name: "credential-revoked", denied: true, apply: (authority: LanAgentAuthority, credential: { nodeId: string; token: string }) => authority.revokeNode(credential.nodeId) },
  { name: "credential-replaced-with-same-token", denied: true, apply: (authority: LanAgentAuthority, credential: { nodeId: string; token: string }) => { authority.revokeNode(credential.nodeId); const replacement = authority.enroll(authority.issueBootstrapTicket().ticket, credential.nodeId, credential.token.split(":")[2]); assert.equal(replacement.token, credential.token); } }
] as const;
async function fixture(t: test.TestContext, allowLoopback = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "video-contract-http-")), calls: unknown[] = [];
  const cleanup: Array<() => Promise<unknown>> = [], releases: Array<() => void> = [];
  t.after(async () => { for (const release of releases) release(); await Promise.allSettled(cleanup.map(dispose => dispose())); assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith("video-contract-http-")); await fs.rm(root, { recursive: true, force: true }); });
  const catalog = JSON.parse(await fs.readFile(new URL("../../catalog.json", import.meta.url), "utf8"));
  const model = catalog.models.find((row: any) => row.mode === "image"), events = createVideoApiEvents(catalog);
  cleanup.push(() => events.close());
  let pendingPeer: { entered(): void; closed(): void; respond?: () => void } | undefined;
  const provider = http.createServer((request, response) => {
    calls.push({ method: request.method, path: request.url }); const chunks: Buffer[] = [];
    const hold = pendingPeer; if (hold) { response.on("close", hold.closed); releases.push(() => response.destroy()); }
    request.on("data", chunk => chunks.push(Buffer.from(chunk))); request.on("end", () => {
      const respond = () => { response.setHeader("content-type", "application/json"); response.end(JSON.stringify({ nativePeer: true, metadata: { providerOwned: true }, frames: 7, method: request.method, path: request.url, ...(chunks.length ? { body: JSON.parse(Buffer.concat(chunks).toString()) } : {}) })); };
      if (hold) { hold.respond = respond; hold.entered(); } else respond();
    });
  });
  cleanup.push(() => close(provider)); const providerBase = await bind(provider); let alive = true;
  const runtime = { stateRoot: root, componentRoot: path.join(root, "component"), defaultModelRoot: path.join(root, "models"), readOnly: false,
    workbenchRuntimeRoot:path.join(root,"workbench-runtime"),machineId:"fixture-machine",generation:"fixture-generation",
    workbenchBindings:async()=>({workspaces:{fixture:{roots:{runtime:root,output:root,materials:root}}}}),
    requestAccess: createVideoRequestAccess, localSettingsAllowed: localModelSettingsRequestAllowed, alive: () => alive, installed: async () => true,
    sharedModelAllowed: (request: http.IncomingMessage, id: string) => request.headers["x-fixture-unshared-model"] !== id,
    validateModelRoot: async () => null, inspectAsset: async (_id: string, kind: string) => ({ width: 16, height: 16, ...(kind === "audio" ? { duration: 1, channels: 1 } : {}) }),
    start: async () => { throw new Error("No real inference process is permitted."); }, stop: async () => { alive = false; }, stopInstaller: async () => {}, stopMediaProbe: async () => {},
    install: async () => { throw new Error("No real installation is permitted."); },
    peerFetch: async (device: string, route: string, init: RequestInit) => { assert.equal(device, "owned-compute"); return fetch(providerBase + route, init); }
  };
  const service = new VideoService(runtime, catalog, (name: string, data: unknown) => events.publish(name, data)); cleanup.push(() => service.close()); await service.initialize();
  service.online = true; service.pump = () => {}; // Admit durable jobs without executing inference.
  const assets = new VideoAssets(runtime), computeAssets = new VideoAssets({ ...runtime, stateRoot: path.join(root, "compute") });
  service.assets = assets; service.computeAssets = computeAssets; service.remote = new RemoteVideoCompute(runtime, catalog, () => {}, service.jobs.values());
  const models = new VideoModels(runtime, catalog, () => events.publish("video.models", {})); cleanup.push(() => models.close()); await models.initialize(); const projects = new VideoProjects(runtime);
  const runs=new WorkbenchRuns(runtime,projects,service,()=>{});await runs.initialize();cleanup.push(()=>runs.close());
  const readJsonBody = <T>(request: http.IncomingMessage, limit: number): Promise<T> => new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0, failed = false;
    request.on("data", chunk => { if (failed) return; size += chunk.length; if (size > limit) { failed = true; reject(new Error("Original model body cap")); return; } chunks.push(Buffer.from(chunk)); });
    request.on("error", reject); request.on("end", () => { if (!failed) { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || "{}")); } catch (cause) { reject(cause); } } });
  });
  let streamCreated: (() => void) | undefined;
  const eventSource = { job: events.job, compute(access: ReturnType<typeof createVideoRequestAccess>) { const stream = events.compute(access); streamCreated?.(); return stream; } };
  const nativeContext = { contracts: createVideoContracts(catalog), runtime, catalog, service, models, assets, computeAssets, projects, runs, events: eventSource, readJsonBody };
  const owner = createVideoOperationsOwner(nativeContext);
  const bundle = createVideoOperations({ ...nativeContext, owner } as never);
  const registry = new ManagerPluginRouteRegistry(), operations = registry.registerOperations("video-fixture", bundle.operations); cleanup.push(() => operations.dispose());
  const proxies = registry.registerHttpProxies("video-fixture", bundle.proxies); cleanup.push(() => proxies.dispose());
  const authority = new LanAgentAuthority({ statePath: path.join(root, "node-authority.json") }), credential = authority.enroll(authority.issueBootstrapTicket().ticket, "empty-video-node");
  const server = http.createServer((request, response) => {
    const connection = evaluateLanAgentRequest(request, authority, true);
    if (connection.kind === "agent") {
      markAuthenticatedConnectionRequest(request, () => { assertTrustedLanAgentPrincipal(request); });
      registerLanAgentBodyGuard(request, () => {});
    } else if (connection.kind !== "unrelated" || !allowLoopback) {
      response.writeHead(403).end();
      return;
    }
    if (!registry.handle(request, new URL(request.url!, "http://fixture"), response)) response.writeHead(404).end();
  });
  cleanup.push(() => close(server)); const base = await bind(server);
  const request = (suffix: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => new Promise<Response>((resolve, reject) => {
    const encoded = body === undefined ? undefined : Buffer.isBuffer(body) || typeof body === "string" ? body : JSON.stringify(body);
    const route = suffix.startsWith("/api/") ? suffix : "/api/video" + suffix;
    const outgoing = http.request(base + route, { method, headers: { authorization: "Bearer " + credential.token, "content-type": "text/plain", ...(encoded === undefined ? {} : { "content-length": String(Buffer.byteLength(encoded)) }), ...headers } }, incoming => {
      const chunks: Buffer[] = []; incoming.on("data", chunk => chunks.push(Buffer.from(chunk))); incoming.on("error", reject); incoming.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode!, headers: incoming.headers as Record<string, string> })));
    }); outgoing.on("error", reject); outgoing.setTimeout(15000, () => outgoing.destroy(new Error("Owned video fixture timeout."))); outgoing.end(encoded);
  });
  const savedJob = async (compute = false) => {
    const id = randomUUID(), job = { id, model: model.id, status: "succeeded", createdAt: new Date().toISOString(), ...(compute ? { computeOnly: true } : {}), output: { filename: id + ".png", subfolder: "" } };
    await fs.mkdir(path.join(root, "provider-output"), { recursive: true }); await fs.writeFile(path.join(root, "provider-output", id + ".png"), "0123456789"); await service.save(job); service.jobs.set(id, job); return job;
  };
  const holdPeer = () => {
    let entered!: () => void, closed!: () => void; const started = new Promise<void>(resolve => { entered = resolve; }), finished = new Promise<void>(resolve => { closed = resolve; });
    const hold = { entered, closed, respond: undefined as (() => void) | undefined }; pendingPeer = hold;
    return { started, closed: finished, respond: () => { assert.ok(hold.respond); hold.respond(); } };
  };
  return { root, runtime, catalog, model, events, service, models, assets, computeAssets, projects, runs, bundle, registry, operations, proxies, authority, credential, base, request, savedJob, calls, releases, holdPeer, nativeContext, owner, setAlive: (value: boolean) => { alive = value; }, onStreamCreated: (callback: () => void) => { streamCreated = callback; } };
}

test("external keys manage expiry and isolate native model jobs, media and references", async t => {
  const fixtureState = await fixture(t, true);
  const { base, root, registry, nativeContext, owner, service } = fixtureState;
  const keyFile = path.join(root, "external-keys.json");
  const keys = createExternalModelKeys(() => keyFile);
  const workflow = "minimax_h3_lightx2v_no_pic";
  const videoModels = { listModels: async () => [{ id: "test-autodl", name: "AutoDL test", model: workflow }] };
  service.videoModels = videoModels;
  const localModel = fixtureState.catalog.models.find((row: { mode: string }) => row.mode !== "image").id;
  const imageModel = fixtureState.catalog.models.find((row: { mode: string }) => row.mode === "image").id;
  const modelSnapshot = { snapshot: async () => ({
    runtimeInstalled: true,
    models: [{ id: localModel, label: "Local video", installed: true }, { id: imageModel, label: "Local image", installed: true }]
  }) };
  const invocations: string[] = [];
  const inference = {
    catalog: async (guard: () => void) => {
      guard();
      return { models: ["llm", "tts", "asr", "search"].map(kind => ({
        id: "api:" + kind, name: kind, kind, ready: true, provider: "fixture"
      })), unavailableProviders: [] };
    },
    invoke: async (kind: string, command: { model: string }, _signal: AbortSignal, authorize: (id: string) => void) => {
      authorize(command.model);
      invocations.push(kind);
      return kind === "tts" ? Buffer.alloc(44) : { text: "fixture" };
    }
  };
  const routes = createExternalModelOperations({ ...nativeContext, owner, keys, videoModels, inference, models: modelSnapshot,
    assertReady() {}, endpoints: () => [], prefix: externalModelPrefix });
  const operations = registry.registerOperations("external-models-fixture", routes.operations);
  const proxies = registry.registerHttpProxies("external-models-fixture", routes.proxies);
  t.after(async () => { await operations.dispose(); await proxies.dispose(); });

  for (const query of ["图生视频", "首尾帧", "AutoDL 图生视频", "image to video"]) {
    const { items } = apiOperationPage(registry.catalogSnapshot(), { query }, 5);
    for (const operationId of ["manager.video.jobs.submit", "manager.video.model-api.submit"]) {
      const match = items.find(item => item.operationId === operationId);
      assert.ok(match, `${query}: ${operationId}`);
      assert.match(match.summary, /\{assetId\}.*firstFrame.*lastFrame.*AutoDL.*workflowId.*parameters.*自动转传/);
    }
  }

  const admin = base + "/api/model-services/api-management";
  const api = base + externalModelPrefix;
  const json = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const create = async (name: string, models: string[], expiresInDays: number | null) => {
    const result = await fetch(admin + "/keys", json({ name, models, expiresInDays }));
    assert.equal(result.status, 201, await result.clone().text());
    return result.json();
  };

  const beforeCreate = Date.now();
  const first = await create("AutoDL", ["api:test-autodl", localModel], 30);
  const firstExpiry = Date.parse(first.key.expiresAt);
  assert.ok(firstExpiry >= beforeCreate + 30 * 86_400_000 && firstExpiry <= Date.now() + 30 * 86_400_000);
  const second = await create("Local", [localModel], null);
  const auth = (apiKey: string) => ({ authorization: "Bearer " + apiKey });
  assert.equal((await fetch(api + "/models")).status, 401);
  const settings = await (await fetch(admin)).json();
  assert.equal(settings.keys.length, 2);
  assert.deepEqual(new Set(settings.models.map((model: { kind: string }) => model.kind)), new Set(["video", "image", "llm", "tts", "asr", "search"]));
  assert.ok(!JSON.stringify(settings).includes(first.apiKey));
  assert.ok(!(await fs.readFile(keyFile, "utf8")).includes(first.apiKey));
  const persisted = createExternalModelKeys(() => keyFile);
  assert.ok(await persisted.authenticate(auth(first.apiKey).authorization));
  const visible = await (await fetch(api + "/models", { headers: auth(second.apiKey) })).json();
  assert.deepEqual(visible.models.map((model: { id: string }) => model.id), [localModel]);
  const submit = (apiKey: string, body: object) => fetch(api + "/videos", {
    ...json(body), headers: { ...auth(apiKey), "content-type": "application/json", "idempotency-key": "same-key-for-both-clients",
      "x-rabilink-model-caller-ip": "192.0.2.42" }
  });
  const hostedCommand = { model: "api:test-autodl", prompt: "test", duration: 3, resolution: "480p竖" };
  assert.equal((await submit(second.apiKey, hostedCommand)).status, 403);
  const firstResponse = await submit(first.apiKey, hostedCommand);
  assert.equal(firstResponse.status, 202, await firstResponse.clone().text());
  const { id } = await firstResponse.json();
  const owned = service.jobs.get(id);
  assert.equal(owned.externalModelKeyId, first.key.id);
  assert.equal((await (await submit(first.apiKey, hostedCommand)).json()).id, id);
  assert.equal((await fetch(api + "/videos/" + id, { headers: auth(second.apiKey) })).status, 404);
  assert.equal((await fixtureState.request("/compute/jobs/" + id)).status, 404);
  const local = await submit(second.apiKey, { model: localModel, prompt: "test" });
  assert.equal(local.status, 202, await local.clone().text());
  const localId = (await local.json()).id;
  assert.notEqual(localId, id);
  Object.assign(owned, { status: "running", startedAt: new Date().toISOString(), progressStage: "采样",
    progressValue: 3, progressMax: 20, progressUnit: "步" });
  const activity = await fetch(admin + "/calls/active?source=api");
  assert.equal(activity.status, 200, await activity.clone().text());
  const live = await activity.json();
  assert.equal(live.items.find((row: { id: string }) => row.id === id).progressValue, 3);
  assert.equal(live.items.find((row: { id: string }) => row.id === localId).status, "queued");
  assert.ok(live.items.every((row: { callerIp?: string }) => !Object.hasOwn(row, "callerIp")));
  const mp4 = id + "-autodl.mp4";
  await fs.mkdir(path.join(root, "provider-output"), { recursive: true });
  await fs.writeFile(path.join(root, "provider-output", mp4), "0123456789");
  Object.assign(owned, { status: "succeeded", output: { filename: mp4, subfolder: "" } });
  const media = await fetch(api + "/videos/" + id + "/content", { headers: { ...auth(first.apiKey), range: "bytes=1-3" } });
  assert.equal(media.status, 206, await media.clone().text());
  assert.equal(await media.text(), "123");
  assert.equal((await fetch(api + "/videos/" + id + "/content", { headers: auth(second.apiKey) })).status, 404);
  const asset = await fetch(api + "/assets?kind=image", {
    method: "POST", headers: { ...auth(first.apiKey), "content-type": "image/png" }, body: imageFixture
  });
  assert.equal(asset.status, 201, await asset.clone().text());
  const { id: assetId } = await asset.json();
  assert.equal((await fixtureState.request("/compute/assets/" + assetId, "DELETE")).status, 404);
  Object.assign(owned, { references: [assetId], updatedAt: "2025-01-01T00:00:00.000Z" });
  service.lastComputeReap = 0;
  await service.reapCompute();
  assert.equal(owned.outputPurged, undefined, "old API output is retained when unlimited");
  const storage = await (await fetch(admin + "/media-storage")).json();
  assert.equal(storage.maxBytes, null);
  assert.equal(storage.usedBytes, 10 + imageFixture.length);
  const details = await (await fetch(admin + "/calls/" + id)).json();
  assert.equal(details.callerIp, "127.0.0.1");
  assert.equal(details.media, "available");
  assert.deepEqual(details.inputs, [{ id: assetId, kind: "image" }]);
  const referencePreview = await fetch(admin + "/calls/" + id + "/media/" + assetId);
  assert.equal(referencePreview.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await referencePreview.arrayBuffer()), imageFixture);
  const mediaPreview = await fetch(admin + "/calls/" + id + "/media", { headers: { range: "bytes=1-3" } });
  assert.equal(mediaPreview.status, 206);
  assert.equal(await mediaPreview.text(), "123");
  const filtered = await (await fetch(admin + "/calls?source=api&kind=video&status=succeeded&q=AutoDL")).json();
  assert.equal(filtered.items[0].callerIp, undefined);
  assert.deepEqual(filtered.items.map((row: { id: string }) => row.id), [id]);

  const beforeUpdate = Date.now();
  const updated = await fetch(admin + "/keys/" + first.key.id, json({ expiresInDays: 90 }, "PATCH"));
  assert.equal(updated.status, 200);
  const updatedExpiry = Date.parse((await updated.json()).expiresAt);
  assert.ok(updatedExpiry >= beforeUpdate + 90 * 86_400_000 && updatedExpiry <= Date.now() + 90 * 86_400_000);
  assert.equal((await fetch(admin + "/keys/" + first.key.id, json({ expiresInDays: 0 }, "PATCH"))).status, 400);
  await keys.update(first.key.id, new Date(Date.now() - 1).toISOString(), () => {});
  assert.equal((await fetch(api + "/models", { headers: auth(first.apiKey) })).status, 401);
  assert.equal((await fetch(admin + "/keys/" + first.key.id, json({ expiresInDays: null }, "PATCH"))).status, 200);
  assert.equal((await fetch(api + "/models", { headers: auth(first.apiKey) })).status, 200);
  assert.equal((await fetch(admin + "/keys/" + first.key.id, { method: "DELETE" })).status, 200);
  assert.equal((await fetch(api + "/videos/" + id, { headers: auth(first.apiKey) })).status, 401);
  const history = await fetch(admin + "/calls?source=api&limit=1");
  assert.equal(history.status, 200, await history.clone().text());
  const page = await history.json();
  assert.equal(page.items.length, 1);
  assert.ok(page.nextCursor);
  const next = await (await fetch(admin + "/calls?source=api&cursor=" + encodeURIComponent(page.nextCursor))).json();
  const calls = [...page.items, ...next.items];
  assert.equal(calls.length, 2);
  assert.equal(calls.find(row => row.id === id).caller, "AutoDL");
  assert.ok(!JSON.stringify(calls).includes(first.apiKey));
  assert.equal((await fetch(api + "/calls", { headers: auth(second.apiKey) })).status, 404);
  const modelKey = (await create("Multiple model types", ["api:llm", "api:tts", "api:asr", "api:search", imageModel], 30)).apiKey;
  const requestModel = (route: string, body: object, key = modelKey) => fetch(api + route, {
    ...json(body), headers: { ...auth(key), "content-type": "application/json" }
  });
  const chat = { model: "api:llm", messages: [{ role: "user", content: "fixture" }] };
  assert.equal((await requestModel("/chat/completions", chat, second.apiKey)).status, 403);
  assert.equal(invocations.length, 0);
  assert.equal((await (await requestModel("/chat/completions", chat)).json()).choices[0].message.content, "fixture");
  const speech = await requestModel("/audio/speech", { model: "api:tts", input: "fixture" });
  assert.equal(speech.status, 200, await speech.clone().text());
  assert.equal(speech.headers.get("content-type"), "audio/wav");
  const audio = new FormData();
  audio.set("model", "api:asr");
  audio.set("file", new Blob([Buffer.from("fixture")], { type: "audio/wav" }), "speech.wav");
  assert.equal((await (await fetch(api + "/audio/transcriptions", { method: "POST", headers: auth(modelKey), body: audio })).json()).text, "fixture");
  assert.equal((await requestModel("/search", { model: "api:search", query: "fixture" })).status, 200);
  assert.equal((await requestModel("/videos", { model: imageModel, prompt: "fixture" })).status, 400);
  assert.equal((await fetch(api + "/models", { headers: auth(modelKey) })).status, 200);
  assert.deepEqual(invocations, ["llm", "tts", "asr", "search"]);
});

test("original Video contracts and separate Workbench contracts register with public connection access", async t => {
  const f = await fixture(t), original = ({ contract }: { contract: { operationId: string } }) =>
    contract.operationId.startsWith("manager.video.") && !contract.operationId.startsWith("manager.video.workbench.");
  assert.equal(f.bundle.operations.filter(original).length, 25); assert.equal(f.bundle.proxies.filter(original).length, 10);
  assert.deepEqual(f.bundle.proxies.filter(row => !original(row)).map(row => row.contract.operationId), [
    "manager.workbench.project-resource-content", "manager.workbench.project-resource-upload",
    "manager.workbench.artifact-content", "manager.video.workbench.artifact-content",
    "manager.workbench.cli-result-file", "manager.video.workbench.cli-result-file",
    "manager.workbench.node-result-file", "manager.video.workbench.node-result-file",
    "manager.workbench.existing-audio", "manager.video.workbench.existing-audio",
  ]);
  const rows = f.registry.catalogSnapshot().operations;
  assert.equal(new Set(rows.map(row => row.contract.operationId)).size, rows.length);
  assert.ok(rows.every(row => row.contract.exposure === "public"));
  for (const path of ["/jobs/:mediaId", "/projects/:mediaId", "/assets/:mediaId"]) assert.ok(rows.some(row => row.contract.aliases?.includes("video:GET:/api/video" + path)));
  assert.equal((await f.request("/status")).status, 200); assert.equal((await f.request("/models/settings")).status, 200); assert.equal((await f.request("/compute/status")).status, 200);
});

test("Workbench projects accept raw resource uploads, list relative paths, and serve previews", async t => {
  const f = await fixture(t), id = randomUUID();
  const project = "/api/workbench/v2/projects/" + id;
  assert.equal((await f.request("/api/workbench/v2/projects", "POST", { id, title: "Resource fixture" })).status, 200);
  const folder = path.join(f.projects.projectDirectory(id), "resources");
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, ".upload-pending"), "staged");
  const emptyQuery = project + "/resources?path=resources&checkEmpty=1";
  assert.deepEqual(await f.request(emptyQuery).then(response => response.json()), { empty: true });
  assert.equal((await f.request(project + "/resources?path=..&checkEmpty=1")).status, 400);
  const upload = await f.request(project + "/resources/upload?" + new URLSearchParams({ name: "参考.txt" }), "POST",
    Buffer.from("fixture preview"), { "content-type": "application/octet-stream" });
  assert.equal(upload.status, 201, await upload.clone().text());
  const entry = await upload.json();
  assert.equal(entry.path, "resources/参考.txt");
  assert.deepEqual(await f.request(emptyQuery).then(response => response.json()), { empty: false });
  const listed = await f.request(project + "/resources?path=resources").then(response => response.json());
  assert.deepEqual(listed.entries, [entry]);
  const preview = await f.request(project + "/resources/content?" + new URLSearchParams({ path: entry.path }));
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get("content-type") ?? "", /^text\/plain/);
  assert.equal(await preview.text(), "fixture preview");
});

test("a disabled compute model is omitted from discovery and cannot start a new job", async t => {
  const f = await fixture(t);
  const headers = { "x-fixture-unshared-model": f.model.id, "idempotency-key": "model-sharing-disabled" };
  const catalog = await (await f.request("/compute/status", "GET", undefined, headers)).json();
  assert.deepEqual(catalog.models.map((model: { id: string }) => model.id), f.catalog.models.map((model: { id: string }) => model.id).filter((id: string) => id !== f.model.id));
  const denied = await f.request("/compute/jobs", "POST", { model: f.model.id, prompt: "fixture image" }, headers);
  assert.equal(denied.status, 403);
  assert.equal(f.service.jobs.size, 0);
  assert.ok((await (await f.request("/compute/status")).json()).models.some((model: { id: string }) => model.id === f.model.id));
});

test("direct CLI image submission admits the same trusted local request as model settings", async t => {
  const f = await fixture(t, true);
  const model = "cli:codex:default", payload = { model, prompt: "fixture image" };
  f.service.cli = { imageModel: async (id: string) => id === model };
  const init = { authorization: "", "idempotency-key": "cli-fixture-image" };
  const foreign = await f.request("/jobs", "POST", payload, { ...init, origin: "https://example.test" });
  assert.equal(foreign.status, 403);
  const submitted = await f.request("/jobs", "POST", payload, init);
  assert.equal(submitted.status, 202);
  assert.equal((await submitted.json()).mediaKind, "image");
});

test("Workbench CLI catalog registers the exact GET and serves only read-only discovery data", async t => {
  const f = await fixture(t, true);
  const operationId = "manager.video.workbench.cli-list", pathTemplate = "/api/video/v2/cli";
  const rows = f.registry.catalogSnapshot().operations;
  const matches = rows.map(row => row.contract).filter(contract =>
    contract.operationId === operationId || contract.pathTemplate === pathTemplate);
  assert.equal(matches.length, 1);
  const [contract] = matches;
  assert.equal(contract.operationId, operationId);
  assert.equal(contract.method, "GET");
  assert.equal(contract.pathTemplate, pathTemplate);
  assert.deepEqual(contract.aliases, ["video:GET:/api/video/v2/cli"]);
  assert.equal(contract.effects.mode, "native-read");
  assert.equal(contract.request.body?.kind, "none");
  assert.equal(rows.find(row => row.contract.operationId === operationId)?.discovery?.category?.id, "workbench-compatibility");
  const canonical = rows.find(row => row.contract.operationId === "manager.workbench.cli-list");
  assert.equal(canonical?.contract.pathTemplate, "/api/workbench/v2/cli");
  assert.equal(canonical?.discovery?.category?.id, "workbench");

  const catalog = { providers: [{ id: "codex", label: "Codex CLI", installUrl: "https://example.invalid/install",
    installed: true, ready: true, models: [{ id: "fixture-model", label: "Fixture Model" }] }] };
  const refreshes: boolean[] = [];
  t.mock.method(f.runs, "listCli", async (refresh: boolean) => {
    refreshes.push(refresh);
    return catalog;
  });
  f.runtime.readOnly = true;
  const local = await f.request("/api/workbench/v2/cli", "GET", undefined, { authorization: "", origin: f.base });
  const agent = await f.request("/v2/cli?refresh=1");
  for (const response of [local, agent]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), catalog);
  }
  assert.deepEqual(refreshes, [false, true]);
  assert.equal(f.runs.runs.size, 0);
  assert.deepEqual(f.calls, []);
});

test("Workbench search leads to the canvas node definition and usable Agent configuration examples", async t => {
  const f = await fixture(t);
  const snapshot = f.registry.catalogSnapshot();
  const operationId = "manager.workbench.definition";
  for (const query of ["工作台 模板画布 Agent 节点 CLI 模型直连", "工作台 调研节点", "canvas node types", "工作台 CLI 节点"]) {
    const page = apiOperationPage(snapshot, { query }, 5);
    assert.equal(page.items[0]?.operationId, operationId, query);
    assert.match(page.items[0].summary, /capabilities\.agent\.executionModes/);
  }
  const read = async (route: string, method = "GET", body?: unknown) => {
    const response = await f.request(route, method, body, { "content-type": "application/json" });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const definition = await read("/api/workbench/v2/definition");
  assert.deepEqual(await read("/v2/definition"), definition);
  const { session, cli, apiModel } = definition.capabilities.agent.executionModes;
  assert.equal(session.configExample.agentBindingKey, "example-agent");
  assert.deepEqual(cli.configExample.cli, { provider: "codex" });
  assert.equal(apiModel.configExample.apiModelId, "example-model");
  assert.equal(definition.capabilities.cli, undefined);
  assert.match(definition.capabilities.command.description, /toolKey/);
  const projectId = randomUUID();
  const project = await read("/api/workbench/v2/projects", "POST", { id: projectId, title: "Execution modes" });
  const route = `/api/workbench/v2/projects/${projectId}/canvases/${project.defaultCanvasId}`;
  const base = await read(route);
  const nodes = Object.entries(definition.capabilities.agent.executionModes).map(([id, mode]) => ({
    id, kind: "agent", title: id, config: (mode as { configExample: object }).configExample,
  }));
  const edited = { ...base, graph: { ...base.graph, nodes } };
  const saved = await read(route, "PATCH", { base, edited });
  assert.deepEqual(saved.graph.nodes, nodes);
  assert.equal(f.runs.runs.size, 0);
  assert.deepEqual(f.calls, []);
});

test("Workbench canonical and legacy routes share run state and stream published artifacts to LAN Agents", async t => {
  const f = await fixture(t, true);
  const projectId = randomUUID(), runId = randomUUID();
  const read = async (route: string, method = "GET", body?: unknown, status = 200, headers?: Record<string, string>) => {
    const response = await f.request(route, method, body, headers);
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const project = await read("/api/workbench/v2/projects", "POST", { id: projectId, title: "Published output" });
  const route = `/api/workbench/v2/projects/${projectId}/canvases/${project.defaultCanvasId}`;
  const canvas = await read(route);
  const publishedFileName = "result.custom-bin", hiddenFileName = "internal.custom-bin";
  canvas.workspaceBindingKey = "fixture";
  canvas.graph.nodes = [{
    id: "review", kind: "human", config: {}, requirements: [
      { key: "deliverable", root: "output", path: publishedFileName, type: "file", freshness: "produced", required: true },
      { key: "internal", root: "output", path: hiddenFileName, type: "file", freshness: "produced", required: true },
    ],
  }];
  canvas.outputs = [{ key: "final", nodeId: "review", artifactKey: "deliverable" }];
  const saved = await read(route, "PUT", canvas);
  assert.deepEqual(saved.outputs, canvas.outputs);
  assert.equal((await read(route + "/runs", "POST", { id: runId, revision: saved.revision }, 202)).id, runId);
  await f.runs.flights.get(runId);

  const canonical = `/api/workbench/v2/runs/${runId}`, legacy = `/v2/runs/${runId}`;
  const artifactList = canonical + "/artifacts";
  assert.deepEqual(await read(canonical + "/progress"), await read(legacy + "/progress"));
  assert.equal((await read(artifactList)).outputs[0].status, "pending");
  const waiting = await read(legacy);
  const bytes = Buffer.from([0, 42, 255, 128]);
  await Promise.all([
    fs.writeFile(path.join(f.root, publishedFileName), bytes),
    fs.writeFile(path.join(f.root, hiddenFileName), "internal"),
  ]);
  await read(canonical + "/complete", "POST", { nodeId: "review", attemptId: waiting.attempts.review.id, identity: "fixture reviewer" });
  await f.runs.flights.get(runId);
  const finished = await read(legacy);
  assert.equal(finished.state, "succeeded");
  const internal = finished.attempts.review.artifacts.find((artifact: { key: string }) => artifact.key === "internal");

  const direct = await read(artifactList, "GET", undefined, 200, { authorization: "", origin: f.base });
  const remote = await read(artifactList);
  const relay = await read(artifactList, "GET", undefined, 200, { authorization: "", "x-rabilink-tunnel-local": "1" });
  assert.equal(direct.runId, runId);
  assert.equal(direct.outputs.length, 1);
  assert.equal(direct.outputs[0].status, "available");
  const [localFile] = direct.outputs[0].files;
  const [remoteFile] = remote.outputs[0].files;
  assert.equal(remoteFile.fileName, publishedFileName);
  assert.equal(remoteFile.bytes, bytes.length);
  assert.equal(remoteFile.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(remoteFile.downloadPath, `${artifactList}/${remoteFile.artifactId}`);
  assert.equal(Object.hasOwn(remoteFile, "localPath"), false);
  assert.equal(Object.hasOwn(relay.outputs[0].files[0], "localPath"), false);
  assert.deepEqual(await fs.readFile(localFile.localPath), bytes);

  const downloaded = await f.request(remoteFile.downloadPath);
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get("content-type"), "application/octet-stream");
  assert.match(downloaded.headers.get("content-disposition") ?? "", /^attachment\b/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
  const ranged = await f.request(remoteFile.downloadPath, "GET", undefined, { range: "bytes=1-2" });
  assert.equal(ranged.status, 206);
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), bytes.subarray(1, 3));
  assert.equal((await f.request(artifactList + "/" + internal.artifactId)).status, 404);
  assert.equal((await f.request(legacy + "/artifacts?artifact=" + internal.artifactId)).status, 200);
});

test("CLI text operation accepts only provider, exact model and literal input", async t => {
  const f = await fixture(t);
  const received: unknown[] = [];
  f.runs.generateCliText = async (body: unknown) => { received.push(body); return { text: "fixture result" }; };
  const body = { provider: "codex", model: "fixture-variant", input: "fixture input" };
  const json = { "content-type": "application/json" };
  const denied = await f.request("/v2/cli/text", "POST", { ...body, cwd: "another-workspace" }, json);
  assert.equal(denied.status, 400);
  assert.deepEqual(received, []);
  const accepted = await f.request("/v2/cli/text", "POST", body, json);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { text: "fixture result" });
  assert.deepEqual(received, [body]);
});

test("Workbench CLI discovery rejects untrusted local origins and revoked Agent connections", async t => {
  const f = await fixture(t, true);
  let started!: () => void, finish!: () => void;
  const probeStarted = new Promise<void>(resolve => { started = resolve; });
  const probeFinished = new Promise<void>(resolve => { finish = resolve; });
  f.releases.push(finish);
  let holdProbe = false;
  const discovery = t.mock.method(f.runs, "listCli", async () => {
    if (holdProbe) {
      started();
      await probeFinished;
    }
    return { providers: [] };
  });
  const deniedHeaders: Record<string, string>[] = [
    { authorization: "", origin: "https://example.invalid", "sec-fetch-site": "cross-site" },
    { authorization: "", forwarded: "for=example.invalid" },
  ];
  for (const headers of deniedHeaders) {
    const rejected = await f.request("/v2/cli?refresh=1", "GET", undefined, headers);
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.get("cache-control"), "no-store");
    assert.equal(discovery.mock.callCount(), 0);
  }

  holdProbe = true;
  const response = f.request("/v2/cli?refresh=1");
  await Promise.race([probeStarted, response.then(reply => { throw new Error(`CLI discovery did not begin (HTTP ${reply.status}).`); })]);
  f.authority.revokeNode(f.credential.nodeId);
  finish();
  const revoked = await response;
  assert.equal(revoked.status, 403);
  assert.equal(Object.hasOwn(await revoked.json(), "providers"), false);
  assert.equal((await f.request("/v2/cli?refresh=1")).status, 403);
  assert.equal(discovery.mock.callCount(), 1);
});

test("native projects preserve original IDs, revisions, concurrent conflict and independent file readback", async t => {
  const f = await fixture(t), id = randomUUID(), value = { version: 1, active: "video", items: [{ id: "video", kind: "video", prompt: "owned fixture" }], drafts: [] };
  const created = await f.request("/projects", "POST", { id }); assert.equal(created.status, 200, await created.text()); assert.equal((await f.request("/projects", "POST", { id })).status, 200);
  const saved = await f.request("/projects/" + id, "PUT", { revision: 0, title: "Owned fixture", value }); assert.equal(saved.status, 200); assert.deepEqual(await saved.json(), { revision: 1 });
  assert.equal((await f.request("/projects/" + id, "PUT", { revision: 0, value })).status, 409);
  assert.equal((await new VideoProjects(f.runtime).read(id)).value.items[0].prompt, "owned fixture");
  f.runtime.readOnly = true; assert.equal((await f.request("/projects/" + id, "PUT", { revision: 1, value })).status, 423);
});

test("native raw uploads keep all media kinds and metadata/Range reads without invoking a decoder process", async t => {
  const f = await fixture(t);
  for (const kind of ["image", "video", "audio"]) {
    const bytes = kind === "image" ? imageFixture : Buffer.from("0123456789");
    const created = await f.request("/assets?kind=" + kind, "POST", bytes); assert.equal(created.status, 201); const asset = await created.json(); assert.equal(asset.kind, kind);
    const metadata = await f.request("/assets/" + asset.id + "?metadata=1"); assert.equal(metadata.status, 200); assert.equal((await metadata.json()).id, asset.id);
    const content = await f.request("/assets/" + asset.id, "GET", undefined, { range: "bytes=2-5" });
    assert.equal(content.status, 206);
    assert.equal(content.headers.get("content-range"), `bytes 2-5/${bytes.length}`);
    assert.deepEqual(Buffer.from(await content.arrayBuffer()), bytes.subarray(2, 6));
  }
});

test("native job admission and cancellation preserve durable idempotency and never execute inference", async t => {
  const f = await fixture(t), command = { model: f.model.id, prompt: "owned fixture", width: 512, height: 512, seed: 1 }, headers = { "idempotency-key": "owned-video-job-key" };
  const first = await f.request("/jobs", "POST", command, headers); assert.equal(first.status, 202, await first.clone().text()); const job = await first.json();
  const replay = await f.request("/jobs", "POST", command, headers); assert.equal((await replay.json()).id, job.id);
  assert.equal((await f.request("/jobs", "POST", { ...command, seed: 2 }, headers)).status, 409);
  assert.equal((await f.request("/jobs/" + job.id + "/cancel", "POST")).status, 200);
  const restored = new VideoService(f.runtime, f.catalog, () => {}); await restored.initialize(); assert.equal(restored.jobs.get(job.id).status, "cancelled"); await restored.close();
});

test("workspace and compute output routes keep native PNG Range, ownership and purged receipts", async t => {
  const f = await fixture(t), local = await f.savedJob(), compute = await f.savedJob(true);
  for (const [prefix, job] of [["", local], ["/compute", compute]] as const) {
    const reply = await f.request(prefix + "/jobs/" + job.id + "/image", "GET", undefined, { range: "bytes=-3" }); assert.equal(reply.status, 206); assert.equal(await reply.text(), "789"); assert.equal(reply.headers.get("content-type"), "image/png");
  }
  assert.equal((await f.request("/compute/jobs/" + local.id)).status, 404); assert.equal((await f.request("/jobs/" + compute.id)).status, 404);
  assert.equal((await f.request("/compute/jobs/" + compute.id, "DELETE")).status, 200); assert.equal((await f.request("/compute/jobs/" + compute.id + "/image")).status, 410); assert.equal(f.service.jobs.get(compute.id).outputPurged, true);
});

test("original selected-peer model JSON preserves conditional bodies and never falls back to local", async t => {
  const f = await fixture(t);
  for (const [suffix, method, body] of [["/models", "GET", undefined], ["/models/settings", "PATCH", { expectedRevision: 1, modelRoot: null }], ["/models/runtime", "POST", { remoteFixture: true }]] as const) {
    const response = await f.request(suffix + "?computeDeviceId=owned-compute", method, body); assert.equal(response.status, 200, await response.clone().text()); const value = await response.json(); assert.equal(value.nativePeer, true); assert.equal(value.method, method); assert.deepEqual(value.metadata, { providerOwned: true }); if (body) assert.deepEqual(value.body, body);
  }
  assert.equal(f.calls.length, 3); assert.equal((await f.request("/models?computeDeviceId=" + "x".repeat(201))).status, 400);
});

test("native compute SSE sends progress, finishes at terminal state and joins subscriptions on retirement", async t => {
  const f = await fixture(t), job = await f.savedJob(true);
  const finished = await f.request("/compute/jobs/" + job.id + "/events"); assert.equal(finished.status, 200); const finishedText = await finished.text(); assert.match(finishedText, /event: progress/); assert.ok(finishedText.includes(job.id)); assert.equal(f.events.active(), 0);
  let incoming!: http.IncomingMessage, outgoing!: http.ClientRequest;
  const first = await new Promise<string>((resolve, reject) => { outgoing = http.get(f.base + "/api/video/compute/events", { headers: { authorization: "Bearer " + f.credential.token } }, response => { incoming = response; response.on("error", () => {}); response.once("data", chunk => resolve(chunk.toString())); }); outgoing.on("error", reject); });
  assert.match(first, /event: compute/); assert.equal(f.events.active(), 1); await f.operations.dispose(); assert.equal(f.events.active(), 0); incoming.destroy(); outgoing.destroy();
});

for (const change of connectionChanges) test("queued native project save preserves the original connection after " + change.name, async t => {
  const f = await fixture(t), id = randomUUID(); await f.request("/projects", "POST", { id });
  let release!: () => void, entered!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; }); f.releases.push(release);
  let lockEntered!: () => void; const lockStarted = new Promise<void>(resolve => { lockEntered=resolve; });
  const held = f.projects.locked(`project:${id}`, undefined, async () => { lockEntered(); await gate; }); await lockStarted;
  const mutate = f.projects.mutate.bind(f.projects); f.projects.mutate = (...args: Parameters<typeof mutate>) => { entered(); return mutate(...args); };
  const pending = f.request("/projects/" + id, "PUT", { revision: 0, value: { version: 1, active: "video", items: [{ id: "video", kind: "video" }], drafts: [] } });
  await started; change.apply(f.authority,f.credential); release(); await held;
  const response = await pending; assert.equal(response.status, change.denied ? 403 : 200); const body=await response.json();
  if(change.denied) assert.equal(body.mutation ?? body.mutationOutcome, "not_started");
  assert.equal((await new VideoProjects(f.runtime).read(id)).revision, change.denied ? 0 : 1);
});

test("retiring an original media proxy joins a backpressured native file read", { timeout: 20000 }, async t => {
  const f=await fixture(t),id=randomUUID();await fs.mkdir(f.assets.root,{recursive:true});
  const bytes=8*1024*1024;await fs.writeFile(path.join(f.assets.root,id+".mp4"),Buffer.alloc(bytes,0x41));await fs.writeFile(path.join(f.assets.root,id+".json"),JSON.stringify({id,kind:"video",size:bytes}));
  let outgoing!:http.ClientRequest,incoming!:http.IncomingMessage,received=0;
  await new Promise<void>((resolve,reject)=>{outgoing=http.get(f.base+"/api/video/assets/"+id,{headers:{authorization:"Bearer "+f.credential.token}},response=>{incoming=response;response.on("error",()=>{});response.once("data",chunk=>{received+=chunk.length;response.pause();resolve();});});outgoing.on("error",reject);});
  assert.ok(received>0 && received<bytes);await f.proxies.dispose();assert.equal(f.proxies.activeOperationCount(),0);incoming.destroy();outgoing.destroy();
});

for (const change of connectionChanges) test("native SSE creation preserves the original connection after " + change.name, async t => {
  const f = await fixture(t); f.onStreamCreated(() => change.apply(f.authority,f.credential));
  if(change.denied) { const response = await f.request("/compute/events"); assert.equal(response.status, 403); assert.equal(f.events.active(), 0); return; }
  let outgoing!:http.ClientRequest,incoming!:http.IncomingMessage;
  const first=await new Promise<string>((resolve,reject)=>{outgoing=http.get(f.base+"/api/video/compute/events",{headers:{authorization:"Bearer "+f.credential.token}},response=>{incoming=response;assert.equal(response.statusCode,200);response.on("error",()=>{});response.once("data",chunk=>resolve(chunk.toString()));});outgoing.on("error",reject);});
  assert.match(first,/event: compute/);assert.equal(f.events.active(),1);await f.operations.dispose();assert.equal(f.events.active(),0);incoming.destroy();outgoing.destroy();
});

test("native model wildcard preserves raw prefix paths, arbitrary methods, original body rules and local 404", async t => {
  const f=await fixture(t);
  for(const [suffix,method,body] of [
    ["/modelsXYZ","GET",undefined], ["/models/extension/nested/%E4%B8%AD/%20","PROPFIND",undefined],
    ["/models/settings","PUT","ignored-not-json"], ["/models/custom/nested","POST",{ownedFixture:true}],
    ["/models/custom/nested","PATCH",{ownedFixture:"patch"}], ["/models/","DELETE","ignored-not-json"]
  ] as const) {
    const reply=await f.request(suffix+"?computeDeviceId=owned-compute",method,body);assert.equal(reply.status,200,method+" "+suffix+": "+await reply.clone().text());
    const value=await reply.json();assert.equal(value.path,"/api/video"+suffix);assert.equal(value.method,method);assert.deepEqual(value.metadata,{providerOwned:true});assert.equal(value.frames,7);
    assert.deepEqual(value.body,["POST","PATCH"].includes(method)?body:undefined);
  }
  // The authenticated connection preserves the native provider's raw path contract.
  const encoded = await f.request("/models/extension/%2F?computeDeviceId=owned-compute");
  assert.equal(encoded.status, 200);
  const nativeEncoded = await encoded.json();
  assert.equal(nativeEncoded.path, "/api/video/models/extension/%2F");
  assert.equal(nativeEncoded.method, "GET");
  const dispatched=f.calls.length;
  assert.equal((await f.request("/modelsXYZ")).status,404);assert.equal((await f.request("/models/settings","PUT","ignored")).status,404);
  assert.equal((await f.request("/models/custom?computeDeviceId=owned-compute","POST",{oversized:"x".repeat(4096)})).status,503);assert.equal(f.calls.length,dispatched);
  f.runtime.readOnly=true;assert.equal((await f.request("/models/custom?computeDeviceId=owned-compute","PROPFIND")).status,423);assert.equal(f.calls.length,dispatched);
});

test("native model exchange retirement cancels and joins an upstream pending before headers", { timeout: 20000 }, async t => {
  const f=await fixture(t),hold=f.holdPeer(),pending=f.request("/models/custom?computeDeviceId=owned-compute").catch(()=>undefined);
  await hold.started;await f.proxies.dispose();await hold.closed;await pending;assert.equal(f.proxies.activeOperationCount(),0);assert.equal(f.calls.length,1);
});

for (const change of connectionChanges) test("a dispatched native model mutation preserves its original outcome after " + change.name, async t => {
  const f=await fixture(t),hold=f.holdPeer(),pending=f.request("/models/custom?computeDeviceId=owned-compute","POST",{ownedFixture:true});
  await hold.started;change.apply(f.authority,f.credential);hold.respond();
  const response=await pending;assert.equal(response.status,change.denied?403:200);const body=await response.json();
  if(change.denied){assert.equal(body.mutationOutcome,"unknown");assert.equal(body.nativePeer,undefined);}else{assert.equal(body.nativePeer,true);assert.deepEqual(body.body,{ownedFixture:true});}
  assert.equal(f.calls.length,1);
});


test("Video discovery describes stable native fields, result DTOs and deferred native constraints without narrowing peer JSON", async t => {
  const f = await fixture(t), rows = f.registry.catalogSnapshot().operations;
  const contract = (name: string) => { const row = rows.find(row => row.contract.operationId === "manager.video." + name); assert.ok(row); return row.contract; };
  const schema = (name: string) => JSON.stringify(contract(name));
  for (const [name, fields] of [
    ["project.save", ["revision", "title", "value", "1000"]],
    ["jobs.submit", ["model", "prompt", "12000", "references", "quickGeneration", "Idempotency-Key"]],
    ["models.settings-save", ["modelRoot", "expectedRevision", "layout", "409"]],
    ["models.initialization", ["downloadBytes", "availableBytes", "canDownload", "relative"]],
    ["models.read", ["runtimeInstalled", "currentFile", "missingFiles"]],
    ["job.read", ["computeOutcome", "hasFirstFrame", "outputPurged", "progressStage"]]
  ] as const) for (const field of fields) assert.ok(schema(name).includes(field), name + ": " + field);
  for (const definition of f.bundle.operations.filter(row => row.contract.transport === "http")) {
    const response = Object.entries(definition.contract.responses).find(([status])=>/^2\d\d$/.test(status))?.[1];
    assert.ok(response?.schema && Object.keys(response.schema).some(key => key !== "description"), definition.contract.operationId);
  }
  const openapi = JSON.stringify((await apiCatalogOpenApi(f.registry.catalogSnapshot())));
  for (const field of ["expectedRevision", "progressMax", "effectiveModelRoot", "samplingSteps"]) assert.ok(openapi.includes(field));
});

test("Workbench discovery validates original HTTP project, canvas, media, run and log results",async t=>{
  const f=await fixture(t),id=randomUUID();
  const read=async(suffix:string,method="GET",body?:unknown,status=200)=>{const response=await f.request(suffix,method,body);assert.equal(response.status,status,await response.clone().text());return response.json();};
  const definition=await read("/v2/definition");assert.equal(definition.capabilities.agent.executable,true);
  const project=await read("/v2/projects","POST",{id,title:"Discovery fixture"}),canvasId=project.defaultCanvasId,prefix=`/v2/projects/${id}/canvases/${canvasId}`;
  const canvas=await read(prefix);canvas.workspaceBindingKey="fixture";canvas.extension={retained:true};canvas.graph.nodes=[{id:"review",kind:"human",config:{}}];
  const saved=await read(prefix,"PUT",canvas);assert.deepEqual(saved.extension,{retained:true});
  const list = await f.request(`/v2/projects/${id}/canvases`);
  assert.equal(list.status, 200);
  assert.match(list.headers.get("server-timing") ?? "", /project;dur=\d+, index;dur=\d+, query;dur=\d+, total;dur=\d+/);
  assert.equal((await list.json()).canvases[0].id, canvasId);
  const projects = await f.request("/projects");
  assert.match(projects.headers.get("server-timing") ?? "", /directories;dur=\d+, summaries;dur=\d+, total;dur=\d+/);
  const preview = await read(prefix + "/thumbnail?revision=" + saved.revision);
  assert.equal(preview.revision, saved.revision);
  assert.equal(preview.thumbnail.nodes[0].id, "review");
  assert.equal(Object.hasOwn(preview, "graph"), false);
  assert.equal((await read(prefix+"/editor")).value,null);assert.equal((await read(prefix+"/export")).id,canvasId);
  const liveText = await f.request(prefix + "/text-previews");
  assert.equal(liveText.status, 200);
  assert.equal(liveText.headers.get("cache-control"), "no-store");
  assert.deepEqual(await liveText.json(), { texts: {} });
  assert.equal((await read(`/v2/projects/${id}/index/rebuild`,"POST")).count,1);
  const runId=randomUUID(),run=await read(prefix+"/runs","POST",{id:runId,revision:saved.revision},202);assert.equal(run.id,runId);
  await f.runs.flights.get(runId);
  const waiting=await read(`/v2/runs/${runId}`);assert.equal(waiting.state,"waiting_human");
  const progress=await read(`/v2/runs/${runId}/progress`);
  assert.equal(progress.runId,runId);
  assert.equal(progress.remainingNodes,1);
  assert.deepEqual(progress.runningGroups,[]);
  assert.deepEqual(progress.waitingNodes,[{nodeId:"review",title:waiting.attempts.review.title,state:"waiting_human"}]);
  assert.equal((await read(prefix+"/runs")).runs[0].id,runId);assert.ok(Array.isArray((await read(`/v2/runs/${runId}/logs`)).entries));
  const finished=await read(`/v2/runs/${runId}/complete`,"POST",{nodeId:"review",attemptId:waiting.attempts.review.id,identity:"fixture reviewer",evidence:{reviewed:true}});assert.equal(finished.attempts.review.state,"succeeded");
  await f.runs.flights.get(runId);assert.equal((await read(`/v2/runs/${runId}`)).state,"succeeded");
  const contract=f.bundle.operations.find(row=>row.contract.operationId==="manager.video.workbench.canvas-read")!;
  assert.doesNotThrow(()=>validateApiOperationResult(compileApiContract(contract),{status:200,body:saved}));
  assert.throws(()=>validateApiOperationResult(compileApiContract(contract),{status:200,body:{...saved,revision:"wrong"}}));
  const patch = async (edited: unknown, status = 200) => {
    const response = await f.request(prefix, "PATCH", { base: saved, edited }, { "content-type": "application/json" });
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const renamed = await patch({ ...saved, name: "Agent title" });
  const concurrent = await patch({ ...saved, graph: { ...saved.graph, nodes: [{ ...saved.graph.nodes[0], layout: { x: 90, y: 40 } }] } });
  assert.equal(concurrent.revision, renamed.revision + 1);
  assert.equal(concurrent.name, "Agent title");
  assert.equal(concurrent.graph.nodes[0].layout.x, 90);
  assert.match((await patch({ ...saved, name: "Conflicting title" }, 409)).message, /name/);
  assert.deepEqual(await read(prefix), concurrent);
});

test("project native coercion, ignored root fields and opaque canvas data survive the same registered JSON parser", async t => {
  const f = await fixture(t), id = randomUUID();
  const created = await f.request("/projects", "POST", { id: [id], ignored: true }); assert.equal(created.status, 200); assert.deepEqual((await created.json()).id, [id]);
  const value = { version: 1, active: "v", items: [{ id: "v", kind: "video", providerExtension: [null, 7] }], drafts: [null, "opaque", { future: true }], futureCanvas: { retained: true } };
  let result = await f.request("/projects/" + id, "PUT", { revision: 0, title: "   " + "t".repeat(120) + "  ", value, ignored: [1] }); assert.equal(result.status, 200);
  const restored = await (await f.request("/projects/" + id)).json(); assert.equal(restored.title, "t".repeat(100)); assert.deepEqual(restored.value, value);
  result = await f.request("/projects/" + id, "PUT", { revision: 1, title: 9, value }); assert.equal(result.status, 200);
  assert.equal((await (await f.request("/projects/" + id)).json()).title, restored.title);
  const invalid = await f.request("/projects/" + id, "PUT", { revision: "2", value }); assert.equal(invalid.status, 409); assert.deepEqual(await invalid.json(), { message: "项目已被另一页面更新，请保留当前编辑后重新打开项目。" });
  for (const invalidId of [null, [], {}]) { const response = await f.request("/projects", "POST", { id: invalidId }); assert.equal(response.status, 404); assert.deepEqual(await response.json(), { message: "项目不存在。" }); }
});

test("native job nullish defaults and exact rejection messages remain owned by the shared command definition", async t => {
  const f = await fixture(t), command = { model: f.model.id, prompt: "  owned prompt  ", width: null, height: null, seed: null };
  const response = await f.request("/jobs", "POST", command, { "idempotency-key": "schema-null-defaults" }); assert.equal(response.status, 202); const job = await response.json();
  assert.equal(job.prompt, "owned prompt"); assert.equal(job.width, f.model.width); assert.equal(job.height, f.model.height); assert.equal(job.seed, 1);
  for (const [body, message] of [[{ ...command, providerExtra: true }, "请求包含不支持的参数。"], [{ ...command, prompt: " " }, "提示词须为 1–12000 个字符。"], [[], "请求必须是 JSON 对象。"], [null, "请求必须是 JSON 对象。"]] as const) {
    const invalid = await f.request("/jobs", "POST", JSON.stringify(body), { "idempotency-key": "schema-invalid-body" }); assert.equal(invalid.status, 400); assert.deepEqual(await invalid.json(), { message });
  }
});

test("native local settings keep revision and unknown-field 409 while selected-peer bodies retain arbitrary shapes", async t => {
  const f = await fixture(t); f.setAlive(false);
  for (const body of [{ modelRoot: null, expectedRevision: 0, unknown: true }, { modelRoot: null, expectedRevision: "0" }, {}, [], null]) {
    const response = await f.request("/models/settings", "PATCH", JSON.stringify(body)); assert.equal(response.status, 409); assert.deepEqual(await response.json(), { message: "目录设置已改变，请刷新后重试。" });
  }
  const invalidLayout = await f.request("/models/settings", "PATCH", { modelRoot: null, expectedRevision: 0, layout: "other" }); assert.equal(invalidLayout.status, 400); assert.deepEqual(await invalidLayout.json(), { message: "模型目录布局无效。" });
  const accepted = await f.request("/models/settings", "PATCH", { modelRoot: { originalDriverValue: true }, expectedRevision: 0, layout: "categorized" }); assert.equal(accepted.status, 200); assert.equal((await accepted.json()).layout, "flat");
  const initialization = await f.request("/models/initialize", "POST", { expectedRevision: 1, unknown: true }); assert.equal(initialization.status, 409); assert.deepEqual(await initialization.json(), { message: "模型目录已改变，请重新查看下载空间。" });
  for (const body of [{ providerOption: { arbitrary: [null, true] }, expectedRevision: "provider-owned" }, [1, 2], null]) {
    const response = await f.request("/models/settings?computeDeviceId=owned-compute", "PATCH", JSON.stringify(body)); assert.equal(response.status, 200); assert.deepEqual((await response.json()).body, body);
  }
});

test('native material import and dated trigger expose one discoverable idempotent receipt',async t=>{
 const f=await fixture(t),projectId=randomUUID(),canvasId=randomUUID(),triggerId=randomUUID();
 const created=await f.request('/v2/projects','POST',{id:projectId,title:'Bundle fixture'});assert.equal(created.status,200);
 const source={version:2,name:'Bundle template',workspaceBindingKey:'fixture',variables:[],graph:{nodes:[{id:'human',kind:'human',config:{}}],edges:[],groups:[]}};
 const imported=await f.request('/v2/projects/'+projectId+'/canvases/import','POST',{id:canvasId,source,materials:[{path:'materials/brief.txt',base64:Buffer.from('native bundle').toString('base64')}]});assert.equal(imported.status,200,await imported.clone().text());
 const root='/v2/projects/'+projectId+'/canvases/'+canvasId;
 const accepted=await f.request(root+'/trigger','POST',{id:triggerId,date:'2026-11-17'});assert.equal(accepted.status,202,await accepted.clone().text());const first=await accepted.json();
 const queried=await f.request(root+'/triggers/'+triggerId);assert.equal(queried.status,200);assert.equal((await queried.json()).run.id,first.run.id);
 const replay=await f.request(root+'/trigger','POST',{id:triggerId,date:'2026-11-17'});assert.equal(replay.status,202);assert.equal((await replay.json()).run.id,first.run.id);
 const material=path.join(f.root,'projects',projectId,'canvases',canvasId,'materials','brief.txt');assert.equal(await fs.readFile(material,'utf8'),'native bundle');
 assert.ok(f.registry.catalogSnapshot().operations.some(row=>row.contract.operationId==='manager.video.workbench.trigger-read'));
});

test('native Manager event stream resumes an accepted Agent and retires without a subscriber leak',async t=>{
 const f=await fixture(t),hub=new ManagerEventHub();let responded=false,sends=0,finish!:()=>void;
 const completed=new Promise<void>(resolve=>{finish=resolve;});
 Object.assign(f.runtime,{agentTasks:{events:()=>hub.open(),send:async()=>{sends++;return{};},inspect:async()=>({request:responded?{id:'request',status:'responded',response:{by:{threadId:'exact-target',agentAdapter:'test'},result:JSON.stringify({status:'succeeded'})}}:{status:'awaiting_response'}})}});
 f.runs.publish=(_name:string,event:{state:string})=>{if(event.state==='succeeded')finish();};f.runs.observeAgentEvents();assert.equal(hub.activeSubscriberCount(),1);
 await fs.writeFile(path.join(f.root,'brief.txt'),'Native Agent event fixture');
 const project=await f.projects.createProjectV2({id:randomUUID()}),canvas=await f.projects.readCanvas(project.id,project.defaultCanvasId);
 const saved=await f.projects.saveCanvas(project.id,canvas.id,{...canvas,workspaceBindingKey:'fixture',graph:{nodes:[{id:'agent',kind:'agent',config:{target:{threadId:'exact-target',agentAdapter:'test'},source:{sourceThreadId:'source',sourceAgentType:'codex'},briefRef:{root:'materials',path:'brief.txt'}}}],edges:[],groups:[]}});
 const original=await f.runs.start(project.id,canvas.id,{id:randomUUID(),revision:saved.revision});await f.runs.flights.get(original.id);
 responded=true;hub.publish('agent_requests_changed',{requestId:'request',status:'responded'});
 let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([completed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Agent event was not consumed')),2000);})]);}finally{clearTimeout(timer);}
 assert.equal((await f.runs.read(original.id)).state,'succeeded');assert.equal(sends,1);
 await f.runs.close();assert.equal(hub.activeSubscriberCount(),0);
});
