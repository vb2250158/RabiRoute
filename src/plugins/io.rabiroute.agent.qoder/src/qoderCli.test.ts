import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import {
  appendQoderOutput,
  buildQoderInvocation,
  isQoderDeliveryFailure,
  parseQoderArgumentTemplate,
  qoderVariantSelection,
  resolveQoderDeliveryTarget,
  resolveQoderPromptArgs,
  resolveQoderResumeArgs,
  truncate,
  waitForQoderProcess,
  writeQoderPromptFile
} from "./qoderCli.js";
import type { QoderVariantProbe } from "./qoderDiscovery.js";

function probeFixture(overrides: Partial<QoderVariantProbe> = {}): QoderVariantProbe {
  return {
    variant: "global",
    label: "Qoder 国际版",
    home: "C:\\Users\\Fixture\\.qoder",
    homeSource: "default",
    homeExists: true,
    product: "qoder",
    documentationUrl: "https://qoder.com",
    loggedIn: true,
    accountName: "示例账号A",
    sessions: [],
    projects: [],
    warnings: [],
    ...overrides
  };
}

test("argument templates accept JSON arrays and shell-like text", () => {
  assert.deepEqual(parseQoderArgumentTemplate('["--resume","{sessionId}"]'), ["--resume", "{sessionId}"]);
  assert.deepEqual(parseQoderArgumentTemplate("--resume '{sessionId}'"), ["--resume", "{sessionId}"]);
  assert.deepEqual(parseQoderArgumentTemplate('  "--a b" c  '), ["--a b", "c"]);
  assert.deepEqual(parseQoderArgumentTemplate(""), []);
  assert.deepEqual(parseQoderArgumentTemplate(undefined), []);
  // A JSON array with a non-string member is not trusted as argv.
  assert.deepEqual(parseQoderArgumentTemplate('[1,2]'), ["[1,2]"]);
});

test("resume argv stays empty by default so no unverified flag is invented", () => {
  assert.deepEqual(resolveQoderResumeArgs(undefined), []);
  assert.deepEqual(resolveQoderResumeArgs("   "), []);
  assert.deepEqual(resolveQoderResumeArgs('["--session-id","{sessionId}"]'), ["--session-id", "{sessionId}"]);
});

test("the prompt is a positional argument unless configured otherwise", () => {
  assert.deepEqual(resolveQoderPromptArgs(undefined), ["{prompt}"]);
  assert.deepEqual(resolveQoderPromptArgs("--print {prompt}"), ["--print", "{prompt}"]);
});

test("a bound session without resume argv is refused, never replaced by a new session", () => {
  const base = {
    cliPath: "C:\\cli\\qodercli.exe",
    workspace: "C:\\repo",
    sessionId: "11111111-2222-3333-4444-555555555555",
    resumeArgs: [] as string[],
    promptArgs: ["{prompt}"],
    prompt: "hello"
  };
  assert.throws(() => buildQoderInvocation(base), (error: unknown) => {
    assert.equal(isQoderDeliveryFailure(error), true);
    const failure = error as { code: string; repair: string };
    assert.equal(failure.code, "QODER_RESUME_UNVERIFIED");
    assert.ok(failure.repair.includes("qodercli --help"));
    return true;
  });
  assert.throws(() => buildQoderInvocation({ ...base, resumeArgs: ["--continue"] }), { code: "QODER_RESUME_UNVERIFIED" });
  assert.throws(() => buildQoderInvocation({ ...base, resumeArgs: ["--continue"], promptArgs: ["{sessionId}"] }), { code: "QODER_RESUME_UNVERIFIED" });
});

test("a bound session with resume argv addresses that exact session twice", () => {
  const input = {
    cliPath: "C:\\cli\\qodercli.exe",
    workspace: "C:\\repo",
    sessionId: "11111111-2222-3333-4444-555555555555",
    resumeArgs: ["--resume", "{sessionId}"],
    promptArgs: ["{prompt}"],
    prompt: "first"
  };
  const first = buildQoderInvocation(input);
  const second = buildQoderInvocation({ ...input, prompt: "second" });
  assert.deepEqual(first.args, ["--resume", "11111111-2222-3333-4444-555555555555", "first"]);
  assert.deepEqual(second.args, ["--resume", "11111111-2222-3333-4444-555555555555", "second"]);
  // Same session id, same argv shape: the second delivery cannot start a new session.
  assert.equal(first.args[1], second.args[1]);
  assert.equal(first.useCommandScript, false);
});

test("an unbound route needs no resume argv and still carries the message exactly once", () => {
  const invocation = buildQoderInvocation({
    cliPath: "C:\\cli\\qodercli.exe",
    workspace: "C:\\repo",
    sessionId: "",
    resumeArgs: [],
    promptArgs: ["{prompt}"],
    prompt: "hello"
  });
  assert.deepEqual(invocation.args, ["hello"]);
});

test("a prompt template without the placeholder still appends the message once", () => {
  const invocation = buildQoderInvocation({
    cliPath: "C:\\cli\\qodercli.exe",
    workspace: "C:\\repo",
    sessionId: "",
    resumeArgs: [],
    promptArgs: ["--print"],
    prompt: "hello"
  });
  assert.deepEqual(invocation.args, ["--print", "hello"]);
});

test("cwd and prompt placeholders expand without shell interpretation", () => {
  const invocation = buildQoderInvocation({
    cliPath: "C:\\cli\\qodercli.exe",
    workspace: "C:\\repo with space",
    sessionId: "abc",
    resumeArgs: ["--resume", "{sessionId}", "--cwd", "{cwd}"],
    promptArgs: ["--print", "{prompt}"],
    prompt: "say \"hi\" & exit /b 1"
  });
  assert.deepEqual(invocation.args, ["--resume", "abc", "--cwd", "C:\\repo with space", "--print", "say \"hi\" & exit /b 1"]);
});

test("Windows command scripts are marked for the fixed-pickup codec", () => {
  assert.equal(buildQoderInvocation({
    cliPath: "C:\\Users\\Fixture\\.qoder\\entry\\qoder.cmd",
    workspace: "C:\\repo",
    sessionId: "",
    resumeArgs: [],
    promptArgs: ["{prompt}"],
    prompt: "hello"
  }).useCommandScript, true);
  assert.equal(buildQoderInvocation({
    cliPath: "C:\\cli\\qodercli.exe",
    workspace: "C:\\repo",
    sessionId: "",
    resumeArgs: [],
    promptArgs: ["{prompt}"],
    prompt: "hello",
    platform: "linux"
  }).useCommandScript, false);
});

test("a missing workspace is reported before anything is spawned", () => {
  assert.throws(() => buildQoderInvocation({
    cliPath: "C:\\cli\\qodercli.exe",
    workspace: "   ",
    sessionId: "",
    resumeArgs: [],
    promptArgs: ["{prompt}"],
    prompt: "hello"
  }), (error: unknown) => {
    assert.equal((error as { code: string }).code, "QODER_WORKSPACE_MISSING");
    return true;
  });
});

test("delivery target resolution names the distribution that is missing a CLI", () => {
  assert.throws(() => resolveQoderDeliveryTarget({
    probes: [probeFixture({ cli: undefined })],
    selection: "auto",
    workspace: "C:\\repo",
    sessionId: "abc",
    sessionName: "repo · abc"
  }), (error: unknown) => {
    const failure = error as { code: string; message: string; repair: string };
    assert.equal(failure.code, "QODER_CLI_MISSING");
    assert.ok(failure.message.includes("qodercli"));
    // The repair must point at the CLI, never at the IDE's internal worker.
    assert.ok(failure.repair.includes("qoder.com"));
    return true;
  });
});

test("delivery target uses the signed-in distribution with a CLI", () => {
  const global = probeFixture({ cli: { path: "C:\\cli\\qodercli.exe", source: "home" } });
  const cn = probeFixture({
    variant: "cn",
    label: "Qoder 国内版",
    home: "C:\\Users\\Fixture\\.qoder-cn",
    product: "qodercn",
    documentationUrl: "https://qoder.cn",
    cli: { path: "C:\\cn\\qoderclicn.exe", source: "home" }
  });
  const target = resolveQoderDeliveryTarget({
    probes: [global, cn],
    selection: "auto",
    workspace: " C:\\repo ",
    sessionId: "abc",
    sessionName: "repo · abc"
  });
  assert.equal(target.variant, "global");
  assert.equal(target.cliPath, "C:\\cli\\qodercli.exe");
  assert.equal(target.workspace, "C:\\repo");

  // An explicit distribution is honoured even when the other one is also signed in.
  const cnTarget = resolveQoderDeliveryTarget({
    probes: [global, cn],
    selection: "cn",
    workspace: "C:\\repo",
    sessionId: "",
    sessionName: ""
  });
  assert.equal(cnTarget.variant, "cn");
  assert.equal(cnTarget.cliPath, "C:\\cn\\qoderclicn.exe");
  assert.equal(cnTarget.home, "C:\\Users\\Fixture\\.qoder-cn");
});

test("a signed-out distribution refuses delivery with an actionable code", () => {
  assert.throws(() => resolveQoderDeliveryTarget({
    probes: [probeFixture({ loggedIn: false, cli: { path: "C:\\cli\\qodercli.exe", source: "home" } })],
    selection: "auto",
    workspace: "C:\\repo",
    sessionId: "",
    sessionName: ""
  }), (error: unknown) => {
    assert.equal((error as { code: string }).code, "QODER_CLI_NOT_SIGNED_IN");
    assert.ok((error as { repair: string }).repair.includes("登录"));
    return true;
  });
});

test("a missing workspace directory is reported before the CLI starts", () => {
  assert.throws(() => resolveQoderDeliveryTarget({
    probes: [probeFixture({ cli: { path: "C:\\cli\\qodercli.exe", source: "home" } })],
    selection: "auto",
    workspace: "\\\\Offline\\share\\repo",
    sessionId: "",
    sessionName: "",
    directoryExists: () => false
  }), (error: unknown) => {
    const failure = error as { code: string; message: string; repair: string };
    assert.equal(failure.code, "QODER_WORKSPACE_MISSING");
    assert.ok(failure.message.includes("\\\\Offline\\share\\repo"));
    assert.ok(failure.repair.includes("本机存在"));
    return true;
  });
});

test("no Qoder data directory at all is reported as missing home", () => {
  assert.throws(() => resolveQoderDeliveryTarget({
    probes: [],
    selection: "auto",
    workspace: "C:\\repo",
    sessionId: "",
    sessionName: ""
  }), (error: unknown) => {
    assert.equal((error as { code: string }).code, "QODER_HOME_MISSING");
    return true;
  });
});

test("variant selection normalizes unknown values to auto", () => {
  assert.equal(qoderVariantSelection(undefined), "auto");
  assert.equal(qoderVariantSelection(""), "auto");
  assert.equal(qoderVariantSelection(" CN "), "cn");
  assert.equal(qoderVariantSelection("global"), "global");
  assert.equal(qoderVariantSelection("other"), "auto");
});

test("output previews are bounded", () => {
  assert.equal(truncate("abcdef", 4), "abcd...");
  assert.equal(truncate("ab", 4), "ab");
});

test("a timed-out delivery reports the timeout code, not a success", async () => {
  const child = new ChildProcess();
  let stopCalled = false;
  let notifyStop!: () => void;
  const stopping = new Promise<void>(resolve => { notifyStop = resolve; });
  const result = waitForQoderProcess(child, 5, async () => {
    stopCalled = true;
    notifyStop();
  });
  const rejected = assert.rejects(result, (error: unknown) => {
    assert.equal((error as { code: string }).code, "QODER_TIMEOUT");
    return true;
  });
  // The close event only settles after the process-tree termination has been confirmed.
  await stopping;
  child.emit("exit", null, "SIGTERM");
  child.emit("close", null, "SIGTERM");
  await rejected;
  assert.equal(stopCalled, true);
});

test("a non-zero exit keeps the original stderr text", async () => {
  const child = new ChildProcess();
  const stderr = new PassThrough();
  child.stderr = stderr;
  const result = waitForQoderProcess(child, 10_000);
  stderr.write("Error: not logged in");
  child.emit("close", 1, null);
  await assert.rejects(result, (error: unknown) => {
    const failure = error as { code: string; message: string };
    assert.equal(failure.code, "QODER_EXIT_ERROR");
    assert.ok(failure.message.includes("Error: not logged in"));
    return true;
  });
});

test("a launch failure is attributed to the executable, not to the message", async () => {
  const child = new ChildProcess();
  const result = waitForQoderProcess(child, 10_000);
  child.emit("error", new Error("ENOENT"));
  child.emit("close", null, null);
  await assert.rejects(result, (error: unknown) => {
    const failure = error as { code: string; repair: string };
    assert.equal(failure.code, "QODER_SPAWN_FAILED");
    assert.ok(failure.repair.includes("qoderCliBin"));
    return true;
  });
});

test("a signal termination is not reported as success", async () => {
  const child = new ChildProcess();
  const result = waitForQoderProcess(child, 10_000);
  child.emit("close", null, "SIGKILL");
  await assert.rejects(result, (error: unknown) => {
    assert.equal((error as { code: string }).code, "QODER_EXIT_ERROR");
    return true;
  });
});

test("the prompt handoff file is written once with the exact message", () => {
  const writes: Array<{ filePath: string; content: string }> = [];
  writeQoderPromptFile("C:\\data\\qoder-prompts\\1-abc.txt", "hello 世界", (filePath, content) => {
    writes.push({ filePath, content });
  });
  assert.deepEqual(writes, [{ filePath: "C:\\data\\qoder-prompts\\1-abc.txt", content: "hello 世界" }]);
});

test("an unwritable prompt file fails before the CLI could start", () => {
  assert.throws(() => writeQoderPromptFile("C:\\data\\qoder-prompts\\1-abc.txt", "hello", () => {
    throw new Error("EACCES: permission denied");
  }), (error: unknown) => {
    const failureError = error as { code: string; message: string; repair: string };
    assert.equal(failureError.code, "QODER_PROMPT_UNWRITABLE");
    assert.ok(failureError.message.includes("EACCES"));
    assert.ok(failureError.repair.includes("写权限"));
    return true;
  });
});

test("a receipt ledger failure never rewrites a completed delivery", () => {
  // The receipt owner creates its parent directory, so keep that inside the OS temp root.
  const receiptPath = path.join(os.tmpdir(), "rabiroute-qoder-receipts", `receipt-${process.pid}.jsonl`);
  const written: string[] = [];
  appendQoderOutput(receiptPath, { id: "1" }, (filePath, content) => {
    written.push(`${filePath}:${content.trim()}`);
    throw new Error("EPERM: ledger is read-only");
  });
  // The append was attempted exactly once and the failure stayed local.
  assert.equal(written.length, 1);
  assert.ok(written[0]?.startsWith(`${receiptPath}:{`));
  assert.equal(fs.existsSync(receiptPath), false);
});
