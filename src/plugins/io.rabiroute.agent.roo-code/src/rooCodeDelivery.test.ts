import assert from "node:assert/strict";
import test from "node:test";
import { deliverRooCodeMessage, readRooCodeDeliveryEnv, type RooCodeDeliveryDeps } from "./rooCodeDelivery.js";
import type { RooCodeSessionList } from "./rooCodeSessions.js";

const UUID_A = "018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d87";
const UUID_B = "018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d88";
const CREATE_UUID = "018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d89";
const WORKSPACE = "/work/repo";

function list(records: RooCodeSessionList["records"]): RooCodeSessionList {
  return { workspace: WORKSPACE, records };
}

function deps(options: Readonly<{
  records?: RooCodeSessionList["records"];
  listed?: boolean;
  error?: string;
}> = {}): { deps: RooCodeDeliveryDeps; calls: Array<{ message: string; sessionId?: string; sessionReason?: string; workspace?: string }> } {
  const calls: Array<{ message: string; sessionId?: string; sessionReason?: string; workspace?: string }> = [];
  return {
    calls,
    deps: {
      readSessions: async () => (options.listed === false
        ? { ok: false as const, error: options.error ?? "roo 未安装" }
        : { ok: true as const, list: list(options.records ?? []) }),
      deliver: async (message, deliverOptions) => {
        calls.push({ message, ...deliverOptions });
        return {
          sessionId: deliverOptions.sessionId ?? CREATE_UUID,
          sessionReason: deliverOptions.sessionReason ?? "created"
        };
      }
    }
  };
}

test("读取投递环境：ID / 名称 / 工作目录来自 Route 字段映射后的环境变量", () => {
  assert.deepEqual(
    readRooCodeDeliveryEnv({ ROO_SESSION_ID: ` ${UUID_A} `, ROO_SESSION_NAME: " 任务一 ", ROO_CWD: " /w " }),
    { sessionId: UUID_A, sessionName: "任务一", workspace: "/w" }
  );
  assert.deepEqual(readRooCodeDeliveryEnv({}), { sessionId: "", sessionName: "", workspace: "" });
});

test("没有保存目标时直接新建，并回报新建得到的会话 ID", async () => {
  const { deps: d, calls } = deps();
  const outcome = await deliverRooCodeMessage("hello", { env: { ROO_CWD: WORKSPACE }, deps: d });
  assert.deepEqual(outcome, { mode: "create", reason: "新建任务", sessionId: CREATE_UUID });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionId, undefined);
});

test("有效会话 ID 直接续接，名称与工作目录不能否定它", async () => {
  const { deps: d, calls } = deps({
    records: [{ sessionId: UUID_A, name: "任务一", workspace: WORKSPACE, updatedAt: "", updatedAtMs: 1, mode: "", status: "", userNamed: false }]
  });
  const outcome = await deliverRooCodeMessage("hello", {
    env: { ROO_CWD: WORKSPACE, ROO_SESSION_ID: UUID_A, ROO_SESSION_NAME: "完全不同的名字" },
    deps: d
  });
  assert.deepEqual(outcome, { mode: "resume", reason: "按已保存的会话 ID", sessionId: UUID_A });
  assert.equal(calls[0].sessionId, UUID_A);
  assert.equal(calls[0].sessionReason, "id");
});

test("列表不可读但存在保存 ID：按原 ID 续接，不静默新建", async () => {
  const { deps: d, calls } = deps({ listed: false, error: "roo list sessions 退出码 1" });
  const outcome = await deliverRooCodeMessage("hello", {
    env: { ROO_CWD: WORKSPACE, ROO_SESSION_ID: UUID_A },
    deps: d
  });
  assert.deepEqual(outcome, { mode: "resume", reason: "按已保存的会话 ID", sessionId: UUID_A });
  assert.equal(calls[0].sessionId, UUID_A);
});

test("列表不可读且只有名称：抛出可行动错误，不猜目标", async () => {
  const { deps: d, calls } = deps({ listed: false, error: "roo 未安装" });
  await assert.rejects(
    () => deliverRooCodeMessage("hello", { env: { ROO_CWD: WORKSPACE, ROO_SESSION_NAME: "任务一" }, deps: d }),
    /无法读取 Roo Code 会话列表/
  );
  assert.equal(calls.length, 0);
});

test("只配置名称时按工作目录续接同名的唯一最新会话", async () => {
  const { deps: d, calls } = deps({
    records: [
      { sessionId: UUID_A, name: "任务一", workspace: WORKSPACE, updatedAt: "", updatedAtMs: 10, mode: "", status: "", userNamed: false },
      { sessionId: UUID_B, name: "任务一", workspace: WORKSPACE, updatedAt: "", updatedAtMs: 20, mode: "", status: "", userNamed: false }
    ]
  });
  const outcome = await deliverRooCodeMessage("hello", {
    env: { ROO_CWD: WORKSPACE, ROO_SESSION_NAME: "任务一" },
    deps: d
  });
  assert.equal(outcome.mode, "resume");
  assert.equal(outcome.reason, "按保存的名称 + 工作目录");
  assert.equal(calls[0].sessionId, UUID_B);
});

test("最新时间并列时报告 ambiguous 并给出候选 ID", async () => {
  const tie = 30;
  const { deps: d, calls } = deps({
    records: [
      { sessionId: UUID_A, name: "任务一", workspace: WORKSPACE, updatedAt: "", updatedAtMs: tie, mode: "", status: "", userNamed: false },
      { sessionId: UUID_B, name: "任务一", workspace: WORKSPACE, updatedAt: "", updatedAtMs: tie, mode: "", status: "", userNamed: false }
    ]
  });
  await assert.rejects(
    () => deliverRooCodeMessage("hello", { env: { ROO_CWD: WORKSPACE, ROO_SESSION_NAME: "任务一" }, deps: d }),
    (error: Error) => {
      assert.match(error.message, /并列匹配到多个 Roo Code 会话/);
      assert.match(error.message, new RegExp(UUID_A));
      assert.match(error.message, new RegExp(UUID_B));
      return true;
    }
  );
  assert.equal(calls.length, 0);
});

test("保存的 ID 不是 UUID 时给出明确错误（CLI 只接受 UUID）", async () => {
  const { deps: d, calls } = deps();
  await assert.rejects(
    () => deliverRooCodeMessage("hello", { env: { ROO_CWD: WORKSPACE, ROO_SESSION_ID: "rabi-thread-1" }, deps: d }),
    /不是 UUID/
  );
  assert.equal(calls.length, 0);
});

test("当前列表缺少保存 ID 时继续交给原生 CLI，不用同名替换", async () => {
  const { deps: d, calls } = deps({
    records: [{ sessionId: UUID_A, name: "任务一", workspace: WORKSPACE, updatedAt: "", updatedAtMs: 1, mode: "", status: "", userNamed: false }]
  });
  const outcome = await deliverRooCodeMessage("hello", {
    env: { ROO_CWD: WORKSPACE, ROO_SESSION_ID: UUID_B, ROO_SESSION_NAME: "任务一" },
    deps: { ...d, readSessions: async () => assert.fail("已明确 ID 时无需枚举会话") }
  });
  assert.deepEqual(outcome, { mode: "resume", reason: "按已保存的会话 ID", sessionId: UUID_B });
  assert.equal(calls[0].sessionId, UUID_B);
  assert.equal(calls.length, 1);
});

test("本轮指定的会话和目录优先，并保留原生会话找不到的错误", async () => {
  const nativeError = new Error("当前工作区没有该 Roo Code 会话");
  await assert.rejects(() => deliverRooCodeMessage("hello", {
    env: { ROO_CWD: WORKSPACE, ROO_SESSION_ID: UUID_A, ROO_SESSION_NAME: "任务一" },
    sessionId: UUID_B,
    workspace: "/work/second",
    deps: { deliver: async (_message, options) => {
      assert.deepEqual(options, { sessionId: UUID_B, sessionReason: "id", workspace: "/work/second" });
      throw nativeError;
    } }
  }), nativeError);
});

test("指定名称没有匹配时提示重选或明确清空后新建", async () => {
  const { deps: d, calls } = deps();
  await assert.rejects(() => deliverRooCodeMessage("hello", {
    env: { ROO_CWD: WORKSPACE, ROO_SESSION_NAME: "任务一" }, deps: d
  }), /找不到名为「任务一」.*清空/);
  assert.equal(calls.length, 0);
});
