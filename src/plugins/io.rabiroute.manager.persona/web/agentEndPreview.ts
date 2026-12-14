import { agentEndMachineKey, type AgentEndMachine } from "../../../../ribiwebgui/src/agentAdapters/agentEndDirectory";
import { agentSetupKinds, type AgentEndSetupStatus } from "../../../../ribiwebgui/src/agentAdapters/agentEndSetup";

import type { SkillStatus } from "./agentEndActions";

export type DisplayMachine = AgentEndMachine & { preview?: boolean; skillPreview?: Record<string, SkillStatus> };

export function localPreview(rows: DisplayMachine[]) {
  return rows.find(row => row.local && !row.ownerDeviceId && row.kind === "host" && row.setup?.status === "ready");
}

// Only keep display fields. No connection details, route projections, workspace or write flags.
export function previewRows(rows: DisplayMachine[]): DisplayMachine[] {
  return rows.map(({ instanceId, ownerDeviceId, name, hostname, local, status, kind, agents, setup, skillPreview }) => ({
    instanceId, ownerDeviceId, name, hostname, local, status, kind, connected: false, preview: true,
    ...(local && !ownerDeviceId && kind === "host" && skillPreview ? {
      skillPreview: Object.fromEntries(agents.flatMap(({ provider }) => {
        const state = skillPreview[provider];
        return state === "ready" || state === "missing" || state === "stale" ? [[provider, state]] : [];
      }))
    } : {}),
    agents: agents.map(({ provider, name, agentId }) => ({ provider, name, agentId, enabled: false, bindable: false })),
    setup: setup?.status !== "ready" ? setup : {
      status: "ready", hasPresence: true, installed: new Set<string>(),
      agents: new Map(agents.map(({ provider }) => {
        const data: AgentEndSetupStatus = {};
        for (const key of agentSetupKinds) {
          const item = setup.agents.get(provider)?.[key];
          if (item) data[key] = { state: item.state, reason: item.reason };
        }
        return [provider, data] as const;
      }))
    }
  }));
}

export function mergeDirectory(previous: DisplayMachine[], incoming: AgentEndMachine[], partial: boolean) {
  const old = new Map(previous.map(row => [agentEndMachineKey(row), row]));
  const result: DisplayMachine[] = incoming.map(row => {
    const key = agentEndMachineKey(row);
    const last = old.get(key);
    old.delete(key);
    if (row.kind === "host" && row.status === "online" && last?.agents.length && row.local === last.local
      && ["failed", "timeout"].includes(row.setup?.status ?? "")) return { ...last, preview: true };
    return row;
  });
  if (partial) result.push(...old.values());
  return result.sort((a,b) => Number(b.local) - Number(a.local));
}

const key = "rabi.agent-ends.v1";
export function saveDirectory(rows: DisplayMachine[], skills?: ReadonlyMap<string, SkillStatus>) {
  try {
    if (!rows.length) { localStorage.removeItem(key); return; }
    const host = localPreview(rows);
    const snapshot = skills && host ? rows.map(row => row === host ? { ...row, skillPreview: Object.fromEntries(skills) } : row) : rows;
    localStorage.setItem(key, JSON.stringify(previewRows(snapshot), (_, value) =>
      value instanceof Map ? [...value] : value instanceof Set ? undefined : value));
  } catch { /* Storage disabled or full. The Manager still owns its independent file. */ }
}

export function loadDirectory(): DisplayMachine[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(rows)) return [];
    for (const row of rows) {
      if (typeof row.instanceId !== "string" || !["host", "node", "device"].includes(row.kind)
        || !["online", "offline", "unknown"].includes(row.status) || !Array.isArray(row.agents)
        || row.agents.some((a: Record<string, unknown>) => typeof a.provider !== "string" || typeof a.agentId !== "string" || typeof a.name !== "string")) return [];
      if (row.setup?.status === "ready") row.setup.agents = new Map(row.setup.agents);
    }
    return previewRows(rows);
  } catch { return []; }
}
