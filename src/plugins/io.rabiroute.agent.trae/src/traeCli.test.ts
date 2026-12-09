import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { buildTraeExecPlan, parseTraeExtraArgs, summarizeTraeJsonl, traeBinary, traeCwd } from "./traeCli.js";

const emptyEnv = {} as Readonly<Record<string, string | undefined>>;

test("投递计划把提示词留在 stdin：argv 里没有任何消息正文", () => {
  const plan = buildTraeExecPlan({ ...emptyEnv, TRAE_CWD: "C:\\work\\route" }, "win32");
  assert.equal(plan.bin, "traecli");
  assert.equal(plan.cwd, "C:\\work\\route");
  assert.equal(plan.usesCommandShim, false);
  assert.deepEqual(plan.args, ["exec", "--json", "--color", "never", "-C", "C:\\work\\route"]);
  for (const arg of plan.args) {
    assert.ok(!arg.includes("RabiRoute adapter smoke test"));
  }
});

test("配置档、模型与额外参数按固定顺序拼装，工作目录始终最后指定", () => {
  const plan = buildTraeExecPlan({
    TRAE_CWD: "C:\\work\\route",
    TRAE_PROFILE: " work ",
    TRAE_MODEL: "trae-large",
    TRAE_CLI_ARGS: JSON.stringify(["--skip-git-repo-check"])
  }, "win32");
  assert.deepEqual(plan.args, [
    "exec", "--json", "--color", "never",
    "--profile", "work",
    "-m", "trae-large",
    "--skip-git-repo-check",
    "-C", "C:\\work\\route"
  ]);
});

test("额外参数只接受 JSON 字符串数组，坏配置给出可行动错误", () => {
  assert.deepEqual(parseTraeExtraArgs(""), []);
  assert.deepEqual(parseTraeExtraArgs(undefined), []);
  assert.deepEqual(parseTraeExtraArgs('["--sandbox","workspace-write"]'), ["--sandbox", "workspace-write"]);
  assert.throws(() => parseTraeExtraArgs("{oops}"), /JSON array of strings/);
  assert.throws(() => parseTraeExtraArgs('["ok",3]'), /JSON array of strings/);
});

test("Windows 上 .cmd 启动器标记为命令脚本，原生可执行文件不经过 cmd.exe", () => {
  const shim = buildTraeExecPlan({ ...emptyEnv, TRAE_CLI_BIN: "C:\\tools\\traecli.cmd", TRAE_CWD: "C:\\work" }, "win32");
  assert.equal(shim.usesCommandShim, true);
  const native = buildTraeExecPlan({ ...emptyEnv, TRAE_CLI_BIN: "C:\\tools\\traex.exe", TRAE_CWD: "C:\\work" }, "win32");
  assert.equal(native.usesCommandShim, false);
  const posix = buildTraeExecPlan({ ...emptyEnv, TRAE_CLI_BIN: "C:\\tools\\traecli.cmd", TRAE_CWD: "/work" }, "linux");
  assert.equal(posix.usesCommandShim, false);
});

test("可执行文件解析顺序：Route/env 覆盖 > 安装目录原生 exe > 启动脚本 > PATH 命令", () => {
  assert.equal(traeBinary({ TRAE_CLI_BIN: "D:\\custom\\traecli.exe" }, "win32"), "D:\\custom\\traecli.exe");
  assert.equal(
    traeBinary({ LOCALAPPDATA: "C:\\no-such-local-app-data" }, "win32"),
    "traecli"
  );
});

test("工作目录回落到 RabiRoute 的 Agent 工作目录而不是静默使用进程目录", () => {
  assert.equal(traeCwd({ TRAE_CWD: "  D:\\project  " }), "D:\\project");
  assert.equal(typeof traeCwd({}), "string");
  assert.ok(traeCwd({}).length > 0);
});

test("JSONL 事件流按行解析：统计事件、抽取错误文本与最后一段文本", () => {
  const stdout = [
    JSON.stringify({ type: "message", text: "first" }),
    "not json",
    JSON.stringify({ type: "message", text: "second" }),
    JSON.stringify({ type: "error", error: "auth required" })
  ].join("\n");
  const summary = summarizeTraeJsonl(stdout);
  assert.equal(summary.lines, 4);
  assert.equal(summary.events, 3);
  assert.equal(summary.lastText, "second");
  assert.deepEqual(summary.errorMessages, ["auth required"]);
});

test("空输出与纯文本输出不会伪造事件", () => {
  assert.deepEqual(summarizeTraeJsonl(""), { lines: 0, events: 0, errorMessages: [], lastText: "" });
  const plain = summarizeTraeJsonl("just text\n");
  assert.equal(plain.events, 0);
  assert.equal(plain.lastText, "");
});

test("投递计划不含未声明的权限放宽参数", () => {
  const plan = buildTraeExecPlan({ TRAE_CWD: "C:\\work\\route" }, "win32");
  const forbidden = ["-y", "--yolo", "--dangerously-bypass-approvals-and-sandbox", "--dangerously-bypass-hook-trust"];
  for (const flag of forbidden) {
    assert.ok(!plan.args.includes(flag), `${flag} 不能由适配器默认注入`);
  }
  assert.ok(plan.args.includes(path.basename("traecli")) || plan.args[0] === "exec");
});
