import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRooCodeCreatePlan,
  buildRooCodeResumePlan,
  parseRooCodeExtraArgs,
  rooCodeBinary,
  rooCodeWorkspace,
  summarizeRooCodeOutput
} from "./rooCodeCli.js";

const UUID_A = "018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d87";

function flagValue(args: readonly string[], name: string): string {
  const index = args.indexOf(name);
  return index === -1 ? "" : args[index + 1] ?? "";
}

test("创建计划的 argv 不含消息正文：正文只通过 --prompt-file 传递", () => {
  const plan = buildRooCodeCreatePlan("C:\\data\\prompt.txt", UUID_A, {
    ROO_CWD: "C:\\work\\repo",
    ROO_PROVIDER: "openrouter"
  }, "linux");
  assert.equal(plan.transport, "print");
  assert.equal(plan.sessionId, UUID_A);
  assert.deepEqual(plan.stdinLines, []);
  assert.equal(flagValue(plan.args, "--output-format"), "json");
  assert.equal(flagValue(plan.args, "--prompt-file"), "C:\\data\\prompt.txt");
  assert.equal(flagValue(plan.args, "--create-with-session-id"), UUID_A);
  assert.equal(flagValue(plan.args, "-w"), "C:\\work\\repo");
  assert.equal(flagValue(plan.args, "--provider"), "openrouter");
  assert.equal(plan.args.includes("--print"), true);
  // 消息正文本体（19 个字符的路径）不得以明文出现在 argv 里。
  assert.equal(plan.args.filter(item => item.includes("C:\\data\\prompt.txt")).length, 1);
});

test("续接计划用 stdin-stream，消息作为 NDJSON message 命令发送，不发 shutdown", () => {
  const plan = buildRooCodeResumePlan("修复登录 bug", UUID_A, "rabi-1", {
    ROO_CWD: "/work/repo",
    ROO_PROVIDER: "anthropic"
  }, "linux");
  assert.equal(plan.transport, "stdin-stream");
  assert.equal(flagValue(plan.args, "--output-format"), "stream-json");
  assert.equal(flagValue(plan.args, "--session-id"), UUID_A);
  assert.equal(plan.args.includes("--stdin-prompt-stream"), true);
  assert.equal(plan.args.includes("--print"), true);
  // 续接模式下 CLI 明确禁止位置 prompt 与 --prompt-file。
  assert.equal(plan.args.includes("--prompt-file"), false);
  assert.equal(plan.args.includes("修复登录 bug"), false);
  assert.equal(plan.stdinLines.length, 1);
  assert.deepEqual(JSON.parse(plan.stdinLines[0]), { command: "message", requestId: "rabi-1", prompt: "修复登录 bug" });
  // shutdown 会取消正在运行的任务，不能发。
  assert.equal(plan.stdinLines.some(line => line.includes("shutdown")), false);
});

test("--model / --mode / --require-approval 只在显式配置时出现", () => {
  const bare = buildRooCodeCreatePlan("/tmp/p.txt", UUID_A, { ROO_CWD: "/w" }, "linux");
  assert.equal(bare.args.includes("--model"), false);
  assert.equal(bare.args.includes("--mode"), false);
  assert.equal(bare.args.includes("--require-approval"), false);

  const configured = buildRooCodeCreatePlan("/tmp/p.txt", UUID_A, {
    ROO_CWD: "/w",
    ROO_MODEL: "anthropic/claude-opus-4.6",
    ROO_MODE: "architect",
    ROO_REQUIRE_APPROVAL: "true"
  }, "linux");
  assert.equal(flagValue(configured.args, "--model"), "anthropic/claude-opus-4.6");
  assert.equal(flagValue(configured.args, "--mode"), "architect");
  assert.equal(configured.args.includes("--require-approval"), true);
});

test("额外参数必须是 JSON 字符串数组，原样追加在末尾", () => {
  assert.deepEqual(parseRooCodeExtraArgs(undefined), []);
  assert.deepEqual(parseRooCodeExtraArgs("  "), []);
  assert.deepEqual(parseRooCodeExtraArgs('["--ephemeral","--oneshot"]'), ["--ephemeral", "--oneshot"]);
  assert.throws(() => parseRooCodeExtraArgs('{"a":1}'), /ROO_ARGS/);
  assert.throws(() => parseRooCodeExtraArgs("[1,2]"), /ROO_ARGS/);
  assert.throws(() => parseRooCodeExtraArgs("nope"), /ROO_ARGS/);

  const plan = buildRooCodeCreatePlan("/tmp/p.txt", UUID_A, { ROO_CWD: "/w", ROO_ARGS: '["--ephemeral"]' }, "linux");
  assert.equal(plan.args[plan.args.length - 1], "--ephemeral");
});

test("二进制与工作目录：Route 值优先，留空时回落到 roo 与 Route 默认目录", () => {
  assert.equal(rooCodeBinary({ ROO_BIN: "/opt/roo" }), "/opt/roo");
  assert.equal(rooCodeBinary({}), "roo");
  assert.equal(rooCodeWorkspace({ ROO_CWD: "/w" }), "/w");
  assert.notEqual(rooCodeWorkspace({}), "");
});

test("Windows 上的 .cmd 包装走 cmd shim，其它平台不启用", () => {
  const shim = buildRooCodeCreatePlan("C:\\p.txt", UUID_A, { ROO_BIN: "C:\\npm\\roo.cmd" }, "win32");
  assert.equal(shim.usesCommandShim, true);
  const native = buildRooCodeCreatePlan("/tmp/p.txt", UUID_A, { ROO_BIN: "C:\\roo\\bin\\roo.exe" }, "win32");
  assert.equal(native.usesCommandShim, false);
});

test("json 模式解析单个 result 对象", () => {
  const summary = summarizeRooCodeOutput(JSON.stringify({ type: "result", success: true, content: "完成", cost: { totalCost: 0.01 } }));
  assert.equal(summary.resultSuccess, true);
  assert.equal(summary.lastText, "完成");
  assert.deepEqual(summary.errorMessages, []);
  assert.equal(summary.lines, 1);
});

test("result.success=false 与内嵌 error 事件都被判为失败", () => {
  const failed = summarizeRooCodeOutput(JSON.stringify({ type: "result", success: false, content: "任务失败" }));
  assert.equal(failed.resultSuccess, false);
  assert.ok(failed.errorMessages.length > 0);

  const nested = summarizeRooCodeOutput(JSON.stringify({ type: "result", success: true, content: "ok", events: [{ type: "error", content: "provider 401" }] }));
  assert.ok(nested.errorMessages.some(item => item.includes("401")));
});

test("stream-json 控制事件的失败码被判为失败（即使退出码是 0）", () => {
  const stdout = [
    JSON.stringify({ type: "control", subtype: "ack", command: "message", code: "accepted", requestId: "rabi-1" }),
    JSON.stringify({ type: "control", subtype: "error", command: "message", code: "no_active_task", content: "no active task; send a start command first" })
  ].join("\n");
  const summary = summarizeRooCodeOutput(stdout);
  assert.equal(summary.lines, 2);
  assert.equal(summary.controlCodes.includes("no_active_task"), true);
  assert.ok(summary.errorMessages.length > 0);

  const done = summarizeRooCodeOutput(JSON.stringify({ type: "control", subtype: "done", command: "start", code: "task_failed" }));
  assert.ok(done.errorMessages.length > 0);
});

test("正常的 control done 与非 JSON 行不制造失败", () => {
  const summary = summarizeRooCodeOutput(
    [JSON.stringify({ type: "control", subtype: "done", command: "start", code: "task_completed", success: true })].join("\n")
  );
  assert.deepEqual(summary.errorMessages, []);
  assert.equal(summarizeRooCodeOutput("not json").errorMessages.length, 0);
  assert.equal(summarizeRooCodeOutput("").events, 0);
});
