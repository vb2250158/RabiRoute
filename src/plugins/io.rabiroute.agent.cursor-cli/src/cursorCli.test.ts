import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const sourceRoot = fileURLToPath(new URL("../../../", import.meta.url));

const CHAT_ID = "e964d630-93fb-4c35-86ce-31b7c0772022";

async function deliveryFixture(t: test.TestContext, options: { mode?: "ok" | "not-logged-in" | "session-not-found"; chatId?: string } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-cursor-delivery-"));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-cursor-delivery-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  const project = path.join(root, "project & space");
  await fs.mkdir(project, { recursive: true });
  const logFile = path.join(root, "mock-calls.jsonl");
  const resultFile = path.join(root, "delivery-result.json");
  const mockScript = path.join(root, "mock-cli.cjs");
  await fs.writeFile(mockScript, `const fs=require('node:fs');
const argv=process.argv.slice(2);
const promptFile=process.env.RABIROUTE_CURSOR_PROMPT_FILE;
const entry={argv,promptFile:promptFile||null,promptText:promptFile?fs.readFileSync(promptFile,'utf8'):undefined};
fs.appendFileSync(${JSON.stringify(logFile)},JSON.stringify(entry)+'\\n');
if(argv.includes('create-chat')){
  process.stdout.write(${JSON.stringify(CHAT_ID)}+'\\n');
  setTimeout(()=>process.exit(0),50);
}else if(${JSON.stringify(options.mode ?? "ok")}==='not-logged-in'){
  process.stderr.write("Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.\\n");
  process.exit(1);
}else if(${JSON.stringify(options.mode ?? "ok")}==='session-not-found'){
  process.stderr.write("Error: Chat session not found.\\n");
  process.exit(1);
}else{
  process.stdout.write(JSON.stringify({type:'result',subtype:'success',result:'RabiRoute injection OK'})+'\\n');
  process.exit(0);
}
`, "utf8");

  const wrapper = process.platform === "win32"
    ? path.join(root, "cursor-agent.cmd")
    : path.join(root, "cursor-agent.sh");
  await fs.writeFile(wrapper, process.platform === "win32"
    ? `@echo off\r\n"${process.execPath}" "%~dp0mock-cli.cjs" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`, "utf8");
  if (process.platform !== "win32") await fs.chmod(wrapper, 0o755);

  const moduleUrl = new URL("./cursorCli.ts", import.meta.url).href;
  const worker = `import fs from 'node:fs/promises';
const { notifyCursorCli } = await import(${JSON.stringify(moduleUrl)});
const message = ${JSON.stringify("RabiRoute 适配烟测：中文、引号 \" 与 %PATH% !literal! ^")};
const outcomes = [];
for (const subject of [message, message + " #2"]) {
  try { await notifyCursorCli(subject); outcomes.push({ ok: true }); }
  catch (error) { outcomes.push({ ok: false, code: error && error.code, message: String(error && error.message) }); }
}
await fs.writeFile(${JSON.stringify(resultFile)}, JSON.stringify(outcomes));
`;
  const child = spawn(process.execPath, [
    "--import", pathToFileURL(path.join(sourceRoot, "../node_modules/tsx/dist/loader.mjs")).href,
    "--input-type=module", "--eval", worker
  ], {
    cwd: root,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      RABIROUTE_STATE_ROOT: root,
      RABIROUTE_PACKAGE_ROOT: path.resolve(sourceRoot, ".."),
      DATA_DIR: path.join(root, "data"),
      ROLES_DIR: path.join(root, "roles"),
      GATEWAY_ID: "",
      GATEWAY_MANAGER_URL: "",
      CURSOR_CLI_BIN: wrapper,
      CURSOR_CWD: project,
      CURSOR_THREAD_NAME: "Rabi",
      CURSOR_CHAT_ID: options.chatId ?? "",
      CURSOR_CLI_ARGS: "",
      CURSOR_CLI_TIMEOUT_MS: "15000",
      CURSOR_CLI_CHAT_TIMEOUT_MS: "15000",
      TSX_TSCONFIG_PATH: path.join(sourceRoot, "../tsconfig.json")
    }
  });
  let stderr = "";
  child.stdout.resume();
  child.stderr.on("data", chunk => { stderr += chunk.toString(); });
  const code = await new Promise<number | null>((resolve, reject) => {
    const deadline = setTimeout(() => { child.kill(); reject(new Error(`Controlled cursor-agent child timed out: ${stderr}`)); }, 60_000);
    child.once("error", error => { clearTimeout(deadline); reject(error); });
    child.once("close", exitCode => { clearTimeout(deadline); resolve(exitCode); });
  });
  assert.equal(code, 0, stderr);
  const outcomes = JSON.parse(await fs.readFile(resultFile, "utf8")) as Array<{ ok: boolean; code?: string; message?: string }>;
  const calls = (await fs.readFile(logFile, "utf8").catch(() => "")).trim().split(/\r?\n/).filter(Boolean)
    .map(line => JSON.parse(line) as { argv: string[]; promptFile: string | null; promptText?: string });
  return { root, project, dataDir: path.join(root, "data"), outcomes, calls };
}

test("两次连续投递复用同一个 chat id：只创建一次会话，第二次不新建", async t => {
  const fixture = await deliveryFixture(t);
  assert.equal(fixture.outcomes.length, 2);
  assert.deepEqual(fixture.outcomes.map(item => item.ok), [true, true], JSON.stringify(fixture.outcomes));
  const createCalls = fixture.calls.filter(call => call.argv.includes("create-chat"));
  const deliveryCalls = fixture.calls.filter(call => !call.argv.includes("create-chat"));
  assert.equal(createCalls.length, 1, "only one chat may be minted for two deliveries");
  assert.equal(deliveryCalls.length, 2);
  for (const call of deliveryCalls) {
    assert.ok(call.argv.includes(`--resume=${CHAT_ID}`), call.argv.join(" "));
    assert.ok(call.argv.includes("--workspace"), call.argv.join(" "));
    assert.ok(call.argv.includes("-p"));
    assert.ok(call.argv.includes("--output-format"));
  }
  const ledger = JSON.parse(await fs.readFile(path.join(fixture.dataDir, "cursor-cli", "chats.json"), "utf8"));
  const entry = Object.values(ledger.workspaces)[0] as { chatId: string; deliveries: number };
  assert.equal(entry.chatId, CHAT_ID);
  assert.equal(entry.deliveries, 2);
  const output = (await fs.readFile(path.join(fixture.dataDir, "cursor-output.jsonl"), "utf8")).trim().split(/\r?\n/);
  assert.equal(output.length, 2);
  assert.equal((JSON.parse(output[0]!) as { chatId: string }).chatId, CHAT_ID);
  // The original UTF-8 message survives: inline argv on POSIX, private prompt file through a Windows shim.
  for (const call of deliveryCalls) {
    const delivered = call.promptText ?? call.argv.at(-1);
    assert.match(String(delivered), /RabiRoute 适配烟测：中文、引号 " 与 %PATH% !literal! \^/);
  }
});

test("未登录时投递失败被归类为 not-logged-in，并保留 CLI 原文", async t => {
  const fixture = await deliveryFixture(t, { mode: "not-logged-in" });
  assert.equal(fixture.outcomes.length, 2);
  for (const outcome of fixture.outcomes) {
    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, "not-logged-in");
    assert.match(outcome.message ?? "", /Authentication required/);
    assert.match(outcome.message ?? "", /cursor-agent login/);
  }
  const outputPath = path.join(fixture.dataDir, "cursor-output.jsonl");
  assert.equal(await fs.stat(outputPath).then(() => true, () => false), false, "a rejected turn must not produce a success record");
});

test("原会话失效时保留精确目标，不新建或重投", async t => {
  const fixture = await deliveryFixture(t, { mode: "session-not-found", chatId: CHAT_ID });
  assert.deepEqual(fixture.outcomes.map(item => item.code), ["session-not-found", "session-not-found"]);
  assert.equal(fixture.calls.length, 2, "one native call per submitted delivery");
  assert.ok(fixture.calls.every(call => call.argv.includes(`--resume=${CHAT_ID}`) && !call.argv.includes("create-chat")));
});
