import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildAgentArgs,
  deliverOpenClawAgent,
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
import { createOpenClawThreads } from "./openclawThreads.js";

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
  return async (_layout, input) => input.args[2] === "sessions.resolve"
    ? { stdout: '{"ok":true,"key":"agent:ops:original"}', stderr: "", code: 0, timedOut: false }
    : { stdout: "", stderr: "", code: 0, timedOut: false, ...result };
}

test("Agent Sessions pages native OpenClaw history and sends only to the resolved session", async () => {
  const sessionId = "201ceeb3-0f4f-47db-85a1-d92541ba56db";
  const sessionKey = "agent:main:main";
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const threads = createOpenClawThreads({ layout: temporaryLayout(), env: {}, runner: async (_layout, input) => {
    const method = input.args[2];
    const params = JSON.parse(input.args[4]);
    requests.push({ method, params });
    let payload: unknown;
    if (method === "sessions.list") payload = JSON.parse(SESSION_SAMPLE);
    if (method === "sessions.resolve") payload = params.sessionId === sessionId ? { ok: true, key: sessionKey } : { ok: false };
    if (method === "chat.history") payload = {
      sessionId, messages: [{ role: params.offset ? "user" : "assistant", content: "visible text", __openclaw: { seq: params.offset ? 2 : 3 } }],
      hasMore: !params.offset, nextOffset: params.offset ? undefined : 1
    };
    if (method === "agent") payload = { status: "ok", runId: "run-1", sessionId };
    return { stdout: JSON.stringify(payload), stderr: "", code: 0, timedOut: false };
  } });
  const [thread] = await threads.list({ query: sessionId, limit: 10, offset: 0 });
  assert.equal(thread.id, sessionId);
  assert.equal((await threads.read(thread.id)).title, sessionKey);
  const recent = await threads.history({ sessionId: thread.id, limit: 1 });
  assert.equal(recent.entries[0].sequence, 3);
  assert.equal((await threads.history({ sessionId: thread.id, cursor: recent.nextCursor, limit: 1 })).entries[0].sequence, 2);
  await assert.rejects(threads.send({ threadId: "other", prompt: "do not send" }));
  assert.equal((await threads.send({ threadId: thread.id, prompt: "continue", deliveryId: "known-delivery" })).acceptedBy, "openclaw_gateway");
  assert.deepEqual(requests.filter(request => request.method === "agent").map(({ params }) => [params.sessionId, params.sessionKey, params.idempotencyKey]), [
    [sessionId, sessionKey, "known-delivery"]
  ]);
});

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

test("Gateway RPC carries the exact session and idempotency key and awaits the terminal result", () => {
  const args = buildAgentArgs({ message: "hello", agentId: "main", sessionId: "abc", sessionKey: "agent:ops:original", deliveryId: "send-123", timeoutMs: 600_000 });
  assert.deepEqual(args.slice(0, 4), ["gateway", "call", "agent", "--params"]);
  assert.deepEqual(JSON.parse(args[4]!), { message: "hello", idempotencyKey: "send-123", sessionId: "abc", sessionKey: "agent:ops:original", timeout: 600 });
  assert.deepEqual(args.slice(5), ["--expect-final", "--json", "--timeout", "600000"]);
});

test("JSON result is parsed only from a JSON object body", () => {
  assert.deepEqual(parseAgentJson("prefix\n{\"result\":\"ok\"}"), { result: "ok" });
  assert.equal(parseAgentJson("plain text"), null);
  assert.equal(parseAgentJson("[1,2]"), null);
});

test("failure classes keep pairing ahead of the generic transport error", () => {
  assert.equal(
    classifyOpenClawFailure("gateway closed (1008): pairing required: device is asking for more scopes").code,
    "OPENCLAW_PAIRING_REQUIRED"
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
    runner: runnerReturning({ stdout: JSON.stringify({ runId: "turn", sessionId: "201ceeb3-0f4f-47db-85a1-d92541ba56db", status: "ok" }), code: 0 })
  });
  assert.equal(report.agentId, "main");
  assert.equal(report.sessionId, "201ceeb3-0f4f-47db-85a1-d92541ba56db");
  assert.equal(report.inlined, true);
  assert.equal(report.result?.status, "ok");
});

test("a custom gateway is used for exact lookup and the single execution even when it refuses the request", async () => {
  const calls: string[] = [];
  await assert.rejects(
    deliverOpenClawAgent({
      message: "smoke",
      sessionId: "session-1",
      gatewayUrl: "ws://127.0.0.1:19001",
      env: {},
      layout: temporaryLayout(),
      runner: async (_layout, input) => {
        calls.push(input.args[2]!);
        assert.deepEqual(input.args.slice(0, 2), ["gateway", "call"]);
        assert.equal(input.env?.OPENCLAW_GATEWAY_URL, "ws://127.0.0.1:19001");
        if (input.args[2] === "sessions.resolve") {
          assert.deepEqual(JSON.parse(input.args[4]!), { sessionId: "session-1" });
          return { code: 0, stdout: '{"ok":true,"key":"agent:ops:original"}', stderr: "", timedOut: false };
        }
        const params = JSON.parse(input.args[4]!);
        assert.equal(params.sessionKey, "agent:ops:original");
        assert.equal(params.agentId, undefined);
        return { code: 1, stdout: "", stderr: "connect ECONNREFUSED", timedOut: false };
      }
    }),
    (error: unknown) => {
      assert.equal(isOpenClawFailure(error), true);
      const failure = error as { code: string; delivered: boolean; mayHaveCreatedSession: boolean };
      assert.equal(failure.code, "OPENCLAW_GATEWAY_UNREACHABLE");
      assert.equal(failure.delivered, false);
      assert.equal(failure.mayHaveCreatedSession, true);
      return true;
    }
  );
  assert.deepEqual(calls, ["sessions.resolve", "agent"]);
});

test("a missing native session stops before the Gateway can create or retarget a turn", async () => {
  await assert.rejects(deliverOpenClawAgent({
    message: "missing test", sessionId: "missing-session", layout: temporaryLayout(), env: {},
    runner: async (_layout, input) => {
      assert.equal(input.args[2], "sessions.resolve");
      return { code: 1, stdout: "", stderr: "session not found", timedOut: false };
    }
  }), { code: "OPENCLAW_SESSION_UNAVAILABLE" });
});

test("pairing, unreachable gateway, missing model auth and timeouts map to distinct classes", async () => {
  const cases: Array<[Partial<OpenClawCliResult>, string]> = [
    [{ code: 1, stderr: "gateway closed (1008): pairing required: device is asking for more scopes than currently approved" }, "OPENCLAW_PAIRING_REQUIRED"],
    [{ code: 1, stderr: "Error: connect ECONNREFUSED 127.0.0.1:18789" }, "OPENCLAW_GATEWAY_UNREACHABLE"],
    [{ code: 1, stderr: "FailoverError: No API key found for provider \"openai\"." }, "OPENCLAW_MODEL_AUTH_MISSING"],
    [{ code: null, timedOut: true }, "AGENT_DELIVERY_UNCONFIRMED"]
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

test("zero exit still requires a terminal receipt for the addressed session", async () => {
  for (const stdout of ["OK", '{"runId":"r","status":"accepted"}', '{"runId":"r","status":"ok","sessionId":"wrong"}']) {
    await assert.rejects(
    deliverOpenClawAgent({
      message: "smoke",
      sessionId: "session-1",
      env: {},
      layout: temporaryLayout(),
      runner: runnerReturning({ code: 0, stdout })
    }),
      { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: "session-1" }
    );
  }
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
    if (input.args[2] === "sessions.resolve") return runnerReturning({})(_layout, input);
    seen = input.args.join(" ");
    return { stdout: '{"runId":"turn","status":"ok"}', stderr: "", code: 0, timedOut: false };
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

test("a custom gateway uses its own catalog and connection for all probes", async () => {
  const gatewayUrl = "ws://127.0.0.1:19001";
  const calls: string[][] = [];
  const probe = await probeOpenClaw({
    env: { RABIROUTE_OPENCLAW_GATEWAY_URL: gatewayUrl },
    layout: temporaryLayout(),
    portProbe: async url => { assert.equal(url, gatewayUrl); return true; },
    sessionStore: () => assert.fail("another gateway cannot claim the workstation's session records"),
    runner: async (_layout, input) => {
      assert.equal(input.env?.OPENCLAW_GATEWAY_URL, gatewayUrl);
      calls.push([...input.args]);
      return { stdout: SESSION_SAMPLE, stderr: "", code: 0, timedOut: false };
    }
  });
  assert.equal(probe.sessions.length, 2);
  assert.ok(calls.some(args => args.join(" ") === "gateway call sessions.list --json"));
});

test("the process watchdog always outlives the CLI-level turn budget", () => {
  assert.equal(processTimeoutFor(600_000), 630_000);
  assert.ok(processTimeoutFor(1_000) >= 45_000);
});
