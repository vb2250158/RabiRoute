import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AMP_NPM_INSTALL_COMMAND,
  ampCandidatePaths,
  ampThreadUrl,
  buildAmpExecuteArgs,
  buildAmpInvocation,
  buildAmpThreadNewArgs,
  classifyAmpFailure,
  normalizeAmpThreadId,
  normalizeAmpVisibility,
  parseAmpAccountList,
  parseAmpStreamJson,
  parseAmpVersion,
  readAmpAuthEvidence,
  resolveAmpConfigDir,
  resolveAmpLaunch
} from "./ampContract.js";

const THREAD_ID = "T-abc123-def456";

test("thread IDs accept a bare T- id or a pasted thread URL only", () => {
  assert.equal(normalizeAmpThreadId(` ${THREAD_ID} `), THREAD_ID);
  assert.equal(normalizeAmpThreadId(`https://ampcode.com/threads/${THREAD_ID}`), THREAD_ID);
  assert.equal(normalizeAmpThreadId(`https://ampcode.com/threads/${THREAD_ID}.md`), THREAD_ID);
  assert.equal(normalizeAmpThreadId("abc123"), "");
  assert.equal(normalizeAmpThreadId("T-"), "");
  assert.equal(normalizeAmpThreadId(""), "");
  assert.equal(normalizeAmpThreadId(undefined), "");
  assert.equal(ampThreadUrl(THREAD_ID), `https://ampcode.com/threads/${THREAD_ID}`);
  assert.equal(ampThreadUrl("nope"), "");
});

test("delivery argv continues one thread in execute mode with the prompt left for stdin", () => {
  const plan = buildAmpExecuteArgs({ threadId: THREAD_ID });
  assert.deepEqual(plan.args, [
    "threads", "continue", THREAD_ID, "--execute", "--stream-json", "--no-archive-after-execute"
  ]);
  assert.equal(plan.threadId, THREAD_ID);
  assert.equal(plan.args.includes("--orb-execute"), false, "cloud orb execution must never be selected");

  const narrowed = buildAmpExecuteArgs({
    threadId: `https://ampcode.com/threads/${THREAD_ID}`,
    mode: " high ",
    model: "anthropic/claude-opus-5-5",
    allowAllTools: true,
    keepThreadActive: false
  });
  assert.deepEqual(narrowed.args, [
    "threads", "continue", THREAD_ID, "--execute", "--stream-json",
    "--mode", "high", "--model", "anthropic/claude-opus-5-5", "--dangerously-allow-all"
  ]);

  assert.throws(() => buildAmpExecuteArgs({ threadId: "not-a-thread" }), /Amp 线程 ID 无效/);
});

test("thread creation emits only a visibility flag", () => {
  assert.deepEqual(buildAmpThreadNewArgs().args, ["threads", "new"]);
  assert.deepEqual(buildAmpThreadNewArgs({ visibility: "private" }).args, ["threads", "new", "--visibility", "private"]);
  assert.deepEqual(buildAmpThreadNewArgs({ visibility: "nonsense" }).args, ["threads", "new"]);
  assert.equal(normalizeAmpVisibility(" PUBLIC "), "");
  assert.equal(normalizeAmpVisibility("unlisted"), "unlisted");
});

test("stream-json reading follows the documented message contract", () => {
  const stdout = [
    JSON.stringify({ type: "system", subtype: "init", session_id: THREAD_ID, cwd: "C:\\work", tools: ["bash", "read"], mcp_servers: [{ name: "pw", status: "connected" }] }),
    JSON.stringify({ type: "assistant", session_id: THREAD_ID, message: { content: [{ type: "text", text: "working" }, { type: "tool_use", id: "t1", name: "bash", input: {} }] } }),
    JSON.stringify({ type: "result", session_id: THREAD_ID, subtype: "success", is_error: false, result: "done", num_turns: 2, duration_ms: 1200, permission_denials: [] })
  ].join("\n");
  const reading = parseAmpStreamJson(stdout);
  assert.equal(reading.threadId, THREAD_ID);
  assert.equal(reading.cwd, "C:\\work");
  assert.deepEqual(reading.tools, ["bash", "read"]);
  assert.deepEqual(reading.mcpServers, [{ name: "pw", status: "connected" }]);
  assert.deepEqual(reading.assistantTexts, ["working"]);
  assert.equal(reading.finalResult, "done");
  assert.equal(reading.isError, false);
  assert.equal(reading.subtype, "success");
  assert.equal(reading.numTurns, 2);
  assert.equal(reading.skippedLines, 0);

  const failed = parseAmpStreamJson([
    JSON.stringify({ type: "result", session_id: THREAD_ID, subtype: "error_during_execution", is_error: true, error: "thread not found", permission_denials: ["bash rm -rf"] }),
    "not json at all"
  ].join("\n"));
  assert.equal(failed.isError, true);
  assert.equal(failed.errorText, "thread not found");
  assert.deepEqual(failed.permissionDenials, ["bash rm -rf"]);
  assert.equal(failed.skippedLines, 1);

  const empty = parseAmpStreamJson("   ");
  assert.equal(empty.messageCount, 0);
  assert.equal(empty.unparsedText, undefined);
  assert.equal(parseAmpStreamJson("plain text").unparsedText, "plain text");
});

test("failures are classified into actionable kinds", () => {
  assert.equal(classifyAmpFailure({ exitCode: 0 }), undefined);
  assert.equal(
    classifyAmpFailure({ exitCode: 0, stream: parseAmpStreamJson(JSON.stringify({ type: "result", session_id: THREAD_ID, subtype: "success", is_error: false, result: "ok" })) }),
    undefined
  );
  assert.equal(classifyAmpFailure({ exitCode: null, timedOut: true })?.kind, "timeout");
  assert.equal(classifyAmpFailure({ exitCode: 1, stderr: "Error: not logged in. Run `amp login`." })?.kind, "not-logged-in");
  assert.equal(classifyAmpFailure({ exitCode: 1, stderr: "Error: thread not found" })?.kind, "thread-not-found");
  assert.equal(classifyAmpFailure({ exitCode: 1, stderr: "This tool call needs approval before it can run." })?.kind, "approval-required");
  assert.equal(classifyAmpFailure({ exitCode: 1, stderr: "spawn amp ENOENT" })?.kind, "not-installed");
  const generic = classifyAmpFailure({ exitCode: 1, stderr: "boom" });
  assert.equal(generic?.kind, "cli-error");
  assert.equal(generic?.detail, "boom");
  assert.match(generic?.repair ?? "", /收据/);

  const streamFailure = classifyAmpFailure({
    exitCode: 1,
    stream: parseAmpStreamJson(JSON.stringify({ type: "result", session_id: THREAD_ID, subtype: "error_max_turns", is_error: true, error: "thread T-abc123-def456 does not exist" }))
  });
  assert.equal(streamFailure?.kind, "thread-not-found");
});

test("amp account list is read conservatively and never echoes an account", () => {
  assert.deepEqual(parseAmpAccountList(""), { hasAccounts: false, accountRows: 0, unparsedHint: "amp account list 没有输出。" });
  const empty = parseAmpAccountList("No accounts found. Run amp login.\n");
  assert.equal(empty.hasAccounts, false);
  assert.match(empty.emptyHint ?? "", /No accounts found/);
  const saved = parseAmpAccountList("  user@example.com   active\n");
  assert.equal(saved.hasAccounts, true);
  assert.equal(saved.accountRows, 1);
  assert.equal(JSON.stringify(saved).includes("user@example.com"), false);
  assert.equal(parseAmpAccountList("something odd").hasAccounts, false);
  assert.equal(parseAmpVersion("\n  0.0.1796817645-g356eb0  \n"), "0.0.1796817645-g356eb0");
});

test("launch resolution prefers the configured path, then the installer home, then PATH", () => {
  const env = {
    APPDATA: "C:\\Users\\me\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
    AMP_HOME: "D:\\amp"
  };
  const candidates = ampCandidatePaths({ env, platform: "win32", home: "C:\\Users\\me" });
  assert.ok(candidates.some(candidate => candidate.toLowerCase() === "d:\\amp\\bin\\amp.exe".toLowerCase()));
  assert.ok(candidates.some(candidate => candidate.toLowerCase() === "c:\\users\\me\\appdata\\roaming\\npm\\amp.cmd".toLowerCase()));

  const posix = ampCandidatePaths({ env: {}, platform: "linux", home: "/home/me" });
  assert.ok(posix.includes(path.join("/home/me", ".amp", "bin", "amp")));
  assert.ok(posix.includes(path.join("/home/me", ".local", "bin", "amp")));
  assert.ok(posix.includes(path.join("/usr/local/bin/amp")));

  const configured = resolveAmpLaunch({
    env: { AMP_CLI_BIN: "C:\\tools\\amp.exe" },
    platform: "win32",
    isFile: file => file === "C:\\tools\\amp.exe"
  });
  assert.equal(configured.found, true);
  assert.equal(configured.source, "configured");

  const missing = resolveAmpLaunch({ env: { PATH: "" }, platform: "win32", home: "C:\\nobody", isFile: () => false });
  assert.equal(missing.found, false);
  assert.equal(missing.source, "default");
  assert.equal(missing.command, "amp.cmd");
});

test("a Windows cmd shim is launched through cmd.exe with escaped configuration arguments", () => {
  const plain = buildAmpInvocation("C:\\tools\\amp.exe", ["--version"]);
  assert.equal(plain.command, "C:\\tools\\amp.exe");
  assert.deepEqual(plain.args, ["--version"]);
  assert.equal(plain.verbatim, false);

  const shim = buildAmpInvocation("C:\\Users\\me\\AppData\\Roaming\\npm\\amp.cmd", ["threads", "continue", THREAD_ID], {
    platform: "win32",
    comSpec: "C:\\Windows\\system32\\cmd.exe"
  });
  assert.equal(shim.command, "C:\\Windows\\system32\\cmd.exe");
  assert.equal(shim.scriptShim, true);
  assert.equal(shim.verbatim, true);
  assert.deepEqual(shim.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.match(shim.args[3] ?? "", /amp\.cmd/);
  assert.match(shim.args[3] ?? "", new RegExp(THREAD_ID));
});

test("auth evidence reads the documented config directory and never a secret value", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "amp-home-"));
  try {
    const configDir = resolveAmpConfigDir({}, home);
    assert.equal(configDir, path.join(home, ".config", "amp"));
    assert.equal(readAmpAuthEvidence({ env: {}, home }).configDirExists, false);

    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "settings.json"), JSON.stringify({ "amp.showCosts": true }), "utf8");
    const evidence = readAmpAuthEvidence({ env: { AMP_API_KEY: "sgamp_abc" }, home });
    assert.equal(evidence.settingsFiles.length, 1);
    assert.equal(evidence.apiKeyPresent, true);
    assert.equal(evidence.apiKeyLooksLikeAccessToken, true);
    assert.equal(JSON.stringify(evidence).includes("sgamp_abc"), false);

    const xdg = readAmpAuthEvidence({ env: { XDG_CONFIG_HOME: path.join(home, "xdg") }, home });
    assert.equal(xdg.configDir, path.join(home, "xdg", "amp"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("install commands point at the documented package and installer", () => {
  assert.equal(AMP_NPM_INSTALL_COMMAND, "npm install -g @ampcode/cli");
});
