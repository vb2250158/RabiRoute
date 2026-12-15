import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopRepairApproval, type DesktopRepairTarget } from "./windowsDesktopRepairApproval.js";

const target: DesktopRepairTarget = { desktop: "desktop", original: "original", backendPid: 13, backendStarted: "start", packageId: "fixture-store-package", processId: 421, started: "original", backendDigest: "fixture-digest", needsRestart: true };

test("Codex repair does not install or restart until both actions are confirmed", async () => {
  const calls: string[] = [];
  const approval = createDesktopRepairApproval({
    confirmOnDesktop: (_, proceed) => proceed(),
    currentTarget: async () => target,
    install: async () => { calls.push("install"); return "fixture-install"; },
    activate: async () => { calls.push("restart"); return "ready"; }
  });
  const offer = await approval.offer();
  assert.ok(offer);
  assert.equal((await approval.offer())?.id, offer.id);
  await assert.rejects(approval.confirm({ id: offer.id, install: false, restart: true }), /Confirm installation/);
  await assert.rejects(approval.confirm({ id: offer.id, install: true, restart: false }), /Confirm restarting/);
  assert.deepEqual(calls, []);
  const result = approval.confirm({ id: offer.id, install: true, restart: true });
  assert.equal(approval.confirm({ id: offer.id, install: true, restart: true }), result);
  assert.equal(await result, "ready");
  assert.deepEqual(calls, ["install", "restart"]);
});

test("dismissing an offer or changing the Desktop owner cannot restart another process", async () => {
  let current = target;
  let activations = 0;
  const approval = createDesktopRepairApproval({
    confirmOnDesktop: (_, proceed) => proceed(),
    currentTarget: async () => current,
    install: async () => { current = { ...current, processId: current.processId + 1 }; },
    activate: async () => { activations++; }
  });
  const dismissed = (await approval.offer())!;
  approval.dismiss(dismissed.id);
  await assert.rejects(approval.confirm({ id: dismissed.id, install: true, restart: true }), /expired/);
  const accepted = (await approval.offer())!;
  await assert.rejects(approval.confirm({ id: accepted.id, install: true, restart: true }), /changed before activation/);
  assert.equal(activations, 0);
});

test("concurrent delivery clicks share one repair and a connected Desktop is not restarted", async () => {
  let available = false;
  let installs = 0;
  let restarts = 0;
  const approval = createDesktopRepairApproval({
    confirmOnDesktop: (_, proceed) => proceed(),
    currentTarget: async () => available ? undefined : target,
    install: async () => { installs++; },
    activate: async () => { restarts++; available = true; return "connected"; }
  });
  const pending = approval.repairForDelivery();
  assert.equal(approval.repairForDelivery(), pending);
  assert.equal(await pending, "connected");
  assert.equal(await approval.repairForDelivery(), undefined);
  assert.equal(installs, 1);
  assert.equal(restarts, 1);
});

test("delivery cancellation and changed process identities block all installation writes", async () => {
  for (const change of [null, { backendPid: 99 }, { backendStarted: "later" }, { processId: 99 },
    { started: "later" }, { original: "other" }, { desktop: "other" }, { packageId: "other" }, { backendDigest: "other" }]) {
    let current = target;
    let writes = 0;
    const approval = createDesktopRepairApproval({
      currentTarget: async () => current,
      confirmOnDesktop: async (shown, proceed) => {
        assert.equal(shown, target);
        if (!change) throw new Error("cancelled");
        current = { ...target, ...change };
        return proceed();
      },
      install: async () => { writes++; },
      activate: async () => { writes++; }
    });
    await assert.rejects(approval.repairForDelivery(), /cancelled|changed before installation/);
    assert.equal(writes, 0);
  }
});
