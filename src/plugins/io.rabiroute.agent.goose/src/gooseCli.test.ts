import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GooseCliError, deliverGoose, type GooseCliState } from "./gooseCli.js";
import type { GooseProcessOutcome } from "./gooseDiscovery.js";

type RunCall = { command: string; args: string[]; cwd?: string; stdin?: string; env?: NodeJS.ProcessEnv };

function outcome(overrides: Partial<GooseProcessOutcome> = {}): GooseProcessOutcome {
  return { stdout: "", stderr: "", code: 0, signal: null, timedOut: false, ...overrides };
}

function successOutput(text: string, status = "completed"): string {
  return JSON.stringify({
    messages: [
      { role: "user", content: [{ type: "text", text: "prompt" }] },
      { role: "assistant", content: [{ type: "text", text }] }
    ],
    metadata: { status, total_tokens: 12, cost_usd: 0.0004 }
  });
}

function harness(input: Readonly<{
  outcome?: (call: RunCall) => GooseProcessOutcome;
  workspace?: "found" | "missing" | "unavailable";
  createdId?: string;
}> = {}) {
  const calls: RunCall[] = [];
  const reports: GooseCliState[] = [];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-goose-state-"));
  const workspacePath = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-goose-work-"));
  const stateFile = path.join(directory, "goose-agent-state.json");
  const promptDir = path.join(directory, "prompts");
  const runner = async (call: RunCall) => {
    calls.push(call);
    return (input.outcome ?? (() => outcome({ stdout: successOutput("RabiRoute injection OK") })))(call);
  };
  const lookupWorkspace = () => input.workspace === "missing"
    ? { state: "missing" as const }
    : input.workspace === "unavailable"
      ? { state: "unavailable" as const, message: "no db" }
      : { state: "found" as const, workingDir: workspacePath };
  const cleanup = () => {
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(workspacePath, { recursive: true, force: true });
  };
  return { calls, reports, directory, workspacePath, stateFile, promptDir, runner, lookupWorkspace, cleanup, input };
}

const previousPromptDir = process.env.RABIROUTE_GOOSE_PROMPT_DIR;

test.beforeEach(() => {
  delete process.env.RABIROUTE_GOOSE_PROMPT_DIR;
});

test.after(() => {
  if (previousPromptDir === undefined) delete process.env.RABIROUTE_GOOSE_PROMPT_DIR;
  else process.env.RABIROUTE_GOOSE_PROMPT_DIR = previousPromptDir;
});

test("续接投递：--resume --session-id、stdin 携带原文、写回执状态", async () => {
  const harnessed = harness();
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    const receipt = await deliverGoose({
      message: "RabiRoute adapter smoke test.",
      sessionId: "20251201_1",
      sessionName: "my-project",
      bin: "C:\\tools\\goose.exe",
      stateFile: harnessed.stateFile,
      lookupWorkspace: harnessed.lookupWorkspace
    }, { runner: harnessed.runner, report: state => harnessed.reports.push(state) });
    assert.equal(receipt.mode, "resume");
    assert.equal(receipt.sessionId, "20251201_1");
    assert.equal(receipt.directory, harnessed.workspacePath);
    assert.equal(receipt.replyPreview, "RabiRoute injection OK");
    assert.equal(receipt.status, "completed");
    assert.equal(harnessed.calls.length, 1);
    assert.deepEqual(harnessed.calls[0]!.args.slice(0, 5), ["run", "--resume", "--session-id", "20251201_1", "-i"]);
    assert.equal(harnessed.calls[0]!.stdin, "RabiRoute adapter smoke test.");
    assert.equal(harnessed.calls[0]!.cwd, harnessed.workspacePath);
    const persisted = JSON.parse(fs.readFileSync(harnessed.stateFile, "utf8"));
    assert.equal(persisted.notificationCount, 1);
    assert.equal(persisted.bound, true);
    assert.equal(persisted.monitorThreadId, "20251201_1");
    assert.equal(persisted.lastReplyPreview, "RabiRoute injection OK");
    assert.equal(fs.existsSync(persisted.lastPromptPath), true);
  } finally {
    harnessed.cleanup();
  }
});

test("同一会话连续两次投递：仍是同一条 resume 路径，计数递增", async () => {
  const harnessed = harness();
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    const first = await deliverGoose({
      message: "first",
      sessionId: "20251201_1",
      stateFile: harnessed.stateFile,
      lookupWorkspace: harnessed.lookupWorkspace
    }, { runner: harnessed.runner, report: () => {} });
    const second = await deliverGoose({
      message: "second",
      sessionId: "20251201_1",
      stateFile: harnessed.stateFile,
      lookupWorkspace: harnessed.lookupWorkspace
    }, { runner: harnessed.runner, report: () => {} });
    assert.equal(first.sessionId, second.sessionId);
    assert.equal(harnessed.calls.length, 2);
    assert.equal(harnessed.calls.every(call => call.args.includes("--resume") && call.args.includes("--session-id")), true);
    assert.equal(harnessed.calls.some(call => call.args.includes("-n")), false);
    const persisted = JSON.parse(fs.readFileSync(harnessed.stateFile, "utf8"));
    assert.equal(persisted.notificationCount, 2);
  } finally {
    harnessed.cleanup();
  }
});

test("新建会话：走 -n，并用 goose 自己写回的 ID 绑定", async () => {
  const harnessed = harness({ createdId: "20251209_7" });
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    const receipt = await deliverGoose({
      message: "hello",
      sessionName: "Rabi Session",
      stateFile: harnessed.stateFile,
      directory: harnessed.workspacePath,
      lookupCreatedSessionId: async (name, directory) => {
        assert.equal(name, harnessed.calls[0]?.args[2]);
        assert.equal(directory, harnessed.workspacePath);
        return harnessed.input.createdId ?? "";
      }
    }, { runner: harnessed.runner, report: () => {} });
    assert.equal(receipt.mode, "create");
    assert.equal(receipt.sessionId, "20251209_7");
    assert.deepEqual(harnessed.calls[0]!.args.slice(0, 2), ["run", "-n"]);
    assert.match(harnessed.calls[0]!.args[2]!, /^Rabi Session \[[a-f0-9-]{18}\]$/);
    assert.equal(harnessed.calls[0]!.args[3], "-i");
    const persisted = JSON.parse(fs.readFileSync(harnessed.stateFile, "utf8"));
    assert.equal(persisted.monitorThreadId, "20251209_7");
    assert.equal(persisted.bound, true);
  } finally {
    harnessed.cleanup();
  }
});

test("新建后缺少原生会话 ID 时保留正常退出，报告待确认", async () => {
  const harnessed = harness();
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    await assert.rejects(() => deliverGoose({
      message: "hello", directory: harnessed.workspacePath, stateFile: harnessed.stateFile,
      lookupCreatedSessionId: async () => ""
    }, { runner: harnessed.runner, report: () => {} }), { code: "AGENT_DELIVERY_UNCONFIRMED" });
    assert.equal(harnessed.calls.length, 1);
    const persisted = JSON.parse(fs.readFileSync(harnessed.stateFile, "utf8"));
    assert.equal(persisted.bound, false);
    assert.equal(persisted.notificationCount, 0);
    assert.equal(persisted.lastExitCode, 0);
    assert.equal(persisted.nativeSessionName, harnessed.calls[0]!.args[2]);
  } finally {
    harnessed.cleanup();
  }
});

test("已保存的会话不存在：明确失败并写回可行动的失败码，不尝试新建", async () => {
  const harnessed = harness({ workspace: "missing" });
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    await assert.rejects(
      deliverGoose({
        message: "hello",
        sessionId: "20251201_9",
        stateFile: harnessed.stateFile,
        lookupWorkspace: harnessed.lookupWorkspace
      }, { runner: harnessed.runner, report: () => {} }),
      (error: unknown) => error instanceof GooseCliError && error.code === "GOOSE_SESSION_NOT_FOUND"
    );
    assert.equal(harnessed.calls.length, 0);
    const persisted = JSON.parse(fs.readFileSync(harnessed.stateFile, "utf8"));
    assert.equal(persisted.lastNotificationErrorCode, "GOOSE_SESSION_NOT_FOUND");
    assert.equal(persisted.bound, false);
  } finally {
    harnessed.cleanup();
  }
});

test("超时：抛 GOOSE_TIMEOUT 并记录错误", async () => {
  const harnessed = harness({ outcome: () => outcome({ timedOut: true, code: null }) });
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    await assert.rejects(
      deliverGoose({
        message: "hello",
        sessionId: "20251201_1",
        stateFile: harnessed.stateFile,
        lookupWorkspace: harnessed.lookupWorkspace
      }, { runner: harnessed.runner, report: () => {} }),
      (error: unknown) => error instanceof GooseCliError && error.code === "GOOSE_TIMEOUT"
    );
    const persisted = JSON.parse(fs.readFileSync(harnessed.stateFile, "utf8"));
    assert.equal(persisted.lastNotificationErrorCode, "GOOSE_TIMEOUT");
  } finally {
    harnessed.cleanup();
  }
});

test("CLI 报会话不存在：分类为 GOOSE_SESSION_NOT_FOUND 并保留 stderr 预览", async () => {
  const harnessed = harness({
    outcome: () => outcome({ code: 1, stderr: "Error: No session found with name '20251201_1'" })
  });
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    await assert.rejects(
      deliverGoose({
        message: "hello",
        sessionId: "20251201_1",
        stateFile: harnessed.stateFile,
        lookupWorkspace: harnessed.lookupWorkspace
      }, { runner: harnessed.runner, report: () => {} }),
      (error: unknown) => error instanceof GooseCliError && error.code === "GOOSE_SESSION_NOT_FOUND"
    );
    const persisted = JSON.parse(fs.readFileSync(harnessed.stateFile, "utf8"));
    assert.match(persisted.lastStderrPreview, /No session found/);
  } finally {
    harnessed.cleanup();
  }
});

test("工作目录不存在：拒绝投递且不启动进程", async () => {
  const harnessed = harness();
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    await assert.rejects(
      deliverGoose({
        message: "hello",
        sessionId: "20251201_1",
        directory: path.join(os.tmpdir(), "rabi-goose-missing-dir-xyz"),
        stateFile: harnessed.stateFile,
        lookupWorkspace: harnessed.lookupWorkspace
      }, { runner: harnessed.runner, report: () => {} }),
      (error: unknown) => error instanceof GooseCliError && error.code === "GOOSE_WORKDIR_MISSING"
    );
    assert.equal(harnessed.calls.length, 0);
  } finally {
    harnessed.cleanup();
  }
});

test("显式 GOOSE_MODE 只作为子进程环境变量出现，未设置时不注入", async () => {
  const harnessed = harness();
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    await deliverGoose({
      message: "hello",
      sessionId: "20251201_1",
      mode: "smart_approve",
      stateFile: harnessed.stateFile,
      lookupWorkspace: harnessed.lookupWorkspace
    }, { runner: harnessed.runner, report: () => {} });
    assert.equal(harnessed.calls[0]!.env?.GOOSE_MODE, "smart_approve");
    assert.equal(harnessed.calls[0]!.args.includes("--mode"), false);

    await deliverGoose({
      message: "hello",
      sessionId: "20251201_1",
      stateFile: harnessed.stateFile,
      lookupWorkspace: harnessed.lookupWorkspace
    }, { runner: harnessed.runner, report: () => {} });
    assert.equal(harnessed.calls[1]!.env?.GOOSE_MODE, undefined);
  } finally {
    harnessed.cleanup();
  }
});

test("provider/model 携带 shell 元字符时拒绝投递", async () => {
  const harnessed = harness();
  process.env.RABIROUTE_GOOSE_PROMPT_DIR = harnessed.promptDir;
  try {
    await assert.rejects(
      deliverGoose({
        message: "hello",
        sessionId: "20251201_1",
        model: "gpt-5 & whoami",
        stateFile: harnessed.stateFile,
        lookupWorkspace: harnessed.lookupWorkspace
      }, { runner: harnessed.runner, report: () => {} }),
      /只能包含/
    );
    assert.equal(harnessed.calls.length, 0);
  } finally {
    harnessed.cleanup();
  }
});

test("空消息不启动 goose", async () => {
  const harnessed = harness();
  try {
    await assert.rejects(
      deliverGoose({ message: "   ", sessionId: "20251201_1", stateFile: harnessed.stateFile }, { runner: harnessed.runner, report: () => {} }),
      /投递内容为空/
    );
    assert.equal(harnessed.calls.length, 0);
  } finally {
    harnessed.cleanup();
  }
});
