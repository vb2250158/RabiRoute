import test from "node:test";
import assert from "node:assert/strict";
import { DshOwnerRecovery, type DshOwnerRecoveryPorts } from "./dshOwnerRecovery.js";
const binding = { baseUrl: "http://127.0.0.1:3100", sessionId: "bound-session", cwd: "C:/workspace", sessionName: "Companion" };
const configured = { baseUrl: binding.baseUrl, sessionId: "session-00000000-0000-4000-8000-000000000001", workspace: binding.cwd };
function fixture(overrides: Partial<DshOwnerRecoveryPorts> = {}) {
  const calls: string[] = [];
  const ports: DshOwnerRecoveryPorts = { discover: () => ({ homeDir: "C:/owner-home", discoveredBaseUrls: ["http://127.0.0.1:3200"] }),
    reachable: async url => url.endsWith("3200"), authorize: async url => { calls.push("auth:" + url); },
    verify: async url => { calls.push("verify:" + url); }, launch: async () => { calls.push("launch"); }, ...overrides };
  return { service: new DshOwnerRecovery(ports), calls };
}
test("discovers a moved local owner and verifies the original session", async () => {
  const f = fixture();
  assert.equal(await f.service.ensure(binding), "http://127.0.0.1:3200");
  assert.deepEqual(f.calls, ["auth:http://127.0.0.1:3200", "verify:http://127.0.0.1:3200"]);
});
test("offline owner is launched once for concurrent requests then rediscovered", async () => {
  let live = false;
  const f = fixture({ reachable: async () => live, launch: async () => { f.calls.push("launch"); live = true; } });
  const urls = await Promise.all([f.service.ensure(binding), f.service.ensure(binding)]);
  assert.equal(f.calls.filter(c => c === "launch").length, 1);
  assert.deepEqual(urls, [binding.baseUrl, binding.baseUrl]);
});
test("never switches a bound session or silently replaces an explicit disconnect", async () => {
  const f = fixture({ verify: async () => { throw new Error("session mismatch"); } });
  await assert.rejects(f.service.ensure(binding), /session mismatch/);
  assert.equal(f.calls.includes("launch"), false);
  const blocked = fixture({ authorize: async () => { throw new Error("disconnected"); } });
  await assert.rejects(blocked.service.ensure(binding), /disconnected/);
  assert.equal(blocked.calls.includes("launch"), false);
});
test("remote owners are never scanned or started on this computer", async () => {
  const f = fixture({ discover: () => { throw new Error("unexpected local discovery"); } });
  const remote = { ...binding, baseUrl: "https://agent.example.test" };
  assert.equal(await f.service.ensure(remote), remote.baseUrl);
});

test("binding lookup shares a native readiness launch across distinct sessions", async () => {
  let live = false;
  let started = 0;
  const { service } = fixture({
    reachable: async url => live && url === configured.baseUrl,
    launch: async () => { started++; live = true; },
    inspect: async (baseUrl, sessionId, workspace) => ({ status: "ready", baseUrl, sessionId, workspace })
  });
  const next = { ...configured, sessionId: "session-00000000-0000-4000-8000-000000000002" };
  const owners = await Promise.all([service.lookup(configured), service.lookup(next)]);
  assert.equal(started, 1);
  assert.deepEqual(owners, [configured, next].map(binding => ({ ...binding, status: "ready" })));
});

test("only the configured owner may confirm a missing session", async () => {
  const inspect = async (baseUrl: string, sessionId: string) => ({ status: "missing" as const, baseUrl, sessionId });
  const alternate = fixture({ inspect });
  await assert.rejects(alternate.service.lookup(configured), /original DSH owner/);
  const original = fixture({ inspect, reachable: async url => url === configured.baseUrl });
  assert.deepEqual(await original.service.lookup(configured), { status: "missing", baseUrl: configured.baseUrl, sessionId: configured.sessionId });
  assert.equal(original.calls.includes("launch"), false);

  const remote = fixture({ inspect, discover: () => assert.fail("remote owners use their configured origin") });
  await assert.rejects(remote.service.lookup({ ...configured, baseUrl: "https://agent.example.test" }), /could not prove/);
  assert.equal(remote.calls.includes("launch"), false);
});

test("a disconnected configured owner and revoked caller do not start DSH", async () => {
  const blocked = fixture({ assertStartAllowed: () => { throw new Error("disconnected"); } });
  await assert.rejects(blocked.service.lookup(configured), /disconnected/);
  assert.equal(blocked.calls.includes("launch"), false);

  const controller = new AbortController();
  const revoked = fixture({ reachable: async () => { controller.abort(); return false; } });
  await assert.rejects(revoked.service.lookup(configured, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(revoked.calls.includes("launch"), false);
});
