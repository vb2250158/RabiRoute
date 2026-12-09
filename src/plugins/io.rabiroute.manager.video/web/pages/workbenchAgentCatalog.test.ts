import assert from "node:assert/strict";
import test from "node:test";
import {
  agentEntriesFromInstances, agentSelectionFromConfig, applyAgentSelection, loadWorkbenchAgentCatalog, readWorkbenchChatModels, selectedEntryKey,
  workbenchAgentCatalog, workbenchAgentGroups, workbenchAgentLoading, type WorkbenchAgentEntry,
} from "./workbenchAgentCatalog";
import type { AgentInstance } from "@shared/agentInstance";
import { readRegisteredSpeechModels } from "./workbenchSpeechModels";

// One Agent instance is either the current Manager (local) or a RabiLink peer
// (ownerDeviceId). The canvas Agent picker must never mix those two owners.
const localInstance: AgentInstance = {
  instanceId: "instance-local", local: true, connected: true, hostname: "Elysia", agents: [
    { agentId: "codex:work", name: "工作台 Codex", provider: "codex", enabled: true, workspace: "G:/DigitalLife/RabiRoute" },
    { agentId: "dsh:disabled", name: "停用的 DSH", provider: "dsh", enabled: false },
    { agentId: "marvis:no-threads", name: "不可寻址会话", provider: "marvis", enabled: true },
  ],
};

const remoteInstance: AgentInstance = {
  instanceId: "instance-remote", ownerDeviceId: "pc-b", name: "书房电脑", local: false, connected: true,
  agents: [{ agentId: "dsh:main", name: "书房 DSH", provider: "dsh", enabled: true }],
};

const cliEntry: WorkbenchAgentEntry = { key: "cli:codex", group: "cli", kind: "cli", provider: "codex", label: "Codex CLI", models: [] };
const localEntry: WorkbenchAgentEntry = { key: "session:local:instance-local:codex:work", group: "local", kind: "session", provider: "codex",
  label: "工作台 Codex", binding: { instanceId: "instance-local", agentId: "codex:work" } };
const remoteEntry: WorkbenchAgentEntry = { key: "session:pc-b:instance-remote:dsh:main", group: "remote", kind: "session", provider: "dsh",
  label: "书房 DSH", deviceName: "书房电脑", binding: { instanceId: "instance-remote", agentId: "dsh:main", ownerDeviceId: "pc-b" } };

test("registered chat rows use their model service ID and never retain another execution target", async () => {
  const originalFetch = globalThis.fetch;
  const row = { id: "registered", kind: "llm", provider: "compatible", name: "团队模型", model: "team-model", configured: true };
  globalThis.fetch = async (url) => {
    assert.equal(url, "/api/model-services/api-models?view=workbench");
    return Response.json({ code: 0, data: {
      providers: { llm: [null, { id: "compatible", label: "兼容 API" }] },
      services: [null, row, { ...row, id: "unconfigured", configured: false }, { ...row, id: "voice", kind: "tts" }],
    } });
  };
  try {
    const rows = await readWorkbenchChatModels(new AbortController().signal);
    assert.deepEqual(rows.map(item => [item.provider, item.label, item.detail]), [[row.id, row.name, row.model]]);
    assert.deepEqual(rows[0].modelProvider, { id: row.id, label: row.name });
    const selected = { kind: "model-service", id: row.id } as const;
    const config = applyAgentSelection({ cli: { provider: "codex" }, agentBindingKey: "old" }, selected);
    assert.deepEqual(config, { apiModelId: row.id });
    assert.deepEqual(agentSelectionFromConfig(config), selected);
    assert.equal(selectedEntryKey(rows, selected), rows[0].key);
    assert.deepEqual(applyAgentSelection(config, { kind: "cli", provider: "workbuddy" }), { cli: { provider: "workbuddy" } });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the text and speech pickers accept an unfamiliar provider through the declared invocation", async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const model = { provider: "future-provider", name: "New service", model: "new-model", configured: true };
  const services = [
    { ...model, kind: "llm", id: "new-text", invocation: "generate-text" },
    { ...model, kind: "llm", id: "no-text", provider: "compatible", invocation: null },
    { ...model, kind: "tts", id: "new-speech", invocation: "synthesize", callable: true },
    { ...model, kind: "tts", id: "workflow-only", invocation: "autodl-speech", callable: true },
    { ...model, kind: "tts", id: "no-speech", provider: "compatible", invocation: null, callable: false },
  ];
  globalThis.fetch = async () => Response.json({ code: 0, data: { services } });
  const signal = new AbortController().signal;
  assert.deepEqual((await readWorkbenchChatModels(signal)).map(row => row.provider), ["new-text"]);
  assert.deepEqual((await readRegisteredSpeechModels(signal)).map(row => row.apiServiceId), ["new-speech"]);
  assert.deepEqual((await readRegisteredSpeechModels(signal, "fixture-peer")).map(row => row.apiServiceId), ["new-speech"]);
});

test("API subscriptions use product labels and keep independent service IDs in the same product family", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ code: 0, data: { services: [
    { id: "workbuddy-1", provider: "workbuddy-http" },
    { id: "codex-1", provider: "codex-subscription" },
    { id: "codex-2", provider: "chatgpt-plan" },
    { id: "grok-1", provider: "grok-subscription" },
  ].map(row => ({ ...row, kind: "llm", name: row.id, model: "fixture", configured: true })) } });
  try {
    const rows = await readWorkbenchChatModels(new AbortController().signal);
    assert.deepEqual(rows.map(row => [row.provider, row.modelProvider?.label]), [
      ["workbuddy-1", "WorkBuddy API"], ["codex-1", "Codex API"], ["codex-2", "Codex API"], ["grok-1", "Grok API"],
    ]);
    assert.equal(rows[1].modelProvider?.id, rows[2].modelProvider?.id);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OpenCode models use the registered connection name and group by connection ID", async () => {
  const originalFetch = globalThis.fetch;
  const model = { kind: "llm", provider: "compatible", model: "flash", name: "Flash", configured: true };
  const openCode = { ...model, catalogProvider: "opencode-go", connectionId: "go", connectionName: "OpenCode API" };
  globalThis.fetch = async () => Response.json({ code: 0, data: { services: [
    { ...openCode, id: "go:flash" },
    { ...openCode, id: "go:pro", model: "pro", modelLabel: "Pro" },
    { ...openCode, id: "studio:flash", connectionId: "studio", connectionName: "Studio Go" },
    { ...model, id: "custom", name: "Team API" },
  ] } });
  try {
    const rows = await readWorkbenchChatModels(new AbortController().signal);
    assert.deepEqual(rows.map(row => [row.provider, row.label, row.modelProvider?.label]), [
      ["go:flash", "Flash", "OpenCode API"], ["go:pro", "Pro", "OpenCode API"],
      ["studio:flash", "Flash", "Studio Go"], ["custom", "Team API", "Team API"],
    ]);
    assert.equal(rows[0].modelProvider?.id, rows[1].modelProvider?.id);
    assert.equal(new Set(rows.map(row => row.modelProvider?.id)).size, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("connected instances become selectable sessions; only the owning side decides local versus remote", () => {
  const entries = agentEntriesFromInstances([localInstance, remoteInstance]);
  assert.deepEqual(entries.map(entry => [entry.group, entry.provider, entry.label]), [
    ["local", "codex", "工作台 Codex"],
    ["remote", "dsh", "书房 DSH"],
  ]);
  const [local, remote] = entries;
  assert.equal(local.key, "session:local:instance-local:codex:work");
  assert.deepEqual(local.binding, { instanceId: "instance-local", agentId: "codex:work" });
  assert.equal(local.detail, "G:/DigitalLife/RabiRoute");
  assert.equal(local.sessionId, undefined);
  assert.equal(remote.key, "session:pc-b:instance-remote:dsh:main");
  assert.deepEqual(remote.binding, { instanceId: "instance-remote", agentId: "dsh:main", ownerDeviceId: "pc-b" });
  assert.equal(remote.detail, "书房电脑");
  assert.equal(remote.deviceName, "书房电脑");
  assert.equal(remote.workspace, undefined);
  // A disabled Agent, an adapter without the thread surface and a disconnected
  // host stay out of the picker instead of producing an unusable target.
  assert.deepEqual(agentEntriesFromInstances([
    { ...localInstance, connected: false },
    { ...localInstance, enabled: false },
    { ...localInstance, agents: [{ agentId: "marvis:no-threads", name: "不可寻址会话", provider: "marvis", enabled: true }] },
  ]), []);
});

test("the picker keeps the three owner groups in CLI, local, remote order and hides empty ones", () => {
  assert.deepEqual(workbenchAgentGroups([remoteEntry, localEntry, cliEntry]).map(group => [group.group, group.label, group.entries.map(entry => entry.key)]), [
    ["cli", "本机 CLI", ["cli:codex"]],
    ["local", "本机已接入 Agent", [localEntry.key]],
    ["remote", "其他电脑", [remoteEntry.key]],
  ]);
  assert.deepEqual(workbenchAgentGroups([remoteEntry]).map(group => group.group), ["remote"]);
  assert.deepEqual(workbenchAgentGroups([]), []);
});

test("a CLI row declares its own install and readiness while the catalogue keeps every source's failure separate", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  const provider = (id: string, label: string, installed: boolean, ready: boolean) => ({ id, label, installUrl: `https://example.invalid/${id}`, installed, ready, models: [{ id: "auto", label: "auto" }] });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requests.push(url);
    const body = url.startsWith("/api/video/v2/cli") ? { providers: [provider("codex", "Codex CLI", false, false), provider("dsh", "DSH CLI", true, false), provider("workbuddy", "WorkBuddy CLI", true, true)] }
      : url.startsWith("/api/webgui-access") ? { code: 0, data: { token: "webgui-token" } }
        : url.startsWith("/api/lan-agent/instances") ? { code: 0, instances: [localInstance, remoteInstance] }
          : url.startsWith("/api/device-agents") ? { code: 0, data: null }
            : url.startsWith("/api/rabilink/peer/list") ? { peers: [] }
              : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await loadWorkbenchAgentCatalog(true);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const catalog = workbenchAgentCatalog.value;
  assert.equal(catalog.error, "");
  const cliRows = catalog.entries.filter(entry => entry.group === "cli");
  assert.deepEqual(cliRows.map(entry => [entry.provider, entry.label, entry.disabled, entry.models?.length]), [
    ["codex", "Codex CLI（未安装）", true, 1],
    ["dsh", "DSH CLI（需检查）", true, 1],
    ["workbuddy", "WorkBuddy CLI", false, 1],
  ]);
  // The CLI probe, the access token and the instance directory are the exact
  // reads this row set came from; sessions from both owners stay selectable.
  assert.ok(requests.some(url => url.startsWith("/api/video/v2/cli?refresh=1")));
  assert.ok(requests.some(url => url.startsWith("/api/webgui-access")));
  assert.ok(requests.some(url => url.startsWith("/api/lan-agent/instances")));
  assert.deepEqual(workbenchAgentGroups(catalog.entries).map(group => group.group), ["cli", "local", "remote"]);
});

test("local and fast peer targets appear while slow peer and CLI reads are pending", async t => {
  function deferredResponse() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>(settle => { resolve = settle; });
    return { promise, resolve };
  }
  const cli = deferredResponse();
  const slowPeer = deferredResponse();
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    if (url.startsWith("/api/video/v2/cli")) return cli.promise;
    if (url === "/api/webgui-access") return Response.json({ data: {} });
    if (url === "/api/lan-agent/instances") return Response.json({ code: 0, instances: [localInstance] });
    if (url === "/meta" || url === "/api/device-agents") return Response.json({ code: 0 });
    if (url === "/api/rabilink/peer/list") return Response.json({ peers: ["slow", "fast"].map(id => ({ id, online: true, deviceKind: "pc" })) });
    if (url.endsWith("/api/agent-adapters/catalog")) return Response.json({ data: { adapters: [] } });
    if (url.includes("/http/slow/")) return slowPeer.promise;
    if (url.includes("/http/fast/")) return Response.json({ instances: [localInstance] });
    throw Error(`unexpected request ${url}`);
  });
  const refresh = loadWorkbenchAgentCatalog(true);
  const reopen = loadWorkbenchAgentCatalog();
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(workbenchAgentLoading.value, true);
    assert.deepEqual(workbenchAgentCatalog.value.entries.filter(entry => entry.kind === "session").map(entry => entry.key), [
      "session:local:instance-local:codex:work", "session:fast:instance-local:codex:work",
    ]);
    cli.resolve(Response.json({ providers: [{ id: "codex", label: "Codex CLI", installed: true, ready: true, models: [] }] }));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(workbenchAgentLoading.value, true);
    assert.equal(workbenchAgentCatalog.value.entries[0].key, "cli:codex");
  } finally {
    cli.resolve(Response.json({ providers: [] }));
    slowPeer.resolve(Response.json({ message: "offline" }, { status: 502 }));
    await Promise.all([refresh, reopen]);
  }
  assert.equal(workbenchAgentLoading.value, false);
  assert.equal(requests.filter(url => url.startsWith("/api/video/v2/cli")).length, 1);
  assert.equal(workbenchAgentCatalog.value.diagnostics.find(row => row.ownerDeviceId === "slow")?.source, "peer-instances");
  assert.ok(workbenchAgentCatalog.value.entries.some(entry => entry.binding?.ownerDeviceId === "fast"));
});

test("a saved node maps back to its catalogue row and keeps an unknown target visible", () => {
  const entries = [cliEntry, localEntry, remoteEntry];
  assert.equal(selectedEntryKey(entries, { kind: "cli", provider: "codex" }), "cli:codex");
  assert.equal(selectedEntryKey(entries, { kind: "session", provider: "codex", threadId: "thread-1",
    instanceBinding: { instanceId: "instance-local", agentId: "codex:work" } }), localEntry.key);
  assert.equal(selectedEntryKey(entries, { kind: "session", provider: "dsh", threadId: "thread-2",
    instanceBinding: { instanceId: "instance-remote", agentId: "dsh:main", ownerDeviceId: "pc-b" } }), remoteEntry.key);
  assert.equal(selectedEntryKey(entries, { kind: "session", provider: "dsh", threadId: "gone",
    instanceBinding: { instanceId: "instance-missing", agentId: "dsh:missing" } }), "session:unknown:dsh");
  // A legacy node carries a thread id but no binding: it stays selectable by
  // provider. The first same-provider row wins, so the picker may display one
  // computer's row for an older node; the saved target is never rewritten by
  // this lookup alone (see applyAgentSelection, which writes the chosen row).
  assert.equal(selectedEntryKey(entries, { kind: "session", provider: "dsh", threadId: "gone" }), remoteEntry.key);
  assert.equal(selectedEntryKey(entries, { kind: "session", provider: "astrbot", threadId: "gone" }), "session:unknown:astrbot");
  assert.equal(selectedEntryKey(entries, undefined), "");
});

test("switching the target kind removes the other owner's fields so a node never claims two executors", () => {
  const nodeConfig = { title: "Agent 1", target: { agentAdapter: "codex", threadId: "thread-1", cwd: "G:/repo", agentName: "工作台 Codex" } };
  const cli = applyAgentSelection(nodeConfig, { kind: "cli", provider: "workbuddy", model: "auto" });
  assert.deepEqual(cli, { title: "Agent 1", cli: { provider: "workbuddy", model: "auto" } });
  assert.equal(Object.hasOwn(cli, "target"), false);
  const session = applyAgentSelection(cli, { kind: "session", provider: "dsh", threadId: "thread-9",
    instanceBinding: { instanceId: "instance-remote", agentId: "dsh:main", ownerDeviceId: "pc-b" }, cwd: "G:/repo", deviceName: "书房电脑", agentName: "书房 DSH" });
  assert.deepEqual(session, { title: "Agent 1", target: { agentAdapter: "dsh", threadId: "thread-9",
    instanceBinding: { instanceId: "instance-remote", agentId: "dsh:main", ownerDeviceId: "pc-b" }, cwd: "G:/repo", deviceName: "书房电脑", agentName: "书房 DSH" } });
  assert.equal(Object.hasOwn(session, "cli"), false);
  assert.deepEqual(applyAgentSelection(session, undefined), { title: "Agent 1" });
  // Selection is derived from the frozen target only when the exact session id
  // is present; a half-written target stays unselected rather than guessing.
  assert.deepEqual(agentSelectionFromConfig(session), { kind: "session", provider: "dsh", threadId: "thread-9",
    instanceBinding: { instanceId: "instance-remote", agentId: "dsh:main", ownerDeviceId: "pc-b" }, cwd: "G:/repo", deviceName: "书房电脑", agentName: "书房 DSH" });
  assert.deepEqual(agentSelectionFromConfig({ cli: { provider: "codex", model: "auto" } }), { kind: "cli", provider: "codex", model: "auto" });
  assert.equal(agentSelectionFromConfig({ target: { agentAdapter: "codex" } }), undefined);
  assert.equal(agentSelectionFromConfig(undefined), undefined);
});
