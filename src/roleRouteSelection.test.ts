import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { config, type RouteProfile } from "./config.js";
import { forwardMessageAndWait, recordMessageContextOnly } from "./forwarding.js";
import { handleAgentReply, type AgentReplyOptions } from "./outbox.js";
import { appendDeliveryReplayAttempt } from "./deliveryReplayLedger.js";
import { replayDeliveryAttempts } from "./deliveryReplay.js";
import { resolvePipeline } from "./pipelines.js";
import { voiceReceivedAutomationInput } from "./manager/recordingAutomationDispatch.js";

function fixture(t: test.TestContext) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "role-route-selection-"));
  t.after(() => fs.rmSync(rootDir, { force: true, recursive: true }));
  const rolesRoot = path.join(rootDir, "roles"), routeRoot = path.join(rootDir, "routes");
  const route = (id: string, agentRoleId: string, name = id): RouteProfile => ({
    id, name, enabled: true, agentRoleId, rolesDir: rolesRoot, agentRoleFile: "persona.md",
    dataDir: path.join(routeRoot, id), recentMessageLimit: 10, resolvedPipeline: resolvePipeline("qq_chat"),
    notificationRules: [], routeVariables: {}
  });
  return { rootDir, rolesRoot, routeRoot, route };
}

function setRoutes(t: test.TestContext, rootDir: string, routeProfiles: RouteProfile[]) {
  const { dataDir, memoryDataDir, rolesDir, agentRoleId, routeProfiles: previous } = config;
  t.after(() => { Object.assign(config, { dataDir, memoryDataDir, rolesDir, agentRoleId, routeProfiles: previous }); });
  Object.assign(config, { routeProfiles, dataDir: path.join(rootDir, "data"), memoryDataDir: path.join(rootDir, "memory"),
    rolesDir: path.join(rootDir, "roles"), agentRoleId: "target" });
}

const dryRun = { recordInbound: false, logReplayAttempt: false };

test("explicit endpoint ID selects only that Route for delivery and context, with ordinary fan-out preserved", async t => {
  const { rootDir, route } = fixture(t);
  const profiles = [route("by-role", "target"), route("by-name", "other", "target"), route("target", "owner")];
  setRoutes(t, rootDir, profiles);
  const message = { time: 1, messageId: "collision", rawMessage: "fixture", source: "webhook", adapterType: "webhook" };
  const selected = { ...message, routeProfileId: "target" };
  const result = await forwardMessageAndWait("voice_transcript", selected, {}, dryRun);
  assert.deepEqual(result.routes.map(r => r.routeId), ["target"]);
  assert.equal(await recordMessageContextOnly("voice_transcript", selected, { appendRoleRecord: false }), 1);
  const broadcast = await forwardMessageAndWait("voice_transcript", message, {}, dryRun);
  assert.deepEqual(broadcast.routes.map(r => r.routeId), profiles.map(r => r.id));
  profiles[2].enabled = false;
  const disabled = await forwardMessageAndWait("voice_transcript", selected, {}, dryRun);
  assert.equal(disabled.reason, "no_active_route_profile");
});

test("local automation events select actual role bindings, never a colliding ID, remote role or unbound Route", async t => {
  const { rootDir, route } = fixture(t);
  setRoutes(t, rootDir, [
    route("target", "different"), route("one", "target"), route("two", "target"),
    route("unbound", ""), { ...route("remote", "target"), agentRoleDeviceId: "other-host" }
  ]);
  const speech = voiceReceivedAutomationInput("target", JSON.stringify({ id: "speech-" + "0".repeat(32), time: 1, duration: 2 }))!;
  const spoken = await forwardMessageAndWait(speech.routeKind, speech.record, speech.templateValues, dryRun);
  assert.deepEqual(spoken.routes.map(r => r.routeId), ["one", "two"]);
  const event = { time: 1, messageId: "health", rawMessage: "fixture", source: "wearable-health", adapterType: "wearable" };
  const alert = await forwardMessageAndWait("wearable_health_alert", { ...event, targetRoleId: "target" }, {}, dryRun);
  assert.deepEqual(alert.routes.map(r => r.routeId), ["one", "two"]);
  for (const kind of ["wearable_health_alert", "recording_window", "voice_received"] as const) {
    const missing = await forwardMessageAndWait(kind, { ...event, routeProfileId: "target" }, {}, dryRun);
    assert.equal(missing.reason, "no_active_route_profile", kind);
  }
});

test("a local role alias cannot intercept another gateway's remote role panel reply", async t => {
  const { rootDir, rolesRoot, routeRoot } = fixture(t);
  let writes = 0;
  const options: AgentReplyOptions = {
    rootDir, rolesRoot, routeRoot,
    runtimes: [
      { id: "first", agentRoleId: "target", routeProfiles: [{ id: "unrelated", name: "target" }] },
      { id: "second", routeProfiles: [{ id: "target", agentRoleId: "other", agentRoleDeviceId: "other-host" }] }
    ],
    appendRolePanelTimeline: async () => { writes++; throw new Error("Unexpected local timeline append"); }
  };
  const panel = { targetType: "role_panel", adapterType: "rolePanel", roleId: "other" };
  fs.mkdirSync(path.join(routeRoot, "first"), { recursive: true });
  fs.writeFileSync(path.join(routeRoot, "first", "group-messages.jsonl"), JSON.stringify({ messageId: "shared-id", groupId: "fixture" }) + "\n");
  for (const [runtimeRouteId, messageId] of [["second", undefined], [undefined, undefined], ["second", "shared-id"]]) {
    const result = await handleAgentReply({ text: "fixture", deliveryId: "collision", replyContext: {
      ...panel, runtimeRouteId, messageId, routeProfileId: "target" } }, options);
    assert.equal(result.status, "blocked");
    assert.match(result.reason ?? "", /REMOTE_PERSONA_OWNER_REQUIRED/);
    assert.equal(result.routeProfileId, "target");
  }
  assert.equal(writes, 0);
});

test("ordinary reply fallback still accepts a sole gateway and a legacy gateway with no profile", async t => {
  const { rootDir, routeRoot, rolesRoot } = fixture(t);
  const options: AgentReplyOptions = { rootDir, routeRoot, rolesRoot, runtimes: [{ id: "gateway", agentRoleId: "role" }],
    appendRolePanelTimeline: async (_roleId, message) => ({ message, appended: true }) };
  const panel = { targetType: "role_panel", adapterType: "rolePanel", roleId: "role" };
  const send = (replyContext: object) => handleAgentReply({ text: "fixture", deliveryId: "fixture", replyContext }, options);
  assert.equal((await send(panel)).routeProfileId, "gateway");
  assert.equal((await send({ ...panel, routeProfileId: "role" })).status, "blocked");
  assert.equal((await send({ ...panel, runtimeRouteId: "gateway", routeProfileId: "role" })).routeProfileId, "gateway");
});

test("archived wearable alerts migrate the old role field only for replay and keep the original owner check", async t => {
  const { rootDir, route } = fixture(t);
  setRoutes(t, rootDir, [route("target", "different"), route("owner-route", "target")]);
  const routeKind = "wearable_health_alert", messageId = "archived-health";
  appendDeliveryReplayAttempt(config.dataDir, {
    attemptId: "archived", time: 1, routeKind, messageId, extraValues: {},
    record: { time: 1, messageId, rawMessage: "fixture", source: "wearable-health", adapterType: "wearable", routeProfileId: "target" },
    packets: [{ routeId: "owner-route", ruleId: "health-rule", message: "fixture", ownerFingerprint: "old-owner", recipients: [],
      rule: { id: "health-rule", name: "Alert", enabled: true, routeKinds: [routeKind], template: "",
        agentTarget: { kind: "recipient", recipientId: "primary" } } }],
    result: { routeKind, messageId, status: "failed", matchedRuleIds: ["health-rule"], matchedRuleCount: 1, sentPacketCount: 1,
      routes: [], adapterOutcomes: [] }
  });
  // Packet formatting uses the owning Manager URL. The archived owner check
  // must reject the simulated replay before any delivery can be attempted.
  const previousUrl = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = "http://127.0.0.1:1";
  t.after(() => {
    if (previousUrl === undefined) delete process.env.GATEWAY_MANAGER_URL;
    else process.env.GATEWAY_MANAGER_URL = previousUrl;
  });
  const replay = await replayDeliveryAttempts(config.dataDir, { attemptId: "archived" });
  assert.deepEqual(replay.result?.routes.map(r => r.routeId), ["owner-route"]);
  assert.equal(replay.ok, false);
  assert.match(replay.result?.adapterOutcomes[0]?.error ?? "", /original Agent binding changed/);
});
