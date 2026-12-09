import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * Delivery-path tests.
 *
 * The plan-level tests never spawn anything: they prove the argv this adapter
 * ships (message only through `--message-file`, unattended flags, git decision).
 * The spawn-level tests use a local stand-in for the aider owner so the real
 * transport (`.cmd` shim started through cmd.exe, prompt file, receipt ledger)
 * is exercised without installing aider.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-aider-delivery-"));
const shimDir = path.join(root, "bin");
const dataDir = path.join(root, "data");
const workspace = path.join(root, "project");
const capture = path.join(root, "capture");
fs.mkdirSync(shimDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

const fakeOwner = path.join(shimDir, "fake-owner.mjs");
fs.writeFileSync(fakeOwner, [
  "import fs from \"node:fs\";",
  "const argv = process.argv.slice(2);",
  "fs.writeFileSync(`${process.env.FAKE_AIDER_CAPTURE}.argv`, JSON.stringify(argv), \"utf8\");",
  "const at = argv.indexOf(\"--message-file\");",
  "const promptPath = at >= 0 ? argv[at + 1] : \"\";",
  "fs.writeFileSync(`${process.env.FAKE_AIDER_CAPTURE}.prompt`, promptPath ? fs.readFileSync(promptPath, \"utf8\") : \"\", \"utf8\");",
  "process.stdout.write(\"Aider v0.86.2\\n> applied edit to hello.py\\n\");",
  "if (process.env.FAKE_AIDER_STDERR) process.stderr.write(process.env.FAKE_AIDER_STDERR);",
  "if (process.env.FAKE_AIDER_EXIT) process.exit(Number(process.env.FAKE_AIDER_EXIT));"
].join("\n"), "utf8");
const shim = path.join(shimDir, "aider.cmd");
fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${fakeOwner}" %*\r\n`, "utf8");

process.env.DATA_DIR = dataDir;
process.env.AIDER_CLI_BIN = shim;
process.env.AIDER_CWD = workspace;
process.env.AIDER_MODEL = "deepseek/deepseek-chat";
process.env.AIDER_CLI_TIMEOUT_MS = "20000";
process.env.DEEPSEEK_API_KEY = "sk-test";
process.env.FAKE_AIDER_CAPTURE = capture;

const { notifyAider, planAiderDelivery, resolveAiderLaunch, aiderGitMode } = await import("./aiderCli.js");

test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });

const windowsOnly = process.platform === "win32";

function gitWorkspace(t: { after(fn: () => void): void }): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-aider-git-"));
  fs.mkdirSync(path.join(base, ".git"));
  fs.mkdirSync(path.join(base, "pkg"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return path.join(base, "pkg");
}

test("计划：没有模型或凭据时在启动前失败，避免 aider 进入交互式 OAuth", (t) => {
  const dir = gitWorkspace(t);
  assert.throws(() => planAiderDelivery({
    message: "hello",
    promptPath: path.join(dataDir, "prompt.md"),
    // A launcher exists, so the failure is credentials, not installation.
    env: { PATH: "", AIDER_CLI_BIN: shim, AIDER_CWD: dir, HOME: root, USERPROFILE: root },
    platform: "win32"
  }), /没有模型也没有 API key|未解析到 aider 使用的模型|为避免 aider 进入交互式 OAuth/);
});

test("计划：模型已知但缺该提供商的 key 时点名变量", (t) => {
  const dir = gitWorkspace(t);
  assert.throws(() => planAiderDelivery({
    message: "hello",
    promptPath: path.join(dataDir, "prompt.md"),
    env: { PATH: "", AIDER_CLI_BIN: shim, AIDER_CWD: dir, AIDER_MODEL: "openai/gpt-4o", HOME: root, USERPROFILE: root },
    platform: "win32"
  }), /OPENAI_API_KEY/);
});

test("计划：git 仓库内保留集成，仓库外追加 --no-git", (t) => {
  const inside = gitWorkspace(t);
  const insidePlan = planAiderDelivery({
    message: "hello",
    promptPath: path.join(dataDir, "prompt.md"),
    env: { PATH: "", AIDER_CLI_BIN: shim, AIDER_CWD: inside, AIDER_MODEL: "deepseek/deepseek-chat", DEEPSEEK_API_KEY: "sk-x", HOME: root, USERPROFILE: root },
    platform: "win32"
  });
  assert.equal(insidePlan.insideGitRepository, true);
  assert.ok(!insidePlan.args.includes("--no-git"));
  assert.equal(insidePlan.args.at(-2), "--message-file");

  const outside = path.join(root, "plain-project");
  fs.mkdirSync(outside, { recursive: true });
  const outsidePlan = planAiderDelivery({
    message: "hello",
    promptPath: path.join(dataDir, "prompt.md"),
    env: { PATH: "", AIDER_CLI_BIN: shim, AIDER_CWD: outside, AIDER_MODEL: "deepseek/deepseek-chat", DEEPSEEK_API_KEY: "sk-x", HOME: root, USERPROFILE: root },
    platform: "win32"
  });
  assert.equal(outsidePlan.insideGitRepository, false);
  assert.ok(outsidePlan.args.includes("--no-git"));
});

test("计划：git 模式可显式覆盖自动判断", (t) => {
  const outside = gitWorkspace(t);
  // A nested directory inside a repo: "no-git" must still win.
  const plan = planAiderDelivery({
    message: "hello",
    promptPath: path.join(dataDir, "prompt.md"),
    env: {
      PATH: "",
      AIDER_CLI_BIN: shim,
      AIDER_CWD: outside,
      AIDER_MODEL: "deepseek/deepseek-chat",
      AIDER_GIT_MODE: "no-git",
      DEEPSEEK_API_KEY: "sk-x",
      HOME: root,
      USERPROFILE: root
    },
    platform: "win32"
  });
  assert.equal(plan.gitMode, "no-git");
  assert.ok(plan.args.includes("--no-git"));
  assert.equal(aiderGitMode({ AIDER_GIT_MODE: "git" }), "git");
});

test("计划：没有 aider 启动器但显式指定 python 时退回 python -m aider", () => {
  const plan = planAiderDelivery({
    message: "hello",
    promptPath: path.join(dataDir, "prompt.md"),
    env: {
      PATH: "",
      AIDER_PYTHON: "C:\\Python312\\python.exe",
      AIDER_CWD: workspace,
      AIDER_MODEL: "deepseek/deepseek-chat",
      DEEPSEEK_API_KEY: "sk-x",
      HOME: root,
      USERPROFILE: root
    },
    platform: "win32"
  });
  assert.equal(plan.launch.kind, "python-module");
  assert.equal(plan.usesCommandShim, false);
});

test("计划：完全没有任何启动入口时给出安装指引", () => {
  assert.throws(() => planAiderDelivery({
    message: "hello",
    promptPath: path.join(dataDir, "prompt.md"),
    env: { PATH: "", AIDER_MODEL: "deepseek/deepseek-chat", DEEPSEEK_API_KEY: "sk-x", HOME: root, USERPROFILE: root },
    platform: "win32"
  }), /未发现 aider 可执行入口/);
  assert.equal(resolveAiderLaunch({ PATH: "" }, "win32").kind, "none");
});

test("计划：额外参数坏 JSON 时启动前失败", () => {  assert.throws(() => planAiderDelivery({
    message: "hello",
    promptPath: path.join(dataDir, "prompt.md"),
    env: {
      PATH: "",
      AIDER_CLI_BIN: shim,
      AIDER_CWD: workspace,
      AIDER_MODEL: "deepseek/deepseek-chat",
      AIDER_EXTRA_ARGS: "{not json}",
      DEEPSEEK_API_KEY: "sk-x",
      HOME: root,
      USERPROFILE: root
    },
    platform: "win32"
  }), /JSON 字符串数组/);
});

test("投递：消息只经 --message-file，argv 走 cmd 启动器并写回执", { skip: !windowsOnly }, async () => {
  await notifyAider("RabiRoute adapter smoke test. Reply with: RabiRoute injection OK.");
  const message = "RabiRoute adapter smoke test. Reply with: RabiRoute injection OK.";
  const argv = JSON.parse(fs.readFileSync(`${capture}.argv`, "utf8")) as string[];
  assert.deepEqual(argv.slice(0, 5), ["--no-check-update", "--yes-always", "--no-auto-commits", "--model", "deepseek/deepseek-chat"]);
  assert.equal(argv.at(-2), "--message-file");
  assert.ok(argv.at(-1)?.endsWith(".md"));
  assert.ok(!argv.join(" ").includes("smoke test"));
  assert.equal(fs.readFileSync(`${capture}.prompt`, "utf8"), message);

  const receipts = fs.readFileSync(path.join(dataDir, "aider-receipts.jsonl"), "utf8").trim().split("\n");
  assert.equal(receipts.length, 1);
  const receipt = JSON.parse(receipts[0]) as Record<string, any>;
  assert.equal(receipt.cwd, workspace);
  assert.equal(receipt.exitCode, 0);
  assert.equal(receipt.gitMode, "auto");
  assert.equal(receipt.workspaceIsGitRepository, false);
  assert.ok(fs.existsSync(receipt.promptPath as string));
  assert.match(String(receipt.stdout), /Aider v0\.86\.2/);

  const promptFiles = fs.readdirSync(path.join(dataDir, "aider-prompts"));
  assert.equal(promptFiles.length, 1);
});

test("投递：非零退出码按 aider 原文分类，并追加失败回执", { skip: !windowsOnly }, async () => {
  process.env.FAKE_AIDER_EXIT = "2";
  process.env.FAKE_AIDER_STDERR = "aider: error: unrecognized arguments: --yes-always\n";
  await assert.rejects(() => notifyAider("second delivery"), /不接受本次命令行参数/);
  delete process.env.FAKE_AIDER_EXIT;
  delete process.env.FAKE_AIDER_STDERR;
  const receipts = fs.readFileSync(path.join(dataDir, "aider-receipts.jsonl"), "utf8").trim().split("\n");
  assert.equal(receipts.length, 2);
  const failed = JSON.parse(receipts[1]) as Record<string, any>;
  assert.equal(failed.exitCode, 2);
  assert.match(String(failed.stderr), /unrecognized arguments/);
});

test("投递：工作目录不存在时在启动前失败，不写伪成功回执", { skip: !windowsOnly }, async () => {
  process.env.AIDER_CWD = path.join(root, "missing-project");
  await assert.rejects(() => notifyAider("third delivery"), /工作目录不存在/);
  process.env.AIDER_CWD = workspace;
  const receipts = fs.readFileSync(path.join(dataDir, "aider-receipts.jsonl"), "utf8").trim().split("\n");
  assert.equal(receipts.length, 2);
});

test("计划：启动入口顺序与扫描一致（安装目录优先于 PATH）", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-aider-order-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const toolBin = path.join(base, "toolbin");
  const pathDir = path.join(base, "pathbin");
  fs.mkdirSync(toolBin);
  fs.mkdirSync(pathDir);
  const toolLauncher = path.join(toolBin, "aider.exe");
  const pathLauncher = path.join(pathDir, "aider.exe");
  fs.writeFileSync(toolLauncher, "", "utf8");
  fs.writeFileSync(pathLauncher, "", "utf8");

  const both = resolveAiderLaunch({ PATH: pathDir, UV_TOOL_BIN_DIR: toolBin, APPDATA: "" }, "win32");
  assert.deepEqual(both, { kind: "executable", command: toolLauncher });

  fs.rmSync(toolLauncher);
  const onlyPath = resolveAiderLaunch({ PATH: pathDir, UV_TOOL_BIN_DIR: toolBin, APPDATA: "" }, "win32");
  assert.deepEqual(onlyPath, { kind: "executable", command: pathLauncher });
});

test("计划：空消息不占用一次投递", () => {
  assert.throws(() => planAiderDelivery({
    message: "   \n",
    promptPath: path.join(dataDir, "prompt.md"),
    env: { PATH: "", AIDER_CLI_BIN: shim, AIDER_CWD: workspace, AIDER_MODEL: "deepseek/deepseek-chat", DEEPSEEK_API_KEY: "sk-x", HOME: root, USERPROFILE: root },
    platform: "win32"
  }), /消息为空/);
});
