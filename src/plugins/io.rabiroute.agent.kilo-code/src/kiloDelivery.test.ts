import assert from "node:assert/strict";
import test from "node:test";
import { deliverKiloMessage } from "./kiloDelivery.js";
import { parseKiloSessionListJson, type KiloSessionRecord } from "./kiloSessions.js";
import type { KiloSessionListResult } from "./kiloCli.js";

function records(entries: Array<Record<string, unknown>>): KiloSessionRecord[] {
  const parsed = parseKiloSessionListJson(JSON.stringify(entries.map(entry => ({
    updated: 1_700_000_000_000,
    directory: "G:\\work\\app",
    status: { type: "idle" },
    ...entry
  }))));
  assert.ok(parsed);
  return parsed;
}

const ok = (rows: readonly KiloSessionRecord[]): KiloSessionListResult => ({ ok: true, records: rows });
const failed: KiloSessionListResult = { ok: false, error: "kilo session list 退出码 1：boom" };

type Call = { message: string; options: Readonly<{ sessionId?: string; title?: string; cwd?: string }> };

function harness(list: KiloSessionListResult) {
  const calls: Call[] = [];
  const deps = {
    listSessions: async () => list,
    deliver: async (message: string, options: Readonly<{ sessionId?: string; title?: string; cwd?: string }>) => {
      calls.push({ message, options });
    }
  };
  return { calls, deps };
}

test("无保存目标：直接新建一次，不查列表", async () => {
  const { calls, deps } = harness(failed);
  const outcome = await deliverKiloMessage("hello", { env: { KILO_CWD: "G:\\work\\app" }, deps });
  assert.deepEqual(outcome, { mode: "create", reason: "no-id", sessionId: "", workspace: "G:\\work\\app", sessionLookup: "ok" });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { message: "hello", options: { cwd: "G:\\work\\app" } });
});

test("列表读不到但保存了 ID：仍然续接该 ID，不制造第二个会话", async () => {
  const { calls, deps } = harness(failed);
  const outcome = await deliverKiloMessage("hi", {
    env: { KILO_SESSION_ID: "ses_saved", KILO_CWD: "G:\\work\\app" },
    deps
  });
  assert.equal(outcome.mode, "resume");
  assert.equal(outcome.reason, "id-unverified");
  assert.equal(outcome.sessionId, "ses_saved");
  assert.equal(outcome.sessionLookup, "degraded");
  assert.deepEqual(calls[0].options, { sessionId: "ses_saved", cwd: "G:\\work\\app" });
});

test("列表读不到且只有名称：可行动报错，不猜也不新建", async () => {
  const { calls, deps } = harness(failed);
  await assert.rejects(
    () => deliverKiloMessage("hi", { env: { KILO_SESSION_NAME: "日报", KILO_CWD: "G:\\work\\app" }, deps }),
    (error: any) => {
      assert.equal(error.code, "lookup-failed");
      assert.match(error.message, /无法读取 Kilo Code 会话列表/);
      return true;
    }
  );
  assert.equal(calls.length, 0);
});

test("保存的 ID 有效：续接该会话，并采用会话自己的目录", async () => {
  const rows = records([{ id: "ses_target", title: "旧标题", directory: "G:\\work\\real-project" }]);
  const { calls, deps } = harness(ok(rows));
  const outcome = await deliverKiloMessage("hi", {
    env: { KILO_SESSION_ID: "ses_target", KILO_CWD: "G:\\work\\configured" },
    deps
  });
  assert.deepEqual(outcome, {
    mode: "resume",
    reason: "id",
    sessionId: "ses_target",
    workspace: "G:\\work\\real-project",
    sessionLookup: "degraded"
  });
  assert.deepEqual(calls[0].options, { sessionId: "ses_target", cwd: "G:\\work\\real-project" });
});

test("列表缺少已绑定 ID 时，仍由原生 CLI 对原 ID 作答", async () => {
  const rows = records([
    { id: "older", title: "日报", updated: 1_000 },
    { id: "newer", title: "日报", updated: 9_000 }
  ]);
  const { calls, deps } = harness(ok(rows));
  const outcome = await deliverKiloMessage("hi", {
    env: { KILO_SESSION_ID: "ses_gone", KILO_SESSION_NAME: "日报", KILO_CWD: "G:\\work\\app" },
    deps
  });
  assert.equal(outcome.mode, "resume");
  assert.equal(outcome.sessionId, "ses_gone");
  assert.equal(outcome.reason, "id-unverified");
  assert.equal(outcome.sessionLookup, "degraded");
  assert.deepEqual(calls.map(call => call.options), [{ sessionId: "ses_gone", cwd: "G:\\work\\app" }]);
});

test("最新时间并列：停下来要求填完整 ID，不按顺序猜", async () => {
  const rows = records([
    { id: "a", title: "同名", updated: 5_000 },
    { id: "b", title: "同名", updated: 5_000 }
  ]);
  const { calls, deps } = harness(ok(rows));
  await assert.rejects(
    () => deliverKiloMessage("hi", { env: { KILO_SESSION_NAME: "同名", KILO_CWD: "G:\\work\\app" }, deps }),
    (error: any) => {
      assert.equal(error.code, "session-ambiguous");
      assert.deepEqual(error.candidates, ["a", "b"]);
      return true;
    }
  );
  assert.equal(calls.length, 0);
});

test("零匹配：只在这里新建一次，并把保存的名称作为会话标题", async () => {
  const { calls, deps } = harness(ok(records([])));
  const outcome = await deliverKiloMessage("hi", {
    env: { KILO_SESSION_NAME: "日报", KILO_CWD: "G:\\work\\app" },
    deps
  });
  assert.deepEqual(outcome, { mode: "create", reason: "no-id", sessionId: "", workspace: "G:\\work\\app", sessionLookup: "ok" });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].options, { title: "日报", cwd: "G:\\work\\app" });
});

test("请求显式指定的会话优先于环境变量，用于本轮投递目录切换", async () => {
  const rows = records([{ id: "ses_env", title: "env" }, { id: "ses_request", title: "request", directory: "G:\\work\\req" }]);
  const { calls, deps } = harness(ok(rows));
  const outcome = await deliverKiloMessage("hi", {
    env: { KILO_SESSION_ID: "ses_env", KILO_CWD: "G:\\work\\app" },
    request: { sessionId: "ses_request", workspace: "G:\\work\\req" },
    deps
  });
  assert.equal(outcome.sessionId, "ses_request");
  assert.deepEqual(calls[0].options, { sessionId: "ses_request", cwd: "G:\\work\\req" });
});
