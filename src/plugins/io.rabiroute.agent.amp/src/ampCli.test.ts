import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { ampAllowAllTools, ampTimeoutMs, createAmpThread, executeAmpThread } from "./ampCli.js";

const MISSING_BINARY = path.join(os.tmpdir(), "rabiroute-amp-missing-binary-xyz.exe");

function withEnv<T>(name: string, value: string | undefined, run: () => Promise<T> | T): Promise<T> | T {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  const restore = (): void => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  };
  try {
    const result = run();
    if (result instanceof Promise) return result.finally(restore);
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

test("the permission-widening flag stays off unless the route opts in", () => {
  assert.equal(ampAllowAllTools({}), false);
  assert.equal(ampAllowAllTools({ AMP_ALLOW_ALL_TOOLS: "" }), false);
  assert.equal(ampAllowAllTools({ AMP_ALLOW_ALL_TOOLS: "false" }), false);
  assert.equal(ampAllowAllTools({ AMP_ALLOW_ALL_TOOLS: "0" }), false);
  assert.equal(ampAllowAllTools({ AMP_ALLOW_ALL_TOOLS: "true" }), true);
  assert.equal(ampAllowAllTools({ AMP_ALLOW_ALL_TOOLS: " YES " }), true);
});

test("the delivery timeout has a long unattended default", () => {
  assert.equal(ampTimeoutMs({}), 15 * 60 * 1000);
  assert.equal(ampTimeoutMs({ AMP_TIMEOUT_MS: "1000" }), 1000);
  assert.equal(ampTimeoutMs({ AMP_TIMEOUT_MS: "not-a-number" }), 15 * 60 * 1000);
});

test("a missing CLI fails as not-installed before any thread is minted", async () => {
  await withEnv("AMP_CLI_BIN", MISSING_BINARY, async () => {
    await assert.rejects(createAmpThread(), (error: unknown) => {
      const failure = error as { code?: string; message?: string };
      assert.equal(failure.code, "not-installed");
      assert.match(failure.message ?? "", /无法启动 Amp CLI/);
      assert.match(failure.message ?? "", /CLI 可执行路径|安装脚本/);
      return true;
    });
  });
});

test("an invalid thread id is rejected before the prompt file is written", async () => {
  await assert.rejects(executeAmpThread("hello", { threadId: "not-a-thread" }), /Amp 线程 ID 无效/);
});
