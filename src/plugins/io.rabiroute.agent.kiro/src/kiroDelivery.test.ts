import assert from "node:assert/strict";
import test from "node:test";
import {
  buildKiroDeliveryPlan,
  extractKiroSessionId,
  ledgerSessions,
  mergeKiroSessions,
  normalizeKiroAgentEngine,
  normalizeKiroSessionMode,
  parseKiroStreamJson,
  parseKiroToolList,
  resolveKiroDeliveryTarget
} from "./kiroDelivery.js";

/**
 * Contract tests for the documented Kiro CLI delivery surface.
 * Sources: https://kiro.dev/docs/cli/headless/ , https://kiro.dev/docs/cli/chat/session-management/
 */

const UUID = "f2946a26-3735-4b08-8d05-c928010302d5";
const OTHER_UUID = "0b1f5d4e-2f3a-4c62-9a11-7d5f0f9a1b22";

test("delivery plan always uses the documented headless invocation and stdin prompt", () => {
  const plan = buildKiroDeliveryPlan({ sessionId: UUID, agentEngine: "v3", trustTools: "read_file,grep_search" });
  assert.deepEqual(plan.args, [
    "chat", "--no-interactive", "--output-format", "stream-json", "--v3",
    "--resume-id", UUID, "--trust-tools=read_file,grep_search"
  ]);
  assert.equal(plan.promptChannel, "stdin");
  assert.deepEqual(plan.warnings, []);
});

test("delivery plan resumes by id and never emits an invalid session id", () => {
  const withId = buildKiroDeliveryPlan({ sessionId: UUID, agentEngine: "v2", trustAllTools: true });
  assert.ok(withId.args.includes("--resume-id"));
  assert.throws(() => buildKiroDeliveryPlan({ sessionId: "not-a-session", agentEngine: "v2", trustAllTools: true }),
    { code: "session-not-found" });
});

test("delivery plan gates --mode on the V3 harness", () => {
  const v3 = buildKiroDeliveryPlan({ agentEngine: "v3", sessionMode: "spec", trustAllTools: true });
  assert.equal(v3.args[v3.args.indexOf("--mode") + 1], "spec");
  assert.ok(!v3.warnings.some(warning => warning.includes("--mode")));

  const v2 = buildKiroDeliveryPlan({ agentEngine: "v2", sessionMode: "spec", trustAllTools: true });
  assert.ok(!v2.args.includes("--mode"));
  assert.ok(v2.warnings.some(warning => warning.includes("只对 Kiro V3 生效")));
});

test("delivery plan warns when no harness and no trust policy are configured", () => {
  const plan = buildKiroDeliveryPlan({});
  assert.ok(!plan.args.includes("--v2"));
  assert.ok(!plan.args.includes("--v3"));
  assert.ok(plan.warnings.some(warning => warning.includes("默认引擎")));
  assert.ok(plan.warnings.some(warning => warning.includes("工具信任")));
});

test("delivery plan prefers --trust-all-tools over the tool list and keeps agent/model pins", () => {
  const plan = buildKiroDeliveryPlan({
    agentEngine: "v3", agent: "code-review", model: "claude-sonnet-4.5",
    trustAllTools: true, trustTools: "read_file"
  });
  assert.ok(plan.args.includes("--trust-all-tools"));
  assert.ok(!plan.args.some(arg => arg.startsWith("--trust-tools")));
  assert.equal(plan.args[plan.args.indexOf("--agent") + 1], "code-review");
  assert.equal(plan.args[plan.args.indexOf("--model") + 1], "claude-sonnet-4.5");
});

test("tool lists and engine/mode values are normalized defensively", () => {
  assert.deepEqual(parseKiroToolList(" read_file, grep_search,read_file "), ["read_file", "grep_search"]);
  assert.deepEqual(parseKiroToolList(""), []);
  assert.equal(normalizeKiroAgentEngine(" V3 "), "v3");
  assert.equal(normalizeKiroAgentEngine("v1"), "");
  assert.equal(normalizeKiroSessionMode("vibe"), "default");
  assert.equal(normalizeKiroSessionMode("spec"), "spec");
  assert.equal(normalizeKiroSessionMode("nonsense"), "");
});

test("stream-json parsing learns the session id and the terminal runError record", () => {
  const stdout = [
    JSON.stringify({ type: "sessionStart", data: { sessionId: UUID } }),
    JSON.stringify({ type: "assistantMessage", data: { text: "RabiRoute injection OK" } }),
    JSON.stringify({ type: "runError", data: { sessionId: UUID, stage: "prompt", message: "Throttled", errorType: "ThrottlingException" } })
  ].join("\n");
  const outcome = parseKiroStreamJson(stdout);
  assert.equal(outcome.sessionId, UUID);
  assert.equal(outcome.text, "RabiRoute injection OK");
  assert.equal(outcome.error?.stage, "prompt");
  assert.equal(outcome.error?.errorType, "ThrottlingException");
  assert.equal(outcome.recordCount, 3);
});

test("stream-json parsing ignores non-JSON noise and reports interruptions", () => {
  const stdout = [
    "Updating Kiro CLI...",
    JSON.stringify({ type: "runInterrupted", data: { sessionId: OTHER_UUID } }),
    "{not json"
  ].join("\n");
  const outcome = parseKiroStreamJson(stdout);
  assert.equal(outcome.sessionId, OTHER_UUID);
  assert.equal(outcome.interrupted, true);
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.recordCount, 1);
});

test("session id recovery reads the documented resume hint", () => {
  assert.equal(extractKiroSessionId(`Resume with: kiro-cli chat --resume-id ${UUID}`, ""), UUID);
  assert.equal(extractKiroSessionId("", "[cloud] session sess_abc123xyz"), "sess_abc123xyz");
  assert.equal(extractKiroSessionId("no id here", ""), undefined);
  assert.equal(extractKiroSessionId(`A project record uses UUID ${UUID}`, ""), undefined);
  assert.equal(extractKiroSessionId(JSON.stringify({ type: "assistant", text: `Resume with: kiro-cli chat --resume-id ${UUID}` }), ""), undefined);
});

test("resolution binds a live saved id without consulting the name or workspace", () => {
  const target = resolveKiroDeliveryTarget({
    savedId: UUID,
    savedName: "renamed elsewhere",
    workspace: "C:\\work\\other",
    records: [{ sessionId: UUID, name: "different title", workspace: "C:\\work\\repo", updatedAtMs: 5, userNamed: true }]
  });
  assert.deepEqual(target, { mode: "resume", sessionId: UUID, reason: "id" });
});

test("a dead id falls back to the newest same-name, same-workspace row", () => {
  const target = resolveKiroDeliveryTarget({
    savedId: OTHER_UUID,
    savedName: "RabiRoute Kiro",
    workspace: "C:/work/repo",
    records: [
      { sessionId: UUID, name: "RabiRoute Kiro", workspace: "C:\\work\\repo", updatedAtMs: 10, userNamed: true },
      { sessionId: OTHER_UUID, name: "RabiRoute Kiro", workspace: "C:\\work\\repo", updatedAtMs: 20, userNamed: true },
      { sessionId: "11111111-2222-3333-4444-555555555555", name: "RabiRoute Kiro", workspace: "C:\\work\\elsewhere", updatedAtMs: 99, userNamed: true }
    ]
  });
  // The saved id is present in this set, so it wins outright.
  assert.deepEqual(target, { mode: "resume", sessionId: OTHER_UUID, reason: "id" });

  const withoutSaved = resolveKiroDeliveryTarget({
    savedId: "99999999-8888-7777-6666-555555555555",
    savedName: "RabiRoute Kiro",
    workspace: "C:/work/repo",
    records: [
      { sessionId: UUID, name: "RabiRoute Kiro", workspace: "C:\\work\\repo", updatedAtMs: 10, userNamed: true },
      { sessionId: OTHER_UUID, name: "RabiRoute Kiro", workspace: "C:\\work\\repo", updatedAtMs: 20, userNamed: true },
      { sessionId: "11111111-2222-3333-4444-555555555555", name: "RabiRoute Kiro", workspace: "C:\\work\\elsewhere", updatedAtMs: 99, userNamed: true }
    ]
  });
  assert.deepEqual(withoutSaved, { mode: "resume", sessionId: OTHER_UUID, reason: "name" });
});

test("a tie on the newest updatedAt is ambiguous instead of order-dependent", () => {
  const target = resolveKiroDeliveryTarget({
    savedName: "RabiRoute Kiro",
    records: [
      { sessionId: UUID, name: "RabiRoute Kiro", updatedAtMs: 50, userNamed: true },
      { sessionId: OTHER_UUID, name: "RabiRoute Kiro", updatedAtMs: 50, userNamed: true }
    ]
  });
  assert.equal(target.mode, "ambiguous");
  if (target.mode === "ambiguous") {
    assert.deepEqual([...target.candidates].sort(), [UUID, OTHER_UUID].sort());
  }
});

test("zero matches and empty input both mean create", () => {
  assert.deepEqual(resolveKiroDeliveryTarget({ records: [] }), { mode: "create", reason: "no-id" });
  assert.deepEqual(
    resolveKiroDeliveryTarget({ savedId: UUID, savedName: "missing", records: [] }),
    { mode: "create", reason: "archived-id" });
  assert.deepEqual(
    resolveKiroDeliveryTarget({ savedName: "missing", records: [] }),
    { mode: "create", reason: "unknown-id" });
});

test("ledger rows feed the resolver and merging prefers the user-chosen name", () => {
  const records = ledgerSessions({
    version: 1,
    workspaces: {
      "c:/work/repo": { sessionId: UUID, name: "RabiRoute Kiro", workspace: "C:/work/repo", updatedAt: "2026-12-08T00:00:00.000Z", deliveries: 2 }
    }
  });
  assert.equal(records.length, 1);
  assert.equal(records[0].sessionId, UUID);

  const merged = mergeKiroSessions(records, [
    { sessionId: UUID, name: "title from cli", updatedAtMs: Date.parse("2026-12-07T00:00:00.000Z"), userNamed: false },
    { sessionId: OTHER_UUID, name: `Kiro ${OTHER_UUID.slice(0, 8)}`, updatedAtMs: Date.parse("2026-12-09T00:00:00.000Z"), userNamed: false }
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged.find(record => record.sessionId === UUID)?.name, "RabiRoute Kiro");
  assert.equal(merged[0].sessionId, OTHER_UUID, "newest first");
});
