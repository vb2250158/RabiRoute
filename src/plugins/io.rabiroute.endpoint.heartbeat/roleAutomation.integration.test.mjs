import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

test("independent role schedules use original local, instance and peer thread routes without sessions", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-role-native-chain-"));
  const beforeData = process.env.DATA_DIR;
  process.env.DATA_DIR = path.join(root, "ledger");
  t.after(async () => { if (beforeData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = beforeData; await fs.rm(root, { recursive: true, force: true }); });
  const [{ createOwnedRuntime }, { createDsBotAutomationRuleOwner }, { routeInstanceThread }, { handleAgentThreadRequest }, { executeDsBotRequestOnOwner }] = await Promise.all([
    import("./hostRuntime.mjs"), import("../io.rabiroute.manager.persona/src/manager/dsBotAutomationRuleOperations.ts"),
    import("../../manager/instanceThreadRouting.ts"), import("../../agentThreads.ts"), import("../io.rabiroute.agent.dsh/src/agentAdapters/dshOwnerExecution.ts")
  ]);
  const roles = path.join(root, "roles");
  const binding = { instanceId: "remote", agentId: "dsh-owner" };
  const peerBinding = { instanceId: "peer-instance", agentId: "dsh-owner", ownerDeviceId: "peer-owner" };
  const target = { kind: "ds_bot", agentAdapter: "dsh", agentTargetId: "local:dsh", botScopeId: "scope", botId: "bot", botName: "Bot", dshBaseUrl: "http://localhost:3000" };
  const nativeTarget = owner => ({ ...target, ...owner });
  const rule = (id, destination) => ({ id, enabled: true, trigger: { type: "schedule", schedule: { id, type: "interval", intervalSeconds: 1 } }, action: { type: "deliver_agent", message: "Business", template: "For {roleId}; {routeName}", target: destination } });
  const directory = path.join(roles, "Standalone");
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "personaConfig.json"), JSON.stringify({ automationRules: [
    rule("local", target), rule("remote", nativeTarget({ agentTargetId: "remote:remote:dsh-owner", instanceBinding: binding, dshBaseUrl: undefined })),
    rule("peer", nativeTarget({ agentTargetId: "peer:peer-owner:peer-instance:dsh-owner", instanceBinding: peerBinding, dshBaseUrl: undefined })),
    rule("offline", nativeTarget({ agentTargetId: "remote:offline:dsh-owner", instanceBinding: { instanceId: "offline", agentId: "dsh-owner" }, dshBaseUrl: undefined })),
    rule("restart", nativeTarget({ agentTargetId: "remote:restart:dsh-owner", instanceBinding: { instanceId: "restart", agentId: "dsh-owner" }, dshBaseUrl: undefined }))
  ] }));
  let generation = "fixture";
  const source = createDsBotAutomationRuleOwner({ rolesRoot: () => roles, identity: () => ({ applicationGenerationId: generation, managerInstanceId: generation }) });
  const calls = [], diagnostics = [], online = new Set(["remote"]);
  const signals = new Map();
  const wait = (id, run) => Promise.race([new Promise(resolve => { signals.set(id, resolve); run?.(); }),
    new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${id}`)), 5000); timer.unref(); })]);
  let notifyReady;
  const receipt = request => ({ statusCode: 200, data: { dsBot: { state: "accepted", botScopeId: "scope", botId: "bot", deliveryId: request.deliveryId } } });
  const record = (kind, request) => {
    assert.match(request.dsBot.scheduledAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
    assert.equal(new Date(request.dsBot.scheduledAt).toISOString(), request.dsBot.scheduledAt);
    assert.equal(request.agentAdapter, "dsh"); assert.equal(request.threadId, undefined); assert.equal(request.messageSource, undefined);
    assert.match(request.prompt, /Business\n\n\[用户模板补充\]\nFor Standalone; \{routeName\}/);
    calls.push({ kind, request });
    if (calls.length === 3) signals.get("initial")?.();
    signals.get(kind)?.();
  };
  const absent = { statusCode: 200, data: { dsBot: { state: "not_found" } } };
  const transport = {
    instances: () => [...online].map(instanceId => ({ instanceId, local: false, connected: true, agents: [] })),
    async manage(id, request) { if (request.action === "ds_bot_reconcile") return absent; record(id, request); return receipt(request); },
    async peer(owner, request) { assert.deepEqual(owner, peerBinding); if (request.action === "ds_bot_reconcile") return absent; record("peer", request); return receipt(request); }
  };
  const ports = {
    subscribeDeliveryInstanceReady(listener) { notifyReady = listener; return () => { notifyReady = undefined; }; },
    managerOperationalLog: { record(_level, event, detail) {
      diagnostics.push({ event, detail });
      if (event === "role_automation_reconcile_failed") signals.get(`offline:${detail.automationRuleId}`)?.();
    } },
    agentThreadRequestOptions(request, extra) { return { allowedWorkspaces: [], dshBaseUrl: request.dshBaseUrl, ...extra,
      async invokeAgentOperation(provider, operation, payload) {
        assert.equal(provider, "dsh"); assert.equal(operation, "ds-bot.request"); assert.equal(payload.baseUrl, target.dshBaseUrl);
        return executeDsBotRequestOnOwner(payload.request, { baseUrl: payload.baseUrl, request: async (_endpoint, body) => {
          assert.equal(body.scheduledAt, payload.request.dsBot.scheduledAt);
          if (_endpoint === "rabi-automation-reconcile") return { schemaVersion: 1, state: "not_found", ...body };
          record("local", payload.request); return { schemaVersion: 1, state: "accepted", ...body, sessionId: "native-session", requestId: body.deliveryId };
        } });
      } }; },
    async handleAgentThreadRequest(request, options) { options.requestAuthority(); return await routeInstanceThread(request, transport) ?? handleAgentThreadRequest(request, options); }
  };
  const scheduler = createOwnedRuntime(ports).createScheduler(source);
  t.after(async () => { await scheduler.stop(); await source.dispose(); });
  await Promise.all([wait("initial"), wait("offline:offline"), wait("offline:restart"), scheduler.start()]);
  await wait("offline", () => { online.add("offline"); notifyReady("offline"); notifyReady("offline"); });
  await scheduler.stop();
  assert.equal(notifyReady, undefined);
  generation = "replacement";
  const replacement = createOwnedRuntime(ports).createScheduler(source);
  t.after(() => replacement.stop());
  online.add("restart");
  await Promise.all([wait("restart"), replacement.start()]);
  await replacement.stop();
  assert.deepEqual(calls.map(call => call.kind).sort(), ["local", "offline", "peer", "remote", "restart"]);
  assert.ok(diagnostics.some(item => item.event === "role_automation_reconcile_failed" && item.detail.automationRuleId === "offline" && item.detail.stage === "reconcile"));
  assert.equal(diagnostics.some(item => item.event === "role_automation_delivery_failed"), false);
  const ledger = (await fs.readFile(path.join(root, "ledger", "automation-executions.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  for (const call of calls) assert.ok(ledger.some(item => item.runId === call.request.deliveryId && item.scheduledAt === call.request.dsBot.scheduledAt));
  assert.equal(ledger.filter(item => item.status === "accepted").length, 5);
  for (const kind of ["offline", "restart"]) {
    const claim = ledger.find(item => item.automationRuleId === kind && item.status === "started");
    assert.equal(calls.find(call => call.kind === kind).request.deliveryId, claim.runId);
  }
});

test("DSH receipt checks share connection failures without suppressing bot permissions or replaying a dispatch", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-dsh-recovery-"));
  const initial = { RABIROUTE_STATE_ROOT: process.env.RABIROUTE_STATE_ROOT, RABI_DSH_AUTH_FILE: process.env.RABI_DSH_AUTH_FILE };
  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(initial)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  process.env.RABIROUTE_STATE_ROOT = root;
  const [{ createRoleAutomationScheduler }, { executeDsBotRequestOnOwner }, { dshConnectionFile }] = await Promise.all([
    import("./src/manager/roleAutomationScheduler.ts"),
    import("../io.rabiroute.agent.dsh/src/agentAdapters/dshOwnerExecution.ts"),
    import("../io.rabiroute.agent.dsh/src/dshConnectionStore.ts")
  ]);
  const origin = "http://127.0.0.1:39310";
  const log = path.join(root, "launch.log");
  const template = { botScopeId: "scope", botId: "bot" };
  const task = { sourceRoleId: "Role", rawRuleId: "rule", storageOwner: "owner", rule: {
    id: "rule", trigger: { type: "schedule", schedule: { id: "rule", type: "once_at", onceAt: "2001-01-01T00:00:00" } },
    action: { type: "deliver_agent", message: "Original", target: { ...template, kind: "ds_bot", agentTargetId: "local:dsh", dshBaseUrl: origin } }
  } };
  const fingerprint = createHash("sha256").update(JSON.stringify(["owner", ["scope", "bot", "local:dsh", origin], "Original"])).digest("hex");
  for (const mode of ["expired", "refused", "permissions"]) {
    const state = path.join(root, mode);
    process.env.RABIROUTE_STATE_ROOT = state;
    process.env.RABI_DSH_AUTH_FILE = path.join(state, "auth.json");
    const file = dshConnectionFile();
    assert.equal(path.relative(state, file).startsWith(".."), false);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const expired = mode === "expired";
    const rows = expired ? [{ origin, state: "connected", updatedAt: new Date().toISOString(), expiresAt: 0,
      protection: "test", protectedCredential: "unused" }] : [];
    const saved = JSON.stringify({ schemaVersion: 1, revision: 1, connections: rows });
    await fs.writeFile(file, saved);
    await fs.writeFile(process.env.RABI_DSH_AUTH_FILE, JSON.stringify({ endpoints: expired ? [{ baseUrl: origin, launchLogPath: log }] : [] }));
    await fs.writeFile(log, `dsh web: ${origin}/?token=fixture-secret`);
    const requests = [], events = [], accepted = [], errors = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      const rpc = init?.body ? JSON.parse(init.body) : undefined;
      requests.push(rpc?.endpoint ?? "login");
      if (url.pathname === "/") return new Response(null, { status: 401 });
      if (mode === "refused") throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED", address: "fixture-secret" } });
      if (rpc.payload.deliveryId === "slot-1") return new Response(null, { status: 403 });
      return Response.json({ ok: true, value: { ...rpc.payload, state: "accepted", sessionId: "session", requestId: rpc.payload.deliveryId } });
    };
    const count = mode === "permissions" ? 3 : 93;
    const records = Array.from({ length: count }, (_, i) => ({ sourceRoleId: task.sourceRoleId, automationRuleId: task.rawRuleId,
      runId: `slot-${i}`, deliveryFingerprint: fingerprint, scheduledAt: new Date(Date.UTC(2026, 11, 14, i)).toISOString(),
      phase: i % 2 ? "dispatching" : "waiting_channel" }));
    const armed = Promise.withResolvers();
    let deliveries = 0;
    const scheduler = createRoleAutomationScheduler({
      source: { async readScheduleSnapshot() { return { revision: "one", tasks: [task], warnings: [] }; },
        subscribeChanged() { return () => {}; }, async acquireTaskLease() { return { assertCurrent() {}, async release() {} }; } },
      setTimer(_callback, delay) { armed.resolve(delay); return {}; }, clearTimer() {},
      async readPending() { return records; },
      async reconcile(_task, deliveryId, guard, at) {
        try {
          return await executeDsBotRequestOnOwner({ action: "ds_bot_reconcile", agentAdapter: "dsh", deliveryId,
            dsBot: { ...template, scheduledAt: at.toISOString() }, prompt: "Original" }, { baseUrl: origin, assertAuthorized: guard });
        } catch (error) { errors.push({ message: error.message, cause: error.cause }); throw error; }
      },
      async deliver() { deliveries++; throw new Error("unexpected delivery"); },
      finish(id, status) { accepted.push([id, status]); },
      diagnostic(event, detail) { events.push({ event, detail }); }
    });
    try {
      await scheduler.start();
      const delay = await armed.promise;
      assert.ok(delay > 0 && delay <= 30_000);
      assert.equal(deliveries, 0);
      assert.equal(await fs.readFile(file, "utf8"), saved);
      assert.deepEqual(requests, expired ? ["login"] : Array(mode === "permissions" ? 3 : 1).fill("rabi-automation-reconcile"));
      assert.deepEqual(accepted, mode === "permissions" ? [["slot-0", "accepted"], ["slot-2", "accepted"]] : []);
      assert.equal(events.length, 1);
      assert.equal(events[0].event, "role_automation_reconcile_failed");
      assert.equal(events[0].detail.uncertain, true);
      assert.equal(events[0].detail.code, expired ? "DSH_LOGIN_UNAVAILABLE" : mode === "refused" ? "ECONNREFUSED" : "ROLE_AUTOMATION_DELIVERY_ERROR");
      assert.doesNotMatch(JSON.stringify([events, errors]), /fixture-secret/);
      if (mode === "refused") assert.match(errors[0].message, /DSH RPC transport failed/);
    } finally { await scheduler.stop(); }
  }
});
