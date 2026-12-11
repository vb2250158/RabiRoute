import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertSafeSessionId, buildLookupArguments, buildRunArguments, classifyOpencodeFailure, deliverOpencode, isWindowsCommandScript,
  lookupSessionDirectory, parseRunOutput, readOpencodeAuthProviders, resolveOpencodeBin, type OpencodeProcessOutcome
} from "./opencodeCli.js";

const outcome = (patch: Partial<OpencodeProcessOutcome> = {}): OpencodeProcessOutcome => ({
  stdout: "", stderr: "", code: 0, signal: null, timedOut: false, ...patch
});

const stepStart = JSON.stringify({ type: "step_start", sessionID: "ses_test", part: { type: "step-start" } });
const textEvent = (text: string) => JSON.stringify({ type: "text", sessionID: "ses_test", part: { type: "text", text } });
const stepFinish = JSON.stringify({ type: "step_finish", sessionID: "ses_test", part: { type: "step-finish", cost: 0.001 } });
const forSession = (sessionId: string, reply: string) => [stepStart, textEvent(reply), stepFinish].join("\n").replaceAll("ses_test", sessionId);

function scratchState(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-opencode-"));
  return path.join(directory, "opencode-agent-state.json");
}

test("run arguments carry the owner session and its own directory", () => {
  const args = buildRunArguments({ sessionId: "ses_abc", directory: "C:\\work", model: "opencode/free", agent: "build" });
  assert.deepEqual(args, ["run", "--session", "ses_abc", "--dir", "C:\\work", "--format", "json", "--model", "opencode/free", "--agent", "build"]);
  assert.deepEqual(buildRunArguments({ sessionId: "ses_abc", directory: "C:\\work" }),
    ["run", "--session", "ses_abc", "--dir", "C:\\work", "--format", "json"]);
});

test("attachments are passed as repeated --file arguments", () => {
  const args = buildRunArguments({ sessionId: "ses_abc", directory: "/tmp", files: ["/tmp/a.png", " /tmp/b.png "] });
  assert.deepEqual(args.slice(-4), ["--file", "/tmp/a.png", "--file", "/tmp/b.png"]);
});

test("session ids are restricted to the CLI's own opaque alphabet", () => {
  assert.equal(assertSafeSessionId(" ses_abc-123 "), "ses_abc-123");
  assert.throws(() => assertSafeSessionId(""), /请先选择/);
  assert.throws(() => assertSafeSessionId("ses' or 1=1 --"), /只能包含/);
  assert.equal(buildLookupArguments("ses_abc")[1], "select id, directory from session where id = 'ses_abc'");
});

test("JSONL events yield reply text, session id and cost", () => {
  const parsed = parseRunOutput([stepStart, textEvent("RabiRoute injection OK."), stepFinish, "not-json"].join("\n"));
  assert.equal(parsed.sessionId, "ses_test");
  assert.deepEqual(parsed.texts, ["RabiRoute injection OK."]);
  assert.equal(parsed.cost, 0.001);
  assert.equal(parsed.eventCount, 3);
  assert.equal(parsed.unparsedLines, 1);
  assert.equal(parsed.errorMessage, undefined);
});

test("an error event keeps the CLI's own message", () => {
  const parsed = parseRunOutput(JSON.stringify({ type: "error", error: { name: "UnknownError", data: { message: "Unexpected server error. Check server logs for details." } } }));
  assert.equal(parsed.errorName, "UnknownError");
  assert.match(parsed.errorMessage ?? "", /Unexpected server error/);
});

test("failures map to actionable codes from the CLI's real words", () => {
  assert.equal(classifyOpencodeFailure({ stderr: "Error: Session not found", stdout: "", exitCode: 1 }).code, "OPENCODE_SESSION_NOT_FOUND");
  assert.equal(classifyOpencodeFailure({ stderr: "Error: Failed to change directory to Z:\\nope", stdout: "", exitCode: 1 }).code, "OPENCODE_WORKDIR_MISSING");
  assert.equal(classifyOpencodeFailure({ stderr: "", stdout: "api_key_expired 401", exitCode: 1 }).code, "OPENCODE_AUTH_REQUIRED");
  assert.equal(classifyOpencodeFailure({ stderr: "", stdout: "", exitCode: null, timedOut: true }).code, "OPENCODE_TIMEOUT");
  assert.equal(classifyOpencodeFailure({ stderr: "'opencode' is not recognized as an internal or external command", stdout: "", exitCode: 1 }).code, "OPENCODE_CLI_MISSING");
  const unknown = classifyOpencodeFailure({ stderr: "", stdout: '{"type":"error","error":{"name":"UnknownError","data":{"message":"Unexpected server error."}}}', exitCode: 1 });
  assert.equal(unknown.code, "OPENCODE_CLI_ERROR");
  assert.match(unknown.message, /Unexpected server error/);
});

test("auth.json exposes provider names only", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-opencode-auth-"));
  const file = path.join(directory, "auth.json");
  fs.writeFileSync(file, JSON.stringify({ "opencode-go": { type: "api", key: "secret-value" } }), "utf8");
  try {
    const read = readOpencodeAuthProviders(file);
    assert.equal(read.readable, true);
    assert.deepEqual(read.providers, ["opencode-go"]);
    assert.equal(JSON.stringify(read).includes("secret-value"), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  const missing = readOpencodeAuthProviders(path.join(directory, "auth.json"));
  assert.deepEqual(missing.providers, []);
  assert.equal(missing.readable, false);
});

test("the configured binary wins and an empty configuration falls back to discovery", () => {
  const previous = process.env.OPENCODE_CLI_BIN;
  try {
    delete process.env.OPENCODE_CLI_BIN;
    assert.equal(resolveOpencodeBin(" C:\\tools\\opencode.exe "), "C:\\tools\\opencode.exe");
    assert.ok(resolveOpencodeBin("").length > 0);
    process.env.OPENCODE_CLI_BIN = "C:\\env\\opencode.exe";
    assert.equal(resolveOpencodeBin(""), "C:\\env\\opencode.exe");
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CLI_BIN;
    else process.env.OPENCODE_CLI_BIN = previous;
  }
});

test("Windows command shims are detected so argv never crosses a shell unquoted", () => {
  assert.equal(isWindowsCommandScript("C:\\Users\\x\\AppData\\Roaming\\npm\\opencode.cmd"), process.platform === "win32");
  assert.equal(isWindowsCommandScript("C:\\tools\\opencode.exe"), false);
});

test("session directory lookup reports found, missing and unavailable", async () => {
  const found = await lookupSessionDirectory("ses_abc", { bin: "opencode", runner: async () => outcome({ stdout: '[{"id":"ses_abc","directory":"C:\\\\work"}]' }) });
  assert.deepEqual(found, { state: "found", directory: "C:\\work" });
  const missing = await lookupSessionDirectory("ses_abc", { bin: "opencode", runner: async () => outcome({ stdout: "[]" }) });
  assert.deepEqual(missing, { state: "missing" });
  const unavailable = await lookupSessionDirectory("ses_abc", { bin: "opencode", runner: async () => outcome({ code: 1, stderr: "boom" }) });
  assert.equal(unavailable.state, "unavailable");
});

test("a missing session is reported before any model turn runs", async () => {
  const calls: string[][] = [];
  const error = await deliverOpencode({ message: "hello", sessionId: "ses_abc", sessionName: "test", directory: "C:\\work", bin: "opencode", stateFile: scratchState() }, {
    runner: async input => {
      calls.push(input.args);
      return outcome({ stdout: "[]" });
    },
    report: () => {}
  }).then(() => undefined, cause => cause);
  assert.equal((error as { code?: string }).code, "OPENCODE_SESSION_NOT_FOUND");
  assert.equal(calls.length, 1);
});

test("a rejected run reports the CLI's code and writes the failure state", async () => {
  const statePath = scratchState();
  const error = await deliverOpencode({ message: "hello", sessionId: "ses_abc", sessionName: "test", directory: "C:\\work", bin: "opencode", stateFile: statePath }, {
    runner: async input => input.args[0] === "db"
      ? outcome({ stdout: '[{"id":"ses_abc","directory":"C:\\\\work"}]' })
      : outcome({ code: 1, stderr: "Error: Failed to change directory to C:\\work" }),
    report: () => {}
  }).then(() => undefined, cause => cause);
  assert.equal((error as { code?: string }).code, "OPENCODE_WORKDIR_MISSING");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(state.lastNotificationErrorCode, "OPENCODE_WORKDIR_MISSING");
  assert.equal(state.bound, false);
});

test("a successful delivery uses the session's own directory and reads the reply", async () => {
  const statePath = scratchState();
  const calls: Array<{ args: string[]; stdin?: string; cwd?: string }> = [];
  const reports: Array<Record<string, unknown>> = [];
  const receipt = await deliverOpencode({ message: "hello", sessionId: "ses_abc", sessionName: "Smoke", directory: "C:\\other", bin: "opencode", stateFile: statePath }, {
    runner: async input => {
      calls.push({ args: input.args, stdin: input.stdin, cwd: input.cwd });
      if (input.args[0] === "db") return outcome({ stdout: '[{"id":"ses_abc","directory":"C:\\\\work"}]' });
      return outcome({ stdout: forSession("ses_abc", "RabiRoute injection OK.") });
    },
    report: state => { reports.push(state as unknown as Record<string, unknown>); }
  });
  assert.equal(receipt.sessionId, "ses_abc");
  assert.equal(receipt.directory, "C:\\work");
  assert.equal(receipt.replyPreview, "RabiRoute injection OK.");
  assert.equal(calls[1].cwd, "C:\\work");
  assert.equal(calls[1].stdin, "hello");
  assert.deepEqual(calls[1].args.slice(0, 5), ["run", "--session", "ses_abc", "--dir", "C:\\work"]);
  assert.equal(reports.at(-1)?.sessionLookup, "degraded");
  assert.equal(reports.at(-1)?.lastReplyPreview, "RabiRoute injection OK.");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(state.notificationCount, 1);
  assert.equal(state.lastReplyPreview, "RabiRoute injection OK.");
  assert.equal(state.lastNotificationError, undefined);
});

test("a second delivery keeps counting on the same session without creating another", async () => {
  const statePath = scratchState();
  const sessions = new Set<string>();
  const runner = async (input: { args: string[] }) => {
    if (input.args[0] === "db") return outcome({ stdout: '[{"id":"ses_abc","directory":"C:\\\\work"}]' });
    const session = input.args[input.args.indexOf("--session") + 1];
    sessions.add(session);
    return outcome({ stdout: forSession(session, "ok") });
  };
  const first = await deliverOpencode({ message: "one", sessionId: "ses_abc", bin: "opencode", stateFile: statePath }, { runner, report: () => {} });
  const second = await deliverOpencode({ message: "two", sessionId: "ses_abc", bin: "opencode", stateFile: statePath }, { runner, report: () => {} });
  assert.equal(first.sessionId, second.sessionId);
  assert.deepEqual([...sessions], ["ses_abc"]);
  assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).notificationCount, 2);
});

test("mismatched, missing, and incomplete native receipts do not count as successful delivery", async t => {
  for (const [label, stdout, code] of [
    ["another session", forSession("ses_foreign", "wrong"), "OPENCODE_SESSION_MISMATCH"],
    ["mixed sessions", [forSession("ses_abc", "first"), forSession("ses_foreign", "wrong")].join("\n"), "OPENCODE_SESSION_MISMATCH"],
    ["no output", "", "OPENCODE_OUTPUT_UNREADABLE"],
    ["start only", stepStart.replace("ses_test", "ses_abc"), "OPENCODE_OUTPUT_UNREADABLE"]
  ] as const) {
    await t.test(label, async () => {
      const statePath = scratchState();
      await assert.rejects(() => deliverOpencode({ message: "fixture", sessionId: "ses_abc", bin: "opencode", stateFile: statePath }, {
        runner: async ({ args }) => args[0] === "db"
          ? outcome({ stdout: '[{"id":"ses_abc","directory":"C:\\\\work"}]' })
          : outcome({ stdout }),
        report: () => {}
      }), { code });
      const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
      assert.equal(state.monitorThreadId, "ses_abc");
      assert.equal(state.lastNotificationErrorCode, code);
      assert.equal(state.notificationCount, 0);
    });
  }
});
