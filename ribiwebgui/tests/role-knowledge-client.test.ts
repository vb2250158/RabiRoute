import assert from "node:assert/strict";
import test from "node:test";
import type { RolePlan } from "../src/types.js";
import {
  cachedFocusedRolePlan,
  createRoleKnowledgeClient,
  loadFocusedRolePlan,
  cachedPlanFeedbackRevision,
  loadPlanFeedbackWithRevision,
  loadPlanAgentStatuses,
  loadPlanHistory,
  loadPendingMemoryConsolidationRunCount,
  loadRoleMemoryCounts,
  loadRoleMemoryPage,
  loadRolePlan,
  loadRolePlanPage,
  loadRolePlanPreview,
  normalizeRolePlanFromManager,
  openPlanAgentTask,
  submitPlanFeedback,
  ManagerRequestError,
  synchronizeRoleKnowledgeLifecycle
} from "../src/roleKnowledgeClient.js";

test("focused plan uses a saved full snapshot and transfers its body only after the view revision changes", async () => {
  const previousFetch = globalThis.fetch;
  const previousStorage = globalThis.sessionStorage;
  const records = new Map<string, string>();
  const sentHeaders: Array<HeadersInit | undefined> = [];
  let revision = "first";
  globalThis.sessionStorage = {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => { records.set(key, value); },
    removeItem: key => { records.delete(key); }
  } as Storage;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    sentHeaders.push(init?.headers);
    if ((init?.headers as Record<string, string> | undefined)?.["if-plan-view-revision"] === revision) {
      return new Response(null, { status: 304 });
    }
    return new Response(JSON.stringify({ code: 0, data: { ...plan(), title: revision } }), {
      status: 200, headers: { "content-type": "application/json", "x-plan-view-revision": revision }
    });
  }) as typeof fetch;
  try {
    const first = await loadFocusedRolePlan("Rabi", "plan");
    assert.equal(first.plan.title, "first");
    const stored = cachedFocusedRolePlan("Rabi", "plan");
    assert.equal(stored?.plan.title, "first");
    const same = await loadFocusedRolePlan("Rabi", "plan", stored);
    assert.equal(same.changed, false);
    assert.equal(same.plan, stored?.plan);
    revision = "second";
    const changed = await loadFocusedRolePlan("Rabi", "plan", stored);
    assert.equal(changed.changed, true);
    assert.equal(changed.plan.title, "second");
    assert.equal(cachedFocusedRolePlan("Rabi", "plan")?.plan.title, "second");
    assert.deepEqual(sentHeaders.slice(1).map(headers => (headers as Record<string, string>)["if-plan-view-revision"]), ["first", "first"]);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.sessionStorage = previousStorage;
  }
});

test("plan feedback errors retain commit state and actionable server guidance", () => {
  const error = new ManagerRequestError("Version conflict", 412, {
    reason: "revision_conflict", commitState: "not_started", nextAction: "Read the latest plan and merge changes."
  });
  assert.equal(error.details?.commitState, "not_started");
  assert.match(error.message, /Version conflict/);
  assert.match(error.message, /Read the latest plan/);
});

function plan(presentation?: RolePlan["presentation"]): RolePlan {
  return {
    id: "plan",
    title: "Plan",
    focus: "Plan",
    archiveStatus: "未归档",
    status: presentation?.status || "analysis-key",
    attachments: [],
    steps: [],
    createdAt: "2026-07-30T00:00:00.000Z",
    updatedAt: "2026-07-30T00:00:00.000Z",
    keywords: [],
    presentation: presentation as RolePlan["presentation"],
    approval: { count: 0 }
  };
}

test("the knowledge read deadline covers a stalled transport and a stalled body, then a fresh retry succeeds", async t => {
  const deadline = new AbortController();
  const owner = new AbortController();
  let started!: () => void;
  const decoding = new Promise<void>(resolve => { started = resolve; });
  let finish!: (value: unknown) => void;
  const body = new Promise<unknown>(resolve => { finish = resolve; });
  const client = createRoleKnowledgeClient();
  let call = 0;
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  t.mock.method(globalThis, "fetch", async () => {
    call++;
    if (call === 1) return new Promise<Response>(() => {});
    if (call === 2) return { status: 200, ok: true, headers: new Headers(), json() { started(); return body; } };
    return Response.json({ code: 0, data: { activePlans: 3 } });
  });
  const cancelled = client.loadRoleKnowledgeFileCounts("sample", owner.signal);
  owner.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  const hung = client.loadRoleKnowledgeFileCounts("sample");
  await decoding;
  deadline.abort();
  await assert.rejects(hung, (error: unknown) => error instanceof ManagerRequestError && error.status === 0);
  finish({ code: 0, data: { activePlans: 99 } });
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => { call++; return Response.json({ code: 0, data: { activePlans: 3 } }); });
  assert.equal((await client.loadRoleKnowledgeFileCounts("sample")).activePlans, 3);
  assert.equal(call, 3);
});

test("a focused plan stays within one Manager and is forgotten on denied reads or a credential change", async t => {
  const map = new Map<string, string>();
  const storage = {
    get length() { return map.size; },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); }
  };
  const browser = { sessionStorage: storage, __RABI_MANAGER_API_BASE__: "/manager/a" };
  for (const [key, value] of Object.entries({ window: browser, sessionStorage: storage })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const client = createRoleKnowledgeClient();
  let status = 200;
  let delayed = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const { clearReadPreviews } = await import("../src/readPreviewCache");
  const { WEBGUI_TOKEN_SESSION_KEY } = await import("../src/webguiAccessToken");
  t.mock.method(globalThis, "fetch", async () => {
    if (delayed) await held;
    if (status !== 200) return new Response("offline", { status });
    return Response.json({ code: 0, data: plan() }, { headers: { "x-plan-view-revision": "fixture" } });
  });
  await client.loadFocusedRolePlan("owner", "plan");
  assert.equal(client.cachedFocusedRolePlan("owner", "plan")?.revision, "fixture");
  assert.equal(createRoleKnowledgeClient("other").cachedFocusedRolePlan("owner", "plan"), undefined);
  browser.__RABI_MANAGER_API_BASE__ = "/manager/b";
  assert.equal(client.cachedFocusedRolePlan("owner", "plan"), undefined);
  browser.__RABI_MANAGER_API_BASE__ = "/manager/a";
  status = 503;
  await assert.rejects(client.loadFocusedRolePlan("owner", "plan"), { status: 503 });
  assert(client.cachedFocusedRolePlan("owner", "plan"));
  for (const code of [401, 403, 404]) {
    status = code;
    await assert.rejects(client.loadFocusedRolePlan("owner", "plan"), { status: code });
    assert.equal(client.cachedFocusedRolePlan("owner", "plan"), undefined);
    status = 200;
    await client.loadFocusedRolePlan("owner", "plan");
  }
  delayed = true;
  const prior = client.loadFocusedRolePlan("owner", "plan");
  map.set("rabi:focused-plans:v1", "legacy");
  map.set("rabi:focused-plans:v1:other", "legacy peer");
  map.set("keep", "unrelated");
  clearReadPreviews();
  map.set(WEBGUI_TOKEN_SESSION_KEY, "new-fixture");
  release();
  await assert.rejects(prior, { name: "AbortError" });
  assert.equal(client.cachedFocusedRolePlan("owner", "plan"), undefined);
  assert.equal(map.get("keep"), "unrelated");
  assert(!Array.from(map.keys()).some(key => key.startsWith("rabi:focused-plans:")));
});

test("changing a Codex plan to an existing DSH session reads the owner, writes only the binding and verifies it", async t => {
  const originalBinding = { agentType: "codex", sessionId: "old", workspace: "C:/old" };
  let stored = { ...plan(), taskBinding: originalBinding };
  const thread = { id: "session-5c6f9d60-d218-48d1-acc7-f3dc117f92a2", title: "Existing DSH session", cwd: "C:/new" };
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    requests.push(`${init?.method || "GET"} ${path}`);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (path === "/api/agent/threads") {
      assert.equal(body.agentTargetId, "local:dsh");
      assert.equal(body.agentAdapter, "dsh");
      assert.equal(body.action, "read");
      assert.equal(body.threadId, thread.id);
      return Response.json({ code: 0, agentAdapter: "dsh", thread });
    }
    if (init?.method === "PATCH") {
      assert.equal(new Headers(init.headers).get("if-match"), '"revision-before"');
      assert.equal(new Headers(init.headers).get("idempotency-key"), "plan-bind:fixture");
      assert.deepEqual(body, { taskBinding: { agentType: "dsh", sessionId: thread.id, sessionTitle: thread.title, workspace: thread.cwd }, messageSource: { type: "user" } });
      stored = { ...stored, taskBinding: body.taskBinding };
    }
    return Response.json({ code: 0, data: stored }, { headers: { etag: '"revision-before"' } });
  });
  const client = createRoleKnowledgeClient();
  const snapshot = await client.loadPlanBindingRevision("Rabi", "plan");
  assert.deepEqual(snapshot.binding, originalBinding);
  const result = await client.replacePlanBinding({ roleId: "Rabi", planId: "plan", agentAdapter: "dsh",
    sessionId: thread.id, expectedRevision: snapshot.etag, requestId: "plan-bind:fixture", previousBinding: snapshot.binding });
  assert.equal(result.taskBinding?.sessionId, thread.id);
  assert.deepEqual(requests, ["GET /api/roles/Rabi/plans/plan", "POST /api/agent/threads", "PATCH /api/roles/Rabi/plans/plan", "GET /api/roles/Rabi/plans/plan"]);
});

test("WebGUI loads a plan revision history by plan id", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response(JSON.stringify({
      code: 0,
      data: {
        count: 1,
        records: [{
          id: "history-1",
          planId: "plan",
          kind: "archived",
          recordedAt: "2026-08-20T00:00:00.000Z",
          after: { id: "plan", title: "Plan", focus: "Plan", status: "已归档", attachments: [], steps: [], createdAt: "2026-08-20T00:00:00.000Z", updatedAt: "2026-08-20T00:00:00.000Z", keywords: [] }
        }]
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const records = await loadPlanHistory("Rabi", "plan");
    assert.equal(records[0]?.kind, "archived");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(requests[0], "/api/roles/Rabi/plans/plan/history");
});

test("WebGUI fences plan feedback with a current-generation strong ETag and stable feedback id", async () => {
  const originalFetch = globalThis.fetch;
  let identity = { applicationGenerationId: "generation-a", managerInstanceId: "manager-a" };
  const mutations: RequestInit[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "/meta") {
      return new Response(JSON.stringify(identity), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (init?.method === "POST") {
      mutations.push(init);
      return new Response(JSON.stringify({
        code: 0,
        data: {
          id: "feedback-1",
          planId: "plan-1",
          kind: "guidance",
          text: "continue",
          createdAt: "2026-09-01T00:00:00.000Z",
          source: "webgui",
          deliveryStatus: "pending"
        }
      }), {
        status: 200,
        headers: { "content-type": "application/json", etag: '"revision-a-2"', "idempotency-key": "plan-feedback:feedback-1" }
      });
    }
    const etag = identity.applicationGenerationId === "generation-a" ? '"revision-a-1"' : '"revision-b-1"';
    return new Response(JSON.stringify({ code: 0, data: { count: 0, records: [] } }), {
      status: 200,
      headers: { "content-type": "application/json", etag }
    });
  }) as typeof fetch;

  try {
    const current = await loadPlanFeedbackWithRevision("YeYu", "plan-1");
    assert.equal(current.etag, '"revision-a-1"');
    assert.equal(cachedPlanFeedbackRevision("YeYu", "plan-1"), '"revision-a-1"');

    await submitPlanFeedback({
      roleId: "YeYu",
      planId: "plan-1",
      gatewayId: "route-1",
      feedbackId: "feedback-1",
      text: "continue",
      attachments: [],
      planAttachmentIds: [],
      source: "webgui",
      kind: "guidance",
      formData: { questions: [], answers: {}, text: "continue" },
      reuseFeedbackId: "previous-feedback",
      expectedRevision: current.etag
    });
    const submitted = JSON.parse(String(mutations[0].body));
    assert.deepEqual(submitted.formData, { questions: [], answers: {}, text: "continue" });
    assert.equal(submitted.reuseFeedbackId, "previous-feedback");
    assert.equal(new Headers(mutations[0]?.headers).get("idempotency-key"), "plan-feedback:feedback-1");
    assert.equal(new Headers(mutations[0]?.headers).get("if-match"), '"revision-a-1"');

    identity = { applicationGenerationId: "generation-b", managerInstanceId: "manager-b" };
    await synchronizeRoleKnowledgeLifecycle();
    assert.equal(cachedPlanFeedbackRevision("YeYu", "plan-1"), "", "generation switch must evict the old ETag");
    await assert.rejects(
      submitPlanFeedback({
        roleId: "YeYu",
        planId: "plan-1",
        gatewayId: "route-1",
        feedbackId: "feedback-1",
        text: "continue",
        attachments: [],
        planAttachmentIds: [],
        source: "webgui",
        kind: "guidance",
        expectedRevision: '"revision-a-2"'
      }),
      (error: unknown) => error instanceof Error && /current-generation GET/.test(error.message)
    );
    assert.equal(mutations.length, 1, "a stale generation must be rejected before POST");
    assert.equal((await loadPlanFeedbackWithRevision("YeYu", "plan-1")).etag, '"revision-b-1"');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WebGUI bounds an uncertain plan feedback POST and permits retry with the same key", async () => {
  const originalFetch = globalThis.fetch;
  // The in-memory fetch fixture has no socket to keep native abort deadlines alive.
  const keepAlive = setInterval(() => {}, 1000);
  const mutationHeaders: Headers[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "/meta") {
      return new Response(JSON.stringify({
        applicationGenerationId: "generation-timeout",
        managerInstanceId: "manager-timeout"
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (init?.method === "POST") {
      mutationHeaders.push(new Headers(init.headers));
      if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return await new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    }
    return new Response(JSON.stringify({ code: 0, data: { count: 0, records: [] } }), {
      status: 200,
      headers: { "content-type": "application/json", etag: '"revision-timeout"' }
    });
  }) as typeof fetch;

  const feedback = {
    roleId: "YeYu",
    planId: "plan-timeout",
    gatewayId: "route-1",
    feedbackId: "feedback-timeout",
    text: "retry me",
    attachments: [],
    planAttachmentIds: [],
    source: "webgui" as const,
    kind: "guidance" as const,
    expectedRevision: '"revision-timeout"'
  };
  try {
    await loadPlanFeedbackWithRevision(feedback.roleId, feedback.planId);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assert.rejects(
        submitPlanFeedback(feedback),
        (error: unknown) => error instanceof Error && /timed out/.test(error.message)
      );
    }
  } finally {
    clearInterval(keepAlive);
    globalThis.fetch = originalFetch;
  }
  assert.equal(mutationHeaders.length, 2);
  assert.deepEqual(
    mutationHeaders.map((headers) => headers.get("idempotency-key")),
    ["plan-feedback:feedback-timeout", "plan-feedback:feedback-timeout"]
  );
});

test("WebGUI rejects a plan feedback receipt for another feedback or plan", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === "/meta") {
      return new Response(JSON.stringify({
        applicationGenerationId: "generation-body-identity",
        managerInstanceId: "manager-body-identity"
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (init?.method === "POST") {
      return new Response(JSON.stringify({
        code: 0,
        data: {
          id: "feedback-other",
          planId: "plan-body-identity",
          kind: "guidance",
          text: "continue",
          createdAt: "2026-09-01T00:00:00.000Z",
          source: "webgui",
          deliveryStatus: "pending"
        }
      }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: '"revision-body-2"',
          "idempotency-key": "plan-feedback:feedback-body"
        }
      });
    }
    return new Response(JSON.stringify({ code: 0, data: { count: 0, records: [] } }), {
      status: 200,
      headers: { "content-type": "application/json", etag: '"revision-body-1"' }
    });
  }) as typeof fetch;

  try {
    const current = await loadPlanFeedbackWithRevision("YeYu", "plan-body-identity");
    await assert.rejects(
      submitPlanFeedback({
        roleId: "YeYu",
        planId: "plan-body-identity",
        gatewayId: "route-1",
        feedbackId: "feedback-body",
        text: "continue",
        attachments: [],
        planAttachmentIds: [],
        source: "webgui",
        kind: "guidance",
        expectedRevision: current.etag
      }),
      (error: unknown) => error instanceof Error && /feedbackId and planId/.test(error.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WebGUI fences a committed plan feedback response with post-commit Manager identity", async () => {
  const originalFetch = globalThis.fetch;
  let mutationCommitted = false;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === "/meta") {
      const suffix = mutationCommitted ? "after" : "before";
      return new Response(JSON.stringify({
        applicationGenerationId: `generation-${suffix}`,
        managerInstanceId: `manager-${suffix}`
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (init?.method === "POST") {
      mutationCommitted = true;
      return new Response(JSON.stringify({
        code: 0,
        data: {
          id: "feedback-lifecycle",
          planId: "plan-lifecycle",
          kind: "guidance",
          text: "continue",
          createdAt: "2026-09-01T00:00:00.000Z",
          source: "webgui",
          deliveryStatus: "pending"
        }
      }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: '"revision-lifecycle-2"',
          "idempotency-key": "plan-feedback:feedback-lifecycle"
        }
      });
    }
    return new Response(JSON.stringify({ code: 0, data: { count: 0, records: [] } }), {
      status: 200,
      headers: { "content-type": "application/json", etag: '"revision-lifecycle-1"' }
    });
  }) as typeof fetch;

  try {
    const current = await loadPlanFeedbackWithRevision("YeYu", "plan-lifecycle");
    await assert.rejects(
      submitPlanFeedback({
        roleId: "YeYu",
        planId: "plan-lifecycle",
        gatewayId: "route-1",
        feedbackId: "feedback-lifecycle",
        text: "continue",
        attachments: [],
        planAttachmentIds: [],
        source: "webgui",
        kind: "guidance",
        expectedRevision: current.etag
      }),
      (error: unknown) => error instanceof Error && /lifecycle changed while committing/.test(error.message)
    );
    assert.equal(cachedPlanFeedbackRevision("YeYu", "plan-lifecycle"), "");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WebGUI clears cached revisions when Manager lifecycle metadata cannot be read", async () => {
  const originalFetch = globalThis.fetch;
  let metaAvailable = true;
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input) === "/meta") {
      if (!metaAvailable) {
        return new Response(JSON.stringify({ message: "not ready" }), {
          status: 503,
          headers: { "content-type": "application/json" }
        });
      }
      return new Response(JSON.stringify({
        applicationGenerationId: "generation-meta-error",
        managerInstanceId: "manager-meta-error"
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ code: 0, data: { count: 0, records: [] } }), {
      status: 200,
      headers: { "content-type": "application/json", etag: '"revision-meta-error"' }
    });
  }) as typeof fetch;

  try {
    await loadPlanFeedbackWithRevision("YeYu", "plan-meta-error");
    assert.equal(cachedPlanFeedbackRevision("YeYu", "plan-meta-error"), '"revision-meta-error"');
    metaAvailable = false;
    await assert.rejects(synchronizeRoleKnowledgeLifecycle(), /complete lifecycle identity/);
    assert.equal(cachedPlanFeedbackRevision("YeYu", "plan-meta-error"), "");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WebGUI preserves plan.status and does not derive a second status when presentation is absent", () => {
  const managerStage = normalizeRolePlanFromManager(plan({
    status: "design-review-key",
    label: "设计复核",
    labelEn: "Design review",
    description: "等待设计负责人复核",
    descriptionEn: "Waiting for design owner review",
    tone: "custom-review",
    statusLevel: 17,
    acceptsGuidance: true,
    views: ["plans"],
    palette: { accent: "#d97706", background: "#fffbeb", foreground: "#92400e" },
    approval: { state: "none", enabled: false, label: "无需审批", helper: "", missing: [] }
  }));
  const missingPresentation = normalizeRolePlanFromManager(plan(undefined));

  assert.equal(managerStage.status, "design-review-key");
  assert.equal(managerStage.presentation.status, "design-review-key");
  assert.equal(managerStage.presentation.label, "设计复核");
  assert.equal(managerStage.presentation.tone, "custom-review");
  assert.equal(managerStage.presentation.statusLevel, 17);
  assert.equal(managerStage.presentation.acceptsGuidance, true);
  assert.equal(missingPresentation.presentation.status, "");
  assert.equal(missingPresentation.presentation.tone, "unknown");
  assert.equal(missingPresentation.presentation.acceptsGuidance, false);
});

test("WebGUI preserves a Manager-owned custom status label, tone, and palette", () => {
  const qa = normalizeRolePlanFromManager(plan({
    status: "qa-candidate-key",
    label: "候选包复测",
    labelEn: "Candidate retest",
    description: "复测候选包",
    descriptionEn: "Retest the candidate package",
    tone: "candidate-retest",
    statusLevel: 23,
    acceptsGuidance: false,
    views: ["current", "plans"],
    palette: { accent: "#8e63c7", background: "#f3e8ff", foreground: "#7e22ce" },
    approval: { state: "none", enabled: false, label: "无需审批", helper: "", missing: [] }
  }));

  assert.equal(qa.presentation.status, "qa-candidate-key");
  assert.equal(qa.presentation.label, "候选包复测");
  assert.equal(qa.presentation.labelEn, "Candidate retest");
  assert.equal(qa.presentation.tone, "candidate-retest");
  assert.deepEqual(qa.presentation.palette, {
    accent: "#8e63c7",
    background: "#f3e8ff",
    foreground: "#7e22ce"
  });
});

test("WebGUI requests only the active plan view and current search query", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response(JSON.stringify({
      code: 0,
      data: {
        items: [],
        total: 0,
        nextCursor: "",
        facets: {
          statuses: [{
            status: "design-review-key",
            count: 2,
            label: "设计复核",
            labelEn: "Design review",
            description: "等待设计负责人复核",
            descriptionEn: "Waiting for design owner review",
            tone: "custom-review",
            statusLevel: 17,
            palette: { accent: "#ef6c52", background: "#fff1ed", foreground: "#b42318" }
          }],
          tags: []
        },
        counts: {
          total: 0,
          current: 0,
          plans: 0,
          archived: 0,
          blocked: 0,
          qa: 0,
          active: 0,
          stages: {
            analyzing: 0,
            executing: 0,
            discussion: 0,
            qa: 0,
            waitingPackage: 0,
            waitingExternal: 0,
            approval: 0,
            pending: 0,
            paused: 0,
            completed: 0,
            archived: 0
          }
        }
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await loadRolePlanPage("Rabi", "", 8, {
      view: "current",
      query: "掉线 性能",
      sort: "updated",
      statuses: ["design-review-key", "package-candidate-key"],
      tags: ["WebGUI", "性能"]
    });
    assert.equal(result.facets.statuses[0]?.status, "design-review-key");
    assert.equal(result.facets.statuses[0]?.label, "设计复核");
    assert.equal(result.facets.statuses[0]?.labelEn, "Design review");
    assert.equal(result.facets.statuses[0]?.statusLevel, 17);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests.length, 1);
  const requestUrl = new URL(requests[0]!, "http://127.0.0.1");
  assert.equal(requestUrl.searchParams.get("view"), "current");
  assert.equal(requestUrl.searchParams.get("query"), "掉线 性能");
  assert.equal(requestUrl.searchParams.get("sort"), "updated");
  assert.deepEqual(requestUrl.searchParams.getAll("status"), ["design-review-key", "package-candidate-key"]);
  assert.deepEqual(requestUrl.searchParams.getAll("tag"), ["WebGUI", "性能"]);
});

test("WebGUI omits repeated facets from later plan pages", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response(JSON.stringify({
      code: 0,
      data: {
        items: [],
        total: 0,
        nextCursor: "",
        facets: { statuses: [], tags: [] },
        counts: {
          total: 0,
          current: 0,
          plans: 0,
          archived: 0,
          blocked: 0,
          qa: 0,
          active: 0,
          stages: {
            analyzing: 0,
            executing: 0,
            discussion: 0,
            qa: 0,
            waitingPackage: 0,
            waitingExternal: 0,
            approval: 0,
            pending: 0,
            paused: 0,
            completed: 0,
            archived: 0
          }
        }
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await loadRolePlanPage("Rabi", "8", 50, { includeFacets: false });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(new URL(requests[0]!, "http://127.0.0.1").searchParams.get("facets"), "0");
});

test("WebGUI sends importance and urgency plan sorting to Manager", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response(JSON.stringify({
      code: 0,
      data: {
        items: [],
        total: 0,
        nextCursor: "",
        facets: { statuses: [], tags: [] },
        counts: {
          total: 0,
          current: 0,
          plans: 0,
          archived: 0,
          blocked: 0,
          qa: 0,
          active: 0,
          stages: {
            analyzing: 0,
            executing: 0,
            discussion: 0,
            qa: 0,
            waitingPackage: 0,
            waitingExternal: 0,
            approval: 0,
            pending: 0,
            paused: 0,
            completed: 0,
            archived: 0
          }
        }
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await loadRolePlanPage("Rabi", "", 8, { sort: "importance" });
    await loadRolePlanPage("Rabi", "", 8, { sort: "urgency" });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(new URL(requests[0]!, "http://127.0.0.1").searchParams.get("sort"), "importance");
  assert.equal(new URL(requests[1]!, "http://127.0.0.1").searchParams.get("sort"), "urgency");
});

test("WebGUI batches plan Agent status reads and opens only the selected bound role", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.endsWith("/open")) {
      return new Response(JSON.stringify({
        code: 0,
        data: { opened: true, threadId: "thread-1", threadTitle: "Plan task", workspace: "C:/repo" }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({
      code: 0,
      data: {
        items: [{
          planId: "plan-1",
          checkedAt: "2026-08-07T00:00:00.000Z",
          taskAgent: {
            role: "task",
            configured: true,
            agentType: "codex",
            threadId: "thread-1",
            threadTitle: "Plan task",
            workspace: "C:/repo",
            working: false,
            agentStatus: "idle",
            sessionStatus: "idle",
            canOpen: true,
            checkedAt: "2026-08-07T00:00:00.000Z"
          }
        }],
        missingPlanIds: ["missing-plan"]
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const status = await loadPlanAgentStatuses("Rabi Active", ["plan-1", "plan-1", "missing-plan"]);
    assert.deepEqual(status.items.map((item) => item.planId), ["plan-1"]);
    assert.deepEqual(status.missingPlanIds, ["missing-plan"]);
    assert.deepEqual(status.failedPlanIds, []);
    await openPlanAgentTask("Rabi Active", "plan-1", "secretary");
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests.length, 2);
  const statusUrl = new URL(requests[0]!.url, "http://127.0.0.1");
  assert.equal(statusUrl.pathname, "/api/roles/Rabi%20Active/plan-agents/status");
  assert.deepEqual(statusUrl.searchParams.getAll("planId"), ["plan-1", "missing-plan"]);
  assert.equal(requests[1]!.init?.method, "POST");
  assert.equal(requests[1]!.init?.body, JSON.stringify({ role: "secretary" }));
});

test("WebGUI returns the first eight summaries without waiting for plan details", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const request = String(input);
    requests.push(request);
    return new Response(JSON.stringify({
      code: 0,
      data: {
        items: [{
          id: "plan-1",
          title: "Plan 1",
          status: "进行中",
          currentStepId: "step-2",
          currentStepPreview: { id: "step-2", title: "Current step" },
          currentStepPosition: 2,
          attachmentCount: 3,
          stepCount: 5,
          completedStepCount: 1,
          detailLevel: "summary",
          createdAt: "2026-07-30T00:00:00.000Z",
          updatedAt: "2026-07-30T00:00:00.000Z",
          keywords: [],
          presentation: plan().presentation
        }],
        total: 1,
        nextCursor: "",
        counts: {
          total: 1,
          current: 1,
          plans: 1,
          archived: 0,
          blocked: 0,
          qa: 0,
          active: 1,
          stages: {
            analyzing: 0,
            executing: 1,
            discussion: 0,
            qa: 0,
            waitingPackage: 0,
            approval: 0,
            manualVerification: 0,
            paused: 0,
            completed: 0,
            archived: 0
          }
        },
        facets: { statuses: [], tags: [] }
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await loadRolePlanPage("Rabi", "", 8, { view: "plans" });
    assert.equal(result.items[0]?.detailLevel, "summary");
    assert.equal(result.items[0]?.currentStepPreview?.title, "Current step");
    assert.equal(result.items[0]?.stepCount, 5);
    assert.equal(result.items[0]?.attachments.length, 0);
    assert.equal(result.items[0]?.steps.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests.length, 1);
  assert.match(requests[0]!, /detail=summary/);
});

test("WebGUI reads attachment previews separately from full expanded plan details", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const request = String(input);
    requests.push(request);
    const preview = request.includes("detail=preview");
    return new Response(JSON.stringify({
      code: 0,
      data: {
        ...plan(),
        focus: preview ? "Preview body" : "Full body",
        attachments: [{ id: "image", kind: "image", name: "preview.png", size: 42, mimeType: "image/png", sha256: "a".repeat(64) }],
        steps: preview ? [] : [{ id: "step-1", title: "Full step" }],
        currentStepPreview: { id: "step-1", title: "Current step", detail: "Visible before expand" },
        attachmentCount: 1,
        stepCount: 1,
        completedStepCount: 0,
        detailLevel: preview ? "preview" : "full"
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const preview = await loadRolePlanPreview("Rabi", "plan-1");
    const full = await loadRolePlan("Rabi", "plan-1");
    assert.equal(preview.detailLevel, "preview");
    assert.equal(preview.attachments.length, 1);
    assert.equal(preview.steps.length, 0);
    assert.equal(full.detailLevel, "full");
    assert.equal(full.steps[0]?.title, "Full step");
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests[0], "/api/roles/Rabi/plans/plan-1?detail=preview");
  assert.equal(requests[1], "/api/roles/Rabi/plans/plan-1");
});

test("WebGUI requests a bounded page for only the visible memory category", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response(JSON.stringify({
      code: 0,
      data: {
        items: [],
        total: 0,
        nextCursor: "",
        counts: { recent: 182, consolidated: 4, archived: 36, consolidationRuns: 0 }
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const page = await loadRoleMemoryPage("Rabi", "recent", "24", 24, "掉线");
    assert.equal(page.counts.recent, 182);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests.length, 1);
  const requestUrl = new URL(requests[0]!, "http://127.0.0.1");
  assert.equal(requestUrl.pathname, "/api/roles/Rabi/memory");
  assert.equal(requestUrl.searchParams.get("kind"), "recent");
  assert.equal(requestUrl.searchParams.get("cursor"), "24");
  assert.equal(requestUrl.searchParams.get("limit"), "24");
  assert.equal(requestUrl.searchParams.get("query"), "掉线");
});

test("memory page cancellation reaches its owning HTTP request", async t => {
  const owner = new AbortController();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.match(String(input), /^\/api\/roles\/Rabi\/memory\?kind=recent/);
    assert.ok(init?.signal);
    owner.abort();
    assert.equal(init.signal.aborted, true);
    init.signal.throwIfAborted();
    throw new Error("Expected request to be aborted");
  });
  await assert.rejects(loadRoleMemoryPage("Rabi", "recent", "", 24, "", owner.signal), { name: "AbortError" });
});

test("WebGUI can load memory tab counts without loading memory cards", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response(JSON.stringify({
      code: 0,
      data: { recent: 120, consolidated: 31, archived: 68, consolidationRuns: 6 }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    assert.deepEqual(await loadRoleMemoryCounts("Rabi"), {
      recent: 120,
      consolidated: 31,
      archived: 68,
      consolidationRuns: 6
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests.length, 1);
  const requestUrl = new URL(requests[0]!, "http://127.0.0.1");
  assert.equal(requestUrl.pathname, "/api/roles/Rabi/memory");
  assert.equal(requestUrl.searchParams.get("counts"), "1");
  assert.equal(requestUrl.searchParams.has("limit"), false);
});

test("memory count loading remains compatible with a Manager that returns the legacy full payload", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    code: 0,
    data: {
      recent: [
        { id: "m1", title: "A", focus: "", content: "A", createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z", keywords: [] },
        { id: "m2", title: "B", focus: "", content: "B", createdAt: "2026-08-02T00:00:00.000Z", updatedAt: "2026-08-02T00:00:00.000Z", keywords: [] }
      ],
      consolidated: [
        { id: "c1", title: "C", focus: "", content: "C", createdAt: "2026-08-03T00:00:00.000Z", updatedAt: "2026-08-03T00:00:00.000Z", keywords: [] }
      ]
    }
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    assert.deepEqual(await loadRoleMemoryCounts("Rabi"), {
      recent: 2,
      consolidated: 1,
      archived: 0,
      consolidationRuns: 0
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WebGUI accepts the legacy full-memory response until Manager reloads", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    code: 0,
    data: {
      recent: [
        { id: "m1", title: "普通记录", focus: "", content: "其他内容", createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z", keywords: [] },
        { id: "m2", title: "掉线调查", focus: "", content: "Manager", createdAt: "2026-08-02T00:00:00.000Z", updatedAt: "2026-08-02T00:00:00.000Z", keywords: [] }
      ],
      consolidated: []
    }
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    const page = await loadRoleMemoryPage("Rabi", "recent", "", 24, "掉线");
    assert.deepEqual(page.items.map((item) => item.id), ["m2"]);
    assert.equal(page.total, 1);
    assert.equal(page.nextCursor, "");
    assert.deepEqual(page.counts, { recent: 2, consolidated: 0, archived: 0, consolidationRuns: 0 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("legacy full-memory responses classify consolidated recent sources as archived", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    code: 0,
    data: {
      recent: [
        { id: "m-active", title: "近期", focus: "", content: "A", createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z", keywords: [] },
        { id: "m-archived", title: "归档", focus: "", content: "B", createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z", consolidatedAt: "2026-08-02T00:00:00.000Z", keywords: [] }
      ],
      consolidated: []
    }
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    const archived = await loadRoleMemoryPage("Rabi", "archived");
    assert.deepEqual(archived.items.map((item) => item.id), ["m-archived"]);
    assert.deepEqual(archived.counts, { recent: 1, consolidated: 0, archived: 1, consolidationRuns: 0 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WebGUI loads pending memory consolidation counts through the shared Manager envelope", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ input: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ input: String(input), init });
    return new Response(JSON.stringify({
      code: 0,
      data: [{ status: "requested" }, { status: "completed" }, { status: "requested" }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    assert.equal(await loadPendingMemoryConsolidationRunCount("Rabi"), 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0]!.input, "http://127.0.0.1").pathname, "/api/roles/Rabi/memory/consolidation-runs");
  assert.equal(requests[0]!.init?.cache, "no-store");
});

test("pending memory consolidation counts reject a Manager envelope error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    code: -1,
    message: "Manager unavailable"
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    await assert.rejects(() => loadPendingMemoryConsolidationRunCount("Rabi"), /Manager unavailable/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("WebGUI saves both feedback kinds without a Route and reads their durable receipt", async () => {
  const originalFetch = globalThis.fetch;
  let recorded: Record<string, unknown> | undefined;
  let posts = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === "/meta") return Response.json({ applicationGenerationId: "save-only-generation", managerInstanceId: "save-only-manager" });
    if (init?.method === "POST") {
      posts += 1;
      const body = JSON.parse(String(init.body));
      assert.equal(body.notifyAgent, false);
      assert.equal(body.gatewayId, undefined);
      assert.deepEqual(body.planAttachmentIds, ["reference"]);
      recorded = { ...body, id: body.feedbackId, planId: "plan", deliveryStatus: "record_only" };
      return Response.json({ code: 0, data: recorded }, { status: 202, headers: { etag: '"saved"', "idempotency-key": `plan-feedback:${body.feedbackId}` } });
    }
    return Response.json({ code: 0, data: { records: recorded ? [recorded] : [] } }, { headers: { etag: '"read-revision"' } });
  }) as typeof fetch;
  try {
    for (const kind of ["guidance", "approval_suggestion"] as const) {
      const current = await loadPlanFeedbackWithRevision("reviewer", "plan");
      const receipt = await submitPlanFeedback({ roleId: "reviewer", planId: "plan", kind, stepId: kind === "guidance" ? undefined : "review", feedbackId: `saved-${kind}`, text: "review later", attachments: [], planAttachmentIds: ["reference"], source: "webgui", notifyAgent: false, expectedRevision: current.etag });
      assert.equal(receipt.feedback.deliveryStatus, "record_only");
      assert.equal((await loadPlanFeedbackWithRevision("reviewer", "plan")).approval.latest?.id, receipt.feedback.id);
    }
    assert.equal(posts, 2);
  } finally { globalThis.fetch = originalFetch; }
});
