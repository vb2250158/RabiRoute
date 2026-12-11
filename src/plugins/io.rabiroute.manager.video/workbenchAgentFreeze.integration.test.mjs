import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { EndpointDeliveryNotSentError } from "../../agentRequests/deliveryFailure.ts";
import { executeEndpointAgentDelivery } from "../../agentRequests/endpointDelivery.ts";
import { EndpointTransportReceipts } from "../../agentRequests/endpointTransportReceipts.ts";
import { AgentRequestStore } from "../../agentRequests/store.ts";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns } from "./workbenchRuns.mjs";

for (const dispatchWins of [false, true]) {
  test(`legacy Workbench cancellation ${dispatchWins ? "keeps its lock when dispatch beats a stale prepared read" : "freezes a native no-frame reservation before dispatch"}`, { timeout: 15_000 }, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-agent-freeze-"));
    const ledgerPath = path.join(root, "agent-requests.json");
    const transport = new EndpointTransportReceipts(path.join(root, "transport"));
    const retryVerifying = Promise.withResolvers();
    const releaseRetry = Promise.withResolvers();
    const retryDispatched = Promise.withResolvers();
    const settleDispatch = Promise.withResolvers();
    const owners = [];
    let ledger, retry;
    t.after(async () => {
      releaseRetry.resolve();
      settleDispatch.resolve();
      await retry?.catch(() => {});
      for (const owner of owners.reverse()) await owner.close();
      await ledger?.close();
      await fs.rm(root, { recursive: true, force: true });
    });

    const managerInstanceId = "fixture-legacy-manager";
    const threadId = "fixture-target";
    const provider = "dsh";
    const source = { threadId: "", agentType: "agent", connection: {
      kind: "connection", transport: "local", managerInstanceId, id: managerInstanceId,
    } };
    const target = { threadId, agentAdapter: provider, agentType: "agent", endpoint: {
      kind: "local", managerInstanceId, sessionId: threadId, provider, agentId: "local:dsh", authorizationIncarnation: "fixture-epoch",
    } };
    let firstInput, sendCalls = 0, retryDispatches = 0, freezeCalls = 0, releaseAfterInspect = false, freezeAvailable = false;
    const options = retrying => ({
      store: ledger, managerInstanceId, authorize() {},
      resolveSource: () => source,
      resolveTarget: () => target,
      resolveExecutionOptions: () => ({}),
      async refreshEndpoints(_identities, phase) {
        if (retrying && phase === "dispatch") {
          retryVerifying.resolve();
          await releaseRetry.promise;
        }
      },
      async dispatch(delivery) {
        assert.equal(await transport.beginAttempt(delivery), true);
        if (!retrying) {
          const noFrame = new EndpointDeliveryNotSentError("Fixture did not write any native prompt frame");
          await transport.writeNotSent(delivery, noFrame);
          const proof = await transport.readNotSentProof(delivery);
          assert.equal(proof?.attemptSequence, 1);
          throw new EndpointDeliveryNotSentError(noFrame, proof);
        }
        retryDispatches++;
        retryDispatched.resolve();
        await settleDispatch.promise;
        throw new Error("Fixture cannot prove the outcome of the second dispatch");
      },
    });
    const tasks = {
      send(input) {
        sendCalls++;
        firstInput = input;
        return executeEndpointAgentDelivery(input, options(false));
      },
      async inspect(callerDeliveryId, targetThreadId, targetProvider) {
        await ledger.ready();
        // Same metadata projection as the Manager port; only the transport boundary is a fixture.
        const delivery = ledger.listEndpointDeliveryMetadata().find(row => row.callerDeliveryId === callerDeliveryId
          && row.target.sessionId === targetThreadId && row.target.provider === targetProvider);
        if (!delivery) return { state: "unknown" };
        const snapshot = { state: delivery.state, deliveryId: delivery.deliveryId,
          request: ledger.list().find(row => row.deliveryId === delivery.deliveryId) };
        if (releaseAfterInspect) {
          releaseAfterInspect = false;
          assert.equal(snapshot.state, "prepared");
          releaseRetry.resolve();
          await retryDispatched.promise;
        }
        return snapshot;
      },
      get freezeUnsent() {
        // Preserve a legacy pending record until the original side-effect authority is available again.
        if (!freezeAvailable) return undefined;
        return binding => {
          freezeCalls++;
          assert.equal(binding.sourceThreadId, "");
          return ledger.freezeUnsentEndpointDelivery(binding);
        };
      },
    };
    const runtime = { stateRoot: root, workbenchRuntimeRoot: path.join(root, "workbench"), machineId: "fixture-machine",
      generation: "fixture-generation-old", workbenchCli: {}, agentTasks: tasks,
      workbenchBindings: async () => ({ workspaces: { fixture: { roots: { runtime: root, output: root, materials: root } } } }),
    };
    const ownerFor = value => {
      const owner = new WorkbenchRuns(value, new VideoProjects(value), { jobs: new Map() }, () => {});
      owners.push(owner);
      return owner;
    };
    ledger = new AgentRequestStore(ledgerPath);
    const initial = ownerFor(runtime);
    const project = await initial.projects.createProjectV2({ id: randomUUID() });
    const canvas = await initial.projects.readCanvas(project.id, project.defaultCanvasId);
    const saved = await initial.projects.saveCanvas(project.id, canvas.id, { ...canvas, workspaceBindingKey: "fixture", graph: {
      nodes: [{ id: "agent", kind: "agent", resourceKey: "fixture-production", config: { textPrompt: "Fixture brief",
        target: { threadId, agentAdapter: provider }, source: { sourceThreadId: "configured-task", sourceAgentType: "codex" },
      } }], edges: [], groups: [],
    } });
    const run = await initial.start(project.id, canvas.id, { id: randomUUID(), revision: saved.revision });
    await initial.flights.get(run.id);
    const seeded = await initial.read(run.id);
    assert.equal(seeded.attempts.agent.acceptance.statusCode, 503);
    const original = ledger.list()[0];
    assert.deepEqual(original.source.connection, source.connection);
    assert.equal(original.source.threadId, "");
    assert.equal(original.status, "pending_delivery");
    assert.equal((await ledger.readEndpointDelivery(original.deliveryId)).lastNoFrameProof?.attemptSequence, 1);
    assert.equal((await initial.cancel(run.id)).state, "cancelling");
    await initial.close();
    await ledger.close();

    ledger = new AgentRequestStore(ledgerPath);
    await ledger.ready();
    const originalAfterReload = ledger.get(original.id);
    const recovered = ownerFor({ ...runtime, generation: "fixture-generation-new" });
    await recovered.initialize();
    await recovered.flights.get(run.id);
    retry = executeEndpointAgentDelivery(firstInput, options(true));
    void retry.catch(() => {});
    await retryVerifying.promise;
    releaseAfterInspect = dispatchWins;
    freezeAvailable = true;
    const refreshed = await recovered.refresh(run.id);
    releaseRetry.resolve();
    settleDispatch.resolve();
    assert.equal((await retry).statusCode, dispatchWins ? 202 : 503);
    assert.equal(sendCalls, 1);
    assert.equal(freezeCalls, 1, "the stale prepared read must reach the real owner's atomic freeze gate");
    const lockNames = await fs.readdir(path.join(recovered.root, "locks"));
    if (dispatchWins) {
      assert.equal(retryDispatches, 1);
      assert.equal(refreshed.state, "cancelling");
      assert.equal(refreshed.attempts.agent.cancellationEvidence, undefined);
      assert.ok(lockNames.length > 0);
    } else {
      assert.equal(retryDispatches, 0);
      assert.equal(refreshed.state, "cancelled");
      assert.deepEqual(refreshed.attempts.agent.cancellationEvidence, {
        kind: "original_agent_delivery_frozen", callerDeliveryId: seeded.attempts.agent.id,
        deliveryId: original.deliveryId, requestId: original.id, frozenAt: (await ledger.readEndpointDelivery(original.deliveryId)).updatedAt,
      });
      assert.deepEqual(lockNames, []);
    }
    assert.deepEqual(ledger.get(original.id), originalAfterReload, "a freeze must not cancel or rewrite the Agent request");
    assert.equal(ledger.listEndpointDeliveryMetadata().length, 1);
    await recovered.close();
    await ledger.close();
    ledger = new AgentRequestStore(ledgerPath);
    await ledger.ready();
    assert.equal((await ledger.readEndpointDelivery(original.deliveryId)).state, dispatchWins ? "dispatching" : "frozen");
    assert.deepEqual(ledger.get(original.id), originalAfterReload);
    const reopened = ownerFor({ ...runtime, generation: "fixture-generation-reopened" });
    const afterReload = await reopened.read(run.id);
    assert.equal(afterReload.state, refreshed.state);
    assert.deepEqual(afterReload.attempts.agent.cancellationEvidence, refreshed.attempts.agent.cancellationEvidence);
  });
}
