import assert from "node:assert/strict";
import test from "node:test";
import type { GatewayDefinition } from "../src/types";
import { addRouteAgent, applyRouteAgentDraft, removeRouteAgent, routeAgentNeedsPrimarySetup, selectRouteAgent, selectPeerRouteSession } from "../src/routeAgentTargetEditor";
import { remoteAgentTargetKey, resolvePrimaryAgentTarget, setRouteAgentTargetEnabled } from "../../src/shared/routeAgentTargets";

const first = { instanceId: "computer-a", agentId: "codex-one" };
const second = { instanceId: "computer-b", agentId: "codex-one" };
function route(): GatewayDefinition {
  return { id: "route", agentAdapters: ["codex", "dsh"], primaryAgentAdapter: "codex", codexThreadId: "local-thread", codexCwd: "C:/Project", dshSessionId: "local-dsh" } as GatewayDefinition;
}

test("adding the first local or peer connection leaves primary selection empty", () => {
  const local = { id: "local-route" } as GatewayDefinition;
  addRouteAgent(local, "minimaxCode");
  assert.deepEqual(local.agentAdapters, ["minimaxCode"]);
  assert.equal(local.primaryAgentTarget, "");
  assert.equal(resolvePrimaryAgentTarget(local), undefined);

  const peer = { id: "peer-route", agentAdapters: [] } as GatewayDefinition;
  addRouteAgent(peer, "codex", first.instanceId, first.agentId, "pc-a");
  assert.equal(peer.remoteAgentTargets?.[0].id, remoteAgentTargetKey({ ...first, ownerDeviceId: "pc-a" }));
  assert.equal(peer.primaryAgentTarget, "");
  assert.equal(resolvePrimaryAgentTarget(peer), undefined);
});

test("a saved required session and workspace belong to the selected primary Agent", () => {
  const draft = Object.assign(route(), { minimaxCodeSessionId: "minimax-task", minimaxCodeCwd: "" });
  addRouteAgent(draft, "minimaxCode");
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:minimaxCode"), true);
  draft.minimaxCodeCwd = "C:/MiniMax";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:minimaxCode"), false);
  assert.equal(draft.primaryAgentTarget, "local:codex");

  addRouteAgent(draft, "workbuddy");
  draft.workbuddySessionId = "workbuddy-task";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:workbuddy"), true);
  draft.workbuddyCwd = "C:/WorkBuddy";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:workbuddy"), false);
});

test("a DSH bot destination does not require ordinary session fields or a network check", () => {
  const draft = route();
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:dsh"), true);
  draft.dshCwd = "C:/DSH";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:dsh"), false);
  draft.dshCwd = undefined;
  draft.dshSessionId = undefined;
  draft.dshPrimaryBot = { kind: "ds_bot", agentAdapter: "dsh", agentTargetId: "local:dsh",
    botId: "bot", botName: "Bot", botScopeId: "scope" };
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:dsh"), false);
});

test("Doubao CLI asks for a native task and workspace only when used as primary", () => {
  const draft = Object.assign(route(), { doubaoCliSessionId: "", doubaoCliCwd: "" });
  addRouteAgent(draft, "doubaoCli");
  assert.equal(draft.primaryAgentTarget, "local:codex");
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:doubaoCli"), true);
  draft.doubaoCliSessionId = "doubao-task";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:doubaoCli"), true);
  draft.doubaoCliCwd = "C:/Doubao";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:doubaoCli"), false);
});

test("a peer setup uses only its Route reference and keeps different owners independent", () => {
  const draft = route();
  addRouteAgent(draft, "dsh", first.instanceId, first.agentId, "pc-a");
  addRouteAgent(draft, "dsh", second.instanceId, second.agentId, "pc-b");
  const a = remoteAgentTargetKey({ ...first, ownerDeviceId: "pc-a" });
  const b = remoteAgentTargetKey({ ...second, ownerDeviceId: "pc-b" });
  draft.dshCwd = "C:/Local";
  assert.equal(routeAgentNeedsPrimarySetup(draft, a), true);
  selectPeerRouteSession(draft, a, { sessionId: "a" });
  assert.equal(routeAgentNeedsPrimarySetup(draft, a), true);
  selectPeerRouteSession(draft, a, { sessionId: "a", workspace: "/a" });
  assert.equal(routeAgentNeedsPrimarySetup(draft, a), false);
  assert.equal(routeAgentNeedsPrimarySetup(draft, b), true);
});

test("standalone, handoff and default-capable agents do not require a saved session", () => {
  const draft = route();
  for (const provider of ["aider", "trae", "zed", "marvis", "codex", "copilotCli", "openclaw", "voice-assistant"]) {
    addRouteAgent(draft, provider);
    assert.equal(routeAgentNeedsPrimarySetup(draft, `local:${provider}`), false, provider);
  }
  addRouteAgent(draft, "deviceAgent", first.instanceId, first.agentId, "pc-a");
  assert.equal(routeAgentNeedsPrimarySetup(draft, remoteAgentTargetKey({ ...first, ownerDeviceId: "pc-a" })), false);
});

test("service agents check saved target identity without requiring a filesystem workspace", () => {
  const draft = route();
  addRouteAgent(draft, "astrbot");
  addRouteAgent(draft, "grokBot");
  draft.astrbotSessionId = "astrbot-chat";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:astrbot"), true);
  draft.astrbotUrl = "https://chat.example.com";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:astrbot"), false);
  draft.grokBotSessionId = "legacy-session";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:grokBot"), true);
  draft.grokBotAgentId = "bot";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:grokBot"), false);
});

test("Qoder needs a resume template only when the Route binds an existing session", () => {
  const draft = route();
  addRouteAgent(draft, "qoder");
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:qoder"), false);
  draft.qoderSessionId = "existing-task";
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:qoder"), true);
  draft.qoderResumeArgs = '["--resume","{sessionId}"]';
  assert.equal(routeAgentNeedsPrimarySetup(draft, "local:qoder"), false);
});

test("selecting a peer task changes only that Route target reference", () => {
  const draft = route();
  addRouteAgent(draft, "codex", first.instanceId, first.agentId, "pc-a");
  addRouteAgent(draft, "codex", second.instanceId, second.agentId, "pc-b");
  const id = remoteAgentTargetKey({ ...first, ownerDeviceId: "pc-a" });
  const untouched = structuredClone(draft.remoteAgentTargets![1]);
  selectPeerRouteSession(draft, id, { sessionId: "task-a", sessionName: "Task A", workspace: "/a" });
  assert.equal(draft.remoteAgentTargets![0].sessionId, "task-a");
  assert.deepEqual(draft.remoteAgentTargets![1], untouched);
  assert.equal(draft.codexThreadId, "local-thread");
  assert.equal(draft.codexCwd, "C:/Project");
});

test("adding multiple remote Codex targets preserves local form and primary; same target deduplicates", () => {
  const draft = route();
  addRouteAgent(draft, "codex", first.instanceId, first.agentId);
  addRouteAgent(draft, "codex", second.instanceId, second.agentId);
  addRouteAgent(draft, "codex", first.instanceId, first.agentId);
  assert.deepEqual(draft.agentAdapters, ["codex", "dsh"]);
  assert.equal(draft.remoteAgentTargets?.length, 2);
  assert.equal(draft.primaryAgentTarget, "local:codex");
  assert.equal(draft.codexThreadId, "local-thread");
  assert.equal(draft.codexCwd, "C:/Project");
});

test("select and remove operate on exact instance identity without selecting a fallback", () => {
  const draft = route();
  addRouteAgent(draft, "codex", first.instanceId, first.agentId);
  addRouteAgent(draft, "codex", second.instanceId, second.agentId);
  selectRouteAgent(draft, remoteAgentTargetKey(second));
  assert.deepEqual(resolvePrimaryAgentTarget(draft)?.binding, second);
  removeRouteAgent(draft, remoteAgentTargetKey(first));
  assert.deepEqual(resolvePrimaryAgentTarget(draft)?.binding, second);
  removeRouteAgent(draft, "local:codex");
  assert.deepEqual(draft.agentAdapters, ["dsh"]);
  assert.equal(draft.codexThreadId, "local-thread");
  assert.deepEqual(resolvePrimaryAgentTarget(draft)?.binding, second);
  removeRouteAgent(draft, remoteAgentTargetKey(second));
  assert.equal(draft.primaryAgentTarget, "");
  assert.equal(resolvePrimaryAgentTarget(draft), undefined);
  addRouteAgent(draft, "codex");
  assert.equal(resolvePrimaryAgentTarget(draft), undefined);
  selectRouteAgent(draft, "local:codex");
  assert.equal(resolvePrimaryAgentTarget(draft)?.id, "local:codex");
});

test("legacy migration retains remote primary and local fields across JSON round trip", () => {
  const draft = route();
  draft.agentInstanceBindings = { codex: first };
  applyRouteAgentDraft(draft);
  assert.equal("agentInstanceBindings" in draft, false);
  assert.equal(draft.primaryAgentTarget, remoteAgentTargetKey(first));
  const reloaded: GatewayDefinition = JSON.parse(JSON.stringify(draft));
  applyRouteAgentDraft(reloaded);
  assert.deepEqual(reloaded, JSON.parse(JSON.stringify(draft)));
  assert.equal(reloaded.codexThreadId, "local-thread");
  assert.deepEqual(reloaded.agentAdapters, ["codex", "dsh"]);
  selectRouteAgent(reloaded, "remote:missing:missing");
  assert.equal(reloaded.primaryAgentTarget, remoteAgentTargetKey(first));
});

test("a disabled Route Agent stays in the draft and cannot be selected until enabled", () => {
  const draft = route();
  applyRouteAgentDraft(draft);
  applyRouteAgentDraft(draft, setRouteAgentTargetEnabled(draft, "local:dsh", false));
  assert.deepEqual(draft.agentAdapters, ["codex", "dsh"]);
  selectRouteAgent(draft, "local:dsh");
  assert.equal(draft.primaryAgentTarget, "local:codex");

  applyRouteAgentDraft(draft, setRouteAgentTargetEnabled(draft, "local:dsh", true));
  assert.equal(draft.disabledAgentTargets, undefined);
  selectRouteAgent(draft, "local:dsh");
  assert.equal(resolvePrimaryAgentTarget(draft)?.id, "local:dsh");
  assert.equal(draft.dshSessionId, "local-dsh");
});
