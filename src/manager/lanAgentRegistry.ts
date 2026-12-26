import { COMPUTER_IMAGE_VIEW_CAPABILITY, computerRequestUsesImageView } from "../../apps/rabi-agent/lib/computer-image-view.mjs";
import { computerAgentSession } from "./computerTaskLifecycle.js";
import { COMPUTER_CAPTURE_AFTER_WAIT_CAPABILITY } from "../../apps/rabi-agent/lib/interactive-protocol.mjs";
export { recoverDisabledAgentTask } from "./disabledAgentTaskRecovery.js";
import { recoverDisabledAgentTask } from "./disabledAgentTaskRecovery.js";
import { hostname, networkInterfaces } from "node:os";
import { BlockList, isIP } from "node:net";
import type { ComputerCaptureTransport } from "../shared/peerTunnelContract.js";
import { getTimeoutMs, registerTimeoutCatalog } from "../shared/timeoutSettings.js";
import { atomicWriteFileSync } from "../shared/filePersistence.js";
import fs from "node:fs";
import type http from "node:http";
import type { Duplex } from "node:stream";
import type { ApiUpgradeInput } from "./apiOperationContract.js";
import { ManagerPluginRouteRegistry } from "./managerPluginRouteRegistry.js";
import { createLanAgentConnectionOperation, LAN_AGENT_WEBSOCKET_LIMITS, type LanAgentConnectionOptions } from "../plugins/io.rabiroute.manager.core/src/manager/lanAgentConnectionOperation.js";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { normalizeComputerCapabilities, normalizeInstanceAgents, type AgentInstance, type InstanceAgent } from "../shared/agentInstance.js";
import { WebSocket, WebSocketServer } from "ws";
import { webguiTokenMatches } from "./webguiLanAccess.js";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";
import { LanAgentTerminals, TerminalDispatchNotSentError } from "./lanAgentTerminals.js";
import { instanceAgentActionDefinition, terminalActionDefinition, computerActionDefinition, normalizeComputerSettings, assertComputerActionEnabled, assertComputerFeatureEnabled, isComputerReadOnlyAction, type ComputerSettings, type ComputerSettingsRead, type ComputerSettingsDefinition, BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION, type ComputerFeature, type ComputerFeaturePolicy, assertComputerFeaturePolicyEnabled, type ComputerExecutionContext, type ComputerAgentPresentation } from "../../apps/rabi-agent/lib/computer-control-contract.mjs";
import type { ManagerLocalComputer } from "./managerLocalComputer.js";

export type LanAgentNodeHello = {
  nodeId: string;
  hostname?: string;
  version: string;
  platform: string;
  agentTypes?: string[];
  allowedWorkspaces?: string[];
  agents?: InstanceAgent[];
  terminalShells?: string[];
  computerCapabilities?: string[];
  computerSettingsDefinitionVersions?: number[];
  taskTargeting?: "explicit-session-v1";
};

export type LanAgentUpdateState = "idle" | "requested" | "updating" | "updated" | "failed";

export type LanAgentNodeStatus = LanAgentNodeHello & {
  /** Local display alias owned by Manager, never supplied by the connector. */
  name?: string;
  connected: boolean;
  connectedAt?: string;
  lastSeenAt?: string;
  remoteAddress?: string;
  targetVersion?: string;
  updateState?: LanAgentUpdateState;
  lastUpdateAt?: string;
  lastUpdateError?: string;
};

export type LanAgentTaskStatus = "queued" | "delivered" | "acknowledged" | "progress" | "completed" | "failed" | "interrupted";

export type LanAgentTask = {
  taskId: string;
  idempotencyKey: string;
  nodeId: string;
  targetAgent: string;
  agentId?: string;
  threadId: string;
  message: string;
  cwd?: string;
  status: LanAgentTaskStatus;
  createdAt: string;
  updatedAt: string;
  result?: string;
  error?: string;
};

type PersistedState = {
  schemaVersion: 2;
  nodes: LanAgentNodeStatus[];
  tasks: LanAgentTask[];
  resultReceipts?: LanAgentResultReceipt[];
};

type LanAgentResultReceipt = {
  taskId: string;
  nodeId: string;
  idempotencyKey: string;
  assignmentHash: string;
  status: "completed" | "failed" | "interrupted";
  createdAt: string;
  updatedAt: string;
  resultHash: string;
  eventId?: string;
  payloadHash?: string;
};

const terminalTaskStates = new Set<LanAgentTaskStatus>(["completed", "failed", "interrupted"]);
const completedTaskHistoryLimit = 500;
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const assignmentHash = (task: Pick<LanAgentTask, "targetAgent" | "agentId" | "threadId" | "message" | "cwd">) => fingerprint({
  targetAgent: task.targetAgent, agentId: task.agentId, threadId: task.threadId, message: task.message, cwd: task.cwd
});
const resultHash = (result: Pick<LanAgentTask, "status" | "result" | "error">) => fingerprint({ status: result.status, result: result.result, error: result.error });
const idempotencyScope = (nodeId: string, key: string) => JSON.stringify([nodeId, key]);

function receiptForTask(task: LanAgentTask): LanAgentResultReceipt {
  if (!terminalTaskStates.has(task.status)) throw new Error("Only a terminal task can be compacted.");
  return { taskId: task.taskId, nodeId: task.nodeId, idempotencyKey: task.idempotencyKey, assignmentHash: assignmentHash(task),
    status: task.status as LanAgentResultReceipt["status"], createdAt: task.createdAt, updatedAt: task.updatedAt, resultHash: resultHash(task) };
}

type Connection = {
  presenceCandidates?: ReadonlyMap<string, string>;
  presence?: { report: NonNullable<AgentInstance['agentPresence']>; expiresAt: number };
  connectionId: string;
  socket: WebSocket;
  captureTransport: "lan" | "agent-websocket";
  nodeId?: string;
  authenticated: boolean;
  credential?: string;
  authenticatedNodeId?: string;
  authenticatedNodeIncarnation?: string;
  authenticationTimer: NodeJS.Timeout;
  livenessTimer?: NodeJS.Timeout;
  awaitingPong?: string;
  computerSettingsDefinitionDigest?: string;
};

type ManagementRequest = { connection: Connection; resolve: (value: unknown) => void; reject: (error: Error) => void;
  timer: NodeJS.Timeout; operation: string; readOnly: boolean; definitionDigest?: string; assertAuthorized?: () => void };
type LateManagementRequest = { connection: Connection; operation: string; expiresAt: number };
const lateManagementCapacity = 256;
function changesDeliveryState(operation: string, readOnly: boolean): boolean {
  return !readOnly && !["reconcile_prepared_delivery", "delivery_records", "terminal", "computer"].includes(operation);
}
function isNoFrameResult(operation: string, result: unknown): boolean {
  return operation === "prepared_delivery" && !!result && typeof result === "object" && (result as { status?: unknown }).status === "not_sent";
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizedRemoteAddress(value: string | undefined): string | undefined {
  const normalized = value?.trim().replace(/^::ffff:/, "");
  return normalized || undefined;
}

function nodeCaptureTransport(socket: http.IncomingMessage["socket"]): Connection["captureTransport"] {
  const local = normalizedRemoteAddress(socket.localAddress)?.split("%")[0];
  const remote = normalizedRemoteAddress(socket.remoteAddress)?.split("%")[0];
  if (!local || !remote || local === remote) return "agent-websocket";
  const version = isIP(remote);
  if (!version || isIP(local) !== version) return "agent-websocket";
  try {
    const iface = Object.values(networkInterfaces()).flatMap(addresses => addresses ?? [])
      .find(address => !address.internal && address.address.split("%")[0] === local && address.cidr);
    if (!iface?.cidr) return "agent-websocket";
    const [, prefix] = iface.cidr.split("/");
    const family = version === 4 ? "ipv4" : "ipv6";
    const subnet = new BlockList();
    subnet.addSubnet(local, Number(prefix), family);
    if (subnet.check(remote, family)) return "lan";
  } catch { /* Network interface inspection is optional; preserve the admitted connection. */ }
  return "agent-websocket";
}

function normalizeNodeId(value: unknown): string {
  const nodeId = typeof value === "string" ? value.trim() : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(nodeId)) {
    throw new Error("Rabi Agent nodeId must use 1-128 letters, numbers, dots, underscores, or hyphens.");
  }
  return nodeId;
}

function normalizeTextList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .map(item => typeof item === "string" ? item.trim() : "")
    .filter(item => Boolean(item) && item.length <= maxLength))]
    .slice(0, maxItems);
}

// The catalog can be restored from disk; installation evidence must never be.
// Full reports replace eligibility only after validating their configuration. A
// refresh cannot submit a catalog, re-enable an endpoint, or renew another socket.
function liveAgentPresence(connection: Connection, frame: Record<string, unknown>, refresh = false): Connection['presence'] {
  if (!refresh) {
    const eligible = new Map<string, string>();
    if (Array.isArray(frame.agents)) for (const agent of frame.agents) {
      if (agent.enabled === undefined || agent.enabled === true) eligible.set(agent.agentId, agent.provider);
    }
    connection.presenceCandidates = eligible;
  } else if ('agents' in frame) return;
  const proof = frame.agentPresence as { version?: unknown; verified?: unknown } | undefined;
  if (proof?.version !== 1 || !Array.isArray(proof.verified) || proof.verified.length > 128) return;
  const candidates = new Map(connection.presenceCandidates);
  const verified: Pick<InstanceAgent, 'agentId' | 'provider'>[] = [];
  for (const item of proof.verified) {
    if (typeof item?.provider !== 'string' || candidates.get(item.agentId) !== item.provider) continue;
    verified.push({ agentId: item.agentId, provider: item.provider });
    candidates.delete(item.agentId);
  }
  // Allow 40 s jitter after the one-minute refresh. Heartbeats do not renew evidence.
  return { report: { version: 1, verified }, expiresAt: performance.now() + 100_000 };
}

function normalizeHello(value: unknown): LanAgentNodeHello {
  const raw = value && typeof value === "object" && !Array.isArray(value)
    ? value as Partial<LanAgentNodeHello>
    : {};
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  const hostname = typeof raw.hostname === "string" ? raw.hostname.trim() : "";
  if (hostname.length > 255 || /[\u0000-\u001f\u007f]/u.test(hostname)) throw new Error("Rabi Agent hostname must be single-line text of at most 255 characters.");
  const platform = typeof raw.platform === "string" ? raw.platform.trim() : "";
  if (!version || version.length > 80) throw new Error("Rabi Agent version is required.");
  if (!platform || platform.length > 80) throw new Error("Rabi Agent platform is required.");
  return {
    nodeId: normalizeNodeId(raw.nodeId),
    hostname: hostname || undefined,
    version,
    platform,
    agentTypes: normalizeTextList(raw.agentTypes, 16, 80),
    allowedWorkspaces: normalizeTextList(raw.allowedWorkspaces, 32, 1_024),
    agents: raw.agents === undefined ? undefined : normalizeInstanceAgents(raw.agents),
    taskTargeting: raw.taskTargeting === "explicit-session-v1" ? raw.taskTargeting : undefined,
    terminalShells: normalizeTextList(raw.terminalShells, 5, 16).filter(shell => ["cmd", "powershell", "zsh", "bash", "sh"].includes(shell)),
    computerSettingsDefinitionVersions: Array.isArray(raw.computerSettingsDefinitionVersions) ? [...new Set(raw.computerSettingsDefinitionVersions.filter(version => Number.isSafeInteger(version) && version > 0))] : undefined,
    computerCapabilities: normalizeComputerCapabilities(raw.computerCapabilities)
  };
}

function parseMessage(value: WebSocket.RawData): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value.toString());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function closeSocket(socket: WebSocket, code: number, reason: string): void {
  if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
    socket.close(code, reason);
    const timer = setTimeout(() => socket.terminate(), LAN_AGENT_WEBSOCKET_LIMITS.closeGraceMs); timer.unref?.();
    socket.once("close", () => clearTimeout(timer));
  }
}


type RegistryIsolation = {
  nodes: unknown[]; tasks: unknown[]; resultReceipts: unknown[];
  nodeIds: Set<string>; taskIds: Set<string>; scopes: Set<string>; eventIds: Set<string>;
  diagnostics: Array<{ collection: string; index: number; reason: string }>;
};
function loadState(statePath: string, isolation: RegistryIsolation): PersistedState {
  if (!fs.existsSync(statePath)) return { schemaVersion: 2, nodes: [], tasks: [] };
  const original = fs.readFileSync(statePath, "utf8");
  const parsed = JSON.parse(original) as PersistedState;
  if (!parsed || parsed.schemaVersion !== 2 || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.tasks)
    || (parsed.resultReceipts !== undefined && !Array.isArray(parsed.resultReceipts))) throw new Error("Invalid remote computer registry; original file retained.");
  const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
  const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
  const date = (value: unknown) => text(value) && Number.isFinite(Date.parse(value));
  const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  const isolate = (collection: "nodes" | "tasks" | "resultReceipts", raw: unknown, index: number, reason: string) => {
    isolation[collection].push(raw); isolation.diagnostics.push({ collection, index, reason });
    if (!object(raw)) return;
    if (collection === "nodes") { if (text(raw.nodeId)) isolation.nodeIds.add(raw.nodeId.trim()); }
    else {
      if (text(raw.taskId)) isolation.taskIds.add(raw.taskId.trim());
      if (text(raw.nodeId) && text(raw.idempotencyKey)) isolation.scopes.add(idempotencyScope(raw.nodeId.trim(), raw.idempotencyKey.trim()));
      if (text(raw.eventId)) isolation.eventIds.add(raw.eventId);
    }
  };
  const readRows = <T>(collection: "nodes" | "tasks" | "resultReceipts", rows: unknown[], idField: string,
    normalize: (row: Record<string, unknown>) => T): T[] => {
    const counts = new Map<string, number>();
    for (const row of rows) if (object(row) && text(row[idField])) counts.set(row[idField], (counts.get(row[idField]) ?? 0) + 1);
    const result: T[] = [];
    rows.forEach((row, index) => {
      try {
        if (!object(row) || !text(row[idField])) throw new Error("invalid_record");
        if (counts.get(row[idField]) !== 1) throw new Error("duplicate_identity");
        result.push(normalize(row));
      } catch (error) { isolate(collection, row, index, error instanceof Error && error.message === "duplicate_identity" ? error.message : "invalid_record"); }
    });
    return result;
  };
  const nodes = readRows("nodes", parsed.nodes, "nodeId", row => {
    if (normalizeNodeId(row.nodeId) !== row.nodeId
      || ["version", "platform", "hostname", "name", "remoteAddress", "targetVersion", "lastUpdateError", "taskTargeting"].some(key => row[key] !== undefined && typeof row[key] !== "string")
      || ["agentTypes", "allowedWorkspaces", "terminalShells", "computerCapabilities"].some(key => row[key] !== undefined
        && (!Array.isArray(row[key]) || (row[key] as unknown[]).some(value => typeof value !== "string")))
      || ["connectedAt", "lastSeenAt", "lastUpdateAt"].some(key => row[key] !== undefined && !date(row[key]))
      || row.updateState !== undefined && (typeof row.updateState !== "string" || !["idle", "requested", "updating", "updated", "failed"].includes(row.updateState))
      || row.connected !== undefined && typeof row.connected !== "boolean") throw new Error("invalid_record");
    // Historical rows predate modern Hello fields. Preserve their absence;
    // new connections still pass the complete normalizeHello admission.
    return { ...row, ...(row.agents !== undefined ? { agents: normalizeInstanceAgents(row.agents) } : {}) } as LanAgentNodeStatus;
  });
  const tasks = readRows("tasks", parsed.tasks, "taskId", row => {
    if (!text(row.nodeId) || ["idempotencyKey", "targetAgent", "threadId", "message"].some(key => row[key] !== undefined && !text(row[key]))
      || normalizeNodeId(row.nodeId) !== row.nodeId || row.taskId !== String(row.taskId).trim() || row.idempotencyKey !== undefined && row.idempotencyKey !== String(row.idempotencyKey).trim()
      || ["agentId", "cwd", "result", "error"].some(key => row[key] !== undefined && typeof row[key] !== "string")
      || typeof row.status !== "string" || !["queued", "delivered", "acknowledged", "progress", "completed", "failed", "interrupted"].includes(row.status)
      || !date(row.createdAt) || !date(row.updatedAt)) throw new Error("invalid_record");
    return row as LanAgentTask;
  });
  const resultReceipts = readRows("resultReceipts", parsed.resultReceipts ?? [], "taskId", row => {
    if (!["nodeId", "idempotencyKey"].every(key => text(row[key])) || !terminalTaskStates.has(row.status as LanAgentTaskStatus)
      || normalizeNodeId(row.nodeId) !== row.nodeId || row.taskId !== String(row.taskId).trim() || row.idempotencyKey !== String(row.idempotencyKey).trim()
      || !date(row.createdAt) || !date(row.updatedAt) || !digest(row.assignmentHash) || !digest(row.resultHash)
      || (row.eventId !== undefined && (!text(row.eventId) || !digest(row.payloadHash)))) throw new Error("invalid_record");
    return row as LanAgentResultReceipt;
  });
  // Index the original identities once. A conflicting receipt or scope must not
  // leave another readable row able to replay the same uncertain assignment.
  const rows = [
    ...tasks.map(row => ({ collection: "tasks" as const, row })),
    ...resultReceipts.map(row => ({ collection: "resultReceipts" as const, row }))
  ];
  const tokens = (row: LanAgentTask | LanAgentResultReceipt) => ["task:" + row.taskId, ...(row.idempotencyKey ? ["scope:" + idempotencyScope(row.nodeId, row.idempotencyKey)] : []),
    ...("eventId" in row && row.eventId ? ["event:" + row.eventId] : [])];
  const byToken = new Map<string, typeof rows>();
  for (const entry of rows) for (const token of tokens(entry.row)) {
    const group = byToken.get(token) ?? []; group.push(entry); byToken.set(token, group);
  }
  const pending = [
    ...[...isolation.taskIds].map(id => "task:" + id), ...[...isolation.scopes].map(scope => "scope:" + scope),
    ...[...isolation.eventIds].map(id => "event:" + id)
  ];
  for (const [token, group] of byToken) {
    if (!token.startsWith("task:") && new Set(group.map(entry => entry.row.taskId)).size > 1) pending.push(token);
    if (!token.startsWith("task:") || group.length !== 2) continue;
    const task = group.find(entry => entry.collection === "tasks")?.row as LanAgentTask | undefined;
    const receipt = group.find(entry => entry.collection === "resultReceipts")?.row as LanAgentResultReceipt | undefined;
    if (task && receipt && (task.nodeId !== receipt.nodeId || task.idempotencyKey !== receipt.idempotencyKey
      || task.status !== receipt.status || assignmentHash(task) !== receipt.assignmentHash
      // Rehydrated compacted tasks intentionally lack old result text. Validate
      // actual retained result text, not an invented missing-result default.
      || (task.result !== undefined || task.error !== undefined) && resultHash(task) !== receipt.resultHash)) pending.push(token);
  }
  const excluded = new Set<LanAgentTask | LanAgentResultReceipt>(), visited = new Set<string>();
  const indexes = { tasks: new Map(parsed.tasks.map((row, index) => [row, index])),
    resultReceipts: new Map((parsed.resultReceipts ?? []).map((row, index) => [row, index])) };
  while (pending.length) {
    const token = pending.pop()!;
    if (visited.has(token)) continue; visited.add(token);
    for (const entry of byToken.get(token) ?? []) {
      if (excluded.has(entry.row)) continue; excluded.add(entry.row);
      isolate(entry.collection, entry.row, indexes[entry.collection].get(entry.row as never)!, "conflicting_identity");
      pending.push(...tokens(entry.row));
    }
  }
  const next = { ...parsed, schemaVersion: 2 as const, nodes, tasks: tasks.filter(row => !excluded.has(row)),
    resultReceipts: resultReceipts.filter(row => !excluded.has(row)) };
  const stored = { ...next, nodes: [...next.nodes, ...isolation.nodes], tasks: [...next.tasks, ...isolation.tasks],
    resultReceipts: [...next.resultReceipts, ...isolation.resultReceipts] };
  const changed = JSON.stringify(stored) !== JSON.stringify(parsed);
  if (changed || isolation.diagnostics.length) {
    const backup = isolation.diagnostics.length ? statePath + ".before-record-isolation-" + fingerprint({
      nodes: isolation.nodes.map(value => JSON.stringify(value)).sort(), tasks: isolation.tasks.map(value => JSON.stringify(value)).sort(),
      resultReceipts: isolation.resultReceipts.map(value => JSON.stringify(value)).sort()
    }) + ".json" : statePath + ".before-explicit-sessions-" + randomUUID() + ".json";
    let created = false;
    try { fs.writeFileSync(backup, original, { flag: "wx", mode: 0o600 }); created = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    if (fs.readFileSync(statePath, "utf8") !== original || created && fs.readFileSync(backup,"utf8") !== original) throw new Error("Remote registry migration snapshot changed.");
    if (changed) {
      atomicWriteFileSync(statePath, JSON.stringify(stored) + "\n", { mode: 0o600 });
      if (JSON.stringify(JSON.parse(fs.readFileSync(statePath,"utf8"))) !== JSON.stringify(stored)) { atomicWriteFileSync(statePath, original, { mode: 0o600 }); throw new Error("Remote registry migration verification failed; original restored."); }
    }
  }
  return next;
}

export class LanAgentNodeNameConflictError extends Error {
  constructor() { super("节点名称已被修改，请刷新后重试。"); }
}

export class LanAgentRegistry {
  readonly terminals = new LanAgentTerminals((instanceId, body, assertAuthorized) => {
    try {
      if (!terminalActionDefinition(String(body.action))?.recovery) this.assertComputerFeature(instanceId, "terminal");
      if (instanceId === this.localInstanceId && this.localComputer) return this.localComputer.execute("terminal", body, assertAuthorized);
      if (!this.requireNode(instanceId).terminalShells?.length) throw new Error("This connector does not support remote terminals. Update it first.");
      return this.manageAgent(instanceId, "terminal", body, 45_000, assertAuthorized);
    } catch (cause) {
      // These synchronous local checks precede manageAgent's Promise/dispatch.
      // Async send failures, peer results and uncertain completion never enter here.
      throw new TerminalDispatchNotSentError(cause);
    }
  });
  private readonly connections = new Map<string, Connection>();
  private readonly computerSourceCleanups = new Set<Promise<void>>();
  private retiringComputerSources = false;
  private readonly nodes = new Map<string, LanAgentNodeStatus>();
  private readonly tasks = new Map<string, LanAgentTask>();
  private readonly isolation: RegistryIsolation = { nodes: [], tasks: [], resultReceipts: [], nodeIds: new Set(), taskIds: new Set(),
    scopes: new Set(), eventIds: new Set(), diagnostics: [] };
  private readonly resultReceipts = new Map<string, LanAgentResultReceipt>();
  private readonly resultEvents = new Map<string, string>();
  private readonly completedIdempotency = new Map<string, string>();
  private readonly taskChanges = new EventEmitter();
  private readonly deliveryEvents = new EventEmitter();

  onDeliveryRecoveryEvent(listener: () => void): () => void {
    this.deliveryEvents.on("change", listener);
    return () => this.deliveryEvents.off("change", listener);
  }

  onInstanceReady(listener: (instanceId: string) => void): () => void {
    this.deliveryEvents.on("instanceReady", listener);
    return () => this.deliveryEvents.off("instanceReady", listener);
  }
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: LAN_AGENT_WEBSOCKET_LIMITS.maxMessageBytes });
  private protocolGuards = new WeakMap<WebSocket, Pick<ApiUpgradeInput, "validateIncoming" | "validateOutgoing" | "signal">>();
  private upgradeInputs = new WeakMap<http.IncomingMessage, ApiUpgradeInput>();
  private upgradeHeadersInstalled = false;
  private readonly statePath: string;
  readonly localInstanceId: string;
  readonly localComputer?: ManagerLocalComputer;
  private readonly computerPresentations = new Map<string, { expires: number; value: Promise<ComputerAgentPresentation | undefined> }>();
  private readonly managementRequests = new Map<string, ManagementRequest>();
  // Correlation only: no payloads, receipts or expired caller authority are retained.
  private readonly lateManagementRequests = new Map<string, LateManagementRequest>();
  private readonly releaseTimeoutCatalog: () => void;
  private detachUpgrade: (() => void) | undefined;

  constructor(private readonly options: {
    statePath: string;
    authenticateNode?: (token: string) => { nodeId: string; incarnation?: string } | null;
    nodeEnabled?: (nodeId: string) => boolean;
    computerFeaturePolicy?: (instanceId:string,feature:ComputerFeature)=>ComputerFeaturePolicy;
    computerSettingsRaw?: (instanceId: string) => unknown;
    computerExecutionSettings?: (instanceId: string) => unknown;
    computerSettingsDefinition?:()=>ComputerSettingsDefinition;
    computerSettings?: (instanceId: string, refresh?: boolean) => Pick<ComputerSettingsRead,"settings"|"revision"> & Partial<ComputerSettingsRead>;
    patchComputerSettings?: (instanceId: string, patch: unknown, expectedRevision: string, restorePaths?:readonly string[]) => ComputerSettingsRead;
    onComputerChanged?: (instanceId: string) => void;
    onComputerSourceCleanupError?: (instanceId:string,error:unknown)=>void;
    executionSource?: (request: http.IncomingMessage, body?: Record<string, unknown>) => Pick<ComputerExecutionContext,"sourceId" | "sourceLabel" | "agentType" | "taskId" | "connectionId">;
    observationLabel?: (request: http.IncomingMessage, agent?: { agentType: string; taskId: string }) => Promise<string | undefined>;
    agentIcon?: (agentType: string) => Promise<string | undefined>;
    listPeerComputers?: () => Promise<{ computers: Record<string, unknown>[]; sourceErrors: Array<{ ownerDeviceId: string; message: string }> }>;
    localComputerVersion?: () => string;
    latestComputerVersion?: () => string;
    currentRelease?: (nodeId: string) => Readonly<{ version: string; releaseDigest: string }> | undefined;
    createLocalComputer?: (instanceId: string, emit: (event: Record<string, unknown>) => void) => ManagerLocalComputer;
  }) {
    this.statePath = path.resolve(options.statePath);
    this.initializeUpgradeHooks();
    const identityPath = path.join(path.dirname(this.statePath), "agent-instance-id.json");
    fs.mkdirSync(path.dirname(identityPath), { recursive: true });
    try {
      fs.writeFileSync(identityPath, JSON.stringify({ instanceId: randomUUID() }), { flag: "wx", mode: 0o600 });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    this.localInstanceId = JSON.parse(fs.readFileSync(identityPath, "utf8")).instanceId;
    if (typeof this.localInstanceId !== "string" || !this.localInstanceId) throw new Error("Invalid local instance identity.");
    const persisted = loadState(this.statePath, this.isolation);
    for (const node of persisted.nodes) this.nodes.set(node.nodeId, { ...node, connected: false });
    for (const task of persisted.tasks) this.tasks.set(task.taskId, task);
    for (const receipt of persisted.resultReceipts ?? []) this.resultReceipts.set(receipt.taskId, receipt);
    for (const task of this.tasks.values()) {
      if (terminalTaskStates.has(task.status) && [task.idempotencyKey, task.targetAgent, task.threadId, task.message].every(value => typeof value === "string" && value.length > 0)
        && !this.resultReceipts.has(task.taskId)) this.resultReceipts.set(task.taskId, receiptForTask(task));
    }
    for (const receipt of this.resultReceipts.values()) {
      this.completedIdempotency.set(idempotencyScope(receipt.nodeId, receipt.idempotencyKey), receipt.taskId);
      if (receipt.eventId) this.resultEvents.set(receipt.eventId, receipt.taskId);
    }
    this.localComputer = options.createLocalComputer?.(this.localInstanceId, event => { if (event.type === "computerEvent") options.onComputerChanged?.(this.localInstanceId); else this.terminals.receive(this.localInstanceId, event); });
    this.releaseTimeoutCatalog = registerTimeoutCatalog([
      { key: "agent.remote.lateManagementResultRetention", defaultMs: 300_000, label: "远端管理迟到回执关联保留", scope: "LAN Agent Manager", effect: "保留最近超时写请求的关联信息；不重发命令。" },
      { key: "agent.remote.connectionProbeInterval", defaultMs: 30_000, label: "远端连接活性检查间隔", scope: "LAN Agent Manager", effect: "通过原 WebSocket ping/pong 判断连接是否仍可达。" },
      { key: "agent.remote.connectionPongTimeout", defaultMs: 15_000, label: "远端连接 pong 等待期限", scope: "LAN Agent Manager", effect: "未响应时结束失效连接，沿原节点重连恢复；业务请求结果仍按未知处理。" }
    ]);
  }

  private initializeUpgradeHooks(): void {
    // Existing native instances predate these fields. Their original sockets stay
    // owned by the native registry until listener/facade migration is verified.
    this.protocolGuards ??= new WeakMap(); this.upgradeInputs ??= new WeakMap();
    if (this.upgradeHeadersInstalled) return;
    this.wss.on("headers", (headers, request) => {
      const input = this.upgradeInputs.get(request);
      if (input) input.prepareHandshake(Object.fromEntries(headers.slice(1).map(line => {
        const separator = line.indexOf(":"); return [line.slice(0, separator), line.slice(separator + 1).trim()];
      })));
    });
    this.upgradeHeadersInstalled = true;
  }

  /** Compatibility adapter for standalone owners/tests; production registers this operation in core. */
  attach(server: http.Server, options: LanAgentConnectionOptions): () => void {
    this.detachUpgrade?.();
    const routes = new ManagerPluginRouteRegistry();
    const registration = routes.registerUpgrades("standalone-lan-agent", [createLanAgentConnectionOperation(this, options)]);
    const listener = (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      try { routes.handleUpgrade(request, new URL(request.url || "/", "http://manager.invalid"), socket, head); }
      catch { socket.destroy(); }
    };
    server.on("upgrade", listener);
    this.detachUpgrade = () => { server.off("upgrade", listener); registration.stopAccepting(); this.detachUpgrade = undefined; };
    return this.detachUpgrade;
  }

  async upgradeConnection(input: ApiUpgradeInput, options: LanAgentConnectionOptions): Promise<void> {
    this.initializeUpgradeHooks();
    input.assertCurrent();
    if (!options.enabled() || (!this.options.authenticateNode && !options.getToken().trim())) {
      input.reject(401, { code: -1, message: "LAN Agent connection is disabled or has no existing credential authority." }); return;
    }
    await new Promise<void>((resolve, reject) => {
      const closed = () => { cleanup(); resolve(); };
      const cleanup = () => { input.socket.off("close", closed); this.upgradeInputs.delete(input.request); };
      input.socket.once("close", closed);
      try {
        input.assertCurrent();
        this.upgradeInputs.set(input.request, input);
        this.wss.handleUpgrade(input.request, input.socket, Buffer.from(input.head), websocket => {
          cleanup();
          let settled!: () => void;
          const complete = new Promise<void>(done => { settled = done; });
          websocket.once("close", () => { this.protocolGuards?.delete(websocket); queueMicrotask(settled); });
          this.protocolGuards.set(websocket, input);
          input.accept({ closed: complete, close: async reason => { closeSocket(websocket, 1001, reason); await complete; } });
          this.bindSocket(websocket, input.request.socket, options.getToken);
          resolve();
        });
      } catch (error) { cleanup(); reject(error); }
    });
  }

  listNodes(): LanAgentNodeStatus[] {
    return [...this.nodes.values()]
      .map(node => ({ ...structuredClone(node), connected: this.connections.get(node.nodeId)?.socket.readyState === WebSocket.OPEN }))
      .sort((left, right) => left.nodeId.localeCompare(right.nodeId));
  }

  storageDiagnostics(): ReadonlyArray<Readonly<{ collection: string; index: number; reason: string }>> {
    return this.isolation.diagnostics.map(item => ({ ...item }));
  }

  getNode(nodeId: string): LanAgentNodeStatus | undefined {
    const node = this.nodes.get(nodeId);
    return node ? structuredClone(node) : undefined;
  }

  listTasks(limit = 100): LanAgentTask[] {
    return [...this.tasks.values()]
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, Math.max(1, Math.min(500, limit)))
      .map(task => ({ ...task }));
  }

  private computerSettingsProjection(instanceId: string): Pick<AgentInstance, "enabled" | "computerSettings" | "computerSettingsIssue"> {
    try { const read=this.getComputerSettings(instanceId),settings=read.settings;
      if(!settings||typeof settings!=="object"||Array.isArray(settings))throw new Error("Computer settings record is malformed.");
      return {enabled:(settings as Record<string,unknown>).enabled===true,computerSettings:settings as Record<string,unknown>,...(read.diagnostics.length?{computerSettingsIssue:"Computer settings: "+read.diagnostics.map(item=>item.message).join("; ")}:{})}; }
    catch { return { computerSettingsIssue: "This computer's settings could not be read; other computers remain available." }; }
  }

  private presenceProjection(nodeId: string): Pick<AgentInstance, 'agentPresence'> {
    const connection = this.connections.get(nodeId);
    const presence = connection?.presence;
    if (!presence || presence.expiresAt <= performance.now() || !this.computerConnectionId(nodeId)) return {};
    return { agentPresence: structuredClone(presence.report) };
  }

  listInstances(localAgents: InstanceAgent[] = [], includeLocalVersion = false): AgentInstance[] {
    let version: string | undefined;
    if (includeLocalVersion) {
      try { version = this.options.localComputerVersion?.(); } catch { /* A missing local version leaves the directory readable. */ }
    }
    return [{ instanceId: this.localInstanceId, local: true, connected: true, agents: localAgents, hostname: hostname(), platform: process.platform, ...this.computerSettingsProjection(this.localInstanceId),
      ...(version ? { version } : {}),
      terminalShells: this.localComputer?.terminalShells, computerCapabilities: this.localComputer?.computerCapabilities, computerSettingsDefinitionVersions: [1] }, ...this.listNodes().map(node => ({
      instanceId: node.nodeId, name: node.name, hostname: node.hostname, local: false, ...this.computerSettingsProjection(node.nodeId), address: node.remoteAddress, connected: node.connected, version: node.version,
      lastSeenAt: node.lastSeenAt,
      agents: (node.agents ?? []).map(agent => ({ ...agent, enabled: agent.enabled })),
      ...this.presenceProjection(node.nodeId),
      terminalShells: node.terminalShells, computerCapabilities: node.computerCapabilities, computerSettingsDefinitionVersions: node.computerSettingsDefinitionVersions, platform: node.platform
    }))];
  }

  getInstanceAgent(instanceId: string, agentId: string): InstanceAgent | undefined {
    const agent = this.nodes.get(instanceId)?.agents?.find(agent => agent.agentId === agentId);
    return agent ? { ...agent } : undefined;
  }

  computerCapabilities(instanceId: string): readonly string[] {
    return instanceId === this.localInstanceId ? this.localComputer?.computerCapabilities ?? [] : this.nodes.get(instanceId)?.computerCapabilities ?? [];
  }

  getComputerSettingsRaw(instanceId: string): unknown {
    return this.options.computerSettingsRaw ? this.options.computerSettingsRaw(instanceId) : this.getComputerSettings(instanceId).settings;
  }

    getComputerSettingsDefinition():ComputerSettingsDefinition {return this.options.computerSettingsDefinition?.()??BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION;}
  getComputerSettings(instanceId:string,refresh=false):ComputerSettingsRead {
    const definition=this.getComputerSettingsDefinition(),value=this.options.computerSettings?.(instanceId,refresh);
    if(value&&value.definitionDigest&&value.schema&&value.defaults&&value.diagnostics)return value as ComputerSettingsRead;
    const settings=value?.settings??definition.materialize(undefined,instanceId===this.localInstanceId||this.options.nodeEnabled?.(instanceId)!==false);
    return {settings,rawSettings:value?.rawSettings??value?.settings,revision:value?.revision??'"default:'+definition.digest+'"',schema:definition.schema,defaults:definition.defaults,definitionDigest:definition.digest,diagnostics:definition.diagnose(settings)};
  }

  computerConnectionId(nodeId: string): string | undefined {
    const connection = this.connections.get(nodeId);
    if (!connection || connection.socket.readyState !== WebSocket.OPEN) return;
    try { return this.connectionAuthorityCurrent(connection) ? connection.connectionId : undefined; } catch { return; }
  }

  private endComputerSource(connection: Connection): void {
    if (this.retiringComputerSources || !connection.nodeId) return;
    const targets = this.listInstances().filter(row => (row.local || row.connected) && row.computerCapabilities?.some(value => ["input","annotation","tracking"].includes(value))
      && !(row.instanceId === connection.nodeId && this.connections.get(row.instanceId) === connection));
    const work = Promise.all(targets.map(async row => {
      try {
        if (row.local && this.localComputer) await this.localComputer.endSource(connection.connectionId);
        else await this.manageAgent(row.instanceId,"computer.source.end",{connectionId:connection.connectionId});
      } catch (error) { this.options.onComputerSourceCleanupError?.(row.instanceId,error); }
    })).then(()=>{});
    this.computerSourceCleanups.add(work);
    void work.then(()=>this.computerSourceCleanups.delete(work),()=>this.computerSourceCleanups.delete(work));
  }

  async stopComputerSourceLifecycle(): Promise<void> {
    this.retiringComputerSources = true;
    await Promise.allSettled(this.computerSourceCleanups);
  }

  computerExecutionSource(request: http.IncomingMessage, body?: Record<string, unknown>): Pick<ComputerExecutionContext, "sourceId" | "sourceLabel" | "agentType" | "taskId" | "connectionId"> {
    return this.options.executionSource?.(request, body) ?? computerAgentSession(request, this.localInstanceId, body) ?? {sourceId:`manager:${this.localInstanceId}`,sourceLabel:"Rabi PC"};
  }

  computerObservationLabel(request: http.IncomingMessage, agent?: { agentType: string; taskId: string }): Promise<string | undefined> | undefined {
    return this.options.observationLabel?.(request, agent);
  }

  computerAgentIcon(agentType: string): Promise<string | undefined> | undefined {
    return this.options.agentIcon?.(agentType);
  }

  computerAgentPresentation(request: http.IncomingMessage, sourceId: string, agent: { agentType: string; taskId: string }) {
    const key = JSON.stringify([sourceId, agent.agentType, agent.taskId]);
    const now = performance.now();
    let entry = this.computerPresentations.get(key);
    if (!entry || entry.expires <= now) {
      if (!entry && this.computerPresentations.size >= 128) this.computerPresentations.delete(this.computerPresentations.keys().next().value!);
      const value = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
        const [title, icon] = await Promise.allSettled([
          this.computerObservationLabel(request, agent),
          this.computerAgentIcon(agent.agentType)
        ]);
        if (title.status !== "fulfilled" || !title.value) return undefined;
        return { label: title.value, agentIcon: icon.status === "fulfilled" ? icon.value : undefined };
      }).catch(() => undefined);
      entry = { expires: now + 3_000, value };
      const original = entry;
      this.computerPresentations.set(key, original);
      void value.then(result => { original.expires = performance.now() + (result ? 20_000 : 2_000); });
    }
    return { sourceLabel: "未知 Agent", agentPresentationId: randomUUID(), agentPresentation: entry.value };
  }

  assertComputerFeature(instanceId: string, feature: ComputerFeature): void {
    if(this.options.computerFeaturePolicy) assertComputerFeaturePolicyEnabled(this.options.computerFeaturePolicy(instanceId,feature),instanceId);
    else assertComputerFeatureEnabled(this.getComputerSettings(instanceId).settings, feature, instanceId);
  }

  endComputerTask(instanceId: string, taskId: string, sourceId: string): Promise<unknown> {
    if (instanceId === this.localInstanceId && this.localComputer) return this.localComputer.endTask(taskId, sourceId);
    return this.manageAgent(instanceId,"computer.task.end",{taskId,sourceId});
  }

  setComputerEnabled(instanceId: string, enabled: boolean, expectedEnabled: boolean): Promise<ComputerSettingsRead & {execution:string;executionIssue?:string}> {
    const current = this.getComputerSettings(instanceId, true);
    if ((current.settings as Record<string,unknown>)?.enabled !== enabled && (current.settings as Record<string,unknown>)?.enabled !== expectedEnabled) throw Object.assign(new Error("Instance enabled setting conflict."),{code:"COMPUTER_SETTINGS_CONFLICT"});
    return this.updateComputerSettings(instanceId,{enabled},current.revision);
  }

  async updateComputerSettings(instanceId: string, patch: unknown, expectedRevision: string, restorePaths:readonly string[]=[]): Promise<ComputerSettingsRead & {execution:string;executionIssue?:string}> {
    if (!this.options.patchComputerSettings) throw new Error("Computer settings owner unavailable.");
    this.getComputerSettings(instanceId);
    const result = this.options.patchComputerSettings(instanceId, patch, expectedRevision, restorePaths);
    if (instanceId === this.localInstanceId) {
      try { await this.localComputer?.settingsChanged(); return { ...result, execution: "applied" }; }
      catch { return { ...result, execution: "unconfirmed", executionIssue: "Settings were saved; the target's current input/annotation cleanup has not been confirmed. Read original status or stop the original resource; do not repeat the settings write." }; }
    }
    if (!this.nodes.get(instanceId)?.connected) return { ...result, execution: "offline" };
    try { await this.manageAgent(instanceId, "computer.settings", { settings: result.settings, instanceId }); return { ...result, execution: "applied" }; }
    catch { return { ...result, execution: "unconfirmed" }; }
  }

  async listComputers(scope: "all" | "local" = "all"): Promise<{ computers: Record<string, unknown>[]; sourceErrors: Array<{ ownerDeviceId: string; message: string }>; latestVersion?: string }> {
    const sourceErrors: Array<{ ownerDeviceId: string; message: string }> = [];
    let latestVersion: string | undefined;
    try { latestVersion = this.options.latestComputerVersion?.(); } catch { /* Unknown publication leaves versions visible without a comparison. */ }
    const release = latestVersion ? { latestVersion } : {};
    const local = this.listInstances([], true).map(instance => ({ ...instance, id: instance.local ? instance.instanceId : `${this.localInstanceId}/${instance.instanceId}`,
      kind: instance.local ? "host" : "node", status: instance.connected ? "online" : "offline", capabilities: instance.computerCapabilities ?? [] }));
    if (scope === "local") return { computers: local, sourceErrors, ...release };
    let peers: Awaited<ReturnType<NonNullable<typeof this.options.listPeerComputers>>> = { computers: [], sourceErrors: [] };
    try { peers = await this.options.listPeerComputers?.() ?? peers; }
    catch { sourceErrors.push({ ownerDeviceId: "peers", message: "Peer computer directory is unavailable; local computers remain readable." }); }
    const byId = new Map(local.map(row => [row.id, row as Record<string, unknown>]));
    const hosts = new Set([this.localInstanceId]);
    for (const row of peers.computers) {
      if (row.kind === "host" && typeof row.instanceId === "string" && row.instanceId) {
        if (hosts.has(row.instanceId)) continue; hosts.add(row.instanceId);
      }
      if (typeof row.id === "string" && !byId.has(row.id)) byId.set(row.id, row);
    }
    return { computers: [...byId.values()], sourceErrors: [...sourceErrors, ...peers.sourceErrors], ...release };
  }

  async stopLocalComputer(): Promise<void> {
    try { await this.localComputer?.stop(); }
    finally { this.terminals.disconnect(this.localInstanceId); }
  }

  setNodeName(nodeId: string, name: unknown, expectedName: string): LanAgentNodeStatus {
    const node = this.requireNode(nodeId);
    if ((node.name ?? "") !== expectedName) throw new LanAgentNodeNameConflictError();
    if (typeof name !== "string" || name.trim().length > 80 || /[\u0000-\u001f\u007f]/u.test(name)) {
      throw new Error("节点名称须为不超过 80 个字符的单行文字。");
    }
    const next = { ...node, name: name.trim() || undefined };
    this.nodes.set(nodeId, next);
    try { this.persist(); }
    catch (error) { this.nodes.set(nodeId, node); throw error; }
    recordDataMutationAudit({
      group: "lan-agent", event: "lan_agent_node_name_changed", owner: "lan-agent-registry",
      action: "set-node-name", target: { type: "lan-agent-node", id: nodeId },
      dataSource: { kind: "file", id: "lan-agent/registry.json" }, outcome: "committed",
      changes: [{ field: "name", from: node.name ?? "", to: next.name ?? "" }]
    });
    return structuredClone(next);
  }

  manageAgent(instanceId: string, operation: string, params: unknown, timeoutMs = getTimeoutMs("agent.remote.management", 15000), assertAuthorized?: () => void, execution?: Partial<ComputerExecutionContext>, onCaptureTransport?: (transport: ComputerCaptureTransport) => void): Promise<unknown> {
    const body = params && typeof params === "object" ? params as Record<string, unknown> : {};
    if (operation === "computer" && !computerActionDefinition(String(body.action))?.receipt && !computerActionDefinition(String(body.action))?.recovery) assertComputerActionEnabled(this.getComputerSettingsRaw(instanceId), String(body.action), instanceId);
    if (operation === "terminal" && !terminalActionDefinition(String(body.action))?.recovery) this.assertComputerFeature(instanceId, "terminal");
    const taskDefinition = instanceAgentActionDefinition(operation,body);
    if (taskDefinition?.newWork) {
      try { this.assertComputerFeature(instanceId, "agentTasks"); }
      catch (error) { return recoverDisabledAgentTask(taskDefinition, body, error, original => this.manageAgent(instanceId, operation, original, timeoutMs, assertAuthorized, execution)); }
    }
    if (instanceId === this.localInstanceId && this.localComputer && (operation === "terminal" || operation === "computer")) {
      onCaptureTransport?.("local");
      return this.localComputer.execute(operation, params as Record<string, unknown>, assertAuthorized, execution);
    }
    let connection: Connection;
    try {
      // Preserve only original computer receipt/cleanup and settings recovery after its user switch is off.
      const recovery = operation === "computer" && (computerActionDefinition(String(body.action))?.recovery === true || computerActionDefinition(String(body.action))?.receipt === true)
        || operation === "terminal" && terminalActionDefinition(String(body.action))?.recovery === true || operation === "computer.settings" || operation === "computer.task.end" || operation === "computer.source.end"
        || instanceAgentActionDefinition(operation,body)?.recovery === true;
      if (!recovery && this.options.nodeEnabled?.(instanceId) === false) throw new Error("Remote computer work is disabled. Change RabiLink → 电脑控制.");
      assertAuthorized?.();
      connection = this.requireConnection(instanceId);
      onCaptureTransport?.(connection.captureTransport);
    }
    catch (cause) {
      throw Object.assign(new Error(cause instanceof Error ? cause.message : String(cause), { cause }), {
        code: "LAN_AGENT_MANAGEMENT_NOT_SENT", deliveryFrameSent: false, instanceId, operation
      });
    }

    if (operation === "computer") {
      const action = String(body.action);
      const capability = action === "windows.list" && body.parent !== undefined ? "backgroundInput" : computerActionDefinition(action)?.capability;
      if (capability && ["windowInspection","backgroundInput","backgroundCapture","windowActivation","gamepad","screenRecording"].includes(capability)
        && !this.nodes.get(instanceId)?.computerCapabilities?.includes(capability)) {
        throw Object.assign(new Error("Update the selected computer's Agent to use " + action + "."), {
          code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", deliveryFrameSent: false, mutationOutcome: "not_started"
        });
      }
    }
    if (operation === "computer" && body.action === "input.perform" && body.captureAfter && typeof body.captureAfter === "object"
      && !this.nodes.get(instanceId)?.computerCapabilities?.includes(COMPUTER_CAPTURE_AFTER_WAIT_CAPABILITY)) {
      throw Object.assign(new Error("Change-aware capture requires captureAfterWait-v1 on the selected computer."), {
        code: "COMPUTER_CAPTURE_AFTER_UNSUPPORTED", field: "captureAfter", deliveryFrameSent: false,
        instanceId, requestId: body.requestId, mutationOutcome: "not_started",
        nextAction: "Update the target Agent, or use captureAfter: true when immediate readback is sufficient."
      });
    }
    if (operation === "computer" && computerRequestUsesImageView(String(body.action), body)
      && !this.nodes.get(instanceId)?.computerCapabilities?.includes(COMPUTER_IMAGE_VIEW_CAPABILITY)) {
      throw Object.assign(new Error("Scaled image coordinates require imageView-v1 on the selected computer."), {
        code: "COMPUTER_IMAGE_VIEW_UNSUPPORTED", field: "source.imageView", deliveryFrameSent: false,
        instanceId, requestId: body.requestId,
        nextAction: "Read GET /api/lan-agent/instances for this computer's current computerCapabilities. "
          + "Query input.status with the original requestId when inspecting earlier input. "
          + "For new coordinate input, capture with maxWidth matching the presented image or update this computer's execution resource."
      });
    }

    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.managementRequests.get(requestId);
        if (!pending) return;
        this.managementRequests.delete(requestId);
        if (changesDeliveryState(pending.operation, pending.readOnly) && this.connections.get(instanceId) === connection) {
          this.pruneLateManagementRequests();
          while (this.lateManagementRequests.size >= lateManagementCapacity) this.lateManagementRequests.delete(this.lateManagementRequests.keys().next().value!);
          this.lateManagementRequests.set(requestId, { connection, operation,
            expiresAt: Date.now() + getTimeoutMs("agent.remote.lateManagementResultRetention", 300_000) });
        }
        reject(Object.assign(new Error("Instance management timed out; query the original operation before retrying a change."), {
          code: "LAN_AGENT_MANAGEMENT_TIMEOUT", requestId, instanceId, operation, ...(!pending.readOnly ? { commitState: "unknown" } : {})
        }));
      }, timeoutMs);
      const action = params && typeof params === "object" ? (params as Record<string, unknown>).action : undefined;
      const readOnly = operation === "terminal" && terminalActionDefinition(String(action))?.readOnly === true || operation === "computer" && isComputerReadOnlyAction(String(action)) || operation === "scan" || instanceAgentActionDefinition(operation,body)?.readOnly === true;
      const pending: ManagementRequest = { connection, resolve, reject, timer, operation, readOnly, assertAuthorized };
      this.managementRequests.set(requestId, pending);
      let passedRequestGuard = false;
      try {
        assertAuthorized?.();
        const sendsSettingsContext = operation === "computer" || operation === "computer.settings";
        const supportsDefinition = sendsSettingsContext && this.nodes.get(instanceId)?.computerSettingsDefinitionVersions?.includes(1) === true;
        const definition = supportsDefinition ? this.options.computerSettingsDefinition?.() ?? BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION : undefined;
        const settingsDefinition = definition && connection.computerSettingsDefinitionDigest !== definition.digest ? { data: definition.data, digest: definition.digest } : undefined;
        if (settingsDefinition) pending.definitionDigest = settingsDefinition.digest;
        const actionDefinition = definition?.actionDefinition(String(body.action)) ?? computerActionDefinition(String(body.action));
        const readWireSettings = () => {
          const raw = supportsDefinition ? this.getComputerSettingsRaw(instanceId) : this.options.computerExecutionSettings?.(instanceId) ?? this.getComputerSettingsRaw(instanceId);
          return raw === undefined ? {} : raw;
        };
        const wireBody = operation === "computer.settings" ? { ...body, settings: readWireSettings() } : body;
        const paramsForWire = sendsSettingsContext ? { ...wireBody, _computerContext: {
          sourceId: execution?.sourceId ?? "manager", sourceLabel: execution?.sourceLabel, agentType: execution?.agentType, agentIcon: execution?.agentIcon,
          agentPresentationId: execution?.agentPresentationId, taskId: execution?.taskId,
          connectionId: execution?.connectionId, instanceId, ...(settingsDefinition ? { settingsDefinition } : {}),
          ...(operation === "computer" && !actionDefinition?.recovery ? {
            settings: readWireSettings()
          } : {})
        } } : params;
        passedRequestGuard = true;
        this.send(connection.socket, { type: "manageAgent", requestId, operation, params: paramsForWire });
        const presentationId = execution?.agentPresentationId;
        if (operation === "computer" && presentationId) {
          void execution?.agentPresentation?.then(presentation => {
            if (!presentation || this.connections.get(instanceId) !== connection) return;
            assertAuthorized?.();
            this.send(connection.socket, { type: "computerAgentPresentation", presentationId, presentation });
          }).catch(() => undefined);
        }
      }
      catch (error) {
        clearTimeout(timer); this.managementRequests.delete(requestId);
        const failure = error && typeof error === "object" ? error : new Error(String(error), { cause: error });
        if (!passedRequestGuard || (failure as { deliveryFrameSent?: unknown }).deliveryFrameSent === false) {
          Object.assign(failure, { code: "LAN_AGENT_MANAGEMENT_NOT_SENT", deliveryFrameSent: false, instanceId, operation });
        }
        reject(failure);
      }
    });
  }

  async waitForTaskAcceptance(taskId: string, timeoutMs = getTimeoutMs("agent.remote.acceptance", 12000)): Promise<LanAgentTask> {
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        const task = this.tasks.get(taskId);
        if (!task) { cleanup(); reject(new Error("Remote Agent task does not exist.")); return; }
        if (["failed", "interrupted"].includes(task.status)) { cleanup(); reject(new Error(task.error || "Remote Agent rejected the message.")); }
        else if (["progress", "completed"].includes(task.status)) { cleanup(); resolve({ ...task }); }
      };
      const cleanup = (): void => { clearTimeout(timer); this.taskChanges.off(taskId, finish); };
      const timer = setTimeout(() => { cleanup(); reject(new Error("Remote Agent has not confirmed acceptance yet. Check the existing task record before retrying.")); }, timeoutMs);
      this.taskChanges.on(taskId, finish);
      finish();
    });
  }

  requestUpdate(nodeId: string, version: string, assertAuthorized?: () => void): LanAgentNodeStatus {
    assertAuthorized?.();
    const connection = this.requireConnection(nodeId);
    const node = this.requireNode(nodeId);
    const targetVersion = version.trim();
    if (!targetVersion || targetVersion.length > 80) throw new Error("Rabi Agent update version is required.");
    const next = { ...node, targetVersion, updateState: "requested" as const, lastUpdateAt: nowIso(), lastUpdateError: undefined };
    this.nodes.set(nodeId, next);
    this.persist();
    assertAuthorized?.();
    this.send(connection.socket, { type: "updateAvailable", version: targetVersion });
    return { ...next, connected: true };
  }

  assignTask(input: { nodeId: string; targetAgent: string; agentId?: string; threadId: string; message: string; cwd?: string; taskId?: string; idempotencyKey?: string }, assertAuthorized?: () => void): LanAgentTask {
    assertAuthorized?.();
    const nodeId = normalizeNodeId(input.nodeId);
    if (this.isolation.nodeIds.has(nodeId) || (input.taskId && this.isolation.taskIds.has(input.taskId.trim()))
      || (input.idempotencyKey && this.isolation.scopes.has(idempotencyScope(nodeId, input.idempotencyKey.trim())))) {
      throw new Error("Original remote assignment evidence is isolated; repair its retained record before retrying this identity.");
    }
    const targetAgent = typeof input.targetAgent === "string" ? input.targetAgent.trim() : "";
    const message = typeof input.message === "string" ? input.message.trim() : "";
    const cwd = typeof input.cwd === "string" && input.cwd.trim() ? input.cwd.trim() : undefined;
    if (!targetAgent || targetAgent.length > 80) throw new Error("Rabi Agent task targetAgent is required.");
    if (typeof input.threadId !== "string" || !input.threadId || input.threadId !== input.threadId.trim()
      || input.threadId.length > 4096 || /[\0\r\n\u2028\u2029]/u.test(input.threadId)) throw new Error("Explicit full threadId is required; query the Agent thread list.");
    if (!message) throw new Error("Rabi Agent task message is required.");
    const idempotencyKey = typeof input.idempotencyKey === "string" && input.idempotencyKey.trim()
      ? input.idempotencyKey.trim()
      : randomUUID();
    const existing = [...this.tasks.values()].find(task => task.nodeId === nodeId && task.idempotencyKey === idempotencyKey);
    if (existing) {
      if (existing.targetAgent !== targetAgent || existing.agentId !== input.agentId || existing.threadId !== input.threadId || existing.message !== message || existing.cwd !== cwd) throw new Error("Remote Agent idempotency key was already used for a different message.");
      return { ...existing };
    }
    const completedTaskId = this.completedIdempotency.get(idempotencyScope(nodeId, idempotencyKey));
    const completed = completedTaskId ? this.resultReceipts.get(completedTaskId) : undefined;
    if (completed) {
      if (completed.assignmentHash !== assignmentHash({ targetAgent, agentId: input.agentId, threadId: input.threadId, message, cwd })) {
        throw new Error("Remote Agent idempotency key was already used for a different message.");
      }
      const restored: LanAgentTask = { taskId: completed.taskId, idempotencyKey, nodeId, targetAgent, agentId: input.agentId, threadId: input.threadId,
        message, cwd, status: completed.status, createdAt: completed.createdAt, updatedAt: completed.updatedAt };
      // Rehydrate proven assignment details for existing acceptance readers; this never dispatches or changes the receipt.
      this.tasks.set(completed.taskId, restored);
      return { ...restored };
    }
    if (input.taskId && (this.tasks.has(input.taskId.trim()) || this.resultReceipts.has(input.taskId.trim()))) throw new Error("Remote task ID already belongs to an original assignment.");
    this.assertComputerFeature(nodeId, "agentTasks");
    if (this.options.nodeEnabled?.(nodeId) === false) throw new Error("Remote instance is disabled.");
    const connection = this.requireConnection(nodeId);
    if (this.requireNode(nodeId).taskTargeting !== "explicit-session-v1") {
      throw new Error("Upgrade the remote connector: explicit-session-v1 task targeting is required. Use manager.lan-agent.nodes.update for this node and verify its reconnect and taskTargeting in manager.lan-agent.nodes.list before resuming the original delivery.");
    }

    if (!this.requireNode(nodeId).agentTypes?.includes(targetAgent)) throw new Error("The selected remote node does not support the requested Agent.");
    const now = nowIso();
    const task: LanAgentTask = {
      taskId: typeof input.taskId === "string" && input.taskId.trim() ? input.taskId.trim() : randomUUID(),
      idempotencyKey,
      nodeId,
      targetAgent,
      agentId: input.agentId,
      threadId: input.threadId,
      message,
      cwd,
      status: "queued",
      createdAt: now,
      updatedAt: now
    };
    if (this.tasks.has(task.taskId) || this.resultReceipts.has(task.taskId)) throw new Error("Remote Agent taskId already belongs to an existing assignment.");
    this.tasks.set(task.taskId, task);
    try { this.persist(); } catch (error) { this.tasks.delete(task.taskId); throw error; }
    assertAuthorized?.();
    this.send(connection.socket, { type: "assignTask", task });
    this.patchTask(task.taskId, { status: "delivered" });
    return { ...(this.tasks.get(task.taskId) ?? task) };
  }

  close(): void {
    this.retiringComputerSources = true;
    for (const pending of this.managementRequests.values()) { clearTimeout(pending.timer); pending.reject(new Error("Manager is stopping.")); }
    this.managementRequests.clear();
    this.lateManagementRequests.clear();
    this.releaseTimeoutCatalog();
    this.detachUpgrade?.();
    for (const connection of this.connections.values()) {
      if (connection.nodeId) this.terminals.disconnect(connection.nodeId);
      clearTimeout(connection.authenticationTimer);
      this.stopConnectionLiveness(connection);
      closeSocket(connection.socket, 1001, "Manager is stopping.");
    }
    for (const socket of this.wss.clients) closeSocket(socket, 1001, "Manager is stopping.");
    this.connections.clear();
    this.persist();
    this.wss.close();
  }

  private bindSocket(socket: WebSocket, transportSocket: http.IncomingMessage["socket"], getToken: () => string): void {
    const remoteAddress = normalizedRemoteAddress(transportSocket.remoteAddress);
    let connection: Connection | undefined;
    const authenticationTimer = setTimeout(() => {
      if (!connection?.authenticated) closeSocket(socket, 1008, "Rabi Agent authentication timed out.");
    }, LAN_AGENT_WEBSOCKET_LIMITS.authenticationMs);
    authenticationTimer.unref?.();
    connection = { connectionId:randomUUID(), socket, captureTransport: nodeCaptureTransport(transportSocket), authenticated: false, authenticationTimer };
    socket.on("message", data => {
      const message = parseMessage(data);
      if (!message) {
        closeSocket(socket, 1003, "Rabi Agent messages must be JSON objects.");
        return;
      }
      try {
        this.protocolGuards?.get(socket)?.validateIncoming(message, Buffer.isBuffer(data) ? data.byteLength
          : Array.isArray(data) ? data.reduce((size, item) => size + item.byteLength, 0) : data.byteLength);
        this.handleMessage(connection!, message, getToken, remoteAddress);
      } catch (error) {
        try { this.send(socket, { type: "error", error: error instanceof Error ? error.message : String(error) }); }
        catch { socket.terminate(); }
      }
    });
    socket.on("close", () => {
      this.endComputerSource(connection!);
      this.stopConnectionLiveness(connection!);
      this.clearLateManagementRequests(connection!);
      for (const [id, pending] of this.managementRequests) {
        if (pending.connection === connection) { clearTimeout(pending.timer); pending.reject(new Error("Instance disconnected during management.")); this.managementRequests.delete(id); }
      }
      clearTimeout(authenticationTimer);
      const nodeId = connection?.nodeId;
      if (nodeId && this.connections.get(nodeId) === connection) {
        this.terminals.disconnect(nodeId);
        this.connections.delete(nodeId);
        const existing = this.nodes.get(nodeId);
        if (existing) {
          this.nodes.set(nodeId, { ...existing, connected: false, lastSeenAt: nowIso() });
          this.persist();
        }
      }
    });
    socket.on("error", () => undefined);
    socket.on("pong", data => {
      if (!connection?.awaitingPong || data.toString() !== connection.awaitingPong) return;
      this.stopConnectionLiveness(connection);
      this.scheduleConnectionProbe(connection);
    });
  }

  private handleMessage(connection: Connection, message: Record<string, unknown>, getToken: () => string, remoteAddress: string | undefined): void {
    const type = typeof message.type === "string" ? message.type : "";
    if (!connection.authenticated) {
      const token = typeof message.token === "string" ? message.token.trim() : "";
      const identity = this.options.authenticateNode?.(token);
      const accepted = this.options.authenticateNode ? Boolean(identity) : webguiTokenMatches(token, getToken().trim());
      if (type !== "authenticate" || !accepted) {
        closeSocket(connection.socket, 1008, "Rabi Agent authentication failed.");
        return;
      }
      connection.authenticated = true;
      connection.credential = token;
      connection.authenticatedNodeId = identity?.nodeId;
      connection.authenticatedNodeIncarnation = identity?.incarnation;
      this.send(connection.socket, { type: "authenticated", managerTime: nowIso() });
      return;
    }
    if (!this.connectionAuthorityCurrent(connection)) {
      closeSocket(connection.socket, 1008, "Node credential was revoked.");
      return;
    }
    if (!connection.nodeId) {
      if (type !== "hello") throw new Error("Rabi Agent must send hello after authentication.");
      const hello = normalizeHello(message.node);
      if (this.isolation.nodeIds.has(hello.nodeId)) throw new Error("Original remote node identity is isolated; repair its retained record before reconnecting this identity.");
      if (this.options.authenticateNode && hello.nodeId !== connection.authenticatedNodeId) {
        closeSocket(connection.socket, 1008, "Node identity does not match its credential.");
        return;
      }
      const previous = this.connections.get(hello.nodeId);
      if (previous && previous.socket !== connection.socket) {
        this.stopConnectionLiveness(previous);
        this.clearLateManagementRequests(previous);
        this.terminals.disconnect(hello.nodeId);
        clearTimeout(previous.authenticationTimer);
        closeSocket(previous.socket, 4000, "A newer connection uses this nodeId.");
      }
      const previousStatus = this.nodes.get(hello.nodeId);
      const status: LanAgentNodeStatus = {
        ...hello,
        hostname: hello.hostname || previousStatus?.hostname,
        name: previousStatus?.name,
        connected: true,
        connectedAt: nowIso(),
        lastSeenAt: nowIso(),
        remoteAddress,
        targetVersion: previousStatus?.targetVersion,
        updateState: previousStatus?.updateState ?? "idle",
        lastUpdateAt: previousStatus?.lastUpdateAt,
        lastUpdateError: previousStatus?.lastUpdateError
      };
      connection.presence = liveAgentPresence(connection, message.node as Record<string, unknown>);
      connection.nodeId = hello.nodeId;
      this.connections.set(hello.nodeId, connection);
      this.nodes.set(hello.nodeId, status);
      clearTimeout(connection.authenticationTimer);
      this.persist();
      let release: Readonly<{ version: string; releaseDigest: string }> | undefined;
      try { release = this.options.currentRelease?.(hello.nodeId); } catch { /* Keep the connection available if release publication is unavailable. */ }
      this.send(connection.socket, { type: "connected", nodeId: hello.nodeId, agentPresenceVersion: 1, managerTime: nowIso(), ...(release ? { release } : {}) });
      this.scheduleConnectionProbe(connection);
      this.deliveryEvents.emit("instanceReady", hello.nodeId);
      this.deliveryEvents.emit("change");
      return;
    }
    const node = this.requireNode(connection.nodeId);
    if (this.connections.get(connection.nodeId) !== connection) throw new Error("Instance connection was replaced.");
    if (type === "computerEvent") { this.options.onComputerChanged?.(connection.nodeId); return; }
    if (type === "terminalEvent") {
      if (message.event && typeof message.event === "object") this.terminals.receive(connection.nodeId, message.event as Record<string, unknown>);
      return;
    }
    this.nodes.set(connection.nodeId, { ...node, connected: true, lastSeenAt: nowIso() });
    // Heartbeats only refresh live presence. The next durable change, disconnect
    // or shutdown captures lastSeenAt without rewriting all tasks on every beat.
    if (type === "heartbeat") return;
    if (type === "deliveryRecovery") {
      if (typeof message.deliveryId !== "string" || !message.deliveryId.trim() || typeof message.generation !== "string" || !message.generation.trim()) {
        throw new Error("Delivery recovery requires the original deliveryId and generation.");
      }
      // This is an authenticated wake-up hint, never an execution or received receipt.
      this.deliveryEvents.emit("change");
      return;
    }
    if (type === "managementResult") {
      const id = typeof message.requestId === "string" ? message.requestId : "";
      const pending = this.managementRequests.get(id);
      if (!pending) {
        this.pruneLateManagementRequests();
        const late = this.lateManagementRequests.get(id);
        if (late?.connection === connection) {
          this.lateManagementRequests.delete(id);
          if (!isNoFrameResult(late.operation, message.result)) this.deliveryEvents.emit("change");
        }
        return;
      }
      if (pending.connection !== connection) return;
      clearTimeout(pending.timer);
      this.managementRequests.delete(id);
      try { pending.assertAuthorized?.(); } catch (error) { pending.reject(error instanceof Error ? error : new Error(String(error))); return; }
      if (pending.definitionDigest && message.computerSettingsDefinitionDigest === pending.definitionDigest) connection.computerSettingsDefinitionDigest = pending.definitionDigest;
      if (message.error) {
        const computerFault = pending.operation === "computer" && typeof message.errorCode === "string" && /^COMPUTER_[A-Z0-9_]{1,96}$/.test(message.errorCode);
        pending.reject(Object.assign(new Error(String(message.error).slice(0,1024)),
          message.errorCode === "AGENT_WORKSPACE_MISMATCH" ? {code:message.errorCode} : computerFault ? {
            code:message.errorCode,
            ...(typeof message.uncertain === "boolean" ? {uncertain:message.uncertain} : {}),
            ...(typeof message.errorField === "string" && message.errorField.length <= 128 ? {field:message.errorField} : {}),
            ...(message.deliveryFrameSent === false ? {deliveryFrameSent:false} : {}),
            ...(["not_started","unknown"].includes(String(message.mutationOutcome)) ? {mutationOutcome:message.mutationOutcome} : {})
          } : {}));
      }
      else pending.resolve(message.result);
      if (!isNoFrameResult(pending.operation, message.result) && changesDeliveryState(pending.operation, pending.readOnly)) this.deliveryEvents.emit("change");
      return;
    }
    if (type === "agentCatalog") {
      connection.presence = undefined;
      if (message.presenceOnly === true) {
        connection.presence = liveAgentPresence(connection, message, true);
        return;
      }
      const agents = normalizeInstanceAgents(message.agents);
      connection.presence = liveAgentPresence(connection, message);
      this.nodes.set(connection.nodeId, { ...this.requireNode(connection.nodeId), agents });
      this.persist();
      this.deliveryEvents.emit("change");
      return;
    }
    const taskId = typeof message.taskId === "string" ? message.taskId.trim() : "";
    if (type === "ackTask") {
      this.patchOwnedTask(connection, taskId, { status: "acknowledged" });
      return;
    }
    if (type === "progress") {
      this.patchOwnedTask(connection, taskId, {
        status: "progress",
        result: typeof message.summary === "string" ? message.summary.slice(0, 12_000) : undefined
      });
      return;
    }
    if (type === "taskResult") {
      try { this.receiveTaskResult(connection, taskId, message); }
      catch (error) { this.nodes.set(connection.nodeId, node); throw error; }
      return;
    }
    if (type === "updateResult") {
      const state: LanAgentUpdateState = message.status === "updated"
        ? "updated"
        : message.status === "updating"
          ? "updating"
          : "failed";
      this.nodes.set(connection.nodeId, {
        ...this.requireNode(connection.nodeId),
        updateState: state,
        lastUpdateAt: nowIso(),
        lastUpdateError: state === "failed" ? (typeof message.error === "string" ? message.error.slice(0, 1_024) : "Rabi Agent update failed.") : undefined
      });
      this.persist();
      return;
    }
    throw new Error(`Unsupported Rabi Agent message type: ${type || "missing"}.`);
  }

  private patchOwnedTask(connection: Connection, taskId: string, patch: Partial<Pick<LanAgentTask, "status" | "result" | "error">>): void {
    const task = this.tasks.get(taskId) ?? this.resultReceipts.get(taskId);
    if (!task) throw new Error(`Rabi Agent task was not found: ${taskId}`);
    if (task.nodeId !== connection.nodeId) throw new Error(`Rabi Agent node ${connection.nodeId ?? "unknown"} does not own task ${taskId}.`);
    if (!terminalTaskStates.has(task.status)) this.patchTask(taskId, patch);
  }

  private receiveTaskResult(connection: Connection, taskId: string, message: Record<string, unknown>): void {
    const task = this.tasks.get(taskId);
    const previousReceipt = this.resultReceipts.get(taskId);
    const owner = task ?? previousReceipt;
    if (!owner) throw new Error(`Rabi Agent task was not found: ${taskId}`);
    if (owner.nodeId !== connection.nodeId) throw new Error(`Rabi Agent node ${connection.nodeId ?? "unknown"} does not own task ${taskId}.`);
    const eventId = message.eventId;
    if (this.isolation.taskIds.has(taskId) || typeof eventId === "string" && this.isolation.eventIds.has(eventId)) {
      throw new Error("Original remote result evidence is isolated; repair its retained record before confirming this event.");
    }
    if (eventId !== undefined && (typeof eventId !== "string" || !eventId || eventId !== eventId.trim()
      || eventId.length > 200 || /[\u0000-\u001f\u007f]/u.test(eventId))) throw new Error("Invalid taskResult eventId.");
    if (eventId !== undefined && !["completed", "failed", "interrupted"].includes(String(message.status))) throw new Error("Invalid taskResult terminal status.");
    const status = message.status === "completed" || message.status === "interrupted" ? message.status : "failed";
    const summary = typeof message.summary === "string" ? message.summary : undefined;
    const error = typeof message.error === "string" ? message.error : undefined;
    const payloadHash = fingerprint({ taskId, status, summary, error });
    const patch: Pick<LanAgentTask, "status" | "result" | "error"> = { status, result: summary?.slice(0, 12_000), error: error?.slice(0, 12_000) };
    if (typeof eventId === "string") {
      const eventTask = this.resultEvents.get(eventId);
      if (eventTask && eventTask !== taskId) throw new Error("taskResult eventId conflicts with its original task or node.");
      if (previousReceipt?.eventId) {
        if (previousReceipt.eventId !== eventId || previousReceipt.payloadHash !== payloadHash) throw new Error("taskResult eventId or payload conflicts with the committed result.");
        this.send(connection.socket, { type: "resultAck", eventId, taskId });
        return;
      }
    }
    if (previousReceipt && previousReceipt.resultHash !== resultHash(patch)) throw new Error("A committed terminal task result cannot be replaced.");
    // Old connectors get their existing single-write behavior, without claiming a durable result ACK.
    if (previousReceipt && eventId === undefined) return;
    const next = previousReceipt ? task : { ...task!, ...patch, updatedAt: nowIso() };
    const receipt = { ...(previousReceipt ?? receiptForTask(next!)), ...(typeof eventId === "string" ? { eventId, payloadHash } : {}) };
    if (next) this.tasks.set(taskId, next);
    this.resultReceipts.set(taskId, receipt);
    this.completedIdempotency.set(idempotencyScope(receipt.nodeId, receipt.idempotencyKey), taskId);
    if (typeof eventId === "string") this.resultEvents.set(eventId, taskId);
    try { this.persist(); }
    catch (failure) {
      if (task) this.tasks.set(taskId, task); else this.tasks.delete(taskId);
      if (previousReceipt) this.resultReceipts.set(taskId, previousReceipt); else {
        this.resultReceipts.delete(taskId); this.completedIdempotency.delete(idempotencyScope(receipt.nodeId, receipt.idempotencyKey));
      }
      if (typeof eventId === "string") this.resultEvents.delete(eventId);
      throw failure;
    }
    if (!previousReceipt) { this.taskChanges.emit(taskId); this.deliveryEvents.emit("change"); }
    // Once persisted, a lost socket ACK is recovered by an identical event on the original node.
    if (typeof eventId === "string") this.send(connection.socket, { type: "resultAck", eventId, taskId });
  }

  private patchTask(taskId: string, patch: Partial<Pick<LanAgentTask, "status" | "result" | "error">>): void {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Rabi Agent task was not found: ${taskId}`);
    if (terminalTaskStates.has(task.status)) return;
    this.tasks.set(taskId, { ...task, ...patch, updatedAt: nowIso() });
    try { this.persist(); } catch (error) { this.tasks.set(taskId, task); throw error; }
    this.taskChanges.emit(taskId);
    this.deliveryEvents.emit("change");
  }

  private requireNode(nodeId: string): LanAgentNodeStatus {
    const node = this.nodes.get(nodeId);
    if (!node) throw new Error(`Rabi Agent node is not known: ${nodeId}`);
    return node;
  }

  private requireConnection(nodeId: string): Connection {
    const connection = this.connections.get(nodeId);
    if (!connection || connection.socket.readyState !== WebSocket.OPEN) {
      throw new Error(`Rabi Agent node is not connected: ${nodeId}`);
    }
    if (!this.connectionAuthorityCurrent(connection)) {
      closeSocket(connection.socket, 1008, "Node credential was revoked.");
      throw new Error("Rabi Agent node credential was revoked.");
    }
    return connection;
  }

  private connectionAuthorityCurrent(connection: Connection): boolean {
    if (!this.options.authenticateNode) return true;
    const identity = this.options.authenticateNode(connection.credential ?? "");
    return identity?.nodeId === connection.authenticatedNodeId
      && (connection.authenticatedNodeIncarnation === undefined || identity?.incarnation === connection.authenticatedNodeIncarnation);
  }

  private send(socket: WebSocket, payload: Record<string, unknown>): void {
    let json: string;
    try {
      if (socket.readyState !== WebSocket.OPEN) throw new Error("Rabi Agent WebSocket is not open.");
      const connectionSignal = this.protocolGuards?.get(socket)?.signal;
      if (connectionSignal?.aborted) {
        closeSocket(socket, 1001, "Connection retiring.");
        throw new Error("LAN Agent connection is retiring; frame was not sent.", { cause: connectionSignal.reason });
      }
      json = JSON.stringify(payload);
      const bytes = Buffer.byteLength(json);
      this.protocolGuards?.get(socket)?.validateOutgoing(payload, bytes);
      if (socket.bufferedAmount + bytes > LAN_AGENT_WEBSOCKET_LIMITS.maxBufferedBytes) {
        socket.terminate(); throw new Error("LAN Agent connection buffered-byte capacity exceeded; inspect original task state before retrying.");
      }
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      throw Object.assign(error, { deliveryFrameSent: false });
    }
    // From this boundary onward the transport may have written bytes; errors remain unknown.
    socket.send(json);
  }

  private pruneLateManagementRequests(): void {
    const now = Date.now();
    for (const [id, request] of this.lateManagementRequests) if (request.expiresAt <= now) this.lateManagementRequests.delete(id);
  }

  private clearLateManagementRequests(connection: Connection): void {
    for (const [id, request] of this.lateManagementRequests) if (request.connection === connection) this.lateManagementRequests.delete(id);
  }

  private stopConnectionLiveness(connection: Connection): void {
    clearTimeout(connection.livenessTimer);
    connection.livenessTimer = undefined; connection.awaitingPong = undefined;
  }

  private scheduleConnectionProbe(connection: Connection): void {
    this.stopConnectionLiveness(connection);
    if (!connection.nodeId || this.connections.get(connection.nodeId) !== connection || connection.socket.readyState !== WebSocket.OPEN) return;
    connection.livenessTimer = setTimeout(() => {
      this.pruneLateManagementRequests();
      if (!connection.nodeId || this.connections.get(connection.nodeId) !== connection || connection.socket.readyState !== WebSocket.OPEN) return;
      const nonce = randomUUID(); connection.awaitingPong = nonce;
      connection.livenessTimer = setTimeout(() => {
        if (connection.awaitingPong === nonce) connection.socket.terminate();
      }, getTimeoutMs("agent.remote.connectionPongTimeout", 15_000));
      connection.livenessTimer.unref?.();
      try { connection.socket.ping(nonce, false, error => { if (error) connection.socket.terminate(); }); }
      catch { connection.socket.terminate(); }
    }, getTimeoutMs("agent.remote.connectionProbeInterval", 30_000));
    connection.livenessTimer.unref?.();
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    const tasks = [...this.tasks.values()];
    const retained = tasks.filter(task => !terminalTaskStates.has(task.status) || !this.resultReceipts.has(task.taskId));
    retained.push(...tasks.filter(task => terminalTaskStates.has(task.status) && this.resultReceipts.has(task.taskId))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).slice(0, completedTaskHistoryLimit));
    const state = { schemaVersion: 2, nodes: [...this.listNodes(), ...this.isolation.nodes], tasks: [...retained, ...this.isolation.tasks],
      resultReceipts: [...this.resultReceipts.values(), ...this.isolation.resultReceipts] };
    try {
      atomicWriteFileSync(this.statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      recordDataMutationAudit({
        level: "error",
        group: "lan-agent",
        event: "lan_agent_registry_write_failed",
        owner: "lan-agent-registry",
        action: "persist-state",
        target: { type: "lan-agent-registry", id: "registry" },
        dataSource: { kind: "file", id: "lan-agent/registry.json" },
        outcome: "failed",
        error
      });
      throw error;
    }
    recordDataMutationAudit({
      group: "lan-agent",
      event: "lan_agent_registry_written",
      owner: "lan-agent-registry",
      action: "persist-state",
      target: { type: "lan-agent-registry", id: "registry" },
      dataSource: { kind: "file", id: "lan-agent/registry.json" },
      outcome: "committed",
      changes: [
        { field: "nodeCount", to: state.nodes.length },
        { field: "taskCount", to: state.tasks.length }
      ]
    });
  }
}
