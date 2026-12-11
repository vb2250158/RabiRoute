import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * Real delivery-path smoke test with a local stand-in for the CLI owner.
 *
 * The point is the transport this adapter actually ships: a `.cmd` shim started through
 * cmd.exe, the prompt arriving on stdin (never on the command line), JSONL captured into
 * a receipt and Agent state written on both success and failure.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-trae-delivery-"));
const shimDir = path.join(root, "bin");
const dataDir = path.join(root, "data");
const workspace = path.join(root, "project");
fs.mkdirSync(shimDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

const capture = path.join(root, "capture");
const fakeOwner = path.join(shimDir, "fake-owner.mjs");
fs.writeFileSync(fakeOwner, [
  "import fs from \"node:fs\";",
  "const chunks = [];",
  "for await (const chunk of process.stdin) chunks.push(chunk);",
  "fs.writeFileSync(`${process.env.FAKE_TRAE_CAPTURE}.stdin`, Buffer.concat(chunks).toString(\"utf8\"), \"utf8\");",
  "fs.writeFileSync(`${process.env.FAKE_TRAE_CAPTURE}.argv`, JSON.stringify(process.argv.slice(2)), \"utf8\");",
  "if (process.env.FAKE_TRAE_STDOUT !== undefined) process.stdout.write(process.env.FAKE_TRAE_STDOUT);",
  "else process.stdout.write(`${JSON.stringify({ type: \"message\", text: \"RabiRoute injection OK\" })}\\n`);",
  "if (process.env.FAKE_TRAE_EXIT) { process.stderr.write(\"auth required: run traecli login\\n\"); process.exit(Number(process.env.FAKE_TRAE_EXIT)); }"
].join("\n"), "utf8");
const shim = path.join(shimDir, "traecli.cmd");
fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${fakeOwner}" %*\r\n`, "utf8");

process.env.DATA_DIR = dataDir;
process.env.TRAE_CLI_BIN = shim;
process.env.TRAE_CWD = workspace;
process.env.TRAE_CLI_TIMEOUT_MS = "20000";
process.env.FAKE_TRAE_CAPTURE = capture;

const { notifyTrae } = await import("./traeCli.js");

test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });

const windowsOnly = process.platform === "win32";

test("投递走 cmd 启动器：消息只经 stdin，argv 带 exec --json 与 -C", { skip: !windowsOnly }, async () => {
  await notifyTrae("RabiRoute adapter smoke test. Reply with: RabiRoute injection OK.");
  const received = fs.readFileSync(`${capture}.stdin`, "utf8");
  assert.equal(received, "RabiRoute adapter smoke test. Reply with: RabiRoute injection OK.");
  const argv = JSON.parse(fs.readFileSync(`${capture}.argv`, "utf8")) as string[];
  assert.deepEqual(argv, ["exec", "--json", "--color", "never", "-C", workspace]);
  assert.ok(!argv.join(" ").includes("RabiRoute adapter smoke test"));

  const receipts = fs.readFileSync(path.join(dataDir, "trae-receipts.jsonl"), "utf8").trim().split("\n");
  assert.equal(receipts.length, 1);
  const receipt = JSON.parse(receipts[0]) as Record<string, any>;
  assert.equal(receipt.cwd, workspace);
  assert.equal(receipt.exitCode, 0);
  assert.equal(receipt.events, 1);
  assert.ok(fs.existsSync(receipt.promptPath as string));

  const promptFiles = fs.readdirSync(path.join(dataDir, "trae-prompts"));
  assert.equal(promptFiles.length, 1);
  assert.equal(fs.readFileSync(path.join(dataDir, "trae-prompts", promptFiles[0]), "utf8"), received);
});

test("失败路径：非零退出码带原文报错，并追加一条失败回执", { skip: !windowsOnly }, async () => {
  process.env.FAKE_TRAE_EXIT = "3";
  await assert.rejects(() => notifyTrae("second delivery"), /退出码 3.*auth required/s);
  const receipts = fs.readFileSync(path.join(dataDir, "trae-receipts.jsonl"), "utf8").trim().split("\n");
  assert.equal(receipts.length, 2);
  const failed = JSON.parse(receipts[1]) as Record<string, any>;
  assert.equal(failed.exitCode, 3);
  assert.match(failed.stderr, /auth required/);
});

test("工作目录不存在时在启动前失败，不写伪成功回执", { skip: !windowsOnly }, async () => {
  delete process.env.FAKE_TRAE_EXIT;
  process.env.TRAE_CWD = path.join(root, "missing-project");
  await assert.rejects(() => notifyTrae("third delivery"), /工作目录不存在/);
  process.env.TRAE_CWD = workspace;
  const receipts = fs.readFileSync(path.join(dataDir, "trae-receipts.jsonl"), "utf8").trim().split("\n");
  assert.equal(receipts.length, 2);
});

test("坏配置的额外参数给出可行动错误", { skip: !windowsOnly }, async () => {
  process.env.TRAE_CLI_ARGS = "{not json}";
  await assert.rejects(() => notifyTrae("fourth delivery"), /TRAE_CLI_ARGS must be a JSON array of strings/);
  delete process.env.TRAE_CLI_ARGS;
});

test("没有可用 CLI 时归类为启动失败，而不是伪造成功", async () => {
  process.env.TRAE_CLI_BIN = path.join(root, "bin", "not-installed-traecli");
  await assert.rejects(() => notifyTrae("fifth delivery"), /failed to start/);
  process.env.TRAE_CLI_BIN = shim;
});

test("零退出码仍保留原生错误，缺失事件则报告结果待确认", { skip: !windowsOnly }, async () => {
  try {
    process.env.FAKE_TRAE_STDOUT = JSON.stringify({ type: "error", message: "native fixture failure" });
    await assert.rejects(() => notifyTrae("error event"), /native fixture failure/);
    process.env.FAKE_TRAE_STDOUT = "startup notice only";
    await assert.rejects(() => notifyTrae("missing events"), { code: "AGENT_DELIVERY_UNCONFIRMED" });
    const receipts = fs.readFileSync(path.join(dataDir, "trae-receipts.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.match(receipts.at(-2).error, /native fixture failure/);
    assert.match(receipts.at(-1).error, /未返回可识别的 JSONL 事件/);
    assert.equal(receipts.at(-1).exitCode, 0);
  } finally {
    delete process.env.FAKE_TRAE_STDOUT;
  }
});
