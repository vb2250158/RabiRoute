import assert from "node:assert/strict";
import test from "node:test";
import { recoverConfiguredAgentSession, type ConfiguredSessionRecoveryInput } from "./configuredSessionRecovery.js";

const binding = { sessionId: "original", workspace: "C:/project", title: "Example" };
const assertCurrent = () => {};

test("a usable saved session stays bound to the original owner and ID", async () => {
  const original = await recoverConfiguredAgentSession("route/provider", binding, async (operation, input) => {
    assert.equal(operation, "binding.lookup");
    assert.deepEqual(input, binding);
    return { status: "ready", sessionId: input.sessionId };
  }, assertCurrent);
  assert.equal(original.sessionId, binding.sessionId);
});

test("archive and deletion recover the same reserved session after an interrupted request", async () => {
  const reservations: string[] = [];
  for (const status of ["archived", "missing"] as const) {
    await recoverConfiguredAgentSession("route/provider", binding, async (operation, input) => {
      if (operation === "binding.lookup") return { status, sessionId: input.sessionId };
      assert.match(input.reservationId ?? "", /^[0-9a-f-]{36}$/);
      reservations.push(input.reservationId!);
      return { status: "ready", sessionId: "replacement" };
    }, assertCurrent);
  }
  assert.equal(reservations[0], reservations[1]);
  let otherReservation: string | undefined;
  await recoverConfiguredAgentSession("another-route/provider", binding, async (operation, input) => {
    otherReservation = input.reservationId;
    return operation === "binding.lookup" ? { status: "missing", sessionId: input.sessionId }
      : { status: "ready", sessionId: "another-replacement" };
  }, assertCurrent);
  assert.notEqual(otherReservation, reservations[0]);
});

test("a failed lookup, workspace mismatch or changed binding cannot create a session", async () => {
  await assert.rejects(recoverConfiguredAgentSession("route/provider", binding, async (operation, input) => {
    assert.equal(operation, "binding.lookup");
    return { status: "workspace_mismatch", sessionId: input.sessionId };
  }, assertCurrent), /different workspace/);
  await assert.rejects(recoverConfiguredAgentSession("route/provider", binding, async operation => {
    assert.equal(operation, "binding.lookup");
    throw new Error("authentication unavailable");
  }, assertCurrent), /authentication unavailable/);
  let fenced = false;
  await assert.rejects(recoverConfiguredAgentSession("route/provider", binding, async (operation, input: ConfiguredSessionRecoveryInput) => {
    assert.equal(operation, "binding.lookup");
    fenced = true;
    return { status: "missing", sessionId: input.sessionId };
  }, () => { if (fenced) throw new Error("binding changed"); }), /binding changed/);
});
