import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { appendRolePanelTimelineMessageIfAbsent, readRolePanelTimeline } from "../../../../rolePanelTimeline.js";
import type { GatewayDefinition } from "../../../../shared/gatewayConfigModel.js";
import type { GatewayRuntime } from "../../../../manager/runtimeRegistry.js";
import type { RouteCatalogPersonaPresentation } from "../../../../manager/routeCatalogTransaction.js";
import {
  createPersonaDirectoryOperation,
  createPersonaMessagingOperations,
  listPersonas,
  type PersonaMessagingRouteContext
} from "./personaMessagingRoutes.js";

// These are owned ephemeral Node listeners; use native HTTP so browser port exclusions cannot randomly reject a fixture.
function fetchFixture(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  const target = new URL(url); assert.equal(target.hostname, "127.0.0.1"); assert.equal(target.protocol, "http:");
  return new Promise((resolve, reject) => {
    const request = http.request(target, { method: init.method, headers: init.headers }, response => {
      const chunks: Buffer[] = []; response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode! }))); response.on("error", reject);
    });
    request.on("error", reject); request.setTimeout(5000, () => request.destroy(new Error("Owned HTTP fixture request timed out."))); request.end(init.body);
  });
}

function createPersonaMessagingServer(t: test.TestContext, context: PersonaMessagingRouteContext): http.Server {
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerOperations("persona", [createPersonaDirectoryOperation(() => context), ...createPersonaMessagingOperations(() => context)]);
  t.after(() => registration.dispose());
  return http.createServer((request, response) => { if (!registry.handle(request, new URL(request.url || "/", "http://fixture"), response)) response.writeHead(404).end(); });
}

function runtime(id: string, personaId: string, enabled = true): GatewayRuntime {
  const definition: GatewayDefinition = {
    id,
    name: `${personaId} Route`,
    enabled,
    gatewayPort: 9000,
    agentRoleId: personaId,
    agentAdapters: ["codex"]
  };
  return {
    definition,
    process: null,
    needsRestart: false,
    startedAt: null,
    stoppedAt: null,
    lastExit: null,
    readiness: "stopped",
    endpoints: [],
    lastError: null,
    log: []
  };
}

function persona(root: string, id: string, title: string): void {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "persona.md"), `# ${title}\n`, "utf8");
}

function personaPresentations(rolesRoot: string): RouteCatalogPersonaPresentation[] {
  return fs.readdirSync(rolesRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(rolesRoot, entry.name, "persona.md")))
    .map(entry => {
      const content = fs.readFileSync(path.join(rolesRoot, entry.name, "persona.md"), "utf8");
      const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "";
      return {
        rolesRoot,
        roleId: entry.name,
        isPersona: true,
        displayName: title || entry.name,
        avatarConfigured: false,
        files: [{
          fileName: "persona.md",
          exists: true,
          title,
          content,
          contentTruncated: false
        }],
        speech: { voiceReady: false }
      };
    });
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Missing test port."));
      resolve(address.port);
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

function appendTimelineTo(rolesRoot: string) {
  return async (roleId: string, message: Parameters<typeof appendRolePanelTimelineMessageIfAbsent>[1]) =>
    appendRolePanelTimelineMessageIfAbsent(path.join(rolesRoot, roleId), message);
}

test("persona directory exposes user-facing names and enabled Route reachability", (t) => {
  const rolesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-personas-"));
  t.after(() => fs.rmSync(rolesRoot, { recursive: true, force: true }));
  persona(rolesRoot, "Rabi", "拉比");
  persona(rolesRoot, "Builder", "星海建造师");
  persona(rolesRoot, "Silent", "");

  const personas = listPersonas({
    rolesRoot,
    personaPresentations: () => personaPresentations(rolesRoot),
    runtimes: () => [runtime("rabi-main", "Rabi", false), runtime("builder-main", "Builder"), runtime("silent-main", "Silent")]
  });

  assert.deepEqual(personas.map(item => [item.personaId, item.name, item.addressable]), [
    ["Rabi", "拉比", false],
    ["Builder", "星海建造师", true],
    ["Silent", "Silent Route", true]
  ]);
  assert.equal(personas.find(item => item.personaId === "Builder")?.defaultRouteId, "builder-main");
});

test("unbound accounts neither select the default persona nor revive a role prefix", () => {
  const rolesRoot = path.resolve("fixture-roles");
  const plain = runtime("account", "");
  plain.definition.messageServiceConnection = true;
  const disabled = runtime("disabled", "Rabi", false);
  const result = listPersonas({
    rolesRoot, runtimes: () => [plain, runtime("Builder__legacy", ""), disabled, runtime("local", "Builder")],
    personaPresentations: () => ["Rabi", "Builder"].map(roleId => ({
      rolesRoot, roleId, isPersona: true, displayName: roleId, avatarConfigured: false, files: [], speech: { voiceReady: false }
    }))
  });
  const rabi = result.find(item => item.personaId === "Rabi")!;
  assert.deepEqual(rabi.routes.map(route => route.routeId), ["disabled"]);
  assert.equal(rabi.addressable, false);
  assert.equal(result.find(item => item.personaId === "Builder")?.defaultRouteId, "local");
});

test("remote persona references do not make same-name local personas addressable", (t) => {
  const rolesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-local-persona-owner-"));
  t.after(() => fs.rmSync(rolesRoot, { recursive: true, force: true }));
  persona(rolesRoot, "Shared", "Local persona");
  const remote = runtime("remote-route", "Shared");
  remote.definition.agentRoleDeviceId = "pc-target";
  const result = listPersonas({ rolesRoot, personaPresentations: () => personaPresentations(rolesRoot), runtimes: () => [remote] });
  assert.deepEqual(result[0].routes, []);
  assert.equal(result[0].addressable, false);
  assert.equal(result[0].defaultRouteId, undefined);
  const local = runtime("local-route", "Shared");
  const mixed = listPersonas({ rolesRoot, personaPresentations: () => personaPresentations(rolesRoot), runtimes: () => [local, remote] });
  assert.deepEqual(mixed[0].routes.map(route => route.routeId), ["local-route"]);
});

test("remote and unbound senders cannot write a same-name local persona timeline", async (t) => {
  const rolesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-remote-persona-source-"));
  t.after(() => fs.rmSync(rolesRoot, { recursive: true, force: true }));
  persona(rolesRoot, "Shared", "Local source");
  persona(rolesRoot, "Target", "Local target");
  const remote = runtime("remote-route", "Shared");
  remote.definition.agentRoleDeviceId = "pc-target";
  let timelineWrites = 0;
  let deliveries = 0;
  const context: PersonaMessagingRouteContext = {
    rootDir: rolesRoot, rolesRoot, personaPresentations: () => personaPresentations(rolesRoot),
    runtimes: () => [remote, runtime("Shared__account", ""), runtime("target-route", "Target")], authorizeSource: () => true,
    deliver: async () => { deliveries += 1; },
    appendTimeline: async () => { timelineWrites += 1; throw new Error("Timeline must not be reached."); }
  };
  const server = createPersonaMessagingServer(t, context);
  const port = await listen(server);
  t.after(() => close(server));
  const response = await fetchFixture(`http://127.0.0.1:${port}/api/personas/Target/messages`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ deliveryId: "remote-local-owner-test", sourceRouteId: "remote-route", sourceCapability: "test-capability", text: "hello" })
  });
  assert.equal(response.status, 409);
  assert.match(await response.text(), /target PC/);
  const unbound = await fetchFixture(`http://127.0.0.1:${port}/api/personas/Target/messages`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ deliveryId: "unbound-owner-test", sourceRouteId: "Shared__account", sourceCapability: "old-capability", text: "hello" })
  });
  assert.equal(unbound.status, 403);
  assert.equal(timelineWrites, 0);
  assert.equal(deliveries, 0);
});

test("persona message API authenticates the Route-bound sender and delivers to the target persona", async (t) => {
  const rolesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-persona-message-"));
  t.after(() => fs.rmSync(rolesRoot, { recursive: true, force: true }));
  persona(rolesRoot, "Rabi", "拉比");
  persona(rolesRoot, "Builder", "星海建造师");
  const runtimes = [runtime("rabi-main", "Rabi"), runtime("builder-main", "Builder")];
  const deliveries: Array<{ routeId: string; replyContext: Record<string, unknown> }> = [];
  const context: PersonaMessagingRouteContext = {
    rootDir: rolesRoot,
    rolesRoot,
    personaPresentations: () => personaPresentations(rolesRoot),
    runtimes: () => runtimes,
    authorizeSource: (routeId, personaId, capability) => capability === `capability:${routeId}:${personaId}`,
    deliver: async (target, _messageId, _text, _attachments, replyContext) => {
      deliveries.push({ routeId: target.definition.id, replyContext });
    },
    appendTimeline: appendTimelineTo(rolesRoot)
  };
  const server = createPersonaMessagingServer(t, context);
  const port = await listen(server);
  t.after(() => close(server));

  const listResponse = await fetchFixture(`http://127.0.0.1:${port}/api/personas?addressable=true`);
  assert.equal(listResponse.status, 200);
  const listPayload = await listResponse.json() as { personas: Array<{ personaId: string }> };
  assert.deepEqual(listPayload.personas.map(item => item.personaId).sort(), ["Builder", "Rabi"]);

  const response = await fetchFixture(`http://127.0.0.1:${port}/api/personas/Builder/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      deliveryId: "persona-delivery-1",
      sourceRouteId: "rabi-main",
      sourceCapability: "capability:rabi-main:Rabi",
      conversationId: "persona-conversation-1",
      inReplyToMessageId: "source-message-1",
      hopCount: 2,
      text: "请检查今天的构建状态。"
    })
  });
  assert.equal(response.status, 202);
  const payload = await response.json() as Record<string, unknown>;
  assert.equal(payload.status, "delivered");
  assert.equal(payload.sourcePersonaId, "Rabi");
  assert.equal(payload.targetPersonaId, "Builder");
  assert.equal(payload.timelineRecorded, true);
  assert.equal(deliveries[0].routeId, "builder-main");
  assert.equal(deliveries[0].replyContext.crossPersona, true);
  assert.equal(deliveries[0].replyContext.sourcePersonaName, "拉比");
  assert.equal(deliveries[0].replyContext.personaConversationId, "persona-conversation-1");
  assert.equal(deliveries[0].replyContext.inReplyToPersonaMessageId, "source-message-1");
  assert.equal(deliveries[0].replyContext.personaMessageHopCount, 2);

  const timeline = readRolePanelTimeline(path.join(rolesRoot, "Builder"));
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0].sender, "拉比");
  assert.equal(timeline[0].status, "sent");
  assert.equal(JSON.stringify(timeline).includes("sourceCapability"), false);
  assert.equal(JSON.stringify(timeline).includes("capability:rabi-main:Rabi"), false);
});

test("persona message rechecks the original destination after receipt admission", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-role-ownership-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  persona(root, "Source", "Source");
  persona(root, "Target", "Target");
  const source = runtime("source", "Source"), target = runtime("target", "Target");
  const original = { kind: "session" as const, agentAdapter: "codex" as const, agentTargetId: "local:codex",
    sessionId: "original", sessionName: "Original", workspace: "C:\\fixture" };
  target.definition.notificationRules = [{ id: "panel", enabled: true, routeKinds: ["role_panel_message"], agentTarget: original, template: "" }];
  let recheck = () => {}, checks = 0, sends = 0;
  const server = createPersonaMessagingServer(t, {
    rootDir: root, rolesRoot: root, runtimes: () => [source, target],
    personaPresentations: () => personaPresentations(root),
    authorizeSource: () => { if (++checks === 2) recheck(); return true; },
    deliver: async () => { sends++; }, appendTimeline: appendTimelineTo(root)
  });
  const port = await listen(server);
  t.after(() => close(server));
  const send = (id: string, update: () => void) => {
    checks = 0;
    recheck = update;
    return fetchFixture(`http://127.0.0.1:${port}/api/personas/Target/messages`, {
      method: "POST", body: JSON.stringify({ deliveryId: id, sourceRouteId: "source", sourceCapability: "fixture", text: "fixture" })
    });
  };
  const revoked = await send("panel-revoked", () => { target.definition.notificationRules![0]!.enabled = false; });
  assert.equal(revoked.status, 409);
  target.definition.notificationRules![0]!.enabled = true;
  assert.equal((await send("panel-revoked", () => {})).status, 409);
  assert.equal((await send("panel-generation", () => { target.agentStateGeneration = "new"; })).status, 409);
  assert.equal((await send("panel-changed", () => { original.sessionId = "replacement"; })).status, 409);
  assert.equal(sends, 0);
  assert.equal((await send("panel-title", () => { target.definition.name = "Renamed"; target.definition.heartbeatMessage = "Later"; })).status, 202);
  assert.equal(sends, 1);
});

test("persona message deliveryId is durable and rejects changed retry payloads", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-persona-message-idempotency-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const rolesRoot = path.join(rootDir, "roles");
  persona(rolesRoot, "Rabi", "拉比");
  persona(rolesRoot, "Builder", "星海建造师");
  let deliveryCount = 0;
  const context: PersonaMessagingRouteContext = {
    rootDir,
    rolesRoot,
    personaPresentations: () => personaPresentations(rolesRoot),
    runtimes: () => [runtime("rabi-main", "Rabi"), runtime("builder-main", "Builder")],
    authorizeSource: (routeId, personaId, capability) => capability === `capability:${routeId}:${personaId}`,
    deliver: async () => { deliveryCount += 1; },
    appendTimeline: appendTimelineTo(rolesRoot)
  };
  const server = createPersonaMessagingServer(t, context);
  const port = await listen(server);
  t.after(() => close(server));
  const post = (text: string) => fetchFixture(`http://127.0.0.1:${port}/api/personas/Builder/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      deliveryId: "stable-persona-delivery",
      sourceRouteId: "rabi-main",
      sourceCapability: "capability:rabi-main:Rabi",
      text
    })
  });

  const first = await post("same payload");
  assert.equal(first.status, 202);
  const duplicate = await post("same payload");
  assert.equal(duplicate.status, 202);
  const duplicateBody = await duplicate.json() as { idempotency?: { duplicate?: boolean } };
  assert.equal(duplicateBody.idempotency?.duplicate, true);
  assert.equal(deliveryCount, 1);
  const receipt = await fetchFixture(`http://127.0.0.1:${port}/api/personas/messages/receipts/stable-persona-delivery`);
  assert.equal(receipt.status, 200);
  const receiptBody = await receipt.json() as { receipt?: { state?: string } };
  assert.equal(receiptBody.receipt?.state, "completed");
  assert.equal(JSON.stringify(receiptBody).includes("sourceCapability"), false);
  assert.equal(JSON.stringify(receiptBody).includes("capability:rabi-main:Rabi"), false);
  assert.equal((await post("changed payload")).status, 409);
});

test("persona message API refuses disabled sources, self delivery, and ambiguous targets", async (t) => {
  const rolesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-persona-message-guards-"));
  t.after(() => fs.rmSync(rolesRoot, { recursive: true, force: true }));
  persona(rolesRoot, "Rabi", "拉比");
  persona(rolesRoot, "Builder", "星海建造师");
  const runtimes = [
    runtime("rabi-disabled", "Rabi", false),
    runtime("rabi-main", "Rabi"),
    runtime("builder-a", "Builder"),
    runtime("builder-b", "Builder")
  ];
  const context: PersonaMessagingRouteContext = {
    rootDir: rolesRoot,
    rolesRoot,
    personaPresentations: () => personaPresentations(rolesRoot),
    runtimes: () => runtimes,
    authorizeSource: (routeId, personaId, capability) => capability === `capability:${routeId}:${personaId}`,
    deliver: async () => undefined,
    appendTimeline: appendTimelineTo(rolesRoot)
  };
  const server = createPersonaMessagingServer(t, context);
  const port = await listen(server);
  t.after(() => close(server));

  const post = (target: string, body: Record<string, unknown>) => fetchFixture(`http://127.0.0.1:${port}/api/personas/${target}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  assert.equal((await post("Builder", { deliveryId: "disabled", sourceRouteId: "rabi-disabled", sourceCapability: "capability:rabi-disabled:Rabi", text: "x" })).status, 409);
  assert.equal((await post("Builder", { deliveryId: "forged", sourceRouteId: "rabi-main", sourceCapability: "capability:builder-main:Builder", text: "x" })).status, 403);
  assert.equal((await post("Rabi", { deliveryId: "self", sourceRouteId: "rabi-main", sourceCapability: "capability:rabi-main:Rabi", text: "x" })).status, 409);
  assert.equal((await post("Builder", { deliveryId: "ambiguous", sourceRouteId: "rabi-main", sourceCapability: "capability:rabi-main:Rabi", text: "x" })).status, 409);
  assert.equal((await post("Builder", { deliveryId: "loop", sourceRouteId: "rabi-main", sourceCapability: "capability:rabi-main:Rabi", targetRouteId: "builder-b", hopCount: 9, text: "x" })).status, 409);
  assert.equal((await post("Builder", { deliveryId: "selected", sourceRouteId: "rabi-main", sourceCapability: "capability:rabi-main:Rabi", targetRouteId: "builder-b", text: "x" })).status, 202);
});

test("persona message API reports target handler failure without claiming delivery", async (t) => {
  const rolesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-persona-message-failure-"));
  t.after(() => fs.rmSync(rolesRoot, { recursive: true, force: true }));
  persona(rolesRoot, "Rabi", "拉比");
  persona(rolesRoot, "Builder", "星海建造师");
  const context: PersonaMessagingRouteContext = {
    rootDir: rolesRoot,
    rolesRoot,
    personaPresentations: () => personaPresentations(rolesRoot),
    runtimes: () => [runtime("rabi-main", "Rabi"), runtime("builder-main", "Builder")],
    authorizeSource: (routeId, personaId, capability) => capability === `capability:${routeId}:${personaId}`,
    deliver: async () => { throw new Error("Desktop owner unavailable"); },
    appendTimeline: appendTimelineTo(rolesRoot)
  };
  const server = createPersonaMessagingServer(t, context);
  const port = await listen(server);
  t.after(() => close(server));

  const response = await fetchFixture(`http://127.0.0.1:${port}/api/personas/Builder/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      deliveryId: "failed-delivery",
      sourceRouteId: "rabi-main",
      sourceCapability: "capability:rabi-main:Rabi",
      text: "失败路径"
    })
  });
  assert.equal(response.status, 502);
  const payload = await response.json() as Record<string, unknown>;
  assert.equal(payload.status, "failed");
  assert.match(String(payload.message), /Desktop owner unavailable/);
  const timeline = readRolePanelTimeline(path.join(rolesRoot, "Builder"));
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0].status, "failed");
});
