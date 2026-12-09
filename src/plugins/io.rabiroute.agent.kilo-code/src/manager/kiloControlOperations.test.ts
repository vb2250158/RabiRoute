import assert from "node:assert/strict";
import test from "node:test";
import { createKiloControlOperations } from "./kiloControlOperations.js";

const context = {
  getKiloStatus: async () => ({ installed: true, sessionCount: 2 }),
  openKiloIde: (request: Readonly<{ executable?: string; folder?: string }>) => ({
    ok: true,
    mode: "desktop",
    target: request.executable ?? "code",
    message: `folder=${request.folder ?? ""}`
  })
};

test("控制操作只发布两个只读/外部动作，路径与 operationId 稳定", () => {
  const operations = createKiloControlOperations(context);
  assert.equal(operations.length, 2);
  assert.deepEqual(
    operations.map(operation => operation.contract.operationId),
    ["manager.agent.kilo-code.status", "manager.agent.kilo-code.open-ide"]
  );
  assert.deepEqual(
    operations.map(operation => `${operation.contract.method} ${operation.contract.pathTemplate}`),
    ["GET /api/agent/kilo-status", "POST /api/agent/kilo-open-ide"]
  );
  for (const operation of operations) {
    assert.notEqual(operation.contract.effects.mode, "mutate", "状态与打开 IDE 都不写业务数据");
  }
});

test("status 处理器返回真实状态体", async () => {
  const [status] = createKiloControlOperations(context);
  const result = await status.handler({} as never);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { installed: true, sessionCount: 2 });
});

test("open-ide 处理器只透传显式字段", async () => {
  const [, openIde] = createKiloControlOperations(context);
  const result = await openIde.handler({ body: { folder: "G:\\work\\app", ignored: 1 } } as never);
  assert.equal(result.status, 200);
  assert.equal((result.body as { message: string }).message, "folder=G:\\work\\app");

  const empty = await openIde.handler({ body: {} } as never);
  assert.equal((empty.body as { message: string }).message, "folder=");
});

test("已取消的请求不再执行动作，返回可读错误体", async () => {
  const [status, openIde] = createKiloControlOperations(context);
  const controller = new AbortController();
  controller.abort();
  const signal = controller.signal;
  // The handler checks the caller's abort signal before touching the platform, and
  // reports it through the same error body an HTTP caller already understands.
  const cancelledStatus = await status.handler({ signal } as never);
  assert.equal(cancelledStatus.status, 500);
  assert.match(JSON.stringify(cancelledStatus.body), /abort/i);
  const cancelledOpen = await openIde.handler({ signal, body: {} } as never);
  assert.equal(cancelledOpen.status, 500);
  assert.match(JSON.stringify(cancelledOpen.body), /abort/i);
});

test("处理器把异常转成 500 与可读错误，而不是抛出到 HTTP 层", async () => {
  const operations = createKiloControlOperations({
    getKiloStatus: async () => { throw new Error("discovery exploded"); },
    openKiloIde: () => { throw new Error("open exploded"); }
  });
  const status = await operations[0].handler({} as never);
  assert.equal(status.status, 500);
  assert.match(JSON.stringify(status.body), /discovery exploded/);
  const open = await operations[1].handler({ body: {} } as never);
  assert.equal(open.status, 500);
  assert.match(JSON.stringify(open.body), /open exploded/);
});
