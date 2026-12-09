import assert from "node:assert/strict";
import test from "node:test";
import { agentAdapterManifest } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import type { AgentManagerApiContext } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { scanCrushAgentAdapter } from "./crushManagerApi.js";
import type { CrushScanResult } from "../crushDiscovery.js";

function scanResult(patch: Partial<CrushScanResult> = {}): CrushScanResult {
  return {
    type: "crush",
    label: "Crush",
    maturity: "experimental",
    transport: { protocol: "process", mode: "crush-cli-non-interactive" },
    installed: true,
    installCandidates: [],
    auth: { required: true, loggedIn: true, message: "ok" },
    projects: [{ label: "one", path: "C:\\work\\one", exists: true }],
    sessions: [{ id: "11111111-1111-4111-8111-111111111111", name: "Rabi 长任务", projectPath: "C:\\work\\one" }],
    sessionPage: { offset: 0, limit: 100, returned: 1, hasMore: false },
    models: [],
    warnings: [],
    binPath: "C:\\tools\\crush.exe",
    dataDir: "C:\\Users\\x\\AppData\\Local\\crush",
    projectsFile: "C:\\Users\\x\\AppData\\Local\\crush\\projects.json",
    configFile: "C:\\Users\\x\\.config\\crush\\crush.json",
    rcFile: "C:\\Users\\x\\.config\\crush\\crushrc",
    authProviders: ["anthropic"],
    authModels: ["large:anthropic/claude-sonnet-4"],
    authSources: ["config-json"],
    authHeuristic: false,
    loginCommand: "crush login",
    sessionCount: 1,
    sessionSource: "sqlite",
    ...patch
  };
}

const ctx = { manifest: agentAdapterManifest("crush"), rootDir: "C:\\rabi" } as unknown as AgentManagerApiContext;

test("the scan worker publishes its own agent row and workspace options", async () => {
  const response = await scanCrushAgentAdapter(ctx, { crushLimit: 10 }, { discover: async () => scanResult() });
  assert.equal(response.agents.crush.type, "crush");
  assert.equal(response.agents.crush.sessions.length, 1);
  assert.deepEqual(response.cwdOptions, ["C:\\work\\one"]);
});

test("a broken scan becomes an actionable 503 instead of an empty session list", async () => {
  const error = await scanCrushAgentAdapter(ctx, {}, {
    discover: async () => { throw Object.assign(new Error("boom"), { code: "CRUSH_CLI_MISSING" }); }
  }).then(() => undefined, cause => cause);
  assert.equal((error as { statusCode?: number }).statusCode, 503);
  assert.match((error as Error).message, /安装 Crush/);
});
