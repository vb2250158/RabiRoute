import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createFixtureHostWorkbenchProcessRetirement, createWorkbenchHostProcessRecovery } from "./hostWorkbenchProcessRetirement.js";

const reference = {
  generation: "00000000000000000000000000000001",
  machineId: "fixture-host",
  attemptId: "10000000-0000-4000-8000-000000000001",
  leaseId: "20000000-0000-4000-8000-000000000001",
  startedAt: "2025-06-01T23:55:37.407Z",
};
const identity = { applicationGenerationId: "00000000000000000000000000000002", controlToken: "fixture-unused-token" };
const failure = {
  schemaVersion: 1, timestamp: "2025-06-01T23:59:52.0009028+00:00", phase: "failure_detected",
  operationId: "90000000000000000000000000000001", actorKind: "host-runtime", operation: "restart",
  reason: "manager-unhealthy:fixture", requestedGenerationId: reference.generation, activeGenerationId: null,
  result: "recovering", resultState: "stopping",
};
const stopped = { ...failure, phase: "generation_stopped", resultState: "stopped", timestamp: "2025-06-02T00:00:01.8732980+00:00" };
const line = (row: unknown) => JSON.stringify(row) + "\n";

async function fixture(t: TestContext) {
  const stateRoot = await mkdtemp(path.join(os.tmpdir(), "host-workbench-retirement-"));
  t.after(() => rm(stateRoot, { recursive: true, force: true }));
  const root = path.join(stateRoot, "logs", "host");
  await mkdir(root, { recursive: true });
  const put = (day: string, content: string) => writeFile(path.join(root, `lifecycle-audit-${day}.jsonl`), content);
  const options = { stateRoot, identity, machineId: reference.machineId };
  return { root, put, options, query: createFixtureHostWorkbenchProcessRetirement(options) };
}

test("original Host Job stop across UTC audit dates yields a stable, bounded lease receipt without an exit code", async t => {
  const f = await fixture(t);
  await f.put("20250601", line(failure));
  await f.put("20250602", "{torn-old-row}\n" + line(stopped) + "{incomplete-tail}");
  const expected = { ...reference, kind: "host_generation_job_empty", hostOperationId: stopped.operationId, stoppedAt: stopped.timestamp };
  assert.deepEqual(await f.query(reference), expected);
  assert.deepEqual(await f.query(reference), expected);
});

test("foreign owner, incomplete audit, mismatched generation/operation, bad order and bare completion stay unresolved", async t => {
  const f = await fixture(t);
  await f.put("20250601", line(failure));
  for (const rejected of [
    { ...stopped, operationId: "90000000000000000000000000000002" },
    { ...stopped, operation: "reset-instance-identity" },
    { ...stopped, actorKind: "host-cli" },
    { ...stopped, phase: "completed" },
    { ...stopped, resultState: "faulted" },
    { ...stopped, activeGenerationId: reference.generation },
    { ...stopped, requestedGenerationId: identity.applicationGenerationId },
    { ...stopped, timestamp: "2025-06-01T23:59:51Z" },
    { ...stopped, reason: "unrelated-restart" },
  ]) {
    await f.put("20250602", line(rejected));
    assert.equal(await f.query(reference), undefined, JSON.stringify(rejected));
  }
  await f.put("20250602", JSON.stringify(stopped));
  assert.equal(await f.query(reference), undefined, "a non-committed partial tail is not a receipt");
  await appendFile(path.join(f.root, "lifecycle-audit-20250602.jsonl"), "\n");
  assert.ok(await f.query(reference), "a subsequent lookup can read the Host's completed line");
  await f.put("20250601", line({ ...failure, phase: "requested" }));
  assert.equal(await f.query(reference), undefined, "a lone stopped row does not prove the original restart chain");
});

test("live generation, unhosted manager and invalid local lease references do not use old audit evidence", async t => {
  const f = await fixture(t);
  await f.put("20250601", line(failure));
  await f.put("20250602", line(stopped));
  assert.equal(await createFixtureHostWorkbenchProcessRetirement({ ...f.options, identity: null })(reference), undefined);
  assert.equal(await createFixtureHostWorkbenchProcessRetirement({ ...f.options, identity: { ...identity, applicationGenerationId: reference.generation } })(reference), undefined);
  for (const rejected of [
    { ...reference, machineId: "other-host" },
    { ...reference, generation: "../another-host" },
    { ...reference, attemptId: "" },
    { ...reference, leaseId: "" },
    { ...reference, startedAt: "2025-06-02T00:00:03Z" },
  ]) assert.equal(await f.query(rejected), undefined);
});

test("no audit payload, foreign path or redirect can substitute for the local Host journal", async t => {
  const f = await fixture(t);
  const foreign = path.join(f.options.stateRoot, "foreign");
  await mkdir(foreign);
  await writeFile(path.join(foreign, "lifecycle-audit-20250601.jsonl"), line(failure));
  await writeFile(path.join(foreign, "lifecycle-audit-20250602.jsonl"), line(stopped));
  const forgedReference = { ...reference, stateRoot: foreign, auditRoot: foreign, audit: [failure, stopped] };
  assert.equal(await f.query(forgedReference), undefined);
  await rm(f.root, { recursive: true });
  await symlink(foreign, f.root, "junction");
  assert.equal(await f.query(reference), undefined);
});

test("verified Host Job absence retires an exact same-session attempt without a lease", () => {
  const { leaseId: _legacyLease, ...original } = reference;
  const originalHost = createWorkbenchHostProcessRecovery(
    { ...identity, applicationGenerationId: original.generation }, original.machineId,
    { current: () => ({ namespace: "Local", sessionId: 3 }), absent: () => false },
  );
  const queried: Array<[string, string]> = [];
  const recoveredHost = createWorkbenchHostProcessRecovery(identity, original.machineId, {
    current: generation => {
      assert.equal(generation, identity.applicationGenerationId);
      return { namespace: "Local", sessionId: 3 };
    },
    absent: (generation, namespace) => {
      queried.push([generation, namespace]);
      return true;
    },
  });
  const saved = { ...original, hostProcessScope: originalHost.workbenchHostProcessScope };
  const result = recoveredHost.queryWorkbenchHostProcessRetirement(saved);
  assert.ok(result);
  assert.deepEqual(result, { ...saved, kind: "host_generation_job_absent", stoppedAt: result.stoppedAt });
  assert.ok(Date.parse(result.stoppedAt) >= Date.parse(original.startedAt));
  assert.deepEqual(queried, [[original.generation, "Local"]]);
});

test("legacy records, wrong host/session/namespace, present Jobs and denied access stay unresolved", () => {
  const verifiedNamespace = { namespace: "Local", sessionId: 3 } as const;
  const past = createWorkbenchHostProcessRecovery(
    { ...identity, applicationGenerationId: reference.generation }, reference.machineId,
    { current: () => verifiedNamespace, absent: () => false },
  ).workbenchHostProcessScope;
  const saved = { ...reference, hostProcessScope: past };
  let queries = 0;
  const probe = createWorkbenchHostProcessRecovery(identity, reference.machineId, {
    current: () => verifiedNamespace,
    absent: () => { queries++; return false; },
  });
  for (const rejected of [
    { ...saved, hostProcessScope: undefined },
    { ...saved, machineId: "different" },
    { ...saved, hostProcessScope: { ...past, machineId: "different" } },
    { ...saved, hostProcessScope: { ...past, sessionId: 4 } },
    { ...saved, hostProcessScope: { ...past, namespace: "Global" } },
    { ...saved, hostProcessScope: { ...past, generation: identity.applicationGenerationId } },
    { ...saved, generation: identity.applicationGenerationId, hostProcessScope: probe.workbenchHostProcessScope },
    { ...saved, attemptId: "" },
    { ...saved, startedAt: "9999-06-01T23:55:37.407Z" },
  ]) assert.equal(probe.queryWorkbenchHostProcessRetirement(rejected), undefined);
  assert.equal(queries, 0);
  assert.equal(probe.queryWorkbenchHostProcessRetirement(saved), undefined);
  assert.equal(queries, 1);
  const denied = createWorkbenchHostProcessRecovery(identity, reference.machineId, {
    current: () => verifiedNamespace,
    absent: () => { throw new Error("access denied"); },
  });
  assert.equal(denied.queryWorkbenchHostProcessRetirement(saved), undefined);
  for (const noCurrentHost of [null, identity]) {
    const unverifiable = createWorkbenchHostProcessRecovery(noCurrentHost, reference.machineId, {
      current: () => undefined,
      absent: () => { assert.fail("Job absence must be verified in the original namespace"); },
    });
    assert.equal(unverifiable.workbenchHostProcessScope, undefined);
    assert.equal(unverifiable.queryWorkbenchHostProcessRetirement(saved), undefined);
  }
});
