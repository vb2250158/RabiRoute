import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { assertLocalPersonaOwner, localPersonaMessageDirectories, localPersonaRoleForAgentTask, localPersonaRuntimeForDelivery, routeHasLocalPersonaBinding } from "./localPersonaOwner.js";

const local = { id: "local-route", agentRoleId: "Shared" };
const remote = { id: "remote-route", agentRoleId: "Shared", agentRoleDeviceId: "source-pc" };
const roleId = (definition: { agentRoleId: string }) => definition.agentRoleId;

test("standalone accounts cannot acquire the implicit local role during plan lookup or delivery", () => {
  const account = { id: "message-mail", messageServiceConnection: true, agentRoleId: "" };
  const bound = { ...account, agentRoleId: "Shared" };
  const legacyRoute = { agentRoleId: "" };
  assert.deepEqual([account, bound, remote, legacyRoute].filter(routeHasLocalPersonaBinding), [bound, legacyRoute]);
  assert.equal(routeHasLocalPersonaBinding({ ...account, agentRoleId: "  " }), false);
  assert.throws(() => localPersonaRuntimeForDelivery([{ definition: account }], "Rabi", "", () => "Rabi"), /No local gateway/);
  assert.throws(() => localPersonaRuntimeForDelivery([{ definition: account }], "Rabi", account.id, () => "Rabi"), /not bound/);
  assert.equal(localPersonaRuntimeForDelivery([{ definition: bound }], "Shared", "", roleId).definition, bound);
});

test("remote gateway diagnostics use local Route audit files without same-named persona files", () => {
  const root = path.resolve("persona-owner-fixture");
  const routeDir = path.join(root, "data", "route", remote.id);
  const profileDir = path.join(root, "data", "route", "profile");
  assert.deepEqual(localPersonaMessageDirectories(root, { ...remote, routeProfiles: [{ agentRoleId: "Shared", dataDir: profileDir }] }, routeDir), [routeDir, profileDir]);
  assert.deepEqual(localPersonaMessageDirectories(root, local, routeDir), [routeDir, path.join(root, "data", "roles", "Shared")]);
  assert.deepEqual(localPersonaMessageDirectories(root, { ...local, routeProfiles: [{ agentRoleId: "Other", agentRoleDeviceId: "source-pc" }] }, routeDir), [routeDir, path.join(root, "data", "roles", "Shared")]);
});

test("local plan deliveries select the local owner and reject explicit remote Routes with the same ID", () => {
  const localRuntime = { definition: local };
  const remoteRuntime = { definition: remote };
  assert.equal(localPersonaRuntimeForDelivery([remoteRuntime, localRuntime], "Shared", "", roleId), localRuntime);
  assert.equal(localPersonaRuntimeForDelivery([remoteRuntime, localRuntime], "Shared", local.id, roleId), localRuntime);
  assert.throws(() => localPersonaRuntimeForDelivery([remoteRuntime, localRuntime], "Shared", remote.id, roleId), /REMOTE_PERSONA_OWNER_REQUIRED/);
  assert.throws(() => localPersonaRuntimeForDelivery([remoteRuntime], "Shared", "", roleId), /No local gateway/);
  assert.throws(() => localPersonaRuntimeForDelivery([localRuntime, { definition: { ...local, id: "second-local" } }], "Shared", "", roleId), /gatewayId is required/);
});

test("Agent task history never assigns a default local role to an unbound account", () => {
  const account = { id: "Old__name", messageServiceConnection: true, agentRoleId: "" };
  assert.equal(localPersonaRoleForAgentTask([account]), undefined);
  assert.equal(localPersonaRoleForAgentTask([{ agentRoleId: " " }]), undefined);
  assert.equal(localPersonaRoleForAgentTask([account], "Explicit"), "Explicit");
  assert.equal(localPersonaRoleForAgentTask([local, account]), "Shared");
  assert.equal(localPersonaRoleForAgentTask([local, { ...account, agentRoleId: "Other" }]), undefined);
});

test("Agent delivery history rejects remote and mixed owners even with a matching old local Hook binding", () => {
  assert.throws(() => assertLocalPersonaOwner(remote, "Role panel messages"), /REMOTE_PERSONA_OWNER_REQUIRED/);
  assert.equal(localPersonaRoleForAgentTask([remote], "Shared"), undefined);
  assert.equal(localPersonaRoleForAgentTask([local, remote], "Shared"), undefined);
  assert.equal(localPersonaRoleForAgentTask([local], "Shared"), "Shared");
  assert.equal(localPersonaRoleForAgentTask([], "Shared"), "Shared");
  assert.equal(localPersonaRoleForAgentTask([local], "Other"), undefined);
  assert.equal(localPersonaRoleForAgentTask([]), undefined);
});
