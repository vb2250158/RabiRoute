import type { AgentAdapterManifest } from "@shared/agentAdapterCapabilities";
import type { AgentInstance, AgentInstanceBinding, InstanceAgent } from "@shared/agentInstance";
import { remoteAgentTargetKey } from "@shared/routeAgentTargets";
import { agentDirectoryFailure, type AgentDirectoryDiagnostic } from "../connectedAgentInstances";
import { peerManagerPath } from "../peerManagerTarget";
import { readAgentEndSetup, type AgentEndSetupRead } from "./agentEndSetup";

export type AgentEnd = InstanceAgent & { bindable: boolean; legacyRouteAgentIds?: readonly string[] };
export type AgentEndMachine = Omit<AgentInstance, "agents"> & {
  agents: AgentEnd[];
  status: "online" | "offline" | "unknown";
  kind: "host" | "node" | "device";
  setup?: AgentEndSetupRead;
};
export type AgentEndDirectory = { instances: AgentEndMachine[]; diagnostics: AgentDirectoryDiagnostic[] };

type ComputerRow = Partial<AgentInstance> & { status?: unknown; kind?: unknown };

export function agentEndProvider(provider: string): string {
  return provider === "codex-desktop" ? "codex" : provider;
}

export function agentEndMachineKey(machine: AgentEndMachine): string {
  return JSON.stringify([machine.ownerDeviceId || "", machine.instanceId]);
}

export function agentEndSelectionKey(machine: AgentEndMachine, agent: InstanceAgent): string {
  return machine.local && machine.kind === "host" && agent.provider !== "deviceAgent" ? `local:${agentEndProvider(agent.provider)}`
    : remoteAgentTargetKey({ instanceId: machine.instanceId, agentId: agent.agentId, ownerDeviceId: machine.ownerDeviceId });
}

/** Resolve saved Route projections only against aliases advertised by the same host. Never rewrite a saved binding. */
export function agentEndForBinding(machine: AgentEndMachine, binding: AgentInstanceBinding, provider: string): AgentEnd | undefined {
  if (machine.instanceId !== binding.instanceId || machine.ownerDeviceId !== binding.ownerDeviceId) return;
  return machine.agents.find(agent => agentEndProvider(agent.provider) === agentEndProvider(provider)
    && (agent.agentId === binding.agentId || (machine.kind === "host" && agent.legacyRouteAgentIds?.includes(binding.agentId))));
}

function machineFrom(row: ComputerRow | null | undefined): AgentEndMachine | undefined {
  if (!row || !(row.instanceId || row.ownerDeviceId)) return;
  const agents = Array.isArray(row.agents) ? row.agents.filter(agent => agent && typeof agent.agentId === "string" && agent.agentId && typeof agent.provider === "string" && agent.provider) : [];
  const status = row.status === "online" || row.status === "offline" || row.status === "unknown" ? row.status
    : row.connected === true ? "online" : row.connected === false ? "offline" : "unknown";
  if (row.local === true && row.ownerDeviceId) return;
  return { ...row, instanceId: row.instanceId || "", local: row.local === true, connected: status === "online" && row.connected === true,
    kind: row.kind === "device" ? "device" : row.kind === "host" || row.local === true ? "host" : "node",
    status,
    agents: agents.map(agent => ({ ...agent, bindable: status === "online" && !!row.instanceId && agent.enabled !== false })) };
}

/** Host instance rows are role-route projections, not separately configured Agent ends. */
function hostAgents(reported: readonly InstanceAgent[], adapters: readonly AgentAdapterManifest[], local: boolean, setup: AgentEndSetupRead): AgentEnd[] {
  if (setup.status !== "ready") return [];
  const known = new Map<string, AgentEnd>();
  for (const adapter of adapters) {
    const provider = adapter?.type;
    if (typeof provider !== "string" || !provider || provider === "deviceAgent" || !setup.installed.has(provider)) continue;
    const legacyRouteAgentIds = reported.filter(agent => agentEndProvider(agent.provider) === provider && agent.routeId
      && agent.agentId === `${agent.routeId}:${provider}`).map(agent => agent.agentId);
    known.set(provider, { agentId: `local:${provider}`, name: adapter.label || provider, provider, enabled: true,
      bindable: local || adapter.capabilities?.managedTasks?.agentThreads === true, ...(legacyRouteAgentIds.length ? { legacyRouteAgentIds } : {}) });
  }
  return [...known.values()];
}

export async function readAgentEndDirectory(request: typeof fetch, headers: Record<string, string>, signal?: AbortSignal,
  onProgress?: (directory: AgentEndDirectory) => void, onPreview?: (rows: AgentEndMachine[]) => void): Promise<AgentEndDirectory> {
  async function read(path: string) {
    const timeout = AbortSignal.timeout(8_000);
    const response = await request(path, { cache: "no-store", headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    const body = await response.json();
    if (!response.ok || body.code !== 0) throw new Error(body.message || `Agent 目录读取失败（HTTP ${response.status}）`);
    return body;
  }
  function catalog(deviceId = "") {
    return read(peerManagerPath(deviceId, "/api/agent-adapters/catalog")).then(body => {
      if (!Array.isArray(body.data?.adapters)) throw new Error("Agent 能力目录未返回列表。");
      return body.data.adapters as AgentAdapterManifest[];
    });
  }
  const computersRequest = Promise.allSettled([read("/api/computers").then(body => {
    if (!Array.isArray(body.data?.computers)) throw new Error("电脑目录未返回列表。");
    return body.data as {computers: ComputerRow[]; sourceErrors?: {ownerDeviceId: string; message: string}[]};
  })]);
  const localCatalog = catalog();
  const readHost = async (owner: string) => {
    const [manifests, setup] = await Promise.all([owner ? catalog(owner) : localCatalog, readAgentEndSetup(request, owner, headers, signal ?? new AbortController().signal)]);
    return { manifests, setup };
  };
  // The device-agent catalog projects stored sessions, not per-device client installation.
  const localInstances = read("/api/lan-agent/instances").then(body => {
      if (!Array.isArray(body.instances)) throw new Error("电脑 Agent 目录未返回列表。");
      return body.instances as ComputerRow[];
    });
  if (onPreview) {
    void Promise.all([localInstances, localCatalog, readAgentEndSetup(request, "", headers,
      signal ?? new AbortController().signal, true)]).then(([rows, manifests, setup]) => {
      if (signal?.aborted) return;
      const preview: AgentEndMachine[] = [];
      for (const raw of rows) {
        const machine = machineFrom(raw);
        if (!machine?.local || machine.kind !== "host" || machine.ownerDeviceId) continue;
        const agents = hostAgents([], manifests, true, setup);
        if (agents.length) preview.push({ ...machine, agents, setup });
      }
      onPreview(preview);
    }).catch(() => { if (!signal?.aborted) onPreview([]); });
  }
  const [local, adapters] = await Promise.allSettled([localInstances, readHost("")]);
  const diagnostics: AgentDirectoryDiagnostic[] = [];
  if (local.status === "rejected") diagnostics.push(agentDirectoryFailure("local-instances", local.reason));
  if (adapters.status === "rejected") diagnostics.push(agentDirectoryFailure("local-instances", adapters.reason));
  const machines = new Map<string, AgentEndMachine>();
  const put = (row: ComputerRow, preferExistingAgents = false) => {
    const machine = machineFrom(row);
    if (!machine) return;
    const key = agentEndMachineKey(machine), previous = machines.get(key);
    // A node report binds one snapshot of identities to its own evidence. Never mix reports.
    machines.set(key, preferExistingAgents && previous?.kind === 'host' && machine.kind === 'host'
      ? { ...machine, agents: previous.agents.map(agent => ({ ...agent, bindable: agent.bindable && machine.status !== "unknown" })) }
      : machine);
  };
  if (local.status === "fulfilled") for (const row of local.value) put(row);
  const withHostAgents = (machine: AgentEndMachine, host?: Awaited<ReturnType<typeof readHost>>): AgentEndMachine => {
    if (machine.status !== "online" || !machine.instanceId) return { ...machine, agents: [] };
    const setup = host?.setup ?? { status: "failed" as const };
    return { ...machine, setup, agents: hostAgents(machine.agents, host?.manifests ?? [], machine.local, setup) };
  };
  const snapshot = (source: Map<string, AgentEndMachine>): AgentEndDirectory => {
    const order = new Map([...machines.keys()].map((key, index) => [key, index]));
    return { instances: [...source.values()].sort((a, b) => Number(b.local) - Number(a.local)
      || (order.get(agentEndMachineKey(a)) ?? order.size) - (order.get(agentEndMachineKey(b)) ?? order.size)), diagnostics: [...diagnostics] };
  };
  const publish = (source: Map<string, AgentEndMachine>) => {
    if (!signal?.aborted && source.size) onProgress?.(snapshot(source));
  };
  // Never publish raw Route or node configuration as installation evidence.
  const verified = new Map<string, AgentEndMachine>();
  const localHost = adapters.status === "fulfilled" ? adapters.value : undefined;
  const reconcile = () => {
    verified.clear();
    for (const [key, machine] of machines) {
      if (machine.kind === "host" && machine.local && !machine.ownerDeviceId) verified.set(key, withHostAgents(machine, localHost));
      else if (machine.kind === 'node' && machine.connected && machine.instanceId && machine.enabled !== false
        && machine.agentPresence?.version === 1 && Array.isArray(machine.agentPresence.verified)) {
        const proof = new Map(machine.agentPresence.verified.filter(row => row && typeof row.agentId === 'string')
          .map(row => [row.agentId, row.provider]));
        verified.set(key, { ...machine, agents: machine.agents.filter(agent => agent.enabled === true && !agent.routeId
          && proof.get(agent.agentId) === agent.provider) });
      } else if (machine.kind !== "host" || machine.status !== "online" || !machine.ownerDeviceId || !machine.instanceId) {
        verified.set(key, { ...machine, agents: [], setup: { status: "unavailable" } });
      }
    }
    publish(verified);
  };
  signal?.throwIfAborted();
  if (onProgress) reconcile();
  const [computers] = await computersRequest;
  signal?.throwIfAborted();
  if (computers.status === "rejected") diagnostics.unshift(agentDirectoryFailure("peer-directory", computers.reason));
  else {
    for (const row of computers.value.computers) put(row, true);
    for (const issue of computers.value.sourceErrors ?? []) diagnostics.push({ source: "peer-directory", message: issue.message, ownerDeviceId: issue.ownerDeviceId });
  }
  reconcile();
  const pending = [...machines].filter(([key]) => !verified.has(key));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
    while (next < pending.length) {
      signal?.throwIfAborted();
      const [key, machine] = pending[next++];
      let host: Awaited<ReturnType<typeof readHost>> | undefined;
      try { host = await readHost(machine.ownerDeviceId!); }
      catch (error) {
        signal?.throwIfAborted();
        diagnostics.push(agentDirectoryFailure("peer-adapters", error, machine.ownerDeviceId));
      }
      signal?.throwIfAborted();
      verified.set(key, withHostAgents(machine, host));
      publish(verified);
    }
  }));
  return snapshot(verified);
}
