import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { config } from "@rabiroute/host-api/config";
import { notifyQwenCode, planQwenDelivery } from "./qwenCode.js";

test("Qwen preserves native approval defaults and records only confirmed turns as successful", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-qwen-delivery-"));
  const entryPath = path.join(temp, "fixture.js");
  const sessionId = "123e4567-e89b-12d3-a456-426614174000";
  const keys = ["QWEN_CODE_BIN", "QWEN_CODE_SESSION_ID", "QWEN_CODE_CWD", "QWEN_CODE_APPROVAL_MODE", "RABI_TEST_QWEN_RESULT"] as const;
  const previous = new Map(keys.map(key => [key, process.env[key]]));
  const previousDataDir = config.dataDir;
  t.after(async () => {
    config.dataDir = previousDataDir;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(temp, { recursive: true, force: true });
  });
  config.dataDir = temp;
  process.env.QWEN_CODE_BIN = entryPath;
  process.env.QWEN_CODE_SESSION_ID = sessionId;
  process.env.QWEN_CODE_CWD = temp;
  delete process.env.QWEN_CODE_APPROVAL_MODE;
  const launch = { kind: "node-entry" as const, executable: process.execPath, entryPath };
  assert.equal(planQwenDelivery("fixture", "unused", launch).args.some(arg => arg.startsWith("--approval-mode")), false);
  process.env.QWEN_CODE_APPROVAL_MODE = "auto-edit";
  assert.ok(planQwenDelivery("fixture", "unused", launch).args.includes("--approval-mode=auto-edit"));
  const explicit = planQwenDelivery("fixture", "unused", launch, { threadId: "123e4567-e89b-12d3-a456-426614174001", workspace: temp });
  assert.equal(explicit.args[explicit.args.indexOf("--resume") + 1], "123e4567-e89b-12d3-a456-426614174001");
  assert.equal(explicit.cwd, temp);
  await fs.writeFile(entryPath, `
    const args = process.argv.slice(2);
    const target = args[args.indexOf('--resume')+1];
    const mode = process.env.RABI_TEST_QWEN_RESULT;
    if (mode !== 'empty') console.log(JSON.stringify([mode === 'init'
      ? { type: 'system', session_id: target }
      : { type: 'result', subtype: 'success', session_id: mode === 'foreign' ? 'foreign' : target }]));
  `);
  for (const result of ["empty", "init", "foreign"]) {
    process.env.RABI_TEST_QWEN_RESULT = result;
    await assert.rejects(notifyQwenCode("fixture"), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId });
  }
  process.env.RABI_TEST_QWEN_RESULT = "completed";
  await notifyQwenCode("fixture");
  const records = (await fs.readFile(path.join(temp, "qwen-output.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(records.map(record => record.uncertain === true), [true, true, true, false]);
  assert.equal(records[3]?.sessionId, sessionId);
  assert.equal(records[3]?.failure, null);
  await assert.rejects(notifyQwenCode("fixture", { threadId: "invalid-binding" }), /invalid-binding.*UUID/);
  const ledger = path.join(temp, "qwen-output.jsonl");
  await fs.rename(ledger, `${ledger}.before`);
  await fs.mkdir(ledger);
  await notifyQwenCode("fixture");
});
