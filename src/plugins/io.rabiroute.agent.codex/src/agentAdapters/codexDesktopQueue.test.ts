import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { prepareCodexDesktopQueue } from "./codexDesktopQueue.js";

const input = { threadId: "fixture-thread", cwd: os.tmpdir(),
  rolloutPath: path.join(os.homedir(), ".codex", "sessions", "fixture.jsonl"), prompt: 'fixture "quoted"\n中文' };
const owner = { exe: path.resolve("fixtures", "codex.exe"), pid: 123, started: "2026-01-01T00:00:00Z" };

test("queue probes the running owner's CLI and supplies a single intact prompt", async () => {
  const commands: string[][] = [];
  const opened: string[] = [];
  const submit = await prepareCodexDesktopQueue(input, {
    platform: "win32", findOwner: async () => owner,
    openOwner: async id => { assert.equal(commands.length, 2); opened.push(id); },
    run: async (exe, args) => {
      assert.equal(exe, owner.exe);
      commands.push(args);
      return { stdout: "Usage: codex queue --thread --message" };
    }
  });
  assert.deepEqual(commands, [["queue", "--help"]]);
  await submit(() => {});
  assert.deepEqual(commands[1], ["queue", "--thread", input.threadId, "--message=" + input.prompt]);
  assert.deepEqual(opened, [input.threadId]);
  assert.equal(commands.length, 2);
});

test("missing queue help, changed owner, and oversized prompt never enqueue", async () => {
  const calls: string[][] = [];
  let liveOwner = owner;
  let help = "";
  const deps = { platform: "win32", findOwner: async () => liveOwner, openOwner: async () => assert.fail("must not wake"), run: async (_exe: string, args: string[]) => {
    calls.push(args);
    return { stdout: help };
  } };
  await assert.rejects(prepareCodexDesktopQueue(input, deps), /does not advertise/);
  await assert.rejects(prepareCodexDesktopQueue({ ...input, prompt: "a".repeat(32_768) }, deps), /command line/);
  help = "Usage: codex queue --thread --message";
  const submit = await prepareCodexDesktopQueue(input, deps);
  liveOwner = { ...owner, pid: owner.pid + 1 };
  await assert.rejects(submit(() => {}), /owner changed/);
  assert.deepEqual(calls, [["queue", "--help"], ["queue", "--help"]]);
});

test("failed enqueue and revoked authorization never wake the desktop", async () => {
  let enqueueFails = true;
  let writes = 0;
  const submit = await prepareCodexDesktopQueue(input, {
    platform: "win32", findOwner: async () => owner,
    openOwner: async () => assert.fail("must not wake"),
    run: async (_exe, args) => {
      if (args.includes("--help")) return { stdout: "Usage: codex queue --thread --message" };
      if (enqueueFails) throw new Error("enqueue failed");
      writes++;
      return { stdout: "" };
    }
  });
  await assert.rejects(submit(() => {}), /enqueue failed/);
  enqueueFails = false;
  await assert.rejects(submit(() => { if (writes) throw new Error("authorization revoked"); }), /authorization revoked/);
  assert.equal(writes, 1);
});

test("Windows accepts the same sessions directory with an extended-length prefix", { skip: process.platform !== "win32" }, async () => {
  const fixture = { platform: "win32", findOwner: async () => owner,
    openOwner: async () => {}, run: async () => ({ stdout: "Usage: codex queue --thread --message" }) };
  const prepare = (rolloutPath: string) => prepareCodexDesktopQueue({ ...input, rolloutPath }, fixture);
  assert.equal(typeof await prepare(path.toNamespacedPath(input.rolloutPath)), "function");
  await assert.rejects(prepare(path.toNamespacedPath(path.join(os.homedir(), ".codex", "sessions-other", "task.jsonl"))), /original task/);
});
