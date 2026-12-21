import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createTelegramAdapter } from "./telegramAdapter.js";
import { disposeTelegramClients } from "../telegram.js";

async function start(t: test.TestContext, failure?: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-start-test-"));
  const calls: string[] = [];
  const token = "1234:offline-fixture";
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dispose = await createTelegramAdapter({
    endpoint: () => ({ token, apiBaseUrl: "https://telegram.invalid" }),
    instanceId: () => "test",
    dataDir: () => root,
    fetchImpl: async (url, init) => {
      const method = url.split("/").at(-1)!;
      calls.push(method);
      if (calls.length === 1) {
        if (!failure) throw new Error("network unavailable at bot" + token);
        return { ok: false, status: failure, json: async () => ({ ok: false, error_code: failure }) };
      }
      if (method === "getMe") return { ok: true, status: 200, json: async () => ({ ok: true, result: { id: 1, username: "test" } }) };
      return new Promise<never>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true }));
    }
  }).start();
  t.after(async () => {
    await dispose?.();
    disposeTelegramClients();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await setImmediate();
  const read = () => JSON.parse(fs.readFileSync(path.join(root, "gateway-status.json"), "utf8")).messageAdapters.telegram;
  return { read, calls, dispose };
}

test("Telegram retries an offline startup before polling and clears the transient error", async t => {
  const { read, calls } = await start(t);
  assert.equal(read().status, "running");
  assert.equal(read().authenticated, false);
  assert.doesNotMatch(read().lastError, /offline-fixture/);
  t.mock.timers.tick(999);
  await setImmediate();
  assert.deepEqual(calls, ["getMe"]);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(calls, ["getMe", "getMe", "getUpdates"]);
  assert.equal(read().status, "ready");
  assert.equal(read().authenticated, true);
  assert.equal(read().lastError, "");
});

test("Telegram shutdown cancels a pending identity retry", async t => {
  const { calls, read, dispose } = await start(t, 503);
  assert.equal(read().status, "running");
  await dispose?.();
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.deepEqual(calls, ["getMe"]);
  assert.equal(read().status, "disabled");
});

for (const code of [401, 404, 409]) test(`Telegram does not retry an invalid startup (${code})`, async t => {
  const { calls, read } = await start(t, code);
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.deepEqual(calls, ["getMe"]);
  assert.equal(read().status, "error");
  assert.equal(read().authenticated, false);
});
