import { agentAdapterManifest } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import type { AgentManagerApiContext, AgentScanOptions } from "@rabiroute/host-api/agentAdapters/managerTypes";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import { discoverCrush, crushActionableError, type CrushScanResult } from "../crushDiscovery.js";

export type CrushScanRequest = {
  crushCliBin?: string;
  crushLimit?: number;
  crushOffset?: number;
  crushQuery?: string;
};

function positive(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : undefined;
}

export async function scanCrushAgent(options: CrushScanRequest & {
  manifest?: AgentAdapterDescriptor;
} = {}): Promise<CrushScanResult> {
  const limit = positive(options.crushLimit);
  const offset = positive(options.crushOffset);
  return discoverCrush({
    manifest: options.manifest ?? agentAdapterManifest("crush"),
    ...(options.crushCliBin?.trim() ? { cliBin: options.crushCliBin.trim() } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(offset !== undefined ? { offset } : {}),
    ...(options.crushQuery?.trim() ? { query: options.crushQuery.trim() } : {})
  });
}

/** Test seam: production always uses this package's own read-only discovery. */
export type CrushScanDeps = Readonly<{ discover?: typeof discoverCrush }>;

/** The scan worker entry: one owner reads its own platform, never a prompt or a new session. */
export async function scanCrushAgentAdapter(
  ctx: AgentManagerApiContext,
  options: (AgentScanOptions & CrushScanRequest) = {},
  deps: CrushScanDeps = {}
): Promise<{ agents: { crush: CrushScanResult }; cwdOptions: string[] }> {
  try {
    const scan = deps.discover
      ? await deps.discover({ ...options, manifest: ctx.manifest })
      : await scanCrushAgent({ ...options, manifest: ctx.manifest });
    return { agents: { crush: scan }, cwdOptions: (scan.projects ?? []).map(project => project.path) };
  } catch (error) {
    throw Object.assign(new Error(crushActionableError(error)), { statusCode: 503 });
  }
}
