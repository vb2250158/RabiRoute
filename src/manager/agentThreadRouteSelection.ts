import { sameCodexWorkspace } from "../codexTaskIdentity.js";

export type AgentThreadRouteCandidate = {
  id: string;
  ownedSessionIds: readonly string[];
  supportsDsh: boolean;
  dshWorkspaces: readonly string[];
};

export type AgentThreadRouteSelectionInput = {
  targetSessionId?: string;
  messageSourceSessionId?: string;
  sourceThreadId?: string;
  needsDsh: boolean;
  workspace?: string;
};

/** One synchronous selection may check the same session against every Route and its target defaults. */
export function requestMessageOwnerLookup<R, W>(
  readWorkers: (runtime: R) => W,
  resolve: (sessionId: string, workers: (runtime: R) => W) => string | undefined
): (sessionId: string) => string | undefined {
  const pools = new Map<R, W>();
  const owners = new Map<string, string | undefined>();
  const workers = (runtime: R) => {
    if (!pools.has(runtime)) pools.set(runtime, readWorkers(runtime));
    return pools.get(runtime)!;
  };
  return id => {
    if (!owners.has(id)) owners.set(id, resolve(id, workers));
    return owners.get(id);
  };
}

/** Select one Route only when session identity or DSH workspace makes it unique. */
export function selectAgentThreadRouteId(
  input: AgentThreadRouteSelectionInput,
  candidates: readonly AgentThreadRouteCandidate[]
): string | undefined {
  const ids = [input.targetSessionId, input.messageSourceSessionId, input.sourceThreadId]
    .map((value) => String(value || "").trim())
    .filter(Boolean);
  for (const sessionId of ids) {
    const exact = candidates.filter((candidate) => candidate.ownedSessionIds.includes(sessionId));
    if (exact.length === 1) return exact[0].id;
  }
  if (!input.needsDsh) return undefined;

  const workspace = String(input.workspace || "").trim();
  const dshCandidates = candidates.filter((candidate) => (
    candidate.supportsDsh
    && (!workspace || candidate.dshWorkspaces.some((item) => sameCodexWorkspace(item, workspace)))
  ));
  return dshCandidates.length === 1 ? dshCandidates[0].id : undefined;
}
