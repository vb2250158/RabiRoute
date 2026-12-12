import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { AgentRequestStore } from "../agentRequests/store.js";
import { executeEndpointAgentDelivery } from "../agentRequests/endpointDelivery.js";
import { createAgentEndpointDelivery, type AgentEndpointDeliveryContext } from "./agentEndpointDelivery.js";
import { createPeerAgentEndpointBridge, type PeerAgentEndpointBridge, type PeerAgentEndpointOptions } from "./peerAgentEndpointBridge.js";
import type { AgentThreadRequest, AgentThreadRemoteSource } from "../agentThreads.js";
import { agentReplyRequest } from "../agentRequests/replyParameters.js";
import { remoteAgentTargetKey, resolvePrimaryAgentTarget } from "../shared/routeAgentTargets.js";
import { normalizeAgentInstanceBinding } from "../shared/agentInstance.js";
import { setTimeout as sleep } from "node:timers/promises";
import { PeerRequestNotDispatchedError } from "../peerTunnel/runtime.js";

test("peer target keys retain owning PC while old connector identities remain unchanged", () => {
  const binding = { ownerDeviceId: "pc-b", instanceId: "instance", agentId: "codex" };
  assert.deepEqual(normalizeAgentInstanceBinding(binding), binding);
  assert.equal(remoteAgentTargetKey({ instanceId: "instance", agentId: "codex" }), "remote:instance:codex");
  assert.notEqual(remoteAgentTargetKey(binding), remoteAgentTargetKey({ ...binding, ownerDeviceId: "pc-c" }));
  const id = remoteAgentTargetKey(binding);
  assert.deepEqual(resolvePrimaryAgentTarget({ agentAdapters: [], remoteAgentTargets: [{ ...binding, id, provider: "codex" }], primaryAgentTarget: id })?.binding, binding);
});

test("connected native Peer source can start a new conversation on A and receive its formal reply", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "peer-initiator-"));
  const store = new AgentRequestStore(path.join(directory, "a.json")), targetStore = new AgentRequestStore(path.join(directory, "b.json"));
  t.after(async () => { await Promise.all([store.close(), targetStore.close()]); fs.rmSync(directory, { recursive: true, force: true }); });
  const scope = () => "connected-app", guard = () => {};
  let executesA = 0, repliesB = 0;
  const readLocal: PeerAgentEndpointOptions["readLocal"] = async (_provider, id) => ({ id, title: id, cwd: directory, updatedAt: "" });
  const b = createPeerAgentEndpointBridge({ managerInstanceId: "instance-b", localDeviceId: () => "pc-b", scope,
    store: targetStore, receiptDirectory: path.join(directory, "b-receipts"), readLocal, localOptions: () => ({ allowedWorkspaces: [directory] }),
    principal: () => ({ scope: scope(), sourceDeviceId: "pc-a", deviceOwner: true }), request: async () => { throw new Error("No extra lookup is needed on B."); },
    executeOwner: async delivery => { repliesB++; return { threadId: delivery.target.sessionId, action: "started", transport: "test-native-b" }; } });
  const a = createPeerAgentEndpointBridge({ managerInstanceId: "instance-a", localDeviceId: () => "pc-a", scope,
    store, receiptDirectory: path.join(directory, "a-receipts"), readLocal, localOptions: () => ({ allowedWorkspaces: [directory] }), principal: () => undefined,
    request: async (device, method, pathname, body) => {
      assert.equal(device, "pc-b");
      if (method === "GET") return { code: 0, instances: [{ instanceId: "instance-b", local: true, agents: [] }] };
      if (pathname === "/api/agent/threads") return { code: 0, thread: await readLocal("codex", (body as AgentThreadRequest).threadId!) };
      return { code: 0, receipt: await b.prepareExecution({} as IncomingMessage)(body as Parameters<ReturnType<typeof b.prepareExecution>>[0], pathname.endsWith("/reconcile")) };
    } });
  const owner = createAgentEndpointDelivery({ store, registry: { localInstanceId: "instance-a" }, authority: {}, config: {},
    receiptDirectory: path.join(directory, "native-a"), readLocal, localOptions: () => ({ allowedWorkspaces: [directory] }), peer: a } as unknown as AgentEndpointDeliveryContext);
  const options = owner.options(undefined, guard, { scope: scope(), sourceDeviceId: "pc-b", deviceOwner: true });
  options.dispatch = async delivery => { executesA++; return { deliveryId: delivery.deliveryId, generation: delivery.generation,
    endpoint: delivery.target, promptHash: delivery.promptHash, executionOptionsHash: delivery.executionOptionsHash,
    accepted: true, action: "started", transport: "test-native-a" }; };
  const initial = await executeEndpointAgentDelivery({ action: "send", agentAdapter: "codex", agentTargetId: "local:codex", threadId: "target-a",
    sourceThreadId: "source-b", sourceAgentType: "agent", messageSource: { type: "agent", agentAdapter: "codex", sessionId: "source-b", sessionName: "B" },
    prompt: "B starts a new message", deliveryId: "new-from-b", responsePolicy: "required", responseInstruction: "Reply to B" }, options);
  assert.equal(initial.data.status, "delivered"); assert.equal(executesA, 1);
  const delivered = store.getEndpointDelivery((initial.data.delivery as { deliveryId: string }).deliveryId)!;
  assert.notEqual(delivered.source.kind, "connection");
  if (delivered.source.kind === "connection") throw new Error("Expected the original task source");
  assert.equal(delivered.source.ownerDeviceId, "pc-b"); assert.equal(delivered.source.ledgerOwnerDeviceId, "pc-a");
  const reply = { ...agentReplyRequest(delivered.preparation), result: "A finished", nextAction: "Read", deliveryId: "reply-from-a" } as AgentThreadRequest;
  const response = await executeEndpointAgentDelivery(reply, owner.options());
  assert.equal(response.data.status, "delivered"); assert.equal(repliesB, 1);
  assert.equal(store.get(delivered.preparation.requestId!)?.status, "responded");
  await targetStore.ready();
  await targetStore.ready();
  assert.equal(targetStore.get(delivered.preparation.requestId!), undefined);
});

for (const sourceKind of ["local", "connector"] as const) test(`two delivery owners reconcile the original intent and reply to its ${sourceKind} source task`, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "peer-agent-"));
  const aStore = new AgentRequestStore(path.join(directory, "a.json")), bStore = new AgentRequestStore(path.join(directory, "b.json"));
  t.after(async () => { await aStore.close(); await bStore.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  await Promise.all([aStore.ready(), bStore.ready()]);
  const guard = () => {}, scope = () => "application-scope";
  let executes = 0, loseResponse = true, replyExecutions = 0, targetReads = 0;
  let a: PeerAgentEndpointBridge, b: PeerAgentEndpointBridge;
  let deliveryOwner: ReturnType<typeof createAgentEndpointDelivery>;
  const readLocal: PeerAgentEndpointOptions["readLocal"] = async (_provider, id) => ({ id, title: id, cwd: directory, updatedAt: "" });
  const base = { scope, receiptDirectory: path.join(directory, "receipts"), readLocal, localOptions: () => ({ allowedWorkspaces: [directory] }),
    principal: () => ({ scope: scope(), sourceDeviceId: "pc-a", deviceOwner: true }) };
  a = createPeerAgentEndpointBridge({ ...base, managerInstanceId: "instance-a", localDeviceId: () => "pc-a", store: aStore,
    request: async (device, method, pathname, body: any) => {
      assert.equal(device, "pc-b");
      if (method === "GET") return { code: 0, instances: [{ local: true, instanceId: "instance-b", agents: [] }] };
      if (pathname === "/api/agent/threads") {
        targetReads++;
        return { code: 0, thread: await readLocal("codex", body.threadId) };
      }
      const receipt = await b.prepareExecution({} as IncomingMessage)(body, pathname.endsWith("/reconcile"));
      if (loseResponse) { loseResponse = false; throw new Error("response lost after exact owner accepted"); }
      return { code: 0, receipt };
    } });
  let acceptedPrompt = "";
  b = createPeerAgentEndpointBridge({ ...base, receiptDirectory: path.join(directory, "b-receipts"), managerInstanceId: "instance-b", localDeviceId: () => "pc-b", store: bStore,
    request: async (device, _method, pathname, body: any) => {
      assert.equal(device, "pc-a"); assert.equal(pathname, "/api/agent/threads");
      return (await executeEndpointAgentDelivery(body, deliveryOwner.options(undefined, guard, { scope: scope(), sourceDeviceId: "pc-b", deviceOwner: true }))).data;
    }, executeOwner: async value => { acceptedPrompt = value.prompt; executes++; return { threadId: value.target.sessionId, action: "started", transport: "test-native-owner" }; }, recoverOwner: async () => undefined });
  deliveryOwner = createAgentEndpointDelivery({ store: aStore, registry: { localInstanceId: "instance-a", getInstanceAgent: () => undefined,
    listNodes: () => [{ nodeId: "connector-a", connected: true }], manageAgent: async (_instance: string, operation: string, body: { threadId: string }) => {
      assert.equal(operation, "threads"); return { statusCode: 200, data: { thread: await readLocal("codex", body.threadId) } };
    } }, authority: { getNodeAuthorization: () => ({ incarnation: "original-lease" }) },
    config: { getLanAgentDeliveryPolicy: () => ({ enabled: true, incarnation: "original-policy" }) },
    receiptDirectory: path.join(directory, "a-receipts"), readLocal, localOptions: () => ({}), peer: a } as unknown as AgentEndpointDeliveryContext);
  const request: AgentThreadRequest = { action: "send", agentAdapter: "codex", instanceBinding: { ownerDeviceId: "pc-b", instanceId: "instance-b", agentId: "unregistered-alias" },
    threadId: "target-b", sourceThreadId: "source-a", sourceAgentType: "agent", messageSource: { type: "agent", agentAdapter: "codex", sessionId: "source-a", sessionName: "Source A" },
    deliveryId: "original-caller-id", prompt: "Work on the exact original task", responsePolicy: "required", responseInstruction: "Return the result" };
  const connectorSource: AgentThreadRemoteSource | undefined = sourceKind === "connector"
    ? { nodeId: "connector-a", agentId: "source-agent", provider: "codex", sessionId: "source-a", sessionName: "Source A", authorizationIncarnation: "captured-connection-incarnation" } : undefined;
  const initial = await executeEndpointAgentDelivery(request, deliveryOwner.options(connectorSource, guard));
  assert.equal(initial.data.status, "delivery_unconfirmed"); assert.equal(executes, 1);
  assert.equal(targetReads, 1, "peer dispatch uses one routing metadata read; the receiver owns native validation");
  const confirmed = await executeEndpointAgentDelivery(request, deliveryOwner.options(connectorSource, guard));
  assert.equal(confirmed.data.status, "delivered"); assert.equal(executes, 1, "lost response must reconcile the same receipt, never resend");
  assert.equal(targetReads, 2, "the retried send resolves its address once and reconciles without refreshing the task again");
  const delivery = aStore.getEndpointDelivery((confirmed.data.delivery as any).deliveryId)!;
  assert.equal(bStore.get(delivery.preparation.requestId!), undefined, "receiver must not create another formal business request");
  const archivedReceiver = createPeerAgentEndpointBridge({ ...base, receiptDirectory: path.join(directory, "b-receipts"),
    managerInstanceId: "instance-b", localDeviceId: () => "pc-b", store: bStore,
    readLocal: async () => { throw new Error("Accepted task is now archived; historical receipts do not need a live task."); },
    request: async () => { throw new Error("Historical receipt is local."); },
    executeOwner: async () => { throw new Error("Historical reconciliation must not execute."); } });
  const historical = await archivedReceiver.prepareExecution({} as IncomingMessage)({ ledgerOwnerDeviceId: "pc-a", delivery: { ...delivery, prompt: acceptedPrompt } }, true);
  assert.equal(historical?.accepted, true); assert.equal(executes, 1);

  const reply = { ...agentReplyRequest(delivery.preparation), result: "Done", nextAction: "Review", deliveryId: "formal-reply" } as AgentThreadRequest;
  assert.equal(reply.ledgerOwnerDeviceId, "pc-a");
  if (sourceKind === "connector") assert.equal(reply.instanceBinding?.instanceId, "connector-a", "formal reply retains its original connector task owner");
  // Inject the original local owner instead of a real Desktop process.
  const originalOptions = deliveryOwner.options.bind(deliveryOwner);
  deliveryOwner.options = ((...args: Parameters<typeof originalOptions>) => ({ ...originalOptions(...args), dispatch: async value => {
    replyExecutions++; return { deliveryId: value.deliveryId, generation: value.generation, endpoint: value.target, promptHash: value.promptHash,
      executionOptionsHash: value.executionOptionsHash, accepted: true, action: "started", transport: "test-source-owner" };
  } })) as typeof deliveryOwner.options;
  const response = await b.forwardReply(reply, guard);
  assert.equal(response?.data.status, "delivered"); assert.equal(replyExecutions, 1);
  assert.equal(aStore.get(delivery.preparation.requestId!)?.status, "responded");
  const routed = await a.resolveSource({ ...reply, sourceThreadId: "another-task" }, { scope: scope(), sourceDeviceId: "pc-b", deviceOwner: true });
  assert.equal(routed?.threadId, "another-task");
  assert.equal(routed?.endpoint?.ownerDeviceId, "pc-b");
});


test("Peer source, reply and original caller lookup use coordinates without reading any source owner", async t => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"peer-source-metadata-")),store=new AgentRequestStore(path.join(directory,"requests.json"));
  t.after(async()=>{await store.close();fs.rmSync(directory,{recursive:true,force:true});});
  const calls: Array<{device:string;method:string;path:string;body:unknown}>=[];
  const bridge=createPeerAgentEndpointBridge({managerInstanceId:"a",localDeviceId:()=>"pc-a",scope:()=>"scope",store,
    receiptDirectory:path.join(directory,"receipts"),readLocal:async()=>{throw new Error("No local source owner reads");},localOptions:()=>({allowedWorkspaces:[]}),principal:()=>undefined,
    request:async(device,method,path,body)=>{calls.push({device,method,path,body});return {ok:true,status:"delivered"};},
    requestResult:async(device,method,path,body)=>{calls.push({device,method,path,body});return {status:404,body:{errorCode:"DELIVERY_NOT_RESERVED", canSubmitSameIntent:true,
      creation:{available:true,state:'uncertain',intentHash:'a'.repeat(64)},repair:'Original creation is separate from prompt delivery.'}};} });
  const source=await bridge.resolveSource({action:"send",sourceThreadId:"unregistered-session",messageSource:{type:"agent",agentAdapter:"codex",sessionId:"another-declaration",sessionName:"Declared"}},
    {scope:"scope",sourceDeviceId:"pc-b",deviceOwner:true});
  assert.equal(source?.endpoint?.kind,"local"); assert.equal(source?.endpoint?.ownerDeviceId,"pc-b");
  assert.equal(source?.endpoint?.instanceId,undefined); assert.equal(source?.threadId,"unregistered-session"); assert.equal(calls.length,0);
  assert.equal((await bridge.forwardReply({action:"send",ledgerOwnerDeviceId:"pc-b",inReplyToRequestId:"original"},()=>{}))?.data.status,"delivered");
  const receipt = await bridge.forwardCallerLookup("original-id",{ledgerOwnerDeviceId:"pc-b",sourceThreadId:'original-task',sourceAgentType:'agent',
    messageSource:{type:'agent',agentAdapter:'codex',sessionId:'original-task',sessionName:'Source'}},()=>{});
  assert.equal(receipt?.status,404);assert.equal((receipt?.body.creation as any).state,'uncertain');assert.equal(receipt?.body.canSubmitSameIntent,true);
  assert.equal(calls.length,2); assert.equal(calls[0]!.device,"pc-b");
  assert.ok(calls[1]!.path.includes("/caller/original-id"));
  assert.ok(calls[1]!.path.includes('sourceThreadId=original-task'));assert.ok(calls[1]!.path.includes('agentAdapter=codex'));
  assert.ok(calls[1]!.path.includes('ledgerOwnerDeviceId=pc-b'));
});


test("a stored peer return address resolves its actual target cwd and rejects another task", async t => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"peer-return-target-")),store=new AgentRequestStore(path.join(directory,"requests.json"));
  t.after(async()=>{await store.close();fs.rmSync(directory,{recursive:true,force:true});});
  let returnedId="target-b",reads=0,scope="scope";
  const bridge=createPeerAgentEndpointBridge({managerInstanceId:"a",localDeviceId:()=>"pc-a",scope:()=>scope,store,
    receiptDirectory:path.join(directory,"receipts"),readLocal:async()=>{throw new Error("Not a local target");},localOptions:()=>({allowedWorkspaces:[]}),principal:()=>undefined,
    request:async(device,method,path,body)=>{reads++;assert.equal(device,"pc-b");assert.equal(method,"POST");assert.equal(path,"/api/agent/threads");
      assert.deepEqual(body,{action:"read",agentAdapter:"codex",agentTargetId:"local:codex",threadId:"target-b"});
      return {thread:{id:returnedId,title:"B target",cwd:directory,updatedAt:""}};} });
  const address=await bridge.resolveSource({action:"send",sourceThreadId:"target-b",messageSource:{type:"agent",agentAdapter:"codex",sessionId:"target-b",sessionName:"B"}},
    {scope:"scope",sourceDeviceId:"pc-b",deviceOwner:true});
  assert.equal(reads,0); assert.equal(address?.workspace,undefined);
  const target=await bridge.resolveStoredTarget(address!);assert.equal(reads,1);assert.equal(target.workspace,directory);
  assert.deepEqual(target.endpoint,address!.endpoint);
  scope="reconnected-scope";
  const reconnected=await bridge.resolveStoredTarget(address!);
  assert.notEqual(reconnected.endpoint?.authorizationIncarnation,address!.endpoint?.authorizationIncarnation);
  assert.equal(reconnected.endpoint?.sessionId,address!.endpoint?.sessionId);
  assert.equal(reconnected.workspace,directory);
  returnedId="another-task";await assert.rejects(bridge.resolveStoredTarget(address!),{code:"PEER_TARGET_SESSION_UNCONFIRMED",step:"session"});
});

test("peer verification reports the failed step and proves no dispatch started", async t => {
  const { agentThreadRequestFailureData } = await import("../agentThreads.js");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "peer-target-diagnostics-"));
  const store = new AgentRequestStore(path.join(directory, "requests.json"));
  t.after(async () => { await store.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const request: AgentThreadRequest = { action: "send", agentAdapter: "codex", threadId: "target",
    instanceBinding: { ownerDeviceId: "pc-b", instanceId: "instance-b", agentId: "local:codex" } };
  const goodInstance = { instances: [{ local: true, instanceId: "instance-b" }] };
  const cases = [
    { step: "instance", code: "PEER_TARGET_LOOKUP_TIMEOUT", retryable: true, status: 0, body: {} },
    { step: "instance", code: "PEER_TARGET_MANAGER_UNAVAILABLE", retryable: true, status: 503, body: {} },
    { step: "instance", code: "PEER_TARGET_INTERFACE_UNAVAILABLE", retryable: true, status: 404, body: {} },
    { step: "instance", code: "PEER_TARGET_INSTANCE_CHANGED", retryable: false, status: 200, body: { instances: [] } },
    { step: "session", code: "PEER_TARGET_ACCESS_DENIED", retryable: false, status: 403, body: {} },
    { step: "session", code: "PEER_TARGET_SESSION_MISSING", retryable: false, status: 404, body: { resolution: "missing" } },
    { step: "session", code: "PEER_TARGET_SESSION_ARCHIVED", retryable: false, status: 200, body: { thread: { id: "target", archived: true } } },
    { step: "session", code: "PEER_TARGET_CODEX_OWNER_UNAVAILABLE", retryable: true, status: 200,
      body: { thread: { id: "target", archived: false, status: { type: "unavailable" } } }, waitForOwner: true }
  ];
  for (const item of cases) {
    const bridge = createPeerAgentEndpointBridge({ managerInstanceId: "instance-a", localDeviceId: () => "pc-a", scope: () => "scope", store,
      receiptDirectory: path.join(directory, "receipts"), readLocal: async () => { throw new Error("Not a local target"); },
      localOptions: () => ({ allowedWorkspaces: [] }), principal: () => undefined,
      request: async () => { throw new Error("Unexpected dispatch"); },
      requestResult: async (device, method, pathname, _body, signal) => {
        assert.equal(device, "pc-b");
        assert.ok(signal);
        assert.equal(pathname, method === "GET" ? "/api/lan-agent/instances" : "/api/agent/threads");
        if (method === "GET" && item.step === "session") return { status: 200, body: { data: goodInstance } };
        if (!item.status) throw new DOMException("deadline expired", "TimeoutError");
        return { status: item.status, body: item.body, requestId: "peer-fixture-id" };
      } });
    const queue = item.waitForOwner ? { signal: new AbortController().signal } : undefined;
    if (queue) assert.equal((await bridge.resolveTarget(request))?.threadId, "target");
    await assert.rejects(bridge.resolveTarget(request, queue), error => {
      const failure = agentThreadRequestFailureData(error, request);
      const detail = failure.error as Record<string, unknown>;
      assert.equal(failure.errorCode, item.code);
      assert.equal(detail.stage, "target_verification");
      assert.equal(detail.step, item.step);
      assert.equal(detail.retryable, item.retryable);
      assert.equal(detail.commitState, "not_started");
      if (queue) {
        assert.equal(detail.peerStatus, 200);
        assert.equal(detail.peerRequestId, "peer-fixture-id");
      }
      return true;
    });
  }
});

test("a queued peer send survives source restart, destination outage and a lost native acknowledgement", { timeout: 45_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "peer-intake-recovery-"));
  const store = new AgentRequestStore(path.join(directory, "a.json"));
  const targetStore = new AgentRequestStore(path.join(directory, "b.json"));
  const scope = () => "paired-scope";
  const readLocal: PeerAgentEndpointOptions["readLocal"] = async (_provider, id) => ({ id, title: id, cwd: directory, updatedAt: "" });
  const native = { frames: 0, receiptReads: 0, failReads: true, failBeforeDispatch: true, loseAck: true };
  let pendingLookup: AbortSignal | undefined;
  let holdLookup = false;
  const b = createPeerAgentEndpointBridge({
    managerInstanceId: "instance-b", localDeviceId: () => "pc-b", scope, store: targetStore,
    receiptDirectory: path.join(directory, "b-receipts"), readLocal, localOptions: () => ({ allowedWorkspaces: [directory] }),
    principal: () => ({ scope: scope(), sourceDeviceId: "pc-a", deviceOwner: true }),
    request: async () => { throw new Error("unexpected outbound request from B"); },
    executeOwner: async value => {
      native.frames++;
      assert.match(value.prompt, /work on the original task/);
      assert.equal(value.executionOptions.model, "original-route-model");
      return { threadId: value.target.sessionId, action: "started", transport: "fixture-desktop" };
    }
  });
  const a = createPeerAgentEndpointBridge({
    managerInstanceId: "instance-a", localDeviceId: () => "pc-a", scope, store,
    receiptDirectory: path.join(directory, "a-receipts"), readLocal, localOptions: () => ({ allowedWorkspaces: [directory] }),
    principal: () => undefined,
    request: async (device, _method, route, body, signal) => {
      assert.equal(device, "pc-b");
      if (route === "/api/lan-agent/instances") {
        if (holdLookup) {
          assert.ok(signal);
          pendingLookup = signal;
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        if (native.failReads) throw new DOMException("peer lookup timed out", "TimeoutError");
        return { instances: [{ instanceId: "instance-b", local: true }] };
      }
      if (route === "/api/agent/threads") return { thread: await readLocal("codex", (body as AgentThreadRequest).threadId!) };
      if (route.endsWith("/reconcile")) native.receiptReads++;
      else if (native.failBeforeDispatch) {
        native.failBeforeDispatch = false;
        throw new PeerRequestNotDispatchedError("connection", new Error("peer disconnected before acquiring a session"));
      }
      const receipt = await b.prepareExecution({} as IncomingMessage)(body as Parameters<ReturnType<typeof b.prepareExecution>>[0], route.endsWith("/reconcile"));
      if (native.loseAck) {
        native.loseAck = false;
        throw new Error("transport closed after the native owner persisted its receipt");
      }
      return { receipt };
    }
  });
  const errors: unknown[] = [];
  const buildOwner = () => createAgentEndpointDelivery({ store, registry: { localInstanceId: "instance-a" }, authority: {},
    config: { getAgentDeliveryMode: () => "queue" }, peer: a, readLocal, receiptDirectory: path.join(directory, "a-native"),
    localOptions: () => ({ allowedWorkspaces: [directory] }),
    peerIntake: { file: path.join(directory, "intake.sqlite"), onError: (error: unknown) => errors.push(error) }
  } as unknown as AgentEndpointDeliveryContext);
  let owner = buildOwner();
  t.after(async () => {
    await owner.stopPeerIntake();
    await Promise.all([store.close(), targetStore.close()]);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const request: AgentThreadRequest = { action: "send", deliveryId: "stable-handoff", agentAdapter: "codex",
    threadId: "target", instanceBinding: { ownerDeviceId: "pc-b", instanceId: "instance-b", agentId: "local:codex" },
    sourceThreadId: "source", messageSource: { type: "agent", agentAdapter: "codex", sessionId: "source", sessionName: "Source" },
    prompt: "work on the original task", responsePolicy: "required", responseInstruction: "return a receipt",
    codexDeliveryMode: "queue", model: "original-route-model" };
  const sendOptions = () => owner.options(undefined, undefined, undefined, undefined, { codexDeliveryMode: "queue" });
  owner.startPeerIntake();
  const result = await executeEndpointAgentDelivery(request, sendOptions());
  assert.equal(result.statusCode, 202);
  assert.equal(result.data.acceptance, "manager-durable");
  const id = (result.data.delivery as { deliveryId: string }).deliveryId;
  const waitFor = async (predicate: () => boolean) => {
    for (let i = 0; i < 800; i++) {
      if (predicate()) return;
      await sleep(25);
    }
    assert.fail(`The original delivery did not reach its expected state: ${JSON.stringify(owner.options().readPeerIntake?.(id))}`);
  };
  await waitFor(() => owner.options().readPeerIntake?.(id)?.error === "PEER_TARGET_LOOKUP_TIMEOUT");
  assert.equal(native.frames, 0);
  assert.equal(await store.readEndpointDelivery(id), undefined);
  holdLookup = true;
  await waitFor(() => pendingLookup !== undefined);
  const stopped = owner.stopPeerIntake();
  assert.equal(owner.stopPeerIntake(), stopped);
  await stopped;
  assert.equal(pendingLookup?.aborted, true);
  assert.deepEqual(errors, []);
  holdLookup = false;
  owner = buildOwner();
  assert.equal(owner.options().readPeerIntake?.(id)?.state, "pending");
  await assert.rejects(executeEndpointAgentDelivery({ ...request, prompt: "conflicting body" }, sendOptions()), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  const crash = new Error("fixture interrupted after preparing the request");
  const bind = t.mock.method(store, "bindEndpointDelivery", async () => { throw crash; });
  const abort = t.mock.method(store, "abort", async () => { throw crash; });
  native.failReads = false;
  owner.startPeerIntake();
  await waitFor(() => owner.options().readPeerIntake?.(id)?.error === "PEER_INTAKE_RECOVERY_ERROR");
  await owner.stopPeerIntake();
  bind.mock.restore();
  abort.mock.restore();
  const original = store.list().find(record => record.deliveryId === id);
  assert.ok(original?.peerIntakeNonce);
  assert.equal(original.status, "pending_delivery");
  assert.equal(native.frames, 0);
  owner = buildOwner();
  owner.startPeerIntake();
  await waitFor(() => owner.options().readPeerIntake?.(id)?.error === "DELIVERY_NOT_SENT");
  assert.equal(native.frames, 0);
  await waitFor(() => owner.options().readPeerIntake?.(id)?.state === "delivered");
  assert.equal(native.frames, 1);
  assert.ok(native.receiptReads >= 1);
  assert.equal((await store.readEndpointDelivery(id))?.receipt?.accepted, true);
  assert.equal((await store.readEndpointDelivery(id))?.preparation.requestId, original.id);
  const duplicate = await executeEndpointAgentDelivery({ ...request, model: "updated-route-model" }, sendOptions());
  assert.equal(duplicate.data.status, "delivered");
  assert.equal(native.frames, 1);
  assert.deepEqual(errors, [crash]);
});

test("Peer DSBot delivery preserves original receipts after target tasks close and rejects only new IDs", async t => {
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),"peer-ds-bot-policy-")),store=new AgentRequestStore(path.join(directory,"requests.json"));
 t.after(async()=>{await store.close();fs.rmSync(directory,{recursive:true,force:true});});
 const {handleAgentThreadRequest}=await import("../agentThreads.js");
 const {executeDsBotRequestOnOwner}=await import("../plugins/io.rabiroute.agent.dsh/src/agentAdapters/dshOwnerExecution.js");
 const {assertComputerFeaturePolicyEnabled}=await import("../shared/agentInteractiveProtocol.js");
 let state:"accepted"|"uncertain"|"conflict"|"not_found"="accepted";const nativeCalls:string[]=[];
 const bridge=createPeerAgentEndpointBridge({managerInstanceId:"source",localDeviceId:()=>"source-device",scope:()=>"source-scope",store,receiptDirectory:path.join(directory,"receipts"),readLocal:async()=>{throw Error("ordinary Session reads forbidden");},localOptions:()=>({allowedWorkspaces:[]}),principal:()=>undefined,
  request:async(device,method,pathname,body)=>{
   assert.equal(device,"target-device");
   if(method==="GET") return {code:0,instances:[{local:true,instanceId:"target-instance"}]};
   assert.equal(pathname,"/api/agent/threads");const request=body as AgentThreadRequest;
   const guard=()=>assertComputerFeaturePolicyEnabled({enabled:true,feature:"agentTasks",allowed:false});
   const result=await handleAgentThreadRequest(request,{allowedWorkspaces:[],assertNewAgentTask:guard,invokeAgentOperation:async<T>(_provider:string,operation:string,payload:any,invocation?:import("@rabiroute/plugin-sdk").AgentAdapterInvocation)=>{
    assert.equal(operation,"ds-bot.request");
    const policyGuard=Array.isArray(invocation?.nativeArgs)?invocation.nativeArgs[0]:undefined;
    return await executeDsBotRequestOnOwner(payload.request,{assertNewAgentTask:typeof policyGuard==="function"?()=>policyGuard():undefined,request:async(endpoint,original)=>{nativeCalls.push(endpoint);return {schemaVersion:1,state,botScopeId:"scope",botId:"bot",deliveryId:original.deliveryId!,sessionId:"original-part",requestId:original.deliveryId!};}}) as T;
   }});
   return {code:0,...result.data};
  }});
 const binding={ownerDeviceId:"target-device",instanceId:"target-instance",agentId:"dsh"};
 const request={action:"ds_bot_deliver" as const,agentAdapter:"dsh" as const,instanceBinding:binding,dsBot:{botScopeId:"scope",botId:"bot"},deliveryId:"original",prompt:"original message"};
 for(const originalState of ["accepted","uncertain","conflict"] as const){state=originalState;const result=await bridge.routeThread(binding,request);assert.equal((result.data.dsBot as any).state,originalState);}
 state="not_found";await assert.rejects(bridge.routeThread(binding,{...request,deliveryId:"new-id"}),error=>(error as {code:string}).code==="COMPUTER_FEATURE_DISABLED");
 assert.deepEqual(nativeCalls,["rabi-automation-reconcile","rabi-automation-reconcile","rabi-automation-reconcile","rabi-automation-reconcile"]);
});
