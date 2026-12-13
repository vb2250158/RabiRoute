import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { CodexDesktopPromptNotSentError, noteCodexDesktopLateStartForTest } from "../plugins/io.rabiroute.agent.codex/src/codexDesktopBridge.js";
import { assertEndpointOwnerDirectory, executeEndpointOnOwner, recoverEndpointOwnerReceipt as recoverPublishedOwnerReceipt } from "./ownerExecution.js";
import type { PreparedEndpointDelivery } from "./endpointDelivery.js";
import { agentDeliveryPromptHash } from "./store.js";
import { renderRabiDelivery } from "../shared/rabiMessage.js";
import { manageInstanceAgent } from "../agentAdapters/instanceManagement.js";
import { endpointExecutionOptionsHash } from "./executionOptions.js";

import { executeEndpointOnOwner as executeCodexOwner, recoverEndpointOwnerReceipt as recoverCodexOwnerReceipt } from "../plugins/io.rabiroute.agent.codex/src/agentAdapters/codexOwnerExecution.js";
import { withAgentManagerInvocation, type AgentManagerOperationInvoker } from "../agentAdapters/managerInvocation.js";
const invokeCodexFixture: AgentManagerOperationInvoker = async <T>(type: string, operation: string, _payload: unknown, invocation?: import("@rabiroute/plugin-sdk").AgentAdapterInvocation) => {
  assert.equal(type, "codex");
  assert.equal(operation, "endpoint.recover");
  return await recoverCodexOwnerReceipt(...invocation!.nativeArgs as Parameters<typeof recoverCodexOwnerReceipt>) as T;
};
const recoverEndpointOwnerReceipt: typeof recoverPublishedOwnerReceipt = (delivery, guard) => withAgentManagerInvocation(
  { invokeAgentOperation: invokeCodexFixture }, () => recoverPublishedOwnerReceipt(delivery, guard)
);

test("owner directory checks existence rather than configured workspace membership", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "owner-directory-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  assert.doesNotThrow(() => assertEndpointOwnerDirectory(directory));
  assert.throws(() => assertEndpointOwnerDirectory(undefined), /existing absolute/);
  assert.throws(() => assertEndpointOwnerDirectory("relative"), /existing absolute/);
  const file = path.join(directory, "file"); fs.writeFileSync(file, "fixture");
  assert.throws(() => assertEndpointOwnerDirectory(file), /existing absolute/);
  assert.throws(() => assertEndpointOwnerDirectory(path.join(directory, "missing")), /existing absolute/);
  const delivery = { target: { provider: "unimplemented" }, executionOptions: { cwd: directory } } as PreparedEndpointDelivery;
  let checks = 0;
  await assert.rejects(executeEndpointOnOwner(delivery, { allowedWorkspaces: [] }, () => { checks++; }), { code: "DELIVERY_NOT_SENT" });
  assert.equal(checks, 1);
  await assert.rejects(executeEndpointOnOwner(delivery, { allowedWorkspaces: [path.join(directory, "different")] }, () => {}), { code: "DELIVERY_NOT_SENT" });
});

test("an unpublished native provider proves no dispatch, while an adapter error preserves the original uncertainty", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "owner-availability-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const delivery = { target: { kind: "local", provider: "codex" }, executionOptions: { cwd: directory } } as PreparedEndpointDelivery;
  await assert.rejects(withAgentManagerInvocation({ getProviders: () => [] },
    () => executeEndpointOnOwner(delivery, {}, () => {})), { code: "DELIVERY_NOT_SENT" });
  const fromAdapter = Object.assign(new Error("Adapter lost its owner after dispatch"), { code: "AGENT_ADAPTER_UNAVAILABLE" });
  await assert.rejects(executeEndpointOnOwner(delivery, {
    invokeAgentOperation: async () => { throw fromAdapter; }
  }, () => {}), error => error === fromAdapter);
});

test("owner directory failure before native dispatch is positively not sent", async () => {
  const missing = path.join(os.tmpdir(), `missing-owner-${randomUUID()}`);
  const delivery = { target: { provider: "codex" }, executionOptions: { cwd: missing } } as PreparedEndpointDelivery;
  let calls = 0;
  await assert.rejects(executeEndpointOnOwner(delivery, { invokeAgentOperation: async () => { calls++; throw new Error("must not dispatch"); } }, () => {}),
    { code: "DELIVERY_NOT_SENT" });
  assert.equal(calls, 0);
});

test("exact owner recovery accepts a historical suffix only with the original scoped ID and reserved prompt hash", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "owner-receipt-"));
  const originalHome = process.env.CODEX_HOME;
  const originalSqliteHome = process.env.CODEX_SQLITE_HOME;
  process.env.CODEX_HOME = directory;
  process.env.CODEX_SQLITE_HOME = directory;
  t.after(() => {
    if (originalHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = originalHome;
    if (originalSqliteHome === undefined) delete process.env.CODEX_SQLITE_HOME; else process.env.CODEX_SQLITE_HOME = originalSqliteHome;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const rolloutPath = path.join(directory, "owner.jsonl");
  const db = new DatabaseSync(path.join(directory, "state_5.sqlite"));
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, rollout_path TEXT,
    updated_at INTEGER, updated_at_ms INTEGER, recency_at INTEGER, recency_at_ms INTEGER,
    archived INTEGER, first_user_message TEXT)`);
  db.prepare("INSERT INTO threads VALUES (?, '', ?, ?, 1, 1000, 1, 1000, 0, '')")
    .run("exact-owner", directory, rolloutPath);
  db.close();
  const deliveryId = `agent-${"a".repeat(64)}`;
  const prompt = renderRabiDelivery({
    messageSource: { type: "agent", agentAdapter: "grokBot", sessionId: "external-owner", sessionName: "External owner" },
    messageContent: "Exact original reply",
    controlBlocks: ["[回传参数]\n" + JSON.stringify({ deliveryId, responsePolicy: "none" })]
  });
  const source = { kind: "service", managerInstanceId: "stable-manager", agentId: "external-agent", provider: "grokBot",
    sessionId: "external-owner", authorizationIncarnation: "account-epoch" } as const;
  const target = { kind: "local", managerInstanceId: "stable-manager", agentId: "receiver-agent", provider: "codex",
    sessionId: "exact-owner", authorizationIncarnation: "receiver-epoch" } as const;
  const delivery: PreparedEndpointDelivery = { deliveryId, generation: "original-preparation", source, target,
    prompt, promptHash: agentDeliveryPromptHash(prompt), executionOptions: { cwd: directory },
    executionOptionsHash: "original-options-hash", state: "dispatching", preparation: { deliveryId, responsePolicy: "none",
      source: { threadId: source.sessionId, agentType: "agent", agentAdapter: "grokBot", endpoint: source },
      target: { threadId: target.sessionId, agentType: "agent", agentAdapter: "codex", endpoint: target } } };
  // The Desktop task identity is stable even when its default path spelling differs.
  const mappedDirectory = path.join(directory, "mapped-workspace");
  fs.mkdirSync(mappedDirectory);
  const outbound = { ...delivery, executionOptions: { cwd: mappedDirectory } };
  const sent: Array<{ threadId: string; cwd: string }> = [];
  const transport: Parameters<typeof executeCodexOwner>[3] = {
    sendCodex: async request => {
      if (request.cwd.endsWith("missing-drive")) throw new CodexDesktopPromptNotSentError(new Error("Desktop could not open the execution directory."));
      sent.push(request);
      return { threadId: request.threadId, action: "started", openedThread: false, transport: "desktop-ipc" };
    }
  };
  await executeCodexOwner(outbound, {}, () => {}, transport);
  assert.equal(sent[0]?.threadId, target.sessionId);
  assert.equal(sent[0]?.cwd, mappedDirectory);
  await assert.rejects(executeCodexOwner({ ...outbound, executionOptions: { cwd: path.join(directory, "missing-drive") } },
    {}, () => {}, transport), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(executeCodexOwner({ ...outbound, executionOptions: { cwd: "relative-path" } },
    {}, () => {}, transport), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(executeCodexOwner({ ...outbound, target: { ...target, kind: "instance" } }, {}, () => {}, transport),
    { code: "AGENT_WORKSPACE_MISMATCH" });
  assert.equal(sent.length, 1);

  const suffix = "\n\n[投递编号]\ndeliveryId: 12345678-1234-4567-8123-123456789abc";
  const identity = JSON.stringify({ type: "session_meta", payload: { id: target.sessionId } }) + "\n";
  const writeMessage = (text: string, role = "user") => fs.writeFileSync(rolloutPath,
    identity + JSON.stringify({ type: "response_item", payload: { type: "message", role, content: [{ type: "input_text", text }] } }) + "\n");
  for (const altered of ["quoted\n" + prompt + suffix, prompt.replace("Exact", "Altered") + suffix,
    prompt + suffix + suffix, prompt + suffix + "\nextra", prompt.replace(deliveryId, `agent-${"b".repeat(64)}`) + suffix]) {
    writeMessage(altered);
    assert.equal(await recoverEndpointOwnerReceipt(delivery, () => {}), undefined);
  }
  for (const role of ["assistant", "tool"]) {
    writeMessage(prompt + suffix, role);
    assert.equal(await recoverEndpointOwnerReceipt(delivery, () => {}), undefined);
  }
  const releaseLate = noteCodexDesktopLateStartForTest("exact-owner", deliveryId);
  fs.writeFileSync(rolloutPath, "");
  assert.equal((await recoverEndpointOwnerReceipt(delivery, () => {}))?.action, "receipt_recovered");
  await assert.rejects(recoverEndpointOwnerReceipt({ ...delivery, deliveryId: `agent-${"c".repeat(64)}` }, () => {}), { code: "CODEX_ROLLOUT_IDENTITY_MISSING" });
  releaseLate();
  await assert.rejects(recoverEndpointOwnerReceipt(delivery, () => {}), { code: "CODEX_ROLLOUT_IDENTITY_MISSING" });
  for (const text of [prompt, prompt + suffix, (prompt + suffix).replace(/\n/g, "\r\n")]) {
    writeMessage(text);
    let checks = 0;
    const receipt = await recoverEndpointOwnerReceipt(delivery, () => { checks++; });
    assert.deepEqual(receipt, { deliveryId, generation: delivery.generation, endpoint: target,
      promptHash: delivery.promptHash, executionOptionsHash: delivery.executionOptionsHash,
      accepted: true, action: "receipt_recovered", transport: "desktop-ipc" });
    assert.ok(checks >= 3);
  }
  writeMessage(prompt + suffix);
  await assert.rejects(recoverEndpointOwnerReceipt(delivery, () => { throw new Error("owner revoked"); }), /owner revoked/);
  const history = Array.from({ length: 150 }, (_, index) => JSON.stringify({ type: "response_item",
    payload: { type: "message", role: "user", content: [{ type: "input_text", text: `Unrelated historical message ${index}` }] } }) + "\n").join("");
  for (const matching of [false, true]) {
    writeMessage(matching ? prompt + suffix : "Unrelated final message");
    fs.writeFileSync(rolloutPath, identity + history + fs.readFileSync(rolloutPath, "utf8").slice(identity.length));
    let checks = 0;
    const receipt = await recoverEndpointOwnerReceipt(delivery, async () => { checks++; await Promise.resolve(); });
    assert.equal(receipt?.accepted, matching ? true : undefined);
    assert.equal(checks, 3, "authority reads must stay bounded as unrelated history grows");
    let revoked = false, revocationChecks = 0;
    await assert.rejects(recoverEndpointOwnerReceipt(delivery, async () => {
      revocationChecks++;
      if (revoked) throw new Error("owner revoked during scan");
      if (revocationChecks === 2) queueMicrotask(() => { revoked = true; });
    }), /owner revoked during scan/, "both matched and exhausted scans recheck the original authority");
    assert.equal(revocationChecks, 3);
    let sends = 0, writes = 0, attempts = 0, productionChecks = 0;
    const prepared = { ...delivery, executionOptionsHash: endpointExecutionOptionsHash(delivery.executionOptions) };
    const recovered = await manageInstanceAgent("reconcile_prepared_delivery", { delivery: prepared }, {
      rootDir: directory, defaultWorkspace: directory, allowedWorkspaces: [directory], invokeAgentOperation: invokeCodexFixture,
      endpointExecution: { endpoint: target, assertAuthorized: async () => { productionChecks++; },
        readReceipt: async () => undefined, readNotSent: async () => undefined,
        beginAttempt: async () => { attempts++; return true; }, writeReceipt: async () => { writes++; } },
      ownerTransport: { sendCodex: async () => { sends++; throw new Error("recovery must never send"); } }
    }) as { accepted?: boolean } | undefined;
    assert.equal(recovered?.accepted, matching ? true : undefined);
    assert.equal(sends, 0);
    assert.equal(writes, matching ? 1 : 0);
    assert.equal(attempts, matching ? 1 : 0);
    assert.ok(productionChecks <= 10, "the production prepared-recovery chain keeps authority reads independent of history size");
  }
  const archivedDb = new DatabaseSync(path.join(directory, "state_5.sqlite"));
  archivedDb.exec("UPDATE threads SET archived = 1");
  archivedDb.close();
  assert.equal((await recoverEndpointOwnerReceipt(delivery, () => {}))?.action, "receipt_recovered", "archiving a task does not erase its original accepted message");
  assert.equal(await recoverEndpointOwnerReceipt({ ...delivery, promptHash: "wrong-original-hash" }, () => {}), undefined);
  assert.equal(await recoverEndpointOwnerReceipt({ ...delivery, deliveryId: "different-original-id" }, () => {}), undefined);
});
