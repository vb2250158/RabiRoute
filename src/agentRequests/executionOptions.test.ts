import test from "node:test";
import assert from "node:assert/strict";
import { endpointExecutionOptionsHash, normalizeEndpointExecutionOptions, resolveEndpointExecutionOptions } from "./executionOptions.js";

test("a prepared local DSH delivery retains its selected owner URL", () => {
  const options = resolveEndpointExecutionOptions({ agentAdapter: "dsh", cwd: "C:/plan", dshBaseUrl: "http://127.0.0.1:33080/" }, undefined, undefined);
  assert.deepEqual(options, { cwd: "C:/plan", dshBaseUrl: "http://127.0.0.1:33080" });
  assert.notEqual(endpointExecutionOptionsHash(options), endpointExecutionOptionsHash({ ...options, dshBaseUrl: "http://127.0.0.1:33081" }));
});

test("WorkBuddy steer is frozen in the prepared delivery and unavailable to other adapters", () => {
  const input = { agentAdapter: "workbuddy", cwd: "C:/plan", workbuddyDeliveryMode: "steer" } as const;
  const options = resolveEndpointExecutionOptions(input, undefined, undefined);
  assert.deepEqual(options, { cwd: "C:/plan", workbuddyDeliveryMode: "steer" });
  assert.notEqual(endpointExecutionOptionsHash(options), endpointExecutionOptionsHash({ cwd: "C:/plan" }));
  assert.throws(() => resolveEndpointExecutionOptions({ ...input, agentAdapter: "dsh" }, undefined, undefined), /only supported by WorkBuddy/);
  assert.throws(() => normalizeEndpointExecutionOptions({ workbuddyDeliveryMode: "queue" }), /Invalid endpoint/);
});

test("group identity execution options survive normalization and have canonical property ordering", () => {
  const grokBotDelivery = { deliveryType: "group", sendMode: "identity", senderAgentId: "fixture-sender" };
  assert.deepEqual(normalizeEndpointExecutionOptions({ grokBotDelivery }), { grokBotDelivery });
  assert.equal(endpointExecutionOptionsHash({ grokBotDelivery }), endpointExecutionOptionsHash({
    grokBotDelivery: { senderAgentId: "fixture-sender", sendMode: "identity", deliveryType: "group" } }));
});

test("execution hash distinguishes sender identity, direct mode, target kind and legacy options", () => {
  const options = [
    {},
    { grokBotDelivery: { deliveryType: "group", sendMode: "identity", senderAgentId: "fixture-sender" } },
    { grokBotDelivery: { deliveryType: "group", sendMode: "identity", senderAgentId: "fixture-other" } },
    { grokBotDelivery: { deliveryType: "group", sendMode: "direct" } },
    { grokBotDelivery: { deliveryType: "private", sendMode: "direct" } }
  ];
  assert.equal(new Set(options.map(endpointExecutionOptionsHash)).size, options.length);
  assert.deepEqual(normalizeEndpointExecutionOptions(options[3]), options[3]);
});

test("identity execution options reject missing sender and invalid delivery modes instead of silently dropping fields", () => {
  for (const grokBotDelivery of [
    { deliveryType: "group", sendMode: "identity" },
    { deliveryType: "group", sendMode: "direct", senderAgentId: "fixture-sender" },
    { deliveryType: "invalid", sendMode: "direct" },
    { deliveryType: "group", sendMode: "invalid" },
    { deliveryType: "group", sendMode: "identity", senderAgentId: "" }
  ]) assert.throws(() => normalizeEndpointExecutionOptions({ grokBotDelivery }));
});


test("MiniMax Code queues a busy session and keeps an explicit steer distinguishable", () => {
  const input = { agentAdapter: "minimaxCode", cwd: "C:/plan" } as const;
  // Only the desktop process that owns the session can steer a running turn,
  // so an inherited default becomes queue and an explicit steer stays steer.
  assert.equal(resolveEndpointExecutionOptions(input, undefined, undefined, "steer").minimaxCodeDeliveryMode, "queue");
  assert.equal(resolveEndpointExecutionOptions(input, undefined, undefined, "queue").minimaxCodeDeliveryMode, "queue");
  assert.equal(resolveEndpointExecutionOptions({ ...input, deliveryMode: "queue" }, undefined, undefined, "steer").minimaxCodeDeliveryMode, "queue");
  assert.equal(resolveEndpointExecutionOptions({ ...input, deliveryMode: "steer" }, undefined, undefined, "queue").minimaxCodeDeliveryMode, "steer");
  assert.equal(resolveEndpointExecutionOptions({ ...input, minimaxCodeDeliveryMode: "steer" }, undefined, undefined, "queue").minimaxCodeDeliveryMode, "steer");
  assert.throws(() => resolveEndpointExecutionOptions({ agentAdapter: "dsh", cwd: "C:/plan", minimaxCodeDeliveryMode: "steer" }, undefined, undefined),
    /only supported by MiniMax Code/);
  assert.throws(() => normalizeEndpointExecutionOptions({ minimaxCodeDeliveryMode: "invalid" }), /Invalid endpoint/);
  assert.notEqual(endpointExecutionOptionsHash({ minimaxCodeDeliveryMode: "queue" }), endpointExecutionOptionsHash({ minimaxCodeDeliveryMode: "steer" }));
});

test("generic Agent delivery overrides the saved default and preserves provider overrides", () => {
  const resolve = (agentAdapter: "codex" | "dsh" | "workbuddy", defaultMode: "steer" | "queue", deliveryMode?: "steer" | "queue") =>
    resolveEndpointExecutionOptions({ agentAdapter, deliveryMode, cwd: "C:/plan" }, undefined, undefined, defaultMode);
  assert.equal(resolve("codex", "steer").codexDeliveryMode, "steer");
  assert.equal(resolve("codex", "queue").codexDeliveryMode, "queue");
  assert.equal(resolve("codex", "queue", "steer").codexDeliveryMode, "steer");
  assert.equal(resolve("codex", "steer", "queue").codexDeliveryMode, "queue");
  assert.equal(resolveEndpointExecutionOptions({ agentAdapter: "codex", codexDeliveryMode: "queue", cwd: "C:/plan" }, undefined, undefined, "steer").codexDeliveryMode, "queue");
  assert.equal(resolve("dsh", "queue").dshDeliveryMode, "queue");
  assert.equal(resolve("dsh", "queue", "steer").dshDeliveryMode, "steer");
  assert.equal(resolve("workbuddy", "steer").workbuddyDeliveryMode, "direct");
  assert.equal(resolve("workbuddy", "steer", "queue").workbuddyDeliveryMode, undefined);
  assert.equal(resolve("workbuddy", "queue", "steer").workbuddyDeliveryMode, "steer");
  assert.equal(resolveEndpointExecutionOptions({ agentAdapter: "dsh", dshDeliveryMode: "steer", cwd: "C:/plan" }, undefined, undefined, "queue").dshDeliveryMode, "steer");
  assert.throws(() => resolveEndpointExecutionOptions({ agentAdapter: "dsh", deliveryMode: "queue", dshDeliveryMode: "steer" }, "C:/plan", undefined), /by itself/);
  assert.throws(() => resolveEndpointExecutionOptions({ agentAdapter: "grokBot", deliveryMode: "queue" }, "C:/plan", undefined), /does not support/);
});
