import assert from "node:assert/strict";
import test from "node:test";
import { agentTileStatus, messageEndpointConnection, messageEndpointTileStatus } from "../../src/plugins/io.rabiroute.manager.message-adapter-control/web/messageEndpointConnection";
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
  assert.equal(messageEndpointTileStatus({ ...input, runtime: qqbot("authorization_required") }), "failed");
  assert.equal(messageEndpointTileStatus({ ...input, runtime: qqbot("connecting", "other") }), "failed");
  assert.equal(messageEndpointTileStatus({ ...input, runtime: qqbot("ready") }), "switch");
  assert.equal(messageEndpointTileStatus({ ...input, type: "weixin", runtime: runtime({ messageAdapters: { weixin: { sessionPhase: "restoring" } } }) }), "initializing");
  assert.equal(messageEndpointTileStatus({ ...input, type: "weixin", runtime: runtime({ messageAdapters: { weixin: { sessionPhase: "invalid", loggedIn: false } } }) }), "failed");
  assert.equal(messageEndpointTileStatus({ ...input, type: "speech", runtime: runtime({}), scanError: "health check failed" }), "failed");
  assert.equal(messageEndpointTileStatus({ ...input, type: "speech", runtime: runtime({}), scan: {
    type: "speech", label: "Speech", installed: false, maturity: "verified",
    requirements: [{ id: "runtime", label: "Speech runtime", required: true, ok: false }],
    health: { state: "unconfigured", message: "Service offline" }
  } }), "failed");
  assert.equal(messageEndpointTileStatus({ ...input, type: "napcat", runtime: runtime({ napcatInstances: { qq: { id: "qq", connected: true, online: true } } }) }), "switch");
});

test("Agent health checks surface login and transport failures and recover independently", () => {
  const scan = { type: "dsh" as const, label: "DSH", maturity: "experimental" as const, installed: true };
  assert.equal(agentTileStatus({ pending: true, error: "" }), "initializing");
  assert.equal(agentTileStatus({ pending: false, error: "", scan: { ...scan, auth: { required: true, loggedIn: false } } }), "failed");
  assert.equal(agentTileStatus({ pending: false, error: "", scan: { ...scan, endpoints: [{ label: "Host", url: "http://localhost", healthy: false }] } }), "failed");
  assert.equal(agentTileStatus({ pending: false, error: "health check failed", scan }), "failed");
  assert.equal(agentTileStatus({ pending: false, error: "", scan }), "switch");
});
