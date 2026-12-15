import { readMiniMaxIndex } from "./sessionIndex.js";
import type { AgentManagerApiContext, AgentScanResult } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { agentType, findMcode, findMiniMaxDesktop, installUrl, label, listMcodeSessions } from "./mcode.js";

export async function scanMiniMaxCode(ctx: Pick<AgentManagerApiContext, "scanSignal"> = {}) {
  const launch = findMcode();
  const desktop = findMiniMaxDesktop();
  const agent: AgentScanResult = {
    type: agentType, label, maturity: "experimental", installed: !!(desktop || launch), ...(launch ? {} : { hostReady: false }),
    installCandidates: [
      ...(desktop ? [{ label: "MiniMax Code Desktop", path: desktop }] : []),
      { label: "mcode", path: launch?.path, url: installUrl }
    ],
    auth: { required: true, loginUrl: installUrl },
    projects: [], sessions: [], warnings: []
  };
  const index = readMiniMaxIndex();
  if (index) {
    agent.sessions = index.map(({ id, title, cwd, updatedAt, status }) =>
      ({ id, name: title, projectPath: cwd, updatedAt, status }));
  }
  if (!launch) {
    agent.warnings = [desktop ? "已安装 MiniMax Code 桌面版。读取和续接会话还需要安装 mcode 命令行工具。" : "未找到可运行的 MiniMax Code CLI。请按官方文档安装 mcode 和兼容的 Node.js，再刷新 Agent。"];
  } else if (!index) {
    try {
      const discovery = await listMcodeSessions(launch, ctx.scanSignal);
      agent.sessions = discovery.sessions.map(session => ({
        id: session.sessionId,
        name: typeof session.title === "string" && session.title.trim() ? session.title : session.sessionId,
        projectPath: session.cwd,
        updatedAt: typeof session.updatedAt === "string" ? session.updatedAt : undefined
      }));
      if (!agent.sessions.length) agent.warnings?.push("当前 MiniMax Code 配置下没有可选会话。可在官方 mcode 中打开一个工作区并创建会话。");
      if (discovery.hasMore) agent.warnings?.push("当前列表显示 MiniMax Code 返回的最近会话。可用完整会话 ID 绑定其他会话。");
    } catch (error) {
      ctx.scanSignal?.throwIfAborted();
      if ((error as { code?: string } | undefined)?.code === "MINIMAX_CODE_LOGIN_REQUIRED") {
        agent.auth = { ...agent.auth, required: true, loggedIn: false };
      }
      agent.warnings = [error instanceof Error ? error.message : "MiniMax Code 会话发现失败。"];
    }
  }
  const cwdOptions = [...new Set(agent.sessions?.flatMap(session => session.projectPath ? [session.projectPath] : []) ?? [])];
  agent.projects = cwdOptions.map(workspace => ({ label: workspace, path: workspace, exists: true }));
  return { agents: { [agentType]: agent }, cwdOptions };
}
