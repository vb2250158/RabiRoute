import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import http from "node:http";
import { readCodexHookContextInput, readCodexHookContextInputAsync, type CodexHookContextReadRequest } from "./codexHookContextRead.js";
import { planJsonFile } from "../planStorageLayout.js";
import {
  listRecentMemories,
  publishRoleKnowledgeCatalogSnapshot,
  readPlansFromStorageInWorker,
  readRoleKnowledgeCatalogSnapshot
} from "../roleKnowledge.js";
import {
  CodexHookContextService,
  parseCodexHookControl,
  type CodexHookContextRequest,
  type CodexHookContextServiceOptions,
  type PlanTaskCompletionDelivery
} from "./codexHookContext.js";
import { readPersonaChatHistory } from "../personaChatHistory.js";
import { AgentRequestStore, type AgentRequestPersistence } from "../agentRequests/store.js";
import { createOperationContext, installDataMutationAuditSink, runWithOperationContext } from "../observability/dataMutationAudit.js";

function publishFixtureRoleKnowledge(roleDir: string): void {
  publishRoleKnowledgeCatalogSnapshot(roleDir, readRoleKnowledgeCatalogSnapshot(roleDir));
}

test("local and remote same-ID Hooks keep persona bindings, completion targets and durable receipts separate", async t => {
  const delivered: PlanTaskCompletionDelivery[] = [];
  const { root, rolesRoot, roleDir, storePath, service } = fixture({ deliverPlanTaskCompletion: async value => { delivered.push(value); } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const local = JSON.parse(fs.readFileSync(planJsonFile(roleDir, "plan-hook", "active"), "utf8"));
  for (const instanceId of ["pc-one", "pc-two"]) {
    const id = `plan-${instanceId}`;
    const file = planJsonFile(roleDir, id, "active"); fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...local, id, taskBinding: { ...local.taskBinding, instanceBinding: { instanceId, agentId: "configured-agent" } } }));
  }
  publishFixtureRoleKnowledge(roleDir);
  const sessionId = "session-plan-worker";
  service.bindSession(sessionId, "YeYu");
  service.bindSession(sessionId, "YeYu", { instanceId: "pc-one" });
  assert.equal(service.getBinding(sessionId)?.sourceInstance, undefined);
  assert.equal(service.getBinding(sessionId, { instanceId: "pc-one" })?.sourceInstance?.instanceId, "pc-one");
  assert.equal(service.getBinding(sessionId, { instanceId: "pc-two" }), null);
  const request: CodexHookContextRequest = { eventName: "Stop", sessionId, turnId: "same-turn", cwd: root, lastAssistantMessage: "Finished" };
  for (const sourceInstance of [undefined, { instanceId: "pc-one" }, { instanceId: "pc-two" }]) {
    const trustedRemoteSource = sourceInstance ? { nodeId: sourceInstance.instanceId, agentId: "codex", provider: "codex" as const,
      sessionId, authorizationIncarnation: "ephemeral-authority-only" } : undefined;
    const result = await service.handleHook({ ...request, sourceInstance, trustedRemoteSource });
    assert.equal(result.planTaskCompletion?.status, "delivered");
  }
  assert.deepEqual(delivered.map(value => value.plan.id), ["plan-hook", "plan-pc-one", "plan-pc-two"]);
  assert.deepEqual(delivered.map(value => value.sourceInstance?.instanceId), [undefined, "pc-one", "pc-two"]);
  assert.equal(delivered[1].trustedRemoteSource?.authorizationIncarnation, "ephemeral-authority-only");
  assert.doesNotMatch(fs.readFileSync(storePath, "utf8"), /ephemeral-authority-only|trustedRemoteSource/);
  const reopened = new CodexHookContextService({ rolesRoot: () => rolesRoot, storePath,
    deliverPlanTaskCompletion: async () => { assert.fail("durable same-owner completion must not send twice"); } });
  assert.equal((await reopened.handleHook({ ...request, sourceInstance: { instanceId: "pc-one" } })).planTaskCompletion?.status, "duplicate");
  const remoteOff = service.handleContext({ eventName: "UserPromptSubmit", sessionId, sourceInstance: { instanceId: "pc-one" }, prompt: "[rabi:off]" });
  assert.equal(remoteOff.binding, null);
  assert.ok(service.getBinding(sessionId));
  assert.equal(service.getBinding(sessionId, { instanceId: "pc-one" }), null);
});

test("async hook reads keep HTTP health responsive through both physical read phases", async t => {
  let release: (() => void) | undefined;
  let arrived: (() => void) | undefined;
  let arrival = new Promise<void>(resolve => { arrived = resolve; });
  const reads: CodexHookContextReadRequest[] = [];
  const { root, service } = fixture({ readContext: async input => {
    reads.push(input);
    await new Promise<void>(resolve => { release = resolve; arrived?.(); });
    return readCodexHookContextInput(input);
  } });
  const server = http.createServer((req, res) => {
    if (req.url === "/health") { res.end("ready"); return; }
    void service.handleHook({ sessionId: "async-health", eventName: "UserPromptSubmit",
      prompt: "[rabi:use YeYu] 统一管理", managerBaseUrl: "http://127.0.0.1:8790", turnId: "turn-health" })
      .then(result => res.end(JSON.stringify(result)), error => { res.statusCode = 500; res.end(String(error)); });
  });
  t.after(async () => { release?.(); await new Promise<void>(resolve => server.close(() => resolve())); fs.rmSync(root, { recursive: true, force: true }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const pending = fetch(`${url}/hook`).then(res => res.json());
  await arrival;
  assert.equal(service.getBinding("async-health"), null);
  assert.equal(await (await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) })).text(), "ready");
  arrival = new Promise<void>(resolve => { arrived = resolve; });
  release?.();
  await arrival;
  assert.equal(service.getBinding("async-health")?.baseFingerprint, undefined);
  assert.equal(await (await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) })).text(), "ready");
  release?.();
  const result = await pending;
  assert.match(result.additionalContext, /plan-hook/);
  assert.ok(service.getBinding("async-health")?.baseFingerprint);
  assert.deepEqual(reads.map(input => input.kind), ["role_source", "knowledge"]);
});

test("96 independent sessions can enter the same role together", async t => {
  const { root, service } = fixture({ readContext: input => {
    assert.equal(input.kind, "role_source", "startup must not queue a knowledge scan");
    return readCodexHookContextInputAsync(input);
  } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sessions = Array.from({ length: 96 }, (_, index) => `concurrent-${index}`);
  for (const sessionId of sessions) service.bindSession(sessionId, "YeYu");
  const receipts = new Map<string, string | undefined>();
  const dispose = installDataMutationAuditSink(record => {
    if (record.event === "codex_hook_context_written" && record.requestId) receipts.set(record.requestId, record.after?.digest);
  });
  t.after(dispose);
  const results = await Promise.all(sessions.map(sessionId => runWithOperationContext(
    createOperationContext({ requestId: sessionId, source: "http", actor: { kind: "system" } }), () => service.handleHook({
    sessionId, eventName: "SessionStart", managerBaseUrl: "http://127.0.0.1:8790"
  }))));
  assert.deepEqual(results.map(result => result.binding?.sessionId), sessions);
  assert.ok(results.every(result => result.binding?.roleId === "YeYu" && result.additionalContext.length > 0));
  assert.equal(receipts.size, sessions.length);
  assert.ok([...receipts.values()].every(Boolean));
});

test("DSH starts without knowledge and recalls against the first prompt while other sessions can start", async t => {
  let releaseKnowledge!: () => void;
  let knowledgeStarted!: () => void;
  const blockedKnowledge = new Promise<void>(resolve => { releaseKnowledge = resolve; });
  const arrived = new Promise<void>(resolve => { knowledgeStarted = resolve; });
  const { root, roleDir, service } = fixture({ readContext: async input => {
    if (input.kind === "knowledge") {
      knowledgeStarted();
      await blockedKnowledge;
    }
    return readCodexHookContextInputAsync(input);
  } });
  t.after(() => { releaseKnowledge(); fs.rmSync(root, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(roleDir, "personaConfig.json"), JSON.stringify({ contextInjection: { mode: "legacy" } }));
  const common = { agentType: "dsh", managerBaseUrl: "http://127.0.0.1:8790" } as const;
  for (const sessionId of ["first-dsh", "second-dsh"]) service.bindSession(sessionId, "YeYu", undefined, "dsh");
  const start = await service.handleHook({ ...common, sessionId: "first-dsh", eventName: "SessionStart" });
  assert.match(start.additionalContext, /角色工作集/);
  assert.match(start.additionalContext, /温柔、清楚/);
  assert.match(start.additionalContext, /GET \/api\/search/);
  assert.doesNotMatch(start.additionalContext, /plan-hook|memory-hook|处理前上下文确认/);
  const prompt = service.handleHook({ ...common, sessionId: "first-dsh", eventName: "UserPromptSubmit",
    turnId: "first", prompt: "触发器和注入器" });
  await arrived;
  try {
    const other = await service.handleHook({ ...common, sessionId: "second-dsh", eventName: "SessionStart" });
    assert.equal(other.binding?.sessionId, "second-dsh");
    assert.equal(service.getBinding("first-dsh", undefined, "dsh")?.lastEventName, "SessionStart");
  } finally { releaseKnowledge(); }
  const result = await prompt;
  assert.match(result.additionalContext, /memory-hook/);
  assert.match(result.additionalContext, /plan-hook/);
  assert.equal(result.binding?.lastTurnId, "first");
});

test("unbind during an async read fences the late reply and the queue recovers", async t => {
  let release: (() => void) | undefined;
  let arrived: (() => void) | undefined;
  const arrival = new Promise<void>(resolve => { arrived = resolve; });
  let delay = true;
  const { root, service } = fixture({ readContext: async input => {
    if (delay) await new Promise<void>(resolve => { release = resolve; arrived?.(); });
    return readCodexHookContextInput(input);
  } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("async-off", "YeYu");
  const pending = service.handleHook({ sessionId: "async-off", eventName: "SessionStart", managerBaseUrl: "http://127.0.0.1:8790" });
  const rejected = assert.rejects(pending, /binding changed/);
  await arrival;
  service.unbindSession("async-off");
  delay = false;
  release?.();
  await rejected;
  assert.equal(service.getBinding("async-off"), null);
  const next = await service.handleHook({ sessionId: "async-off", eventName: "UserPromptSubmit", prompt: "[rabi:use YeYu]", managerBaseUrl: "http://127.0.0.1:8790" });
  assert.equal(next.binding?.roleId, "YeYu");
});

test("async read failure does not stamp context and queued checkpoints retain deduplication", async t => {
  let fail = true;
  const { root, service } = fixture({ readContext: async input => {
    if (fail) throw new Error("physical read unavailable");
    return readCodexHookContextInput(input);
  } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("async-retry", "YeYu");
  const request: CodexHookContextRequest = { sessionId: "async-retry", eventName: "UserPromptSubmit", prompt: "触发器和注入器", turnId: "turn-retry", managerBaseUrl: "http://127.0.0.1:8790" };
  await assert.rejects(service.handleHook(request), /physical read unavailable/);
  assert.equal(service.getBinding(request.sessionId)?.baseFingerprint, undefined);
  fail = false;
  const [prompt, checkpoint] = await Promise.all([
    service.handleHook(request),
    service.handleHook({ ...request, eventName: "PreToolUse", toolName: "read", toolInput: { path: "触发器和注入器" } })
  ]);
  assert.match(prompt.additionalContext, /memory-hook/);
  assert.equal(checkpoint.additionalContext, "");
});

test("Hook diagnostics separate Stop checks and context reads without retaining request content", async t => {
  const { root, service } = fixture({ deliverAgentCompletion: async () => [] });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await service.handleHook({ sessionId: "timing-session", eventName: "Stop", turnId: "one", lastAssistantMessage: "private reply" });
  assert.deepEqual(result.timings?.map(row => row.name), ["plan-followup", "agent-request-stop", "chat-history", "file-change-reminder", "plan-completion", "completion-delivery"]);
  for (const [index, row] of (result.timings ?? []).entries()) {
    assert.ok(row.startMs >= 0 && row.durationMs >= 0);
    const previous = result.timings?.[index - 1];
    if (previous) assert.ok(row.startMs >= previous.startMs + previous.durationMs);
  }
  assert.doesNotMatch(JSON.stringify(result.timings), /private reply|timing-session/);
  const context = await service.handleHook({ sessionId: "timing-session", eventName: "SessionStart" });
  assert.deepEqual(context.timings?.map(row => row.name), ["context-build"]);
});

function fixture(options: {
  readContext?: CodexHookContextServiceOptions["readContext"];
  deliverPlanTaskCompletion?: (delivery: PlanTaskCompletionDelivery) => Promise<void>;
  deliverAgentCompletion?: CodexHookContextServiceOptions["deliverAgentCompletion"];
  hookEnabled?: (request: CodexHookContextRequest) => boolean;
  recordAgentRequestStop?: CodexHookContextServiceOptions["recordAgentRequestStop"];
  memoryConsolidationInputIds?: CodexHookContextServiceOptions["memoryConsolidationInputIds"];
} = {}): { root: string; rolesRoot: string; roleDir: string; storePath: string; service: CodexHookContextService } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-codex-hook-"));
  const rolesRoot = path.join(root, "roles");
  const roleDir = path.join(rolesRoot, "YeYu");
  const storePath = path.join(root, "data", "codex-hook", "sessions.json");
  const timestamp = new Date().toISOString();
  const planPath = planJsonFile(roleDir, "plan-hook", "active");
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  fs.mkdirSync(path.join(roleDir, "memory", "recent"), { recursive: true });
  fs.writeFileSync(path.join(roleDir, "persona.md"), "# 夜雨\n\n温柔、清楚，只根据真实上下文行动。", "utf8");
  fs.writeFileSync(path.join(roleDir, "growth.md"), "# 成长\n\n不确定时承认不确定。", "utf8");
  fs.writeFileSync(planPath, JSON.stringify({
    id: "plan-hook",
    title: "统一 Codex Hook 上下文",
    focus: "统一 Codex Hook 上下文",
    status: "执行中",
    currentStep: "复用 RabiRoute 管理机制",
    nextAction: "验证 Manager API",
    steps: [],
    taskBinding: {
      agentType: "codex",
      sessionId: "session-plan-worker",
      sessionTitle: "计划执行任务",
      workspace: root,
      completionHook: { enabled: true, gatewayId: "YeYu__reminder" }
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    keywords: ["统一管理"]
  }, null, 2), "utf8");
  fs.writeFileSync(path.join(roleDir, "memory", "recent", "memory-hook.json"), JSON.stringify({
    id: "memory-hook",
    title: "Hook 只做触发和注入",
    focus: "Hook 只做触发和注入",
    content: "角色、计划和记忆由 Rabi PC 管理。",
    createdAt: timestamp,
    updatedAt: timestamp,
    keywords: ["触发器和注入器"]
  }, null, 2), "utf8");
  publishFixtureRoleKnowledge(roleDir);
  return {
    root,
    rolesRoot,
    roleDir,
    storePath,
    service: new CodexHookContextService({
      rolesRoot: () => rolesRoot,
      storePath,
      deliverPlanTaskCompletion: options.deliverPlanTaskCompletion,
      deliverAgentCompletion: options.deliverAgentCompletion,
      hookEnabled: options.hookEnabled,
      recordAgentRequestStop: options.recordAgentRequestStop,
      memoryConsolidationInputIds: options.memoryConsolidationInputIds,
      readContext: options.readContext
    })
  };
}

test("dedicated consolidation hook scopes explicit run inputs and omits unrelated knowledge", (t) => {
  const { root, roleDir, service } = fixture({
    memoryConsolidationInputIds: (_request, _roleId, runId) => runId === "run-example"
      ? { runId, inputMemoryIds: ["memory-hook"] }
      : { inputMemoryIds: [] }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(roleDir, "memory", "recent", "memory-other.json"), JSON.stringify({
    id: "memory-other", title: "不相关记忆", focus: "不相关记忆", content: "专用会话不得接触",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), keywords: ["专用会话"]
  }));
  service.bindSession("session-dedicated", "YeYu");
  const result = service.handleContext({
    sessionId: "session-dedicated", eventName: "UserPromptSubmit", turnId: "turn-dedicated",
    prompt: "执行整理。\nrunId：run-example\n统一管理 触发器和注入器 专用会话",
    managerBaseUrl: "http://127.0.0.1:8790"
  });
  assert.match(result.additionalContext, /memory-hook/);
  assert.doesNotMatch(result.additionalContext, /plan-hook|memory-other|可用技能：|按需读取：.*\/plans|必须先按 GET 路径读取每一项/);
  assert.equal(listRecentMemories(roleDir).find((item) => item.id === "memory-other")?.viewedAt, undefined);
});

test("dedicated session fails closed without a verified run and replaces the prior turn on new prompt", (t) => {
  const seenRunIds: Array<string | undefined> = [];
  const { root, roleDir, storePath, service } = fixture({
    memoryConsolidationInputIds: (_request, _roleId, runId) => {
      seenRunIds.push(runId);
      return runId === "run-first" ? { runId, inputMemoryIds: ["memory-hook"] } : { inputMemoryIds: [] };
    }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-dedicated", "YeYu");
  const common = { sessionId: "session-dedicated", managerBaseUrl: "http://127.0.0.1:8790" };
  assert.equal(service.handleContext({ ...common, eventName: "SessionStart" }).additionalContext, "");
  assert.equal(service.handleContext({ ...common, eventName: "UserPromptSubmit", turnId: "first", prompt: "runId：run-first\n执行本次整理" }).binding?.activeRunId, "run-first");
  assert.equal(JSON.parse(fs.readFileSync(storePath, "utf8")).sessions["session-dedicated"].activeRunId, "run-first");
  const reloaded = new CodexHookContextService({ rolesRoot: () => path.join(root, "roles"), storePath,
    memoryConsolidationInputIds: (_request, _roleId, runId) => {
      seenRunIds.push(runId);
      return runId === "run-first" ? { runId, inputMemoryIds: ["memory-hook"] } : { inputMemoryIds: [] };
    } });
  assert.match(reloaded.handleContext({ ...common, eventName: "PreToolUse", turnId: "first", toolName: "search", toolInput: "触发器和注入器" }).additionalContext, /memory-hook/);
  const newPrompt = reloaded.handleContext({ ...common, eventName: "UserPromptSubmit", turnId: "second", prompt: "请处理下一件事：触发器和注入器" });
  assert.equal(newPrompt.binding?.activeRunId, undefined);
  assert.deepEqual(newPrompt.binding?.consolidationInputMemoryIds, []);
  assert.doesNotMatch(newPrompt.additionalContext, /memory-hook|plan-hook|处理前上下文确认/);
  const later = reloaded.handleContext({ ...common, eventName: "PostToolUse", turnId: "first", toolName: "search", toolResponse: "触发器和注入器" });
  assert.doesNotMatch(later.additionalContext, /memory-hook|plan-hook/);
  assert.deepEqual(seenRunIds, [undefined, "run-first", "run-first", undefined, undefined]);
  assert.equal(listRecentMemories(roleDir).find((item) => item.id === "memory-hook")?.viewedAt !== undefined, true);
});

test("late tool checkpoint cannot replace a newer dedicated run", (t) => {
  const { root, service } = fixture({ memoryConsolidationInputIds: (_request, _roleId, runId) =>
    runId ? { runId, inputMemoryIds: ["memory-hook"] } : { inputMemoryIds: [] } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-dedicated", "YeYu");
  const common = { sessionId: "session-dedicated", managerBaseUrl: "http://127.0.0.1:8790" };
  service.handleContext({ ...common, eventName: "UserPromptSubmit", turnId: "turn-one", prompt: "runId：run-one" });
  service.handleContext({ ...common, eventName: "UserPromptSubmit", turnId: "turn-two", prompt: "runId：run-two" });
  const late = service.handleContext({ ...common, eventName: "PostToolUse", turnId: "turn-one", toolName: "search", toolResponse: "触发器和注入器" });
  assert.equal(late.additionalContext, "");
  assert.equal(late.binding?.activeRunId, "run-two");
  assert.equal(service.getBinding("session-dedicated")?.activeRunId, "run-two");
});

test("unverified or ambiguous run markers cannot inject remembered candidates", (t) => {
  const { root, service } = fixture({ memoryConsolidationInputIds: (_request, _roleId, runId) =>
    runId === "run-valid" ? { runId, inputMemoryIds: ["memory-hook"] } : { inputMemoryIds: [] } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-dedicated", "YeYu");
  for (const prompt of [
    "runId：run-unknown\n触发器和注入器",
    "文本 runId：run-valid\n触发器和注入器",
    "runId：run-valid\nrunId：run-other\n触发器和注入器"
  ]) {
    const result = service.handleContext({ sessionId: "session-dedicated", eventName: "UserPromptSubmit",
      turnId: "turn-unknown", prompt, managerBaseUrl: "http://127.0.0.1:8790" });
    assert.equal(result.binding?.activeRunId, undefined);
    assert.doesNotMatch(result.additionalContext, /memory-hook|plan-hook|处理前上下文确认/);
  }
});

test("an unrelated Stop leaves invalid persona workflows untouched while matching completion uses its owner", async t => {
  let deliveries = 0;
  const { root, roleDir, service } = fixture({ deliverPlanTaskCompletion: async () => { deliveries++; } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(roleDir, "personaConfig.json");
  const originalConfig = fs.readFileSync(configPath, "utf8");
  const unrelatedConfig = JSON.stringify({ ...JSON.parse(originalConfig), planWorkflow: { schemaVersion: -1 } });
  fs.writeFileSync(configPath, unrelatedConfig);
  const unrelated = await service.handleHook({ sessionId: "ordinary-unbound", eventName: "Stop", turnId: "unrelated-turn" });
  assert.equal(unrelated.planTaskCompletion?.reason, "no_enabled_plan_task_binding");
  assert.equal(fs.readFileSync(configPath, "utf8"), unrelatedConfig);
  assert.equal(deliveries, 0);
  fs.writeFileSync(configPath, originalConfig);
  const matched = await service.handleHook({ sessionId: "session-plan-worker", eventName: "Stop", turnId: "owned-turn",
    cwd: root, lastAssistantMessage: "Done" });
  assert.equal(matched.planTaskCompletion?.status, "delivered");
  assert.equal(fs.existsSync(configPath), true);
  assert.equal(deliveries, 1);
});

test("persona followup reads saved config, deduplicates and delays completion delivery", async (t) => {
  let deliveries = 0;
  const { root, roleDir, storePath, service } = fixture({ deliverPlanTaskCompletion: async () => { deliveries++; } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(roleDir, "personaConfig.json");
  const saved = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf8")) : {};
  fs.writeFileSync(configPath, JSON.stringify({ ...saved, codexHooks: { ...saved.codexHooks,
    planFollowup: { enabled: true, cooldownSeconds: 0, rules: [
      { id: "execution", enabled: true, statusKeys: ["执行中"], prompt: "Check the approved work" }
    ] } } }));
  const request: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", turnId: "followup", cwd: root, lastAssistantMessage: "Result" };
  assert.match((await service.handleHook(request)).followup!.reason, /Check the approved work/);
  assert.equal(deliveries, 0);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(storePath, "utf8")).planFollowups).length, 1);
  assert.equal((await service.handleHook({ ...request, stopHookActive: true })).followup, undefined);
  assert.equal(deliveries, 1);
  assert.equal((await service.handleHook({ ...request, turnId: "later" })).followup, undefined);
});

test("Codex hook control markers remain strict", () => {
  assert.deepEqual(parseCodexHookControl("[rabi:use YeYu]"), { action: "bind", roleId: "YeYu" });
  assert.deepEqual(parseCodexHookControl("hello [rabi:refresh]"), { action: "refresh" });
  assert.equal(parseCodexHookControl("please use YeYu"), null);
});

test("followup uses the event producer's saved settings instead of another Agent end", async (t) => {
  const { root, roleDir, service } = fixture({ hookEnabled: () => false });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(roleDir, "personaConfig.json"), JSON.stringify({ codexHooks: {
    planFollowup: { enabled: false }, byAgent: { dsh: { planFollowup: { enabled: true, cooldownSeconds: 0,
      rules: [{ id: "dsh-only", enabled: true, statusKeys: ["执行中"], prompt: "Continue the approved DSH work" }] } } }
  } }));
  const request: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, lastAssistantMessage: "Result" };
  assert.equal((await service.handleHook({ ...request, agentType: "codex", turnId: "codex-turn" })).followup, undefined);
  assert.equal((await service.handleHook({ ...request, agentType: "dsh", turnId: "wrong-provider" })).followup, undefined,
    "another adapter cannot consume a Codex-bound plan merely by sharing its session ID");
  const file = planJsonFile(roleDir, "plan-hook", "active");
  const actualPlan = JSON.parse(fs.readFileSync(file, "utf8"));
  actualPlan.taskBinding.agentType = "dsh";
  fs.writeFileSync(file, JSON.stringify(actualPlan));
  publishFixtureRoleKnowledge(roleDir);
  assert.match((await service.handleHook({ ...request, agentType: "dsh", turnId: "dsh-turn" })).followup!.reason, /approved DSH work/);
});

test("unbound Codex and DSH sessions receive Rabi thread discovery on start without loading a role", (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = service.handleContext({ sessionId: "session-unbound", eventName: "UserPromptSubmit", prompt: "hello" });
  assert.equal(result.binding, null);
  assert.equal(result.additionalContext, "");
  for (const agentType of ["codex", "dsh"]) {
    const started = service.handleContext({ sessionId: "session-unbound", agentType, eventName: "SessionStart" });
    assert.equal(started.binding, null);
    assert.match(started.additionalContext, /Rabi 的 list_threads 和 read_thread/);
  }
});

test("a changed project file produces one Stop reminder for the bound plan", async (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.handleContext({
    sessionId: "session-plan-worker",
    eventName: "UserPromptSubmit",
    prompt: "[rabi:use YeYu]",
    managerBaseUrl: "http://127.0.0.1:8790"
  });
  service.handleContext({
    sessionId: "session-plan-worker",
    eventName: "PostToolUse",
    turnId: "turn-project-change",
    cwd: root,
    toolName: "apply_patch",
    toolInput: "*** Begin Patch\n*** Update File: src/example.ts\n*** End Patch",
    toolResponse: "Done!",
    managerBaseUrl: "http://127.0.0.1:8790"
  });
  const first = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-project-change",
    cwd: root,
    lastAssistantMessage: "已完成实现。"
  });
  assert.equal(first.projectFileChangeReminder?.status, "delivered");
  assert.deepEqual(first.projectFileChangeReminder?.files, ["src/example.ts"]);
  assert.match(first.additionalContext, /请检查绑定计划/);
  const duplicate = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-project-change",
    cwd: root,
    lastAssistantMessage: "已完成实现。"
  });
  assert.equal(duplicate.projectFileChangeReminder?.reason, "turn_already_reminded");
});

test("a project-file reminder does not wait for slow plan-completion delivery", async (t) => {
  let completionStarted = false;
  const { root, service } = fixture({
    deliverPlanTaskCompletion: async () => {
      completionStarted = true;
      await new Promise<void>(() => undefined);
    }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.handleContext({
    sessionId: "session-plan-worker",
    eventName: "PostToolUse",
    turnId: "turn-fast-reminder",
    cwd: root,
    toolName: "apply_patch",
    toolInput: "*** Begin Patch\n*** Update File: src/example.ts\n*** End Patch",
    toolResponse: "Done!"
  });
  const result = await Promise.race([
    service.handleHook({
      sessionId: "session-plan-worker",
      eventName: "Stop",
      turnId: "turn-fast-reminder",
      cwd: root,
      lastAssistantMessage: "已完成实现。"
    }),
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("reminder response timed out")), 200))
  ]);
  assert.equal(completionStarted, true);
  assert.equal(result.projectFileChangeReminder?.status, "delivered");
  assert.equal(result.planTaskCompletion?.reason, "deferred_after_project_file_change_reminder");
});

test("read-only, failed, and out-of-workspace tools do not create a plan reminder", async (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.handleContext({ sessionId: "session-plan-worker", eventName: "UserPromptSubmit", prompt: "[rabi:use YeYu]", managerBaseUrl: "http://127.0.0.1:8790" });
  for (const request of [
    { turnId: "turn-read", toolName: "exec_command", toolInput: { cmd: "rg TODO" }, toolResponse: "ok" },
    { turnId: "turn-failed", toolName: "apply_patch", toolInput: "*** Begin Patch\n*** Update File: src/nope.ts\n*** End Patch", toolResponse: "Patch failed" },
    { turnId: "turn-outside", toolName: "apply_patch", toolInput: "*** Begin Patch\n*** Update File: C:/outside/nope.ts\n*** End Patch", toolResponse: "Done!" }
  ]) service.handleContext({ sessionId: "session-plan-worker", eventName: "PostToolUse", cwd: root, managerBaseUrl: "http://127.0.0.1:8790", ...request });
  for (const turnId of ["turn-read", "turn-failed", "turn-outside"]) {
    const result = await service.handleHook({ sessionId: "session-plan-worker", eventName: "Stop", turnId, cwd: root });
    assert.equal(result.projectFileChangeReminder?.status, "ignored");
    assert.equal(result.projectFileChangeReminder?.reason, "no_confirmed_project_file_change");
  }
});

test("a plan task without a persona binding still receives one project-change reminder", async (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.handleContext({
    sessionId: "session-plan-worker",
    eventName: "PostToolUse",
    turnId: "turn-unbound-plan",
    cwd: path.join(root, "src"),
    toolName: "apply_patch",
    toolInput: "*** Begin Patch\n*** Update File: example.ts\n*** End Patch",
    toolResponse: "Done!"
  });
  const result = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-unbound-plan",
    cwd: path.join(root, "src")
  });
  assert.equal(result.projectFileChangeReminder?.status, "delivered");
  assert.deepEqual(result.projectFileChangeReminder?.files, ["src/example.ts"]);
});

test("structured patches and supported PowerShell writes merge into one turn reminder", async (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const request of [
    { toolName: "apply_patch", toolInput: { patch: "*** Begin Patch\n*** Update File: src/first.ts\n*** End Patch" } },
    { toolName: "exec_command", toolInput: { cmd: "Set-Content -Path src/second.ts -Value ready" } }
  ]) service.handleContext({ sessionId: "session-plan-worker", eventName: "PostToolUse", turnId: "turn-structured-write", cwd: root, toolResponse: "Done!", ...request });
  const result = await service.handleHook({ sessionId: "session-plan-worker", eventName: "Stop", turnId: "turn-structured-write", cwd: root });
  assert.equal(result.projectFileChangeReminder?.status, "delivered");
  assert.deepEqual(result.projectFileChangeReminder?.files, ["src/first.ts", "src/second.ts"]);
});

test("PowerShell named write destinations are tracked without treating flags or copy sources as files", async (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const command of [
    "Out-File -FilePath src/output.md -InputObject ready",
    "New-Item -Path src/new.ts -ItemType File",
    "Remove-Item -LiteralPath src/removed.ts",
    "Copy-Item -Path src/source.ts -Destination src/copied.ts",
    "Move-Item -Path src/old.ts -Destination src/moved.ts"
  ]) service.handleContext({ sessionId: "session-plan-worker", eventName: "PostToolUse", turnId: "turn-powershell-named", cwd: root, toolName: "exec_command", toolInput: { cmd: command }, toolResponse: "Done!" });
  const result = await service.handleHook({ sessionId: "session-plan-worker", eventName: "Stop", turnId: "turn-powershell-named", cwd: root });
  assert.equal(result.projectFileChangeReminder?.status, "delivered");
  assert.deepEqual(result.projectFileChangeReminder?.files, ["src/copied.ts", "src/moved.ts", "src/new.ts", "src/output.md", "src/removed.ts"]);
});

test("one task may receive one reminder covering multiple bound plans in the same workspace", async (t) => {
  const { root, roleDir, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = JSON.parse(fs.readFileSync(planJsonFile(roleDir, "plan-hook", "active"), "utf8"));
  const secondPlanPath = planJsonFile(roleDir, "plan-hook-second", "active");
  fs.mkdirSync(path.dirname(secondPlanPath), { recursive: true });
  fs.writeFileSync(secondPlanPath, JSON.stringify({
    ...original,
    id: "plan-hook-second",
    title: "第二个绑定计划",
    updatedAt: new Date().toISOString()
  }, null, 2), "utf8");
  readPlansFromStorageInWorker(roleDir);
  service.handleContext({
    sessionId: "session-plan-worker",
    eventName: "PostToolUse",
    turnId: "turn-multiple-plans",
    cwd: root,
    toolName: "apply_patch",
    toolInput: "*** Begin Patch\n*** Update File: src/shared.ts\n*** End Patch",
    toolResponse: "Done!"
  });
  const result = await service.handleHook({ sessionId: "session-plan-worker", eventName: "Stop", turnId: "turn-multiple-plans", cwd: root });
  assert.equal(result.projectFileChangeReminder?.status, "delivered");
  assert.deepEqual(new Set(result.projectFileChangeReminder?.planIds), new Set(["plan-hook", "plan-hook-second"]));
  assert.match(result.additionalContext, /第二个绑定计划/);
});

test("unfinished project-change turns are bounded per Codex session", (t) => {
  const { root, storePath, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let index = 0; index < 65; index += 1) {
    service.handleContext({
      sessionId: "session-plan-worker",
      eventName: "PostToolUse",
      turnId: `turn-unfinished-${index}`,
      cwd: root,
      toolName: "apply_patch",
      toolInput: `*** Begin Patch\n*** Update File: src/${index}.ts\n*** End Patch`,
      toolResponse: "Done!"
    });
  }
  const stored = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const changes = stored.projectFileChanges["session-plan-worker"];
  assert.equal(Object.keys(changes).length, 64);
  assert.equal(changes["turn-unfinished-0"], undefined);
  assert.ok(changes["turn-unfinished-64"]);
});

test("binding and base context are owned by Rabi Manager", (t) => {
  const { root, storePath, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = service.handleContext({
    sessionId: "session-yeyu",
    eventName: "UserPromptSubmit",
    prompt: "[rabi:use YeYu]",
    managerBaseUrl: "http://127.0.0.1:8790"
  });
  assert.equal(result.binding?.roleId, "YeYu");
  assert.match(result.additionalContext, /角色、计划、记忆、技能、召回、viewedAt、归档与整理均由 Rabi PC 管理/);
  assert.match(result.additionalContext, /温柔、清楚/);
  assert.doesNotMatch(result.additionalContext, /plan-hook/);
  assert.ok(fs.existsSync(storePath));
  assert.ok(result.additionalContext.length <= 6200);
  const { sessionId, roleId } = result.binding;
  const next = service.handleContext({ sessionId, eventName: "UserPromptSubmit", turnId: "next", prompt: "你好", managerBaseUrl: "http://127.0.0.1:8791" });
  assert.ok(next.additionalContext.includes(`当前绑定的人格是 ${roleId}。每轮结束前`));
  assert.ok(next.additionalContext.includes(`/api/roles/${roleId}/memory/recent`));
  assert.match(next.additionalContext, /127\.0\.0\.1:8791/);
});

test("default Codex hook context keeps unrelated plan and memory indexes on demand", (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = service.handleContext({
    sessionId: "session-focused",
    eventName: "UserPromptSubmit",
    prompt: "[rabi:use YeYu]",
    managerBaseUrl: "http://127.0.0.1:8790"
  });
  assert.doesNotMatch(result.additionalContext, /plan-hook/);
  assert.doesNotMatch(result.additionalContext, /memory-hook/);
  assert.match(result.additionalContext, /按需查询/);
  assert.match(result.additionalContext, /处理前上下文确认/);
});

test("legacy context injection mode restores full indexes", (t) => {
  const { root, roleDir, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(roleDir, "personaConfig.json"), JSON.stringify({
    contextInjection: { mode: "legacy" }
  }), "utf8");
  const result = service.handleContext({
    sessionId: "session-legacy",
    eventName: "UserPromptSubmit",
    managerBaseUrl: "http://127.0.0.1:8790",
    prompt: "[rabi:use YeYu]"
  });
  assert.match(result.additionalContext, /plan-hook/);
  assert.match(result.additionalContext, /memory-hook/);
  assert.match(result.additionalContext, /可用 API 提示/);
});

test("focused context is materially smaller than legacy context for the same role", (t) => {
  const { root, roleDir, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(roleDir, "persona.md"), `# 夜雨\n\n${"角色核心与边界。".repeat(700)}`, "utf8");

  const focused = service.handleContext({
    sessionId: "session-size-focused",
    eventName: "UserPromptSubmit",
    managerBaseUrl: "http://127.0.0.1:8790",
    prompt: "[rabi:use YeYu]"
  }).additionalContext;
  fs.writeFileSync(path.join(roleDir, "personaConfig.json"), JSON.stringify({
    contextInjection: { mode: "legacy" }
  }), "utf8");
  const legacy = service.handleContext({
    sessionId: "session-size-legacy",
    eventName: "UserPromptSubmit",
    managerBaseUrl: "http://127.0.0.1:8790",
    prompt: "[rabi:use YeYu]"
  }).additionalContext;

  assert.ok(focused.length + 1200 < legacy.length, `${focused.length} should be materially below ${legacy.length}`);
});

test("prompt recall uses roleKnowledgeSnapshot and refreshes memory viewedAt", (t) => {
  const { root, roleDir, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-recall", "YeYu");
  service.handleContext({ sessionId: "session-recall", eventName: "SessionStart", source: "startup", managerBaseUrl: "http://127.0.0.1:8790" });
  const result = service.handleContext({
    sessionId: "session-recall",
    eventName: "UserPromptSubmit",
    managerBaseUrl: "http://127.0.0.1:8790",
    prompt: "这个 Hook 应该只是触发器和注入器"
  });
  assert.match(result.additionalContext, /memory-hook/);
  assert.match(result.additionalContext, /GET \/api\/roles\/YeYu\/memory\/recent\/memory-hook/);
  assert.doesNotMatch(result.additionalContext, /\[角色工作集\]/);
  const memory = listRecentMemories(roleDir).find((item) => item.id === "memory-hook");
  assert.ok(memory);
  assert.equal(typeof memory.viewedAt, "string");
});

test("Rabi PC can proactively bind and unbind an exact Codex session", (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const binding = service.bindSession("session-direct", "YeYu");
  assert.equal(service.getBinding("session-direct")?.roleId, "YeYu");
  assert.equal(service.listBindings().length, 1);
  assert.equal(service.unbindSession("session-direct")?.sessionId, binding.sessionId);
  assert.equal(service.getBinding("session-direct"), null);
});

test("reasoning hooks inject new keyword matches once per turn", (t) => {
  const { root, roleDir, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-reasoning", "YeYu");
  service.handleContext({ sessionId: "session-reasoning", eventName: "SessionStart", source: "startup", managerBaseUrl: "http://127.0.0.1:8790" });
  service.handleContext({
    sessionId: "session-reasoning",
    eventName: "UserPromptSubmit",
    managerBaseUrl: "http://127.0.0.1:8790",
    turnId: "turn-1",
    prompt: "继续处理"
  });
  const pre = service.handleContext({
    sessionId: "session-reasoning",
    eventName: "PreToolUse",
    managerBaseUrl: "http://127.0.0.1:8790",
    turnId: "turn-1",
    toolName: "Bash",
    toolUseId: "tool-1",
    toolInput: { command: "echo 触发器和注入器" }
  });
  assert.match(pre.additionalContext, /Rabi 推理期上下文刷新/);
  assert.match(pre.additionalContext, /memory-hook/);
  const firstViewedAt = listRecentMemories(roleDir).find((item) => item.id === "memory-hook")?.viewedAt;
  const duplicatePost = service.handleContext({
    sessionId: "session-reasoning",
    eventName: "PostToolUse",
    managerBaseUrl: "http://127.0.0.1:8790",
    turnId: "turn-1",
    toolName: "Bash",
    toolUseId: "tool-1",
    toolInput: { command: "echo 触发器和注入器" },
    toolResponse: "触发器和注入器"
  });
  assert.equal(duplicatePost.additionalContext, "");
  assert.equal(
    listRecentMemories(roleDir).find((item) => item.id === "memory-hook")?.viewedAt,
    firstViewedAt
  );
  const nextTurn = service.handleContext({
    sessionId: "session-reasoning",
    eventName: "PostToolUse",
    managerBaseUrl: "http://127.0.0.1:8790",
    turnId: "turn-2",
    toolName: "Bash",
    toolUseId: "tool-2",
    toolResponse: "触发器和注入器"
  });
  assert.match(nextTurn.additionalContext, /memory-hook/);
});

test("irrelevant reasoning hooks remain silent", (t) => {
  const { root, service } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-quiet", "YeYu");
  service.handleContext({ sessionId: "session-quiet", eventName: "SessionStart", managerBaseUrl: "http://127.0.0.1:8790" });
  const result = service.handleContext({
    sessionId: "session-quiet",
    eventName: "PreToolUse",
    managerBaseUrl: "http://127.0.0.1:8790",
    turnId: "turn-quiet",
    toolName: "Bash",
    toolInput: { command: "npm test" }
  });
  assert.equal(result.additionalContext, "");
});

test("disabled Codex endpoint hooks stay silent and do not deliver completion reminders", async (t) => {
  let deliveryCount = 0;
  const { root, service } = fixture({
    hookEnabled: () => false,
    deliverPlanTaskCompletion: async () => { deliveryCount += 1; }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-plan-worker", "YeYu");

  const context = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "UserPromptSubmit",
    prompt: "[rabi:refresh]"
  });
  assert.equal(context.additionalContext, "");
  const completion = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-disabled",
    cwd: root,
    lastAssistantMessage: "不应投递。"
  });
  assert.equal(completion.planTaskCompletion?.status, "ignored");
  assert.equal(completion.planTaskCompletion?.reason, "hook_disabled_by_codex_endpoint");
  assert.equal(deliveryCount, 0);
});

test("Stop hooks deliver a bound plan task final message once through Manager", async (t) => {
  const deliveries: PlanTaskCompletionDelivery[] = [];
  const { root, storePath, service } = fixture({
    deliverPlanTaskCompletion: async (delivery) => {
      deliveries.push(delivery);
    }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const first = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-plan-1",
    cwd: root,
    lastAssistantMessage: "实现完成，测试通过。"
  });
  assert.equal(first.binding, null);
  assert.equal(first.additionalContext, "");
  assert.equal(first.planTaskCompletion?.status, "delivered");
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0]?.plan.id, "plan-hook");
  assert.equal(deliveries[0]?.gatewayId, "YeYu__reminder");
  assert.equal(deliveries[0]?.finalMessage, "实现完成，测试通过。");

  const duplicate = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-plan-1",
    cwd: root,
    lastAssistantMessage: "实现完成，测试通过。"
  });
  assert.equal(duplicate.planTaskCompletion?.status, "duplicate");
  assert.equal(deliveries.length, 1);
  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  assert.equal(Object.values(store.planTaskCompletions).some((state: any) => (
    state.sessionId === "session-plan-worker"
    && state.turnId === "turn-plan-1"
    && state.status === "delivered"
  )), true);
});

test("paused plans do not deliver bound task completion reminders", async (t) => {
  let deliveryCount = 0;
  const { root, roleDir, service } = fixture({
    deliverPlanTaskCompletion: async () => { deliveryCount += 1; }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const planPath = planJsonFile(roleDir, "plan-hook", "active");
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
  fs.writeFileSync(planPath, JSON.stringify({ ...plan, status: "暂停" }, null, 2), "utf8");
  publishFixtureRoleKnowledge(roleDir);

  const result = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-paused",
    cwd: root,
    lastAssistantMessage: "暂停期间不应唤醒角色任务。"
  });

  assert.equal(result.planTaskCompletion?.status, "ignored");
  assert.equal(result.planTaskCompletion?.reason, "no_enabled_plan_task_binding");
  assert.equal(deliveryCount, 0);
});

test("Stop records unanswered Agent requests even when plan completion Hook delivery is disabled", async (t) => {
  const stops: CodexHookContextRequest[] = [];
  const { root, service } = fixture({
    hookEnabled: () => false,
    recordAgentRequestStop: (request) => {
      stops.push(request);
      return { status: "pending", reason: "target_turn_ended_without_response", requestIds: ["agent-request-1"], turnId: request.turnId };
    }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-agent-request",
    cwd: root,
    lastAssistantMessage: "调查完成。"
  });
  assert.equal(stops.length, 1);
  assert.equal(result.agentRequestStop?.status, "pending");
  assert.deepEqual(result.agentRequestStop?.requestIds, ["agent-request-1"]);
  assert.equal(result.planTaskCompletion?.reason, "deferred_after_stop_followup");
  assert.match(result.followup!.reason, /agent-request-1/);
});

test("completed plans suppress completion reminders while retaining business binding history", async (t) => {
  let deliveryCount = 0;
  const { root, roleDir, service } = fixture({
    deliverPlanTaskCompletion: async () => { deliveryCount += 1; }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const planPath = planJsonFile(roleDir, "plan-hook", "active");
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
  fs.writeFileSync(planPath, JSON.stringify({ ...plan, status: "完成" }, null, 2), "utf8");
  publishFixtureRoleKnowledge(roleDir);

  const result = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-after-complete",
    cwd: root,
    lastAssistantMessage: "计划已完成，业务绑定保留为历史证据且不再触发提醒。"
  });

  assert.equal(result.planTaskCompletion?.status, "ignored");
  assert.equal(result.planTaskCompletion?.reason, "no_enabled_plan_task_binding");
  assert.equal(deliveryCount, 0);
});

test("Stop hook deduplication survives later turns in the same session", async (t) => {
  const deliveries: PlanTaskCompletionDelivery[] = [];
  const { root, service } = fixture({
    deliverPlanTaskCompletion: async (delivery) => {
      deliveries.push(delivery);
    }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  for (const turnId of ["turn-plan-1", "turn-plan-2", "turn-plan-1"]) {
    await service.handleHook({
      sessionId: "session-plan-worker",
      eventName: "Stop",
      turnId,
      cwd: root,
      lastAssistantMessage: `final ${turnId}`
    });
  }

  assert.deepEqual(deliveries.map((item) => item.sourceTurnId), ["turn-plan-1", "turn-plan-2"]);
});

test("Codex Stop uses the exact thread owner across execution directories and deduplicates the turn", async (t) => {
  const deliveries: PlanTaskCompletionDelivery[] = [];
  const { root, service } = fixture({
    deliverPlanTaskCompletion: async delivery => { deliveries.push(delivery); }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const request = { sessionId: "session-plan-worker", agentType: "codex", eventName: "Stop" as const,
    turnId: "different-cwd", cwd: path.join(root, "desktop"), lastAssistantMessage: "Done" };
  await service.handleHook({ ...request, sourceInstance: { instanceId: "other-machine" } });
  await service.handleHook({ ...request, sessionId: "another-session" });
  assert.equal(deliveries.length, 0);
  assert.equal((await service.handleHook(request)).planTaskCompletion?.status, "delivered");
  await service.handleHook(request);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].sourceCwd, request.cwd);
  assert.equal(deliveries[0].plan.taskBinding?.workspace, root);
});

test("fixed-workspace Stop hooks fail closed on a plan task workspace mismatch", async (t) => {
  let called = false;
  const { root, service } = fixture({
    deliverPlanTaskCompletion: async () => {
      called = true;
    }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const roleDir = path.join(root, "roles", "YeYu");
  const file = planJsonFile(roleDir, "plan-hook", "active");
  const plan = JSON.parse(fs.readFileSync(file, "utf8"));
  plan.taskBinding.agentType = "dsh";
  fs.writeFileSync(file, JSON.stringify(plan));
  publishFixtureRoleKnowledge(roleDir);
  const result = await service.handleHook({
    sessionId: "session-plan-worker",
    agentType: "dsh",
    eventName: "Stop",
    turnId: "turn-plan-mismatch",
    cwd: path.join(root, "other-project"),
    lastAssistantMessage: "不应投递。"
  });
  assert.equal(result.planTaskCompletion?.status, "failed");
  assert.equal(result.planTaskCompletion?.reason, "workspace_mismatch");
  assert.equal(called, false);
});

test("Stop hook delivery failures are recorded without blocking the Codex turn", async (t) => {
  const { root, service } = fixture({
    deliverPlanTaskCompletion: async () => {
      throw new Error("reminder gateway offline");
    }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-plan-worker", "YeYu");
  const result = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-plan-failed",
    cwd: root,
    lastAssistantMessage: "阶段结果已经生成。"
  });
  assert.equal(result.additionalContext, "");
  assert.equal(result.planTaskCompletion?.status, "failed");
  assert.match(result.planTaskCompletion?.error || "", /reminder gateway offline/);
  const binding = service.getBinding("session-plan-worker");
  assert.equal(binding?.lastPlanCompletionStatus, "failed");
  assert.match(binding?.lastPlanCompletionError || "", /reminder gateway offline/);
});




test("bound tasks forward the entire final to configured event delivery without business-specific progress", async t => {
  const messages: string[] = [];
  const { root, service } = fixture({
    deliverPlanTaskCompletion: async () => {},
    deliverAgentCompletion: async request => { messages.push(request.lastAssistantMessage!); return [{ ruleId: "configured", status: "sent" }]; }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const final = "文档已写好：\n\n[说明](https://example.com/mechanism)\n\n机制：保留完整内容。\n验证：等待实际验收。";
  const result = await service.handleHook({ sessionId: "session-plan-worker", eventName: "Stop", turnId: "full-final", cwd: root, lastAssistantMessage: final });
  assert.deepEqual(messages, [final]);
  assert.deepEqual(result.completionDeliveries, [{ ruleId: "configured", status: "sent" }]);
});

test("a role with no published plan catalog is skipped instead of failing the whole traversal", async (t) => {
  let deliveries = 0;
  const { root, rolesRoot, service } = fixture({
    deliverPlanTaskCompletion: async () => { deliveries += 1; }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // A role that only has persona.md: no plans/ bucket and no published catalog.
  // This is a legitimate cold state, not a corrupt one.
  const coldRoleDir = path.join(rolesRoot, "ColdRole");
  fs.mkdirSync(coldRoleDir, { recursive: true });
  fs.writeFileSync(path.join(coldRoleDir, "persona.md"), "# 冷角色\n\n尚未建立计划。", "utf8");

  // The healthy bound role must still deliver while the cold role is present.
  const result = await service.handleHook({
    sessionId: "session-plan-worker",
    eventName: "Stop",
    turnId: "turn-cold-role",
    cwd: root,
    lastAssistantMessage: "正常计划已完成。"
  });

  assert.notEqual(result.planTaskCompletion?.status, "failed");
  assert.equal(deliveries, 1);
  // Reading a cold role creates the canonical plan storage layout so the first
  // real write has somewhere to land.
  assert.equal(fs.existsSync(path.join(coldRoleDir, "plans", "active")), true);
  assert.equal(fs.existsSync(path.join(coldRoleDir, "plans", "archive")), true);
});

test("a missing roles root is an empty catalog, not a crash", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-codex-hook-empty-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = new CodexHookContextService({
    rolesRoot: () => path.join(root, "roles-never-created"),
    storePath: path.join(root, "data", "codex-hook", "sessions.json"),
    deliverPlanTaskCompletion: async () => {}
  });

  assert.deepEqual(service.listRoles(), []);
  const result = await service.handleHook({
    sessionId: "session-absent-root",
    eventName: "Stop",
    turnId: "turn-absent-root",
    cwd: root,
    lastAssistantMessage: "无角色根目录。"
  });
  assert.equal(result.planTaskCompletion?.reason, "no_enabled_plan_task_binding");
});

test("unanswered requests prompt only once per original ID, including later turns and Hook restarts", async t => {
  let pending = ["request-original"];
  const recordAgentRequestStop = (request: CodexHookContextRequest) => ({ status: "recorded" as const,
    reason: "target_turn_ended_without_response", requestIds: pending, turnId: request.turnId });
  const { root, rolesRoot, storePath, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, turnId: "first" };
  const first = await service.handleHook(input);
  assert.equal(first.followup?.decision, "block");
  assert.match(first.followup.reason, /request-original/);
  assert.match(first.followup.reason, /不重发正文/);
  assert.equal(first.planTaskCompletion?.reason, "deferred_after_stop_followup");
  assert.equal((await service.handleHook(input)).followup, undefined);
  assert.equal((await service.handleHook({ ...input, turnId: "later" })).followup, undefined);
  const reloaded = new CodexHookContextService({ rolesRoot: () => rolesRoot, storePath, hookEnabled: () => false, recordAgentRequestStop });
  assert.equal((await reloaded.handleHook({ ...input, turnId: "after-restart" })).followup, undefined);
  pending = ["request-original", "request-new"];
  const next = await reloaded.handleHook({ ...input, turnId: "new-request" });
  assert.match(next.followup!.reason, /request-new/);
  assert.doesNotMatch(next.followup!.reason, /GET \/api\/agent\/requests\/request-original/);
  assert.deepEqual(JSON.parse(fs.readFileSync(storePath, "utf8")).agentRequestStopReminders["session-plan-worker"], pending);
});

test("Stop continuation is not blocked and does not consume a request's future first prompt", async t => {
  const { root, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop: request => ({ status: "recorded",
    reason: "target_turn_ended_without_response", requestIds: ["request-active"], turnId: request.turnId }) });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, turnId: "active" };
  assert.equal((await service.handleHook({ ...input, stopHookActive: true })).followup, undefined);
  assert.match((await service.handleHook({ ...input, turnId: "next-natural-stop" })).followup!.reason, /request-active/);
});

test("request prompt delays chat history and all configured completion until the actual final Stop", async t => {
  const messages: string[] = [];
  let planDeliveries = 0;
  let snapshotMode: "ok" | "failed" | "mismatch" = "ok";
  const { root, roleDir, service } = fixture({
    recordAgentRequestStop: request => snapshotMode === "failed" ? { status: "failed", reason: "fixture snapshot unavailable", turnId: request.turnId }
      : { status: "recorded", reason: "target_turn_ended_without_response", requestIds: ["request-final"], turnId: snapshotMode === "mismatch" ? "different-turn" : request.turnId },
    deliverPlanTaskCompletion: async () => { planDeliveries++; },
    deliverAgentCompletion: async request => { messages.push(request.lastAssistantMessage!); return []; }
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-plan-worker", "YeYu");
  const input: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, turnId: "final-turn", lastAssistantMessage: "preliminary" };
  assert.equal((await service.handleHook(input)).followup?.decision, "block");
  assert.equal(planDeliveries, 0);
  assert.deepEqual(messages, []);
  assert.deepEqual((await readPersonaChatHistory(roleDir)).entries, []);
  const duplicates = await Promise.all([service.handleHook(input), service.handleHook(input)]);
  assert.ok(duplicates.every(result => !result.followup && result.completionDeferred === true));
  assert.equal(planDeliveries, 0);
  assert.deepEqual(messages, []);
  assert.deepEqual((await readPersonaChatHistory(roleDir)).entries, []);
  for (const mode of ["failed", "mismatch"] as const) {
    snapshotMode = mode;
    const repeated = await service.handleHook(input);
    assert.equal(repeated.followup, undefined);
    assert.equal(repeated.completionDeferred, true);
    assert.equal(planDeliveries, 0);
    assert.deepEqual(messages, []);
    assert.deepEqual((await readPersonaChatHistory(roleDir)).entries, []);
  }
  snapshotMode = "ok";
  const completed = await service.handleHook({ ...input, stopHookActive: true, lastAssistantMessage: "actual final" });
  assert.equal(completed.followup, undefined);
  assert.equal(planDeliveries, 1);
  assert.deepEqual(messages, ["actual final"]);
  assert.equal((await readPersonaChatHistory(roleDir)).entries[0].text, "actual final");
});

test("request checks join a configured plan followup without losing either one-shot prompt", async t => {
  let deliveries = 0;
  const { root, roleDir, service } = fixture({ deliverPlanTaskCompletion: async () => { deliveries++; },
    recordAgentRequestStop: request => ({ status: "recorded", reason: "target_turn_ended_without_response", requestIds: ["request-with-plan"], turnId: request.turnId }) });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(roleDir, "personaConfig.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  fs.writeFileSync(configPath, JSON.stringify({ ...config, codexHooks: { ...config.codexHooks,
    planFollowup: { enabled: true, cooldownSeconds: 0, rules: [{ id: "execution", enabled: true, statusKeys: ["执行中"], prompt: "Check approved plan work" }] } } }));
  const input: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, turnId: "both", lastAssistantMessage: "preliminary" };
  const result = await service.handleHook(input);
  assert.match(result.followup!.reason, /Check approved plan work/);
  assert.match(result.followup!.reason, /request-with-plan/);
  assert.equal(deliveries, 0);
  assert.equal((await service.handleHook({ ...input, stopHookActive: true, lastAssistantMessage: "final" })).followup, undefined);
  assert.equal(deliveries, 1);
});

test("many unanswered requests produce one bounded summary and do not create a reminder backlog", async t => {
  const ids = Array.from({ length: 1200 }, (_, i) => "request-many-" + i);
  const { root, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop: request => ({ status: "recorded",
    reason: "target_turn_ended_without_response", requestIds: ids, turnId: request.turnId }) });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, turnId: "many" };
  const result = await service.handleHook(input);
  assert.match(result.followup!.reason, /1200/);
  assert.equal((result.followup!.reason.match(/GET \/api\/agent\/requests\//g) ?? []).length, 8);
  assert.ok(result.followup!.reason.length < 2000);
  assert.equal((await service.handleHook({ ...input, turnId: "later-many" })).followup, undefined);
});

test("unavailable, duplicate and mismatched Stop results do not invent a blocking reply check", async t => {
  for (const status of ["failed", "ignored", "recorded"] as const) {
    const { root, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop: () => ({ status,
      reason: "owner status", requestIds: ["request-outside-turn"], turnId: "different-turn" }) });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    assert.equal((await service.handleHook({ sessionId: "session-plan-worker", eventName: "Stop", turnId: "real-turn", cwd: root })).followup, undefined);
  }
});

test("a failed Hook checkpoint stays non-blocking and cannot fabricate reminder or reply success", async t => {
  const { root, storePath, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop: request => ({ status: "recorded",
    reason: "target_turn_ended_without_response", requestIds: ["request-write-failed"], turnId: request.turnId }) });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  service.bindSession("session-plan-worker", "YeYu");
  const before = fs.readFileSync(storePath, "utf8");
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (source: fs.PathLike, target: fs.PathLike) => {
    if (String(target) === storePath) throw new Error("fixture checkpoint write unavailable");
    return rename(source, target);
  });
  const result = await service.handleHook({ sessionId: "session-plan-worker", eventName: "Stop", turnId: "cannot-checkpoint", cwd: root });
  assert.equal(result.followup, undefined);
  assert.equal(result.agentRequestStop?.status, "failed");
  assert.equal(result.agentRequestStop?.reason, "agent_request_hook_checkpoint_failed");
  assert.equal(fs.readFileSync(storePath, "utf8"), before);
});


test("complete Stop snapshots prune closed display facts even on the continued final, without hiding new work", async t => {
  let ids = ["request-current"];
  const { root, storePath, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop: request => ({
    status: ids.length ? "pending" : "ignored", reason: "owner snapshot", requestIds: ids, pendingSessionRequestIds: ids, snapshotComplete: true, turnId: request.turnId }) });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, turnId: "snapshot-turn" };
  assert.equal((await service.handleHook(input)).followup?.decision, "block");
  ids = [];
  assert.equal((await service.handleHook({ ...input, stopHookActive: true })).followup, undefined);
  assert.equal(JSON.parse(fs.readFileSync(storePath, "utf8")).agentRequestStopReminders["session-plan-worker"], undefined);
  ids = ["request-next"];
  assert.match((await service.handleHook({ ...input, turnId: "next" })).followup!.reason, /request-next/);
});

test("a partial Stop result cannot discard another already-prompted request", async t => {
  let ids = ["request-a", "request-b"];
  const { root, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop: request => ({
    status: "recorded", reason: "legacy partial", requestIds: ids, turnId: request.turnId }) });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, turnId: "first-partial" };
  await service.handleHook(input);
  ids = ["request-c"];
  await service.handleHook({ ...input, turnId: "second-partial" });
  ids = ["request-a", "request-b", "request-c"];
  assert.equal((await service.handleHook({ ...input, turnId: "third-partial" })).followup, undefined);
});


test("workspace changes cannot prune another workspace's still-pending request prompt", async t => {
  const { root, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop: request => ({
    status: "pending", reason: "scoped owner snapshot", requestIds: request.cwd === "C:/scope-a" ? ["request-scope-a"] : ["request-scope-b"],
    pendingSessionRequestIds: ["request-scope-a", "request-scope-b"], snapshotComplete: true, turnId: request.turnId }) });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input: CodexHookContextRequest = { sessionId: "moving-session", eventName: "Stop", turnId: "scope-a-1", cwd: "C:/scope-a" };
  assert.match((await service.handleHook(input)).followup!.reason, /request-scope-a/);
  assert.match((await service.handleHook({ ...input, cwd: "C:/scope-b", turnId: "scope-b-1" })).followup!.reason, /request-scope-b/);
  assert.equal((await service.handleHook({ ...input, turnId: "scope-a-2" })).followup, undefined);
});

test("a real partial request projection preserves prior Hook display facts and healthy prompts across repair of the original ID", async t => {
  let owner!: AgentRequestStore;
  const { root, storePath, service } = fixture({ hookEnabled: () => false, recordAgentRequestStop: request => {
    const session = owner.unansweredTargetRequestSnapshot(request.sessionId);
    const requestIds = request.cwd ? owner.unansweredTargetRequestSnapshot(request.sessionId, request.cwd).requestIds : session.requestIds;
    return { status: requestIds.length ? "pending" : "ignored", reason: "owner snapshot", requestIds,
      pendingSessionRequestIds: session.requestIds, snapshotComplete: session.complete, turnId: request.turnId };
  } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const persistence: AgentRequestPersistence & { value?: unknown } = { read() { return this.value; }, write(value) { this.value = structuredClone(value); } };
  const seed = owner = new AgentRequestStore(persistence);
  const parties = { source: { threadId: "original-source", agentType: "codex" }, target: { threadId: "session-plan-worker", agentType: "codex", workspace: root } };
  const original = await seed.prepare({ ...parties, responsePolicy: "required", responseInstruction: "Original result" }); await seed.commit(original);
  const input: CodexHookContextRequest = { sessionId: "session-plan-worker", eventName: "Stop", cwd: root, turnId: "original-stop" };
  assert.match((await service.handleHook(input)).followup!.reason, new RegExp(original.requestId!));
  const healthy = await seed.prepare({ ...parties, responsePolicy: "required", responseInstruction: "New healthy result" }); await seed.commit(healthy);
  const raw = persistence.value as { requests: Record<string, { status: string }> };
  raw.requests[original.requestId!]!.status = "original_unknown_status";
  owner = new AgentRequestStore({ read: () => raw, write() { throw new Error("Stop must not rewrite original request state."); } });
  const before = JSON.stringify(raw), partial = await service.handleHook({ ...input, turnId: "partial-stop" });
  assert.equal(partial.agentRequestStop?.snapshotComplete, false);
  assert.match(partial.followup!.reason, new RegExp(healthy.requestId!));
  assert.deepEqual(JSON.parse(fs.readFileSync(storePath, "utf8")).agentRequestStopReminders[input.sessionId], [original.requestId, healthy.requestId]);
  assert.equal(JSON.stringify(raw), before);
  raw.requests[original.requestId!]!.status = "awaiting_response";
  owner = new AgentRequestStore({ read: () => raw, write() { throw new Error("Stop must not rewrite repaired request state."); } });
  const repaired = await service.handleHook({ ...input, turnId: "repaired-stop" });
  assert.equal(repaired.agentRequestStop?.snapshotComplete, true);
  assert.equal(repaired.followup, undefined, "Repairing the original ID must not produce a second reminder attempt.");
});


test("schema9 escapes legacy JSON-shaped local storage keys without changing raw receipts or Stop barriers", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-hook-layout9-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rolesRoot = path.join(root, "roles"), storePath = path.join(root, "hook.json");
  for (const role of ["LocalRole", "RemoteRole"]) { fs.mkdirSync(path.join(rolesRoot, role), { recursive: true }); fs.writeFileSync(path.join(rolesRoot, role, "persona.md"), role); }
  const localId = JSON.stringify(["remote", "", "remote-node", "codex", "business-session"]);
  const escaped = JSON.stringify(["local", localId]), timestamp = "2026-11-06T00:00:00.000Z";
  const original = { version: 8, sessions: { [localId]: { sessionId: localId, roleId: "LocalRole", createdAt: timestamp, updatedAt: timestamp } },
    planTaskCompletions: { "original-completion-hash": { sessionId: localId, planId: "original-plan", turnId: "old-turn", status: "failed", updatedAt: timestamp } },
    projectFileChanges: { [localId]: { turn: { files: ["original.txt"], workspaces: [root] } } },
    projectFileChangeReminders: { [localId]: { old: timestamp } }, agentRequestStopReminders: { [localId]: ["original-request"] },
    agentRequestStopFollowupTurns: { [localId]: "same-turn" }, planFollowups: { "original-followup-hash": { fingerprint: "original", turnId: "old", at: 12 } }, vendorField: { keep: true } };
  const originalBytes = Buffer.from(JSON.stringify(original, null, 2).replace(/\n/g, "\r\n") + "\r\n"); fs.writeFileSync(storePath, originalBytes);
  const service = new CodexHookContextService({ rolesRoot: () => rolesRoot, storePath,
    recordAgentRequestStop: request => ({ status: "pending", reason: "original owner snapshot", requestIds: ["original-request"], pendingSessionRequestIds: ["original-request"], snapshotComplete: true, turnId: request.turnId }),
    deliverAgentCompletion: async () => { assert.fail("an existing same-turn continuation barrier must not publish completion"); } });
  assert.equal(service.getBinding(localId)?.roleId, "LocalRole");
  assert.ok(fs.readFileSync(storePath).equals(originalBytes), "queries only migrate an in-memory view");
  service.bindSession("business-session", "RemoteRole", { instanceId: "remote-node" });
  assert.equal(service.getBinding(localId)?.roleId, "LocalRole");
  assert.equal(service.getBinding("business-session", { instanceId: "remote-node" })?.roleId, "RemoteRole");
  const stored = JSON.parse(fs.readFileSync(storePath, "utf8")); assert.equal(stored.version, 9);
  for (const field of ["projectFileChanges", "projectFileChangeReminders", "agentRequestStopReminders", "agentRequestStopFollowupTurns"]) {
    const oldValues = (original as Record<string, unknown>)[field] as Record<string, unknown>;
    assert.deepEqual(stored[field][escaped], oldValues[localId]);
  }
  assert.deepEqual(stored.planTaskCompletions, original.planTaskCompletions);
  assert.deepEqual(stored.planFollowups, original.planFollowups); assert.deepEqual(stored.vendorField, original.vendorField);
  const backups = fs.readdirSync(storePath + ".recovery").filter(name => name.endsWith(".raw")); assert.equal(backups.length, 1);
  assert.ok(fs.readFileSync(path.join(storePath + ".recovery", backups[0])).equals(originalBytes));
  const reopened = new CodexHookContextService({ rolesRoot: () => rolesRoot, storePath,
    recordAgentRequestStop: request => ({ status: "pending", reason: "original owner snapshot", requestIds: ["original-request"], pendingSessionRequestIds: ["original-request"], snapshotComplete: true, turnId: request.turnId }),
    deliverAgentCompletion: async () => { assert.fail("reopening cannot replay original completion"); } });
  const stop = await reopened.handleHook({ eventName: "Stop", sessionId: localId, turnId: "same-turn", lastAssistantMessage: "Original result" });
  assert.equal(stop.completionDeferred, true); assert.equal(stop.followup, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(storePath, "utf8")).agentRequestStopReminders[escaped], ["original-request"]);
});

test("schema9 preserves ambiguous legacy rows while every Stop remains callable", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-hook-orphan9-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rolesRoot = path.join(root, "roles"), storePath = path.join(root, "hook.json");
  fs.mkdirSync(path.join(rolesRoot, "Role"), { recursive: true }); fs.writeFileSync(path.join(rolesRoot, "Role", "persona.md"), "Role");
  const oldKey = JSON.stringify(["remote", "", "remote-node", "codex", "business-session"]);
  const originalBytes = Buffer.from(JSON.stringify({ version: 8, sessions: {}, planTaskCompletions: {}, projectFileChanges: {}, projectFileChangeReminders: {},
    agentRequestStopReminders: { [oldKey]: ["original-uncertain-request"] }, agentRequestStopFollowupTurns: { [oldKey]: "old-turn" } })); fs.writeFileSync(storePath, originalBytes);
  let snapshots = 0, completions = 0;
  const service = new CodexHookContextService({ rolesRoot: () => rolesRoot, storePath, hookEnabled: () => false,
    recordAgentRequestStop: request => { snapshots++; return { status: "ignored", reason: "healthy owner snapshot", turnId: request.turnId, snapshotComplete: true, pendingSessionRequestIds: [] }; },
    deliverAgentCompletion: async () => { completions++; return []; } });
  for (const source of [{ sessionId: oldKey }, { sessionId: "business-session", sourceInstance: { instanceId: "remote-node" } }]) {
    const result = await service.handleHook({ ...source, eventName: "Stop", turnId: "old-turn" });
    assert.equal(result.agentRequestStop?.snapshotComplete, true); assert.equal(result.agentRequestStop?.reason, "healthy owner snapshot"); assert.notEqual(result.completionDeferred, true);
  }
  assert.equal(snapshots, 2); assert.equal(completions, 2);
  const healthy = await service.handleHook({ sessionId: "healthy-original", eventName: "Stop", turnId: "healthy-turn" });
  assert.equal(healthy.agentRequestStop?.status, "ignored"); assert.equal(snapshots, 3); assert.equal(completions, 3);
  service.bindSession("healthy-original", "Role"); const stored = JSON.parse(fs.readFileSync(storePath, "utf8"));
  assert.deepEqual(stored.unattributedSessionState[oldKey].agentRequestStopReminders, ["original-uncertain-request"]);
  assert.equal(stored.agentRequestStopReminders[oldKey], undefined);
});

test("schema9 preserves an original failed completion for a bracket-prefixed local session", async t => {
  let sends = 0; const { root, roleDir, rolesRoot, storePath } = fixture(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sessionId = "[original-local-task]", timestamp = "2026-11-06T00:00:00.000Z", file = planJsonFile(roleDir, "plan-hook", "active");
  const plan = JSON.parse(fs.readFileSync(file, "utf8")); plan.taskBinding.sessionId = sessionId; fs.writeFileSync(file, JSON.stringify(plan)); publishFixtureRoleKnowledge(roleDir);
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  fs.writeFileSync(storePath, JSON.stringify({ version: 8, sessions: { [sessionId]: { sessionId, roleId: "YeYu", createdAt: timestamp, updatedAt: timestamp } },
    planTaskCompletions: { "original-unknown-receipt": { sessionId, planId: "plan-hook", turnId: "original-turn", status: "failed", error: "Delivery acceptance uncertain", updatedAt: timestamp } }, projectFileChanges: {}, projectFileChangeReminders: {} }));
  const service = new CodexHookContextService({ rolesRoot: () => rolesRoot, storePath, deliverPlanTaskCompletion: async () => { sends++; } });
  const result = await service.handleHook({ sessionId, eventName: "Stop", turnId: "original-turn", cwd: root, lastAssistantMessage: "Original result" });
  assert.equal(result.planTaskCompletion?.status, "duplicate"); assert.equal(sends, 0);
  assert.equal(JSON.parse(fs.readFileSync(storePath, "utf8")).planTaskCompletions["original-unknown-receipt"].error, "Delivery acceptance uncertain");
});

test("Hooks do not require managed-task eligibility or deny direct interface tools", async t => {
  const { root, service } = fixture(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const toolName of ["mcp__codex_app__send_message_to_thread", "create_thread", "ordinary_tool"]) {
    const result = await service.handleHook({ sessionId: "unregistered-but-valid", eventName: "PreToolUse", toolName });
    assert.equal(result.toolDecision, undefined);
  }
});


function revisionCacheFixture(t: test.TestContext, version = 9) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hook-owner-revision-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rolesRoot = path.join(root, "roles"), storePath = path.join(root, "sessions.json");
  for (const roleId of ["RoleAA", "RoleBB"]) { fs.mkdirSync(path.join(rolesRoot, roleId), { recursive: true }); fs.writeFileSync(path.join(rolesRoot, roleId, "persona.md"), roleId); }
  const timestamp = "2026-11-06T00:00:00.000Z";
  const state = { version, sessions: { original: { sessionId: "original", roleId: "RoleAA", createdAt: timestamp, updatedAt: timestamp, turnContextKeys: ["original-context"] } },
    planTaskCompletions: { "original-uncertain-key": { sessionId: "original", planId: "original-plan", turnId: "original-turn", updatedAt: timestamp, status: "failed", error: "Original unknown delivery receipt" } },
    projectFileChanges: {}, projectFileChangeReminders: {}, agentRequestStopReminders: { original: ["original-request"] },
    agentRequestStopFollowupTurns: { original: "original-turn" }, vendorExtension: { preserve: ["unknown"] } };
  fs.writeFileSync(storePath, JSON.stringify(state, null, 2));
  const create = () => new CodexHookContextService({ rolesRoot: () => rolesRoot, storePath });
  return { root, rolesRoot, storePath, state, service: create(), create };
}

test("Hook owner revision cache observes same-size atomic replacement with restored mtime and damaged-file repair", t => {
  const { storePath, service, state } = revisionCacheFixture(t);
  assert.equal(service.getBinding("original")?.roleId, "RoleAA");
  const stat = fs.statSync(storePath), external = { ...state, sessions: { original: { ...state.sessions.original, roleId: "RoleBB" } } };
  const replacement = storePath + ".external"; fs.writeFileSync(replacement, JSON.stringify(external, null, 2));
  assert.equal(fs.statSync(replacement).size, stat.size); fs.utimesSync(replacement, stat.atime, stat.mtime); fs.renameSync(replacement, storePath);
  assert.equal(service.getBinding("original")?.roleId, "RoleBB");
  const corrupt = Buffer.from("{original bad JSON"); fs.writeFileSync(storePath, corrupt);
  assert.throws(() => service.getBinding("original"), SyntaxError);
  assert.throws(() => service.bindSession("original", "RoleAA"), SyntaxError);
  assert.ok(fs.readFileSync(storePath).equals(corrupt), "cache invalidation must not turn damaged data into empty writable state");
  fs.writeFileSync(storePath, JSON.stringify(external, null, 2));
  assert.equal(service.getBinding("original")?.roleId, "RoleBB");
});

test("Hook owner cached snapshots never share mutable bindings, arrays or doctor records with callers", t => {
  const { service, storePath } = revisionCacheFixture(t); const originalBytes = fs.readFileSync(storePath);
  const binding = service.getBinding("original")!; binding.roleId = "caller-only"; binding.turnContextKeys!.push("caller-only");
  const listed = service.listBindings(); listed[0].roleId = "caller-only"; listed[0].turnContextKeys!.push("caller-list");
  const doctor = service.doctor() as { planTaskCompletions: Array<{ error?: string }> }; doctor.planTaskCompletions[0].error = "caller-only";
  assert.equal(service.getBinding("original")?.roleId, "RoleAA"); assert.deepEqual(service.getBinding("original")?.turnContextKeys, ["original-context"]);
  assert.ok(fs.readFileSync(storePath).equals(originalBytes));
  const returned = service.bindSession("new-session", "RoleAA"); returned.roleId = "caller-only";
  assert.equal(service.getBinding("new-session")?.roleId, "RoleAA");
});

test("Hook owner failed atomic write preserves disk and last committed binding without draft leakage", t => {
  const { service, storePath } = revisionCacheFixture(t); service.getBinding("original"); const original = fs.readFileSync(storePath);
  const rename = fs.renameSync;
  fs.renameSync = ((source, target) => { if (path.resolve(String(target)) === storePath) throw Object.assign(new Error("fixture atomic publication denied"), { code: "EACCES" }); return rename(source, target); }) as typeof fs.renameSync;
  try {
    assert.throws(() => service.bindSession("original", "RoleBB"), /publication denied/);
    assert.equal(service.getBinding("original")?.roleId, "RoleAA");
    assert.throws(() => service.unbindSession("original"), /publication denied/);
    assert.equal(service.getBinding("original")?.roleId, "RoleAA");
    assert.ok(fs.readFileSync(storePath).equals(original));
  } finally { fs.renameSync = rename; }
  service.bindSession("original", "RoleBB"); assert.equal(service.getBinding("original")?.roleId, "RoleBB");
  const saved = JSON.parse(fs.readFileSync(storePath, "utf8")); assert.deepEqual(saved.planTaskCompletions, JSON.parse(original.toString("utf8")).planTaskCompletions);
  assert.deepEqual(saved.vendorExtension, { preserve: ["unknown"] });
});

test("Hook owner migration backup failure leaves legacy raw and cache readable for an ordinary retry", t => {
  const { service, storePath } = revisionCacheFixture(t, 8); const original = fs.readFileSync(storePath); service.getBinding("original");
  const open = fs.openSync;
  fs.openSync = (...args: Parameters<typeof fs.openSync>) => { if (String(args[0]).startsWith(storePath + ".recovery")) throw Object.assign(new Error("fixture backup write denied"), { code: "EACCES" }); return open(...args); };
  try { assert.throws(() => service.bindSession("original", "RoleBB"), /backup write denied/); assert.equal(service.getBinding("original")?.roleId, "RoleAA"); assert.ok(fs.readFileSync(storePath).equals(original)); }
  finally { fs.openSync = open; }
  service.bindSession("original", "RoleBB"); assert.equal(service.getBinding("original")?.roleId, "RoleBB");
  const snapshots = fs.readdirSync(storePath + ".recovery").filter(name => name.endsWith(".raw")); assert.equal(snapshots.length, 1);
  assert.ok(fs.readFileSync(path.join(storePath + ".recovery", snapshots[0])).equals(original));
});
