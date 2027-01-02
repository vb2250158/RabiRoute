import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import type { AgentAdapterProvider } from "@rabiroute/plugin-sdk";
import { listenManagerEndpoint } from "../managerEndpointPolicy.js";
import { GenerationRuntime } from "../plugin-kernel/generationRuntime.js";
import { createVoiceAssistantHostAccess } from "./voiceAssistantHostAccess.js";
import { createOwnedServiceAgentSender } from "./ownedServiceAgentSender.js";
import { ManagerPluginRouteRegistry } from "./managerPluginRouteRegistry.js";
import { localModelSettingsRequestAllowed } from "./speechModelSettingsAccess.js";
// @ts-expect-error The plugin exports operation definitions from ESM source.
import { createVoiceAssistantOperations } from "../plugins/io.rabiroute.manager.voice-assistant/src/operations.mjs";
// @ts-expect-error The formal ESM builder is also the CLI implementation.
import { buildPluginPackages } from "../../scripts/build-plugin-packages.mjs";

// The process that dlopens koffi.node must exit before its fixture can be removed.
async function activateReadOnlyPackage(directory: string, packageRoot: string) {
  const module = await import(pathToFileURL(path.join(packageRoot, "manager.mjs")).href);
  const manifest = JSON.parse(await fs.readFile(path.join(packageRoot, "rabi.plugin.json"), "utf8"));
  const applicationIdentity = { applicationGenerationId: "isolated-app", managerInstanceId: "isolated-manager" };
  let endpointCalls = 0, dispatches = 0, registrations = 0, disposedRegistrations = 0;
  const access = createVoiceAssistantHostAccess({ readOnly: () => true, assertActive() {}, deliveryAuthorityId: () => "isolated-local-authority" });
  const sender = createOwnedServiceAgentSender({ providers: () => [], deliveryAuthorityId: access.deliveryAuthorityId,
    assertCurrent: access.assertSendAllowed, async dispatch() { dispatches++; throw Error("unexpected dispatch"); } });
  const operations: any[] = [];
  const ports: Record<string, unknown> = {
    "manager.core@1": {}, "manager.persona@1": {}, "manager.speech@1": { speechControl: {} },
    "host.agent-adapters@1": { environment: { RABIROUTE_STATE_ROOT: path.join(directory, "state") },
      async prepareModules(ids: string[]) { assert.deepEqual(ids, ["manager/speechModelSettingsAccess"]); },
      module(id: string) { assert.equal(id, "manager/speechModelSettingsAccess"); return { localModelSettingsRequestAllowed }; },
      manager: { readOnly: () => true, publishManagerEvent() {} } },
    "host.manager.rabilink-relay@2": { managerReadOnly: true, activePeerRuntime: undefined },
    "host.manager.operations@1": { async registerOperationsAsync(items: any[]) { registrations++; operations.push(...items); return { dispose() { disposedRegistrations++; } }; } },
    "host.manager.voice-assistant@2": { deliveryAuthorityId: access.deliveryAuthorityId, bindAgentSender: sender.bind, endpoint() { endpointCalls++; throw Error("unexpected manager access"); } }
  };
  const runtime = new GenerationRuntime({ host: "manager", applicationIdentity, readyRequires: ["manager.voice-assistant@1"],
    hostServices: Object.entries(ports).map(([capability, value]) => ({ capability, value })), executor: { async prepare() { return module; } } });
  try {
    const result = await runtime.switch([{ instanceId: "manager:voice-assistant", manifest, revision: "readonly-fixture", config: {}, entry: { execution: "in_process", path: path.join(packageRoot, "manager.mjs") } }]);
    assert.equal(result.generation.readiness.state, "ready");
    const record = result.generation.records[0]!;
    assert.equal(record.status, "active", JSON.stringify(record.error));
    assert.equal(record.identity.applicationGenerationId, applicationIdentity.applicationGenerationId);
    assert.equal(record.identity.managerInstanceId, applicationIdentity.managerInstanceId);
    assert.equal(record.identity.version, manifest.version);
    const voice = result.generation.services.services.get("manager.voice-assistant@1")!.value as { command(request: unknown): Promise<unknown> };
    for (const action of ["text", "start", "settings", "credential", "test-playback", "run-checks"])
      await assert.rejects(voice.command({ action, text: "fixture" }), /ASSISTANT_READ_ONLY/);
    const provider = result.generation.services.services.get("agent.adapter.voice-assistant@1")!.value as AgentAdapterProvider;
    await assert.rejects(provider.invoke("deliver", { envelope: { id: "blocked", text: "fixture" }, binding: { sessionId: "unopened" } }), /ASSISTANT_READ_ONLY/);
    for (const action of ["send", "reconcile_delivery"] as const)
      await assert.rejects(sender.bind(provider)({ action, agentAdapter: "voice-assistant", threadId: "target", prompt: "fixture" }, "unopened"), /admission is unavailable/);
    assert.equal(registrations, 1);
    assert.deepEqual(operations.map(operation => operation.contract.operationId).sort(), [
      "manager.model-services.api-models.read",
      "manager.model-services.api-models.save",
      "manager.model-services.assistant-selection.save",
      "manager.model-services.autodl-speech",
      "manager.model-services.codex-batch",
      "manager.model-services.codex-batch.current",
      "manager.model-services.codex-batch.events",
      "manager.model-services.codex-batch.start",
      "manager.model-services.codex-batch.stop",
      "manager.model-services.codex-desktop-account.read",
      "manager.model-services.codex-desktop-account.switch",
      "manager.model-services.codex-desktop-auto-switch.read",
      "manager.model-services.codex-desktop-auto-switch.update",
      "manager.model-services.codex-image",
      "manager.model-services.codex-pelican-history.read",
      "manager.model-services.codex-pelican-history.save",
      "manager.model-services.codex-subscription-accounts.add",
      "manager.model-services.codex-subscription-accounts.note-read",
      "manager.model-services.codex-subscription-accounts.note-save",
      "manager.model-services.codex-subscription-accounts.read",
      "manager.model-services.codex-subscription-accounts.remove",
      "manager.model-services.codex-subscription-quota.read",
      "manager.model-services.codex-sync.allow",
      "manager.model-services.codex-sync.apply",
      "manager.model-services.codex-sync.begin",
      "manager.model-services.codex-sync.cancel",
      "manager.model-services.codex-sync.claim",
      "manager.model-services.codex-sync.finish",
      "manager.model-services.codex-sync.offer",
      "manager.model-services.codex-sync.run",
      "manager.model-services.generate-text",
      "manager.model-services.invoke-ark",
      "manager.model-services.models.read",
      "manager.model-services.provider-quota.credentials.save",
      "manager.model-services.provider-quota.read",
      "manager.model-services.search",
      "manager.model-services.shared.read",
      "manager.model-services.subscription-login.update",
      "manager.model-services.synthesize",
      "manager.model-services.transcribe",
      "manager.model-services.transfer.catalog",
      "manager.model-services.transfer.claim",
      "manager.model-services.transfer.import",
      "manager.model-services.transfer.list",
      "manager.model-services.transfer.mobile.list",
      "manager.model-services.transfer.mobile.send",
      "manager.model-services.transfer.receive",
      "manager.model-services.transfer.send",
      "manager.model-services.usage.read",
      "manager.model-services.workbuddy-accounts.read",
      "manager.model-services.workbuddy-accounts.update",
      "manager.voice-assistant.command",
      "manager.voice-assistant.messages",
      "manager.voice-assistant.mobile-asr",
      "manager.voice-assistant.mobile-transcribe",
      "manager.voice-assistant.mobile-tts",
      "manager.voice-assistant.scan",
      "manager.voice-assistant.state",
    ]);
    const untouchedAudio = { [Symbol.asyncIterator]() { assert.fail("read-only activation consumed audio"); } };
    const transfer = operations.find(item => item.contract.operationId === "manager.model-services.transfer.import");
    const blockedTransfer = await transfer.handler({ request: {
      socket: { remoteAddress: "127.0.0.1" },
      headers: { host: "localhost", "x-rabiroute-expected-application-generation-id": applicationIdentity.applicationGenerationId,
        "x-rabiroute-expected-manager-instance-id": applicationIdentity.managerInstanceId }
    }, body: { kind: "llm", deviceId: "test-pc", id: "fixture" } });
    assert.equal(blockedTransfer.status, 503, JSON.stringify(blockedTransfer.body));
    assert.equal(blockedTransfer.body.message, "MODEL_SERVICE_TRANSFER_UNAVAILABLE");
    for (const action of ["allow", "run"]) {
      const sync = operations.find(item => item.contract.operationId === "manager.model-services.codex-sync." + action);
      const blocked = await sync.handler({ request: {
        socket: { remoteAddress: "127.0.0.1" },
        headers: { host: "localhost", "x-rabiroute-expected-application-generation-id": applicationIdentity.applicationGenerationId,
          "x-rabiroute-expected-manager-instance-id": applicationIdentity.managerInstanceId }
      }, body: { deviceId: "test-pc" } });
      assert.equal(blocked.status, 503);
      assert.equal(blocked.body.message, "MODEL_SERVICE_SYNC_UNAVAILABLE");
    }
    const start = operations.find(item => item.contract.operationId === "manager.model-services.codex-batch.start");
    const blockedBatch = await start.handler({ request: {
      socket: { remoteAddress: "127.0.0.1" }, headers: { host: "localhost" }
    } });
    assert.equal(blockedBatch.body.message, "ASSISTANT_READ_ONLY");
    for (const [name, body] of [["mobile-asr", untouchedAudio], ["mobile-transcribe", Buffer.alloc(0)]] as const) {
      const operation = operations.find(item => item.contract.operationId === `manager.voice-assistant.${name}`);
      const blocked = await operation.handler({
        body,
        query: { sessionId: "unopened", ...(name === "mobile-transcribe" ? { source: "local" } : {}) },
      });
      assert.equal(blocked.status, 409);
      assert.deepEqual(blocked.body, { code: -1, message: "ASSISTANT_READ_ONLY" });
    }
    const mobileTts = operations.find(item => item.contract.operationId === "manager.voice-assistant.mobile-tts");
    const blockedTts = await mobileTts.handler({ body: { sessionId: "unopened", responseId: "reply", input: "fixture" } });
    assert.equal(blockedTts.status, 409);
    assert.deepEqual(blockedTts.body, { code: -1, message: "ASSISTANT_READ_ONLY" });
    const registeredTts = operations.find(item => item.contract.operationId === "manager.model-services.synthesize");
    const blockedRegisteredTts = await registeredTts.handler({
      body: { id: "fixture", input: "fixture" }, request: { headers: { host: "localhost" }, socket: { remoteAddress: "127.0.0.1" } }
    });
    assert.equal(blockedRegisteredTts.status, 409);
    assert.deepEqual(blockedRegisteredTts.body, { code: -1, message: "ASSISTANT_READ_ONLY" });
    assert.equal(endpointCalls, 0); assert.equal(dispatches, 0);
    assert.deepEqual(await fs.readdir(path.join(directory, "state/data/voice-assistant")), ["connection"]);
    assert.deepEqual(await fs.readdir(path.join(directory, "state/data/voice-assistant/connection")), []);
  } finally { await runtime.dispose(); }
  assert.equal(disposedRegistrations, registrations);
  assert.deepEqual(runtime.pendingRetirements(), []);
  return { active: true, retired: true, endpointCalls, dispatches, registrations, disposedRegistrations };
}

const childFlag = "--voice-readonly-activation-child";
if (process.argv[2] === childFlag) {
  try {
    const receipt = await activateReadOnlyPackage(process.argv[3]!, process.argv[4]!);
    process.stdout.write("READONLY_VOICE_ACTIVATION_OK " + JSON.stringify(receipt) + "\n");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
} else {
  test("a local pelican job completes through Manager after the first HTTP reader disconnects", { timeout: 15000 }, async t => {
    const registry = new ManagerPluginRouteRegistry();
    const service = "codex-sub-" + "a".repeat(40);
    const body = { id: randomUUID(), ids: [service], model: "demo", reasoningEffort: "medium",
      input: "创建一个HTML，内容是SVG绘制一个鹈鹕骑自行车的 2D 动画，不要看本地任何文件" };
    let finish!: (text: string) => void, abort!: (reason: unknown) => void;
    const reply = new Promise<string>((resolve, reject) => { finish = resolve; abort = reject; });
    let calls = 0;
    const operations = createVoiceAssistantOperations({
      sharedModelServices: () => ({services: [{ id: service, model: "demo", provider: "codex-subscription", invocation: "generate-text", callable: true }]}),
      chatModelServiceRevision: () => 1,
      generateModelServiceText(_: unknown, signal: AbortSignal) {
        calls++;
        signal.addEventListener("abort", () => abort(signal.reason), { once: true });
        return reply;
      }
    }, (run: () => unknown) => run(), {}, () => () => true);
    const registration = registry.registerOperations("pelican-fixture", operations.filter(
      (item: { contract: { operationId: string } }) => item.contract.operationId.startsWith("manager.model-services.codex-batch")));
    const server = http.createServer((request, response) => {
      if (!registry.handle(request, new URL(request.url!, "http://localhost"), response)) response.writeHead(404).end();
    });
    await listenManagerEndpoint({ server, host: "127.0.0.1", policy: { mode: "auto" } });
    t.after(async () => {
      finish("");
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await registration.dispose();
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/model-services/codex-batch`;
    const start = (value: typeof body) => fetch(base + "/start", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value)
    });
    assert.equal((await start({ ...body, input: "other" })).status, 400);
    assert.equal((await start(body)).status, 200);
    const events = base + "/" + body.id + "/events";
    const reader = (await fetch(events)).body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /started/);
    await reader.cancel();
    const current = async () => (await (await fetch(base + "/current")).json() as { data: { job: { running: boolean } } }).data.job;
    assert.equal((await current()).running, true);
    finish("<svg/>");
    const result = await (await fetch(events)).text();
    assert.match(result, /complete/);
    assert.match(result, /<svg\/>/);
    assert.equal((await current()).running, false);
    assert.equal((await start(body)).status, 409);
    assert.equal(calls, 1);
  });

  test("mobile synthesis sends waveform bytes and rejects caller-supplied voices before execution", async t => {
    const registry = new ManagerPluginRouteRegistry();
    const wave = Buffer.alloc(46);
    wave.write("RIFF");
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.write("WAVE", 8);
    const input = { sessionId: "fixture-session", responseId: "fixture-reply", input: "Hello." };
    let calls = 0;
    const operations = createVoiceAssistantOperations({ synthesizeMobile(body: unknown) {
      calls++;
      assert.deepEqual(body, input);
      return wave;
    } }, (run: () => unknown) => run());
    const operation = operations.find((item: { contract: { operationId: string } }) => item.contract.operationId === "manager.voice-assistant.mobile-tts");
    const registration = registry.registerOperations("voice-assistant-fixture", [operation]);
    const server = http.createServer((request, response) => {
      if (!registry.handle(request, new URL(request.url!, "http://localhost"), response)) response.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await registration.dispose();
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const post = (body: unknown) => fetch(`http://127.0.0.1:${address.port}/api/voice-assistant/mobile-tts`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const invalid = await post({ ...input, voice: "different-voice" });
    assert.equal(invalid.status, 400);
    await invalid.arrayBuffer();
    assert.equal(calls, 0);
    const reply = await post(input);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get("content-type"), "audio/wav");
    assert.equal(reply.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await reply.arrayBuffer()), wave);
    assert.equal(calls, 1);
  });

  test("registered synthesis only admits local model settings access and returns WAV bytes", async t => {
    const registry = new ManagerPluginRouteRegistry();
    const wave = Buffer.alloc(46);
    wave.write("RIFF");
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.write("WAVE", 8);
    const input = { id: "saved-fixture", input: "Hello." };
    let calls = 0;
    const operations = createVoiceAssistantOperations({ async synthesizeModelService(body: unknown) {
      calls++;
      assert.deepEqual(body, input);
      return wave;
    } }, (run: () => unknown) => run());
    const operation = operations.find((item: { contract: { operationId: string } }) => item.contract.operationId === "manager.model-services.synthesize");
    const registration = registry.registerOperations("registered-speech-fixture", [operation]);
    const server = http.createServer((request, response) => {
      if (!registry.handle(request, new URL(request.url!, "http://localhost"), response)) response.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await registration.dispose();
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${address.port}/api/model-services/synthesize`, {
        method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body)
      });
    const foreign = await post(input, { origin: "https://fixture.test" });
    assert.equal(foreign.status, 403);
    await foreign.arrayBuffer();
    const extra = await post({ ...input, voice: "caller-voice" });
    assert.equal(extra.status, 400);
    await extra.arrayBuffer();
    assert.equal(calls, 0);
    const admitted = await post(input);
    assert.equal(admitted.status, 200);
    assert.equal(admitted.headers.get("content-type"), "audio/wav");
    assert.equal(admitted.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await admitted.arrayBuffer()), wave);
    assert.equal(calls, 1);
  });

  // Exercises the SDK-built production entry, not a second activation implementation.
  test("SDK-built voice package initializes read-only and retires without admitting commands or native delivery", { timeout: 60000 }, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-voice-readonly-activation-"));
    let childClosed: Promise<void> = Promise.resolve();
    t.after(async () => {
      await childClosed;
      await fs.rm(directory, { recursive: true });
      await assert.rejects(fs.stat(directory), { code: "ENOENT" });
    });
    const candidate = process.env.RABIROUTE_READONLY_VOICE_CANDIDATE;
    const output = candidate ?? path.join(directory, "built");
    if (!candidate) await buildPluginPackages(process.cwd(), { packages: ["io.rabiroute.manager.voice-assistant"], outputDirectory: output });
    const packageId = "io.rabiroute.manager.voice-assistant";
    const sourceManifest = JSON.parse(await fs.readFile(path.join(process.cwd(), "src/plugins", packageId, "rabi.plugin.json"), "utf8"));
    const packageRoot = path.join(output, "packages", packageId, sourceManifest.version);
    const environment = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ["--import", "./scripts/test-manager-runtime-env.mjs", "--import", "tsx", fileURLToPath(import.meta.url), childFlag, directory, packageRoot], {
      cwd: process.cwd(), env: environment, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "", stderr = "", spawnError: Error | undefined;
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", error => { spawnError = error; });
    let exitCode: number | null = null, exitSignal: NodeJS.Signals | null = null;
    childClosed = new Promise(resolve => child.once("close", (code, signal) => { exitCode = code; exitSignal = signal; resolve(); }));
    await childClosed;
    assert.equal(spawnError, undefined);
    assert.equal(exitSignal, null, "activation child must exit naturally");
    assert.equal(exitCode, 0, stderr || stdout);
    const receiptLine = stdout.split(/\r?\n/).find(line => line.startsWith("READONLY_VOICE_ACTIVATION_OK "));
    assert.ok(receiptLine, "child must finish all lifecycle and safety assertions before exiting");
    assert.deepEqual(JSON.parse(receiptLine.slice("READONLY_VOICE_ACTIVATION_OK ".length)), {
      active: true, retired: true, endpointCalls: 0, dispatches: 0, registrations: 1, disposedRegistrations: 1
    });
    t.diagnostic("Activation child exited normally; parent joins it before exclusive fixture cleanup.");
  });
}
