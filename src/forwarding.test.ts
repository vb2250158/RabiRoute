import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before, describe, mock } from "node:test";
import type { AgentAdapterType } from "./agentAdapters/types.js";
import { prepareAgentSendRequest } from "./agentSend.js";
import { config, rolePathsForRoute, type RouteProfile } from "./config.js";
import { deliverPacketToPrimaryAgentAdapter, forwardMessage, forwardMessageAndWait, recordMessageContextOnly, resetMessageProcessingRuntime, routeKindUsesAutomaticMessageGrouping, scheduledAutomationBusyPolicy, shouldSkipHeartbeatDelivery } from "./forwarding.js";
import { DesktopPetOwner } from "./plugins/io.rabiroute.manager.desktop-pet/src/manager/desktopPetRoutes.js";
import { createDesktopPetOperations } from "./plugins/io.rabiroute.manager.desktop-pet/src/manager/desktopPetOperations.js";
import { ManagerPluginRouteRegistry } from "./manager/managerPluginRouteRegistry.js";
import { conversationMessageWindow, recentMessageContextItems } from "./messageContextStore.js";
import type { GroupMessageRecord, HeartbeatEventRecord, PlanFeedbackMessageRecord, VoiceTranscriptEventRecord } from "./history.js";
import { ManagerSpeechControl } from "./plugins/io.rabiroute.manager.speech/src/manager/speechControl.js";
import { handleAgentReply } from "./endpointEgress.fixture.js";
import { resolvePipeline } from "./pipelines.js";
import { appendDeliveryReplayAttempt, readDeliveryReplayAttempts } from "./deliveryReplayLedger.js";
import { listIdentityEndpointAccounts, listIdentityParticipants } from "./identityRelations.js";
import { replayDeliveryAttempts } from "./deliveryReplay.js";
import { publishRoleKnowledgeCatalogSnapshot, readRoleKnowledgeCatalogSnapshot } from "./roleKnowledge.js";
import { createSpeechIngressForwarding } from "./routing/speechIngressForwarding.js";
import { SpeechIngressStore } from "./speechIngressStore.js";
import type { PendingMessageGroup } from "./messageGrouping.js";
import { getBuiltinAgentAdapterRuntime } from "./runtime/agentAdapterRuntime.js";
import { normalizeRouteAgentTargets } from "./shared/routeAgentTargets.js";
import { migrateAgentDeliveryConfiguration } from "./manager/agentDeliveryMigration.js";
import { notificationRulesFromPersonaAutomations, type PersonaAutomationRuleDefinition } from "./shared/gatewayConfigModel.js";
import { mountForwardingAgentFixture } from "./forwardingAgentPlugin.fixture.js";
import { canonicalPluginSourceFixture } from "./manager/canonicalPluginSource.fixture.js";
import { RabiCordisHost } from "./runtime/cordisHost.js";
import { mountGatewayEndpointPlugins } from "./runtime/gatewayEndpointPlugins.js";
import { gatewayRouteSnapshotRevision } from "./shared/gatewayRouteSnapshot.js";

// Tests may use their own loopback Manager fixtures, never installed Agent owners.
const adapterRegistry = (await getBuiltinAgentAdapterRuntime()).registry;
const unexpectedAdapterCreations: AgentAdapterType[] = [];
mock.method(adapterRegistry, "create", (type: AgentAdapterType): never => {
  unexpectedAdapterCreations.push(type);
  throw new Error(`Test isolation: real ${type} Agent adapter creation is forbidden.`);
});
const isolatedEnvironmentKeys = ["PRIMARY_AGENT_TARGET", "REMOTE_AGENT_TARGETS", "AGENT_INSTANCE_BINDINGS", "GATEWAY_MANAGER_URL"] as const;
for (const key of isolatedEnvironmentKeys) delete process.env[key];
const unexpectedManagerRequests: string[] = [];
const petOwner = new DesktopPetOwner({ resolveRoleDir: roleId => {
  const route = config.routeProfiles.find(item => item.agentRoleId === roleId);
  if (!route) throw new Error("The controlled persona is unavailable.");
  return rolePathsForRoute(route).personaDataDir;
} });
const petRegistry = new ManagerPluginRouteRegistry();
const petRegistration = petRegistry.registerOperations("desktop-pet-forwarding-fixture", createDesktopPetOperations(petOwner));
const isolatedManager = http.createServer((request, response) => {
  if (request.method === "POST" && request.url?.endsWith("/transcripts")
    && petRegistry.handle(request, new URL(request.url, "http://fixture"), response)) return;
  unexpectedManagerRequests.push(`${request.method} ${request.url}`);
  response.writeHead(503, { "content-type": "application/json" });
  response.end(JSON.stringify({ code: -1, message: "Test isolation: no Manager fixture installed for this request." }));
});
await new Promise<void>((resolve, reject) => {
  isolatedManager.once("error", reject);
  isolatedManager.listen(0, "127.0.0.1", resolve);
});
const isolatedAddress = isolatedManager.address();
assert.ok(isolatedAddress && typeof isolatedAddress === "object");
process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${isolatedAddress.port}`;
after(async () => {
  await petRegistration.dispose(); await petOwner.stop();
  resetMessageProcessingRuntime();
  await new Promise<void>(resolve => isolatedManager.close(() => resolve()));
  for (const key of isolatedEnvironmentKeys) delete process.env[key];
  assert.deepEqual(unexpectedManagerRequests, [], "forwarding tests must install a dedicated Manager fixture before issuing requests");
  assert.deepEqual(unexpectedAdapterCreations, [], "forwarding tests must never fall through to a real Agent owner");
});

type ForwardingConfigPatch = Partial<Pick<typeof config,
  "agentAdapters"
  | "primaryAgentAdapter"
  | "primaryAgentTarget"
  | "dshPrimaryBot"
  | "agentModel"
  | "remoteAgentTargets"
  | "disabledAgentTargets"
  | "agentRoleFile"
  | "agentRoleId"
  | "dataDir"
  | "heartbeatSkipWhenAgentBusy"
  | "messageProcessingAgents"
  | "messageAdapterPolicies"
  | "memoryDataDir"
  | "routeProfiles"
  | "rolesDir"
  | "codexThreadId"
  | "codexThreadName"
  | "codexCwd"
  | "dshSessionId"
  | "dshSessionName"
  | "dshCwd"
  | "codexMemoryConsolidationAgentModel"
>>;

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-forwarding-"));
}

function deliveryPayloadText(payload: Record<string, any> | undefined): string {
  if (!payload) return "";
  return [
    String(payload.prompt || ""),
    ...(Array.isArray(payload.contextBlocks) ? payload.contextBlocks.map(String) : []),
    ...(Array.isArray(payload.controlBlocks) ? payload.controlBlocks.map(String) : [])
  ].filter(Boolean).join("\n\n");
}

function groupMessage(patch: Partial<GroupMessageRecord> = {}): GroupMessageRecord {
  return {
    time: 1710000000,
    groupId: 10001,
    userId: 42,
    rawMessage: "[CQ:at,qq=12345] hello",
    messageId: "msg-1",
    senderName: "Alice",
    ...patch
  };
}

function routeProfile(root: string, patch: Partial<RouteProfile> = {}): RouteProfile {
  return {
    id: "main",
    name: "Main route",
    enabled: true,
    recentMessageLimit: 10,
    resolvedPipeline: resolvePipeline("qq_chat"),
    agentRoleId: "Rabi",
    agentRoleFile: "persona.md",
    rolesDir: path.join(root, "roles"),
    dataDir: path.join(root, "route-data"),
    routeVariables: {},
    notificationRules: [],
    ...patch
  };
}

test("ASR projection preserves every persona raw record when one pet owner fails, the plugin is disabled or Manager is absent", async t => {
  const root = tempDir(), first = routeProfile(root, { id: "one", agentRoleId: "One" }), second = routeProfile(root, { id: "two", agentRoleId: "Two" });
  const secondDir = rolePathsForRoute(second).personaDataDir;
  const owner = new DesktopPetOwner({ resolveRoleDir: roleId => path.join(root, "roles", roleId), cacheRoot: path.join(root, "cache") });
  const registry = new ManagerPluginRouteRegistry(), registration = registry.registerOperations("pet-asr-fixture", createDesktopPetOperations(owner));
  const server = http.createServer((request, response) => {
    assert.equal(fs.existsSync(path.join(secondDir, "voice-transcripts.jsonl")), true, "All raw records precede the first optional projection request.");
    if (request.url?.includes("/One/")) { response.writeHead(503, { "content-type": "application/json" }).end('{"code":-1}'); return; }
    if (!registry.handle(request, new URL(request.url!, "http://fixture"), response)) response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const originalUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  t.after(async () => { process.env.GATEWAY_MANAGER_URL = originalUrl; await registration.dispose(); await owner.stop(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); fs.rmSync(root, { recursive: true, force: true }); });
  await withForwardingConfig({ dataDir: path.join(root, "gateway"), memoryDataDir: path.join(root, "host"), routeProfiles: [first, second], agentAdapters: [] }, async () => {
    const record: VoiceTranscriptEventRecord = { time: 1710000000, rawMessage: "Original ASR event.", messageId: "original-asr", source: "speech", adapterType: "speech" };
    assert.equal(await recordMessageContextOnly("voice_transcript", record), 2);
    const projectedRoot = path.join(secondDir, "desktop-pet/transcripts/asr");
    const files = fs.readdirSync(projectedRoot, { recursive: true }).map(String).filter(file => file.endsWith(".json"));
    assert.equal(files.length, 1);
    const stored = JSON.parse(fs.readFileSync(path.join(projectedRoot, files[0]!), "utf8"));
    assert.equal(stored.personaId, "Two"); assert.equal(stored.id, record.messageId); assert.equal(stored.source, "speech");
    await recordMessageContextOnly("voice_transcript", record);
    assert.equal(fs.readdirSync(projectedRoot, { recursive: true }).map(String).filter(file => file.endsWith(".json")).length, 1, "Original projection identity is idempotent.");
    await registration.dispose();
    assert.equal(await recordMessageContextOnly("voice_transcript", { ...record, messageId: "plugin-disabled" }), 2);
    delete process.env.GATEWAY_MANAGER_URL;
    assert.equal(await recordMessageContextOnly("voice_transcript", { ...record, messageId: "manager-absent" }), 2);
    for (const route of [first, second]) {
      const directory = rolePathsForRoute(route).personaDataDir;
      const raw = fs.readFileSync(path.join(directory, "voice-transcripts.jsonl"), "utf8");
      assert.match(raw, /plugin-disabled/); assert.match(raw, /manager-absent/);
      const context = JSON.stringify(conversationMessageWindow(directory, { matches: () => true, limit: 10 }).entries);
      assert.match(context, /plugin-disabled/); assert.match(context, /manager-absent/);
    }
    assert.match(fs.readFileSync(path.join(root, "gateway/router-adapter.log.jsonl"), "utf8"), /desktop_pet_asr_projection_unavailable/);
  });
});

test("heartbeat busy guard only skips active Codex heartbeat delivery", () => {
  assert.equal(shouldSkipHeartbeatDelivery("heartbeat", true, ["codex"], true), true);
  assert.equal(shouldSkipHeartbeatDelivery("heartbeat", true, ["codex"], true, true), false);
  assert.equal(shouldSkipHeartbeatDelivery("heartbeat", false, ["codex"], true), false);
  assert.equal(shouldSkipHeartbeatDelivery("private", true, ["codex"], true), false);
  assert.equal(shouldSkipHeartbeatDelivery("heartbeat", true, ["copilotCli"], true), false);
  assert.equal(shouldSkipHeartbeatDelivery("heartbeat", true, ["codex"], false), false);
});

test("chat routes group automatically while ASR and structured events stay direct", () => {
  assert.equal(routeKindUsesAutomaticMessageGrouping("group_message"), true);
  assert.equal(routeKindUsesAutomaticMessageGrouping("private"), true);
  assert.equal(routeKindUsesAutomaticMessageGrouping("weixin_message"), true);
  assert.equal(routeKindUsesAutomaticMessageGrouping("voice_transcript"), false);
  assert.equal(routeKindUsesAutomaticMessageGrouping("heartbeat"), false);
  assert.equal(routeKindUsesAutomaticMessageGrouping("wearable_health_alert"), false);
});

test("DSH primary stays the only target beside local and remote Codex", async () => {
  const dispatched: AgentAdapterType[] = [];
  await withForwardingConfig({
    agentAdapters: ["codex", "dsh"],
    primaryAgentAdapter: "codex",
    primaryAgentTarget: "local:dsh",
    remoteAgentTargets: [{ id: "remote:fixture-node:fixture-agent", instanceId: "fixture-node", agentId: "fixture-agent", provider: "codex" }]
  }, async () => {
    assert.equal(config.primaryAgentTarget, "local:dsh");
    assert.equal(config.primaryAgentAdapter, "dsh");
    const outcomes = await deliverPacketToPrimaryAgentAdapter("main", "direct", {
      messageSource: { type: "system", eventType: "test", eventName: "isolated routing", eventId: "mixed-primary" },
      messageContent: "fixture"
    }, async adapter => { dispatched.push(adapter); });
    assert.deepEqual(dispatched, ["dsh"]);
    assert.equal(outcomes[0]?.status, "delivered");
  });
});

test("AgentPacket delivery targets only the configured primary Agent", async () => {
  const dispatched: AgentAdapterType[] = [];
  await withForwardingConfig({
    agentAdapters: ["codex", "copilotCli"],
    primaryAgentAdapter: "copilotCli"
  }, async () => {
    const outcomes = await deliverPacketToPrimaryAgentAdapter(
      "main",
      "direct",
      {
        messageSource: { type: "system", eventType: "test", eventName: "测试投递", eventId: "direct" },
        messageContent: "hello"
      },
      async (adapter, envelope) => {
        dispatched.push(adapter);
        assert.equal(envelope.messageSource.type, "system");
        assert.equal(envelope.messageContent, "hello");
      }
    );
    assert.deepEqual(dispatched, ["copilotCli"]);
    assert.deepEqual(outcomes, [{
      routeId: "main",
      ruleId: "direct",
      adapter: "copilotCli",
      status: "delivered"
    }]);
  });
});

test("a paused primary receives no packets and does not fall back to another configured Agent", async () => {
  const target = "local:dsh";
  for (const disabledAgentTargets of [[target], []]) {
    await withForwardingConfig({
      agentAdapters: ["codex", "dsh"],
      primaryAgentTarget: target,
      disabledAgentTargets
    }, async () => {
      const dispatched: AgentAdapterType[] = [];
      const outcomes = await deliverPacketToPrimaryAgentAdapter("main", "direct", {
        messageSource: { type: "system", eventType: "test", eventName: "Route Agent switch", eventId: "switch" },
        messageContent: "fixture"
      }, async adapter => { dispatched.push(adapter); });
      assert.deepEqual(dispatched, disabledAgentTargets.length ? [] : ["dsh"]);
      assert.equal(outcomes.length, dispatched.length);
    });
  }
});

test("primary Agent delivery reports a failure without trying another Agent", async () => {
  const dispatched: AgentAdapterType[] = [];
  await withForwardingConfig({
    agentAdapters: ["codex", "copilotCli"],
    primaryAgentAdapter: "copilotCli"
  }, async () => {
    const outcomes = await deliverPacketToPrimaryAgentAdapter(
      "main",
      "direct",
      {
        messageSource: { type: "system", eventType: "test", eventName: "测试投递", eventId: "direct" },
        messageContent: "hello"
      },
      async (adapter, envelope) => {
        dispatched.push(adapter);
        assert.equal(envelope.messageContent, "hello");
        throw new Error("primary unavailable");
      }
    );
    assert.deepEqual(dispatched, ["copilotCli"]);
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].status, "failed");
    assert.match(outcomes[0].error ?? "", /primary unavailable/);
  });
});

test("primary Agent delivery forwards verified image paths as a separate delivery option", async () => {
  const dispatched: Array<{ adapter: AgentAdapterType; imagePaths?: string[] }> = [];
  await withForwardingConfig({
    agentAdapters: ["codex"],
    primaryAgentAdapter: "codex"
  }, async () => {
    const outcomes = await deliverPacketToPrimaryAgentAdapter(
      "main",
      "screenshot",
      {
        messageSource: { type: "system", eventType: "test", eventName: "截图投递", eventId: "screenshot" },
        messageContent: "请查看截图。"
      },
      async (adapter, _envelope, imagePaths) => { dispatched.push({ adapter, imagePaths }); },
      ["C:\\workspace\\screenshot.png"]
    );
    assert.deepEqual(dispatched, [{ adapter: "codex", imagePaths: ["C:\\workspace\\screenshot.png"] }]);
    assert.equal(outcomes[0].status, "delivered");
  });
});

async function withForwardingConfig<T>(patch: ForwardingConfigPatch, run: () => Promise<T> | T): Promise<T> {
  const previous: ForwardingConfigPatch = {
    agentAdapters: config.agentAdapters,
    primaryAgentAdapter: config.primaryAgentAdapter,
    primaryAgentTarget: config.primaryAgentTarget,
    agentModel: config.agentModel,
    remoteAgentTargets: config.remoteAgentTargets,
    disabledAgentTargets: config.disabledAgentTargets,
    agentRoleFile: config.agentRoleFile,
    agentRoleId: config.agentRoleId,
    dataDir: config.dataDir,
    heartbeatSkipWhenAgentBusy: config.heartbeatSkipWhenAgentBusy,
    messageProcessingAgents: config.messageProcessingAgents,
    messageAdapterPolicies: config.messageAdapterPolicies,
    memoryDataDir: config.memoryDataDir,
    routeProfiles: config.routeProfiles,
    rolesDir: config.rolesDir,
    codexThreadId: config.codexThreadId,
    codexThreadName: config.codexThreadName,
    codexCwd: config.codexCwd,
    dshSessionId: config.dshSessionId,
    dshPrimaryBot: config.dshPrimaryBot,
    dshSessionName: config.dshSessionName,
    dshCwd: config.dshCwd,
    codexMemoryConsolidationAgentModel: config.codexMemoryConsolidationAgentModel
  };
  const providers = patch.agentAdapters ?? [];
  const primary = "primaryAgentAdapter" in patch ? patch.primaryAgentAdapter : providers[0];
  const targets = normalizeRouteAgentTargets({
    agentAdapters: providers,
    remoteAgentTargets: patch.remoteAgentTargets ?? [],
    disabledAgentTargets: patch.disabledAgentTargets,
    primaryAgentTarget: patch.primaryAgentTarget ?? (primary ? `local:${primary}` : ""),
    primaryAgentAdapter: primary
  });
  const effectivePatch = { ...patch, ...targets, disabledAgentTargets: targets.disabledAgentTargets, codexThreadId: patch.codexThreadId ?? "", dshSessionId: patch.dshSessionId ?? "" };
  // Legacy fixture inputs go through the same explicit upgrade as saved configurations.
  effectivePatch.routeProfiles = patch.routeProfiles?.map(profile => {
    const migrated = migrateAgentDeliveryConfiguration({ notificationRules: profile.notificationRules }, [{ ...targets, ...patch, id: profile.id, gatewayPort: 0 }]);
    const automationRules = migrated.persona.automationRules as PersonaAutomationRuleDefinition[];
    return { ...profile, automationRules, notificationRules: notificationRulesFromPersonaAutomations(automationRules).map(rule => ({
      ...rule, name: rule.name || rule.id, enabled: rule.enabled !== false, routeKinds: (rule.routeKinds ?? []) as RouteProfile["notificationRules"][number]["routeKinds"]
    })) };
  });
  Object.assign(config, effectivePatch);
  for (const profile of patch.routeProfiles ?? []) {
    const roleId = profile.agentRoleId?.trim();
    if (!roleId) continue;
    const roleDir = path.join(profile.rolesDir ?? config.rolesDir, roleId);
    fs.mkdirSync(roleDir, { recursive: true });
    publishRoleKnowledgeCatalogSnapshot(roleDir, readRoleKnowledgeCatalogSnapshot(roleDir));
  }
  const native = await mountForwardingAgentFixture(config.agentAdapters, config, { installReaders: true });
  try {
    return await run();
  } finally {
    resetMessageProcessingRuntime();
    await native.dispose();
    Object.assign(config, previous);
  }
}

test("two rules deliver to distinct sessions and replay keeps the original target after editing", async t => {
  const received: Array<Record<string, any>> = [];
  let rejectFirst = true;
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    received.push(body);
    response.setHeader("content-type", "application/json");
    if (body.action === "send" && body.threadId === "session-a" && rejectFirst) {
      response.statusCode = 503;
      response.end(JSON.stringify({ code: -1, message: "target temporarily offline", error: { commitState: "not_started" } }));
    } else if (body.action === "send") {
      response.end(JSON.stringify({ delivery: { status: "delivered", targetThreadId: body.threadId, deliveryId: body.deliveryId } }));
    } else response.end(JSON.stringify({ status: "pending", threadId: body.threadId }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const previousUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${address.port}`;
  t.after(async () => { process.env.GATEWAY_MANAGER_URL = previousUrl; await new Promise<void>(resolve => server.close(() => resolve())); });
  const root = tempDir();
  const target = (sessionId: string, provider: "codex" | "dsh") => ({ kind: "session" as const, agentTargetId: `local:${provider}`, agentAdapter: provider,
    sessionId, sessionName: "Same name", workspace: root });
  const route = routeProfile(root, { notificationRules: [
    { id: "one", name: "One", enabled: true, routeKinds: ["private"], regex: "^hello$", template: "first", agentTarget: target("session-a", "codex") },
    { id: "two", name: "Two", enabled: true, routeKinds: ["private"], regex: "^hello$", template: "second", agentTarget: target("session-b", "dsh") }
  ] });
  await withForwardingConfig({ agentAdapters: ["codex", "dsh"], dataDir: path.join(root, "data"), routeProfiles: [route] }, async () => {
    const result = await forwardMessageAndWait("private", { time: 1710000000, userId: 42, rawMessage: "hello", messageId: "custom-message" });
    assert.deepEqual(result.adapterOutcomes.map(item => item.status), ["failed", "delivered"]);
    const attempt = (await readDeliveryReplayAttempts(config.dataDir)).at(-1)!;
    config.routeProfiles[0].notificationRules[0].agentTarget = target("session-b", "dsh");
    config.primaryAgentTarget = "local:dsh";
    rejectFirst = false;
    const replay = await replayDeliveryAttempts(config.dataDir, { attemptId: attempt.attemptId });
    assert.equal(replay.ok, true);
    const sends = received.filter(item => item.action === "send");
    assert.deepEqual(sends.map(item => [item.agentTargetId, item.threadId]), [["local:codex", "session-a"], ["local:dsh", "session-b"], ["local:codex", "session-a"]]);
    assert.equal(sends[0].deliveryId, sends[2].deliveryId);
    assert.equal(sends[0].prompt, sends[2].prompt);
    await forwardMessageAndWait("private", { time: 1710000001, userId: 42, rawMessage: "unmatched", messageId: "not-triggered" });
    const roleDirectory = rolePathsForRoute(route).roleDir;
    const automationMessages = recentMessageContextItems([roleDirectory], { adapter: "automation-message", limit: 10, includeArchives: true });
    assert.deepEqual(automationMessages.map(item => [item.target, item.text]).sort(), [["One", "hello"], ["Two", "hello"]]);
    const endpointMessages = recentMessageContextItems([roleDirectory], { adapter: "napcat", limit: 10, includeArchives: true });
    assert.deepEqual(endpointMessages.map(item => item.text), ["hello", "unmatched"]);
  });
});

test("DSBot gets the chat reply locator and replay keeps the saved text", async t => {
  const root = tempDir();
  const target = { kind: "ds_bot" as const, agentAdapter: "dsh" as const, agentTargetId: "local:dsh",
    dshBaseUrl: "http://127.0.0.1:1234", botScopeId: "scope", botId: "bot", botName: "Bot" };
  const route = routeProfile(root, { notificationRules: [
    { id: "private-bot", name: "Private Bot", enabled: true, routeKinds: ["private"], template: "Answer this chat", agentTarget: target }
  ] });
  const calls: Array<{ action: string; deliveryId: string; prompt: string }> = [];
  let accept = false;
  const server = http.createServer(async (request, response) => {
    assert.equal(request.url, "/api/agent/threads");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    calls.push(body);
    response.setHeader("content-type", "application/json");
    if (body.action === "ds_bot_deliver" && !accept) {
      response.statusCode = 503;
      response.end(JSON.stringify({ code: -1, message: "DSBot unavailable", error: { commitState: "not_started" } }));
      return;
    }
    response.end(JSON.stringify({ dsBot: { schemaVersion: 1, botScopeId: target.botScopeId, botId: target.botId,
      deliveryId: body.deliveryId, requestId: body.deliveryId, sessionId: "bot-chat", state: body.action === "ds_bot_deliver" ? "accepted" : "not_found" } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const previousUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    process.env.GATEWAY_MANAGER_URL = previousUrl;
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  await withForwardingConfig({ agentAdapters: ["dsh"], dataDir: path.join(root, "data"), routeProfiles: [route] }, async () => {
    const result = await forwardMessageAndWait("private", { time: 1710000000, userId: 42, rawMessage: "hello", messageId: "original-qq-message", instanceId: "qq-fixture" });
    assert.equal(result.status, "failed");
    const [send, reconcile] = calls;
    assert.equal(reconcile.action, "ds_bot_reconcile");
    assert.equal(reconcile.prompt, send.prompt);
    assert.match(send.prompt, /消息源/);
    const locator = send.prompt.match(/回传定位：([^\n]+)/)?.[1];
    assert.ok(locator);
    assert.deepEqual(JSON.parse(locator), { routeId: route.id, channel: "napcat", params: {
      target: "private", userId: 42, instanceId: "qq-fixture", replyToMessageId: "original-qq-message"
    } });
    const attempt = (await readDeliveryReplayAttempts(config.dataDir)).at(-1)!;
    assert.equal(attempt.packets[0].delivery?.messageContent, send.prompt);
    accept = true;
    assert.equal((await replayDeliveryAttempts(config.dataDir, { attemptId: attempt.attemptId })).ok, true);
    assert.deepEqual(calls.map(({ action, deliveryId, prompt }) => [action, deliveryId, prompt]), [
      ["ds_bot_deliver", send.deliveryId, send.prompt], ["ds_bot_reconcile", send.deliveryId, send.prompt], ["ds_bot_deliver", send.deliveryId, send.prompt]
    ]);
  });
});

test("the selected primary DSBot receives automation, role panel, voice and mobile chat messages", async t => {
  const root = tempDir();
  const bot = {
    kind: "ds_bot" as const, agentAdapter: "dsh" as const, agentTargetId: "local:dsh",
    dshBaseUrl: "http://127.0.0.1:1234", botScopeId: "scope", botId: "primary-bot", botName: "Primary Bot"
  };
  const calls: Array<{ action: string; dsBot?: { botId: string }; deliveryId: string; prompt: string }> = [];
  const server = http.createServer(async (request, response) => {
    if (request.url !== "/api/agent/threads") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    calls.push(body);
    const state = body.prompt.includes("fixture unconfirmed mobile") ? "not_found" : "accepted";
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ dsBot: { schemaVersion: 1, botScopeId: bot.botScopeId, botId: bot.botId,
      deliveryId: body.deliveryId, requestId: body.deliveryId, sessionId: "bot-chat", state } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const previousUrl = process.env.GATEWAY_MANAGER_URL;
  const previousGatewayId = process.env.GATEWAY_ID;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${address.port}`;
  process.env.GATEWAY_ID = "fixture-mobile-gateway";
  t.after(async () => {
    if (previousUrl === undefined) delete process.env.GATEWAY_MANAGER_URL;
    else process.env.GATEWAY_MANAGER_URL = previousUrl;
    if (previousGatewayId === undefined) delete process.env.GATEWAY_ID;
    else process.env.GATEWAY_ID = previousGatewayId;
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const primary = { kind: "recipient" as const, recipientId: "primary" };
  const route = routeProfile(root, { notificationRules: [
    { id: "private", name: "Private", enabled: true, routeKinds: ["private"], template: "{message}", agentTarget: primary },
    { id: "role-panel-message", name: "Role panel", enabled: true, routeKinds: ["role_panel_message"], template: "{message}", agentTarget: primary },
    { id: "voice", name: "Voice", enabled: true, routeKinds: ["voice_transcript"], template: "{message}", agentTarget: primary }
  ] });
  await withForwardingConfig({ agentAdapters: ["dsh"], dshPrimaryBot: bot, dataDir: path.join(root, "data"), routeProfiles: [route] }, async () => {
    const time = 1710000000;
    const privateResult = await forwardMessageAndWait("private", { time, rawMessage: "fixture private", userId: 42, messageId: "qq" });
    const rolePanelResult = await forwardMessageAndWait("role_panel_message", { time, rawMessage: "fixture role panel", adapterType: "rolePanel", messageId: "panel" });
    const voiceResult = await forwardMessageAndWait("voice_transcript", { time, rawMessage: "fixture voice transcript",
      adapterType: "speech", source: "rabispeech", transport: "rabipc", messageId: "speech" });
    assert.deepEqual([privateResult.status, rolePanelResult.status, voiceResult.status], ["delivered", "delivered", "delivered"]);
    assert.deepEqual(calls.map(call => [call.action, call.dsBot?.botId]), Array(3).fill(["ds_bot_deliver", bot.botId]));
    assert.match(calls[0].prompt, /fixture private/);
    assert.match(calls[1].prompt, /fixture role panel/);
    assert.match(calls[2].prompt, /fixture voice transcript/);

    config.routeProfiles[0].notificationRules = [];
    let receipts = 0;
    const options = { builtinRabiLinkChat: true, onRabiLinkChatDelivered: () => { receipts++; } };
    const mobile = { time: Math.floor(Date.now() / 1000), rawMessage: "fixture mobile chat", adapterType: "rabilink" as const,
      source: "RabiLink Phone", sourceDeviceId: "fixture-phone", sourceDeviceName: "RabiLink Phone", sourceDeviceKind: "phone",
      speakerId: "fixture-phone",
      routeProfileId: route.id, messageId: "mobile" };
    await recordMessageContextOnly("rabilink", { ...mobile, time: mobile.time - 3600, messageId: "old-qa-1", rawMessage: "fixture old QA" });
    await recordMessageContextOnly("rabilink", { ...mobile, time: mobile.time - 15, messageId: "prev-1", rawMessage: "fixture nearby chat" });
    const accepted = await forwardMessageAndWait("rabilink", mobile, {}, options);
    assert.equal(accepted.status, "delivered");
    assert.deepEqual(accepted.matchedRuleIds, ["rabilink-mobile-chat"]);
    assert.deepEqual(calls.slice(3).map(call => [call.action, call.dsBot?.botId]), [["ds_bot_deliver", bot.botId]]);
    const { prompt } = calls[3];
    assert.equal(prompt.match(/fixture mobile chat/g)?.length, 1);
    assert.match(prompt, /会话：RabiLink Phone \|/);
    assert.match(prompt, /### 同会话前文\n- [^\n]+用户：fixture nearby chat/);
    assert.doesNotMatch(prompt, /fixture old QA|old-qa-1|prev-1|消息源类型：|会话类型：|发送者名称：|\[当前情况\]|回传定位|手机回复请求|GET \/api\/agent\/help/);
    assert.doesNotMatch(calls[0].prompt, /### 手机回传/);
    assert.equal(prompt.match(/### 手机回传/g)?.length, 1);
    assert.match(prompt, /rabiroute_agent_send/);
    assert.match(prompt, /`routeId`：取消息路线 ID。`channel`：`rabilink`/);
    assert.match(prompt, /`params.sourceMessageId`：取消息 ID。`params.targetDeviceIds`：只填发送者 ID/);
    const replyId = prompt.match(/- `deliveryId`：`(reply-automation-[a-f0-9]{64})`/)?.[1];
    const cursor = prompt.match(/- `conversationContext.lastReadMessageIndex`：`([^`]+)`/)?.[1];
    assert.ok(replyId);
    assert.ok(cursor);
    const replySend = prepareAgentSendRequest({
      deliveryId: replyId, sender: { agentType: "primary_persona", sessionId: "bot-chat" },
      routeId: prompt.match(/^- 消息路线 ID：(.+)$/m)?.[1], channel: prompt.match(/`channel`：`([^`]+)`/)?.[1],
      styleValidation: 1, conversationContext: { lastReadMessageIndex: cursor },
      params: { proactive: false, sourceMessageId: prompt.match(/^- 消息 ID：(.+)$/m)?.[1],
        targetDeviceIds: [prompt.match(/^- 发送者 ID：(.+)$/m)?.[1]], presentation: ["text"] },
      payload: { type: "text", text: "fixture reply" }
    });
    assert.deepEqual(replySend.target, { proactive: false, sourceMessageId: "mobile", targetDeviceIds: ["fixture-phone"], targetDeviceKinds: [] });
    assert.deepEqual(replySend.internal.presentation, ["text"]);
    assert.equal(receipts, 1);

    const unconfirmed = await forwardMessageAndWait("rabilink", {
      ...mobile, messageId: "mobile-unconfirmed", rawMessage: "fixture unconfirmed mobile"
    }, {}, options);
    assert.equal(unconfirmed.status, "failed");
    assert.deepEqual(calls.slice(4).map(call => [call.action, call.dsBot?.botId]), [
      ["ds_bot_deliver", bot.botId], ["ds_bot_reconcile", bot.botId]
    ]);
    assert.equal(calls[4].deliveryId, calls[5].deliveryId);
    assert.equal(receipts, 1);
  });
});

describe("resident Gateway", () => {
  const packageId = "io.rabiroute.agent.codex";
  let root: string;
  let packagesRoot: string;

  before(async () => {
    root = tempDir();
    // @ts-expect-error The JavaScript package builder is outside src.
    const { buildPluginPackages } = await import("../scripts/build-plugin-packages.mjs");
    const built = await buildPluginPackages(process.cwd(), { packages: [packageId], outputDirectory: path.join(root, "built") });
    packagesRoot = built.packagesRoot;
  }, { timeout: 300_000 });

  after(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  test("the resident Gateway switches Codex workspace and model on the same conversation while an earlier send settles", { timeout: 90_000 }, async t => {
    const oldWorkspace = path.join(root, "old-workspace"), newWorkspace = path.join(root, "new-workspace");
    const threadId = "019f0000-0000-7000-8000-000000000001";
    const profilePath = path.join(root, "profile.json");
    const version = (await canonicalPluginSourceFixture(packageId)).manifest.version;
    fs.writeFileSync(profilePath, JSON.stringify({ schemaVersion: 2, readyRequires: [], instances: [{ id: "agent:codex", package: packageId, version, enabled: true, config: {}, grants: [] }] }));
    const boot = { id: "main", gatewayPort: 8789, enabled: true, codexThreadId: threadId, codexThreadName: "Same task",
      codexCwd: oldWorkspace, agentModel: "gpt-6.1-sol", agentReasoningEffort: "medium" as const };
    const changes = { ...boot, codexCwd: newWorkspace, agentModel: "gpt-6.2-sol", agentReasoningEffort: "xhigh" as const };
    const requests: Array<Record<string, unknown>> = [];
    let notifyOriginal!: () => void, releaseOriginal!: () => void;
    const originalEntered = new Promise<void>(resolve => { notifyOriginal = resolve; });
    const originalRelease = new Promise<void>(resolve => { releaseOriginal = resolve; });
    const server = http.createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      requests.push(body);
      if (requests.length === 1) { notifyOriginal(); await originalRelease; }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ delivery: { status: "delivered", targetThreadId: body.threadId, deliveryId: body.deliveryId } }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const previousUrl = process.env.GATEWAY_MANAGER_URL;
    process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    t.after(async () => {
      releaseOriginal();
      process.env.GATEWAY_MANAGER_URL = previousUrl;
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    });
    const route = routeProfile(root, { notificationRules: [{ id: "chat", name: "Chat", enabled: true, routeKinds: ["private"], template: "",
      agentTarget: { kind: "recipient", recipientId: "primary" } }] });
    await withForwardingConfig({ agentAdapters: ["codex"], codexThreadId: threadId, codexThreadName: boot.codexThreadName,
      codexCwd: oldWorkspace, dataDir: path.join(root, "data"), routeProfiles: [route] }, async () => {
      const host = new RabiCordisHost();
      const gateway = await mountGatewayEndpointPlugins(host, { profilePath, settingsRoot: path.join(root, "settings"), packageRoots: [packagesRoot],
        runtimeRoot: path.join(root, "runtime"), stateRoot: root, adapterTypes: [], initialRouteDefinition: boot, watch: false });
      const send = (messageId: string) => forwardMessageAndWait("private", { time: 1710000000, userId: 42, rawMessage: messageId, messageId });
      const original = send("before-switch");
      try {
        await Promise.race([originalEntered, original.then(result => assert.fail(`Original send did not reach the Manager: ${JSON.stringify(result.adapterOutcomes)}`))]);
        const revision = gatewayRouteSnapshotRevision(changes);
        await gateway.applyRouteSnapshot(changes, revision);
        assert.equal(gateway.routeRevision(), revision);
        assert.equal((await send("after-switch")).status, "delivered");
        assert.deepEqual(requests.map(request => [request.threadId, request.cwd, request.model, request.reasoningEffort, request.createIfMissing]), [
          [threadId, oldWorkspace, "gpt-6.1-sol", "medium", false],
          [threadId, newWorkspace, "gpt-6.2-sol", "xhigh", false]
        ]);
        assert.notEqual(requests[0]?.deliveryId, requests[1]?.deliveryId);
      } finally {
        releaseOriginal();
        try { await original; }
        finally { await host.dispose(); }
      }
      assert.equal((await original).status, "delivered");
      const attempts = await readDeliveryReplayAttempts(config.dataDir);
      assert.deepEqual(attempts.map(attempt => [attempt.messageId, attempt.packets[0]?.model, attempt.packets[0]?.reasoningEffort]), [
        ["after-switch", "gpt-6.2-sol", "xhigh"], ["before-switch", "gpt-6.1-sol", "medium"]
      ]);
    });
  });
});

test("a grouped packet is delivered to a dynamically resolved Luna Message Agent instead of the primary Agent", async () => {
  const root = tempDir();
  const requests: Array<Record<string, any>> = [];
  const manager = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>;
      requests.push(body);
      response.writeHead(200, { "content-type": "application/json" });
      if (body.action === "resolve") {
        response.end(JSON.stringify({ thread: { id: "019f0000-0000-7000-8000-000000000099", title: body.title, cwd: root } }));
      } else if (body.action === "read") {
        response.end(JSON.stringify({ thread: { status: { type: "idle" }, active: false } }));
      } else {
        response.end(JSON.stringify({ ok: true }));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    manager.once("error", reject);
    manager.listen(0, "127.0.0.1", resolve);
  });
  const address = manager.address();
  assert.ok(address && typeof address === "object");
  const oldManagerUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${address.port}`;
  resetMessageProcessingRuntime();

  const route = routeProfile(root, {
    notificationRules: [{
      id: "group",
      name: "group",
      enabled: true,
      routeKinds: ["group_message"],
      template: ""
    }]
  });
  const record = groupMessage({ rawMessage: "这个按钮\n再往下挪一点", messageId: "msg-2" });
  const messageGroup: PendingMessageGroup = {
    groupId: "message-group-integration",
    key: "napcat|group:10001|sender:42|reply:none",
    baseKey: "napcat|group:10001|sender:42",
    endpoint: "napcat",
    conversationKey: "napcat:group:10001",
    sender: "42",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deadlineAt: Date.now(),
    maxDeadlineAt: Date.now(),
    status: "pending",
    attempts: 0,
    items: [{
      identity: "napcat|group:10001|message:msg-2",
      receivedAt: Date.now(),
      incomplete: false,
      payload: { routeKind: "group_message", record, extraValues: {} }
    }]
  };

  try {
    await withForwardingConfig({
      agentAdapters: ["codex"],
      primaryAgentAdapter: "codex",
      messageProcessingAgents: { codex: { enabled: true, model: "gpt-5.6-luna", reasoningEffort: "medium" } },
      codexThreadId: "019f0000-0000-7000-8000-000000000001",
      codexThreadName: "主角色",
      codexCwd: root,
      dataDir: path.join(root, "data"),
      memoryDataDir: path.join(root, "memory"),
      routeProfiles: [route]
    }, async () => {
      const result = await forwardMessageAndWait("group_message", record, {}, {
        recordInbound: false,
        messageGroup
      });
      assert.equal(result.status, "delivered");
    });

    assert.deepEqual(requests.map(item => item.action), ["register_group", "read", "resolve", "send", "dispatch"]);
    assert.equal(requests[3]?.model, "gpt-5.6-luna");
    assert.equal(requests[3]?.reasoningEffort, "medium");
    assert.match(deliveryPayloadText(requests[3]), /消息组 ID：message-group-integration/);
    assert.match(deliveryPayloadText(requests[3]), /你是消息处理 Agent/);
  } finally {
    if (oldManagerUrl == null) delete process.env.GATEWAY_MANAGER_URL;
    else process.env.GATEWAY_MANAGER_URL = oldManagerUrl;
    await new Promise<void>((resolve) => manager.close(() => resolve()));
    resetMessageProcessingRuntime();
  }
});

test("a grouped reply to an Agent-sent QQ message is routed with the referenced Agent session weight", async () => {
  const root = tempDir();
  const dataDir = path.join(root, "data");
  const messageGroupDir = path.join(dataDir, "message-groups");
  fs.mkdirSync(messageGroupDir, { recursive: true });
  const familiarThreadId = "019f0000-0000-7000-8000-000000000081";
  const referencedThreadId = "019f0000-0000-7000-8000-000000000082";
  fs.writeFileSync(path.join(messageGroupDir, "agents.json"), JSON.stringify({
    schemaVersion: 2,
    updatedAt: "2026-08-11T08:00:00.000Z",
    workers: [
      {
        threadId: familiarThreadId,
        threadName: "Rabi 协助处理消息1",
        workspace: root,
        index: 1,
        createdAt: "2026-08-11T07:00:00.000Z",
        initializedAt: "2026-08-11T07:00:01.000Z",
        affinities: [{
          groupId: "familiar-old",
          endpoint: "napcat",
          conversationKey: "napcat:group:10001",
          sender: "42",
          lastUsedAt: "2026-08-11T07:30:00.000Z"
        }]
      },
      {
        threadId: referencedThreadId,
        threadName: "Rabi 协助处理消息2",
        workspace: root,
        index: 2,
        createdAt: "2026-08-11T07:05:00.000Z",
        initializedAt: "2026-08-11T07:05:01.000Z",
        affinities: [{
          groupId: "other-old",
          endpoint: "napcat",
          conversationKey: "napcat:group:99999",
          sender: "99",
          lastUsedAt: "2026-08-11T07:20:00.000Z"
        }]
      }
    ]
  }), "utf8");
  const sentThreadIds: string[] = [];
  const traceQueries: URL[] = [];
  const manager = http.createServer((request, response) => {
    const requestUrl = new URL(request.url || "/", "http://127.0.0.1");
    response.writeHead(200, { "content-type": "application/json" });
    if (request.method === "GET" && requestUrl.pathname === "/api/agent/send/traces") {
      traceQueries.push(requestUrl);
      response.end(JSON.stringify({
        code: 0,
        data: {
          matches: [{
            deliveryId: "delivery-7788",
            result: {
              sender: { agentType: "message_processing", sessionId: referencedThreadId }
            }
          }]
        }
      }));
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, any>;
      if (body.action === "send") sentThreadIds.push(String(body.threadId));
      response.end(JSON.stringify(body.action === "read"
        ? { thread: { status: { type: "idle" } } }
        : body.action === "register_group"
          ? { code: 0, data: { id: body.requirementId, status: "pending_dispatch" } }
          : { code: 0, ok: true }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    manager.once("error", reject);
    manager.listen(0, "127.0.0.1", resolve);
  });
  const address = manager.address();
  assert.ok(address && typeof address === "object");
  const oldManagerUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${address.port}`;
  resetMessageProcessingRuntime();
  const route = routeProfile(root, {
    notificationRules: [{ id: "group", name: "group", enabled: true, routeKinds: ["group_message"], template: "" }]
  });
  const record = groupMessage({ rawMessage: "[CQ:reply,id=qq-outbound-7788]继续说这个问题", messageId: "msg-reply-agent" });
  const messageGroup: PendingMessageGroup = {
    groupId: "message-group-reply-agent",
    key: "napcat|group:10001|sender:42|reply:qq-outbound-7788",
    baseKey: "napcat|group:10001|sender:42",
    endpoint: "napcat",
    conversationKey: "napcat:group:10001",
    sender: "42",
    replyToMessageId: "qq-outbound-7788",
    createdAt: Date.now(), updatedAt: Date.now(), deadlineAt: Date.now(), maxDeadlineAt: Date.now(),
    status: "pending", attempts: 0,
    items: [{
      identity: "napcat|group:10001|message:msg-reply-agent",
      receivedAt: Date.now(), incomplete: false,
      payload: { routeKind: "group_message", record, extraValues: {} }
    }]
  };

  try {
    await withForwardingConfig({
      agentAdapters: ["codex"], primaryAgentAdapter: "codex",
      messageProcessingAgents: { codex: { enabled: true, model: "gpt-5.6-luna", reasoningEffort: "medium" } },
      codexThreadId: "019f0000-0000-7000-8000-000000000001", codexThreadName: "主角色", codexCwd: root,
      dataDir, memoryDataDir: path.join(root, "memory"), routeProfiles: [route]
    }, async () => {
      const result = await forwardMessageAndWait("group_message", record, {}, { recordInbound: false, messageGroup });
      assert.equal(result.status, "delivered");
    });

    assert.equal(traceQueries.length, 1);
    assert.equal(traceQueries[0]?.searchParams.get("channel"), "napcat");
    assert.equal(traceQueries[0]?.searchParams.get("sentMessageId"), "qq-outbound-7788");
    assert.equal(traceQueries[0]?.searchParams.get("routeId"), "main");
    assert.deepEqual(sentThreadIds, [referencedThreadId]);
    const routerEvents = fs.readFileSync(path.join(dataDir, "router-adapter.log.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as Record<string, any>);
    assert.ok(routerEvents.some((entry) =>
      entry.event === "message_processing_reply_sender_lookup_completed"
      && entry.data?.replyToMessageId === "qq-outbound-7788"
      && entry.data?.referencedSenders?.[0]?.sessionId === referencedThreadId));
    assert.ok(routerEvents.some((entry) =>
      entry.event === "message_processing_reply_sender_weight_applied"
      && entry.data?.selectedThreadId === referencedThreadId
      && entry.data?.selectedReferencedSession === true));
  } finally {
    if (oldManagerUrl == null) delete process.env.GATEWAY_MANAGER_URL;
    else process.env.GATEWAY_MANAGER_URL = oldManagerUrl;
    await new Promise<void>((resolve) => manager.close(() => resolve()));
    resetMessageProcessingRuntime();
  }
});

for (const provider of ["codex", "dsh"] as const) {
test(`${provider} heartbeat Message Agent delivery reports its actual provider`, async () => {
  const root = tempDir();
  const requests: Array<Record<string, any>> = [];
  const manager = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>;
      requests.push(body);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(body.action === "resolve"
        ? { thread: { id: "019f0000-0000-7000-8000-000000000101", title: body.title, cwd: root } }
        : body.action === "read"
          ? { thread: { status: { type: "idle" }, active: false } }
        : { ok: true }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    manager.once("error", reject);
    manager.listen(0, "127.0.0.1", resolve);
  });
  const address = manager.address();
  assert.ok(address && typeof address === "object");
  const oldManagerUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${address.port}`;
  resetMessageProcessingRuntime();
  const route = routeProfile(root, {
    notificationRules: [{ id: "heartbeat", name: "heartbeat", enabled: true, routeKinds: ["heartbeat"], template: "" }]
  });
  const record: HeartbeatEventRecord = {
    time: 1710000000,
    rawMessage: "巡检当前计划和等待事项。",
    messageId: "heartbeat-1",
    senderName: "RabiRoute",
    intervalSeconds: 900
  };

  try {
    await withForwardingConfig({
      agentAdapters: [provider],
      primaryAgentAdapter: provider,
      messageProcessingAgents: { [provider]: { enabled: true, model: "gpt-5.6-luna", reasoningEffort: "medium" } },
      dshSessionId: "isolated-dsh-primary",
      dshSessionName: "isolated DSH primary",
      dshCwd: root,
      heartbeatSkipWhenAgentBusy: true,
      codexThreadId: "019f0000-0000-7000-8000-000000000001",
      codexThreadName: "主角色",
      codexCwd: root,
      dataDir: path.join(root, "data"),
      memoryDataDir: path.join(root, "memory"),
      routeProfiles: [route]
    }, async () => {
      const result = await forwardMessageAndWait("heartbeat", record);
      assert.equal(result.adapterOutcomes[0]?.adapter, provider);
      assert.equal(result.status, "delivered");
      assert.equal(result.reason, undefined);
    });

    assert.deepEqual(requests.map(item => item.action), ["read", "resolve", "send"]);
    assert.equal(requests[2]?.model, "gpt-5.6-luna");
    assert.match(deliveryPayloadText(requests[2]), /事件：定时心跳提醒/);
    assert.match(deliveryPayloadText(requests[2]), /消息组 ID：message-group-/);
    assert.doesNotMatch(deliveryPayloadText(requests[2]), /消息处理需求 ID：\S/);
    assert.doesNotMatch(deliveryPayloadText(requests[2]), /\[最近消息\]/);
    assert.equal(requests[2]?.agentAdapter, provider);
  } finally {
    if (oldManagerUrl == null) delete process.env.GATEWAY_MANAGER_URL;
    else process.env.GATEWAY_MANAGER_URL = oldManagerUrl;
    await new Promise<void>((resolve) => manager.close(() => resolve()));
    resetMessageProcessingRuntime();
  }
});

}

test("replayed platform messages reuse the canonical requirement without a second Agent delivery", async () => {
  const root = tempDir();
  const requests: Array<Record<string, any>> = [];
  const manager = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>;
      requests.push(body);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        code: 0,
        data: { outcome: "replay_suppressed" }
      }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    manager.once("error", reject);
    manager.listen(0, "127.0.0.1", resolve);
  });
  const address = manager.address();
  assert.ok(address && typeof address === "object");
  const oldManagerUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${address.port}`;
  resetMessageProcessingRuntime();
  const route = routeProfile(root, {
    notificationRules: [{ id: "group", name: "group", enabled: true, routeKinds: ["group_message"], template: "" }]
  });
  const record = groupMessage({ rawMessage: "重复投递", messageId: "same-platform-message" });
  const messageGroup: PendingMessageGroup = {
    groupId: "new-random-group-id",
    key: "napcat|group:10001|sender:42|reply:none",
    baseKey: "napcat|group:10001|sender:42",
    endpoint: "napcat",
    conversationKey: "napcat:group:10001",
    sender: "42",
    createdAt: Date.now(), updatedAt: Date.now(), deadlineAt: Date.now(), maxDeadlineAt: Date.now(),
    status: "pending", attempts: 0,
    items: [{
      identity: "napcat|group:10001|message:same-platform-message",
      receivedAt: Date.now(), incomplete: false,
      payload: { routeKind: "group_message", record, extraValues: {} }
    }]
  };

  try {
    await withForwardingConfig({
      agentAdapters: ["codex"], primaryAgentAdapter: "codex",
      messageProcessingAgents: { codex: { enabled: true, model: "gpt-5.6-luna", reasoningEffort: "medium" } },
      codexThreadId: "019f0000-0000-7000-8000-000000000001", codexThreadName: "主角色", codexCwd: root,
      dataDir: path.join(root, "data"), memoryDataDir: path.join(root, "memory"), routeProfiles: [route]
    }, async () => {
      const result = await forwardMessageAndWait("group_message", record, {}, { recordInbound: false, messageGroup });
      assert.equal(result.status, "delivered", JSON.stringify({ result, managerUrl: process.env.GATEWAY_MANAGER_URL }));
    });
    assert.deepEqual(requests.map(item => item.action), ["register_group"]);
  } finally {
    if (oldManagerUrl == null) delete process.env.GATEWAY_MANAGER_URL;
    else process.env.GATEWAY_MANAGER_URL = oldManagerUrl;
    await new Promise<void>((resolve) => manager.close(() => resolve()));
    resetMessageProcessingRuntime();
  }
});

test("live chat messages are recorded immediately, batched once, then sent to one Message Agent", async () => {
  const root = tempDir();
  const requests: Array<Record<string, any>> = [];
  let resolveSend!: () => void;
  const sent = new Promise<void>((resolve) => { resolveSend = resolve; });
  const manager = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>;
      requests.push(body);
      response.writeHead(200, { "content-type": "application/json" });
      if (body.action === "resolve") {
        response.end(JSON.stringify({ thread: { id: "019f0000-0000-7000-8000-000000000100", title: body.title, cwd: root } }));
      } else if (body.action === "read") {
        response.end(JSON.stringify({ thread: { status: { type: "idle" }, active: false } }));
      } else {
        response.end(JSON.stringify({ ok: true }));
        if (body.action === "dispatch") resolveSend();
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    manager.once("error", reject);
    manager.listen(0, "127.0.0.1", resolve);
  });
  const address = manager.address();
  assert.ok(address && typeof address === "object");
  const oldManagerUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${address.port}`;
  resetMessageProcessingRuntime();
  const route = routeProfile(root, {
    notificationRules: [{ id: "group", name: "group", enabled: true, routeKinds: ["group_message"], template: "" }]
  });

  try {
    await withForwardingConfig({
      agentAdapters: ["codex"],
      primaryAgentAdapter: "codex",
      messageProcessingAgents: { codex: { enabled: true, model: "gpt-5.6-luna", reasoningEffort: "medium" } },
      messageAdapterPolicies: {
        napcat: { inputEnabled: true, outputEnabled: true, messageGrouping: { enabled: true, settleSeconds: 1, incompleteSettleSeconds: 1, maxWaitSeconds: 1 } }
      },
      codexThreadId: "019f0000-0000-7000-8000-000000000001",
      codexThreadName: "主角色",
      codexCwd: root,
      dataDir: path.join(root, "data"),
      memoryDataDir: path.join(root, "memory"),
      routeProfiles: [route]
    }, async () => {
      forwardMessage("group_message", groupMessage({ rawMessage: "这个按钮", messageId: "fragment-1" }));
      forwardMessage("group_message", groupMessage({ rawMessage: "再往下挪一点", messageId: "fragment-2" }));

      assert.equal(requests.length, 0);
      const rows = fs.readFileSync(path.join(route.rolesDir, route.agentRoleId!, "group-messages.jsonl"), "utf8")
        .trim().split(/\r?\n/).map(line => JSON.parse(line) as Record<string, unknown>);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.map(row => row.messageId), ["fragment-1", "fragment-2"]);

      await Promise.race([
        sent,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Message Agent delivery timeout")), 4_000))
      ]);
    });

    assert.deepEqual(requests.map(item => item.action), ["register_group", "read", "resolve", "send", "dispatch"]);
    assert.match(deliveryPayloadText(requests[3]), /这个按钮[\s\S]*再往下挪一点/);
    assert.equal(requests[3]?.model, "gpt-5.6-luna");
  } finally {
    if (oldManagerUrl == null) delete process.env.GATEWAY_MANAGER_URL;
    else process.env.GATEWAY_MANAGER_URL = oldManagerUrl;
    await new Promise<void>((resolve) => manager.close(() => resolve()));
    resetMessageProcessingRuntime();
  }
});

test("forwardMessageAndWait returns missed when no route profile is active", async () => {
  const root = tempDir();
  await withForwardingConfig({
    agentAdapters: [],
    dataDir: path.join(root, "data"),
    memoryDataDir: path.join(root, "memory"),
    routeProfiles: []
  }, async () => {
    const result = await forwardMessageAndWait("direct_at", groupMessage());

    assert.equal(result.status, "missed");
    assert.equal(result.reason, "no_active_route_profile");
    assert.equal(result.matchedRuleCount, 0);
    assert.equal(result.sentPacketCount, 0);
    assert.deepEqual(result.routes, []);
  });
});

test("forwardMessageAndWait returns route miss details when no rule matches", async () => {
  const root = tempDir();
  const route = routeProfile(root, {
    notificationRules: [{
      id: "direct",
      name: "direct",
      enabled: true,
      routeKinds: ["direct_at"],
      template: "matched"
    }]
  });

  await withForwardingConfig({
    agentAdapters: [],
    dataDir: path.join(root, "data"),
    memoryDataDir: path.join(root, "memory"),
    routeProfiles: [route]
  }, async () => {
    const result = await forwardMessageAndWait("group_message", groupMessage());

    assert.equal(result.status, "missed");
    assert.equal(result.reason, "no_matching_rule");
    assert.equal(result.routes[0].routeId, "main");
    assert.equal(result.routes[0].status, "missed");
    assert.equal(result.routes[0].reason, "no_matching_rule");
    assert.deepEqual(result.routes[0].matchedRuleIds, []);
    assert.equal(result.sentPacketCount, 0);
  });
});

test("plan feedback uses its system event route without entering chat history", async () => {
  const root = tempDir();
  const roleDataDir = path.join(root, "roles", "Rabi");
  const route = routeProfile(root, {
    notificationRules: []
  });
  const record: PlanFeedbackMessageRecord = {
    time: 1710000000,
    rawMessage: "请按审批意见更新计划。",
    messageId: "plan-feedback-1",
    senderName: "本地用户",
    roleId: "Rabi",
    routeProfileId: route.id,
    adapterType: "planFeedback",
    replyContext: {
      targetType: "plan_feedback",
      planId: "plan-1",
      planTitle: "计划反馈测试",
      planFeedbackId: "feedback-1"
    }
  };

  await withForwardingConfig({
    agentAdapters: [],
    dataDir: path.join(root, "data"),
    memoryDataDir: roleDataDir,
    routeProfiles: [route]
  }, async () => {
    const result = await forwardMessageAndWait("plan_feedback", record);

    assert.equal(result.status, "routed");
    assert.deepEqual(result.matchedRuleIds, ["plan-feedback"]);
    assert.equal(fs.existsSync(path.join(roleDataDir, "private-messages.jsonl")), false);
    assert.equal(fs.existsSync(path.join(roleDataDir, "conversation", "current.jsonl")), false);
    const packetLog = fs.readFileSync(path.join(roleDataDir, "agent-packets.jsonl"), "utf8");
    assert.match(packetLog, /路由类型：plan_feedback/);
    assert.doesNotMatch(packetLog, /\[最近消息\]/);
  });
});

test("formal RabiSpeech hot delivery keeps filler transcripts while legacy voice sources stay filtered", async () => {
  const root = tempDir();
  const route = routeProfile(root, {
    notificationRules: [{
      id: "voice",
      name: "voice",
      enabled: true,
      routeKinds: ["voice_transcript"],
      template: "voice={message}"
    }]
  });
  const speechRecord: VoiceTranscriptEventRecord = {
    time: 1710000000,
    rawMessage: "嗯",
    messageId: "speech-1",
    adapterType: "speech",
    source: "rabispeech",
    transport: "rabipc"
  };
  const legacyRecord: VoiceTranscriptEventRecord = {
    ...speechRecord,
    messageId: "legacy-1",
    adapterType: "fennenote",
    source: "fennenote",
    transport: "webhook"
  };

  await withForwardingConfig({
    agentAdapters: [],
    dataDir: path.join(root, "data"),
    memoryDataDir: path.join(root, "memory"),
    routeProfiles: [route]
  }, async () => {
    const speechResult = await forwardMessageAndWait("voice_transcript", speechRecord);
    const legacyResult = await forwardMessageAndWait("voice_transcript", legacyRecord);

    assert.equal(speechResult.status, "routed");
    assert.equal(speechResult.reason, "no_agent_adapter");
    assert.equal(speechResult.sentPacketCount, 1);
    assert.deepEqual(speechResult.matchedRuleIds, ["voice"]);

    assert.equal(legacyResult.status, "skipped");
    assert.equal(legacyResult.reason, "low_signal_voice_transcript");
    assert.equal(legacyResult.sentPacketCount, 0);
  });
});

test("mobile chat follows its Route and question answers return to the original session", async t => {
  const root = tempDir();
  const primarySessionId = "019f0000-0000-7000-8000-000000000002";
  const sends: { agentAdapter?: string; threadId?: string; model?: string }[] = [];
  const manager = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body.action === "send") sends.push(body);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ threadId: body.threadId, delivery: { status: "delivered", targetThreadId: body.threadId, deliveryId: body.deliveryId } }));
  });
  await new Promise<void>(resolve => manager.listen(0, "127.0.0.1", resolve));
  const originalUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = `http://127.0.0.1:${(manager.address() as import("node:net").AddressInfo).port}`;
  t.after(async () => {
    process.env.GATEWAY_MANAGER_URL = originalUrl;
    manager.closeAllConnections();
    await new Promise<void>(resolve => manager.close(() => resolve()));
  });
  const rule = { id: "mobile", name: "mobile", enabled: true, routeKinds: ["rabilink" as const], template: "{message}" };
  const rabi = routeProfile(root, { id: "Rabi", name: "Rabi", notificationRules: [rule] });
  const ilias = routeProfile(root, { id: "Ilias", name: "Ilias", agentRoleId: "Ilias", notificationRules: [rule] });
  const record: VoiceTranscriptEventRecord = {
    time: 1710000000, rawMessage: "hello Ilias", messageId: "mobile-1",
    adapterType: "rabilink", source: "rabilink-phone-chat", routeProfileId: "Ilias"
  };
  await withForwardingConfig({
    agentAdapters: ["codex", "dsh"], primaryAgentAdapter: "codex", codexThreadId: primarySessionId,
    codexThreadName: "Mobile primary", codexCwd: root, dataDir: path.join(root, "data"), memoryDataDir: path.join(root, "memory"),
    routeProfiles: [rabi, ilias]
  }, async () => {
    const result = await forwardMessageAndWait("rabilink", record);
    assert.deepEqual(result.routes.map((route) => route.routeId), ["Ilias"]);
    assert.equal(result.sentPacketCount, 1);

    config.routeProfiles[1].notificationRules = [];
    let deliveryReceipts = 0;
    const mobileChatOptions = { builtinRabiLinkChat: true, onRabiLinkChatDelivered: () => { deliveryReceipts++; } };
    const nativeChat = await forwardMessageAndWait("rabilink", { ...record, messageId: "built-in-mobile" }, {}, mobileChatOptions);
    assert.deepEqual(nativeChat.routes.map((route) => route.routeId), ["Ilias"]);
    assert.deepEqual(nativeChat.matchedRuleIds, ["rabilink-mobile-chat"]);
    assert.equal(nativeChat.sentPacketCount, 1);
    assert.equal(nativeChat.status, "delivered");
    const noRoute = await forwardMessageAndWait("rabilink", { ...record, routeProfileId: "" }, {}, mobileChatOptions);
    assert.equal(noRoute.reason, "no_active_route_profile");
    assert.equal(deliveryReceipts, 1);
    assert.deepEqual(sends.map(item => [item.agentAdapter, item.threadId]), [["codex", primarySessionId], ["codex", primarySessionId]]);
  });
  const dshSessionId = "session-019f0000-0000-7000-8000-000000000003";
  await withForwardingConfig({
    agentAdapters: ["codex", "dsh"], primaryAgentAdapter: "dsh", agentModel: "gpt-6.2-sol",
    dshSessionId, dshSessionName: "Mobile DSH primary", dshCwd: root,
    dataDir: path.join(root, "data"), memoryDataDir: path.join(root, "memory"), routeProfiles: [{ ...ilias, notificationRules: [] }]
  }, async () => {
    const result = await forwardMessageAndWait("rabilink", { ...record, messageId: "built-in-mobile-dsh" }, {}, { builtinRabiLinkChat: true });
    assert.equal(result.status, "delivered");
    assert.deepEqual(sends.slice(2).map(item => [item.agentAdapter, item.threadId, item.model]), [["dsh", dshSessionId, undefined]]);

    const answer = { ...record, messageId: "mobile-answer-1", rawMessage: "用户回答：选稳定版" };
    const options = { builtinRabiLinkChat: true, rabiLinkAnswerTarget: {
      kind: "session" as const, agentTargetId: "local:codex", agentAdapter: "codex",
      sessionId: primarySessionId, sessionName: "Original question session", workspace: root
    } };
    assert.equal((await forwardMessageAndWait("rabilink", answer, {}, options)).status, "delivered");
    assert.equal((await forwardMessageAndWait("rabilink", answer, {}, options)).status, "delivered");
    assert.deepEqual(sends.slice(3).map(item => [item.agentAdapter, item.threadId]), [["codex", primarySessionId]]);
  });
});

test("mobile PCM speech ingress reaches only its RabiLink persona with a stable reply device", async () => {
  const root = tempDir();
  const ingressStore = new SpeechIngressStore(path.join(root, "host-speech-ingress"));
  const mobileRoleDir = path.join(root, "roles", "Ilias");
  const voiceRoleDir = path.join(root, "roles", "Voice");
  const mobileRule = {
    id: "mobile-audio",
    name: "mobile audio",
    enabled: true,
    routeKinds: ["rabilink" as const],
    template: "{message}"
  };
  const mobileRoute = routeProfile(root, {
    id: "mobile-main",
    name: "Mobile main",
    agentRoleId: "Ilias",
    resolvedPipeline: resolvePipeline("agent"),
    notificationRules: [mobileRule]
  });
  const voiceRoute = routeProfile(root, {
    id: "voice-main",
    name: "Voice main",
    agentRoleId: "Voice",
    notificationRules: [{
      id: "host-voice",
      name: "host voice",
      enabled: true,
      routeKinds: ["voice_transcript"],
      template: "{message}"
    }]
  });
  const managerRoutes = [
    { id: "VoiceRuntime", speechEnabled: true, rabiLinkEnabled: false, routeProfileIds: ["voice-main"] },
    { id: "MobileRuntime", speechEnabled: false, rabiLinkEnabled: true, routeProfileIds: ["mobile-main"] }
  ];
  const deliveredRuntimeRoutes: string[] = [];

  await withForwardingConfig({
    agentAdapters: [],
    dataDir: path.join(root, "gateway-data"),
    memoryDataDir: path.join(root, "host-history"),
    routeProfiles: [voiceRoute, mobileRoute],
    rolesDir: path.join(root, "roles")
  }, async () => {
    const completedAt = Date.now();
    const control = new ManagerSpeechControl({
      serviceUrl: () => "http://127.0.0.1:8781",
      personas: () => [],
      route: routeId => managerRoutes.find(route => route.id === routeId),
      routes: () => managerRoutes,
      deliverTranscript: async ({ routeId, record: ingress }) => {
        deliveredRuntimeRoutes.push(routeId);
        const forwarding = createSpeechIngressForwarding(ingress, {
          gatewayId: routeId,
          routeProfileId: ingress.routeProfileId
        });
        const result = await forwardMessageAndWait(forwarding.routeKind, forwarding.record);
        return result.sentPacketCount === 1
          ? { status: "delivered", reason: "test_agent_owner_accepted" }
          : { status: "failed", reason: result.reason || result.status };
      },
      appendRouteLog: () => {},
      speechIngressStore: ingressStore
    });

    const result = await control.acceptMessage({
      recordId: "mobile-audio-one",
      text: "从手机继续处理。",
      sessionId: "phone-session-one",
      messageAdapterType: "rabilink",
      routeProfileId: "mobile-main",
      source: "mobile_audio_stream",
      transport: "rabispeech_remote_audio",
      channelType: "rabilink.mobile_audio",
      sourceDeviceId: "phone-one",
      sourceDeviceName: "测试手机",
      sourceDeviceKind: "mobile",
      sourceStreamId: "phone-one-audio-stream-7",
      sourceHostId: "host-one",
      sourceHostName: "Studio PC",
      provider: "faster-whisper",
      model: "large-v3-turbo",
      language: "zh",
      sampleRate: 16_000,
      audioFormat: "pcm_s16le",
      channels: 1,
      peak: 0.42,
      rms: 0.18,
      startedAt: new Date(completedAt - 2_000).toISOString(),
      completedAt: new Date(completedAt).toISOString(),
      ingestedAt: new Date(completedAt + 100).toISOString(),
      duration: 2,
      segments: [{
        id: 0,
        start: 0,
        end: 2,
        text: "从手机继续处理。",
        voiceprintId: "voiceprint-phone-speaker",
        speakerClusterId: "voiceprint-phone-speaker",
        speakerScore: 0.88,
        speakerDecision: "voiceprint_candidate",
        words: [{ word: "手机", start: 0.2, end: 0.5, probability: 0.93 }]
      }]
    });

    assert.equal(result.status, "delivered");
    assert.deepEqual(deliveredRuntimeRoutes, ["MobileRuntime"]);
    assert.equal(ingressStore.list().length, 1);
    assert.equal(fs.existsSync(path.join(voiceRoleDir, "voice-transcripts.jsonl")), false);
    assert.equal(fs.existsSync(path.join(voiceRoleDir, "desktop-pet", "transcripts")), false);
    const transcriptRoot = path.join(mobileRoleDir, "desktop-pet", "transcripts");
    const transcriptFiles = fs.readdirSync(transcriptRoot, { recursive: true }).map(String).filter(name => name.endsWith(".json"));
    assert.equal(transcriptFiles.length, 1);
    const petTranscript = JSON.parse(fs.readFileSync(path.join(transcriptRoot, transcriptFiles[0]), "utf8"));
    assert.equal(petTranscript.personaId, "Ilias");
    assert.equal(petTranscript.kind, "asr");
    assert.equal(petTranscript.id, "mobile-audio-one");

    const voiceRows = fs.readFileSync(path.join(mobileRoleDir, "voice-transcripts.jsonl"), "utf8")
      .trim().split(/\r?\n/).map(line => JSON.parse(line) as Record<string, unknown>);
    assert.equal(voiceRows.length, 1);
    assert.equal(petTranscript.text, voiceRows[0].rawMessage);
    assert.equal(voiceRows[0].adapterType, "rabilink");
    assert.equal(voiceRows[0].sourceDeviceId, "phone-one");
    assert.equal(voiceRows[0].sourceStreamId, "phone-one-audio-stream-7");
    assert.equal(voiceRows[0].sourceHostId, "host-one");
    assert.equal(voiceRows[0].provider, "faster-whisper");
    assert.equal(voiceRows[0].rms, 0.18);
    assert.equal((voiceRows[0].segments as Array<Record<string, unknown>>)[0]?.voiceprintId, "voiceprint-phone-speaker");
    assert.equal(((voiceRows[0].segments as Array<Record<string, unknown>>)[0]?.words as Array<Record<string, unknown>>)[0]?.probability, 0.93);

    const historyRows = fs.readFileSync(path.join(mobileRoleDir, "conversation", "current.jsonl"), "utf8")
      .trim().split(/\r?\n/).map(line => JSON.parse(line) as Record<string, unknown>);
    const conversationRows = historyRows.filter(row => row.adapter === "rabilink");
    assert.deepEqual(historyRows.filter(row => row.adapter === "automation-message").map(row => row.text), [petTranscript.text]);
    assert.equal(conversationRows.length, 1);
    assert.equal(conversationRows[0].direction, "inbound");
    assert.equal(conversationRows[0].adapter, "rabilink");
    assert.equal(conversationRows[0].sourceDeviceId, "phone-one");
    assert.equal(conversationRows[0].sourceStreamId, "phone-one-audio-stream-7");
    assert.equal(conversationRows[0].rms, 0.18);

    const packetRows = fs.readFileSync(path.join(mobileRoleDir, "agent-packets.jsonl"), "utf8")
      .trim().split(/\r?\n/).map(line => JSON.parse(line) as { text: string });
    assert.equal(packetRows.length, 1);
    assert.match(packetRows[0].text, /来源设备：phone-one/);
    assert.doesNotMatch(packetRows[0].text, /"sourceStreamId"/);
    assert.match(packetRows[0].text, /"targetDeviceIds":\["phone-one"\]/);
    assert.doesNotMatch(packetRows[0].text, /"targetDeviceIds":\["phone-one-audio-stream-7"\]/);

    const contextMatch = packetRows[0].text.match(/回传定位：(\{[^\r\n]+\})/);
    assert.ok(contextMatch?.[1]);
    const locator = JSON.parse(contextMatch[1]);
    const replyContext = { routeProfileId: locator.routeId, roleId: "Ilias", adapterType: locator.channel,
      targetType: locator.channel, messageId: locator.params.sourceMessageId, targetDeviceIds: locator.params.targetDeviceIds };
    let relayBody: Record<string, unknown> = {};
    const relay = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      request.on("end", () => {
        relayBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, status: "queued", messages: [{ id: "mobile-reply-one" }] }));
      });
    });
    await new Promise<void>((resolve, reject) => {
      relay.once("error", reject);
      relay.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = relay.address();
      assert.ok(address && typeof address === "object");
      const reply = await handleAgentReply({
        text: "已经从原手机继续处理。",
        replyContext
      }, {
        rootDir: root,
        routeRoot: path.join(root, "data", "route"),
        rolesRoot: path.join(root, "roles"),
        runtimes: [{
          id: "MobileRuntime",
          routeProfiles: [{ id: "mobile-main", agentRoleId: "Ilias" }],
          rabiLinkRelay: {
            enabled: true,
            url: `http://127.0.0.1:${address.port}`,
            token: "test-relay-token",
            deviceId: "host-one"
          },
          messageAdapterPolicies: {
            rabilink: { outputEnabled: true, supportedOutputs: ["text"] }
          }
        }]
      });
      assert.equal(reply.ok, true);
      assert.equal(reply.status, "sent");
      assert.deepEqual(relayBody.targetDeviceIds, ["phone-one"]);
      assert.notDeepEqual(relayBody.targetDeviceIds, ["phone-one-audio-stream-7"]);
      assert.equal(relayBody.taskId, "mobile-audio-one");

      const repliedConversationRows = fs.readFileSync(path.join(mobileRoleDir, "conversation", "current.jsonl"), "utf8")
        .trim().split(/\r?\n/).map(line => JSON.parse(line) as Record<string, unknown>)
        .filter(row => row.adapter === "rabilink");
      assert.equal(repliedConversationRows.length, 2);
      assert.deepEqual(repliedConversationRows.map(row => row.direction), ["inbound", "outbound"]);
      assert.equal(repliedConversationRows[1].adapter, "rabilink");
    } finally {
      await new Promise<void>(resolve => relay.close(() => resolve()));
    }
  });
});

test("forwardMessageAndWait reports matched packets separately from adapter delivery", async () => {
  const root = tempDir();
  const routeDataDir = path.join(root, "roles", "Rabi");
  const route = routeProfile(root, {
    notificationRules: [{
      id: "direct",
      name: "direct",
      enabled: true,
      routeKinds: ["direct_at"],
      template: "matched {message}"
    }]
  });

  await withForwardingConfig({
    agentAdapters: [],
    dataDir: path.join(root, "data"),
    memoryDataDir: routeDataDir,
    routeProfiles: [route]
  }, async () => {
    const result = await forwardMessageAndWait("direct_at", groupMessage());

    assert.equal(result.status, "routed");
    assert.equal(result.reason, "no_agent_adapter");
    assert.deepEqual(result.matchedRuleIds, ["direct"]);
    assert.equal(result.sentPacketCount, 1);
    assert.deepEqual(result.adapterOutcomes, []);

    const packetLog = fs.readFileSync(path.join(routeDataDir, "agent-packets.jsonl"), "utf8");
    assert.match(packetLog, /matched/);
    const situations = fs.readdirSync(path.join(routeDataDir, "conversation", "situations"))
      .filter(file => file.endsWith(".json"));
    assert.equal(situations.length, 1);
    const situation = JSON.parse(fs.readFileSync(path.join(routeDataDir, "conversation", "situations", situations[0]!), "utf8"));
    assert.equal(situation.decisions.mayParticipate, true);
    assert.equal(situation.decisions.mayCreateOrUpdateCurrentProjectRecords, false);
    assert.doesNotMatch(JSON.stringify(situation), /\[CQ:at,qq=12345\] hello/);
    assert.equal(listIdentityEndpointAccounts(routeDataDir).length, 1);
    assert.equal(listIdentityEndpointAccounts(routeDataDir)[0]?.senderStableId, "42");
    assert.equal(listIdentityParticipants(routeDataDir)[0]?.status, "candidate");
    assert.equal(fs.existsSync(path.join(routeDataDir, "codex-notifications.jsonl")), false);
  });
});

test("forwardMessageAndWait surfaces adapter delivery failures", async () => {
  const root = tempDir();
  const route = routeProfile(root, {
    dataDir: path.join(root, "route-data"),
    notificationRules: [{
      id: "direct",
      name: "direct",
      enabled: true,
      routeKinds: ["direct_at"],
      template: "matched"
    }]
  });

  await withForwardingConfig({
    agentAdapters: ["codex"],
    dataDir: path.join(root, "data"),
    memoryDataDir: path.join(root, "route-data"),
    routeProfiles: [route]
  }, async () => {
    const result = await forwardMessageAndWait("direct_at", groupMessage());

    assert.equal(result.status, "failed");
    assert.equal(result.matchedRuleCount, 1);
    assert.equal(result.sentPacketCount, 1);
    assert.equal(result.adapterOutcomes.length, 1);
    assert.equal(result.adapterOutcomes[0].adapter, "codex");
    assert.equal(result.adapterOutcomes[0].status, "failed");
    assert.match(result.adapterOutcomes[0].error ?? "", /Real Agent adapter delivery is disabled in the Node test runner/);
  });
});

test("forwardMessageAndWait records replayable delivery attempts", async () => {
  const root = tempDir();
  const dataDir = path.join(root, "data");
  const route = routeProfile(root, {
    notificationRules: [{
      id: "direct",
      name: "direct",
      enabled: true,
      routeKinds: ["direct_at"],
      template: "matched {message}"
    }]
  });

  await withForwardingConfig({
    agentAdapters: [],
    dataDir,
    memoryDataDir: path.join(root, "route-data"),
    routeProfiles: [route]
  }, async () => {
    const result = await forwardMessageAndWait("direct_at", groupMessage());
    const attempts = await readDeliveryReplayAttempts(dataDir);

    assert.equal(result.status, "routed");
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].routeKind, "direct_at");
    assert.equal(attempts[0].messageId, "msg-1");
    assert.equal(attempts[0].packets.length, 1);
    assert.match(attempts[0].packets[0].message, /matched/);
  });
});

test("batch replay preserves each original delivery instead of merging into primary", async () => {
  const root = tempDir();
  const dataDir = path.join(root, "data");
  const route = routeProfile(root, {
    notificationRules: [{
      id: "direct",
      name: "direct",
      enabled: true,
      routeKinds: ["direct_at"],
      template: "matched {message}"
    }]
  });

  await withForwardingConfig({
    agentAdapters: ["codex"],
    dataDir,
    memoryDataDir: path.join(root, "route-data"),
    routeProfiles: [route]
  }, async () => {
    await forwardMessageAndWait("direct_at", groupMessage({ messageId: "msg-1", rawMessage: "[CQ:at,qq=12345] one" }));
    await forwardMessageAndWait("direct_at", groupMessage({ messageId: "msg-2", rawMessage: "[CQ:at,qq=12345] two" }));
    const failedAttempts = (await readDeliveryReplayAttempts(dataDir)).filter((attempt) => attempt.result.status === "failed");
    const target = { kind: "session", agentTargetId: "local:codex", agentAdapter: "codex",
      sessionId: "fixture-session", sessionName: "Fixture", workspace: root } as const;
    const frozen = failedAttempts.map((attempt, index) => ({ ...attempt,
      attemptId: `frozen-${index}`, time: 1710000000 + index,
      packets: attempt.packets.map(packet => ({ ...packet, rule: { ...packet.rule!, agentTarget: target } }))
    }));
    for (const attempt of frozen) appendDeliveryReplayAttempt(dataDir, attempt);
    const packet = frozen[0].packets[0];
    const deliveryId = `automation-${createHash("sha256").update(JSON.stringify([packet.routeId, packet.ruleId, packet.delivery!.deliveryId, target])).digest("hex")}`;
    const stateDirectory = path.join(dataDir, "automation-deliveries");
    fs.mkdirSync(stateDirectory, { recursive: true });
    fs.writeFileSync(path.join(stateDirectory, `${deliveryId}.json`), JSON.stringify({ deliveryId, target, status: "delivered" }));
    fs.appendFileSync(path.join(dataDir, "delivery-replay-ledger.jsonl"), '{"attemptId":"bad-row"}\n');

    const replay = await replayDeliveryAttempts(dataDir, {
      mode: "merge",
      attemptIds: [frozen[1].attemptId, "missing-row", "bad-row", failedAttempts[0].attemptId, frozen[0].attemptId, frozen[1].attemptId]
    });

    assert.equal(replay.mode, "merge");
    assert.equal(replay.ok, false);
    assert.deepEqual(replay.replayedAttemptIds, frozen.map(attempt => attempt.attemptId));
    assert.equal(replay.result?.sentPacketCount, 2);
    assert.equal(replay.result?.adapterOutcomes[0].status, "delivered");
    assert.match(replay.result?.adapterOutcomes[1].error ?? "", /Original delivery state is unavailable/);
    assert.deepEqual(Object.fromEntries(replay.items!.map(item => [item.attemptId, item.status])), {
      [frozen[0].attemptId]: "delivered", [frozen[1].attemptId]: "pending_confirmation",
      [failedAttempts[0].attemptId]: "pending_confirmation", "missing-row": "not_found", "bad-row": "ledger_incomplete"
    });
    const repeated = await replayDeliveryAttempts(dataDir, { mode: "merge", attemptId: frozen[0].attemptId });
    assert.equal(repeated.items?.[0].status, "already_delivered");
    assert.deepEqual(repeated.replayedAttemptIds, []);
    assert.equal((await replayDeliveryAttempts(dataDir, { mode: "single", attemptIds: frozen.map(attempt => attempt.attemptId) })).ok, false);
  });
});

test("legacy replay without a target fails closed for single and batch retry", async () => {
  const root = tempDir(); const dataDir = path.join(root, "data");
  appendDeliveryReplayAttempt(dataDir, {
    attemptId: "legacy", time: 1710000000, routeKind: "direct_at", messageId: "old", record: groupMessage(), extraValues: {},
    packets: [{ routeId: "main", ruleId: "direct", message: "historical message" }],
    result: { routeKind: "direct_at", messageId: "old", status: "failed", matchedRuleIds: ["direct"], matchedRuleCount: 1, sentPacketCount: 1, adapterOutcomes: [], routes: [] }
  });
  for (const mode of ["single", "merge"] as const) {
    const replay = await replayDeliveryAttempts(dataDir, { attemptId: "legacy", mode });
    assert.equal(replay.ok, false); assert.match(replay.error ?? "", /no recorded target/);
    assert.equal((await readDeliveryReplayAttempts(dataDir)).length, 1);
  }
});

test("replayDeliveryAttempts can backfill a stored message by route kind and message id", async () => {
  const root = tempDir();
  const dataDir = path.join(root, "data");
  const memoryDataDir = path.join(root, "route-data");
  fs.mkdirSync(memoryDataDir, { recursive: true });
  fs.appendFileSync(path.join(memoryDataDir, "private-messages.jsonl"), `${JSON.stringify({
    time: 1710000000,
    userId: 42,
    rawMessage: "old private message",
    messageId: "old-1",
    senderName: "Alice"
  })}\n`, "utf8");
  const route = routeProfile(root, {
    notificationRules: [{
      id: "private",
      name: "private",
      enabled: true,
      routeKinds: ["private"],
      template: "matched {message}"
    }]
  });

  await withForwardingConfig({
    agentAdapters: [],
    dataDir,
    memoryDataDir,
    routeProfiles: [route]
  }, async () => {
    const replay = await replayDeliveryAttempts(dataDir, {
      routeKind: "private",
      messageId: "old-1"
    });

    assert.equal(replay.ok, true);
    assert.equal(replay.result?.status, "routed");
    assert.equal(replay.result?.sentPacketCount, 1);
    const attempts = await readDeliveryReplayAttempts(dataDir);
    assert.equal(attempts.at(-1)?.replayOfAttemptId, "stored:private:old-1");
  });
});


test("scheduled and manual runs resolve busy policy from the selected rule owner", () => {
  const route: Pick<RouteProfile, "automationRules"> = { automationRules: [
    { id: "normal", trigger: { type: "schedule", schedule: { id: "s1", type: "interval", skipWhenAgentBusy: false } }, action: { type: "deliver_agent" } },
    { id: "skip", trigger: { type: "schedule", schedule: { id: "s2", type: "daily_time", skipWhenAgentBusy: true } }, action: { type: "deliver_agent" } },
    { id: "inherit", trigger: { type: "schedule", schedule: { id: "s3", type: "once_at" } }, action: { type: "deliver_agent" } }
  ] };
  assert.equal(scheduledAutomationBusyPolicy(route, "normal", true), false);
  assert.equal(scheduledAutomationBusyPolicy(route, "skip", false), true);
  assert.equal(scheduledAutomationBusyPolicy(route, "inherit", true), true);
  assert.equal(scheduledAutomationBusyPolicy(route, "inherit", false), false);
  assert.equal(scheduledAutomationBusyPolicy(route, undefined, true), true);
  assert.equal(scheduledAutomationBusyPolicy(route, "missing", false), false);
});
