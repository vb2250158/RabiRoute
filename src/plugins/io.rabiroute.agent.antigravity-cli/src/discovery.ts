import { cliAdapterType, cliDownload, cliExecutable, listSessions, withAcp } from "./acp.js";
import type { AgentScanResult } from "@rabiroute/host-api/agentAdapters/managerTypes";

export async function scanAntigravityCli(ctx: { signal?: AbortSignal } = {}) {
  const agent: AgentScanResult = {
    type: cliAdapterType, label: "Antigravity CLI", maturity: "experimental", installed: false,
    installCandidates: [{ label: "Google Antigravity CLI", path: cliExecutable(), url: cliDownload }],
    auth: { required: true, loginUrl: "https://antigravity.google/docs/cli/install/" },
    warnings: []
  };
  try {
    const timeout = AbortSignal.timeout(45_000);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
    const sessions = await withAcp({ signal }, async connection => {
      agent.installed = true;
      return listSessions(connection);
    });
    agent.auth = { ...agent.auth, required: true, loggedIn: true };
    agent.sessions = sessions.map(session => ({ id: session.sessionId, name: session.title || session.sessionId,
      projectPath: session.cwd, updatedAt: session.updatedAt }));
  } catch (error) {
    ctx.signal?.throwIfAborted();
    agent.warnings = [error instanceof Error ? error.message : String(error)];
  }
  const cwdOptions = [...new Set(agent.sessions?.flatMap(session => session.projectPath ? [session.projectPath] : []) ?? [])];
  agent.projects = cwdOptions.map(cwd => ({ label: cwd, path: cwd, exists: true }));
  return { agents: { [cliAdapterType]: agent }, cwdOptions };
}
