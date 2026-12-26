import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { MessageEndpointEgressProvider, MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { handleAgentSend, type AgentSendRequest } from "../../../../agentSend.js";
import { AGENT_SEND_WIRE_SCHEMA } from "../../../../agentSendContracts.js";
import { agentSendVariantDescriptions, withAgentSendVariant } from "../../../../agentSendVariant.js";
import { executeIdempotentAgentSend, replayAgentSendReceipt } from "../../../../manager/agentSendIdempotency.js";
import { AgentUploadStore } from "../../../../manager/agentUploadStore.js";
import { compilePluginDataSchema } from "../../../../manager/apiOperationContract.js";
import { withManagedUpload } from "../../../../manager/managedEndpointAttachment.js";
import { createNapcatVideoProducer } from "./egressProducers.js";

test("napcat.video checks the group and managed upload, enforces file output and replays only the original receipt", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "napcat-video-send-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const store = new AgentUploadStore({ rootDir: path.join(rootDir, "uploads") });
  const content = Buffer.from("offline video fixture");
  const saved = store.upload({ owner: { nodeId: "test-node", agentId: "test-agent" }, uploadId: randomUUID(),
    fileName: "clip.mp4", content, sha256: createHash("sha256").update(content).digest("hex") });
  const attachment = { fileId: saved.id, fileSha256: saved.sha256 };
  const params = { target: "group", groupId: "123", instanceId: "test-instance" };
  const request = { deliveryId: "video-send", sender: { agentType: "codex", sessionId: "test-session" },
    routeId: "test-route", channel: "napcat", params, payload: { type: "napcat.video", data: { attachment } } };
  assert.ok(compilePluginDataSchema(AGENT_SEND_WIRE_SCHEMA)(request));

  const { variant } = createNapcatVideoProducer({ route: () => undefined });
  const calls: MessageEndpointVariantSendInput[] = [];
  let messageId = "-12345";
  const provider: MessageEndpointEgressProvider = {
    identity: { pluginId: "io.rabiroute.endpoint.napcat", host: "manager", version: "1.0.0", revision: "a".repeat(64),
      instanceId: "endpoint:napcat", applicationGenerationId: "test", managerInstanceId: "test-manager", activationId: "test-video" },
    sendVariants: { [variant.type]: variant },
    inspect: () => ({ accepting: true, activeLeases: 0 }),
    runAcceptedWork: async operation => operation(),
    acquire(snapshot) {
      return { snapshot, async call<T>(operation: string, args: readonly unknown[]) {
        assert.equal(operation, variant.operation);
        const input = args[0] as MessageEndpointVariantSendInput;
        calls.push(input);
        assert.deepEqual(input.target, params);
        assert.deepEqual(input.data, { attachment });
        assert.equal(input.attachments?.length, 1);
        const file = input.attachments![0];
        assert.equal(file.kind, "file");
        assert.equal(file.fileName, "clip.mp4");
        assert.deepEqual(await fs.readFile(file.path), content);
        assert.ok((await fs.readdir(path.dirname(file.path))).some(name => name.startsWith(".lease-")));
        return { messageId } as T;
      }, release() {} };
    }
  };
  const [published] = agentSendVariantDescriptions("napcat", provider);
  assert.equal(published.type, request.payload.type);
  assert.equal(published.receiptMode, "message");
  assert.equal(published.allowEmptyText, true);
  const send = (body: AgentSendRequest, output: "file" | "text" = "file") => withAgentSendVariant(body, provider, () =>
    executeIdempotentAgentSend(body, { rootDir, deliver: () => handleAgentSend(body, {
      rootDir, routeRoot: rootDir, rolesRoot: rootDir,
      runtimes: [{ id: request.routeId, messageAdapters: ["napcat"], messageAdapterPolicies: { napcat: { supportedOutputs: [output] } } }],
      withManagedGroupFile: (fileId, fileSha256, action) => withManagedUpload(store, { fileId, fileSha256 }, () => {}, action)
    }) }));

  for (const target of [{ ...params, target: "private" }, { ...params, userId: "456" }, { ...params, groupId: "0" },
    { target: "group", groupId: params.groupId }, { target: "group", instanceId: params.instanceId }]) {
    await assert.rejects(send({ ...request, params: target }), { code: "AGENT_SEND_VARIANT_PARAMS_INVALID" });
  }
  for (const data of [{ attachment, text: "caption" }, { attachment: { fileId: saved.id } },
    { attachment: { ...attachment, path: "clip.mp4" } }, { url: "https://example.invalid/clip.mp4" }]) {
    await assert.rejects(send({ ...request, payload: { ...request.payload, data } }), { code: "AGENT_SEND_VARIANT_DATA_INVALID" });
  }
  assert.equal((await send({ ...request, deliveryId: "blocked" }, "text")).body.status, "blocked");
  const changed = { ...request.payload, data: { attachment: { ...attachment, fileSha256: "0".repeat(64) } } };
  assert.notEqual((await send({ ...request, deliveryId: "wrong-hash", payload: changed })).body.status, "sent");
  assert.equal(calls.length, 0);

  const sent = await send(request);
  assert.equal(sent.body.status, "sent", sent.body.reason);
  assert.equal(sent.body.sentMessageId, messageId);
  assert.equal((await send(request)).body.idempotency.duplicate, true);
  assert.equal(replayAgentSendReceipt(rootDir, { ...request, payload: changed })?.body.idempotency.state, "conflict");
  assert.equal(calls.length, 1);

  messageId = "0";
  const pending = { ...request, deliveryId: "missing-id" };
  assert.equal((await send(pending)).body.idempotency.state, "uncertain");
  assert.equal((await send(pending)).body.idempotency.state, "uncertain");
  assert.equal(calls.length, 2);
});
