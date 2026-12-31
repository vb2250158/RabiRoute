import assert from "node:assert/strict";
import test from "node:test";
import type { GatewayDefinition } from "../shared/gatewayConfigModel.js";
import { createPrimarySessionAuthority } from "./primarySessionAuthority.js";

const mapping = new Map([
  ["codex", { type: "codex", sessionBinding: { sessionId: "codexThreadId", sessionName: "codexThreadName", workspace: "codexCwd" } }],
  ["dsh", { type: "dsh", sessionBinding: { sessionId: "dshSessionId", sessionName: "dshSessionName", workspace: "dshCwd" } }]
]);

function account(overrides: Partial<GatewayDefinition> = {}): GatewayDefinition {
  return {
    id: "Builder__account", name: "Independent", messageServiceConnection: true, enabled: true, gatewayPort: 0,
    agentRoleId: "", primaryAgentTarget: "local:codex", agentAdapters: ["codex"],
    codexThreadId: "original", codexThreadName: "Work", codexCwd: "/fixture", ...overrides
  };
}

test("unbound account proofs stay with an existing local task and its Gateway generation", () => {
  const authority = createPrimarySessionAuthority(() => mapping);
  const owner = { definition: account(), agentStateGeneration: "previous" };
  const token = authority.issue(owner, account(), "current");
  assert.ok(token);
  assert.equal(authority.verify(owner, account(), token), false);
  owner.agentStateGeneration = "current";
  assert.equal(authority.issue(owner, account()), token);
  assert.equal(authority.verify(owner, account(), token), true);
  assert.equal(authority.verify({ ...owner }, account(), token), false);
  assert.equal(authority.verify(owner, undefined, token), false);
  assert.equal(authority.verify(owner, account(), "wrong"), false);
  assert.equal(authority.verify(owner, account({ codexCwd: "/other" }), token), false);
  assert.equal(authority.verify(owner, account({ codexThreadId: "other" }), token), false);
  assert.equal(authority.issue(owner, account({ codexThreadName: "other" })), "");
  owner.definition = account({ codexThreadId: "other" });
  assert.equal(authority.verify(owner, account(), token), false);
});

test("no task proof for disabled, remote, persona, unconfigured, paused or incomplete destinations", () => {
  const authority = createPrimarySessionAuthority(() => mapping);
  for (const definition of [
    account({ enabled: false }), account({ agentRoleId: "Builder" }), account({ agentRoleDeviceId: "peer" }),
    account({ primaryAgentTarget: "" }), account({ disabledAgentTargets: ["local:codex"] }),
    account({ codexThreadId: "" }), account({ codexThreadName: "" }), account({ codexCwd: "" }),
    account({ primaryAgentTarget: "remote:computer:adapter",
      remoteAgentTargets: [{ provider: "codex", id: "remote:computer:adapter", instanceId: "computer", agentId: "adapter" }] })
  ]) assert.equal(authority.issue({ definition }, definition), "");
  assert.equal(createPrimarySessionAuthority(() => new Map()).issue({ definition: account() }, account()), "");
});

test("only a committed owner recovery may advance a live local task without changing its workspace", () => {
  const authority = createPrimarySessionAuthority(() => mapping);
  const original = account();
  const owner = { definition: original };
  const token = authority.issue(owner, original);
  owner.definition = account({ codexThreadId: "replacement" });
  assert.equal(authority.verify(owner, owner.definition, token), false);
  authority.committed(owner, original, owner.definition, token);
  assert.equal(authority.verify(owner, owner.definition, token), true);
  assert.equal(authority.verify(owner, original, token), false);
  const previous = owner.definition;
  owner.definition = account({ codexThreadId: "other", codexCwd: "/other" });
  authority.committed(owner, previous, owner.definition, token);
  assert.equal(authority.verify(owner, owner.definition, token), false);
});
