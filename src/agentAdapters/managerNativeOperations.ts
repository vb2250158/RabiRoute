import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import type { AgentThreadSummary } from "../agentThreads.js";
import type { AgentManagerImplementationOptions } from "../manager/agentManagerHostPorts.js";
import type { AgentManagerDescriptor } from "../manager/agentManagerProviders.js";
import type { ApiOperationDefinition } from "../manager/apiOperationContract.js";
import { readAgentSessionBinding } from "./agentPluginSessionBinding.js";
import { normalizeComparablePath } from "./managerScanShared.js";
import { deliverySupportFromManifest, registerAgentDeliverySupport } from "../shared/agentDeliverySupport.js";
import { executionControlsFromManifest, registerAgentExecutionControls } from "../shared/agentExecutionControls.js";

export type AgentNativeOperation = (payload: any, invocation?: AgentAdapterInvocation) => unknown | Promise<unknown>;
export type AgentOperationInvoker = <T = unknown>(operation: string, payload: unknown, invocation?: AgentAdapterInvocation) => Promise<T>;
export type AgentOwnedManager = {
  operations: Record<string, AgentNativeOperation>;
  apiOperations?(invoke: AgentOperationInvoker): readonly ApiOperationDefinition[];
  start?(): void;
  unpublish?(): void;
  dispose?(): void | Promise<void>;
  serviceEndpoint?: unknown;
  deviceEndpoint?: unknown;
};

type NativeThreadListQuery = { query: string; allowedWorkspaces: string[]; limit: number; offset: number };

/** The provider supplies only its own sessions. Apply the common list query after reading that index. */
export function filterNativeAgentThreads<T extends AgentThreadSummary>(items: readonly T[], input: NativeThreadListQuery): T[] {
  const query = input.query.trim().toLowerCase();
  const workspaces = new Set(input.allowedWorkspaces.map(normalizeComparablePath).filter(Boolean));
  return items.filter(item => {
    if (workspaces.size && !workspaces.has(normalizeComparablePath(item.cwd))) return false;
    return !query || [item.id, item.title, item.cwd].some(value => value?.toLowerCase().includes(query));
  }).sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "") || left.id.localeCompare(right.id))
    .slice(input.offset, input.offset + input.limit);
}

export type NativeThreadMessageEntry = {
  sequence: number;
  record: { type: "message"; role: "user" | "assistant"; content: string; timestamp?: string; id?: string };
};

/** Return the newest page in conversation order. The cursor refers to the native sequence, not its array position. */
export function pageNativeAgentThreadMessages(
  sessionId: string,
  source: string,
  entries: readonly NativeThreadMessageEntry[],
  options: { cursor?: string; limit?: number } = {}
) {
  let beforeSequence = Number.POSITIVE_INFINITY;
  if (options.cursor) {
    let cursor: unknown;
    try { cursor = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")); }
    catch { throw new Error("Invalid native Agent history cursor."); }
    if (!Array.isArray(cursor) || cursor[0] !== source || cursor[1] !== sessionId || !Number.isSafeInteger(cursor[2]) || cursor[2] < 1) {
      throw new Error("Invalid native Agent history cursor for this session.");
    }
    beforeSequence = cursor[2];
  }
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(200, Math.trunc(options.limit!))) : 50;
  const eligible = entries.filter(entry => entry.sequence < beforeSequence).sort((left, right) => left.sequence - right.sequence);
  const page = eligible.slice(-limit);
  const nextCursor = eligible.length > page.length
    ? Buffer.from(JSON.stringify([source, sessionId, page[0].sequence]), "utf8").toString("base64url")
    : undefined;
  return { sessionId, source, direction: "older" as const, entries: page, nextCursor };
}

/** Original authority, stores and callbacks travel beside the cloned JSON payload. */
export function nativeOperations(functions: Record<string, (...args: any[]) => unknown>): Record<string, AgentNativeOperation> {
  return Object.fromEntries(Object.entries(functions).map(([name, implementation]) => [
    `native.${name}`,
    (_payload: unknown, invocation?: AgentAdapterInvocation) => {
      invocation?.assertCurrent?.();
      const args = invocation?.nativeArgs;
      if (!Array.isArray(args)) throw new Error("Original native invocation arguments are required.");
      return implementation(...args);
    }
  ]));
}

export function commonManagerOperations(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal,
  configureFields: Readonly<Record<string, string>> = {}
): Record<string, AgentNativeOperation> {
  // 每个 adapter 创建自己的 manager 时登记一次投递能力：判定处只查登记表，不认识端名。
  // 不声明 turnDelivery 的端会被登记为「不支持选定投递方式」，与旧行为一致。
  const deliverySupport = deliverySupportFromManifest(
    (descriptor.manifest.capabilities as { turnDelivery?: unknown }).turnDelivery);
  registerAgentDeliverySupport(descriptor.type,
    deliverySupport ? { ...deliverySupport, label: descriptor.manifest.label } : undefined);
  // 同一处把执行选项能力也登记掉：model/sandbox、端专属连接字段、自管运行时都由 manifest 声明。
  registerAgentExecutionControls(descriptor.type,
    executionControlsFromManifest((descriptor.manifest.capabilities as { executionControls?: unknown }).executionControls));
  return {
    ...((descriptor.manifest.capabilities.managedTasks as Record<string, unknown> | undefined)?.deliveryReceiptRecovery === true
      ? {} : { "endpoint.recover": () => undefined }),
    async scan(payload, invocation) {
      invocation?.assertCurrent?.();
      const combined = invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal;
      const result = await options.host.runScan({
        kind: "provider",
        entry: options.scannerEntry,
        exportName: options.scannerExport,
        rootDir: options.host.rootDir,
        runtimes: [...options.host.getRuntimes()].map(runtime => ({ definition: runtime.definition })),
        manifest: descriptor.manifest,
        runtimeLayout: options.runtimeLayout ?? { packageRoot: options.host.packageRoot, stateRoot: options.host.rootDir },
        options: payload ?? {}
      }, { ...invocation, signal: combined });
      invocation?.assertCurrent?.();
      return result;
    },
    "binding.read": payload => readAgentSessionBinding(descriptor, payload.definition ?? payload),
    "binding.configure": (payload, invocation) => {
      invocation?.assertCurrent?.();
      if (options.host.readOnly()) throw new Error("Manager is read-only.");
      const definition = structuredClone(payload.definition ?? {});
      const body = payload.body ?? {};
      const bindings = descriptor.sessionBinding;
      if (body.enabled === true || body.enabled === false) {
        const adapters: string[] = Array.isArray(definition.agentAdapters) ? definition.agentAdapters : [];
        definition.agentAdapters = body.enabled === true
          ? [...new Set([...adapters, descriptor.type])]
          : adapters.filter(type => type !== descriptor.type);
      }
      const fields = { sessionId: bindings.sessionId, name: bindings.sessionName, workspace: bindings.workspace, ...configureFields };
      for (const [input, field] of Object.entries(fields)) {
        if (field && Object.prototype.hasOwnProperty.call(body, input)) definition[field] = String(body[input] ?? "");
      }
      return definition;
    }
  };
}

export function createAgentScanOperations(
  type: string,
  queryFields: Readonly<Record<string, number | null>>,
  invoke: AgentOperationInvoker,
  aliases: readonly string[] = [],
  legacyOperationIds: readonly string[] = []
): ApiOperationDefinition[] {
  const query = Object.fromEntries(Object.keys(queryFields).map(name => [name, { type: "string" }]));
  return [`/api/agent-adapters/scan/${type}`, ...aliases].map((pathname, index) => ({
    discovery: {
      title: `检查 ${type} 连接与可用会话`,
      summary: `读取 ${type} 的接入状态、已有任务和工作区。角色配置与任务绑定通过相关管理接口完成；扫描故障仅影响本次扫描。`,
      category: { id: "agents", title: "Agent 协作" },
      keywords: [type, `${type} 接入`, `${type} 配置`, `${type} 任务`, `${type} 绑定`, `${type} agent scan`, `${type} setup`, `${type} configure`],
      provider: type,
      relatedOperations: ["manager.agent.threads.action", "manager.gateway-runtime.config.save", "agent.adapters.hooks.post"],
      examples: [{ title: `读取 ${type} 的当前会话`, input: { query: {} } }]
    },
    contract: {
      operationId: `agent.adapters.${type}.scan.get${index ? `.legacy${index}` : ""}`,
      ...(index === 0 && legacyOperationIds.length ? { aliases: legacyOperationIds } : {}),
      contractVersion: "1.0.0",
      method: "GET",
      pathTemplate: pathname,
      exposure: "public",
      transport: "http",
      description: "Explicit metadata scan owned by this active Agent package; never executes a prompt or creates a task.",
      request: {
        path: { type: "object", additionalProperties: false },
        query: { type: "object", properties: query, additionalProperties: false },
        headers: { type: "object" },
        body: { kind: "none" }
      },
      responses: {
        "200": { mediaType: "application/json", schema: {
          type: "object", required: ["agents", "cwdOptions"],
          properties: {
            agents: { type: "object", required: [type], properties: { [type]: { type: "object", additionalProperties: true } }, additionalProperties: false },
            cwdOptions: { type: "array", items: { type: "string" } }
          },
          additionalProperties: true
        } },
        "503": { mediaType: "application/json", schema: { type: "object", additionalProperties: true } },
        "500": { mediaType: "application/json", schema: { type: "object", additionalProperties: true } }
      },
      effects: { mode: "explicit-scan", description: "Only this published package scanner executes, under its original worker owner." },
      recovery: { strategy: "owner-read", description: "Keep the original Agent and selection. Refresh explicitly; no periodic scans or replacement tasks." },
      validators: [{ id: "owned-agent-scan", description: "The published owner selects its immutable scanner entry; queries cannot choose modules, create tasks or execute prompts." }]
    },
    async handler(input) {
      const payload = Object.fromEntries(Object.entries(queryFields).map(([name, fallback]) => {
        const value = input.url.searchParams.get(name);
        return [name, fallback === null ? value ?? undefined : Number(value || fallback)];
      }));
      try {
        return { status: 200, body: await invoke("scan", payload, { signal: input.signal, assertCurrent: () => input.signal?.throwIfAborted() }) };
      } catch (error) {
        return {
          status: (error as { statusCode?: number }).statusCode ?? 503,
          body: { code: -1, message: error instanceof Error ? error.message : "Agent scan is unavailable.",
            error: { stage: "adapter_scan", adapter: type },
            repair: { describeUrl: `/api/agent/operations/agent.adapters.${type}.scan.get?view=input`,
              relatedOperations: ["manager.agent.threads.action", "manager.gateway-runtime.config.save"],
              message: "Inspect this adapter's scan failure. Its management contracts remain independently discoverable; inspect the required host capability before choosing a desktop action." } }
        };
      }
    }
  }));
}


/** Native bridge functions retain original callback/authority references beside JSON request data. */
export function bridgeOperations(prefix: string, bridge: object): Record<string, AgentNativeOperation> {
  const methods = bridge as Record<string, unknown>;
  return Object.fromEntries(["resolveSource", "resolveTarget", "refresh", "transport"].map(name => [
    `${prefix}.${name}`,
    (_payload: unknown, invocation?: AgentAdapterInvocation) => {
      const args = invocation?.nativeArgs;
      if (!Array.isArray(args)) throw new Error("Original native bridge arguments are required.");
      const method = methods[name];
      if (name === "refresh" && method === undefined) return undefined;
      if (typeof method !== "function") throw new Error("Native bridge operation is unavailable.");
      return method.apply(bridge, args);
    }
  ]));
}
