import { agentAdapterManifest } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import type { AgentManagerApiContext, AgentScanOptions } from "@rabiroute/host-api/agentAdapters/managerTypes";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import { discoverOpencode, opencodeActionableError, type OpencodeScanResult } from "../opencodeDiscovery.js";

export type OpencodeScanRequest = {
  opencodeCliBin?: string;
  opencodeLimit?: number;
  opencodeOffset?: number;
  opencodeQuery?: string;
};

export async function scanOpencodeAgent(options: OpencodeScanRequest & {
  manifest?: AgentAdapterDescriptor;
} = {}): Promise<OpencodeScanResult> {
  return discoverOpencode({
    manifest: options.manifest ?? agentAdapterManifest("opencode"),
    ...(options.opencodeCliBin?.trim() ? { cliBin: options.opencodeCliBin.trim() } : {}),
    ...(options.opencodeLimit !== undefined ? { limit: options.opencodeLimit } : {}),
    ...(options.opencodeOffset !== undefined ? { offset: options.opencodeOffset } : {}),
    ...(options.opencodeQuery?.trim() ? { query: options.opencodeQuery.trim() } : {})
  });
}

/** The scan worker entry: one owner reads its own platform, never a prompt or a new session. */
export async function scanOpencodeAgentAdapter(
  ctx: AgentManagerApiContext,
  options: (AgentScanOptions & OpencodeScanRequest) = {}
): Promise<{ agents: { opencode: OpencodeScanResult }; cwdOptions: string[] }> {
  try {
    const scan = await scanOpencodeAgent({ ...options, manifest: ctx.manifest });
    return { agents: { opencode: scan }, cwdOptions: (scan.projects ?? []).map(project => project.path) };
  } catch (error) {
    throw Object.assign(new Error(opencodeActionableError(error)), { statusCode: 503 });
  }
}
