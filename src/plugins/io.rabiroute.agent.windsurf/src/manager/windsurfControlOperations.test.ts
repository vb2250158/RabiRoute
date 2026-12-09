import assert from "node:assert/strict";
import test from "node:test";
import type { ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import { createWindsurfControlOperations } from "./windsurfControlOperations.js";

/** Handler-level assertions; the HTTP boundary itself belongs to the shared route registry. */
function input(body: unknown, signal?: AbortSignal): ApiOperationInput {
  return {
    request: {} as never,
    response: {} as never,
    url: new URL("http://127.0.0.1/api/agent/windsurf-open"),
    path: {},
    query: {},
    body,
    ...(signal ? { signal } : {})
  } as unknown as ApiOperationInput;
}

function fixture() {
  const opened: Array<{ executable?: string; workspace?: string }> = [];
  const operations = createWindsurfControlOperations({
    getWindsurfStatus: async () => ({ installed: true, capabilities: { canDeliverPrompt: false, maturity: "stub" } }),
    openWindsurf: request => {
      opened.push(request);
      return { ok: true, mode: "desktop", target: request.executable ?? "Windsurf", message: "launch attempted" };
    }
  });
  return { opened, operations };
}

test("the package publishes exactly a read status and an editor-open contract", () => {
  const { operations } = fixture();
  assert.deepEqual(operations.map(operation => operation.contract.operationId), [
    "manager.agent.windsurf.status",
    "manager.agent.windsurf.open"
  ]);
  assert.deepEqual(operations.map(operation => operation.contract.method), ["GET", "POST"]);
  assert.deepEqual(operations.map(operation => operation.contract.pathTemplate), [
    "/api/agent/windsurf-status",
    "/api/agent/windsurf-open"
  ]);
  // No delivery, session or turn endpoint exists for a handoff-only adapter.
  for (const operation of operations) {
    assert.equal(operation.contract.exposure, "public");
    assert.equal(operation.contract.transport, "http");
  }
});

test("status returns the native report without mutating anything", async () => {
  const { operations, opened } = fixture();
  const result = await operations[0].handler(input(undefined));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { installed: true, capabilities: { canDeliverPrompt: false, maturity: "stub" } });
  assert.equal(opened.length, 0);
});

test("status failures become a 500 with the native error text", async () => {
  const operations = createWindsurfControlOperations({
    getWindsurfStatus: async () => { throw new Error("probe failed"); },
    openWindsurf: () => ({ ok: true })
  });
  const result = await operations[0].handler(input(undefined));
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { ok: false, error: "probe failed" });
});

test("open forwards only trimmed string fields and reports the launch attempt", async () => {
  const { operations, opened } = fixture();
  const result = await operations[1].handler(input({ executable: "/opt/Windsurf", workspace: "C:\\work", extra: 1 }));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, mode: "desktop", target: "/opt/Windsurf", message: "launch attempted" });
  assert.deepEqual(opened, [{ executable: "/opt/Windsurf", workspace: "C:\\work" }]);
});

test("open ignores non-string fields instead of failing the request", async () => {
  const { operations, opened } = fixture();
  assert.equal((await operations[1].handler(input({ executable: 1, workspace: false }))).status, 200);
  assert.deepEqual(opened, [{}]);
  assert.equal((await operations[1].handler(input(undefined))).status, 200);
  assert.deepEqual(opened, [{}, {}]);
});

test("an aborted request never reaches the editor launcher", async () => {
  const { operations, opened } = fixture();
  const controller = new AbortController();
  controller.abort();
  const result = await operations[1].handler(input({ executable: "/opt/Windsurf" }, controller.signal));
  assert.equal(result.status, 500);
  assert.equal((result.body as { ok: boolean }).ok, false);
  assert.equal(opened.length, 0);
});
