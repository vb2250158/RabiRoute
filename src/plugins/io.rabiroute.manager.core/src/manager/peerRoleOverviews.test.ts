import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PeerRoleOverviewCache, projectPeerRoleRoutes } from "./peerRoleOverviews.js";

const peer = { deviceId: "peer-a", online: true, trusted: true };

const gatewayEnvelope = {
  data: { config: { gateways: [{
    id: "main", agentRoleId: "Reviewer", messageAdapters: [], agentAdapters: ["dsh"],
    primaryAgentTarget: "local:dsh", dshSessionName: "Main session", napcatAccessToken: "fake-credential",
    automationRules: [{ id: "check", name: "Review progress", enabled: true,
      trigger: { type: "schedule", schedule: { enabled: true } },
      action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" }, template: "private-instruction" } }]
  }, { id: "elsewhere", agentRoleId: "Reviewer", agentRoleDeviceId: "peer-b" }] } }
};

test("a peer overview shows primary automations and publishes only display fields", () => {
  const rows = projectPeerRoleRoutes(gatewayEnvelope);
  assert.deepEqual(rows, [{ roleId: "Reviewer", flow: {
    routeId: "main", endpoints: [{ type: "automation", paused: false }], inputsPaused: false, routeDisabled: false,
    agent: { provider: "dsh", remote: false, sessionName: "Main session", paused: false }, automationNames: ["Review progress"]
  } }]);
  assert.throws(() => projectPeerRoleRoutes({ code: -1 }));
});

test("a new cache instance reads the preview file and fetches each refresh only once", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "role-overviews-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "overview.json");
  const cache = () => new PeerRoleOverviewCache(file, new AbortController().signal);
  let reads = 0;
  const source = { scope: "account-a", peer,
    async readRoutes() { reads++; return gatewayEnvelope; }, async assertCurrent() {} };
  const first = cache();
  const [left, right] = await Promise.all([first.read(source, true), first.read(source, true)]);
  assert.deepEqual(left, right);
  assert.equal(reads, 1);
  assert.match(await fs.readFile(file, "utf8"), /Review progress/);
  assert.doesNotMatch(await fs.readFile(file, "utf8"), /fake-credential|private-instruction/);
  assert.deepEqual(await cache().read(source, false), left);
  assert.equal(reads, 1);
  const offline = { ...source, peer: { ...peer, online: false } };
  assert.equal((await cache().read(offline, false))?.stale, true);
  assert.equal(await cache().read({ ...offline, scope: "account-b" }, false), null);
  assert.equal(reads, 1);
});

test("an offline refresh preserves the preview and a denied refresh clears it", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "role-overview-recovery-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "overview.json");
  const cache = new PeerRoleOverviewCache(file, new AbortController().signal);
  const source = { scope: "account-a", peer,
    async readRoutes() { return gatewayEnvelope; }, async assertCurrent() {} };
  const first = await cache.read(source, true);
  const stale = await cache.read({ ...source, async readRoutes() { throw new Error("Disconnected"); } }, true);
  assert.deepEqual(stale, { ...first, stale: true });
  await assert.rejects(cache.read({ ...source, async readRoutes() {
    throw Object.assign(new Error("Denied"), { statusCode: 403 });
  } }, true), /Denied/);
  assert.equal(await cache.read({ ...source, peer: { ...peer, online: false } }, false), null);
});
