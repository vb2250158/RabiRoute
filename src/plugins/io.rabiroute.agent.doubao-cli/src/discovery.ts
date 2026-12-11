import { existsSync } from "node:fs";
import path from "node:path";
import type { AgentScanResult } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { adapterType, cliDocs, cliExecutable, DoubaoAuthRequired, listDoubaoSessions } from "./acp.js";

export async function scanDoubaoCli(context: { signal?: AbortSignal } = {}) {
  const agent: AgentScanResult = {
    type: adapterType,
    label: "豆包 CLI",
    maturity: "experimental",
    installed: false,
    installCandidates: [{ label: "豆包官方 CLI", path: cliExecutable(), url: cliDocs }],
    auth: { required: true },
    warnings: []
  };
  const timeout = AbortSignal.timeout(25_000);
  const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
  try {
    const { sessions, truncated } = await listDoubaoSessions({ signal, onReady() { agent.installed = true; } });
    agent.auth = { required: true, loggedIn: true };
    agent.sessions = sessions.map(session => ({
      id: session.sessionId,
      name: session.title || session.sessionId,
      projectPath: typeof session.cwd === "string" && path.isAbsolute(session.cwd) && existsSync(session.cwd)
        ? session.cwd
        : undefined,
      updatedAt: session.updatedAt
    }));
    if (truncated) agent.warnings = ["当前显示近期豆包会话，也可以输入完整会话 ID。"];
  } catch (error) {
    context.signal?.throwIfAborted();
    if (error instanceof DoubaoAuthRequired) agent.auth = { required: true, loggedIn: false };
    agent.warnings = [error instanceof Error ? error.message : "豆包 CLI 扫描失败。"];
  }
  const cwdOptions = [...new Set(agent.sessions?.flatMap(session => session.projectPath ? [session.projectPath] : []) ?? [])];
  agent.projects = cwdOptions.map(cwd => ({ label: cwd, path: cwd, exists: true }));
  return { agents: { [adapterType]: agent }, cwdOptions };
}
