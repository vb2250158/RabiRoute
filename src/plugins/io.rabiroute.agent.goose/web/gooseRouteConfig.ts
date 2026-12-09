import type { AgentScanResult, AgentScanSession, GatewayDefinition } from "../../../../ribiwebgui/src/types";

/**
 * goose Route fields live in this package's own Route projection. They are
 * plain top-level Route keys, exactly like the other CLI adapters.
 */
export type GooseRouteFields = {
  gooseSessionId?: string;
  gooseSessionName?: string;
  gooseCwd?: string;
  gooseBin?: string;
  gooseProvider?: string;
  gooseModel?: string;
  gooseMode?: string;
};

export type GooseRoute = GatewayDefinition & GooseRouteFields;

/** Fields this package's scan adds beside the shared AgentScanResult shape. */
export type GooseScanExtras = {
  version?: string;
  binPath?: string;
  configFile?: string;
  dataDir?: string;
  sessionsDb?: string;
  sessionDbPresent?: boolean;
  sessionSource?: "cli" | "sqlite" | "none";
  installCommand?: string;
  loginCommand?: string;
  provider?: string;
  model?: string;
  sessionCount?: number;
  launchKind?: "file" | "command";
};

export function gooseRoute(gateway: GatewayDefinition | undefined): GooseRoute | undefined {
  return gateway as GooseRoute | undefined;
}

export function gooseScanExtras(scan: AgentScanResult | undefined): GooseScanExtras {
  return (scan as GooseScanExtras | undefined) ?? {};
}

export type GooseScanQueryOptions = { offset?: number; limit?: number; query?: string };

export const gooseSessionPageLimit = 100;

export function gooseScanParameters(route: GooseRoute | undefined, options: GooseScanQueryOptions = {}): URLSearchParams {
  const params = new URLSearchParams();
  if (options.offset != null) params.set("gooseOffset", String(options.offset));
  if (options.limit != null) params.set("gooseLimit", String(options.limit));
  if (options.query?.trim()) params.set("gooseQuery", options.query.trim());
  if (route?.gooseBin?.trim()) params.set("gooseBin", route.gooseBin.trim());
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

export function gooseSessions(scan: AgentScanResult | undefined): AgentScanSession[] {
  return scan?.sessions ?? [];
}

/** A project filter never hides a session whose owner directory is unknown. */
export function sessionsForProject(sessions: readonly AgentScanSession[], projectPath: string | undefined): AgentScanSession[] {
  if (!projectPath?.trim()) return [...sessions];
  return sessions.filter(session => !session.projectPath || sameClientPath(session.projectPath, projectPath));
}

export type GooseSessionItem = { title: string; value: string; subtitle?: string };

export function gooseSessionItems(sessions: readonly AgentScanSession[]): GooseSessionItem[] {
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
 * own working directory. Typing a name that matches no scanned session clears the
 * old ID first, so a stale ID can never win over the user's new choice.
 */
export function selectGooseSession(route: GooseRoute, sessions: readonly AgentScanSession[], value: unknown): { bound: boolean; sessionId: string } {
  const raw = typeof value === "string" ? value.trim() : "";
  const selected = sessions.find(session => session.id === raw) ?? sessions.find(session => session.name === raw);
  if (!selected?.id) {
    route.gooseSessionId = "";
    route.gooseSessionName = raw;
    return { bound: false, sessionId: "" };
  }
  route.gooseSessionId = selected.id;
  route.gooseSessionName = selected.name;
  if (selected.projectPath?.trim()) route.gooseCwd = selected.projectPath.trim();
  return { bound: true, sessionId: selected.id };
}

export function clearGooseSession(route: GooseRoute): void {
  route.gooseSessionId = "";
  route.gooseSessionName = "";
}

export function gooseProjectItems(scan: AgentScanResult | undefined): string[] {
  return [...new Set((scan?.projects ?? []).map(project => project.path).filter(Boolean))];
}

/** The saved ID stays visible even when it is missing from the current page. */
export function selectedGooseSessionLabel(route: GooseRoute, sessions: readonly AgentScanSession[]): string {
  if (!route.gooseSessionId) return "";
  const found = sessions.find(session => session.id === route.gooseSessionId);
  return found?.name || route.gooseSessionName || route.gooseSessionId;
}

export function gooseLoginCommand(scan: AgentScanResult | undefined): string {
  return gooseScanExtras(scan).loginCommand?.trim() || "goose configure";
}

export const GOOSE_UNIX_INSTALL_FALLBACK = "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash";
export const GOOSE_WINDOWS_INSTALL_FALLBACK = 'Invoke-WebRequest -Uri "https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1" -OutFile "download_cli.ps1"; .\\download_cli.ps1';

/** The Manager resolves the platform-specific command; the fallback is the documented Windows one-liner. */
export function gooseInstallCommand(scan: AgentScanResult | undefined): string {
  const fromScan = gooseScanExtras(scan).installCommand?.trim();
  return fromScan || GOOSE_WINDOWS_INSTALL_FALLBACK;
}

/** The provider/model goose itself reports for its active configuration. */
export function gooseProviderValue(scan: AgentScanResult | undefined): string {
  return gooseScanExtras(scan).provider?.trim() || "";
}

export function gooseModelValue(scan: AgentScanResult | undefined): string {
  return gooseScanExtras(scan).model?.trim() || "";
}

export function gooseSessionStoreLabel(scan: AgentScanResult | undefined): string {
  const extras = gooseScanExtras(scan);
  if (!extras.sessionsDb) return "";
  return extras.sessionDbPresent ? `会话库（只读）：${extras.sessionsDb}` : `会话库期望路径：${extras.sessionsDb}`;
}
