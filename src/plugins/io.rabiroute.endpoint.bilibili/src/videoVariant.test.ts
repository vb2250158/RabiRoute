import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ownMessageEndpointEgress, type MessageEndpointVariantSendInput, type PluginContext } from "@rabiroute/plugin-sdk";
import { createBilibiliVideoEgress } from "./videoVariant.js";
import { handleAgentSend, type AgentSendRequest } from "../../../agentSend.js";
import { AGENT_SEND_WIRE_SCHEMA } from "../../../agentSendContracts.js";
import { agentSendVariantDescriptions, prepareAgentSendVariant, withAgentSendVariant } from "../../../agentSendVariant.js";
import { compilePluginDataSchema } from "../../../manager/apiOperationContract.js";
import { executeIdempotentAgentSend, replayAgentSendReceipt } from "../../../manager/agentSendIdempotency.js";
import { AgentUploadStore } from "../../../manager/agentUploadStore.js";
import { withManagedUpload } from "../../../manager/managedEndpointAttachment.js";
import { executeRouteCatalogTransaction, type RouteCatalogTransactionOperation } from "../../../manager/routeCatalogTransaction.js";
import { classifyRouteChange, endpointRouteProjection } from "../../../plugin-runtime-host/messageEndpointRouteConfig.js";

const gateway = { id: "test-gateway", gatewayPort: 23001, messageAdapters: ["bilibili"], routeProfiles: [{ id: "test-route" }] };
const accountId = "42";
const success = { submitted: true, uncertain: false, bvid: "BV1ab2cd3456" };
const metadata = { title: "标题", desc: "简介", tid: 231, tags: ["标签一", "标签二"], original: false,
  noReprint: false, source: "示例来源", neutralMark: "含AI生成内容", delayTime: 1900000000 };
const upload = () => ({ fileId: randomUUID(), fileSha256: "a".repeat(64) });
const data = { ...metadata, video: upload(), cover: upload() };
const manager = { readOnly: false, readRoute: () => gateway, routeDataDir: () => "test-dir" };
const social = { submitBilibiliVideo: async () => success };
const input: MessageEndpointVariantSendInput = {
  deliveryId: "submission", gatewayId: gateway.id, routeId: "test-route", target: { accountId }, sourceDataDirs: [], data,
  attachments: [{ kind: "file", path: "managed-video", fileName: "test.mp4" }, { kind: "image", path: "managed-cover", fileName: "test.jpg" }]
};

async function temporaryRoot(t: TestContext) {
  const prefix = path.join(await fs.realpath(os.tmpdir()), "bilibili-egress-test-");
  const root = await fs.mkdtemp(prefix);
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(prefix) && path.dirname(root) === path.dirname(prefix));
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

test("only a writable Manager with the submission method advertises bilibili.video-submit", () => {
  for (const unavailable of [createBilibiliVideoEgress(manager), createBilibiliVideoEgress(manager, {}),
    createBilibiliVideoEgress({ ...manager, readOnly: true }, social)]) {
    assert.deepEqual(unavailable.operations, {});
    assert.equal(unavailable.sendVariants, undefined);
  }
  const shape = createBilibiliVideoEgress(manager, social).sendVariants![0];
  assert.equal(shape.type, "bilibili.video-submit");
  const params = compilePluginDataSchema(shape.paramsSchema);
  const valid = compilePluginDataSchema(shape.dataSchema);
  assert.ok(params({ accountId }));
  for (const target of [{ accountId: 42 }, { accountId: "0" }, { accountId: "OPEN_ID" }, { accountId, path: "forbidden" }]) assert.ok(!params(target));
  assert.ok(valid(data));
  const { source: _source, ...withoutSource } = data;
  assert.ok(valid({ ...withoutSource, original: true, desc: "", cover43: upload() }));
  for (const rejected of [withoutSource, { ...data, original: true }, { ...data, video: "file.mp4" }, { ...data, file: "file.mp4" },
    { ...data, video: { ...data.video, fileName: "file.mp4" } }, { ...data, cover: { ...data.cover, path: "cover.jpg" } },
    { ...data, cover43: "cover.jpg" }, { ...data, cover43: { fileId: data.video.fileId } }, { ...data, title: " " },
    { ...data, title: "字".repeat(81) }, { ...data, desc: "字".repeat(2001) }, { ...data, source: "字".repeat(201) },
    { ...data, tags: [] }, { ...data, tags: Array(11).fill("标签") }, { ...data, tid: "231" }, { ...data, noReprint: null }]) assert.ok(!valid(rejected));
  assert.equal(shape.readText(data), "标题\n简介\n标签一\n标签二\n示例来源\n含AI生成内容");
  assert.deepEqual(shape.readMedia!(data).attachments, [{ kind: "file", ...data.video }, { kind: "image", ...data.cover }]);
});

test("requires the original enabled Route and matching saved UID; creator references never grant access", async () => {
  let calls = 0;
  const service = { submitBilibiliVideo: async () => { calls++; return success; } };
  function send(overrides: object, inbox?: string, request = input) {
    return createBilibiliVideoEgress({ ...manager, readRoute: () => ({ ...gateway, ...overrides }) }, service,
      dir => { assert.equal(dir, "test-dir"); return inbox; }).operations.submitBilibiliVideo!(request);
  }
  for (const route of [{}, { bilibiliCreatorRef: accountId }, { bilibiliPublishUid: "43" }, { bilibiliPublishUid: 42 }]) {
    await assert.rejects(send(route), /未绑定/);
  }
  await assert.rejects(send({ bilibiliPublishUid: "43" }, accountId), /未绑定/);
  await assert.rejects(send({ bilibiliPublishUid: accountId }, "43"), /未绑定/);
  for (const route of [{ id: "wrong" }, { enabled: false }, { routeProfiles: [{ id: "other" }] },
    { routeProfiles: [{ id: "test-route", enabled: false }] }, { messageAdapters: [] }, { messageAdaptersDisabled: ["bilibili"] },
    { messageAdapterPolicies: { bilibili: { outputEnabled: false } } },
    { messageAdapterPolicies: { bilibili: { supportedOutputs: ["file", "text"] } } }]) await assert.rejects(send(route, accountId), /Route/);
  await assert.rejects(send({}, accountId, { ...input, attachments: input.attachments!.slice(0, 1) }), /附件/);
  await assert.rejects(send({}, accountId, { ...input, data: { ...data, cover43: upload() } }), /附件/);
  await assert.rejects(createBilibiliVideoEgress(manager, service, () => { throw new Error("sensitive"); })
    .operations.submitBilibiliVideo!(input), /^Error: 无法核对当前 Route 的 B 站消息账号。$/);
  assert.equal(calls, 0);
  assert.equal((await send({}, accountId)).messageId, success.bvid);
  assert.equal((await send({ bilibiliPublishUid: accountId })).messageId, success.bvid);
  assert.equal((await send({ bilibiliPublishUid: accountId }, accountId)).messageId, success.bvid);
  assert.equal(calls, 3);
});

test("a saved publish UID survives Route CAS and reload as an endpoint-only change", async t => {
  const rootDir = await temporaryRoot(t);
  function apply(operationId: string, operation: RouteCatalogTransactionOperation) {
    return executeRouteCatalogTransaction({ requestId: operationId, attemptToken: operationId, operationId, rootDir,
      routeRoot: path.join(rootDir, "data", "route"), rolesRoot: path.join(rootDir, "data", "roles"),
      managerPort: 31337, readOnly: operation.kind === "capture", operation });
  }
  const initial = apply("seed", { kind: "replace", config: { gateways: [{ id: "test-route", configName: "test-route",
    messageAdapters: ["bilibili"], messageServiceConnection: true, gatewayPort: 23001 }] } });
  const before = initial.gateways[0];
  const definition = { ...before, bilibiliPublishUid: accountId };
  const saved = apply("configure", { kind: "upsert", previousId: before.id, definition, expectedContentHash: initial.routeConfigHash });
  const reload = apply("reload", { kind: "capture", resolveOperationId: "configure" });
  assert.equal(reload.resolvedMutation?.state, "committed");
  assert.equal(reload.routeConfigHash, saved.routeConfigHash);
  const declaration = JSON.parse(await fs.readFile(new URL("../route-config.json", import.meta.url), "utf8"));
  assert.equal(endpointRouteProjection(reload.gateways[0], declaration).bilibiliPublishUid, accountId);
  assert.deepEqual(classifyRouteChange(before, reload.gateways[0], [declaration]), {
    kind: "endpoint", sharedChanged: false, endpointTypes: ["bilibili"], restartReasons: []
  });
});

test("staged media uses one account directory, immutable verified bytes and no caller-controlled paths", async t => {
  const dir = await temporaryRoot(t);
  const root = path.join(dir, "bilibili-outbox", accountId);
  await fs.mkdir(root, { recursive: true });
  const bytes = Buffer.alloc(1024 * 1024 + 57, 0x5a);
  const digest = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
  const video = { stagedSha256: digest(bytes) };
  const cover = { stagedSha256: digest("wide") };
  const cover43 = { stagedSha256: digest("secondary") };
  const videoFile = path.join(root, `${video.stagedSha256}.mp4`);
  const coverFile = path.join(root, `${cover.stagedSha256}.jpg`);
  await fs.writeFile(videoFile, bytes);
  await fs.writeFile(coverFile, "wide");
  await fs.writeFile(path.join(root, `${cover43.stagedSha256}.jpg`), "secondary");
  const request = { ...input, attachments: undefined, data: { ...metadata, video, cover, cover43 } };
  const route = { ...manager, routeDataDir: () => dir, readRoute: () => ({ ...gateway, bilibiliPublishUid: accountId }) };
  let calls = 0, snapshotPath = "";
  const egress = createBilibiliVideoEgress(route, { async submitBilibiliVideo(value) {
    calls++;
    snapshotPath = value.file;
    assert.notEqual(value.file, videoFile);
    assert.equal(value.fileName, "video.mp4");
    assert.equal(value.expectedUid, accountId);
    await fs.writeFile(videoFile, "source changed after staging");
    assert.deepEqual(await fs.readFile(value.file), bytes);
    assert.equal(await fs.readFile(value.cover, "utf8"), "wide");
    assert.equal(await fs.readFile(value.cover43!, "utf8"), "secondary");
    return success;
  } });
  const shape = egress.sendVariants![0];
  const valid = compilePluginDataSchema(shape.dataSchema);
  assert.ok(valid(request.data));
  assert.ok(valid({ ...metadata, video, cover }));
  assert.deepEqual(shape.readMedia!(request.data), { kinds: ["file", "image"] });
  for (const patch of [{ video: upload() }, { cover: upload() }, { cover43: upload() }, { video: { ...video, ...upload() } },
    { cover: { ...cover, path: "arbitrary.jpg" } }, { video: { stagedSha256: "../arbitrary" } },
    { video: { stagedSha256: "A".repeat(64) } }, { video: { url: "https://example.invalid/test.mp4" } }]) {
    assert.ok(!valid({ ...request.data, ...patch }));
  }
  const send = egress.operations.submitBilibiliVideo!;
  await assert.rejects(send({ ...request, attachments: input.attachments }), /混用/);
  await assert.rejects(send({ ...request, target: { accountId: "43" } }), /未绑定/);
  const refused = /^Error: B 站暂存文件不可用，/;
  await assert.rejects(send({ ...request, data: { ...request.data, video: { stagedSha256: "../arbitrary" } } }), refused);
  await assert.rejects(send({ ...request, data: { ...request.data, video: { stagedSha256: "0".repeat(64) } } }), refused);
  const linked = path.join(dir, "hardlink.jpg");
  await fs.link(coverFile, linked);
  await assert.rejects(send(request), refused);
  assert.equal(path.dirname(linked), dir);
  await fs.unlink(linked);
  for (const component of ["bilibili-outbox", accountId]) {
    const redirected = path.join(dir, "redirected-" + component);
    const link = component === accountId ? path.join(redirected, "bilibili-outbox", accountId) : path.join(redirected, "bilibili-outbox");
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(component === accountId ? root : path.dirname(root), link, "junction");
    const redirectedSend = createBilibiliVideoEgress({ ...route, routeDataDir: () => redirected }, social).operations.submitBilibiliVideo!;
    await assert.rejects(redirectedSend(request), refused);
  }
  const oversized = Buffer.alloc(10 * 1024 * 1024 + 1);
  const largeCover = { stagedSha256: digest(oversized) };
  await fs.writeFile(path.join(root, `${largeCover.stagedSha256}.jpg`), oversized);
  await assert.rejects(send({ ...request, data: { ...request.data, cover: largeCover } }), refused);
  await fs.writeFile(coverFile, "fake");
  await assert.rejects(send(request), refused);
  await fs.writeFile(coverFile, "wide");
  let reads = 0;
  const revoked = createBilibiliVideoEgress(route, social, () => ++reads === 1 ? accountId : "43");
  await assert.rejects(revoked.operations.submitBilibiliVideo!(request), /未绑定/);
  assert.equal(calls, 0);
  assert.equal((await send(request)).messageId, success.bvid);
  await assert.rejects(fs.stat(path.dirname(snapshotPath)), { code: "ENOENT" });
  await assert.rejects(send(request), refused);
  assert.equal(calls, 1);
});

test("only the social-media owner's sanitized refusal reason is exposed", async () => {
  const safeReason = "B 站拒绝投稿（错误码 -123）。";
  const refused = createBilibiliVideoEgress(manager, { submitBilibiliVideo: async () => ({
    submitted: false, uncertain: false, safeReason, error: "sensitive" }) }, () => accountId);
  await assert.rejects(refused.operations.submitBilibiliVideo!(input), { message: safeReason });
});

test("AgentSend leases all media, checks policies, and never resubmits a completed or uncertain delivery", async t => {
  const rootDir = await temporaryRoot(t);
  const store = new AgentUploadStore({ rootDir: path.join(rootDir, "uploads") });
  function managed(fileName: string) {
    const content = Buffer.from(fileName);
    const saved = store.upload({ owner: { nodeId: "test-node", agentId: "test-agent" }, uploadId: randomUUID(),
      fileName, content, sha256: createHash("sha256").update(content).digest("hex") });
    return { fileId: saved.id, fileSha256: saved.sha256 };
  }
  const media = { video: managed("video.mp4"), cover: managed("wide.png"), cover43: managed("second.jpg") };
  const request = { deliveryId: "test-delivery", sender: { agentType: "codex", sessionId: "test-session" },
    routeId: "test-route", channel: "bilibili", params: { accountId }, payload: { type: "bilibili.video-submit", data: { ...metadata, ...media } } };
  assert.ok(compilePluginDataSchema(AGENT_SEND_WIRE_SCHEMA)(request));
  let calls = 0;
  let result: () => { submitted: boolean; uncertain: boolean; bvid?: string; error?: string } = () => success;
  const definition = createBilibiliVideoEgress(manager, { async submitBilibiliVideo(value) {
    calls++;
    const { file, cover, cover43, ...fields } = value;
    assert.deepEqual(fields, { ...metadata, expectedUid: accountId, fileName: "video.mp4", coverName: "wide.png", cover43Name: "second.jpg" });
    for (const [index, filename] of [file, cover, cover43!].entries()) {
      assert.equal(await fs.readFile(filename, "utf8"), ["video.mp4", "wide.png", "second.jpg"][index]);
      assert.ok((await fs.readdir(path.dirname(filename))).some(name => name.startsWith(".lease-")));
    }
    return result();
  } }, () => accountId);
  const context = {
    identity: { pluginId: "io.rabiroute.endpoint.bilibili", host: "manager", instanceId: "test-endpoint", version: "1.0.0",
      revision: "a".repeat(64), activationId: "test-activation", managerInstanceId: "test-manager", applicationGenerationId: "test-generation" },
    lifecycle: { signal: new AbortController().signal }, effects: { adopt() {} },
    publication: { add(value: { publish(): void }) { value.publish(); } },
    services: { provide(capability: string) { assert.equal(capability, "endpoint.bilibili.egress@1"); },
      optional: () => ({ manager: { prepareSendVariant: prepareAgentSendVariant } }) }
  } as unknown as PluginContext;
  const provider = ownMessageEndpointEgress(context, definition);
  assert.equal(agentSendVariantDescriptions("bilibili", provider)[0].type, request.payload.type);
  const send = (body: AgentSendRequest, enabled = true) => withAgentSendVariant(body, provider, () =>
    executeIdempotentAgentSend(body, { rootDir, deliver: () => handleAgentSend(body, {
      rootDir, routeRoot: rootDir, rolesRoot: rootDir, runtimes: [{ ...gateway, messageAdapterPolicies: { bilibili: { outputEnabled: enabled } } }],
      withManagedGroupFile: (fileId, fileSha256, action) => withManagedUpload(store, { fileId, fileSha256 }, () => {}, action)
    }) }));
  assert.equal((await send({ ...request, deliveryId: "blocked" }, false)).body.status, "blocked");
  assert.equal(calls, 0);
  const sent = await send(request);
  assert.equal(sent.body.status, "sent", sent.body.reason);
  assert.equal(sent.body.sentMessageId, success.bvid);
  assert.equal((await send(request)).body.idempotency.duplicate, true);
  assert.equal(replayAgentSendReceipt(rootDir, { ...request, params: { accountId: "43" } })?.body.idempotency.state, "conflict");
  assert.equal(calls, 1);
  for (const outcome of [() => ({ ...success, bvid: "bad" }), () => ({ ...success, uncertain: true }),
    () => ({ submitted: false, uncertain: false, error: "sensitive" }), () => { throw new Error("sensitive"); }]) {
    result = outcome;
    const pending = { ...request, deliveryId: randomUUID() };
    const before: number = calls;
    const first = await send(pending);
    assert.equal(first.body.idempotency.state, "uncertain");
    assert.doesNotMatch(first.body.reason!, /sensitive/);
    assert.equal((await send(pending)).body.idempotency.state, "uncertain");
    assert.equal(calls, before + 1);
  }
  assert.equal(provider.inspect().activeLeases, 0);
});
