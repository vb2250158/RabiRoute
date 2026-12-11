import test from "node:test";
import assert from "node:assert/strict";
import { config } from "./config.js";
import { assertMessageGroupDeliveryResult, deliverPacketToPrimaryAgentAdapter, type ForwardAdapterOutcome } from "./forwarding.js";
import { MessageGroupDeliveryNotReplayableError } from "./messageGrouping.js";
import { remoteAgentTargetKey } from "./shared/routeAgentTargets.js";

test("forwarding uses exact primary target despite stale provider projection and freezes owner", async () => {
  const before = { agentAdapters: config.agentAdapters, primaryAgentAdapter: config.primaryAgentAdapter, primaryAgentTarget: config.primaryAgentTarget, remoteAgentTargets: config.remoteAgentTargets };
  const binding = { instanceId: "test-owner", agentId: "test-agent" };
  const remote = { ...binding, provider: "codex" as const, id: remoteAgentTargetKey(binding) };
  const envelope = { messageSource: { type: "system" as const, eventType: "test", eventName: "isolated target test", eventId: "target-test" }, messageContent: "isolated fixture" };
  const calls: unknown[] = [];
  try {
    Object.assign(config, { agentAdapters: ["codex", "dsh"], primaryAgentAdapter: "codex", primaryAgentTarget: "local:dsh", remoteAgentTargets: [remote] });
    const localResult = await deliverPacketToPrimaryAgentAdapter("test-route", "test-rule", envelope, async (provider, _envelope, _images, target) => {
      calls.push(provider);
      assert.equal(provider, "dsh");
      assert.equal(target?.id, "local:dsh");
      assert.equal(target?.binding, undefined);
    });
    assert.equal(localResult[0]?.adapter, "dsh");
    config.primaryAgentTarget = remote.id;
    await deliverPacketToPrimaryAgentAdapter("test-route", "test-rule", envelope, async (provider, _envelope, _images, target) => {
      assert.equal(provider, "codex");
      config.primaryAgentTarget = "local:dsh";
      assert.deepEqual(target?.binding, binding);
      calls.push(target?.id);
      throw new Error("isolated offline owner");
    });
    assert.equal(calls.length, 2, "offline remote must not retry local");
    const pending = await deliverPacketToPrimaryAgentAdapter("test-route", "test-rule", envelope, async () => {
      throw Object.assign(new Error("original receipt not confirmed"), { code: "AGENT_DELIVERY_UNCONFIRMED" });
    });
    assert.equal(pending[0]?.status, "failed");
    assert.equal(pending[0]?.deliveryNeedsConfirmation, true);
    config.agentAdapters = ["windsurf"];
    config.primaryAgentTarget = "local:windsurf";
    const handoff = await deliverPacketToPrimaryAgentAdapter("test-route", "test-rule", envelope, async provider => {
      assert.equal(provider, "windsurf");
    });
    assert.equal(handoff[0]?.status, "handed_off");
    config.agentAdapters = ["codex", "dsh"];
    config.primaryAgentTarget = "";
    assert.deepEqual(await deliverPacketToPrimaryAgentAdapter("test-route", "test-rule", envelope, async () => { throw new Error("must not dispatch"); }), []);
  } finally { Object.assign(config, before); }
});

test("message-group delivery retries an explicit failure without replaying accepted or unconfirmed targets", () => {
  const failed: ForwardAdapterOutcome = { routeId: "route", ruleId: "rule", adapter: "codex", status: "failed", error: "fixture failure" };
  assert.throws(() => assertMessageGroupDeliveryResult("original-group", { status: "failed", adapterOutcomes: [failed] }), error => {
    assert.match(String(error), /original-group.*fixture failure/);
    assert.ok(!(error instanceof MessageGroupDeliveryNotReplayableError));
    return true;
  });
  for (const outcome of [
    { ...failed, deliveryNeedsConfirmation: true },
    { ...failed, status: "delivered" },
    { ...failed, status: "handed_off" }
  ] satisfies ForwardAdapterOutcome[]) {
    assert.throws(() => assertMessageGroupDeliveryResult("original-group", { status: "failed", adapterOutcomes: [failed, outcome] }),
      MessageGroupDeliveryNotReplayableError);
  }
});
