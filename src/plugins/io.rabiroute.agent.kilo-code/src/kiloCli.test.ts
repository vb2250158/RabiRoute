import assert from "node:assert/strict";
import test from "node:test";
import {
  buildKiloRunPlan,
  classifyKiloFailure,
  kiloAutoApprove,
  kiloBinary,
  kiloTimeoutMs,
  notifyKilo,
  parseKiloExtraArgs,
  parseKiloRunEvents
} from "./kiloCli.js";

const baseEnv = { KILO_CWD: "G:\\work\\app" };

test("计划：基础运行计划把消息留给 stdin，只把配置放进 argv", () => {
  const plan = buildKiloRunPlan(baseEnv, "win32", { cwd: "G:\\work\\app" });
  assert.deepEqual(plan.args, ["run", "--format", "json", "--auto"]);
  assert.equal(plan.promptMode, "stdin");
  assert.equal(plan.cwd, "G:\\work\\app");
  assert.equal(plan.sessionId, "");
  assert.equal(plan.autoApprove, true);
  assert.equal(plan.usesCommandShim, false);
});

test("计划：保存的会话 ID 用 --session 续接", () => {
  const plan = buildKiloRunPlan(baseEnv, "win32", { sessionId: "ses_abc123", cwd: "G:\\work\\app" });
  assert.deepEqual(plan.args, ["run", "--format", "json", "--session", "ses_abc123", "--auto"]);
  assert.equal(plan.sessionId, "ses_abc123");
});

test("计划：--title 只用于新建会话，续接时不传", () => {
  const creating = buildKiloRunPlan(baseEnv, "win32", { title: "日报", cwd: "G:\\work\\app" });
  assert.deepEqual(creating.args, ["run", "--format", "json", "--title", "日报", "--auto"]);
  const resuming = buildKiloRunPlan(baseEnv, "win32", { sessionId: "ses_1", title: "日报", cwd: "G:\\work\\app" });
  assert.equal(resuming.args.includes("--title"), false);
});

test("计划：模型、agent 与额外参数按 Route 值追加，不自行放宽权限", () => {
  const plan = buildKiloRunPlan(
    { ...baseEnv, KILO_MODEL: "anthropic/claude-sonnet-4-6", KILO_AGENT: "Plan", KILO_ARGS: '["--pure"]' },
    "win32",
    { cwd: "G:\\work\\app" }
  );
  assert.deepEqual(plan.args, [
    "run", "--format", "json",
    "--model", "anthropic/claude-sonnet-4-6",
    "--agent", "Plan",
    "--auto",
    "--pure"
  ]);
});

test("计划：关闭自动批准后不再传 --auto，行为与能力声明一致", () => {
  assert.equal(kiloAutoApprove({}), true);
  assert.equal(kiloAutoApprove({ KILO_AUTO_APPROVE: "false" }), false);
  assert.equal(kiloAutoApprove({ KILO_AUTO_APPROVE: "0" }), false);
  assert.equal(kiloAutoApprove({ KILO_AUTO_APPROVE: "on" }), true);
  const plan = buildKiloRunPlan({ ...baseEnv, KILO_AUTO_APPROVE: "false" }, "win32", { cwd: "G:\\work\\app" });
  assert.deepEqual(plan.args, ["run", "--format", "json"]);
  assert.equal(plan.autoApprove, false);
});

test("计划：Windows 上的 .cmd 包装脚本要经 cmd.exe 转发", () => {
  const plan = buildKiloRunPlan({ ...baseEnv, KILO_BIN: "C:\\Users\\t\\AppData\\Roaming\\npm\\kilo.cmd" }, "win32", { cwd: "G:\\work\\app" });
  assert.equal(plan.usesCommandShim, true);
  assert.equal(plan.bin, "C:\\Users\\t\\AppData\\Roaming\\npm\\kilo.cmd");
  const native = buildKiloRunPlan({ ...baseEnv, KILO_BIN: "C:\\tools\\kilo.exe" }, "win32", { cwd: "G:\\work\\app" });
  assert.equal(native.usesCommandShim, false);
});

test("二进制解析与超时：Route 值优先，默认二进制是 kilo", () => {
  assert.equal(kiloBinary({}), "kilo");
  assert.equal(kiloBinary({ KILO_BIN: "C:\\tools\\kilo.exe" }), "C:\\tools\\kilo.exe");
  assert.ok(kiloTimeoutMs({}) >= 60_000);
  assert.equal(kiloTimeoutMs({ KILO_TIMEOUT_MS: "120000" }), 120_000);
});

test("额外参数必须是 JSON 字符串数组，否则直接报错而不是静默忽略", () => {
  assert.deepEqual(parseKiloExtraArgs(""), []);
  assert.deepEqual(parseKiloExtraArgs(undefined), []);
  assert.deepEqual(parseKiloExtraArgs('["--pure","--log-level","WARN"]'), ["--pure", "--log-level", "WARN"]);
  assert.throws(() => parseKiloExtraArgs("--pure"), /JSON 字符串数组/);
  assert.throws(() => parseKiloExtraArgs('{"a":1}'), /JSON 字符串数组/);
  assert.throws(() => parseKiloExtraArgs('["--pure",3]'), /JSON 字符串数组/);
});

test("NDJSON 解析：取 sessionID、正文、成本、错误，坏行只计数", () => {
  const stdout = [
    JSON.stringify({ type: "step_start", timestamp: 1, sessionID: "ses_9", part: { type: "step-start" } }),
    JSON.stringify({ type: "text", timestamp: 2, sessionID: "ses_9", part: { type: "text", text: "第一段" } }),
    "not-json",
    JSON.stringify({ type: "text", timestamp: 3, sessionID: "ses_9", part: { type: "text", text: "第二段" } }),
    JSON.stringify({ type: "step_finish", timestamp: 4, sessionID: "ses_9", part: { type: "step-finish", cost: 0.0125 } })
  ].join("\n");
  const parsed = parseKiloRunEvents(stdout);
  assert.equal(parsed.sessionId, "ses_9");
  assert.deepEqual(parsed.texts, ["第一段", "第二段"]);
  assert.equal(parsed.cost, 0.0125);
  assert.equal(parsed.unparsedLines, 1);
  assert.equal(parsed.eventCount, 4);
  assert.equal(parsed.eventTypes.step_start, 1);
  assert.deepEqual(parsed.errors, []);
});

test("NDJSON 解析：错误事件保留 CLI 原文，未知结构不猜成成功", () => {
  const stdout = JSON.stringify({
    type: "error",
    timestamp: 1,
    sessionID: "ses_1",
    error: { name: "ProviderAuthError", data: { message: "invalid api key" } }
  });
  const parsed = parseKiloRunEvents(stdout);
  assert.deepEqual(parsed.errors, ["invalid api key"]);
  assert.deepEqual(parseKiloRunEvents("").errors, []);
});

test("失败分类：每条都指向下一个动作", () => {
  const run = (overrides: Parameters<typeof classifyKiloFailure>[0]) => classifyKiloFailure(overrides);

  assert.equal(run({ stderr: "", stdout: "", exitCode: null, timedOut: true }).code, "timeout");

  const missingSession = run({ stderr: "Session not found", stdout: "", exitCode: 1 });
  assert.equal(missingSession.code, "session-not-found");
  assert.match(missingSession.message, /找不到该会话/);

  const badDir = run({ stderr: "Failed to change directory to G:\\nope", stdout: "", exitCode: 1 });
  assert.equal(badDir.code, "workspace-missing");

  const permission = run({ stderr: "run ended with an auto-rejected permission; pass --auto for autonomous use", stdout: "", exitCode: 1 });
  assert.equal(permission.code, "permission-required");
  assert.match(permission.message, /--auto/);

  const empty = run({ stderr: "", stdout: JSON.stringify({ type: "error", error: "run ended without an assistant message" }), exitCode: 1 });
  assert.equal(empty.code, "no-output");

  const missingBin = run({ stderr: "", stdout: "", exitCode: null });
  assert.equal(missingBin.code, "cli-error", "无输出但没有明确症状时保持通用错误");

  const auth = run({ stderr: "401 Unauthorized: invalid api key", stdout: "", exitCode: 1 });
  assert.equal(auth.code, "auth-required");
  assert.match(auth.message, /kilo auth login/);

  const generic = run({ stderr: "something exploded", stdout: "", exitCode: 2 });
  assert.equal(generic.code, "cli-error");
  assert.match(generic.message, /something exploded/);
});

// The delivery entry checks its inputs before it ever writes a prompt file or spawns
// a child, so these three paths are exercised without touching the disk.
test("投递入口：空消息、未选目录、目录不存在都在启动子进程前可行动失败", async t => {
  await assert.rejects(() => notifyKilo("   "), (error: any) => {
    assert.equal(error.code, "cli-error");
    assert.match(error.message, /投递内容为空/);
    return true;
  });

  const previousCwd = process.env.KILO_CWD;
  t.after(() => {
    if (previousCwd === undefined) delete process.env.KILO_CWD;
    else process.env.KILO_CWD = previousCwd;
  });

  delete process.env.KILO_CWD;
  await assert.rejects(() => notifyKilo("hello"), (error: any) => {
    assert.equal(error.code, "workspace-missing");
    assert.match(error.message, /还没有选择 Kilo Code 的工作目录/);
    return true;
  });

  process.env.KILO_CWD = "Z:\\definitely-not-here-kilo-test";
  await assert.rejects(() => notifyKilo("hello"), (error: any) => {
    assert.equal(error.code, "workspace-missing");
    assert.match(error.message, /工作目录不存在/);
    return true;
  });
});
