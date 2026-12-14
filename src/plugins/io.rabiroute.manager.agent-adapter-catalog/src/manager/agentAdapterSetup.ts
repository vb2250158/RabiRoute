import type { AgentManagerProvider } from "@rabiroute/host-api/manager/agentManagerProviders";
import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";

import { clientPresenceReader } from "./agentClientPresence.js";
import { directSetupAccess } from "./agentSetupAccess.js";

const setupKinds = ["hooks", "mcp", "quota"] as const;
const setupStates = ["ready", "missing", "unsupported", "approval_required", "restart_required", "failed", "unchecked"] as const;
type SetupState = typeof setupStates[number];
const failureReasons = ["owner_unavailable", "authorization_required", "access_denied", "not_loaded", "disabled", "load_failed", "ambiguous", "inventory_failed", "timeout", "script_mismatch"] as const;
type SetupItem = { state: SetupState; reason?: typeof failureReasons[number]; canInstall?: true };
type AdapterSetup = Record<typeof setupKinds[number], SetupItem> & { installed?: boolean };
export type AgentAdapterSetupSnapshot = { presenceVersion: 1; agents: Record<string, AdapterSetup> };

function setupRow(itemFor: (kind: typeof setupKinds[number]) => SetupItem): AdapterSetup {
  return { hooks: itemFor("hooks"), mcp: itemFor("mcp"), quota: itemFor("quota") };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function inspectProviderSetup(provider: AgentManagerProvider, signal: AbortSignal): Promise<AdapterSetup> {
  if (provider.manifest.capabilities.setupInspection !== 1) return setupRow(() => ({ state: "unsupported" }));
  try {
    signal.throwIfAborted();
    const report = await provider.invoke("setup.inspect", {}, { signal });
    signal.throwIfAborted();
    if (!record(report)) return setupRow(() => ({ state: "failed" }));
    const setup = setupRow(kind => {
      if (!Object.hasOwn(report, kind)) return { state: "unsupported" };
      const item = report[kind];
      const state = record(item) && setupStates.find(value => value === item.state);
      const reason = state === "failed" && record(item) && failureReasons.find(value => value === item.reason);
      const canInstall = state === "missing" && kind === "mcp" && provider.manifest.capabilities.setupInstallation === 1
        && record(item) && item.canInstall === true;
      return { state: state || "failed", ...(reason ? { reason } : {}), ...(canInstall ? { canInstall: true } : {}) };
    });
    if (typeof report.installed === "boolean") setup.installed = report.installed;
    return setup;
  } catch {
    // The aggregate throws cancellation after all started owner calls settle.
    return setupRow(() => ({ state: "failed" }));
  }
}

export async function inspectAgentAdapterSetup(providers: readonly AgentManagerProvider[], signal: AbortSignal): Promise<AgentAdapterSetupSnapshot> {
  signal.throwIfAborted();
  const present = clientPresenceReader(signal);
  const entries = await Promise.all(providers.map(async provider => {
    const setup = await inspectProviderSetup(provider, signal);
    // Keep all started owner reads leased until they settle, even on cancellation.
    if (!signal.aborted && setup.installed === undefined && await present(provider.type).catch(() => false)) setup.installed = true;
    return [provider.type, setup] as const;
  }));
  signal.throwIfAborted();
  return { presenceVersion: 1, agents: Object.fromEntries(entries) };
}

export function createAgentAdapterSetupOperation(inspectSetup: (signal?: AbortSignal, cached?: boolean) => Promise<AgentAdapterSetupSnapshot>): ApiOperationDefinition {
  const empty = { type: "object", properties: {}, additionalProperties: false };
  const item = { type: "object", required: ["state"], properties: { state: { enum: [...setupStates] }, reason: { enum: [...failureReasons] }, canInstall: { type: "boolean" } }, additionalProperties: false };
  const adapter = { type: "object", required: [...setupKinds], properties: { installed: { type: "boolean" }, hooks: item, mcp: item, quota: item }, additionalProperties: false };
  return {
    contract: {
      operationId: "agent.adapters.setup.get",
      contractVersion: "1.3.0",
      method: "GET",
      pathTemplate: "/api/agent-adapters/setup",
      description: "Read Hook, MCP and quota setup status for the current Manager's published Agent adapters. Use cached=1 for the last display-only snapshot. Unsupported means the owner offers no supported inspection, not that setup is missing.",
      exposure: "public",
      transport: "http",
      request: { path: empty, query: { ...empty, properties: { cached: { type: "string", enum: ["1"] } } }, headers: { type: "object" }, body: { kind: "none" }, deadlineMs: 10_000 },
      responses: { "200": { mediaType: "application/json", schema: { type: "object", required: ["code", "data"], additionalProperties: false,
        properties: { code: { const: 0 }, data: { type: "object", required: ["presenceVersion", "agents"], additionalProperties: false,
          properties: { presenceVersion: { const: 1 }, agents: { type: "object", additionalProperties: adapter } } } } } } },
      effects: { mode: "owner-read", description: "Checks known local launcher files and declared owner reports for published plugins; never runs a CLI, scans sessions, queries actual quota or writes setup." },
      recovery: { strategy: "owner-read", description: "Refresh against the same Manager; unsupported status does not authorize an installation." },
      validators: []
    },
    discovery: {
      title: "查看当前电脑的 Agent 接入状态",
      summary: "读取各 Agent 端的 Hook、MCP 与额度接入状态，不扫描会话、不查实际额度、不安装。未提供只读检查的项目标为不支持检查。",
      category: { id: "agents", title: "Agent 协作" },
      keywords: ["Agent接入", "Agent配置", "setup", "Hook", "MCP", "额度"],
      relatedOperations: ["agent.adapters.catalog.get"]
    },
    async handler({ request, signal, url }) {
      const data = await inspectSetup(signal, url.searchParams.get("cached") === "1");
      const local = directSetupAccess(request);
      for (const row of Object.values(data.agents)) if (!local || row.installed !== true) delete row.mcp.canInstall;
      return { status: 200, headers: { "cache-control": "private, no-store" }, body: { code: 0, data } };
    }
  };
}

type SetupWrite = (authorize: () => void, signal?: AbortSignal) => Promise<boolean>;

export function createAgentSetupInstallOperation(capture: (type: string) => SetupWrite | undefined): ApiOperationDefinition {
  const reply = (code: number) => ({ mediaType: 'application/json', schema: { type: 'object', additionalProperties: false,
    required: ['code'], properties: { code: { const: code } } } });
  const denied = { status: 403, mutationOutcome: 'not_started' as const, body: { code: -1 } };
  return {
    contract: {
      operationId: 'agent.adapters.setup.install', contractVersion: '1.0.0', method: 'POST',
      pathTemplate: '/api/agent-adapters/setup/:type', exposure: 'internal', transport: 'http',
      description: 'Explicit local WebGUI request to create a missing MCP registration without overwriting settings.',
      request: { path: { type: 'object', additionalProperties: false, required: ['type'], properties: { type: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,79}$' } } },
        query: { type: 'object', properties: {}, additionalProperties: false }, headers: { type: 'object' }, deadlineMs: 15000,
        body: { kind: 'json', maxBytes: 128, schema: { type: 'object', required: ['kinds'], additionalProperties: false, properties: { kinds: { const: ['mcp'] } } } } },
      responses: { '200': reply(0), '403': reply(-1), '409': reply(-1), '503': reply(-1) },
      effects: { mode: 'agent-mcp-create', description: 'Only the admitted adapter may create a missing configuration; no approval or restart.' },
      recovery: { strategy: 'owner-read-no-replay', receiptPath: '/api/agent-adapters/setup', description: 'Read the same computer again. Never repeat on an uncertain outcome.' }, validators: []
    },
    prepare({ request, path }) {
      if (!directSetupAccess(request)) return denied;
      const install = capture(path.type);
      if (!install) return { status: 409, mutationOutcome: 'not_started', body: { code: -1 } };
      return async input => {
        const authorize = () => { if (!directSetupAccess(request)) throw new Error('Local setup access expired'); };
        try {
          return await install(authorize, input.signal) ? { status: 200, body: { code: 0 } }
            : { status: 409, body: { code: -1 } };
        } catch { return { status: 503, mutationOutcome: 'unknown', body: { code: -1 } }; }
      };
    },
    handler: () => denied
  };
}
