import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildAgentArgs,
  deliverOpenClawAgent,
  detectEmbeddedFallback,
  parseAgentJson,
  parseDeviceList,
  parseSessionsJson,
  processTimeoutFor,
  probeOpenClaw,
  type OpenClawCliResult,
  type OpenClawCliRunner
} from "./openclawCli.js";
import { classifyOpenClawFailure, isOpenClawFailure } from "./openclawErrors.js";
import type { OpenClawRuntimeLayout } from "./openclawRuntime.js";

const SESSION_SAMPLE = JSON.stringify({
  path: null,
  stores: [{ agentId: "main", path: "C:\\Users\\user\\.openclaw\\agents\\main\\sessions\\sessions.json" }],
  allAgents: true,
  count: 2,
  activeMinutes: null,
  sessions: [
    { key: "agent:main:main", updatedAt: 1796801042721, ageMs: 1000, sessionId: "201ceeb3-0f4f-47db-85a1-d92541ba56db", totalTokens: null, totalTokensFresh: false, model: "gpt-5.4", contextTokens: 200000, agentId: "main", kind: "direct" },
    { key: "agent:ops:main", updatedAt: 1796800000000, ageMs: 900000, sessionId: "7a1b6f1e-1111-4a2b-8c3d-000000000000", model: "gpt-5.4", agentId: "ops", kind: "direct" }
  ]
});

const DEVICE_SAMPLE = [
  "gateway connect failed: GatewayClientRequestError: scope upgrade pending approval (requestId: a8a6168a-38da-4ea0-8064-6818df72cea6)",
  "Direct scope access failed; using local fallback.",
  "Pending (1)",
  "| a8a6168a-38da-4ea0-8064-6818df72cea6 | 32392a5db | roles: operator; |",
  "Paired (1)",
  "| gateway:health | operator | operator.read |"
].join("\n");

function temporaryLayout(overrides: Partial<OpenClawRuntimeLayout> = {}): OpenClawRuntimeLayout {
  const configDir = path.join(os.tmpdir(), `openclaw-test-${Math.random().toString(36).slice(2)}`);
  return {
    installed: true,
    versionDir: null,
    appVersion: "0.2.23.532",
    runtimeRoot: null,
    cliEntry: path.join(configDir, "openclaw.mjs"),
    nodeBinary: null,
    cliWrapper: null,
    runtimeVersion: "2026.4.21",
    unpacked: true,
    pendingArchives: [],
    configDir,
    deviceAuthPath: path.join(configDir, "identity", "device-auth.json"),
    devicePath: path.join(configDir, "identity", "device.json"),
    configFile: path.join(configDir, "openclaw.json"),
    searchedRoots: [],
    ...overrides
  };
}

function runnerReturning(result: Partial<OpenClawCliResult>): OpenClawCliRunner {
  return async () => ({ stdout: "", stderr: "", code: 0, timedOut: false, ...result });
}

test("sessions JSON maps to stable ids and prefers the newest update", () => {
  const sessions = parseSessionsJson(SESSION_SAMPLE);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].sessionId, "201ceeb3-0f4f-47db-85a1-d92541ba56db");
  assert.equal(sessions[0].agentId, "main");
  assert.equal(sessions[0].updatedAt, new Date(1796801042721).toISOString());
  assert.equal(sessions[1].agentId, "ops");
  assert.equal(parseSessionsJson("").length, 0);
  assert.equal(parseSessionsJson("not json").length, 0);
});

test("device list reads pending/paired counts and the pending request id", () => {
  const summary = parseDeviceList(DEVICE_SAMPLE);
  assert.equal(summary.pending, 1);
  assert.equal(summary.paired, 1);
  assert.deepEqual(summary.requestIds, ["a8a6168a-38da-4ea0-8064-6818df72cea6"]);
  assert.equal(parseDeviceList("").pending, 0);
});

test("agent argv addresses the exact session and always asks for JSON", () => {
  assert.deepEqual(
    buildAgentArgs({ message: "hello", agentId: "main", sessionId: "abc", timeoutSeconds: 600 }),
    ["agent", "--agent", "main", "--session-id", "abc", "--message", "hello", "--json", "--timeout", "600"]
  );
  assert.deepEqual(buildAgentArgs({ message: "hi" }), ["agent", "--message", "hi", "--json"]);
});

test("embedded fallback is detected even when the CLI exits 0", () => {
  assert.equal(detectEmbeddedFallback({ stdout: "", stderr: "Gateway agent failed; falling back to embedded: boom", code: 0, timedOut: false }), true);
  assert.equal(detectEmbeddedFallback({ stdout: "{\"ok\":true}", stderr: "", code: 0, timedOut: false }), false);
});

test("JSON result is parsed only from a JSON object body", () => {
  assert.deepEqual(parseAgentJson("prefix\n{\"result\":\"ok\"}"), { result: "ok" });
  assert.equal(parseAgentJson("plain text"), null);
  assert.equal(parseAgentJson("[1,2]"), null);
});

test("failure classes keep pairing and fallback ahead of the generic transport error", () => {
  assert.equal(
    classifyOpenClawFailure("gateway closed (1008): pairing required: device is asking for more scopes").code,
    "OPENCLAW_PAIRING_REQUIRED"
  );
  assert.equal(
    classifyOpenClawFailure("Gateway agent failed; falling back to embedded: Error: gateway closed (1006 abnormal closure)").code,
    "OPENCLAW_EMBEDDED_FALLBACK_REFUSED"
  );
  assert.equal(
    classifyOpenClawFailure("FailoverError: No API key found for provider \"openai\". Auth store: ...auth-profiles.json").code,
    "OPENCLAW_MODEL_AUTH_MISSING"
  );
  assert.equal(classifyOpenClawFailure("Error: connect ECONNREFUSED 127.0.0.1:18789").code, "OPENCLAW_GATEWAY_UNREACHABLE");
  assert.equal(classifyOpenClawFailure("Pass --to <E.164>, --session-id, or --agent to choose a session").code, "OPENCLAW_SESSION_REQUIRED");
  assert.equal(classifyOpenClawFailure("totally unknown output").code, "OPENCLAW_CLI_FAILED");
});

test("a successful gateway turn returns a report and never claims more than exit+JSON prove", async () => {
  const report = await deliverOpenClawAgent({
    message: "RabiRoute adapter smoke test.",
    sessionId: "201ceeb3-0f4f-47db-85a1-d92541ba56db",
    agentId: "main",
    env: {},
    layout: temporaryLayout(),
    runner: runnerReturning({ stdout: "{\"sessionId\":\"201ceeb3\",\"status\":\"completed\"}", code: 0 })
  });
  assert.equal(report.agentId, "main");
  assert.equal(report.sessionId, "201ceeb3-0f4f-47db-85a1-d92541ba56db");
  assert.equal(report.inlined, true);
  assert.equal(report.result?.status, "completed");
});

test("an embedded fallback is reported as a failure, not as gateway delivery", async () => {
  await assert.rejects(
    deliverOpenClawAgent({
      message: "smoke",
      sessionId: "session-1",
      env: {},
      layout: temporaryLayout(),
      runner: runnerReturning({
        code: 0,
        stderr: "Gateway agent failed; falling back to embedded: Error: gateway closed (1006 abnormal closure)"
      })
    }),
    (error: unknown) => {
      assert.equal(isOpenClawFailure(error), true);
      const failure = error as { code: string; delivered: boolean; mayHaveCreatedSession: boolean };
      assert.equal(failure.code, "OPENCLAW_EMBEDDED_FALLBACK_REFUSED");
      assert.equal(failure.delivered, false);
      assert.equal(failure.mayHaveCreatedSession, true);
      return true;
    }
  );
});

test("pairing, unreachable gateway, missing model auth and timeouts map to distinct classes", async () => {
  const cases: Array<[Partial<OpenClawCliResult>, string]> = [
    [{ code: 1, stderr: "gateway closed (1008): pairing required: device is asking for more scopes than currently approved" }, "OPENCLAW_PAIRING_REQUIRED"],
    [{ code: 1, stderr: "Error: connect ECONNREFUSED 127.0.0.1:18789" }, "OPENCLAW_GATEWAY_UNREACHABLE"],
    [{ code: 1, stderr: "FailoverError: No API key found for provider \"openai\"." }, "OPENCLAW_MODEL_AUTH_MISSING"],
    [{ code: null, timedOut: true }, "OPENCLAW_DELIVERY_TIMEOUT"]
  ];
  for (const [result, expected] of cases) {
    await assert.rejects(
      deliverOpenClawAgent({
        message: "smoke",
        sessionId: "session-1",
        env: {},
        layout: temporaryLayout(),
        runner: runnerReturning(result)
      }),
      (error: unknown) => {
        assert.equal((error as { code: string }).code, expected);
        return true;
      }
    );
  }
});

test("exit 0 without a JSON body is a protocol error, not a success", async () => {
  await assert.rejects(
    deliverOpenClawAgent({
      message: "smoke",
      sessionId: "session-1",
      env: {},
      layout: temporaryLayout(),
      runner: runnerReturning({ code: 0, stdout: "OK" })
    }),
    (error: unknown) => (error as { code: string }).code === "OPENCLAW_PROTOCOL_ERROR"
  );
});

test("a packed runtime is refused before any process starts", async () => {
  let started = 0;
  await assert.rejects(
    deliverOpenClawAgent({
      message: "smoke",
      sessionId: "session-1",
      env: {},
      layout: temporaryLayout({ unpacked: false, cliEntry: null }),
      runner: async () => { started += 1; return { stdout: "", stderr: "", code: 0, timedOut: false }; }
    }),
    (error: unknown) => (error as { code: string }).code === "OPENCLAW_RUNTIME_NOT_UNPACKED"
  );
  assert.equal(started, 0);
});

test("long messages are handed over by file so Windows argv limits never truncate them", async () => {
  const promptDir = path.join(os.tmpdir(), `openclaw-prompts-${Math.random().toString(36).slice(2)}`);
  let seen = "";
  const runner: OpenClawCliRunner = async (_layout, input) => {
    seen = input.args.join(" ");
    return { stdout: "{\"ok\":true}", stderr: "", code: 0, timedOut: false };
  };
  try {
    const report = await deliverOpenClawAgent({
      message: "x".repeat(7000),
      sessionId: "session-1",
      env: {},
      layout: temporaryLayout(),
      promptDir,
      runner
    });
    assert.equal(report.inlined, false);
    assert.match(seen, /RabiRoute 投递的完整消息已写入文件/);
    assert.equal(fs.readdirSync(promptDir).length, 1);
  } finally {
    fs.rmSync(promptDir, { recursive: true, force: true });
  }
});

test("probe reports gateway health, pairing state and sessions from one read-only pass", async () => {
  const calls: string[][] = [];
  const runner: OpenClawCliRunner = async (_layout, input) => {
    calls.push([...input.args]);
    if (input.args[0] === "health") return { stdout: "Agents: main (default)", stderr: "", code: 0, timedOut: false };
    if (input.args[0] === "devices") return { stdout: DEVICE_SAMPLE, stderr: "", code: 0, timedOut: false };
    return { stdout: SESSION_SAMPLE, stderr: "", code: 0, timedOut: false };
  };
  const probe = await probeOpenClaw({ env: {}, layout: temporaryLayout(), runner, portProbe: async () => true, sessionStore: () => null });
  assert.equal(probe.gatewayHealthy, true);
  assert.equal(probe.pairing?.pending, 1);
  assert.equal(probe.sessions.length, 2);
  assert.deepEqual(calls.map(args => args[0]).sort(), ["devices", "health", "sessions"]);
});

test("a stopped gateway still yields a session list but marks the endpoint unhealthy", async () => {
  const runner: OpenClawCliRunner = async (_layout, input) => {
    if (input.args[0] === "health") return { stdout: "", stderr: "gateway closed (1006 abnormal closure): no close reason", code: 1, timedOut: false };
    if (input.args[0] === "devices") return { stdout: "", stderr: "Direct scope access failed; using local fallback.", code: 1, timedOut: false };
    return { stdout: SESSION_SAMPLE, stderr: "", code: 0, timedOut: false };
  };
  const probe = await probeOpenClaw({ env: {}, layout: temporaryLayout(), runner, portProbe: async () => true, sessionStore: () => null });
  assert.equal(probe.gatewayHealthy, false);
  assert.equal(probe.sessions.length, 2);
  assert.equal(probe.pairingFallback, true);
});

test("a silent gateway port short-circuits the CLI probes but keeps local sessions", async () => {
  const calls: string[][] = [];
  const runner: OpenClawCliRunner = async (_layout, input) => {
    calls.push([...input.args]);
    return { stdout: SESSION_SAMPLE, stderr: "", code: 0, timedOut: false };
  };
  const probe = await probeOpenClaw({ env: {}, layout: temporaryLayout(), runner, portProbe: async () => false, sessionStore: () => null });
  assert.equal(probe.gatewayHealthy, false);
  assert.match(probe.gatewayDetail, /未监听/);
  assert.equal(probe.sessions.length, 2);
  assert.deepEqual(calls.map(args => args[0]), ["sessions"]);
});

test("a readable local store answers the session list without any CLI call", async () => {
  const calls: string[][] = [];
  const runner: OpenClawCliRunner = async (_layout, input) => {
    calls.push([...input.args]);
    return { stdout: "", stderr: "", code: 1, timedOut: false };
  };
  const probe = await probeOpenClaw({
    env: {},
    layout: temporaryLayout(),
    runner,
    portProbe: async () => false,
    sessionStore: () => [{ sessionId: "store-session", agentId: "main", key: "agent:main:main", name: "main · main / main", updatedAt: "2026-12-09T00:00:00.000Z", model: undefined, kind: undefined }]
  });
  assert.equal(probe.sessions.length, 1);
  assert.equal(probe.sessions[0].sessionId, "store-session");
  assert.equal(probe.sessionsSource, "store");
  assert.deepEqual(calls, []);
});

test("the process watchdog always outlives the CLI-level turn budget", () => {
  assert.equal(processTimeoutFor(600_000), 630_000);
  assert.ok(processTimeoutFor(1_000) >= 45_000);
});
