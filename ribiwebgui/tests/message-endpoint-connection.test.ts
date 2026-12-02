import assert from "node:assert/strict";
import test from "node:test";
import { agentTileStatus, canRefreshMessageConnection, messageEndpointConnection, messageEndpointTileStatus } from "../../src/plugins/io.rabiroute.manager.message-adapter-control/web/messageEndpointConnection";
import { createConnectorRecovery } from "../../src/plugins/io.rabiroute.manager.message-adapter-control/web/connectorRecovery";
import type { GatewayDefinition, RuntimeStatus } from "../src/types";

const route = {
  id: "current-route",
  enabled: true,
  napcatInstances: [{ id: "qq", enabled: true, botUserId: "fixture" }],
  qqbotAccountId: "bot",
  wecomBotId: "wecom-bot"
} as GatewayDefinition;

function runtime(gatewayStatus: RuntimeStatus["gatewayStatus"]): RuntimeStatus {
  return { ...route, running: true, gatewayStatus };
}

test("NapCat uses only the selected Route and turns an observed disconnect into a connection issue", () => {
  const instance = { id: "qq", routeId: route.id, botUserId: "fixture", connected: true, online: true };
  const status = (row: typeof instance) => runtime({ napcatInstances: [row] });
  assert.equal(messageEndpointConnection(route, status(instance), "napcat"), "connected");
  assert.equal(messageEndpointConnection(route, status({ ...instance, routeId: "other-route" }), "napcat"), "disconnected");
  assert.equal(messageEndpointConnection(route, status({ ...instance, online: false }), "napcat"), "issue");
  assert.equal(messageEndpointConnection(route, status({ ...instance, botUserId: "other" }), "napcat"), "issue");
  assert.equal(messageEndpointConnection({ ...route, messageAdaptersDisabled: ["napcat"] }, status(instance), "napcat"), "disconnected");
});

test("bot connection requires the platform's own status, with expired authorization shown as an issue", () => {
  const state = runtime({
    messageAdapters: {
      qqbot: { accountId: "bot", connected: true },
      weixin: { sessionPhase: "invalid", loggedIn: false, credentialsRetained: false },
      wecom: { connected: false, authenticated: false }
    }
  });
  assert.equal(messageEndpointConnection(route, state, "qqbot"), "connected");
  assert.equal(messageEndpointConnection({ ...route, qqbotAccountId: "another-bot" }, state, "qqbot"), "disconnected");
  assert.equal(messageEndpointConnection(route, state, "weixin"), "issue");
  assert.equal(messageEndpointConnection(route, state, "wecom"), "issue");
  assert.equal(messageEndpointConnection(route, state, "webhook"), "setup");
});

test("message connector cards wait for health and current-account login before showing a switch", () => {
  const qqbot = (status: string, accountId = "bot") => runtime({ messageAdapters: { qqbot: { status, accountId, connected: status === "ready" } } });
  const input = { route, type: "qqbot" as const, scanComplete: true, scanError: "" };
  assert.equal(messageEndpointTileStatus({ ...input, runtime: qqbot("ready"), scanComplete: false }), "initializing");
  assert.equal(messageEndpointTileStatus({ ...input, runtime: qqbot("connecting") }), "initializing");
  assert.equal(messageEndpointTileStatus({ ...input, runtime: qqbot("authorization_required") }), "login");
  assert.equal(messageEndpointTileStatus({ ...input, runtime: qqbot("connecting", "other") }), "offline");
  assert.equal(messageEndpointTileStatus({ ...input, route: { ...route, qqbotAccountId: undefined }, runtime: qqbot("disconnected") }), "setup");
  assert.equal(messageEndpointTileStatus({ ...input, runtime: qqbot("ready") }), "switch");
  assert.equal(messageEndpointTileStatus({ ...input, type: "weixin", runtime: runtime({ messageAdapters: { weixin: { sessionPhase: "restoring" } } }) }), "initializing");
  assert.equal(messageEndpointTileStatus({ ...input, type: "weixin", runtime: runtime({ messageAdapters: { weixin: { sessionPhase: "invalid", loggedIn: false } } }) }), "login");
  assert.equal(messageEndpointTileStatus({ ...input, type: "speech", runtime: runtime({}), scanError: "health check failed" }), "offline");
  assert.equal(messageEndpointTileStatus({ ...input, type: "speech", runtime: runtime({}), scan: {
    type: "speech", label: "Speech", installed: false, maturity: "verified",
    requirements: [{ id: "runtime", label: "Speech runtime", required: true, ok: false }],
    health: { state: "unconfigured", message: "Service offline" }
  } }), "offline");
  assert.equal(messageEndpointTileStatus({ ...input, type: "napcat", runtime: runtime({ napcatInstances: { qq: { id: "qq", connected: true, online: true } } }) }), "switch");
});

test("Agent health checks surface login and transport failures and recover independently", () => {
  const scan = { type: "dsh" as const, label: "DSH", maturity: "experimental" as const, installed: true };
  assert.equal(agentTileStatus({ error: "" }), "initializing");
  assert.equal(agentTileStatus({ error: "", scan: { ...scan, auth: { required: true, loggedIn: false } } }), "login");
  assert.equal(agentTileStatus({ error: "", scan: { ...scan, endpoints: [{ label: "Host", url: "http://localhost", healthy: false }] } }), "offline");
  assert.equal(agentTileStatus({ error: "health check failed", scan }), "offline");
  assert.equal(agentTileStatus({ error: "", scan: { ...scan, plugins: [{ id: "optional", name: "Optional", installed: false }] } }), "switch");
});

test("Agent host readiness is independent of installation and respects scan failure", () => {
  const scan = { type: "codex" as const, label: "Codex", maturity: "verified" as const, installed: true };
  assert.equal(agentTileStatus({ error: "", scan }), "switch");
  assert.equal(agentTileStatus({ error: "", scan: { ...scan, hostReady: false } }), "offline");
  assert.equal(agentTileStatus({ error: "", scan: { ...scan, installed: false, hostReady: true } }), "switch");
  assert.equal(agentTileStatus({ error: "health check failed", scan: { ...scan, hostReady: true } }), "offline");
});

test("recovery probes distinguish retained credentials and temporary transport failures from required sign-in", () => {
  const input = { route, scanComplete: true, scanError: "", type: "weixin" as const };
  const weixin = (sessionPhase: string) => runtime({ messageAdapters: { weixin: { sessionPhase, credentialsRetained: true } } });
  assert.equal(canRefreshMessageConnection({ ...input, runtime: weixin("temporarily_unreachable") }), true);
  assert.equal(canRefreshMessageConnection({ ...input, runtime: weixin("invalid") }), false);
  assert.equal(canRefreshMessageConnection({ ...input, type: "speech", runtime: runtime({}), scanError: "busy", scanErrorRetryable: true }), true);
  assert.equal(canRefreshMessageConnection({ ...input, type: "speech", runtime: runtime({}), scanError: "denied", scanErrorRetryable: false }), false);
});

test("automatic observation recovers independently, bounds repeat failures, and pauses when hidden", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: string[] = [];
  let pending = new Set<string>();
  let release = () => {};
  const slow = new Promise<void>(resolve => { release = resolve; });
  const lanes = new Set(["messages", "agent:dsh"]);
  const recovery = createConnectorRecovery({
    delays: [5, 10],
    changed: value => { pending = new Set(value); },
    retry: async (key: string) => { calls.push(key); if (key === "messages") await slow; }
  });
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));

  recovery.update(lanes, false);
  t.mock.timers.tick(20);
  assert.deepEqual(calls, []);
  recovery.update(lanes, true);
  assert.deepEqual([...pending], ["messages", "agent:dsh"]);
  t.mock.timers.tick(5);
  await settle();
  assert.deepEqual(calls, ["messages", "agent:dsh"]);
  recovery.update(new Set(["agent:dsh"]), true);
  release();
  await settle();
  t.mock.timers.tick(10);
  await settle();
  assert.deepEqual(calls, ["messages", "agent:dsh", "agent:dsh"]);
  assert.equal(pending.size, 0);
  t.mock.timers.tick(10_000);
  assert.equal(calls.length, 3);
  recovery.wake("agent:dsh");
  assert.deepEqual([...pending], ["agent:dsh"]);
  recovery.clear();
  t.mock.timers.tick(10_000);
  assert.equal(calls.length, 3);
});
