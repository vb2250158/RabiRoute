import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleAgentThreadRequest, type AgentThreadDriver, type AgentThreadRequest } from "../agentThreads.js";
import { readPersonaChatHistory } from "../personaChatHistory.js";
import { recordPersonaAgentDelivery } from "./personaAgentDeliveryHistory.js";

const source = "019f0000-0000-7000-8000-000000000011";
const target = "019f0000-0000-7000-8000-000000000012";
const request: AgentThreadRequest = {
  action: "send", threadId: target, sourceThreadId: source, sourceAgentType: "agent", responsePolicy: "none",
  cwd: process.cwd(), prompt: "**Delivery body**", messageSource: {
    type: "agent", agentAdapter: "codex", sessionId: source, sessionName: "Source task", workspace: process.cwd()
  }
};

for (const state of ["delivered", "unconfirmed", "failed"] as const) {
  test(`Agent delivery ${state} records the actual send outcome and preserves routing`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-delivery-history-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const changed: string[] = [];
    const dependencies = {
      roleForTask: (id: string) => id === source ? "SourcePersona" : "TargetPersona",
      roleDir: (id: string) => path.join(root, id), changed: (id: string) => { changed.push(id); }
    };
    const driver: AgentThreadDriver = {
      read: async id => ({ id, title: "Verified task", cwd: process.cwd() }),
      create: async () => { throw new Error("unexpected create"); },
      send: async () => {
        if (state !== "delivered") {
          const error = new Error("delivery fixture");
          if (state === "unconfirmed") error.name = "CodexDesktopDeliveryUnconfirmedError";
          throw error;
        }
      }
    };
    const operation = handleAgentThreadRequest(request, {
      allowedWorkspaces: [process.cwd()],
      onChatHistoryDelivery: (body, result) => recordPersonaAgentDelivery(body, result, dependencies)
    }, driver);
    if (state === "failed") {
      await assert.rejects(operation, /delivery fixture/);
      assert.deepEqual(changed, []);
      return;
    }
    const result = await operation;
    assert.equal(result.data.status, state === "unconfirmed" ? "delivery_unconfirmed" : "delivered");
    await recordPersonaAgentDelivery(request, result, dependencies);
    assert.deepEqual(changed, ["SourcePersona", "TargetPersona"]);
    for (const role of changed) {
      const page = await readPersonaChatHistory(path.join(root, role));
      assert.equal(page.entries.length, 1);
      assert.equal(page.entries[0].sessionId, source);
      assert.equal(page.entries[0].targetSessionId, target);
      assert.equal(page.entries[0].deliveryStatus, state);
      assert.equal(page.entries[0].turnId, undefined);
      assert.equal(page.entries[0].text, request.prompt);
    }
  });
}

test("same-persona delivery emits once; unknown ownership emits nothing", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-delivery-scope-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let changed = 0;
  const result = { statusCode: 202, data: { threadId: target, delivery: { deliveryId: "delivery", status: "delivered" } } };
  await recordPersonaAgentDelivery(request, result, { roleForTask: () => "Example", roleDir: () => root, changed: () => { changed++; } });
  await recordPersonaAgentDelivery(request, result, { roleForTask: () => undefined, roleDir: () => root, changed: () => { changed++; } });
  assert.equal(changed, 1);
  assert.equal((await readPersonaChatHistory(root)).entries.length, 1);
});

test("history write failure cannot turn accepted delivery into a failed send", async () => {
  const result = await handleAgentThreadRequest(request, {
    allowedWorkspaces: [process.cwd()], onChatHistoryDelivery: async () => { throw new Error("history unavailable"); }
  }, {
    read: async id => ({ id, title: "Source task", cwd: process.cwd() }),
    create: async () => { throw new Error("unexpected create"); }, send: async () => undefined
  });
  assert.equal(result.data.status, "delivered");
  assert.equal(result.data.chatHistoryWarning, "history unavailable");
});

test("new delivery saves the target name and sanitized remote owner", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-delivery-names-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await recordPersonaAgentDelivery(request, {
    statusCode: 200, data: { threadId: target, thread: { id: target, title: "Review task" }, delivery: { deliveryId: "named", status: "delivered" } }
  }, {
    roleForTask: () => "Example", roleDir: () => root, changed: () => {},
    readDeliveryParties: () => new Map([["named", {
      source: { threadId: source, agentType: "agent" },
      target: { threadId: target, agentType: "agent", endpoint: { kind: "instance", provider: "codex", agentId: "agent", sessionId: target,
        nodeId: "remote-node", instanceId: "remote-node", managerInstanceId: "manager", authorizationIncarnation: "private-proof" } }
    }]])
  });
  const [record] = (await readPersonaChatHistory(root)).entries;
  assert.equal(record.targetSessionTitle, "Review task");
  assert.equal(record.targetTaskOwner?.nodeId, "remote-node");
  assert.equal(JSON.stringify(record).includes("private-proof"), false);
});
import { recordCommittedEndpointHistory } from "./personaAgentDeliveryHistory.js";
import type { PreparedEndpointDelivery } from "../agentRequests/endpointDelivery.js";

test("confirmed connected sends are visible in role history under both old and new IDs", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-confirmed-history-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const endpoint = { kind: "local", sessionId: target, provider: "codex", agentId: "local:codex",
    managerInstanceId: "manager", authorizationIncarnation: "private" } as const;
  const delivery = {
    deliveryId: "agent-original", callerDeliveryId: "caller-original",
    source: { kind: "connection", id: "connection-original" }, target: endpoint,
    preparation: { requestId: "request-original", source: { threadId: "" },
      target: { threadId: target, threadName: "Target", endpoint } },
    prompt: "## 消息源\n- 事件 ID：agent-original\n\n## 消息内容\n已确认的投递\n\n[回传参数]\n{}",
  } as PreparedEndpointDelivery;
  const changed: string[] = [];
  const dependencies = {
    roleForTask: (id: string) => id === target ? "TargetPersona" : undefined,
    roleDir: () => root,
    changed: (id: string) => changed.push(id),
  };
  await recordCommittedEndpointHistory(delivery, dependencies);
  await recordCommittedEndpointHistory(delivery, dependencies);
  assert.deepEqual(changed, ["TargetPersona"]);
  for (const lookupId of ["agent-original", "caller-original", "CONNECTION-ORIGINAL", "request-original", target]) {
    const { entries } = await readPersonaChatHistory(root, undefined, 10, { lookupId });
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.text, "已确认的投递");
    assert.equal(entries[0]?.deliveryStatus, "delivered");
  }
});
