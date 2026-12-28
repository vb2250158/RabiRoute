import { deviceSystem, deviceSystemName } from "./deviceSystem";
import { deviceMatches } from "./deviceWorkspace";
import { DEFAULT_COMPUTER_SETTINGS } from "@shared/agentInteractiveProtocol";

export function cloneComputerValue<T>(value:T):T { return value === undefined ? value : JSON.parse(JSON.stringify(value)) as T; }
/** View-only helpers: identities, settings, capabilities and work remain Manager-owned. */
export type ComputerWorkEntry = {
  kind: "observation" | "terminal" | "command" | "upload" | "download";
  label: string; percent?: number; uploadId?: string;
};
export type ComputerTarget = {
  work?: ComputerWorkEntry[];
  id: string; instanceId: string; ownerDeviceId?: string; name: string; address?: string;
  kind: "host" | "node"; local: boolean; status: "online" | "offline" | "unknown";
  lastSeenAt?: string; version?: string;
  enabled?:boolean; computerSettings?:Record<string,unknown>; platform?: string; ownerName?: string; tags?: string[]; capabilities?: string[]; terminalShells?: string[]; issue?: string;
};
export type RegisteredComputerHost = {
  id: string; name: string; lastSeenAt?: string; labels?: { alias: string; tags?: string[] };
  isLocal?: boolean; online?: boolean; platform?: string;
};
export function computerTargetKey(target: Pick<ComputerTarget, "ownerDeviceId" | "instanceId">): string {
  return JSON.stringify([target.ownerDeviceId || "", target.instanceId]);
}
export function stableComputerRows(previous: readonly ComputerTarget[], next: readonly ComputerTarget[]): ComputerTarget[] {
  const fresh = new Map(next.map(target => [target.id, target]));
  const result = previous.flatMap(target => { const value = fresh.get(target.id); fresh.delete(target.id); return value ? [value] : []; });
  return [...result, ...fresh.values()];
}
export function withRegisteredComputerHosts(rows: readonly ComputerTarget[], hosts: readonly RegisteredComputerHost[],
  queriedHosts?: ReadonlyMap<string, ComputerTarget>): ComputerTarget[] {
  const registered = new Map(hosts.filter(host => !host.isLocal).map(host => [host.id, host]));
  const localHost = hosts.find(host => host.isLocal);
  const merged = rows.map(row => {
    if (row.kind === "host" && row.local && localHost?.labels) {
      return { ...row, name: localHost.labels.alias || row.name, ownerName: localHost.name, tags: localHost.labels.tags };
    }
    if (row.kind !== "host" || !row.ownerDeviceId) return row;
    const host = registered.get(row.ownerDeviceId);
    if (!host) return row;
    registered.delete(host.id);
    const current = row.status === "unknown" && !row.instanceId ? queriedHosts?.get(host.id) ?? row : row;
    return { ...current, name: host.labels?.alias || current.name, ownerName: host.name, tags: host.labels?.tags,
      lastSeenAt: current.lastSeenAt ?? host.lastSeenAt };
  });
  for (const host of registered.values()) {
    const current = queriedHosts?.get(host.id);
    merged.push({ ...current, id: `peer:${host.id}`, ownerDeviceId: host.id, instanceId: current?.instanceId ?? "",
      name: host.labels?.alias || current?.name || host.name, ownerName: host.name, tags: host.labels?.tags, kind: "host", local: false,
      status: current?.status ?? (host.online === false ? "offline" : "unknown"), lastSeenAt: current?.lastSeenAt ?? host.lastSeenAt,
      platform: current?.platform ?? host.platform });
  }
  return merged;
}
export function filterComputers(rows: readonly ComputerTarget[], query: string, kind: string, status: string): ComputerTarget[] {
  const text = query.trim().toLocaleLowerCase();
  return rows.filter(row => (kind === "all" || row.kind === kind) && (status === "all" || row.status === status)
    && (!text || deviceMatches(text, [row.name, row.ownerName, row.platform, deviceSystem(row),
      deviceSystemName(row), ...(row.tags ?? [])])));
}
const deviceNameOrder = new Intl.Collator("zh-Hans-CN", { numeric: true, sensitivity: "base" });
const deviceStatusOrder = { online: 0, offline: 1, unknown: 2 };

export function orderDeviceCards<T extends { key: string; name: string; status: ComputerTarget["status"]; lastSeenAt?: string }>(rows: readonly T[]): T[] {
  return rows.map(row => {
    const seen = row.status === "offline" ? Date.parse(row.lastSeenAt ?? "") : NaN;
    return { row, seen: Number.isFinite(seen) ? seen : -Infinity };
  }).sort(({ row: a, seen: aSeen }, { row: b, seen: bSeen }) =>
    deviceStatusOrder[a.status] - deviceStatusOrder[b.status] ||
    (aSeen === bSeen ? 0 : bSeen - aSeen) ||
    deviceNameOrder.compare(a.name, b.name) || a.key.localeCompare(b.key)
  ).map(({ row }) => row);
}
export function computerDeepLink(query: Record<string, unknown>, rows: readonly ComputerTarget[]): string | undefined {
  const instanceId = typeof query.instanceId === "string" ? query.instanceId : undefined;
  const ownerDeviceId = typeof query.deviceId === "string" ? query.deviceId : undefined;
  if (instanceId) return rows.find(row => row.instanceId === instanceId && (row.ownerDeviceId || "") === (ownerDeviceId || ""))?.id;
  if (ownerDeviceId === undefined) return undefined;
  return rows.find(row => row.kind === "host" && (ownerDeviceId ? row.ownerDeviceId === ownerDeviceId : row.local))?.id;
}
export type ComputerFieldSchema = { type?: string | string[]; title?: string; description?: string; default?: unknown; enum?: unknown[];
  minimum?: number; maximum?: number; unit?: string; properties?: Record<string, ComputerFieldSchema>; items?: ComputerFieldSchema; required?: string[]; anyOf?: ComputerFieldSchema[]; oneOf?: ComputerFieldSchema[] };
export function schemaDefault(schema: ComputerFieldSchema): unknown {
  if (schema.default !== undefined) return cloneComputerValue(schema.default);
  if (schema.type === "object" || schema.properties) { const entries = Object.entries(schema.properties || {}).map(([key, field]) => [key, schemaDefault(field)]).filter(([,value]) => value !== undefined); return entries.length ? Object.fromEntries(entries) : undefined; }
  return undefined;
}
export function readField(value: Record<string, unknown>, path: readonly string[]): unknown {
  return path.reduce<unknown>((current, key) => current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined, value);
}
export function computerRecordingQuality(value: unknown = DEFAULT_COMPUTER_SETTINGS.recording) {
  const recording = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const defaults = DEFAULT_COMPUTER_SETTINGS.recording as { maxWidth: number; fps: number };
  const { maxWidth, fps } = recording;
  return {
    maxWidth: typeof maxWidth === "number" && maxWidth >= 320 && maxWidth <= 3840 ? maxWidth : defaults.maxWidth,
    fps: typeof fps === "number" && fps >= 1 && fps <= 60 ? fps : defaults.fps
  };
}
export function writeField(value: Record<string, unknown>, path: readonly string[], next: unknown): Record<string, unknown> {
  const copy = cloneComputerValue(value); let cursor = copy;
  for (const key of path.slice(0, -1)) { cursor[key] = { ...(cursor[key] as Record<string, unknown> || {}) }; cursor = cursor[key] as Record<string, unknown>; }
  cursor[path[path.length - 1]!] = next; return copy;
}
