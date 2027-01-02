import assert from "node:assert/strict";
import test from "node:test";
import type { AgentOperationInvoker } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { compileApiContract, type ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import { createQuotaReader, normalizeAntigravityQuota, quotaOperation } from "./quota.js";

const native = {
  status: "SUCCESS", response: "private", conversation_id: "private", num_turns: 0,
  command: { name: "usage", data: { groups: [
    { name: "Gemini Models", description: "private", buckets: [
      { window: "weekly", remaining_fraction: 0.83, reset_time: "2027-01-09T04:27:01Z" },
      { window: "5h", remaining_fraction: 0, reset_time: "invalid" },
      { window: "5h", remaining_fraction: -1 },
      { window: "weekly", remaining_fraction: 2 },
      { window: "weekly", remaining_fraction: "0.5" }
    ] },
    { name: "Claude and GPT models", buckets: [{ window: "5h", remaining_fraction: 1 }] },
    { name: "private", buckets: [{ window: "5h", remaining_fraction: 0.9 }] }
  ] } }
};
const quota = { groups: [
  { name: "Gemini Models", buckets: [
    { windowMinutes: 300, remainingFraction: 0, resetsAt: null },
    { windowMinutes: 10080, remainingFraction: 0.83, resetsAt: "2027-01-09T04:27:01.000Z" }
  ] },
  { name: "Claude and GPT models", buckets: [{ windowMinutes: 300, remainingFraction: 1, resetsAt: null }] }
] };

test("normalizes native usage with zero and missing reset, excluding untrusted and invalid fields", () => {
  assert.deepEqual(normalizeAntigravityQuota(native), quota);
  assert.throws(() => normalizeAntigravityQuota({ ...native, status: "ERROR" }), /unavailable/);
  assert.throws(() => normalizeAntigravityQuota({ ...native, command: { ...native.command, name: "models" } }), /unavailable/);
  assert.deepEqual(normalizeAntigravityQuota({ ...native, command: { name: "usage", data: { groups: [] } } }), { groups: [] });
});

test("coalesces quota reads and manual refresh, expires data and briefly backs off failures", async () => {
  let clock = 1;
  let calls = 0;
  const reader = createQuotaReader(new AbortController().signal, async () => {
    if (++calls === 3) throw Error("private");
    return quota;
  }, () => clock);
  const canceled = new AbortController();
  const first = reader.read(false, canceled.signal);
  const second = reader.read(true);
  canceled.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.deepEqual(await second, quota);
  await reader.read();
  assert.equal(calls, 1);
  await reader.read(true);
  assert.equal(calls, 2);
  clock += 60_000;
  await assert.rejects(reader.read(), /quota unavailable/);
  await assert.rejects(reader.read(), /quota unavailable/);
  assert.equal(calls, 3);
  clock += 10_000;
  await reader.read();
  assert.equal(calls, 4);
});

test("both owner retirement and disposal stop and join the active quota reader", async () => {
  for (const retire of [true, false]) {
    const owner = new AbortController();
    let cleaned = false;
    const reader = createQuotaReader(owner.signal, async signal => {
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      cleaned = true;
      return quota;
    });
    const failed = assert.rejects(reader.read());
    if (retire) owner.abort();
    await reader.drain();
    assert.equal(cleaned, true);
    await failed;
    await assert.rejects(reader.read(), { name: "AbortError" });
  }
});

function request() {
  return { request: { headers: { host: "127.0.0.1:1234" }, socket: { remoteAddress: "127.0.0.1" } },
    query: { refresh: "1" } } as unknown as ApiOperationInput;
}

test("quota operation enforces admission, filters shared groups and hides CLI errors", async () => {
  const calls: string[] = [];
  const invoke: AgentOperationInvoker = async <T>(op: string, payload: unknown) => {
    calls.push(op);
    if (op === "models.list") return { models: [{ id: "gemini-x" }, { id: "claude-x" }] } as T;
    assert.deepEqual(payload, { refresh: "1" });
    return quota as T;
  };
  const operation = quotaOperation(invoke, () => (kind, id) => kind === "llm" && id === "cli:antigravityCli:gemini-x");
  compileApiContract(operation);
  assert.equal(operation.contract.pathTemplate, "/api/agent-adapters/antigravityCli/quota");
  const foreign = request();
  foreign.request.headers.origin = "https://example.test";
  assert.equal((await operation.handler(foreign)).status, 403);
  assert.deepEqual(calls, []);
  assert.equal((await quotaOperation(invoke, () => () => false).handler(request())).status, 403);
  assert.deepEqual(calls, ["models.list"]);
  const shared = await operation.handler(request());
  assert.deepEqual(shared.body, { code: 0, data: { groups: [quota.groups[0]] } });
  assert.deepEqual(calls, ["models.list", "models.list", "quota.read"]);
  const local = await quotaOperation(invoke, undefined).handler(request());
  assert.deepEqual(local.body, { code: 0, data: quota });
  assert.equal(local.headers?.["Cache-Control"], "private, no-store");
  const failed = await quotaOperation(async () => { throw Error("private"); }, undefined).handler(request());
  assert.equal(failed.status, 503);
  assert.deepEqual(failed.body, { code: -1 });
});
