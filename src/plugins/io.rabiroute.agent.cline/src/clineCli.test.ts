import assert from "node:assert/strict";
import test from "node:test";
import { buildClineExecPlan, parseClineExtraArgs, summarizeClineJsonl } from "./clineCli.js";

const env = { CLINE_CWD: "C:\\work\\repo-a" };
const longPrompt = "x".repeat(24_001);

test("默认投递形状：--json + --cwd，提示词作为唯一位置参数", () => {
  const plan = buildClineExecPlan("RabiRoute adapter smoke test.", env, "win32");
  assert.equal(plan.bin, "cline");
  assert.deepEqual(plan.args, ["--json", "--cwd", "C:\\work\\repo-a", "--verbose", "RabiRoute adapter smoke test."]);
  assert.equal(plan.promptMode, "argv");
  assert.equal(plan.usesCommandShim, false);
  assert.equal(plan.sessionId, "");
});

test("保存了会话 ID 时追加 --id，且 ID 在提示词之前", () => {
  const plan = buildClineExecPlan("继续这个任务", env, "win32", "sess-42");
  assert.deepEqual(plan.args, ["--json", "--cwd", "C:\\work\\repo-a", "--id", "sess-42", "继续这个任务"]);
  assert.equal(plan.sessionId, "sess-42");
});

test("模型与额外参数按顺序加入，提示词始终最后", () => {
  const plan = buildClineExecPlan("hi", { ...env, CLINE_MODEL: "anthropic/claude-sonnet-4-6", CLINE_ARGS: '["--auto-approve","false"]' }, "win32");
  assert.deepEqual(plan.args, [
    "--json",
    "--cwd",
    "C:\\work\\repo-a",
    "--model",
    "anthropic/claude-sonnet-4-6",
    "--verbose",
    "--auto-approve",
    "false",
    "hi"
  ]);
});

test("超长消息改走 stdin：提示词不进入 argv，避免 Windows 命令行上限", () => {
  const plan = buildClineExecPlan(longPrompt, env, "win32");
  assert.equal(plan.promptMode, "stdin");
  assert.deepEqual(plan.args, ["--json", "--cwd", "C:\\work\\repo-a", "--verbose"]);
  assert.ok(!plan.args.join(" ").includes("x".repeat(100)));
});

test("Windows 上 .cmd 包装脚本被识别为需要 cmd 转发", () => {
  const plan = buildClineExecPlan("hi", { ...env, CLINE_BIN: "C:\\Users\\tester\\AppData\\Roaming\\npm\\cline.cmd" }, "win32");
  assert.equal(plan.usesCommandShim, true);
  const posix = buildClineExecPlan("hi", { ...env, CLINE_BIN: "/usr/local/bin/cline" }, "linux");
  assert.equal(posix.usesCommandShim, false);
});

test("额外参数必须是字符串数组，坏配置给出可行动错误", () => {
  assert.deepEqual(parseClineExtraArgs(undefined), []);
  assert.deepEqual(parseClineExtraArgs('["--plan"]'), ["--plan"]);
  assert.throws(() => parseClineExtraArgs("{not json}"), /CLINE_ARGS must be a JSON array of strings/);
  assert.throws(() => parseClineExtraArgs('{"a":1}'), /CLINE_ARGS must be a JSON array of strings/);
  assert.throws(() => buildClineExecPlan("hi", { ...env, CLINE_ARGS: "[1]" }, "win32"), /CLINE_ARGS/);
});

test("NDJSON 摘要统计事件、错误与最后一段文本", () => {
  const stdout = [
    JSON.stringify({ type: "message", text: "RabiRoute injection OK" }),
    JSON.stringify({ type: "tool", text: "running" }),
    JSON.stringify({ type: "agent_event", error: "auth required" }),
    "not-json"
  ].join("\n");
  const summary = summarizeClineJsonl(stdout);
  assert.equal(summary.events, 3);
  assert.equal(summary.lines, 4);
  assert.deepEqual(summary.errorMessages, ["auth required"]);
  assert.equal(summary.lastText, "running");
});

test("空输出不会被当成错误", () => {
  const summary = summarizeClineJsonl("");
  assert.equal(summary.events, 0);
  assert.deepEqual(summary.errorMessages, []);
  assert.equal(summary.lastText, "");
});

test("只从当前 CLI 的 run_start 取会话 ID，不认领 Hook 或其他任务 ID", () => {
  const summary = summarizeClineJsonl([
    { type: "hook_event", taskId: "same-workspace-other-task" },
    { type: "run_start", sessionId: "explicit-native-session" },
    { type: "run_start", sessionId: "explicit-native-session" },
    { type: "run_result", text: "done" }
  ].map(record => JSON.stringify(record)).join("\n"));
  assert.deepEqual(summary.sessionIds, ["explicit-native-session"]);
  assert.deepEqual(summarizeClineJsonl('{"type":"run_result","text":"done"}').sessionIds, []);
});
