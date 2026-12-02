import assert from "node:assert/strict";
import { mkdtemp, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createServer } from "node:http";
import { scanAgentAdapters } from "./managerApi.js";
import { runtimeLayout } from "../config.js";
import { scanDshAgentAdapter } from "../plugins/io.rabiroute.agent.dsh/src/agentAdapters/dshManagerApi.js";
import { scanCodexAgentAdapter } from "../plugins/io.rabiroute.agent.codex/src/agentAdapters/codexManagerApi.js";
import type { AgentManagerApiContext, AgentScanOptions } from "./managerTypes.js";
import type { AgentManagerProvider } from "../manager/agentManagerProviders.js";

// Explicit native owner fixtures replace the retired implicit all-platform scanner.
async function scanRegisteredFixture(ctx: AgentManagerApiContext, options: AgentScanOptions = {}) {
  const providers = agentAdapterTypes.map(type => ({
    type, manifest: agentAdapterManifest(type),
    async invoke(_operation: string, query: AgentScanOptions) {
      if (type === "codex") return scanCodexAgentAdapter(ctx, query);
      if (type === "dsh") return scanDshAgentAdapter(ctx, query);
      return { agents: { [type]: { ...agentAdapterManifest(type), installed: false } }, cwdOptions: [] };
    }
  })) as AgentManagerProvider[];
  return scanAgentAdapters({ ...ctx, providers }, options);
}
import { buildCodexAgentScan } from "../plugins/io.rabiroute.agent.codex/src/agentAdapters/codexManagerApi.js";
import {
  agentAdapterManifest,
  agentAdapterTypes
} from "../shared/agentAdapterCapabilities.js";

test("a busy DSH owner reaches session discovery after a response slower than the generic probe budget", async () => {
  const server = createServer((_request, response) => {
    setTimeout(() => { response.writeHead(401); response.end(); }, 1500);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  let lookups = 0;
  try {
    const result = await scanDshAgentAdapter({
      rootDir: process.cwd(),
      runtimes: [{ definition: { dshBaseUrl: baseUrl } }],
      discoverLocalDsh: () => ({ installed: true, homeDir: process.cwd(), installCandidates: [], discoveredBaseUrls: [baseUrl], warnings: [] }),
      listDshSessions: async () => {
        lookups++;
        return [{ id: "session-00000000-0000-4000-8000-000000000001", name: "Existing task" }];
      }
    });
    assert.equal(lookups, 1);
    assert.equal(result.agents.dsh.endpoints?.[0]?.healthy, true);
    assert.equal(result.agents.dsh.sessions?.length, 1);
    assert.doesNotMatch(result.agents.dsh.warnings?.join(" ") ?? "", /apiproxy 不可用/);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test("Codex scan requires the Desktop owner for delivery", () => {
  const scan = buildCodexAgentScan({
    codexBins: [],
    projects: [],
    sessions: [{ id: "configured-route", name: "RabiRoute QQ Monitor" }],
    models: [{
      id: "gpt-5.6-luna",
      name: "GPT-5.6 Luna",
      isDefault: true,
      defaultReasoningEffort: "high",
      reasoningEfforts: [{ id: "none" }, { id: "high" }]
    }],
    desktopReady: false
  });

  assert.equal(scan.installed, false);
  assert.equal(scan.hostReady, false);
  assert.deepEqual(scan.transport, { protocol: "Codex Desktop IPC", mode: "desktop-owner" });
  assert.deepEqual(scan.host, { name: "Codex/ChatGPT Desktop", required: true });
  assert.match(scan.warnings?.join(" ") ?? "", /Desktop 未就绪/);
  assert.match(scan.warnings?.join(" ") ?? "", /不会启动备用 Runtime/);
  assert.deepEqual(scan.models, [{
    id: "gpt-5.6-luna",
    name: "GPT-5.6 Luna",
    isDefault: true,
    defaultReasoningEffort: "high",
    reasoningEfforts: [{ id: "none" }, { id: "high" }]
  }]);
});

test("Codex scan exposes the project-local bootstrap runtime without changing delivery ownership", () => {
  const runtimePath = "C:/Projects/RabiRoute/node_modules/@openai/codex/bin/codex.js";
  const scan = buildCodexAgentScan({
    codexBins: [runtimePath, runtimePath],
    projects: [],
    sessions: [],
    desktopReady: true
  });

  assert.equal(scan.installed, true);
  assert.equal(scan.hostReady, true);
  assert.deepEqual(scan.installCandidates, [{ label: "@openai/codex", path: runtimePath }]);
  assert.match(scan.label, /Codex/);
  assert.match(scan.label, /ChatGPT/);
  assert.deepEqual(scan.transport, { protocol: "Codex Desktop IPC", mode: "desktop-owner" });
});

test("Codex discovers the packaged CLI with a separate state root and reports Desktop readiness independently", async t => {
  const stateRoot = await mkdtemp(path.join(os.tmpdir(), "rabi-codex-scan-state-"));
  t.after(() => rmdir(stateRoot));
  const pinnedCli = path.join(runtimeLayout.packageRoot, "node_modules", "@openai", "codex", "bin", "codex.js");

  const { agents: { codex } } = await scanCodexAgentAdapter({
    rootDir: stateRoot,
    runtimes: [],
    cwdOptions: [],
    codexSessions: [],
    isCodexDesktopReady: async () => false
  });

  assert.equal(codex.installed, true);
  assert.equal(codex.hostReady, false);
  assert.deepEqual(codex.installCandidates, [{ label: "@openai/codex", path: pinnedCli }]);
  assert.match(codex.warnings?.join(" ") ?? "", /IPC 握手未通过/);
  assert.doesNotMatch(codex.warnings?.join(" ") ?? "", /未发现项目锁定的/);
});

test("Codex settings scan uses the Desktop user-facing task catalog", async () => {
  const expectedId = "019f0000-0000-7000-8000-000000000059";
  let catalogCalls = 0;
  const result = await scanRegisteredFixture({
    rootDir: process.cwd(),
    runtimes: [],
    projects: [],
    cwdOptions: [],
    codexBins: [],
    copilotSessions: [],
    copilotBins: [],
    marvisAppIds: [],
    checkHttpEndpoint: async () => false,
    resolveWingetCopilot: () => null,
    listCodexSessions: async () => {
      catalogCalls += 1;
      return [{
        id: expectedId,
        name: "MonsterGirl / 伊莉娅 策划美术",
        projectPath: "D:/MonsterGirl",
        updatedAt: "2026-07-18T08:01:05.000Z"
      }];
    }
  } as Parameters<typeof scanRegisteredFixture>[0] & {
    listCodexSessions: () => Promise<Array<{
      id: string;
      name: string;
      projectPath: string;
      updatedAt: string;
    }>>;
  });

  const codex = (result.agents as Record<string, { sessions?: Array<{ id?: string; name: string }> }>).codex;
  const legacy = result.legacy as Record<string, unknown>;
  assert.deepEqual(legacy.threadNames, result.threadNames);
  assert.deepEqual(legacy.cwdOptions, result.cwdOptions);
  assert.deepEqual(legacy.copilotSessions, result.copilotSessions);
  assert.deepEqual(legacy.copilotBins, result.copilotBins);
  assert.deepEqual(legacy.marvisAppIds, result.marvisAppIds);
  assert.equal(catalogCalls, 1);
  assert.deepEqual(codex.sessions, [{
    id: expectedId,
    name: "MonsterGirl / 伊莉娅 策划美术",
    projectPath: "D:/MonsterGirl",
    updatedAt: "2026-07-18T08:01:05.000Z"
  }]);

  const agents = result.agents as Record<string, {
    type: string;
    label: string;
    maturity: string;
    transport?: { protocol: string; mode: string };
    host?: { name: string; required: boolean };
  }>;
  for (const type of agentAdapterTypes) {
    const manifest = agentAdapterManifest(type);
    assert.equal(agents[type]?.type, manifest.type);
    assert.equal(agents[type]?.label, manifest.label);
    assert.equal(agents[type]?.maturity, manifest.maturity);
    assert.deepEqual(agents[type]?.transport, manifest.transport);
    assert.deepEqual(agents[type]?.host, manifest.host);
  }
});

test("Codex settings scan returns a bounded task page with a continuation offset", async () => {
  const requested: Array<{ limit?: number; offset?: number; query?: string }> = [];
  const sessions = Array.from({ length: 3 }, (_, index) => ({
    id: `thread-${index}`,
    name: `Task ${index}`,
    projectPath: "C:/Projects/RabiRoute",
    updatedAt: `2026-08-18T00:00:0${index}.000Z`
  }));
  const result = await scanRegisteredFixture({
    rootDir: process.cwd(),
    runtimes: [],
    projects: [],
    cwdOptions: [],
    codexBins: [],
    copilotSessions: [],
    copilotBins: [],
    marvisAppIds: [],
    checkHttpEndpoint: async () => false,
    resolveWingetCopilot: () => null,
    listCodexSessions: async (options) => {
      requested.push(options);
      return sessions.slice(options.offset, options.offset + options.limit);
    }
  }, { codexLimit: 2, codexOffset: 0, codexQuery: "Task" });

  const codex = (result.agents as Record<string, {
    sessions?: Array<{ id?: string }>;
    models?: Array<{ id: string; name: string; provider?: string; providerName?: string; defaultReasoningEffort?: string; reasoningEfforts?: Array<{ id: string }> }>;
    sessionPage?: { offset: number; limit: number; returned: number; hasMore: boolean; nextOffset?: number };
  }>).codex;
  assert.deepEqual(requested, [{ limit: 3, offset: 0, query: "Task" }]);
  assert.deepEqual(codex.sessions?.map((session) => session.id), ["thread-0", "thread-1"]);
  assert.deepEqual(codex.sessionPage, {
    offset: 0,
    limit: 2,
    returned: 2,
    hasMore: true,
    nextOffset: 2
  });
});

test("Codex settings scan stops a stalled task catalog and records the timed-out stage", async () => {
  const startedAt = performance.now();
  const result = await scanRegisteredFixture({
    rootDir: process.cwd(),
    runtimes: [],
    projects: [],
    cwdOptions: [],
    codexBins: [],
    copilotSessions: [],
    copilotBins: [],
    marvisAppIds: [],
    checkHttpEndpoint: async () => false,
    resolveWingetCopilot: () => null,
    listCodexSessions: async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      return [];
    }
  }, { codexCatalogTimeoutMs: 100 });
  const elapsedMs = performance.now() - startedAt;
  const codex = (result.agents as Record<string, { warnings?: string[] }>).codex;
  const operations = result.__performanceOperations as Array<{
    operation: string;
    durationMs: number;
    error: boolean;
  }>;
  const catalogOperation = operations.find(item => item.operation === "manager.agent_scan.codex_catalog");

  // Other adapter probes are independent; measure the injected Codex deadline below.
  assert.match(codex.warnings?.join(" ") ?? "", /任务目录.*超时/);
  assert.equal(operations.length >= 1, true);
  assert.equal(catalogOperation?.error, true);
  assert.ok((catalogOperation?.durationMs ?? Infinity) < 200, "Codex catalog timeout must remain independently bounded.");
});


test("DSH settings scan exposes endpoint, projects, sessions, and local pagination", async () => {
  const requested: Array<{ baseUrl: string; limit: number; offset: number; query?: string }> = [];
  const result = await scanRegisteredFixture({
    rootDir: process.cwd(),
    runtimes: [{
      definition: {
        agentAdapters: ["dsh"],
        dshBaseUrl: "http://127.0.0.1:3080/",
        dshCwd: process.cwd(),
        dshSessionName: "主角色"
      }
    }],
    projects: [],
    cwdOptions: [],
    codexBins: [],
    codexSessions: [],
    copilotSessions: [],
    copilotBins: [],
    marvisAppIds: [],
    discoverLocalDsh: () => ({
      installed: true,
      homeDir: process.cwd(),
      installCandidates: [{ label: "DSH web profile", path: process.cwd() }],
      discoveredBaseUrls: [],
      warnings: []
    }),
    checkHttpEndpoint: async (url) => url === "http://127.0.0.1:3080",
    resolveWingetCopilot: () => null,
    listDshModels: async () => ({
      models: [{
        provider: "deepseek-official",
        providerName: "DeepSeek",
        id: "deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        defaultReasoningEffort: "high",
        reasoningEfforts: [{ id: "high" }, { id: "max" }]
      }],
      warnings: []
    }),
    listDshSessions: async (query) => {
      requested.push(query);
      return [0, 1, 2].map((index) => ({
        id: `session-00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        name: `DSH 会话 ${index + 1}`,
        projectPath: process.cwd(),
        updatedAt: `2026-08-20T00:00:0${index}.000Z`
      }));
    }
  }, { dshLimit: 2, dshOffset: 0, dshQuery: "DSH" });

  const dsh = (result.agents as Record<string, {
    installed: boolean;
    endpoints?: Array<{ url: string; healthy?: boolean }>;
    projects?: Array<{ path: string }>;
    sessions?: Array<{ id?: string }>;
    models?: Array<{ id: string; name: string; provider?: string; providerName?: string; defaultReasoningEffort?: string; reasoningEfforts?: Array<{ id: string }> }>;
    sessionPage?: { offset: number; limit: number; returned: number; hasMore: boolean; nextOffset?: number };
  }>).dsh;
  assert.deepEqual(requested, [{
    baseUrl: "http://127.0.0.1:3080",
    limit: 3,
    offset: 0,
    query: "DSH"
  }]);
  assert.equal(dsh.installed, true);
  assert.equal(dsh.endpoints?.[0]?.healthy, true);
  assert.equal(dsh.projects?.some((project) => project.path === process.cwd()), true);
  assert.equal(dsh.sessions?.length, 2);
  assert.deepEqual(dsh.models, [{
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    provider: "deepseek-official",
    providerName: "DeepSeek",
    defaultReasoningEffort: "high",
    reasoningEfforts: [{ id: "high" }, { id: "max" }]
  }]);
  assert.deepEqual(dsh.sessionPage, {
    offset: 0,
    limit: 2,
    returned: 2,
    hasMore: true,
    nextOffset: 2
  });
});


test("dedicated DSH scan does not wait for the Codex catalog or other adapters", async () => {
  let codexCatalogCalls = 0;
  const startedAt = performance.now();
  const result = await Promise.race([
    scanDshAgentAdapter({
      rootDir: process.cwd(),
      runtimes: [{ definition: { dshBaseUrl: "http://127.0.0.1:3080", dshCwd: process.cwd() } }],
      discoverLocalDsh: () => ({
        installed: true,
        homeDir: process.cwd(),
        installCandidates: [],
        discoveredBaseUrls: [],
        warnings: []
      }),
      checkHttpEndpoint: async () => true,
      listCodexSessions: async () => {
        codexCatalogCalls += 1;
        await new Promise(() => undefined);
        return [];
      },
      listDshSessions: async () => [{
        id: "session-00000000-0000-4000-8000-000000000001",
        name: "DSH 主角色",
        projectPath: process.cwd(),
        updatedAt: "2026-08-20T00:00:00.000Z"
      }]
    }, { dshLimit: 20 }),
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("dedicated DSH scan timed out")), 200))
  ]);

  assert.equal(codexCatalogCalls, 0);
  assert.ok(performance.now() - startedAt < 200);
  assert.equal(result.agents.dsh.installed, true);
  assert.deepEqual(result.agents.dsh.sessions?.map((session) => session.id), [
    "session-00000000-0000-4000-8000-000000000001"
  ]);
  assert.equal(result.cwdOptions.includes(process.cwd()), true);
});


test("dedicated DSH scan retries one transient session.list 404", async () => {
  let calls = 0;
  const result = await scanDshAgentAdapter({
    rootDir: process.cwd(),
    runtimes: [{ definition: { dshBaseUrl: "http://127.0.0.1:49141" } }],
    discoverLocalDsh: () => ({
      installed: true,
      homeDir: process.cwd(),
      installCandidates: [],
      discoveredBaseUrls: [],
      warnings: []
    }),
    checkHttpEndpoint: async () => true,
    listDshSessions: async () => {
      calls += 1;
      if (calls === 1) throw new Error("DSH session.list transport failed with HTTP 404.");
      return [{
        id: "session-00000000-0000-4000-8000-000000000002",
        name: "DSH 计划秘书",
        projectPath: process.cwd()
      }];
    }
  });

  assert.equal(calls, 2);
  assert.equal(result.agents.dsh.sessions?.length, 1);
  assert.doesNotMatch(result.agents.dsh.warnings?.join(" ") ?? "", /读取 DSH 会话失败/);
});


test("DSH base scan does not probe or require optional Rabi extensions", async () => {
  const previous = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests += 1; throw new Error("No extension endpoint is installed"); };
  try {
    const result = await scanDshAgentAdapter({
      rootDir: process.cwd(),
      discoverLocalDsh: () => ({
        installed: true,
        homeDir: process.cwd(),
        installCandidates: [],
        discoveredBaseUrls: [],
        warnings: []
      }),
      checkHttpEndpoint: async () => true,
      dshSessions: [{ id: "session-00000000-0000-4000-8000-000000000001", name: "Existing task", projectPath: process.cwd() }]
    });
    assert.equal(requests, 0);
    assert.equal(result.agents.dsh.installed, true);
    assert.equal(result.agents.dsh.plugins, undefined);
    assert.equal(result.agents.dsh.sessions?.length, 1);
    assert.doesNotMatch(result.agents.dsh.warnings?.join(" ") ?? "", /插件|plugin|重启 DSH/);
  } finally { globalThis.fetch = previous; }
});

test("DSH base scan still diagnoses an offline owner without extension advice", async () => {
  const result = await scanDshAgentAdapter({
    rootDir: process.cwd(),
    runtimes: [{ definition: { dshBaseUrl: "http://127.0.0.1:49142" } }],
    discoverLocalDsh: () => ({
      installed: false,
      homeDir: process.cwd(),
      installCandidates: [],
      discoveredBaseUrls: [],
      warnings: []
    }),
    checkHttpEndpoint: async () => false,
    dshSessions: []
  });
  assert.equal(result.agents.dsh.installed, false);
  assert.match(result.agents.dsh.warnings?.join(" ") ?? "", /apiproxy 不可用/);
  assert.equal(result.agents.dsh.plugins, undefined);
});

test("DSH scan treats a local Home as installed and uses a live launch-log origin without a default port", async () => {
  const probed: string[] = [];
  const requested: string[] = [];
  const result = await scanDshAgentAdapter({
    rootDir: process.cwd(),
    runtimes: [],
    discoverLocalDsh: () => ({
      installed: true,
      homeDir: "C:/Users/example/.dsh",
      installCandidates: [
        { label: "DSH web profile", path: "C:/Users/example/.dsh/profiles/web" },
        { label: "本机 DSH web", url: "http://127.0.0.1:3180" }
      ],
      discoveredBaseUrls: ["http://127.0.0.1:3180"],
      warnings: []
    }),
    checkHttpEndpoint: async (url) => {
      probed.push(url);
      return url === "http://127.0.0.1:3180";
    },
    listDshSessions: async (query) => {
      requested.push(query.baseUrl);
      return [{
        id: "session-00000000-0000-4000-8000-000000000318",
        name: "本机会话",
        projectPath: process.cwd()
      }];
    }
  });

  assert.equal(result.agents.dsh.installed, true);
  assert.deepEqual(probed, ["http://127.0.0.1:3180"]);
  assert.deepEqual(requested, ["http://127.0.0.1:3180"]);
  assert.equal(result.agents.dsh.endpoints?.find((endpoint) => endpoint.url === "http://127.0.0.1:3180")?.healthy, true);
  assert.doesNotMatch(result.agents.dsh.warnings?.join(" ") ?? "", /没有发现可用安装/);
});

test("aggregate scans enter independent owners together and reject cross-owner rows locally", { timeout: 2000 }, async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entered: string[] = [];
  const providers = ["first", "broken", "last"].map(type => ({
    type,
    manifest: { type, label: type, maturity: "experimental", transport: { protocol: "fixture", mode: "owner" }, capabilities: {} },
    async invoke() {
      entered.push(type);
      if (entered.length === 3) release();
      await gate;
      if (type === "broken") return { agents: { first: { type: "first", installed: false } }, cwdOptions: ["bad-owner"] };
      return { agents: { [type]: { type, label: type, maturity: "experimental", installed: true, sessionPage: { total: 17, offset: 4, returned: 2 } } }, cwdOptions: [type] };
    }
  })) as unknown as AgentManagerProvider[];
  const result = await scanAgentAdapters({ rootDir: process.cwd(), providers });
  const agents = result.agents as Record<string, { installed: boolean; warnings?: string[]; sessionPage?: unknown }>;
  assert.deepEqual(entered, ["first", "broken", "last"]);
  assert.equal(agents.first!.installed, true);
  assert.equal(agents.last!.installed, true);
  assert.equal(agents.broken!.installed, false);
  assert.match(agents.broken!.warnings!.join(" "), /own type/);
  assert.deepEqual(agents.first!.sessionPage, { total: 17, offset: 4, returned: 2 });
  assert.deepEqual(result.cwdOptions, ["first", "last"]);
});
