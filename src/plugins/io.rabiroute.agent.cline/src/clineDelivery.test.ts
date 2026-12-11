import assert from "node:assert/strict";
import test from "node:test";
import { deliverClineMessage } from "./clineDelivery.js";
import type { ClineHistoryRecord } from "./clineSessions.js";

function record(sessionId: string, overrides: Partial<ClineHistoryRecord> = {}): ClineHistoryRecord {
  return {
    sessionId,
    name: sessionId,
    workspace: "C:\\work\\repo-a",
    updatedAt: "2026-12-01T00:00:00.000Z",
    updatedAtMs: Date.parse("2026-12-01T00:00:00.000Z"),
    status: "completed",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    isSubagent: false,
    userNamed: false,
    ...overrides
  };
}

type Sent = { message: string; sessionId?: string };

function harness(input: Readonly<{ records?: ClineHistoryRecord[]; historyError?: string }>) {
  const sent: Sent[] = [];
  const deps = {
    readHistory: async () => {
      if (input.historyError) return { ok: false as const, error: input.historyError };
      return { ok: true as const, records: input.records ?? [] };
    },
    deliver: async (message: string, options: Readonly<{ sessionId?: string }>) => {
      sent.push({ message, ...(options.sessionId ? { sessionId: options.sessionId } : {}) });
    }
  };
  return { sent, deps };
}

test("未保存会话：一次创建型投递，不带 --id", async () => {
  const { sent, deps } = harness({ records: [] });
  const outcome = await deliverClineMessage("你好", { env: { CLINE_CWD: "C:\\work\\repo-a" }, deps });
  assert.equal(outcome.mode, "create");
  assert.equal(outcome.reason, "no-id");
  assert.deepEqual(sent, [{ message: "你好" }]);
});

test("保存的会话 ID 仍然存在：直接续接同一个会话", async () => {
  const { sent, deps } = harness({ records: [record("sess-1", { name: "旧名字" })] });
  const outcome = await deliverClineMessage("第二条消息", {
    env: { CLINE_SESSION_ID: "sess-1", CLINE_SESSION_NAME: "旧名字", CLINE_CWD: "C:\\work\\repo-a" },
    deps
  });
  assert.equal(outcome.mode, "resume");
  assert.equal(outcome.reason, "id");
  assert.equal(outcome.sessionId, "sess-1");
  assert.deepEqual(sent, [{ message: "第二条消息", sessionId: "sess-1" }]);
});

test("名称与目录只解析历史名称绑定", async () => {
  const { sent, deps } = harness({
    records: [
      record("old", { name: "任务一", updatedAtMs: Date.parse("2026-11-01T00:00:00.000Z") }),
      record("new", { name: "任务一", updatedAtMs: Date.parse("2026-12-05T00:00:00.000Z") })
    ]
  });
  const outcome = await deliverClineMessage("继续", {
    env: { CLINE_SESSION_NAME: "任务一", CLINE_CWD: "C:\\work\\repo-a" },
    deps
  });
  assert.equal(outcome.mode, "resume");
  assert.equal(outcome.reason, "name");
  assert.equal(outcome.sessionId, "new");
  assert.deepEqual(sent, [{ message: "继续", sessionId: "new" }]);
});

test("名称零匹配时创建新会话，而不是复用别的同名任务", async () => {
  const { sent, deps } = harness({ records: [record("other", { name: "别的任务" })] });
  const outcome = await deliverClineMessage("新任务", {
    env: { CLINE_SESSION_NAME: "不存在的名字", CLINE_CWD: "C:\\work\\repo-a" },
    deps
  });
  assert.equal(outcome.mode, "create");
  assert.equal(outcome.reason, "no-id");
  assert.deepEqual(sent, [{ message: "新任务" }]);
});

test("最新时间并列时拒绝猜测并说明要填完整 ID", async () => {
  const tie = Date.parse("2026-12-05T00:00:00.000Z");
  const { sent, deps } = harness({
    records: [record("a", { name: "任务一", updatedAtMs: tie }), record("b", { name: "任务一", updatedAtMs: tie })]
  });
  await assert.rejects(
    () => deliverClineMessage("继续", { env: { CLINE_SESSION_NAME: "任务一", CLINE_CWD: "C:\\work\\repo-a" }, deps }),
    /并列匹配到多个 Cline 会话/
  );
  assert.equal(sent.length, 0);
});

test("历史读取失败但有完整 ID：仍按该 ID 续接，不新建会话", async () => {
  const { sent, deps } = harness({ historyError: "cline history 退出码 1：boom" });
  const outcome = await deliverClineMessage("续接", {
    env: { CLINE_SESSION_ID: "sess-9", CLINE_CWD: "C:\\work\\repo-a" },
    deps
  });
  assert.equal(outcome.mode, "resume");
  assert.equal(outcome.reason, "id");
  assert.deepEqual(sent, [{ message: "续接", sessionId: "sess-9" }]);
});

test("原生拒绝绑定 ID 后不会根据旧名称重试或新建", async () => {
  const calls: Array<string | undefined> = [];
  await assert.rejects(deliverClineMessage("继续", {
    env: { CLINE_SESSION_ID: "removed", CLINE_SESSION_NAME: "项目任务" },
    deps: {
      readHistory: async () => { throw new Error("精确 ID 不需要读取列表"); },
      deliver: async (_message, options) => {
        calls.push(options.sessionId);
        throw new Error("原会话不存在");
      }
    }
  }), /原会话不存在/);
  assert.deepEqual(calls, ["removed"]);
});

test("历史读取失败且只有名称：报错而不是偷偷新建会话", async () => {
  const { sent, deps } = harness({ historyError: "cline history 退出码 1：boom" });
  await assert.rejects(
    () => deliverClineMessage("续接", { env: { CLINE_SESSION_NAME: "任务一", CLINE_CWD: "C:\\work\\repo-a" }, deps }),
    /无法读取 Cline 会话列表/
  );
  assert.equal(sent.length, 0);
});
