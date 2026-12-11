import path from "node:path";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import type { AgentNativeOperation } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import { normalizePathForComparison as workspaceKey } from "@rabiroute/host-api/shared/pathPolicy";
import { listDoubaoSessions, readDoubaoHistory, sendDoubaoTurn, type AcpOptions } from "./acp.js";

type Session = Awaited<ReturnType<typeof listDoubaoSessions>>["sessions"][number];
type Scope = { query: string; limit: number; offset: number; allowedWorkspaces: string[] };
type Send = { threadId: string; prompt: string; cwd?: string; imagePaths?: string[] };

function summary(session: Session): AgentThreadSummary {
  return { id: session.sessionId, title: session.title || session.sessionId,
    updatedAt: session.updatedAt, cwd: session.cwd && path.isAbsolute(session.cwd) ? session.cwd : undefined };
}

export function createDoubaoSessionOperations(lifetime: AbortSignal, native: AcpOptions = {}): Record<string, AgentNativeOperation> {
  const options = (request?: AbortSignal, catalog = false): AcpOptions => ({ ...native,
    signal: AbortSignal.any([lifetime, ...(request ? [request] : []), ...(catalog ? [AbortSignal.timeout(25_000)] : [])])
  });
  async function read(threadId: string, signal?: AbortSignal): Promise<AgentThreadSummary> {
    const { sessions, truncated } = await listDoubaoSessions(options(signal, true), 1, row => row.sessionId === threadId);
    if (!sessions.length) throw new Error(truncated
      ? "豆包会话目录尚未覆盖所需会话，请在原端核对会话 ID。"
      : "当前豆包账号下找不到这个会话。");
    return summary(sessions[0]);
  }
  async function send(input: Send, signal?: AbortSignal, beforePrompt?: () => void | Promise<void>) {
    if (input.imagePaths?.length) throw new Error("豆包 CLI 当前支持文本投递。");
    const session = await read(input.threadId, signal);
    const cwd = session.cwd;
    if (!cwd) throw new Error("豆包未返回该会话的原始工作目录。");
    if (input.cwd && workspaceKey(input.cwd) !== workspaceKey(cwd)) throw new Error("投递工作目录与豆包原会话不一致。");
    await sendDoubaoTurn({ ...options(signal), cwd, sessionId: session.id, prompt: input.prompt, beforePrompt });
    return { threadId: session.id, action: "started" as const, openedThread: false, acceptedBy: "doubao_acp_session", transport: "acp" as const };
  }
  return {
    async "threads.list"({ query, limit, offset, allowedWorkspaces }: Scope, invocation) {
      invocation?.assertCurrent?.();
      const text = query.trim().toLowerCase();
      const workspaces = new Set(allowedWorkspaces.map(workspaceKey));
      const { sessions } = await listDoubaoSessions(options(invocation?.signal, true), limit + offset, session => {
        if (workspaces.size && (!session.cwd || !workspaces.has(workspaceKey(session.cwd)))) return false;
        return !text || [session.sessionId, session.title, session.cwd].some(value => value?.toLowerCase().includes(text));
      });
      invocation?.assertCurrent?.();
      return sessions.slice(offset).map(summary);
    },
    async "threads.read"({ threadId }: { threadId: string }, invocation) {
      invocation?.assertCurrent?.();
      const session = await read(threadId, invocation?.signal);
      invocation?.assertCurrent?.();
      return session;
    },
    async "threads.history"({ sessionId, cursor, limit = 100 }: { sessionId: string; cursor?: string; limit?: number }, invocation) {
      invocation?.assertCurrent?.();
      const session = await read(sessionId, invocation?.signal);
      if (!session.cwd) throw new Error("豆包未返回该会话的原始工作目录。");
      const page = await readDoubaoHistory({ ...options(invocation?.signal, true), cwd: session.cwd, sessionId, cursor,
        limit: Math.max(1, Math.min(200, Math.floor(limit))) });
      invocation?.assertCurrent?.();
      return page;
    },
    "threads.send": (input: Send, invocation) => send(input, invocation?.signal, invocation?.assertCurrent),
    async "endpoint.execute"(_payload, invocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args) throw new Error("豆包缺少原会话投递上下文。");
      const [delivery, , assertAuthorized] = args;
      const { cwd, localImages, model, reasoningEffort } = delivery.executionOptions;
      let started = false;
      try {
        await assertAuthorized();
        if (model !== undefined || reasoningEffort !== undefined) throw new Error("豆包 CLI 使用原任务的模型设置。");
        return await send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd,
          imagePaths: localImages?.map(image => image.path) }, invocation?.signal, async () => {
          await assertAuthorized();
          started = true;
        });
      } catch (error) {
        if (!started) throw new EndpointDeliveryNotSentError(error);
        throw error;
      }
    }
  };
}
