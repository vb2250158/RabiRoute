import test from "node:test";
import assert from "node:assert/strict";
import { createExternalModelOperations } from "./externalModelOperations.mjs";

test("the authenticated job view lists only the current key, with stable paging and private queue counts", async () => {
  const id = index => "2c399856-0741-47cd-b550-" + String(index).padStart(12, "0");
  const model = "local-model";
  const record = (index, status, externalModelKeyId, extra) => ({
    id: id(index), model, status, externalModelKeyId, computeOnly: true,
    createdAt: "2026-01-01T00:00:00.000Z", ...extra,
  });
  const jobs = [
    record(1, "failed", "a"), record(2, "succeeded", "a"),
    record(3, "queued", "a"), record(4, "running", "b"),
    record(5, "succeeded", "b"), record(6, "running", "a", { progressValue: 3, progressMax: 8 }),
    record(7, "queued", undefined), record(8, "queued", "a", { computeOnly: false }),
  ];
  const { operations } = createExternalModelOperations({
    owner: { result: async (_, __, run) => ({ status: 200, body: await run() }) },
    service: { jobs: new Map(jobs.map(job => [job.id, job])),
      view: job => ({ ...job, videoUrl: job.status === "succeeded" ? "/internal-media" : undefined }) },
    catalog: { models: [{ id: model }] },
    contracts: { requests: { command: {} } },
    keys: { authenticate: async token => token && { id: token, active: () => true } },
    prefix: "/api/model-inference/v1", assertReady() {},
  });
  const operation = operations.find(row => row.contract.operationId.endsWith(".models"));
  const get = (authorization, query) => operation.handler({ request: { headers: { authorization } }, query: { view: "jobs", ...query } });
  assert.equal((await get(undefined)).status, 401);
  const first = (await get("a", { status: "finished", limit: "1" })).body;
  assert.deepEqual(first.jobs.map(job => job.id), [id(2)]);
  assert.equal(first.jobs[0].content, "videos/" + id(2) + "/content");
  assert.ok(!JSON.stringify(first).includes("/internal-media"));
  assert.ok(!Object.hasOwn(first.jobs[0], "externalModelKeyId"));
  assert.deepEqual([first.queued, first.running], [1, 1]);
  const second = (await get("a", { status: "finished", limit: "1", cursor: first.nextCursor })).body;
  assert.deepEqual(second.jobs.map(job => job.id), [id(1)]);
  assert.equal(second.nextCursor, null);
  const active = (await get("a", { status: "active" })).body;
  assert.deepEqual(active.jobs.map(job => job.id), [id(6), id(3)]);
  assert.equal(active.jobs[0].progressValue, 3);
  assert.deepEqual((await get("b")).body.jobs.map(job => job.id), [id(5), id(4)]);
  await assert.rejects(get("a", { cursor: "invalid" }), { status: 400 });
});
