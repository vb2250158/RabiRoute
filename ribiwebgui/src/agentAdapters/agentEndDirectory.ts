import type { AgentAdapterManifest } from "@shared/agentAdapterCapabilities";
import type { AgentInstance, AgentInstanceBinding, InstanceAgent } from "@shared/agentInstance";
import { remoteAgentTargetKey } from "@shared/routeAgentTargets";
import { agentDirectoryFailure, type AgentDirectoryDiagnostic } from "../connectedAgentInstances";
import { deviceAgentInstanceFromCatalog } from "../deviceAgentCatalog";
import { peerManagerPath } from "../peerManagerTarget";

export type AgentEnd = InstanceAgent & { bindable: boolean; legacyRouteAgentIds?: readonly string[] };
export type AgentEndMachine = Omit<AgentInstance, "agents"> & {
  agents: AgentEnd[];
  status: "online" | "offline" | "unknown";
  kind: "host" | "node" | "device";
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
  return { ...row, instanceId: row.instanceId || "", local: row.local === true, connected: status === "online" && row.connected === true,
    kind: row.kind === "device" ? "device" : row.kind === "host" || row.local === true ? "host" : "node",
    status,
    agents: agents.map(agent => ({ ...agent, bindable: status !== "unknown" && !!row.instanceId && agent.enabled !== false })) };
}

/** Host instance rows are role-route projections, not separately configured Agent ends. */
function hostAgents(reported: readonly InstanceAgent[], adapters: readonly AgentAdapterManifest[], local: boolean): AgentEnd[] {
  const known = new Map<string, AgentEnd>();
  for (const agent of reported) {
    const provider = agentEndProvider(agent.provider);
    const existing = known.get(provider) ?? { agentId: `local:${provider}`, name: provider, provider, enabled: true, bindable: false };
    if (agent.routeId && agent.agentId === `${agent.routeId}:${provider}`) {
      existing.legacyRouteAgentIds = [...(existing.legacyRouteAgentIds ?? []), agent.agentId];
    }
    known.set(provider, existing);
  }
  for (const adapter of adapters) {
    if (!adapter?.type || adapter.type === "deviceAgent") continue;
    const legacyRouteAgentIds = known.get(adapter.type)?.legacyRouteAgentIds;
    known.set(adapter.type, { agentId: `local:${adapter.type}`, name: adapter.label || adapter.type, provider: adapter.type, enabled: true,
      bindable: local || adapter.capabilities?.managedTasks?.agentThreads === true, ...(legacyRouteAgentIds?.length ? { legacyRouteAgentIds } : {}) });
  }
  return [...known.values()];
}

export async function readAgentEndDirectory(request: typeof fetch, headers: Record<string, string>, signal?: AbortSignal,
  onLocal?: (directory: AgentEndDirectory) => void): Promise<AgentEndDirectory> {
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
  const [local, devices, adapters] = await Promise.allSettled([
    read("/api/lan-agent/instances").then(body => {
      if (!Array.isArray(body.instances)) throw new Error("电脑 Agent 目录未返回列表。");
      return body.instances as ComputerRow[];
    }),
    read("/api/device-agents").then(body => deviceAgentInstanceFromCatalog(body.data)),
    catalog()
  ]);
  const diagnostics: AgentDirectoryDiagnostic[] = [];
  if (local.status === "rejected") diagnostics.push(agentDirectoryFailure("local-instances", local.reason));
  if (devices.status === "rejected") diagnostics.push(agentDirectoryFailure("device-agents", devices.reason));
  if (adapters.status === "rejected") diagnostics.push(agentDirectoryFailure("local-instances", adapters.reason));
  const machines = new Map<string, AgentEndMachine>();
  const put = (row: ComputerRow, preferExistingAgents = false) => {
    const machine = machineFrom(row);
    if (!machine) return;
    const key = agentEndMachineKey(machine), previous = machines.get(key);
    machines.set(key, preferExistingAgents && previous
      ? { ...machine, agents: previous.agents.map(agent => ({ ...agent, bindable: agent.bindable && machine.status !== "unknown" })) }
      : machine);
  };
  if (local.status === "fulfilled") for (const row of local.value) put(row);
  // A device catalog may report the same computer as the local host; add its real device Agents there.
  function addDeviceAgents(target: Map<string, AgentEndMachine>) {
    if (devices.status !== "fulfilled" || !devices.value) return;
    const device = machineFrom({ ...devices.value, kind: "device" });
    if (!device) return;
    const key = agentEndMachineKey(device), previous = target.get(key);
    target.set(key, previous ? { ...previous, agents: [...previous.agents, ...device.agents] } : device);
  }
  const withHostAgents = (machine: AgentEndMachine, manifests: readonly AgentAdapterManifest[]): AgentEndMachine => ({ ...machine, agents: [
    ...hostAgents(machine.agents.filter(agent => agent.provider !== "deviceAgent"), manifests, machine.local),
    ...machine.agents.filter(agent => agent.provider === "deviceAgent")
  ] });
  const snapshot = (source = machines): AgentEndDirectory => ({
    instances: [...source.values()].sort((a, b) => Number(b.local) - Number(a.local)), diagnostics: [...diagnostics]
  });
  if (!signal?.aborted && onLocal) {
    const early = new Map(machines);
    addDeviceAgents(early);
    if (early.size) {
      const available = snapshot(early);
      onLocal({ ...available, instances: available.instances.map(machine => machine.local && machine.kind === "host"
        ? withHostAgents(machine, adapters.status === "fulfilled" ? adapters.value : []) : machine) });
    }
  }
  const [computers] = await computersRequest;
  if (computers.status === "rejected") diagnostics.unshift(agentDirectoryFailure("peer-directory", computers.reason));
  else {
    for (const row of computers.value.computers) put(row, true);
    for (const issue of computers.value.sourceErrors ?? []) diagnostics.push({ source: "peer-directory", message: issue.message, ownerDeviceId: issue.ownerDeviceId });
  }
  addDeviceAgents(machines);
  if (!signal?.aborted) {
    const hosts = [...machines.entries()].filter(([, machine]) => machine.kind === "host");
    // Bound fan-out independently of a slow or unavailable peer.
    let nextHost = 0;
    await Promise.all(Array.from({ length: Math.min(4, hosts.length) }, async () => {
      while (nextHost < hosts.length && !signal?.aborted) {
        const [key, machine] = hosts[nextHost++];
        let manifests: readonly AgentAdapterManifest[] = [];
        if (machine.local && adapters.status === "fulfilled") manifests = adapters.value;
        else if (machine.ownerDeviceId && machine.status === "online" && machine.instanceId) {
          try { manifests = await catalog(machine.ownerDeviceId); }
          catch (error) { if (!signal?.aborted) diagnostics.push(agentDirectoryFailure("peer-adapters", error, machine.ownerDeviceId)); }
        }
        machines.set(key, withHostAgents(machine, manifests));
      }
    }));
  }
  return { instances: [...machines.values()].sort((a, b) => Number(b.local) - Number(a.local)), diagnostics };
}
