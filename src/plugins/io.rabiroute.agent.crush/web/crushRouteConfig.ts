import type { AgentScanResult, AgentScanSession, GatewayDefinition } from "../../../../ribiwebgui/src/types";

/**
 * Crush Route fields live in this package's own Route projection. They are plain
 * top-level Route keys, exactly like the other CLI adapters.
 */
export type CrushRouteFields = {
  crushCliBin?: string;
  crushCwd?: string;
  crushSessionId?: string;
  crushSessionName?: string;
  crushModel?: string;
  crushDataDir?: string;
};

export type CrushRoute = GatewayDefinition & CrushRouteFields;

export function crushRoute(gateway: GatewayDefinition | undefined): CrushRoute | undefined {
  return gateway as CrushRoute | undefined;
}

export type CrushScanQueryOptions = { offset?: number; limit?: number; query?: string };

export const crushSessionPageLimit = 100;

export function crushScanParameters(route: CrushRoute | undefined, options: CrushScanQueryOptions = {}): URLSearchParams {
  const params = new URLSearchParams();
  if (options.offset != null) params.set("crushOffset", String(options.offset));
  if (options.limit != null) params.set("crushLimit", String(options.limit));
  if (options.query?.trim()) params.set("crushQuery", options.query.trim());
  if (route?.crushCliBin?.trim()) params.set("crushCliBin", route.crushCliBin.trim());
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

export function crushSessions(scan: AgentScanResult | undefined): AgentScanSession[] {
  return scan?.sessions ?? [];
}

/** A project filter never hides a session whose owner directory is unknown. */
export function sessionsForProject(sessions: readonly AgentScanSession[], projectPath: string | undefined): AgentScanSession[] {
  if (!projectPath?.trim()) return [...sessions];
  return sessions.filter(session => !session.projectPath || sameClientPath(session.projectPath, projectPath));
}

export type CrushSessionItem = { title: string; value: string; subtitle?: string };

export function crushSessionItems(sessions: readonly AgentScanSession[]): CrushSessionItem[] {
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
 * own project directory. Typing a name that matches no scanned session clears the
 * old ID first, so a stale ID can never win over the user's new choice.
 */
export function selectCrushSession(route: CrushRoute, sessions: readonly AgentScanSession[], value: unknown): { bound: boolean; sessionId: string } {
  const raw = typeof value === "string" ? value.trim() : "";
  const selected = sessions.find(session => session.id === raw) ?? sessions.find(session => session.name === raw);
  if (!selected?.id) {
    route.crushSessionId = "";
    route.crushSessionName = raw;
    return { bound: false, sessionId: "" };
  }
  route.crushSessionId = selected.id;
  route.crushSessionName = selected.name;
  if (selected.projectPath?.trim()) route.crushCwd = selected.projectPath.trim();
  return { bound: true, sessionId: selected.id };
}

export function clearCrushSession(route: CrushRoute): void {
  route.crushSessionId = "";
  route.crushSessionName = "";
}

export function crushProjectItems(scan: AgentScanResult | undefined): string[] {
  return [...new Set((scan?.projects ?? []).map(project => project.path).filter(Boolean))];
}

export function crushModelItems(scan: AgentScanResult | undefined): Array<{ title: string; value: string }> {
  return (scan?.models ?? []).map(model => ({ title: model.name || model.id, value: model.id }));
}

/** The saved ID stays visible even when it is missing from the current page. */
export function selectedCrushSessionLabel(route: CrushRoute, sessions: readonly AgentScanSession[]): string {
  if (!route.crushSessionId) return "";
  const found = sessions.find(session => session.id === route.crushSessionId);
  return found?.name || route.crushSessionName || route.crushSessionId;
}

export function crushLoginCommand(scan: AgentScanResult | undefined): string {
  const command = (scan as { loginCommand?: string } | undefined)?.loginCommand;
  return command?.trim() || "crush login";
}

export function crushPaths(scan: AgentScanResult | undefined): { dataDir: string; projectsFile: string; configFile: string; rcFile: string } {
  const detail = scan as {
    dataDir?: string; projectsFile?: string; configFile?: string; rcFile?: string;
  } | undefined;
  return {
    dataDir: detail?.dataDir ?? "",
    projectsFile: detail?.projectsFile ?? "",
    configFile: detail?.configFile ?? "",
    rcFile: detail?.rcFile ?? ""
  };
}

export function crushAuthModels(scan: AgentScanResult | undefined): string[] {
  const models = (scan as { authModels?: string[] } | undefined)?.authModels;
  return Array.isArray(models) ? models.filter(model => Boolean(model?.trim())) : [];
}

export function crushAuthProviders(scan: AgentScanResult | undefined): string[] {
  const providers = (scan as { authProviders?: string[] } | undefined)?.authProviders;
  return Array.isArray(providers) ? providers.filter(provider => Boolean(provider?.trim())) : [];
}

export function crushSessionSource(scan: AgentScanResult | undefined): string {
  const source = (scan as { sessionSource?: string } | undefined)?.sessionSource;
  switch (source) {
    case "sqlite": return "只读读取本地会话库";
    case "cli": return "通过 crush session list 读取";
    case "mixed": return "部分项目只读会话库、部分走 CLI";
    default: return "";
  }
}
