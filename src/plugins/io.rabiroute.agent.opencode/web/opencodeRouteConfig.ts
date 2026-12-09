import type { AgentScanResult, AgentScanSession, GatewayDefinition } from "../../../../ribiwebgui/src/types";

/**
 * opencode Route fields live in this package's own Route projection. They are
 * plain top-level Route keys, exactly like the other CLI adapters.
 */
export type OpencodeRouteFields = {
  opencodeThreadId?: string;
  opencodeThreadName?: string;
  opencodeCwd?: string;
  opencodeCliBin?: string;
  opencodeModel?: string;
};

export type OpencodeRoute = GatewayDefinition & OpencodeRouteFields;

export function opencodeRoute(gateway: GatewayDefinition | undefined): OpencodeRoute | undefined {
  return gateway as OpencodeRoute | undefined;
}

export type OpencodeScanQueryOptions = { offset?: number; limit?: number; query?: string };

export const opencodeSessionPageLimit = 100;

export function opencodeScanParameters(route: OpencodeRoute | undefined, options: OpencodeScanQueryOptions = {}): URLSearchParams {
  const params = new URLSearchParams();
  if (options.offset != null) params.set("opencodeOffset", String(options.offset));
  if (options.limit != null) params.set("opencodeLimit", String(options.limit));
  if (options.query?.trim()) params.set("opencodeQuery", options.query.trim());
  if (route?.opencodeCliBin?.trim()) params.set("opencodeCliBin", route.opencodeCliBin.trim());
  return params;
}

export function normalizeClientPath(value?: string): string {
  return (value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function sameClientPath(left?: string, right?: string): boolean {
  const a = normalizeClientPath(left);
  const b = normalizeClientPath(right);
  return Boolean(a && b && a === b);
}

export function opencodeSessions(scan: AgentScanResult | undefined): AgentScanSession[] {
  return scan?.sessions ?? [];
}

/** A project filter never hides a session whose owner directory is unknown. */
export function sessionsForProject(sessions: readonly AgentScanSession[], projectPath: string | undefined): AgentScanSession[] {
  if (!projectPath?.trim()) return [...sessions];
  return sessions.filter(session => !session.projectPath || sameClientPath(session.projectPath, projectPath));
}

export type OpencodeSessionItem = { title: string; value: string; subtitle?: string };

export function opencodeSessionItems(sessions: readonly AgentScanSession[]): OpencodeSessionItem[] {
  return sessions.filter(session => Boolean(session.id)).map(session => ({
    title: session.name,
    value: session.id as string,
    subtitle: [session.updatedAt ? formatSessionTime(session.updatedAt) : "", session.projectPath ?? ""].filter(Boolean).join(" · ")
  }));
}

export function formatSessionTime(value: string | undefined): string {
  if (!value) return "";
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString();
}

/**
 * Selecting a scanned session binds its full opaque ID, its visible name and its
 * own directory. Typing a name that matches no scanned session clears the old
 * ID first, so a stale ID can never win over the user's new choice.
 */
export function selectOpencodeSession(route: OpencodeRoute, sessions: readonly AgentScanSession[], value: unknown): { bound: boolean; sessionId: string } {
  const raw = typeof value === "string" ? value.trim() : "";
  const selected = sessions.find(session => session.id === raw) ?? sessions.find(session => session.name === raw);
  if (!selected?.id) {
    route.opencodeThreadId = "";
    route.opencodeThreadName = raw;
    return { bound: false, sessionId: "" };
  }
  route.opencodeThreadId = selected.id;
  route.opencodeThreadName = selected.name;
  if (selected.projectPath?.trim()) route.opencodeCwd = selected.projectPath.trim();
  return { bound: true, sessionId: selected.id };
}

export function clearOpencodeSession(route: OpencodeRoute): void {
  route.opencodeThreadId = "";
  route.opencodeThreadName = "";
}

export function opencodeProjectItems(scan: AgentScanResult | undefined): string[] {
  return [...new Set((scan?.projects ?? []).map(project => project.path).filter(Boolean))];
}

export function opencodeModelItems(scan: AgentScanResult | undefined): Array<{ title: string; value: string }> {
  return (scan?.models ?? []).map(model => ({ title: model.name || model.id, value: model.id }));
}

/** The saved ID stays visible even when it is missing from the current page. */
export function selectedOpencodeSessionLabel(route: OpencodeRoute, sessions: readonly AgentScanSession[]): string {
  if (!route.opencodeThreadId) return "";
  const found = sessions.find(session => session.id === route.opencodeThreadId);
  return found?.name || route.opencodeThreadName || route.opencodeThreadId;
}

export function opencodeLoginCommand(scan: AgentScanResult | undefined): string {
  const command = (scan as { loginCommand?: string } | undefined)?.loginCommand;
  return command?.trim() || "opencode auth login";
}
